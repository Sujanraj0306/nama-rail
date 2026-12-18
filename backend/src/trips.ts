import { randomBytes } from 'node:crypto';
import { Alert, aggregate, ArrivalState, emptyState, extractPnrs, Leg, maskPnr, MonitorState, Observation, planArrivals, tick, Trip, upcomingArrivals } from '@nama/engine';
import { ACTIVE, get, put, query, ttl } from './db';
import { DEMO_SPEED, demoNow, demoObservations, demoTrip } from './demo';
import { legFromPnr, liveStatus, pnrStatus, schedule, station } from './rail';
import { pnrsFromText } from './llm';
import { queueHotels } from './recovery';

export interface TripMeta {
  pk: string; sk: 'META'; token: string; code: string; createdAt: number; lang: 'en' | 'hi';
  legs: Leg[]; state: MonitorState; demo?: { t0: number; createdAt: number }; alerts: Alert[]; ended?: boolean;
  /** "your station is coming" alerts already sent, and the next ETA with one still due (see arrivals.ts) */
  arrival?: ArrivalState & { next?: number };
}

const B62 = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = (n: number) => Array.from(randomBytes(n), (b) => B62[b % B62.length]).join('');
const M = 60_000;

export class UserError extends Error { constructor(msg: string, public status = 400) { super(msg); } }

async function save(t: TripMeta) {
  await put(t as any);
  const end = Math.max(...t.legs.map((l) => l.schedArr), t.createdAt) + 6 * 3_600_000;
  await put({ pk: ACTIVE, sk: t.token, end, ttl: Math.floor(end / 1000) + 86400 });
  for (const l of t.legs.slice(0, -1)) await queueHotels(l.to); // hotels near each change station, fetched by the tick
}
export const load = (token: string) => get<TripMeta>(`TRIP#${token}`, 'META');

async function legsFromInput(text: string | undefined, pnrs: string[] | undefined, startIdx: number): Promise<Leg[]> {
  let list = pnrs?.filter((p) => /^\d{10}$/.test(p)) ?? [];
  if (!list.length && text) list = extractPnrs(text);
  if (!list.length && text && text.length > 20) list = await pnrsFromText(text);
  if (!list.length) throw new UserError('No 10-digit PNR found. Paste the booking SMS or type the PNR.');
  const legs: Leg[] = [];
  for (const [i, p] of list.entries()) {
    const info = await pnrStatus(p);
    if (!info) throw new UserError(`Could not look up PNR ${maskPnr(p)} right now. Try again in a minute, or use the demo trip.`, 502);
    const stops = await schedule(info.trainNo, info.date);
    legs.push(legFromPnr(info, `L${startIdx + i + 1}`, stops));
  }
  return legs;
}

export function sortAndCheck(legs: Leg[]): { legs: Leg[]; warnings: string[] } {
  const sorted = [...legs].sort((a, b) => a.schedDep - b.schedDep);
  const warnings: string[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (a.to !== b.from) {
      const sa = station(a.to), sb = station(b.from);
      const far = sa && sb ? Math.hypot(sa.lat - sb.lat, sa.lon - sb.lon) > 0.3 : true;
      warnings.push(far ? `Train ${a.trainNo} ends at ${a.to} but train ${b.trainNo} starts at ${b.from}. Check the order.` : `You change stations in the same city (${a.to} → ${b.from}). We allow extra time to cross town.`);
    }
  }
  return { legs: sorted, warnings };
}

export async function createTrip(input: { text?: string; pnrs?: string[]; demo?: boolean; lang?: 'en' | 'hi' }) {
  const token = rnd(16), code = 'NR-' + rnd(4).toUpperCase();
  const now = Date.now();
  let legs: Leg[]; let demo: TripMeta['demo'];
  if (input.demo) { demo = { t0: now, createdAt: now }; legs = demoTrip(token, now).legs; }
  else legs = await legsFromInput(input.text, input.pnrs, 0);
  const { legs: sorted, warnings } = sortAndCheck(legs);
  const t: TripMeta = { pk: `TRIP#${token}`, sk: 'META', token, code, createdAt: now, lang: input.lang ?? 'en', legs: sorted, state: emptyState(), demo, alerts: [] };
  await save(t);
  await put({ pk: `CODE#${code}`, sk: 'META', token, ttl: ttl(30) });
  return { token, code, warnings };
}

