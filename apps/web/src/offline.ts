/**
 * Offline mode: when the network drops, re-run the same risk engine on the phone using
 * the cached trip, the last known delays and the phone's GPS.
 */
import {
  Alert, ArrivalAlert, ArrivalState, arrivalStateFromAlerts, arrivalStep, ArrivalView, cumulativeKm, delayAtPlace, estimateProgress, etaFromGps,
  Level, MonitorState, Observation, placeAtProgress, placeOnRoute, planArrivals, rank, RoutePlace, Stop, tick, TRANSFER, Trip, upcomingArrivals,
} from '@nama/engine';
import type { LegView, TripView } from './api';
import { gpsQuality, type GpsFix, type GpsQuality } from './gps';

export type LocalFix = GpsFix;
const M = 60_000, H = 3_600_000;

/** The leg the train is on by the clock: from its departure to an hour after its arrival with the last known delay. */
export function legByClock(v: TripView, now: number, mem?: GpsMemory): LegView | undefined {
  return v.legs.find((l) => now >= l.schedDep && now <= l.schedArr + lastKnownDelay(l, mem).delayMin * M + H);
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

/** The delay GPS last showed on each leg (legId -> minutes and when): the "last known delay" when GPS turns weak. */
export type GpsMemory = Record<string, { delayMin: number; at: number }>;
/** A GPS memory older than this is forgotten. */
export const GPS_MEMORY_MS = 6 * H;
/** A fix in the wider corridor (routeCorridorKm) counts only when its delay is within this of the last known one. */
export const CORRIDOR_DELAY_FIT_MIN = 120;
/** Mid-route, GPS never makes a train more than this early (straight lines and station coordinates are rough). */
export const MAX_EARLY_MIN = 5;
/** Within this of the last stop, an early arrival is allowed (trains often arrive early at the end). */
const FINAL_EARLY_KM = 15;

/** The last known delay of a leg: what GPS showed, or the server's reading, whichever is newer. */
export function lastKnownDelay(l: LegView, mem?: GpsMemory): { delayMin: number; at?: number; gps: boolean } {
  const g = mem?.[l.id], srv = l.delayMin !== undefined ? { delayMin: l.delayMin, at: l.dataAt } : undefined;
  if (g && (!srv || g.at >= (srv.at ?? 0))) return { ...g, gps: true };
  return { delayMin: srv?.delayMin ?? 0, at: srv?.at, gps: false };
}

/**
 * Which leg a good fix is on, where, and the delay it shows. A fix within routeToleranceKm of a leg's line counts; one
 * in the wider corridor counts only when its delay fits the last known one (within 2 h). When it fits more than one leg,
 * the one whose delay is closest to its last known delay wins, the earlier leg on a tie. Delays are never negative
 * before the leg's departure, and never more than 5 min early mid-route.
 */
export function matchGps(v: TripView, now: number, fix: GpsFix, mem?: GpsMemory): { leg: LegView; place: RoutePlace; delayMin: number } | null {
  let best: { leg: LegView; place: RoutePlace; delayMin: number; score: number } | null = null;
  for (const l of v.legs) {
    if ((l.stops?.length ?? 0) < 2 || now < l.schedDep - H || now > l.schedArr + 12 * H) continue;
    const p = placeOnRoute(l.stops!, fix.lat, fix.lon);
    if (!p?.nearRoute) continue;
    let d = delayAtPlace(l.stops!, p, fix.at);
    if (d === undefined) continue;
    if (d < 0) {
      // waiting at the start (or at any station before its departure time) is not running early
      const cum = cumulativeKm(l.stops!);
      const waiting = fix.at < l.schedDep || (p.lastIdx >= 0 && p.progressKm - cum[p.lastIdx] < 1);
      if (waiting) d = 0;
      else if (p.totalKm - p.progressKm > FINAL_EARLY_KM) d = Math.max(d, -MAX_EARLY_MIN);
    }
    const expect = lastKnownDelay(l, mem).delayMin;
    if (!p.onRoute && Math.abs(d - expect) > CORRIDOR_DELAY_FIT_MIN) continue;
    const score = Math.abs(d - expect);
    if (!best || score < best.score) best = { leg: l, place: p, delayMin: d, score };
  }
  return best && { leg: best.leg, place: best.place, delayMin: best.delayMin };
}

export function localEvaluate(v: TripView, realNow: number, savedAt: number, fix: GpsFix | null, state?: MonitorState, memIn?: GpsMemory) {
  // demo trips run on a fast clock; keep it moving offline too
  const now = v.demo ? v.now + (realNow - savedAt) * (v.speed || 30) : realNow;
  const trip: Trip = { id: v.token, legs: v.legs.map((l) => ({ ...l, stops: l.stops })) };
  const obs: Observation[] = [];
  const mem: GpsMemory = Object.fromEntries(Object.entries(memIn ?? {}).filter(([id, m]) => !v.demo && realNow - m.at < GPS_MEMORY_MS && v.legs.some((l) => l.id === id)));
  let source: 'gps' | 'estimate' = 'estimate';
  for (const l of v.legs) {
    if (l.delayMin !== undefined && l.dataAt) obs.push({ trainNo: l.trainNo, at: l.dataAt, delayMin: l.delayMin, source: (l.source as any) ?? 'feed' });
    // what GPS showed on this train earlier stays an observation (a weak fix or a switch of legs never resets it)
    const g = mem[l.id];
    if (g && g.at > (l.dataAt ?? 0)) obs.push({ trainNo: l.trainNo, at: g.at, delayMin: g.delayMin, source: 'gps' });
  }
  // the demo runs on its own clock, so a real GPS cannot place it
  const gps: GpsQuality = v.demo ? 'none' : gpsQuality(fix, realNow);
  let running = legByClock(v, now, mem);
  let place: RoutePlace | null = null;
  let delayMin: number | undefined;
  const m = fix && gps === 'good' ? matchGps(v, now, fix, mem) : null;
  if (m && fix) {
    running = m.leg; place = m.place; delayMin = m.delayMin; source = 'gps';
    mem[m.leg.id] = { delayMin: m.delayMin, at: fix.at };
    obs.push({ trainNo: m.leg.trainNo, at: fix.at, delayMin: m.delayMin, source: 'gps', progress: m.place.progress });
  }
  if (!place && running?.stops && running.stops.length >= 2) {
    // weak, stale or no GPS: the timetable with the last known delay (GPS's own if newer than the server's)
    const last = lastKnownDelay(running, mem);
    obs.push({ trainNo: running.trainNo, at: now, delayMin: last.delayMin, source: 'estimate' });
    place = placeAtProgress(running.stops, estimateProgress(running.stops, last.delayMin, now));
    delayMin = last.gps || running.delayMin !== undefined ? last.delayMin : undefined;
  }
  const before = state ?? seedMonitorState(v);
  // a change by road keeps the road time the server knew (else the engine estimates from the stations' positions);
  // the view's roadMin already counts providerTimeFactor, which the engine applies again: undo it here
  const road = (a: string, b: string) => v.connections.map((c) => c.transfer).find((x) => x?.from === a && x.to === b && x.source !== 'estimate');
  const r = tick(trip, obs, now, before, { road: (a, b) => { const x = road(a, b); return x && { km: x.km, min: x.roadMin / TRANSFER.providerTimeFactor, source: x.source }; } });
  // a guess never announces good news: with no GPS place, a level only eases once GPS or the server confirms it
  if (source === 'estimate') r.alerts = r.alerts.filter((a) => {
    if (a.kind !== 'better') return true;
    if (a.key) r.state.conn[a.key] = before.conn[a.key] ?? r.state.conn[a.key];
    return false;
  });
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
  return { now, source, gps, offRoute, place, progress: place?.progress, delayMin, runningLegId: running?.id, obs, mem, ...r };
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

/** Where to draw the train, and what the label says. live: RailKit's Live Train Map (a station-level reading). */
export type MarkerKind = 'live' | 'estimate' | 'gps';
export interface TrainMarker { lat: number; lon: number; kind: MarkerKind; legId: string; at?: number }
export const LIVE_POSITION_MAX_AGE_MS = 15 * M;
/** A new live reading is shown as "Live position" this long after the phone first sees it, then the estimate moves on. */
export const LIVE_SNAP_MS = 75_000;
/** A live reading this far (km) behind the estimate is not a step back: the estimate stays. */
const LIVE_BEHIND_KM = 1;
const ms = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' ? Date.parse(x) : NaN);

/** The live reading's place on its leg (progress 0..1 along the stops) and the delay it implies. */
function livePlace(leg: LegView, p: NonNullable<TripView['position']>, at: number): { progress: number; km: number; delayMin?: number } | null {
  if (!leg.stops || leg.stops.length < 2) return null;
  const pl = placeOnRoute(leg.stops, p.lat, p.lon);
  if (!pl) return null;
  const d = Number.isFinite(at) ? delayAtPlace(leg.stops, pl, at) : undefined;
  return { progress: pl.progress, km: pl.progressKm, delayMin: d === undefined ? undefined : Math.max(-MAX_EARLY_MIN, d) };
}

/**
 * Online: where the train is now.
 * - A good phone GPS fix on the route (not a test replay) beats everything ('gps').
 * - The Live Train Map gives the station the train is at or last passed (`at`: when that changed). A NEW reading
 *   (first seen by the phone under LIVE_SNAP_MS ago) that is not behind the estimate is shown as it is ('live').
 * - Otherwise the timetable with the current delay (the leg's, else the one the live reading implies) moves the train
 *   on ('estimate'), never behind the last live station: a reading that is older than a minute does not freeze the icon.
 * `seenAt`: when the phone first saw this live reading (default: the reading's own time).
 */
export function onlineMarker(v: TripView, now: number, realNow: number, o: { seenAt?: number; fix?: GpsFix | null; mem?: GpsMemory } = {}): TrainMarker | null {
  if (!v.demo && o.fix && gpsQuality(o.fix, realNow) === 'good') {
    const g = matchGps(v, now, o.fix, o.mem);
    if (g) return { lat: g.place.lat, lon: g.place.lon, kind: 'gps', legId: g.leg.id };
  }
  const p = v.position;
  const pLeg = p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? v.legs.find((l) => l.id === p.legId) : undefined;
  const pAt = p ? ms(p.at) : NaN, sweep = p ? ms(p.sweepAt ?? p.at) : NaN;
  const fresh = !!pLeg && Number.isFinite(sweep) && realNow - sweep <= LIVE_POSITION_MAX_AGE_MS;
  const leg = fresh ? pLeg : legByClock(v, now);
  if (!leg) return null;
  const lp = fresh && p ? livePlace(leg, p, pAt) : null;
  const liveNew = fresh && p && realNow - (o.seenAt ?? (Number.isFinite(pAt) ? pAt : sweep)) <= LIVE_SNAP_MS;
  if (!leg.stops || leg.stops.length < 2) {
    return fresh && p ? { lat: p.lat, lon: p.lon, kind: 'live', legId: leg.id, at: Number.isFinite(pAt) ? pAt : sweep } : null;
  }
  const delay = leg.delayMin ?? lp?.delayMin ?? 0;
  let prog = estimateProgress(leg.stops, delay, now);
  if (lp && prog < lp.progress) {
    // the train is further on than the timetable says: go on from the live station at the timetable's pace since then
    // (or the delay the reading implies, whichever is further), so the icon never waits at the station
    const since = Number.isFinite(pAt) ? Math.max(0, estimateProgress(leg.stops, delay, now) - estimateProgress(leg.stops, delay, Math.min(now, pAt))) : 0;
    prog = Math.max(lp.progress + since, lp.delayMin !== undefined ? estimateProgress(leg.stops, lp.delayMin, now) : 0);
  }
  const total = cumulativeKm(leg.stops).slice(-1)[0] || 1;
  if (lp && liveNew && p && lp.km >= prog * total - LIVE_BEHIND_KM) return { lat: p.lat, lon: p.lon, kind: 'live', legId: leg.id, at: Number.isFinite(pAt) ? pAt : sweep };
  if (lp) prog = Math.max(prog, lp.progress); // never behind the last live station
  const pl = placeAtProgress(leg.stops, prog);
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

/** How long a shown arrival alert blocks the same one again (offline, back online, offline again). */
export const SEEN_FOR_MS = 3 * H;
const levelKey = (sig: string) => sig.slice(0, sig.lastIndexOf(':'));
/**
 * Alerts to show now. A level change: unless the last level alerted for that change (by this phone since the saved
 * copy, else the server's latest alert in it) is the same level; a real change back to an earlier level is a new alert.
 * An arrival alert ("Lucknow in 20 min"): never one the server sent or this phone showed in the last 3 h.
 */
export function freshLocalAlerts(cands: LocalAlert[], seen: Record<string, number>, server: TripView['alerts'], realNow: number, savedAt = 0): LocalAlert[] {
  const sent = new Set(server.map(serverSig));
  const out: LocalAlert[] = [];
  const lastLevel = (key: string): string | undefined => {
    const mine = out.filter((x) => x.kind === 'level' && levelKey(x.sig) === key).pop();
    if (mine) return mine.sig;
    const phone = Object.entries(seen).filter(([k, t]) => !k.startsWith('arrive:') && levelKey(k) === key && t >= savedAt).sort((x, y) => x[1] - y[1]).pop();
    if (phone) return phone[0];
    const srv = server.filter((x) => x.kind !== 'arrival' && x.key === key).sort((x, y) => x.time - y.time).pop();
    return srv && levelKey(serverSig(srv)) === key ? serverSig(srv) : undefined;
  };
  for (const a of cands) {
    if (a.kind === 'level') { if (lastLevel(levelKey(a.sig)) === a.sig) continue; }
    else if (sent.has(a.sig) || realNow - (seen[a.sig] ?? -Infinity) < SEEN_FOR_MS || out.some((x) => x.sig === a.sig)) continue;
    out.push(a);
  }
  return out;
}

/** What the phone keeps between renders and reloads while offline (per trip and saved copy), and what it has shown. */
export interface OffState {
  savedAt: number; mon: MonitorState; arr?: ArrivalState; alerts: LocalAlert[];
  /** when the alert state last moved (real time): at most once a minute, like the server's tick */
  stepAt?: number;
}
/** The alert state (hysteresis, arrival thresholds) moves at most this often; the map and panel move on every fix. */
export const STEP_EVERY_MS = 60_000;
export const stepDue = (st: Pick<OffState, 'stepAt'>, realNow: number) => st.stepAt === undefined || realNow - st.stepAt >= STEP_EVERY_MS || realNow < st.stepAt;
export function offStateFor(saved: OffState | null | undefined, v: TripView, savedAt: number): OffState {
  // a newer saved copy means the server has spoken since: start again from its levels
  return saved && saved.savedAt === savedAt && saved.mon ? saved : { savedAt, mon: seedMonitorState(v), alerts: [] };
}
export const pruneSeen = (seen: Record<string, number>, realNow: number) => Object.fromEntries(Object.entries(seen).filter(([, t]) => realNow - t < SEEN_FOR_MS));
export const pruneMemory = (mem: GpsMemory | null | undefined, realNow: number): GpsMemory => Object.fromEntries(Object.entries(mem ?? {}).filter(([, m]) => realNow - m.at < GPS_MEMORY_MS));
