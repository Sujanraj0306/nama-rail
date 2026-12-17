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
