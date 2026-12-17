/**
 * Offline mode: when the network drops, re-run the same risk engine on the phone using
 * the cached trip, the last known delays and the phone's GPS.
 */
import { delayFromGps, emptyState, estimateProgress, Level, MonitorState, Observation, rank, tick, Trip } from '@nama/engine';
import type { TripView } from './api';

export interface LocalFix { lat: number; lon: number; at: number }

export function localEvaluate(v: TripView, realNow: number, savedAt: number, fix: LocalFix | null, state: MonitorState = emptyState()) {
  // demo trips run on a fast clock; keep it moving offline too
  const now = v.demo ? v.now + (realNow - savedAt) * (v.speed || 30) : realNow;
  const trip: Trip = { id: v.token, legs: v.legs.map((l) => ({ ...l, stops: l.stops })) };
  const obs: Observation[] = [];
  let source: 'gps' | 'estimate' = 'estimate';
  let progress: number | undefined;
  for (const l of v.legs) {
    if (l.delayMin !== undefined && l.dataAt) obs.push({ trainNo: l.trainNo, at: l.dataAt, delayMin: l.delayMin, source: (l.source as any) ?? 'feed' });
  }
  const running = v.legs.find((l) => now >= l.schedDep && now <= l.schedArr + (l.delayMin ?? 0) * 60_000 + 3_600_000);
  if (running?.stops?.length) {
    const g = fix && !v.demo ? delayFromGps(running.stops, fix.lat, fix.lon, fix.at) : null;
    if (g) { obs.push({ trainNo: running.trainNo, at: fix!.at, delayMin: g.delayMin, source: 'gps', progress: g.progress }); source = 'gps'; progress = g.progress; }
    else {
      const last = running.delayMin ?? 0;
      obs.push({ trainNo: running.trainNo, at: now, delayMin: last, source: 'estimate' });
      progress = estimateProgress(running.stops, last, now);
    }
  }
  const r = tick(trip, obs, now, state);
  // Without live data, never show a better level than the last one the server confirmed.
  if (source === 'estimate') r.result.connections.forEach((c, i) => {
    const prev = v.connections[i];
    if (prev && rank(prev.level) > rank(c.level)) { c.level = prev.level; c.alertLevel = prev.alertLevel; }
  });
  r.result.level = r.result.connections.reduce((l, c) => (c.dependsOnPlanB || rank(c.level) <= rank(l) ? l : c.level), 'green' as Level);
  return { now, source, progress, runningLegId: running?.id, ...r };
}
