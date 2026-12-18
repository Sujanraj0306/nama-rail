/**
 * Hotels near change stations from OpenStreetMap (Overpass, free, no key). A lookup can take 30 s or more and the
 * public servers are often busy, so this runs as its own function (every 2 minutes, 120 s timeout). Requests and the
 * tick only read the cache and queue stations (recovery.ts: hotelsCached, queueHotels).
 */
import { del, put, query } from '../db';
import { station } from '../rail';
import { distM, RawHotel } from '../recovery';

export const MIRRORS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const PER_REQUEST_MS = 40_000;
const RUN_MS = 100_000; // under the 120 s timeout, and short enough that runs 2 minutes apart rarely overlap

/** Look up queued stations, trying each mirror in order, until the deadline. One log line per attempt. */
export async function fetchQueuedHotels(deadline: number) {
  for (const row of await query<{ sk: string }>('HOTELQ')) {
    if (Date.now() > deadline) return;
    const s = station(row.sk);
    let list: RawHotel[] | undefined;
    if (s) for (const url of MIRRORS) {
      const left = deadline - Date.now();
      if (left < 5_000) break;
      const host = new URL(url).host;
      const q = `[out:json][timeout:25];(node(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];way(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];);out center 25;`;
      try {
        const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NamaRail/0.1 (hackathon)' }, signal: AbortSignal.timeout(Math.min(PER_REQUEST_MS, left)) });
        if (!r.ok) { console.log(`hotels ${row.sk} ${host} ${r.status} 0`); continue; }
        // A broken mirror can answer 200 with an HTML error page, or JSON whose remark says the query failed:
        // neither means "no hotels", so try the next mirror instead of caching an empty list.
        let j: any;
        try { j = JSON.parse(await r.text()); } catch { console.log(`hotels ${row.sk} ${host} ${r.status ?? 200}/nojson 0`); continue; }
        if (!j?.elements?.length && /error|timed out|out of memory/i.test(String(j?.remark ?? ''))) { console.log(`hotels ${row.sk} ${host} ${r.status ?? 200}/remark 0`); continue; }
        list = (j.elements ?? [])
          .map((e: any) => ({ name: e.tags?.name, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, kind: e.tags?.tourism }))
          .filter((h: any) => h.name && h.lat)
          .map((h: any) => { const d = Math.round(distM(s, h)); return { ...h, distM: d, walkMin: Math.max(2, Math.round(d / 75)) }; })
          .sort((a: RawHotel, b: RawHotel) => a.distM - b.distM)
          .slice(0, 6);
        console.log(`hotels ${row.sk} ${host} ${r.status ?? 200} ${list!.length}`);
        break;
      } catch (e: any) {
        console.log(`hotels ${row.sk} ${host} ${e?.name === 'TimeoutError' ? 'timeout' : 'error'} 0`); // try the next mirror
      }
    }
    // An empty answer is cached for a day (so the app stops waiting); a failed lookup stays queued for the next run.
    if (list || !s) { await put({ pk: `HOTELS#${row.sk}`, sk: 'LIST', hotels: list ?? [], ttl: Math.floor(Date.now() / 1000) + (list?.length ? 7 : 1) * 86400 }); await del('HOTELQ', row.sk); }
  }
}

export async function handler() {
  await fetchQueuedHotels(Date.now() + RUN_MS);
  return { ok: true };
}
