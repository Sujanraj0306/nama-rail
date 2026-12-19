import { Stop } from './types';

const R = 6371; // km

export function distKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toR = Math.PI / 180;
  const dLat = (lat2 - lat1) * toR, dLon = (lon2 - lon1) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toR) * Math.cos(lat2 * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export interface Snap {
  segment: number; // index of stop the segment starts at
  t: number; // 0..1 along that segment
  offRouteKm: number;
  progressKm: number; // distance along route from first stop
  totalKm: number;
}

/** Snap a GPS point to the straight-line route through the stops. */
export function snapToRoute(stops: Stop[], lat: number, lon: number): Snap {
  // local equirectangular projection around the point
  const k = Math.cos((lat * Math.PI) / 180);
  const P = (s: { lat: number; lon: number }) => [s.lon * k * 111.32, s.lat * 110.57] as const;
  const [px, py] = P({ lat, lon });
  let best: Snap = { segment: 0, t: 0, offRouteKm: Infinity, progressKm: 0, totalKm: 0 };
  let acc = 0;
  const segLen: number[] = [];
  for (let i = 0; i < stops.length - 1; i++) segLen.push(distKm(stops[i].lat, stops[i].lon, stops[i + 1].lat, stops[i + 1].lon));
  const total = segLen.reduce((a, b) => a + b, 0);
  for (let i = 0; i < stops.length - 1; i++) {
    const [ax, ay] = P(stops[i]);
    const [bx, by] = P(stops[i + 1]);
    const dx = bx - ax, dy = by - ay;
    const L2 = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
    const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (d < best.offRouteKm) best = { segment: i, t, offRouteKm: d, progressKm: acc + t * segLen[i], totalKm: total };
    acc += segLen[i];
  }
  return best;
}

/** Scheduled time (epoch ms) at a snapped point, interpolating between stop times. */
export function scheduledAt(stops: Stop[], snap: Snap): number | undefined {
  const a = stops[snap.segment], b = stops[snap.segment + 1];
  const ta = a.dep ?? a.arr, tb = b.arr ?? b.dep;
  if (ta === undefined || tb === undefined) return undefined;
  return ta + (tb - ta) * snap.t;
}

/** Delay implied by being at a GPS point at time `now`. */
export function delayFromGps(stops: Stop[], lat: number, lon: number, now: number, maxOffKm = 3): { delayMin: number; progress: number } | null {
  const s = snapToRoute(stops, lat, lon);
  if (s.offRouteKm > maxOffKm) return null;
  const sched = scheduledAt(stops, s);
  if (sched === undefined) return null;
  return { delayMin: Math.round((now - sched) / 60_000), progress: s.totalKm ? s.progressKm / s.totalKm : 0 };
}

/** Distance along the route at each stop, from the first stop (km). */
export function cumulativeKm(stops: { lat: number; lon: number }[]): number[] {
  const out = [0];
  for (let i = 1; i < stops.length; i++) out.push(out[i - 1] + distKm(stops[i - 1].lat, stops[i - 1].lon, stops[i].lat, stops[i].lon));
  return out;
}

/**
 * How far a GPS fix may be from the straight line between two halts and still count as on the route. The real track
 * bends away from that line, more on a long stretch (halts can be 100+ km apart): 3 km, or 15% of the stretch, at most 25 km.
 */
export function routeToleranceKm(segmentKm: number): number {
  return Math.max(3, Math.min(25, segmentKm * 0.15));
}

/**
 * The wider band a fix may be in when its place also fits the train's time (the caller checks that): on a long non-stop
 * stretch the track runs 50-60 km from the straight line (Rajdhani NDLS-CNB via Tundla and Etawah). 40% of the stretch,
 * at most 80 km, never less than routeToleranceKm.
 */
export function routeCorridorKm(segmentKm: number): number {
  return Math.max(routeToleranceKm(segmentKm), Math.min(80, segmentKm * 0.4));
}

/** Past the first or the last stop the line ends: a fix beyond it counts only this close to that station. */
export const ROUTE_END_KM = 5;

/** Where the train is on its route: the point on the line, the last stop passed and the next one. */
export interface RoutePlace {
  lat: number; lon: number;
  progress: number; // 0..1 of the route length
  progressKm: number; totalKm: number;
  segment: number; t: number; // the stretch stops[segment] -> stops[segment + 1], and how far along it (0..1)
  offRouteKm: number; // 0 for a place from the timetable
  /** within routeToleranceKm of the line (and not beyond either end) */
  onRoute: boolean;
  /** within routeCorridorKm of the line (and not beyond either end): usable when the time also fits */
  nearRoute: boolean;
  /** index of the last stop reached (within 300 m counts as reached), -1 before the first */
  lastIdx: number;
  /** index of the next stop, undefined at the end of the route */
  nextIdx?: number;
  kmToNext?: number;
}

function placeAt(stops: Stop[], cum: number[], km: number, offRouteKm: number, onRoute: boolean, nearRoute = onRoute): RoutePlace {
  const totalKm = cum[cum.length - 1] ?? 0;
  const at = Math.max(0, Math.min(totalKm, km));
  let seg = 0;
  while (seg < stops.length - 2 && cum[seg + 1] < at) seg++;
  const len = (cum[seg + 1] ?? 0) - (cum[seg] ?? 0);
  const t = len > 0 ? Math.max(0, Math.min(1, (at - cum[seg]) / len)) : 0;
  const a = stops[seg], b = stops[Math.min(seg + 1, stops.length - 1)];
  let lastIdx = -1;
  for (let i = 0; i < cum.length; i++) if (cum[i] <= at + 0.3) lastIdx = i;
  const nextIdx = lastIdx + 1 < stops.length ? lastIdx + 1 : undefined;
  return {
    lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t,
    progress: totalKm ? at / totalKm : 0, progressKm: at, totalKm, segment: seg, t, offRouteKm, onRoute, nearRoute,
    lastIdx, nextIdx, kmToNext: nextIdx === undefined ? undefined : Math.max(0, cum[nextIdx] - at),
  };
}

/**
 * A GPS fix placed on the route (straight lines between the stops): the snapped point, the last stop passed and the
 * next one. `onRoute` is false when the fix is farther from the line than `routeToleranceKm` for that stretch;
 * `nearRoute` uses the wider `routeCorridorKm`. A fix that falls before the first stop or after the last one counts
 * only within ROUTE_END_KM of that station (approaching the change station on train 1 is not train 2's route).
 * Null for a route of fewer than 2 stops.
 */
export function placeOnRoute(stops: Stop[], lat: number, lon: number): RoutePlace | null {
  if (stops.length < 2) return null;
  const s = snapToRoute(stops, lat, lon);
  const cum = cumulativeKm(stops);
  const segKm = cum[s.segment + 1] - cum[s.segment];
  const beyond = (s.segment === 0 && s.t === 0) || (s.segment === stops.length - 2 && s.t === 1);
  const ok = (km: number) => s.offRouteKm <= (beyond ? Math.min(km, ROUTE_END_KM) : km);
  return placeAt(stops, cum, cum[s.segment] + segKm * s.t, s.offRouteKm, ok(routeToleranceKm(segKm)), ok(routeCorridorKm(segKm)));
}

/** The place at a share (0..1) of the route's length, e.g. from the timetable and the last known delay. */
export function placeAtProgress(stops: Stop[], progress: number): RoutePlace | null {
  if (stops.length < 2) return null;
  const cum = cumulativeKm(stops);
  return placeAt(stops, cum, Math.max(0, Math.min(1, progress)) * cum[cum.length - 1], 0, true);
}

/** Delay at a place on the route: time of the fix minus the timetable's time there (minutes). */
export function delayAtPlace(stops: Stop[], place: RoutePlace, at: number): number | undefined {
  const sched = scheduledAt(stops, { segment: place.segment, t: place.t, offRouteKm: place.offRouteKm, progressKm: place.progressKm, totalKm: place.totalKm });
  return sched === undefined ? undefined : Math.round((at - sched) / 60_000);
}

/**
 * Offline estimate: assume the train keeps the last known delay and runs to schedule.
 * Returns the progress (0..1) along the route at `now`.
 */
export function estimateProgress(stops: Stop[], lastDelayMin: number, now: number): number {
  const t = now - lastDelayMin * 60_000; // equivalent scheduled time
  const times = stops.map((s) => s.dep ?? s.arr ?? 0);
  if (t <= times[0]) return 0;
  if (t >= times[times.length - 1]) return 1;
  const segLen: number[] = [];
  for (let i = 0; i < stops.length - 1; i++) segLen.push(distKm(stops[i].lat, stops[i].lon, stops[i + 1].lat, stops[i + 1].lon));
  const total = segLen.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const ta = stops[i].dep ?? stops[i].arr!, tb = stops[i + 1].arr ?? stops[i + 1].dep!;
    if (t <= tb) return (acc + segLen[i] * Math.max(0, Math.min(1, (t - ta) / (tb - ta || 1)))) / total;
    acc += segLen[i];
  }
  return 1;
}
