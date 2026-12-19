/**
 * Offline mode: when the network drops, re-run the same risk engine on the phone using
 * the cached trip, the last known delays and the phone's GPS.
 */
import {
  Alert, ArrivalAlert, ArrivalState, arrivalStateFromAlerts, arrivalStep, ArrivalView, cumulativeKm, delayAtPlace, estimateProgress, etaFromGps,
  Level, MonitorState, Observation, placeAtProgress, placeOnRoute, planArrivals, rank, RoutePlace, Stop, tick, Trip, upcomingArrivals,
} from '@nama/engine';
import type { LegView, TripView } from './api';
import { gpsQuality, type GpsFix, type GpsQuality } from './gps';

export type LocalFix = GpsFix;
const M = 60_000, H = 3_600_000;

/** The leg the train is on by the clock: from its departure to an hour after its arrival with the last known delay. */
export function legByClock(v: TripView, now: number): LegView | undefined {
  return v.legs.find((l) => now >= l.schedDep && now <= l.schedArr + (l.delayMin ?? 0) * M + H);
}

/** Monitor state at the levels the server already alerted, so going offline never repeats the server's last alert. */
export function seedMonitorState(v: TripView): MonitorState {
  const conn: MonitorState['conn'] = {};
  for (const c of v.connections) {
    const a = v.legs[c.index], b = v.legs[c.index + 1];
    if (a && b && !c.dependsOnPlanB) conn[`${a.id}>${b.id}`] = { level: c.alertLevel };
  }
  return { conn };
}

export function localEvaluate(v: TripView, realNow: number, savedAt: number, fix: GpsFix | null, state?: MonitorState) {
  // demo trips run on a fast clock; keep it moving offline too
  const now = v.demo ? v.now + (realNow - savedAt) * (v.speed || 30) : realNow;
  const trip: Trip = { id: v.token, legs: v.legs.map((l) => ({ ...l, stops: l.stops })) };
  const obs: Observation[] = [];
  let source: 'gps' | 'estimate' = 'estimate';
  for (const l of v.legs) {
    if (l.delayMin !== undefined && l.dataAt) obs.push({ trainNo: l.trainNo, at: l.dataAt, delayMin: l.delayMin, source: (l.source as any) ?? 'feed' });
  }
  // the demo runs on its own clock, so a real GPS cannot place it
  const gps: GpsQuality = v.demo ? 'none' : gpsQuality(fix, realNow);
  let running = legByClock(v, now);
  let place: RoutePlace | null = null;
  let delayMin: number | undefined;
  if (fix && gps === 'good') {
    // the leg whose route the fix is on: the one the clock says first, then any near its time (a late train runs past it)
    const near = v.legs.filter((l) => (l.stops?.length ?? 0) >= 2 && now >= l.schedDep - H && now <= l.schedArr + 12 * H);
    for (const l of running ? [running, ...near.filter((x) => x !== running)] : near) {
      const p = placeOnRoute(l.stops!, fix.lat, fix.lon);
      if (!p?.onRoute) continue;
      let d = delayAtPlace(l.stops!, p, fix.at);
      if (d === undefined) continue;
      // standing at a station before its departure time is waiting there, not running early
      const atStop = p.lastIdx >= 0 && p.progressKm - cumulativeKm(l.stops!)[p.lastIdx] < 0.3;
      if (atStop && d < 0) d = 0;
      running = l; place = p; delayMin = d; source = 'gps';
      obs.push({ trainNo: l.trainNo, at: fix.at, delayMin: d, source: 'gps', progress: p.progress });
      break;
    }
  }
  if (!place && running?.stops && running.stops.length >= 2) {
    const last = running.delayMin ?? 0;
    obs.push({ trainNo: running.trainNo, at: now, delayMin: last, source: 'estimate' });
    place = placeAtProgress(running.stops, estimateProgress(running.stops, last, now));
    delayMin = running.delayMin;
  }
  const r = tick(trip, obs, now, state ?? seedMonitorState(v));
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
  // a good fix that is on no leg's route (not on the train yet, or the route is not known well): the timetable instead
  const offRoute = !!fix && gps === 'good' && source === 'estimate';
  return { now, source, gps, offRoute, place, progress: place?.progress, delayMin, runningLegId: running?.id, obs, ...r };
}
export type LocalResult = ReturnType<typeof localEvaluate>;

/**
 * ETA at a stop from a GPS fix. Distance over the GPS speed only for the last 30 km (no halts left to wait at); farther
 * away the timetable there plus the delay the GPS shows (14 h at today's speed would skip every halt).
 */
export const GPS_SPEED_KM = 30;
export function gpsEta(stops: Stop[], fix: GpsFix, code: string, delayMin: number, sched: number | undefined): number | undefined {
  const g = etaFromGps(stops, fix.lat, fix.lon, fix.speedKmh, fix.at, code, 30);
  if (g && (g.remainingKm <= GPS_SPEED_KM || sched === undefined)) return Math.round(g.etaAt);
  return sched === undefined ? undefined : sched + delayMin * M;
}

