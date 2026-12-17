import { distKm, snapToRoute } from './geo';
import { Stop } from './types';

export interface CrowdPoint {
  device: string; // random per-trip id, never a person
  lat: number;
  lon: number;
  at: number;
}

export interface CrowdResult {
  progressKm: number;
  sharers: number;
  rejected: string[]; // devices whose latest point was dropped
  lat: number;
  lon: number;
}

/**
 * Combine anonymous points from passengers on one train.
 * Keeps each device's latest point within `windowMin`, drops points off the route or
 * moving impossibly fast, and needs at least `minAgree` points within `agreeKm` of the median.
 */
export function aggregate(stops: Stop[], points: CrowdPoint[], now: number, o = { windowMin: 10, offKm: 3, maxKmh: 160, agreeKm: 5, minAgree: 2 }): CrowdResult | null {
  const byDev = new Map<string, CrowdPoint[]>();
  for (const p of points) if (p.at <= now && p.at >= now - o.windowMin * 60_000) {
    if (!byDev.has(p.device)) byDev.set(p.device, []);
    byDev.get(p.device)!.push(p);
  }
  const ok: { dev: string; km: number; lat: number; lon: number }[] = [];
  const rejected: string[] = [];
  for (const [dev, ps] of byDev) {
    ps.sort((a, b) => a.at - b.at);
    const last = ps[ps.length - 1];
    const prev = ps.length > 1 ? ps[ps.length - 2] : undefined;
    const snap = snapToRoute(stops, last.lat, last.lon);
    const hours = prev ? (last.at - prev.at) / 3_600_000 : 0;
    const tooFast = prev && hours > 0 && distKm(prev.lat, prev.lon, last.lat, last.lon) / hours > o.maxKmh;
    if (snap.offRouteKm > o.offKm || tooFast) { rejected.push(dev); continue; }
    ok.push({ dev, km: snap.progressKm, lat: last.lat, lon: last.lon });
  }
  if (ok.length < o.minAgree) return null;
  const sorted = [...ok].sort((a, b) => a.km - b.km);
  const med = sorted[Math.floor((sorted.length - 1) / 2)].km;
  const agree = ok.filter((p) => Math.abs(p.km - med) <= o.agreeKm);
  for (const p of ok) if (!agree.includes(p)) rejected.push(p.dev);
  if (agree.length < o.minAgree) return null;
  const mid = agree.sort((a, b) => a.km - b.km)[Math.floor((agree.length - 1) / 2)];
  return { progressKm: mid.km, sharers: agree.length, rejected, lat: mid.lat, lon: mid.lon };
}
