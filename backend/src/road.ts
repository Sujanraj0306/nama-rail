/**
 * Road time between two stations, for a change by road (another station of the same city, or a nearby town such as
 * Coimbatore Jn -> Mettupalayam). The engine does the arithmetic (packages/engine/src/transfer.ts); this module only
 * fetches the road time:
 * - Google Routes API (computeRoutes, TRAFFIC_UNAWARE) when GOOGLE_MAPS_KEY is set; Google's terms do not allow keeping
 *   Routes results in a shared cache, so its answer is used only for the trip that asked (stored on that trip).
 * - else, and when Google fails, the public OSRM server (router.project-osrm.org), with a generic User-Agent, one request
 *   at a time; its answer is cached per station pair in DynamoDB for 30 days (`pk: ROAD#<a>#<b>`, `sk: META`).
 * - failure, timeout (4 s) or a daily cap reached: undefined, and the engine uses its estimate (labelled as one).
 * Searches read the cache only (cachedRoads); trips ask at creation (4 s in all) and in the tick (at most hourly).
 * Logs `road <a>-<b> <provider> ok|fail <ms>` (station codes only).
 */
import { canChange, currentCode, Leg, providerRoad, RoadLookup, RoadTime, validRoad } from '@nama/engine';
import { get, incr, put, ttl } from './db';
import { istYmd, station, within } from './rail';

/** All road lookups for one trip (or one request) together: then the estimate. */
export const ROAD_TIMEOUT_MS = 4_000;
/** A trip whose change by road is still an estimate asks again at most this often (tick). */
export const ROAD_RETRY_MS = 3_600_000;
const CACHE_DAYS = 30;
const UA = 'NamaRail/0.1 (hackathon)';
const osrmBase = () => (process.env.OSRM_URL ?? 'https://router.project-osrm.org').replace(/\/+$/, '');
const GOOGLE_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
/** Fair use of the public OSRM server, and a cost cap for Google (per IST day, `pk: ROADAPI`). */
const osrmCap = () => Number(process.env.ROAD_DAILY_CAP ?? 1000);
const googleCap = () => Number(process.env.GOOGLE_ROUTES_DAILY_CAP ?? 200);
const googleKey = () => process.env.GOOGLE_MAPS_KEY?.trim() || undefined;
/** ROAD_PROVIDER=off: never ask a routing service (unit tests default to off unless ROAD_PROVIDER=on). */
const off = () => process.env.ROAD_PROVIDER === 'off' || (!!process.env.VITEST && process.env.ROAD_PROVIDER !== 'on');

/** A road time as stored on a trip: when it was fetched. */
export interface KnownRoad extends RoadTime { at: number }
/** Key of a station pair on a trip (`roads`) and in the engine's road lookup: current codes, 'CBE>MTP'. */
export const roadKey = (a: string, b: string) => `${currentCode(a)}>${currentCode(b)}`;
const cachePk = (a: string, b: string) => `ROAD#${currentCode(a)}#${currentCode(b)}`;
/** The engine's road lookup over known road times. */
export const roadLookup = (roads?: Record<string, RoadTime>): RoadLookup => (a, b) => roads?.[roadKey(a, b)];

/** OSRM /route answer -> RoadTime ('Ok' with a route), else undefined. */
export function parseOsrm(body: any): RoadTime | undefined {
  if (body?.code !== 'Ok') return undefined;
  const r = body.routes?.[0];
  return providerRoad(r?.distance, r?.duration, 'osrm');
}
/** Google computeRoutes answer -> RoadTime (`duration` is like '3300s'), else undefined. */
export function parseGoogle(body: any): RoadTime | undefined {
  const r = body?.routes?.[0];
  const sec = typeof r?.duration === 'string' && /^\d+(\.\d+)?s$/.test(r.duration) ? Number(r.duration.slice(0, -1)) : NaN;
  return providerRoad(r?.distanceMeters, sec, 'google');
}

type Pos = { lat: number; lon: number };
async function fetchJson(url: string, init: RequestInit, ms: number): Promise<any> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1, ms)) });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return r.json();
}
const osrm = async (a: Pos, b: Pos, ms: number) =>
  parseOsrm(await fetchJson(`${osrmBase()}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`, { headers: { 'user-agent': UA, accept: 'application/json' } }, ms));
