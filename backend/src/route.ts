/**
 * A train's route line through EVERY station it passes (stopping or not), from the live status the tick already reads
 * (RailKit trackTrainV2 route[]: sequence, stnCode, stnName, isHalt, cord {lat, lon}). No extra RailKit call.
 * Kept per train for 30 days (`pk: 'ROUTE#<trainNo>', sk: 'LINE'`) and on each leg, sliced to the passenger's part,
 * so the app can draw the track and the next station offline.
 */
import { currentCode } from '@nama/engine';
import { get, put, ttl } from './db';

/** [lat, lon], 4 decimals (about 11 m) */
export type RoutePt = [number, number];
/** A station on the line: `i` is its index in the path. `halt`: the train stops there. */
export interface RouteStn { code: string; name: string; i: number; halt: boolean }
export interface TrainRoute { path: RoutePt[]; stns: RouteStn[] }

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const fin = (x: unknown) => (x === null || x === undefined || x === '' ? undefined : Number.isFinite(Number(x)) ? Number(x) : undefined);

/**
 * The compact line from a trackTrainV2 answer (raw, or the trimmed `line` already built). Points in route order, rounded
 * to 4 decimals, the same point twice in a row kept once. A station the feed gives no coordinates for takes them from
 * `coordOf` (the station list): skipping it dropped the station and drew a straight jump over it (the boarding station
 * missing meant no line for the leg at all). Points with no coordinates anywhere are skipped. Null under 2 points.
 */
export function routeFromTrack(d: any, coordOf?: (code: string) => { lat: number; lon: number } | undefined): TrainRoute | null {
  if (d?.line?.path && d?.line?.stns) return validRoute(d.line);
  const rows: any[] = (Array.isArray(d?.route) ? d.route : []).slice().sort((a: any, b: any) => (fin(a?.sequence) ?? 0) - (fin(b?.sequence) ?? 0));
  const path: RoutePt[] = [], stns: RouteStn[] = [];
  for (const r of rows) {
    const code = String(r?.stnCode ?? '').trim().toUpperCase();
    let lat = fin(r?.cord?.lat ?? r?.cord?.latitude), lon = fin(r?.cord?.lon ?? r?.cord?.lng ?? r?.cord?.longitude);
    if ((lat === undefined || lon === undefined || (lat === 0 && lon === 0)) && code && coordOf) { const c = coordOf(code); lat = fin(c?.lat); lon = fin(c?.lon); }
    if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) continue;
    const p: RoutePt = [r4(lat), r4(lon)], prev = path[path.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) path.push(p);
    if (code) stns.push({ code, name: String(r?.stnName ?? code).trim() || code, i: path.length - 1, halt: r?.isHalt !== false });
  }
  return path.length >= 2 ? { path, stns } : null;
}

function validRoute(x: any): TrainRoute | null {
  const path: RoutePt[] = Array.isArray(x?.path) ? x.path.filter((p: any) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) : [];
  const stns: RouteStn[] = Array.isArray(x?.stns) ? x.stns.filter((s: any) => s?.code && Number.isInteger(s.i) && s.i >= 0 && s.i < path.length) : [];
  return path.length >= 2 ? { path, stns } : null;
}

/**
 * The passenger's part: from `from` to the first `to` after it (old codes too), both included. Station indexes are
 * moved to the slice. Null when either station is not on the line or there is no stretch between them.
 */
export function sliceRoute(r: TrainRoute, from: string, to: string): TrainRoute | null {
  const f = currentCode(from), t = currentCode(to);
  const a = r.stns.findIndex((s) => currentCode(s.code) === f);
  if (a < 0) return null;
  const bRel = r.stns.slice(a + 1).findIndex((s) => currentCode(s.code) === t);
  if (bRel < 0) return null;
  const sa = r.stns[a], sb = r.stns[a + 1 + bRel];
  if (sb.i <= sa.i) return null;
  return { path: r.path.slice(sa.i, sb.i + 1), stns: r.stns.slice(a, a + 2 + bRel).map((s) => ({ ...s, i: s.i - sa.i })) };
}

/** True when `next` covers the leg better than `cur` (more stations, else more points): a newer line replaces the old one. */
export function betterPath(cur: { path?: RoutePt[]; pathStns?: RouteStn[] }, next: TrainRoute): boolean {
  const cs = cur.pathStns?.length ?? 0, cp = cur.path?.length ?? 0;
  return !cp || next.stns.length > cs || (next.stns.length === cs && next.path.length > cp);
}

const KEEP_DAYS = 30;
const SAVE_EVERY = 24 * 3_600_000;
/** when this container last saved each train's line (a line is saved at most daily per container) */
const savedAt = new Map<string, number>();

export async function loadRoute(trainNo: string): Promise<TrainRoute | null> {
  const row = await get<{ line?: TrainRoute }>(`ROUTE#${trainNo}`, 'LINE').catch(() => undefined);
  return row?.line ? validRoute(row.line) : null;
}

export async function saveRoute(trainNo: string, line: TrainRoute, now = Date.now()): Promise<void> {
  if (now - (savedAt.get(trainNo) ?? 0) < SAVE_EVERY) return;
  savedAt.set(trainNo, now);
  await put({ pk: `ROUTE#${trainNo}`, sk: 'LINE', line, at: now, ttl: ttl(KEEP_DAYS) }).catch(() => savedAt.delete(trainNo));
}
