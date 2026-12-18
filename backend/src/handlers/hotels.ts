/**
 * Hotels near change stations from OpenStreetMap: Photon search first (fast, reliable), then Overpass mirrors. A lookup can take 30 s or more and the
 * public servers are often busy, so this runs as its own function (every 2 minutes, 120 s timeout). Requests and the
 * tick only read the cache and queue stations (stay.ts: hotelsCached, queueHotels).
 * Stations queued with `google` (a connection is no longer green) also get their Google place IDs prefetched (places.ts;
 * IDs only, as Google's terms allow), when GOOGLE_MAPS_KEY is set; stations queued with `web` get the "rooms near the
 * station" web search (websearch.ts), when SEARCH_API_KEY is set. Both are quick, so they run for every queued station
 * before the slow OpenStreetMap lookups.
 */
import { del, put, query } from '../db';
import { stationAsync } from '../rail';
import { distM, osmCached, RawHotel } from '../stay';
import { prefetchPlaceIds } from '../places';
import { prefetchWeb } from '../websearch';

export const MIRRORS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
export const PHOTON = 'https://photon.komoot.io/api/';
const RADIUS_M = 1500;
const PER_REQUEST_MS = 40_000;

const shape = (s: { lat: number; lon: number }, raw: { name?: string; lat?: number; lon?: number; kind?: string }[]): RawHotel[] =>
  raw
    .filter((h) => h.name && typeof h.lat === 'number' && typeof h.lon === 'number')
    .map((h) => { const d = Math.round(distM(s, h as any)); return { name: h.name!, lat: h.lat!, lon: h.lon!, kind: h.kind ?? 'hotel', distM: d, walkMin: Math.max(2, Math.round(d / 75)) }; })
    .filter((h) => h.distM <= RADIUS_M)
    .sort((a, b) => a.distM - b.distM)
    .slice(0, 6);

/** Photon (komoot, OpenStreetMap data): hotels, guest houses and hostels near a point. undefined = lookup failed. */
async function photon(code: string, s: { lat: number; lon: number }, left: number): Promise<RawHotel[] | undefined> {
  const url = `${PHOTON}?q=hotel&lat=${s.lat}&lon=${s.lon}&osm_tag=tourism:hotel&osm_tag=tourism:guest_house&osm_tag=tourism:hostel&limit=20`;
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'NamaRail/0.1 (hackathon)' }, signal: AbortSignal.timeout(Math.min(15_000, left)) });
    if (!r.ok) { console.log(`hotels ${code} photon ${r.status} 0`); return undefined; }
    let j: any;
    try { j = JSON.parse(await r.text()); } catch { console.log(`hotels ${code} photon ${r.status ?? 200}/nojson 0`); return undefined; }
    const list = shape(s, (j?.features ?? []).map((f: any) => ({ name: f.properties?.name, lon: f.geometry?.coordinates?.[0], lat: f.geometry?.coordinates?.[1], kind: f.properties?.osm_value })));
    console.log(`hotels ${code} photon ${r.status ?? 200} ${list.length}`);
    return list;
  } catch (e: any) {
    console.log(`hotels ${code} photon ${e?.name === 'TimeoutError' ? 'timeout' : 'error'} 0`);
    return undefined;
  }
}
const RUN_MS = 100_000; // under the 120 s timeout, and short enough that runs 2 minutes apart rarely overlap

/** Look up queued stations, trying each mirror in order, until the deadline. One log line per attempt. */
export async function fetchQueuedHotels(deadline: number) {
  const rows = await query<{ sk: string; google?: boolean; web?: boolean }>('HOTELQ');
  for (const row of rows) { // quick ones first: Google place IDs and the web search (each never throws)
    if (Date.now() > deadline) return;
    if (!row.google && !row.web) continue;
    const s = await stationAsync(row.sk);
    if (s && row.google) await prefetchPlaceIds(s, deadline);
    if (s && row.web) await prefetchWeb(s, deadline);
  }
  for (const row of rows) {
    if (Date.now() > deadline) return;
    // any station in India (bundled, renamed, learned, or one RailKit lookup); the list is kept under the current code
    const s = await stationAsync(row.sk), code = s?.code ?? row.sk;
    if (s && (await osmCached(code))) { await del('HOTELQ', row.sk); continue; } // OpenStreetMap list already cached
    let list: RawHotel[] | undefined, asked = 0;
    // Photon first; when it finds nothing nearby (or fails), ask Overpass, which has the complete map.
    const fromPhoton = s ? await photon(code, s, deadline - Date.now()) : undefined;
    if (fromPhoton?.length) list = fromPhoton;
    if (s && !list) for (const url of MIRRORS) {
      const left = deadline - Date.now();
      if (left < 5_000) break;
      asked++;
      const host = new URL(url).host;
      const q = `[out:json][timeout:25];(node(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];way(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];);out center 25;`;
      try {
        const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NamaRail/0.1 (hackathon)' }, signal: AbortSignal.timeout(Math.min(PER_REQUEST_MS, left)) });
        if (!r.ok) { console.log(`hotels ${code} ${host} ${r.status} 0`); continue; }
        // A broken mirror can answer 200 with an HTML error page, or JSON whose remark says the query failed:
        // neither means "no hotels", so try the next mirror instead of caching an empty list.
        let j: any;
        try { j = JSON.parse(await r.text()); } catch { console.log(`hotels ${code} ${host} ${r.status ?? 200}/nojson 0`); continue; }
        if (!j?.elements?.length && /error|timed out|out of memory/i.test(String(j?.remark ?? ''))) { console.log(`hotels ${code} ${host} ${r.status ?? 200}/remark 0`); continue; }
        list = shape(s, (j.elements ?? []).map((e: any) => ({ name: e.tags?.name, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, kind: e.tags?.tourism })));
        console.log(`hotels ${code} ${host} ${r.status ?? 200} ${list!.length}`);
        break;
      } catch (e: any) {
        console.log(`hotels ${code} ${host} ${e?.name === 'TimeoutError' ? 'timeout' : 'error'} 0`); // try the next mirror
      }
    }
    // Photon found nothing within reach (its text search misses many lodges) and every Overpass mirror failed: that is
    // not "no hotels". Kept for an hour as a failed lookup, so the app stops waiting and says the list could not be loaded.
    // (No mirror asked because this run ran out of time: stays queued for the next run.)
    if (!list && fromPhoton && asked) {
      await put({ pk: `HOTELS#${code}`, sk: 'LIST', hotels: [], failed: true, ttl: Math.floor(Date.now() / 1000) + FAILED_S });
      await del('HOTELQ', row.sk);
      continue;
    }
    // An answer is cached (7 days, an empty map 1 day); a lookup where Photon failed too stays queued for the next run.
    if (list || !s) { await put({ pk: `HOTELS#${code}`, sk: 'LIST', hotels: list ?? [], ttl: Math.floor(Date.now() / 1000) + (list?.length ? 7 : 1) * 86400 }); await del('HOTELQ', row.sk); }
  }
}
const FAILED_S = 3600;

export async function handler() {
  await fetchQueuedHotels(Date.now() + RUN_MS);
  return { ok: true };
}
