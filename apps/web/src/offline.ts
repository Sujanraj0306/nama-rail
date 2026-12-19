/**
 * Offline mode: when the network drops, re-run the same risk engine on the phone using
 * the cached trip, the last known delays and the phone's GPS.
 */
import { ArrivalState, arrivalStateFromAlerts, arrivalStep, delayFromGps, emptyState, estimateProgress, etaFromGps, Level, MonitorState, Observation, planArrivals, rank, tick, TRANSFER, Trip, upcomingArrivals } from '@nama/engine';
import type { TripView } from './api';

export interface LocalFix { lat: number; lon: number; at: number; speedKmh?: number }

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
  // a change by road keeps the road time the server knew (else the engine estimates from the stations' positions);
  // the view's roadMin already counts providerTimeFactor, which the engine applies again: undo it here
  const road = (a: string, b: string) => v.connections.map((c) => c.transfer).find((x) => x?.from === a && x.to === b && x.source !== 'estimate');
  const r = tick(trip, obs, now, state, { road: (a, b) => { const x = road(a, b); return x && { km: x.km, min: x.roadMin / TRANSFER.providerTimeFactor, source: x.source }; } });
  // Without live data, never show a better picture than the last one the server confirmed. One saved reading has no
  // trend (the server saw the train still losing time), so where the estimate looks better, the server's connection
  // stays: its level, projected arrival, time to change and decide-by, with the clock and the map marker moving on.
  if (source === 'estimate') r.result.connections.forEach((c, i) => {
    const prev = v.connections[i];
    if (!prev || (rank(prev.level) <= rank(c.level) && prev.marginMin >= c.marginMin)) return;
    const level = rank(prev.level) >= rank(c.level) ? prev.level : c.level;
    const note = c.uncertain && !/estimate/i.test(prev.reason) ? ' No live data: this is an estimate from the last update.' : '';
    Object.assign(c, {
      level, alertLevel: rank(prev.alertLevel) >= rank(c.alertLevel) ? prev.alertLevel : c.alertLevel,
      marginMin: prev.marginMin, expectedArr: prev.expectedArr, expectedDep: prev.expectedDep, projectedDelayMin: prev.projectedDelayMin,
      nextDelayMin: prev.nextDelayMin, decideBy: prev.decideBy === undefined ? c.decideBy : Math.max(now, prev.decideBy), reason: prev.reason + note,
    });
  });
  r.result.level = r.result.connections.reduce((l, c) => (c.dependsOnPlanB || rank(c.level) <= rank(l) ? l : c.level), 'green' as Level);
  return { now, source, progress, runningLegId: running?.id, obs, ...r };
}

/**
 * Offline "your station is coming": same thresholds as the server. The running leg's ETA comes from
 * the GPS (distance left / speed); other stations use the last known delay. Alerts the server already
 * sent (in the cached view) are never repeated.
 */
export function localArrivals(v: TripView, r: ReturnType<typeof localEvaluate>, fix: LocalFix | null, state?: ArrivalState) {
  const sent = arrivalStateFromAlerts(v.alerts);
  const fired = { ...sent.fired };
  for (const [k, list] of Object.entries(state?.fired ?? {})) fired[k] = [...new Set([...(fired[k] ?? []), ...list])];
  const trip: Trip = { id: v.token, legs: v.legs };
  const { targets, etas } = planArrivals(trip, r.obs, r.now, r.result.connections, (c) => v.legs.find((l) => l.to === c)?.toName);
  if (fix && !v.demo && r.now - fix.at <= 10 * 60_000) targets.forEach((t, i) => { // only a recent fix
    if (t.legId !== r.runningLegId || !t.leg.stops?.length) return;
    const g = etaFromGps(t.leg.stops, fix.lat, fix.lon, fix.speedKmh, fix.at, t.code);
    if (g) etas[i] = g.etaAt;
  });
  return { ...arrivalStep({ fired }, targets, etas, r.now), arrivals: upcomingArrivals(targets, etas, r.now) };
}
