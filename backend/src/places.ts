/**
 * Hotels near a station from Google Places API (New). Used only when GOOGLE_MAPS_KEY is set; otherwise, and whenever
 * Google fails, is slow or today's cap is used up, the stay screen shows the OpenStreetMap list (stay.ts).
 *
 * Google's rules (Places API policies; Maps Platform Service Specific Terms §15 and §A.3, read 18 Dec 2026):
 * - place IDs may be stored indefinitely; latitude/longitude for up to 30 days; names, ratings, phones and other
 *   content may not be cached. So the background prefetch stores only place IDs and which search found them, and the
 *   display fields are fetched live when the stay screen opens (a 4 s budget, then OpenStreetMap).
 * - Places content must not be shown on a non-Google map (§15.2): our map is MapLibre, so Google items carry no
 *   coordinates. Without a Google map the attribution "Google Maps" must be visible (attribution: 'google').
 * Every call is counted per IST day in DynamoDB (atomic, conditional): at the cap (200) we stop and use OpenStreetMap.
 * The key goes only in the X-Goog-Api-Key header; it is never logged or returned.
 */
import { cityProper, currentCode, distKm, REGIONS } from '@nama/engine';
import { get, incr, put } from './db';

export const NEARBY_URL = 'https://places.googleapis.com/v1/places:searchNearby';
export const TEXT_URL = 'https://places.googleapis.com/v1/places:searchText';
export const LIVE_FIELDS = ['places.id', 'places.displayName', 'places.location', 'places.rating', 'places.userRatingCount', 'places.priceLevel',
  'places.currentOpeningHours.openNow', 'places.nationalPhoneNumber', 'places.googleMapsUri'].join(',');
const ID_FIELDS = 'places.id,places.location'; // the prefetch: IDs (storable), location only to drop far text results
export const LIVE_BUDGET_MS = 4_000;
const PREFETCH_MS = 8_000;
const RADIUS_M = 1500, TEXT_MAX_M = 3000, MAX_ITEMS = 8;
const FAIL_MIN = 10; // after a failure, skip Google for this station for a while (the app polls /hotels every 5 s)
const DAY = 86_400_000;

export const placesKey = () => process.env.GOOGLE_MAPS_KEY?.trim() || undefined;
/** Google hotels are on: the key is here, or (tick function, which never calls Places) the stack says it is set elsewhere. */
export const placesOn = () => !!placesKey() || process.env.GOOGLE_PLACES_ON === '1';
export const placesDailyCap = () => Number(process.env.GOOGLE_PLACES_DAILY_CAP) || 200;
const istDate = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);
const PK = (code: string) => `GPLACES#${code}`;
/** DynamoDB TTL deletes late (up to 48 h) and the local stores never do, so expiry is checked on read. */
const live = <T extends { ttl?: number }>(x: T | undefined) => (x && (x.ttl ?? 0) * 1000 > Date.now() ? x : undefined);

export type Via = 'nearby' | 'text';
export interface PlaceHit { placeId: string; name: string; distM: number; rating?: number; ratingCount?: number; priceLevel?: number; openNow?: boolean; phone?: string; mapsUri?: string }
type IdsRow = { ids: string[]; via: Via | 'none'; ttl: number };

const PRICE: Record<string, number> = { PRICE_LEVEL_FREE: 0, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };

/** Reserve one Places call for today (IST). False when today's cap is used up (or the counter can't be reached). */
export async function takePlacesCall(now = Date.now()): Promise<boolean> {
  try { return (await incr('GPLACES', `D#${istDate(now)}`, { below: placesDailyCap(), ttl: Math.floor(now / 1000) + 3 * 86400 })) !== null; } catch { return false; }
}

type Station = { code: string; name: string; lat: number; lon: number };
const center = (s: Station) => ({ latitude: s.lat, longitude: s.lon });
/**
 * The station's name as search engines and booking sites read it best: 'MADURAI JN' -> 'MADURAI Junction', and the
 * bracketed old or local name dropped ('KSR Bengaluru (Bangalore City)' -> 'KSR Bengaluru').
 */
