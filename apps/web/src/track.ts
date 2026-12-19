/**
 * The train on its track: the leg's route line through every station it passes (legs[].path from the live status,
 * saved with the trip for offline), else the straight line through its stops (the demo, or no live reading yet).
 * Where the train is along it (km), which way it points, and the next station. Plain geometry, no map.
 */
import { currentCode, distKm, placeOnRoute, type Stop } from '@nama/engine';
import type { LegView } from './api';

export type LL = [number, number]; // [lat, lon]
export interface TrackStn { code: string; name: string; i: number; halt: boolean; km: number; lat: number; lon: number; arr?: number; dep?: number; platform?: string }
export interface Track {
  legId: string; path: LL[]; cum: number[]; stns: TrackStn[];
  /** true: the route line through every station passed; false: straight lines between the stops */
  real: boolean;
}

const cumulative = (path: LL[]) => { const out = [0]; for (let i = 1; i < path.length; i++) out.push(out[i - 1] + distKm(path[i - 1][0], path[i - 1][1], path[i][0], path[i][1])); return out; };
const okPath = (p: unknown): p is LL[] => Array.isArray(p) && p.length >= 2 && p.every((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]));

/** The leg's track, or null when it has fewer than 2 points. */
export function legTrack(l: Pick<LegView, 'id' | 'stops' | 'path' | 'pathStns'>): Track | null {
  const stops = l.stops ?? [];
  const byCode = new Map(stops.map((s) => [currentCode(s.code), s]));
  let path: LL[], raw: { code: string; name: string; i: number; halt: boolean }[], real = false;
  if (okPath(l.path) && l.pathStns?.length) {
    path = l.path; real = true;
    raw = l.pathStns.filter((s) => Number.isInteger(s.i) && s.i >= 0 && s.i < path.length);
  } else if (stops.length >= 2) {
    path = stops.map((s) => [s.lat, s.lon]);
    raw = stops.map((s, i) => ({ code: s.code, name: s.name, i, halt: true }));
  } else return null;
  const cum = cumulative(path);
  const stns = raw.map((s) => {
    const st = byCode.get(currentCode(s.code));
    // a stop of the passenger's timetable is a halt, whatever the feed says; its name and times come from the timetable
    return { code: s.code, name: st?.name ?? s.name, i: s.i, halt: s.halt || !!st, km: cum[s.i], lat: path[s.i][0], lon: path[s.i][1], arr: st?.arr, dep: st?.dep, ...(st?.platform ? { platform: st.platform } : {}) };
  });
  return { legId: l.id, path, cum, stns, real };
}

/** The point `km` along the track (clamped to its ends), and the direction of travel there (degrees from north). */
export function pointAt(t: Track, km: number): { lat: number; lon: number; km: number; bearing: number } {
  const total = t.cum[t.cum.length - 1];
  const k = Math.max(0, Math.min(total, km));
  let i = 0;
  while (i < t.path.length - 2 && t.cum[i + 1] < k) i++;
  const seg = t.cum[i + 1] - t.cum[i];
  const f = seg > 0 ? (k - t.cum[i]) / seg : 0;
  const a = t.path[i], b = t.path[i + 1];
  return { lat: a[0] + (b[0] - a[0]) * f, lon: a[1] + (b[1] - a[1]) * f, km: k, bearing: bearingOf(a, b) };
}

/** Compass bearing from a to b, degrees 0..360 (0 = north, 90 = east). */
export function bearingOf(a: LL, b: LL): number {
  const r = Math.PI / 180, la1 = a[0] * r, la2 = b[0] * r, dl = (b[1] - a[1]) * r;
  const y = Math.sin(dl) * Math.cos(la2), x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dl);
  return Math.round(((Math.atan2(y, x) / r) + 360) % 360);
}

/** km along the track of the point on it nearest to (lat, lon) (a flat projection per stretch: stretches are short). */
export function snapKm(t: Track, lat: number, lon: number): number {
  let best = Infinity, bestKm = 0;
  const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57;
  for (let i = 0; i < t.path.length - 1; i++) {
    const [aLat, aLon] = t.path[i], [bLat, bLon] = t.path[i + 1];
    const ax = (aLon - lon) * kx, ay = (aLat - lat) * ky, bx = (bLon - lon) * kx, by = (bLat - lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + dx * f, ay + dy * f);
    if (d < best) { best = d; bestKm = t.cum[i] + (t.cum[i + 1] - t.cum[i]) * f; }
  }
  return bestKm;
}

