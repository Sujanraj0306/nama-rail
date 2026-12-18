/**
 * "Your station is coming": alerts about 20 and about 10 minutes before the passenger gets down
 * (each change station and the final destination). Plain arithmetic, like the risk level.
 */
import { scheduledAt, snapToRoute } from './geo';
import type { Alert } from './monitor';
import { latest, projectDelay } from './risk';
import { ConnectionResult, Leg, Level, Observation, Stop, Trip } from './types';

const MIN = 60_000;
const HOUR = 3_600_000;

/** Minutes before arrival at which an alert goes out. */
export const ARRIVAL_THRESHOLDS = [20, 10] as const;
export type ArrivalThreshold = (typeof ARRIVAL_THRESHOLDS)[number];
/** A fired station alerts again only after its ETA moves back out beyond this many minutes. */
export const REARM_BEYOND_MIN = 35;

export interface ArrivalTarget {
  /** stable per trip: train number + station, so re-numbered legs keep their state */
  key: string;
  index: number; // leg index in the trip
  legId: string;
  code: string;
  name: string;
  final: boolean;
  leg: Leg;
}

export interface ArrivalState {
  /** target key -> thresholds already sent (or skipped) */
  fired: Record<string, number[]>;
}
export const emptyArrivalState = (): ArrivalState => ({ fired: {} });

export interface ArrivalAlert {
  key: string;
  legId: string;
  code: string;
  name: string;
  final: boolean;
  threshold: ArrivalThreshold;
  /** minutes left when the alert fired (rounded, at least 1) */
  minutes: number;
  etaAt: number;
  time: number;
}

export interface ArrivalView { code: string; name: string; etaAt: number; minutesAway: number; final: boolean }

/** 'DARBHANGA JN' -> 'Darbhanga JN'. Codes and short tokens stay as they are. */
export function prettyStation(name: string): string {
  if (!/[a-z]/.test(name) && name.length > 4) return name.split(/\s+/).map((w) => (w.length > 2 ? w[0] + w.slice(1).toLowerCase() : w)).join(' ');
  return name;
}

/** Every station where the passenger gets down: each leg's `to`, the last one is the destination. */
export function arrivalTargets(trip: Trip, nameOf?: (code: string) => string | undefined): ArrivalTarget[] {
  return trip.legs.map((leg, i) => {
    const stopName = leg.stops?.find((s) => s.code === leg.to)?.name;
    return { key: `${leg.trainNo}>${leg.to}`, index: i, legId: leg.id, code: leg.to, name: prettyStation(nameOf?.(leg.to) ?? stopName ?? leg.to), final: i === trip.legs.length - 1, leg };
  });
}

/** Drop the stations after a missed (red) change: the passenger will not be on those trains. */
export function reachableTargets(targets: ArrivalTarget[], connections: ConnectionResult[] = []): ArrivalTarget[] {
  const broken = connections.filter((c) => c.level === 'red' || c.dependsOnPlanB).map((c) => c.index);
  const first = broken.length ? Math.min(...broken) : Infinity;
  return targets.filter((t) => t.index <= first);
}

/** Expected arrival at the leg's `to`: scheduled arrival plus projected delay. Undefined when the train is cancelled. */
export function etaFor(leg: Leg, obs: Observation[], now: number): number | undefined {
  if (leg.cancelled) return undefined;
  const o = latest(obs, leg.trainNo, now);
  if (o?.cancelled) return undefined;
  if (o?.arrivedAt) return o.arrivedAt;
  return leg.schedArr + projectDelay(obs, leg.trainNo, now, leg.schedArr) * MIN;
}

export interface GpsEta { etaAt: number; remainingKm: number; speedKmh: number; offRouteKm: number }

/**
 * Offline ETA from the phone's GPS: distance left along the route to `toCode` (default: last stop)
 * divided by the speed. With no usable speed (unknown or under 5 km/h, e.g. a halt) the
 * timetable's own pace for the rest of the route is used, which includes the halts.
 * Null when the point is off the route.
 */
export function etaFromGps(stops: Stop[], lat: number, lon: number, speedKmh: number | null | undefined, now: number, toCode?: string, maxOffKm = 3): GpsEta | null {
  const ti = toCode ? stops.findIndex((s) => s.code === toCode) : stops.length - 1;
  if (ti < 1) return null;
  const route = stops.slice(0, ti + 1);
  const snap = snapToRoute(route, lat, lon);
  if (snap.offRouteKm > maxOffKm) return null;
  const remainingKm = Math.max(0, snap.totalKm - snap.progressKm);
  const v = speedKmh != null && Number.isFinite(speedKmh) && speedKmh >= 5 ? Math.min(speedKmh, 160) : scheduleSpeed(route, snap, remainingKm);
  return { etaAt: now + (remainingKm / v) * HOUR, remainingKm, speedKmh: v, offRouteKm: snap.offRouteKm };
}

function scheduleSpeed(route: Stop[], snap: ReturnType<typeof snapToRoute>, remainingKm: number): number {
  const end = route[route.length - 1].arr ?? route[route.length - 1].dep;
  const at = scheduledAt(route, snap);
  if (end !== undefined && at !== undefined && end - at > MIN && remainingKm > 0.5) return clampSpeed(remainingKm / ((end - at) / HOUR));
  const start = route[0].dep ?? route[0].arr;
  if (end !== undefined && start !== undefined && end > start && snap.totalKm > 0) return clampSpeed(snap.totalKm / ((end - start) / HOUR));
  return 50;
}
const clampSpeed = (v: number) => Math.max(10, Math.min(160, v));