export const stationLabel = (name: string) =>
  (name.replace(/\s*\([^)]*\)/g, ' ').replace(/\bJN\b\.?/gi, 'Junction').replace(/\s+/g, ' ').trim() || name.trim());
/**
 * The city or region of a station from the engine's city groups (old codes work too), e.g. NZM -> Delhi, MAO -> Goa.
 * Metro-area stations (Kalyan, Ghaziabad, Mughalsarai) are searched under their own name, not the big city's.
 */
const cityGroup = (code: string) => cityProper(code) ?? REGIONS.find((r) => r.codes.includes(currentCode(code)));
export const stationCity = (code: string): string | undefined => cityGroup(code)?.name;
/**
 * '<station> railway station', plus the city when the name does not already say it in any spelling:
 * NZM 'Hazrat Nizamuddin railway station, Delhi', MAS 'MGR Chennai Central railway station'.
 */
export function stationQuery(s: { code: string; name: string }) {
  const label = stationLabel(s.name), city = cityGroup(s.code), low = label.toLowerCase();
  const named = !city || [city.name.toLowerCase(), ...city.names].some((n) => low.includes(n));
  return `${label} railway station${named ? '' : `, ${city!.name}`}`;
}

/** One Places request. 'cap' = today's cap reached, 'fail' = HTTP error, bad JSON, timeout or network. One log line. */
async function post(via: Via, s: Station, fields: string, deadline: number): Promise<any[] | 'cap' | 'fail'> {
  const key = placesKey();
  if (!key) return 'fail';
  if (deadline - Date.now() < 300) { console.log(`places ${s.code} ${via} timeout 0`); return 'fail'; } // no time left for a call
  if (!(await takePlacesCall())) { console.log(`places ${s.code} ${via} cap`); return 'cap'; }
  const left = Math.max(100, deadline - Date.now());
  const body = via === 'nearby'
    ? { includedTypes: ['hotel', 'lodging'], maxResultCount: 10, rankPreference: 'DISTANCE', locationRestriction: { circle: { center: center(s), radius: RADIUS_M } } }
    : { textQuery: `hotels and lodges near ${stationQuery(s)}`, pageSize: 10, locationBias: { circle: { center: center(s), radius: RADIUS_M } } };
  const t0 = Date.now();
  try {
    const r = await fetch(via === 'nearby' ? NEARBY_URL : TEXT_URL, {
      method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(left),
      headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
    });
    if (!r.ok) { console.log(`places ${s.code} ${via} ${r.status} 0 ${Date.now() - t0}ms`); return 'fail'; }
    const j: any = await r.json();
    const list = Array.isArray(j?.places) ? j.places : [];
    console.log(`places ${s.code} ${via} ${r.status ?? 200} ${list.length} ${Date.now() - t0}ms`);
    return list;
  } catch (e: any) {
    console.log(`places ${s.code} ${via} ${e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'error'} 0 ${Date.now() - t0}ms`);
    return 'fail';
  }
}

/**
 * Google places within reach of the station, nearest first, then best rated. Places with no location are dropped, and
 * with no name too unless `idsOnly` (the prefetch asks for IDs and locations only).
 */