/**
 * Offline "your station is coming": same thresholds as the server. The running leg's ETA comes from
 * the GPS (distance left / speed); other stations use the last known delay. Alerts the server already
 * sent (in the cached view) are never repeated.
 */
export function localArrivals(v: TripView, r: LocalResult, fix: GpsFix | null, state?: ArrivalState) {
  const sent = arrivalStateFromAlerts(v.alerts);
  const fired = { ...sent.fired };
  for (const [k, list] of Object.entries(state?.fired ?? {})) fired[k] = [...new Set([...(fired[k] ?? []), ...list])];
  const trip: Trip = { id: v.token, legs: v.legs };
  const { targets, etas } = planArrivals(trip, r.obs, r.now, r.result.connections, (c) => v.legs.find((l) => l.to === c)?.toName);
  if (fix && r.source === 'gps') targets.forEach((t, i) => { // a good, recent fix on this leg's route
    if (t.legId !== r.runningLegId || !t.leg.stops?.length) return;
    const at = t.leg.stops.find((s) => s.code === t.code);
    const e = gpsEta(t.leg.stops, fix, t.code, r.delayMin ?? 0, at?.arr ?? t.leg.schedArr);
    if (e !== undefined) etas[i] = e;
  });
  return { ...arrivalStep({ fired }, targets, etas, r.now), arrivals: upcomingArrivals(targets, etas, r.now) };
}

/** What the offline panel shows: where the train is, the next stop, the get-down station, the delay and the change. */
export interface OfflineSummary {
  source: 'gps' | 'estimate';
  gps: GpsQuality;
  /** a good fix, but not on this trip's route */
  offRoute: boolean;
  /** the demo trip: sample data on its own clock, the phone's GPS is never used */
  demo: boolean;
  legId: string; trainNo: string; trainName?: string;
  last?: { code: string; name: string };
  next?: { code: string; name: string; km: number; etaAt?: number };
  getDown?: { code: string; name: string; km: number; etaAt?: number; final: boolean };
  /** estimated delay now (GPS), or the last known one */
  delayMin?: number;
  /** the last reading the server had */
  lastLive?: { delayMin: number; at: number };
  /** the change after this train and its level */
  change?: { code: string; name: string; level: Level };
}

export function offlineSummary(v: TripView, r: LocalResult, fix: GpsFix | null, arrivals?: ArrivalView[]): OfflineSummary | null {
  const i = v.legs.findIndex((l) => l.id === r.runningLegId);
  const leg = v.legs[i];
  const p = r.place;
  if (!leg?.stops || leg.stops.length < 2 || !p) return null;
  const stops = leg.stops, cum = cumulativeKm(stops);
  const eta = (code: string, sched: number | undefined) => {
    if (r.source === 'gps' && fix) return gpsEta(stops, fix, code, r.delayMin ?? 0, sched);
    return sched === undefined ? undefined : sched + (r.delayMin ?? 0) * M;
  };
  const last = p.lastIdx >= 0 ? stops[p.lastIdx] : undefined;
  const nx = p.nextIdx !== undefined ? stops[p.nextIdx] : undefined;
  const fi = stops.findIndex((s) => s.code === leg.to);
  const toIdx = fi > 0 ? fi : stops.length - 1;
  const c = r.result.connections.find((x) => x.index === i);
  const getDownKm = Math.max(0, cum[toIdx] - p.progressKm);
  return {
    source: r.source, gps: r.gps, offRoute: r.offRoute, demo: v.demo, legId: leg.id, trainNo: leg.trainNo, trainName: leg.trainName,
    last: last && { code: last.code, name: last.name },
    next: nx && nx.code !== leg.to ? { code: nx.code, name: nx.name, km: p.kmToNext ?? 0, etaAt: eta(nx.code, nx.arr ?? nx.dep) } : undefined,
    getDown: p.lastIdx >= toIdx ? undefined : {
      code: leg.to, name: leg.toName ?? stops[toIdx].name, km: getDownKm, final: i === v.legs.length - 1,
      etaAt: arrivals?.find((a) => a.code === leg.to)?.etaAt ?? eta(leg.to, stops[toIdx].arr ?? leg.schedArr),
    },
    delayMin: r.delayMin,
    lastLive: leg.delayMin !== undefined && leg.dataAt ? { delayMin: leg.delayMin, at: leg.dataAt } : undefined,
    change: c && !c.dependsOnPlanB ? { code: c.at, name: leg.toName ?? c.at, level: c.level } : undefined,
  };
}