/**
 * One check. For each station, fire the nearest threshold the ETA has reached (and skip the bigger
 * ones), once. Jitter never repeats an alert; a station re-arms only when its ETA moves back out
 * beyond REARM_BEYOND_MIN. Nothing fires for a station already reached. Pure.
 */
export function arrivalStep(state: ArrivalState, targets: ArrivalTarget[], etas: (number | undefined)[], now: number): { state: ArrivalState; alerts: ArrivalAlert[] } {
  const fired: Record<string, number[]> = { ...state.fired };
  const alerts: ArrivalAlert[] = [];
  const asc = [...ARRIVAL_THRESHOLDS].sort((a, b) => a - b);
  targets.forEach((t, i) => {
    const eta = etas[i];
    if (eta === undefined || !Number.isFinite(eta)) return;
    const m = (eta - now) / MIN;
    const done = fired[t.key] ?? [];
    if (m > REARM_BEYOND_MIN) { if (done.length) delete fired[t.key]; return; }
    if (m < 0.5) return; // at the station or past it
    const th = asc.find((x) => m <= x + 0.5);
    if (th === undefined || done.includes(th)) return;
    fired[t.key] = [...new Set([...done, ...ARRIVAL_THRESHOLDS.filter((x) => x >= th)])].sort((a, b) => b - a);
    alerts.push({ key: t.key, legId: t.legId, code: t.code, name: t.name, final: t.final, threshold: th, minutes: Math.max(1, Math.round(m)), etaAt: Math.round(eta), time: now });
  });
  return { state: { fired }, alerts };
}

/** Targets still reachable and their ETAs from the feed. */
export function planArrivals(trip: Trip, obs: Observation[], now: number, connections?: ConnectionResult[], nameOf?: (code: string) => string | undefined) {
  const targets = reachableTargets(arrivalTargets(trip, nameOf), connections);
  return { targets, etas: targets.map((t) => etaFor(t.leg, obs, now)) };
}

/** Stations still ahead, for the trip view. */
export function upcomingArrivals(targets: ArrivalTarget[], etas: (number | undefined)[], now: number): ArrivalView[] {
  return targets.flatMap((t, i) => {
    const eta = etas[i];
    if (eta === undefined || !Number.isFinite(eta) || eta < now - MIN) return [];
    return [{ code: t.code, name: t.name, etaAt: Math.round(eta), minutesAway: Math.max(0, Math.round((eta - now) / MIN)), final: t.final }];
  });
}

/** Earliest ETA that still has an alert to send (lets a server check more often only when one is due). */
export function nextArrivalDue(state: ArrivalState, targets: ArrivalTarget[], etas: (number | undefined)[], now: number): number | undefined {
  let next: number | undefined;
  targets.forEach((t, i) => {
    const eta = etas[i];
    if (eta === undefined || eta <= now || (state.fired[t.key] ?? []).includes(Math.min(...ARRIVAL_THRESHOLDS))) return;
    if (next === undefined || eta < next) next = eta;
  });
  return next;
}

export function arrivalText(a: { name: string; minutes: number; final: boolean }, lang: 'en' | 'hi' = 'en'): string {
  if (lang === 'hi') return a.final ? `आप लगभग ${a.minutes} मिनट में ${a.name} पहुँचेंगे।` : `${a.name} लगभग ${a.minutes} मिनट में आएगा। उतरने की तैयारी करें।`;
  return a.final ? `You reach ${a.name} in about ${a.minutes} min.` : `${a.name} in about ${a.minutes} min. Get ready to get down.`;
}

/** Three lines like statusLine (head, text, link) for push and WhatsApp. No PNR, names or berth. */
export function arrivalLine(p: { name: string; minutes: number; final: boolean; link: string; lang?: 'en' | 'hi' }): string {
  const lang = p.lang ?? 'en';
  return `🚉 ${p.name} · ${p.minutes} ${lang === 'hi' ? 'मिनट' : 'min'}\n${arrivalText(p, lang)}\n${p.link}`;
}

/** As a trip alert (kind 'arrival'); `level` is the level shown beside it (the change's level, or green). */
export function arrivalAlert(a: ArrivalAlert, level: Level, lang: 'en' | 'hi' = 'en'): Alert {
  return {
    key: `arrive:${a.key}:${a.threshold}`, at: a.code, from: level, to: level, kind: 'arrival', reason: arrivalText(a, lang), time: a.time,
    arrival: { code: a.code, name: a.name, minutes: a.minutes, threshold: a.threshold, etaAt: a.etaAt, final: a.final },
  };
}

/** Rebuild the fired marks from alerts already sent (the phone does this before it goes offline). */
export function arrivalStateFromAlerts(alerts: { kind?: string; key?: string; arrival?: { threshold: number } }[]): ArrivalState {
  const fired: Record<string, number[]> = {};
  for (const a of alerts) {
    if (a.kind !== 'arrival' || !a.arrival || !a.key) continue;
    const key = a.key.replace(/^arrive:/, '').replace(/:\d+$/, '');
    fired[key] = [...new Set([...(fired[key] ?? []), ...ARRIVAL_THRESHOLDS.filter((x) => x >= a.arrival!.threshold)])].sort((x, y) => y - x);
  }
  return { fired };
}