export async function addLegs(token: string, input: { text?: string; pnrs?: string[] }) {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  if (t.demo) throw new UserError('Demo trips cannot take real PNRs. Start a new trip.');
  if (t.legs.length >= 8) throw new UserError('A trip can have up to 8 trains.');
  const more = await legsFromInput(input.text, input.pnrs, t.legs.length);
  const known = new Set(t.legs.map((l) => l.pnr));
  const { legs, warnings } = sortAndCheck([...t.legs, ...more.filter((l) => !known.has(l.pnr))]);
  t.legs = legs.map((l, i) => ({ ...l, id: l.id ?? `L${i + 1}` }));
  await save(t);
  return { warnings };
}

export async function removeLeg(token: string, legId: string) {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  t.legs = t.legs.filter((l) => l.id !== legId);
  t.state = emptyState();
  await save(t);
}

export const tripNow = (t: TripMeta, real = Date.now()) => (t.demo ? demoNow(t.demo.t0, t.demo.createdAt, real) : real);

export async function observations(t: TripMeta, now: number): Promise<Observation[]> {
  if (t.demo) return demoObservations({ id: t.token, legs: t.legs }, t.demo.t0, now);
  const rows = await query<{ obs: Observation }>(`TRIP#${t.token}`, 'OBS#', { since: `OBS#${new Date(now - 12 * 3_600_000).toISOString()}` });
  return rows.map((r) => r.obs);
}

/** Fetch fresh feed data for legs that are running or about to run. */
export async function refreshFeed(t: TripMeta, now = Date.now()) {
  if (t.demo) return;
  for (const l of t.legs) {
    if (now < l.schedDep - 3 * 3_600_000 || now > l.schedArr + 6 * 3_600_000) continue;
    const startDay = Math.max(0, Math.floor((now - l.schedDep) / 86_400_000));
    const o = await liveStatus(l.trainNo, startDay);
    if (o) await put({ pk: `TRIP#${t.token}`, sk: `OBS#${new Date(o.at).toISOString()}#${l.id}`, obs: o, ttl: ttl(3) });
  }
}

export async function evaluate(t: TripMeta, realNow = Date.now()) {
  const now = tripNow(t, realNow);
  const obs = await observations(t, now);
  const trip: Trip = { id: t.token, legs: t.legs };
  // shared positions improve train 1's reading when present
  for (const l of t.legs) if (l.stops?.length) {
    const pts = await query<any>(`CROWD#${l.trainNo}#${new Date(l.schedDep).toISOString().slice(0, 10)}`, undefined, { limit: 200 });
    const agg = aggregate(l.stops, pts.map((p) => p.pt), now);
    if (agg) obs.push({ trainNo: l.trainNo, at: now, delayMin: crowdDelay(l, agg.progressKm, now), source: 'crowd' });
  }
  return { now, obs, ...tick(trip, obs, now, t.state) };
}

function crowdDelay(l: Leg, progressKm: number, now: number): number {
  // scheduled time at this distance along the route, interpolated by distance
  const s = l.stops!;
  let acc = 0;
  for (let i = 0; i < s.length - 1; i++) {
    const d = Math.hypot((s[i + 1].lat - s[i].lat) * 110.6, (s[i + 1].lon - s[i].lon) * 101.8);
    if (acc + d >= progressKm) {
      const ta = s[i].dep ?? s[i].arr!, tb = s[i + 1].arr ?? s[i + 1].dep!;
      return Math.round((now - (ta + (tb - ta) * ((progressKm - acc) / (d || 1)))) / M);
    }
    acc += d;
  }
  return 0;
}

/** Public view: never includes PNRs or phone numbers. */
export function view(t: TripMeta, ev: Awaited<ReturnType<typeof evaluate>>) {
  const latestBy = (trainNo: string) => ev.obs.filter((o) => o.trainNo === trainNo).sort((a, b) => b.at - a.at)[0];
  const arr = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  return {
    token: t.token, code: t.code, demo: !!t.demo, speed: t.demo ? DEMO_SPEED : 1, now: ev.now, lang: t.lang, level: ev.result.level,
    legs: t.legs.map((l) => { const o = latestBy(l.trainNo); return { id: l.id, pnr: l.pnr ? maskPnr(l.pnr) : undefined, trainNo: l.trainNo, trainName: l.trainName, from: l.from, to: l.to, fromName: station(l.from)?.name, toName: station(l.to)?.name, schedDep: l.schedDep, schedArr: l.schedArr, stops: l.stops?.map(({ code, name, lat, lon, arr, dep }) => ({ code, name, lat, lon, arr, dep })), delayMin: o?.delayMin, source: o?.source, dataAt: o?.at, cancelled: o?.cancelled }; }),
    connections: ev.result.connections,
    alerts: t.alerts.slice(-10),
    /** stations still ahead where the passenger gets down (none after a missed change) */
    arrivals: upcomingArrivals(arr.targets, arr.etas, ev.now),
  };
}