/**
 * Where the train is on the track. An estimate (a place on the straight line between two stops, from the timetable)
 * keeps its share of that stretch between the same two stations on the track, so it follows the curves; a live or GPS
 * place goes to the nearest point of the track.
 */
export function kmOnTrack(t: Track, stops: Stop[] | undefined, lat: number, lon: number, kind: 'live' | 'estimate' | 'gps'): number {
  if (t.real && kind === 'estimate' && stops && stops.length >= 2) {
    const p = placeOnRoute(stops, lat, lon);
    const a = p && stops[p.segment], b = p && stops[p.segment + 1];
    const ka = a && t.stns.find((s) => currentCode(s.code) === currentCode(a.code))?.km;
    const kb = b && t.stns.find((s) => currentCode(s.code) === currentCode(b.code))?.km;
    if (p && typeof ka === 'number' && typeof kb === 'number' && kb >= ka) return ka + (kb - ka) * p.t;
  }
  return snapKm(t, lat, lon);
}

export interface TrainOnTrack { legId: string; lat: number; lon: number; km: number; bearing: number; track: Track }
/**
 * The marker's place moved onto its leg's track, with the direction of travel. Null when the leg has no track.
 * `fix`: the phone's own GPS fix. Offline the marker is that fix already put on the straight line between two stops;
 * on a real track the fix itself is snapped instead, so a curve away from that straight line does not move the train.
 */
export function trainOnTrack(legs: LegView[], m: { lat: number; lon: number; kind: 'live' | 'estimate' | 'gps'; legId?: string } | null | undefined, fix?: { lat: number; lon: number } | null): TrainOnTrack | null {
  if (!m) return null;
  const leg = legs.find((l) => l.id === m.legId);
  const t = leg && legTrack(leg);
  if (!leg || !t) return null;
  const src = m.kind === 'gps' && t.real && fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lon) ? fix : m;
  const at = pointAt(t, kmOnTrack(t, leg.stops, src.lat, src.lon, m.kind));
  return { legId: leg.id, ...at, track: t };
}

/** A station counts as passed once the train is this close past it or beyond (km). */
export const PASSED_KM = 0.3;

export interface NextStation {
  code: string; name: string; km: number; etaAt?: number; platform?: { no: string; live: boolean };
  /** where the passenger gets down from this train */
  getDown: boolean;
  /** the stop after it */
  then?: { code: string; name: string };
  /** a station the train passes without stopping before the next stop */
  passing?: { code: string; name: string; km: number };
}

/**
 * The next stop of the train on this leg (where it halts), how far along the track, when it is expected there (its
 * timetable time + `delayMin`), its platform when known (live at the passenger's own stations, else the timetable's),
 * the stop after it, and a station passed without stopping before it. Undefined at the end of the leg.
 */
export function nextStation(leg: Pick<LegView, 'to' | 'platformTo' | 'schedArr'>, t: Track, km: number, delayMin: number | undefined): NextStation | undefined {
  const ahead = t.stns.filter((s) => s.km > km + PASSED_KM);
  const halts = ahead.filter((s) => s.halt);
  const n = halts[0];
  if (!n) return undefined;
  const isTo = currentCode(n.code) === currentCode(leg.to);
  const sched = n.arr ?? n.dep ?? (isTo ? leg.schedArr : undefined);
  const platform = isTo && leg.platformTo ? leg.platformTo : n.platform ? { no: n.platform, live: false } : undefined;
  const pass = ahead.find((s) => !s.halt && s.km < n.km);
  return {
    code: n.code, name: n.name, km: Math.max(0, n.km - km), getDown: isTo,
    ...(sched !== undefined ? { etaAt: sched + (delayMin ?? 0) * 60_000 } : {}),
    ...(platform ? { platform } : {}),
    ...(halts[1] ? { then: { code: halts[1].code, name: halts[1].name } } : {}),
    ...(pass ? { passing: { code: pass.code, name: pass.name, km: Math.max(0, pass.km - km) } } : {}),
  };
}

/** The part of the track behind the train (drawn grey), and which stations are passed. */
export function passedPart(t: Track, km: number): { line: LL[]; passed: Set<number> } {
  const line: LL[] = [];
  for (let i = 0; i < t.path.length && t.cum[i] <= km; i++) line.push(t.path[i]);
  if (line.length && km > 0) { const p = pointAt(t, km); line.push([p.lat, p.lon]); }
  return { line: line.length >= 2 ? line : [], passed: new Set(t.stns.filter((s) => s.km <= km + PASSED_KM).map((s) => s.i)) };
}
