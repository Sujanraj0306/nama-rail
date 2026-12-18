import { ConnectionResult, Leg, Level, Observation, Options, Trip, rank, worst } from './types';
import { cityRelation, Coords, crossTownMin, currentCode } from './cities';

import junctions from '../data/junctions.json';

const MIN = 60_000;
const HOUR = 3_600_000;

/** Big stations in every zone, whatever the 2016 data says: terminals and junctions where changing platforms takes long. */
const ALL_ZONES = [
  // south
  'MAS', 'MS', 'TBM', 'SBC', 'YPR', 'SMVB', 'SC', 'HYB', 'KCG', 'BZA', 'VSKP', 'TVC', 'ERS', 'CBE', 'MDU', 'TPJ', 'MAQ',
  // west and central
  'CSMT', 'LTT', 'BCT', 'MMCT', 'DR', 'BDTS', 'PUNE', 'NGP', 'BPL', 'ADI', 'BRC', 'ST', 'JP', 'JU',
  // east and north-east
  'HWH', 'SDAH', 'KOAA', 'BBS', 'GHY', 'RNC', 'R',
  // the original northern list
  'NDLS', 'DLI', 'ANVT', 'NZM', 'LKO', 'LJN', 'CNB', 'PRYJ', 'DDU', 'MFP', 'PNBE', 'GKP', 'BSB', 'HWH', 'MGS', 'ALD',
];

/**
 * Busy stations need more time to change platforms: stations where 60+ express trains stop in the 2016 timetable
 * (scripts/build-junctions.mjs), the list above, and the current codes of renamed ones.
 */
export const BIG_JUNCTIONS = new Set<string>([...junctions.codes, ...ALL_ZONES].flatMap((c) => [c, currentCode(c)]));

/**
 * Minutes needed to change from a train arriving at `at` to a train leaving `nextFrom`:
 * same station 30 at a big junction, else 15; another station of the same city: the cross-town time (75 min, longer in
 * Mumbai, Kolkata and Delhi); different cities: null, the change is impossible. When the positions are unknown
 * (no coordinates and no city group) the cross-town time is assumed.
 */
export function defaultTransfer(at: string, nextFrom: string, coords?: Coords): number | null {
  const r = cityRelation(at, nextFrom, coords);
  if (r === 'same-station') return BIG_JUNCTIONS.has(currentCode(at)) ? 30 : 15;
  if (r === 'different') return null;
  return crossTownMin(at, nextFrom);
}

export function levelForMargin(marginMin: number): Level {
  if (marginMin < 0) return 'red';
  if (marginMin < 20) return 'orange';
  if (marginMin <= 60) return 'amber';
  return 'green';
}

/** Latest observation for a train at or before `now`. */
export function latest(obs: Observation[], trainNo: string, now: number): Observation | undefined {
  let best: Observation | undefined;
  for (const o of obs) {
    if (o.trainNo !== trainNo || o.at > now) continue;
    if (!best || o.at > best.at) best = o;
  }
  return best;
}

/**
 * Projected delay at arrival: current delay plus growth if the delay has been rising.
 * Growth rate is the slope over the readings of the last ~90 minutes, clamped to [0, cap].
 */
export function projectDelay(obs: Observation[], trainNo: string, now: number, arrivalAt: number, cap = 45): number {
  const mine = obs.filter((o) => o.trainNo === trainNo && o.at <= now && o.at >= now - 90 * MIN).sort((a, b) => a.at - b.at);
  const cur = latest(obs, trainNo, now);
  if (!cur) return 0;
  const base = cur.delayMin;
  if (mine.length < 3) return base;
  const first = mine[0];
  const hours = (cur.at - first.at) / HOUR;
  if (hours <= 0.2) return base;
  const slope = Math.min(cap, Math.max(0, (cur.delayMin - first.delayMin) / hours));
  const hoursLeft = Math.max(0, (arrivalAt + base * MIN - now) / HOUR);
  // assume half of the recent growth continues, at most one extra hour
  return Math.round(base + Math.min(60, slope * hoursLeft * 0.5));
}