/** Where to draw the train, and what the label says. live: RailKit's Live Train Map (under 15 min old). */
export type MarkerKind = 'live' | 'estimate' | 'gps';
export interface TrainMarker { lat: number; lon: number; kind: MarkerKind; legId: string; at?: number }
export const LIVE_POSITION_MAX_AGE_MS = 15 * M;
const ms = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' ? Date.parse(x) : NaN);

/** Online: the Live Train Map position when fresh, else the timetable with the last known delay at `now`. */
export function onlineMarker(v: TripView, now: number, realNow: number): TrainMarker | null {
  const p = v.position;
  if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && v.legs.some((l) => l.id === p.legId)) {
    const at = ms(p.sweepAt ?? p.at);
    if (Number.isFinite(at) && realNow - at <= LIVE_POSITION_MAX_AGE_MS) return { lat: p.lat, lon: p.lon, kind: 'live', legId: p.legId, at };
  }
  const leg = legByClock(v, now);
  if (!leg?.stops || leg.stops.length < 2) return null;
  const pl = placeAtProgress(leg.stops, estimateProgress(leg.stops, leg.delayMin ?? 0, now));
  return pl && { lat: pl.lat, lon: pl.lon, kind: 'estimate', legId: leg.id };
}

/** Offline: the GPS place on the route, or the timetable estimate. */
export function offlineMarker(r: LocalResult): TrainMarker | null {
  return r.place && r.runningLegId ? { lat: r.place.lat, lon: r.place.lon, kind: r.source === 'gps' ? 'gps' : 'estimate', legId: r.runningLegId } : null;
}

/** An alert the phone made with no network. sig: what it is about, the same words as the server's alert key. */
export interface LocalAlert {
  sig: string; kind: 'level' | 'arrival'; time: number; reason: string; src: 'gps' | 'estimate';
  to?: Level; arrival?: { code: string; name: string; minutes: number; final: boolean };
}
export const levelSig = (a: { key?: string; to: Level }) => `${a.key}:${a.to}`;
export const arrivalSig = (a: Pick<ArrivalAlert, 'key' | 'threshold'>) => `arrive:${a.key}:${a.threshold}`;
/** The server's alerts as signatures (arrival keys already read `arrive:<train>><code>:<threshold>`). */
export const serverSig = (a: TripView['alerts'][number]) => (a.kind === 'arrival' ? String(a.key) : levelSig(a));

/** time: the trip's clock (the demo's own); src: what the estimate came from */
export function localAlertsFrom(levels: Alert[], arrivals: ArrivalAlert[], time: number, src: 'gps' | 'estimate'): LocalAlert[] {
  return [
    ...levels.map((a) => ({ sig: levelSig(a), kind: 'level' as const, to: a.to, reason: a.reason, time, src })),
    ...arrivals.map((a) => ({ sig: arrivalSig(a), kind: 'arrival' as const, reason: '', time, src, arrival: { code: a.code, name: a.name, minutes: a.minutes, final: a.final } })),
  ];
}

/** Test mode: where the GPS replay starts (the running leg at its timetable place, else the next leg's start). Never on the demo. */
export function simStartFor(v: TripView | null, realNow: number): { stops: NonNullable<LegView['stops']>; progress: number } | null {
  if (!v || v.demo) return null;
  const leg = legByClock(v, realNow) ?? v.legs.find((l) => realNow < l.schedDep && (l.stops?.length ?? 0) >= 2);
  if (!leg?.stops || leg.stops.length < 2) return null;
  return { stops: leg.stops, progress: estimateProgress(leg.stops, leg.delayMin ?? 0, realNow) };
}

/** How long a shown alert blocks the same one again (offline, back online, offline again). */
export const SEEN_FOR_MS = 3 * H;
/** Alerts to show now: never one the server already sent (in the saved view), never one this phone showed in the last 3 h. */
export function freshLocalAlerts(cands: LocalAlert[], seen: Record<string, number>, server: TripView['alerts'], realNow: number): LocalAlert[] {
  const sent = new Set(server.map(serverSig));
  const out: LocalAlert[] = [];
  for (const a of cands) {
    if (sent.has(a.sig) || realNow - (seen[a.sig] ?? -Infinity) < SEEN_FOR_MS || out.some((x) => x.sig === a.sig)) continue;
    out.push(a);
  }
  return out;
}

/** What the phone keeps between renders and reloads while offline (per trip and saved copy), and what it has shown. */
export interface OffState { savedAt: number; mon: MonitorState; arr?: ArrivalState; alerts: LocalAlert[] }
export function offStateFor(saved: OffState | null | undefined, v: TripView, savedAt: number): OffState {
  // a newer saved copy means the server has spoken since: start again from its levels
  return saved && saved.savedAt === savedAt && saved.mon ? saved : { savedAt, mon: seedMonitorState(v), alerts: [] };
}
export const pruneSeen = (seen: Record<string, number>, realNow: number) => Object.fromEntries(Object.entries(seen).filter(([, t]) => realNow - t < SEEN_FOR_MS));