export function toHits(s: Station, places: any[], maxM: number, idsOnly = false): PlaceHit[] {
  const out: PlaceHit[] = [];
  for (const p of places) {
    const lat = Number(p?.location?.latitude), lon = Number(p?.location?.longitude), name = String(p?.displayName?.text ?? '').trim();
    if (!p?.id || (!name && !idsOnly) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const d = Math.round(distKm(s.lat, s.lon, lat, lon) * 1000);
    if (d > maxM) continue;
    const uri = typeof p.googleMapsUri === 'string' && /^https:\/\//.test(p.googleMapsUri) ? p.googleMapsUri : undefined;
    out.push({
      placeId: String(p.id), name, distM: d,
      rating: typeof p.rating === 'number' ? p.rating : undefined,
      ratingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
      priceLevel: PRICE[p.priceLevel as string],
      openNow: typeof p.currentOpeningHours?.openNow === 'boolean' ? p.currentOpeningHours.openNow : undefined,
      phone: typeof p.nationalPhoneNumber === 'string' ? p.nationalPhoneNumber : undefined,
      mapsUri: uri,
    });
  }
  return out.sort((a, b) => a.distM - b.distM || (b.rating ?? 0) - (a.rating ?? 0)).slice(0, MAX_ITEMS);
}

/** Nearby search first; Text Search with a location bias when Nearby finds nothing. Stops at the first failure. */
async function search(s: Station, fields: string, deadline: number, only?: Via): Promise<{ hits: PlaceHit[]; via: Via | 'none' } | 'cap' | 'fail'> {
  for (const via of only ? [only] : (['nearby', 'text'] as Via[])) {
    const r = await post(via, s, fields, deadline);
    if (typeof r === 'string') return r;
    const hits = toHits(s, r, via === 'nearby' ? RADIUS_M : TEXT_MAX_M, fields === ID_FIELDS);
    if (hits.length) return { hits, via };
  }
  return { hits: [], via: 'none' };
}

const saveIds = (code: string, hits: PlaceHit[], via: Via | 'none') =>
  put({ pk: PK(code), sk: 'IDS', ids: hits.map((h) => h.placeId), via, at: Date.now(), ttl: Math.floor((Date.now() + (via === 'none' ? 7 : 30) * DAY) / 1000) });

export const placeIdsKnown = async (code: string) => !!live(await get<IdsRow>(PK(code), 'IDS').catch(() => undefined));

/**
 * Background prefetch (hotels function, for stations where a connection is no longer green): finds which Google search
 * has hotels here and stores only the place IDs. Never throws; a failure or the cap leaves nothing stored (retried later).
 */
export async function prefetchPlaceIds(s: Station, deadline = Date.now() + PREFETCH_MS): Promise<void> {
  if (!placesKey() || (await placeIdsKnown(s.code))) return;
  try {
    const r = await search(s, ID_FIELDS, Math.min(deadline, Date.now() + PREFETCH_MS));
    if (typeof r !== 'string') await saveIds(s.code, r.hits, r.via);
  } catch { /* fail soft */ }
}

/**
 * Hotels with names, ratings and phones, fetched live when the stay screen opens. undefined = use OpenStreetMap:
 * no key, cap reached, Google failed or was slower than the budget, or Google has no hotels near this station.
 * `may`: asked just before Google would be called (each client address gets a few live lists an hour, so one address
 * cannot use up the daily cap that every user shares); false = OpenStreetMap.
 */
export async function placesNow(s: Station, budgetMs = LIVE_BUDGET_MS, may?: () => Promise<boolean>): Promise<PlaceHit[] | undefined> {
  if (!placesKey()) return undefined;
  const deadline = Date.now() + budgetMs;
  try {
    const [ids, failed] = await Promise.all([get<IdsRow>(PK(s.code), 'IDS'), get<{ ttl: number }>(PK(s.code), 'FAIL')].map((p) => p.catch(() => undefined)));
    const known = live(ids as IdsRow | undefined);
    if (live(failed as { ttl: number } | undefined) || known?.via === 'none') return undefined;
    if (may && !(await may().catch(() => false))) return undefined;
    const r = await search(s, LIVE_FIELDS, deadline, known?.via === 'text' ? 'text' : undefined);
    if (r === 'fail') { await put({ pk: PK(s.code), sk: 'FAIL', ttl: Math.floor(Date.now() / 1000) + FAIL_MIN * 60 }); return undefined; }
    if (r === 'cap') return undefined;
    await saveIds(s.code, r.hits, r.via); // place IDs only: the names and ratings above are not stored
    return r.hits.length ? r.hits : undefined;
  } catch { return undefined; }
}