function fmtDelay(m: number): string {
  if (m <= 0) return 'on time';
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} h ${r} min late` : `${r} min late`;
}

const stopOf = (l: Leg, code: string) => l.stops?.find((s) => s.code === code);

export function evaluateConnection(trip: Trip, i: number, obs: Observation[], now: number, opt: Options = {}): ConnectionResult {
  const a: Leg = trip.legs[i];
  const b: Leg = trip.legs[i + 1];
  const coords: Coords = (c) => opt.coords?.(c) ?? stopOf(a, c) ?? stopOf(b, c);
  const t = opt.transferMin ? opt.transferMin(a.to, b.from) : defaultTransfer(a.to, b.from, coords);
  // different cities: no transfer time makes this change possible; the arithmetic below uses 0 and the level is red
  const impossible = t === null || !Number.isFinite(t);
  const transfer = impossible ? 0 : (t as number);
  const stale = opt.staleAfterMin ?? 45;
  const oa = latest(obs, a.trainNo, now);
  const ob = latest(obs, b.trainNo, now);

  const projected = projectDelay(obs, a.trainNo, now, a.schedArr, opt.maxGrowthPerHour);
  let expectedArr = a.schedArr + projected * MIN;
  if (oa?.arrivedAt) expectedArr = oa.arrivedAt;
  const nextDelay = Math.max(0, ob?.delayMin ?? 0);
  let expectedDep = b.schedDep + nextDelay * MIN;
  if (ob?.departedAt) expectedDep = ob.departedAt;

  const margin = Math.round((expectedDep - expectedArr) / MIN - transfer);
  let level = levelForMargin(margin);
  // A projection alone never says "Missed": red needs the current delay (or facts) to break it.
  const curArr = oa?.arrivedAt ?? a.schedArr + Math.max(0, oa?.delayMin ?? 0) * MIN;
  const currentMargin = Math.round((expectedDep - curArr) / MIN - transfer);
  if (level === 'red' && currentMargin >= 0) level = 'orange';
  let reason: string;

  const cancelled = a.cancelled || b.cancelled || oa?.cancelled || ob?.cancelled;
  const dataAge = oa ? Math.round((now - oa.at) / MIN) : Infinity;
  // Only "uncertain" while train A is actually running and we have lost track of it.
  const running = now >= a.schedDep && !oa?.arrivedAt && now <= expectedArr + 30 * MIN;
  const uncertain = !impossible && running && (dataAge > stale || oa?.source === 'estimate');
  const name = (code: string) => opt.stationName?.(code) ?? stopOf(a, code)?.name ?? stopOf(b, code)?.name ?? code;

  // Different cities (city groups, else more than ~30 km apart from the legs' own stop lists): no transfer time makes this work.
  if (impossible) {
    level = 'red';
    reason = `Train ${a.trainNo} ends at ${name(a.to)} but train ${b.trainNo} starts at ${name(b.from)}: different cities. This change is not possible; check the tickets.`;
  } else if (cancelled) {
    level = 'red';
    reason = `${a.cancelled || oa?.cancelled ? `Train ${a.trainNo}` : `Train ${b.trainNo}`} is cancelled.`;
  } else if (ob?.departedAt && (!oa?.arrivedAt || ob.departedAt < oa.arrivedAt + transfer * MIN)) {
    level = 'red';
    reason = `Train ${b.trainNo} has left ${b.from}.`;
  } else {
    // no reading yet is not "on time": say where the times come from
    reason = oa ? `Train ${a.trainNo} is ${fmtDelay(Math.max(0, oa.delayMin))}` : `No live report for train ${a.trainNo} yet; times are from the timetable`;
    if (projected > (oa?.delayMin ?? 0) + 5) reason += ' and still losing time';
    reason += '.';
    if (nextDelay > 0) reason += ` Train ${b.trainNo} is also ${fmtDelay(nextDelay)}.`;
  }
  const alertLevel: Level = level; // uncertainty alone does not trigger an alert
  if (uncertain && rank(level) < rank('amber')) level = 'amber';
  if (uncertain) reason += oa?.source === 'estimate' ? ' No live data: estimated from the saved timetable.' : !oa ? ' This is an estimate.' : ` Last update ${dataAge} min ago; this is an estimate.`;

  // Decide-by: 60 min before the projected arrival, but never in the past.
  const decideBy = rank(level) >= rank('orange') ? Math.max(now, expectedArr - 60 * MIN) : undefined;

  return {
    index: i, at: a.to, level, marginMin: margin, expectedArr, expectedDep,
    projectedDelayMin: projected, nextDelayMin: nextDelay, uncertain, dataAgeMin: dataAge,
    reason, decideBy, dependsOnPlanB: false, alertLevel, ...(impossible ? { impossible: true } : {}),
  };
}

export interface TripResult {
  connections: ConnectionResult[];
  level: Level; // worst connection, green if none
}

export function evaluateTrip(trip: Trip, obs: Observation[], now: number, opt: Options = {}): TripResult {
  const connections: ConnectionResult[] = [];
  let broken = false;
  for (let i = 0; i < trip.legs.length - 1; i++) {
    const r = evaluateConnection(trip, i, obs, now, opt);
    r.dependsOnPlanB = broken;
    if (r.level === 'red') broken = true;
    connections.push(r);
  }
  const level = connections.reduce<Level>((l, c) => (c.dependsOnPlanB ? l : worst(l, c.level)), 'green');
  return { connections, level };
}