const google = async (a: Pos, b: Pos, key: string, ms: number) => {
  const at = (p: Pos) => ({ location: { latLng: { latitude: p.lat, longitude: p.lon } } });
  return parseGoogle(await fetchJson(GOOGLE_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' },
    body: JSON.stringify({ origin: at(a), destination: at(b), travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' }),
  }, ms));
};

/** One more call today for this provider, under its cap (atomic); false once the cap is reached. */
const take = async (kind: 'OSRM' | 'GROUTES', cap: number) =>
  (await incr('ROADAPI', `${kind}#D#${istYmd(Date.now())}`, { below: cap, ttl: ttl(3) }).catch(() => null)) !== null;

/** A cached road time for a station pair (OSRM answers), never a network call. */
export async function cachedRoad(a: string, b: string): Promise<RoadTime | undefined> {
  const row = await get<{ road?: RoadTime }>(cachePk(a, b), 'META').catch(() => undefined);
  return validRoad(row?.road) && row!.road!.source !== 'estimate' ? row!.road : undefined;
}

/** Cached road times for many pairs at once (searches): a lookup for the engine. At most 20 pairs, 1.5 s. */
export async function cachedRoads(pairs: [string, string][]): Promise<RoadLookup> {
  const uniq = [...new Map(pairs.map(([a, b]) => [roadKey(a, b), [a, b] as [string, string]])).values()].slice(0, 20);
  const got = await within(Promise.all(uniq.map(async ([a, b]) => [roadKey(a, b), await cachedRoad(a, b)] as const)), 1_500);
  return roadLookup(Object.fromEntries((got ?? []).filter(([, r]) => r)) as Record<string, RoadTime>);
}

/**
 * The road between two stations within `ms`: the cache, then Google (key set) or OSRM. undefined when unknown (the
 * engine then estimates). Never throws.
 */
export async function roadTime(a: string, b: string, ms = ROAD_TIMEOUT_MS): Promise<RoadTime | undefined> {
  const from = currentCode(a), to = currentCode(b), end = Date.now() + ms;
  if (from === to) return undefined;
  const hit = await within(cachedRoad(from, to), Math.min(ms, 1_000));
  if (hit) return hit;
  const pa = station(from), pb = station(to);
  if (!pa || !pb || off()) return undefined;
  const ask = async (provider: 'google' | 'osrm', fn: (left: number) => Promise<RoadTime | undefined>) => {
    const left = end - Date.now(), t = Date.now();
    if (left < 300) return undefined;
    const r = await within(fn(left).catch(() => undefined), left);
    console.log(`road ${from}-${to} ${provider} ${r ? 'ok' : 'fail'} ${Date.now() - t}`);
    return r;
  };
  const key = googleKey();
  if (key && (await take('GROUTES', googleCap()))) {
    const r = await ask('google', (left) => google(pa, pb, key, left));
    if (r) return r; // not cached (Google's terms): kept only on the trip that asked
  }
  if (!(await take('OSRM', osrmCap()))) return undefined;
  const r = await ask('osrm', (left) => osrm(pa, pb, left));
  if (r) await put({ pk: cachePk(from, to), sk: 'META', road: r, at: Date.now(), ttl: ttl(CACHE_DAYS) }).catch(() => {});
  return r;
}

/**
 * A trip's changes between two different stations that can be made by road (same city or a nearby town), in order,
 * as current codes [arrival station, next departure station].
 */
export function roadPairs(legs: Leg[]): [string, string][] {
  const at = (c: string) => station(c) ?? legs.flatMap((l) => l.stops ?? []).find((s) => s.code === c);
  const out: [string, string][] = [];
  for (let i = 0; i < legs.length - 1; i++) {
    const a = currentCode(legs[i].to), b = currentCode(legs[i + 1].from);
    if (a !== b && canChange(a, b, at) && !out.some(([x, y]) => x === a && y === b)) out.push([a, b]);
  }
  return out;
}

/**
 * Road times for a trip's changes by road that are not known yet (`have`) and not asked within ROAD_RETRY_MS (`tried`,
 * pair key -> when), one after another (OSRM's fair-use limit), within `ms` in all. `found`: the road times found;
 * `tried`: the pairs asked now, with the time.
 */
export async function roadsFor(legs: Leg[], ms = ROAD_TIMEOUT_MS, have: Record<string, KnownRoad> = {}, tried: Record<string, number> = {}, now = Date.now()):
  Promise<{ found: Record<string, KnownRoad>; tried: Record<string, number> }> {
  const found: Record<string, KnownRoad> = {}, asked: Record<string, number> = {}, end = Date.now() + ms;
  for (const k of duePairs(legs, have, tried, now)) {
    const [a, b] = k.split('>'), left = end - Date.now();
    if (left < 300) break;
    asked[k] = now;
    const r = await within(roadTime(a, b, left), left);
    if (r) found[k] = { ...r, at: Date.now() };
  }
  return { found, tried: asked };
}

/** Pair keys of a trip's changes by road still without a road time and not asked in the last hour. */
export function duePairs(legs: Leg[], have: Record<string, KnownRoad> = {}, tried: Record<string, number> = {}, now = Date.now()): string[] {
  return roadPairs(legs).map(([a, b]) => roadKey(a, b)).filter((k) => !have[k] && !(tried[k] !== undefined && now - tried[k] < ROAD_RETRY_MS));
}
