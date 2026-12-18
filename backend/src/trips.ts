import { randomBytes } from 'node:crypto';
import { Alert, aggregate, ArrivalState, cityOf, cityRelation, currentCode, defaultTransfer, emptyState, extractPnrs, groupLegs, Leg, maskPnr, MonitorState, Observation, planArrivals, Stop, tick, Trip, upcomingArrivals } from '@nama/engine';
import { ACTIVE, del, get, put, query, ttl } from './db';
import { DEMO_SPEED, demoNow, demoObservations, demoTrip } from './demo';
import { UserError } from './errors';
import { istToEpoch, istYmd, legFromPnr, liveFeed, PnrInfo, pnrStatus, schedule, ScheduleSource, station, TripLeg, within } from './rail';
import { pnrsFromImage, pnrsFromText } from './llm';
import { queueHotels } from './recovery';
import { addDays, istDate, validYmd } from './search';
import { oldSchedule, oldTrainName } from './timetable';

export { UserError };
/** A leg as stored on a trip (rail.ts): ticket class, run date, where its stop times came from, and when. */
export type { ScheduleSource, TripLeg };

export interface TripMeta {
  pk: string; sk: 'META'; token: string; code: string; createdAt: number; lang: 'en' | 'hi';
  legs: TripLeg[]; state: MonitorState; demo?: { t0: number; createdAt: number }; alerts: Alert[]; ended?: boolean;
  /** tracking (live status fetches, alerts) starts here: 2 h before the first train unless the user starts it */
  trackingFrom?: number;
  /** Live data (realdata): when the feed was last asked, and an honest note when it failed. */
  feedAt?: number; dataNote?: string;
  /** account id when the trip belongs to a signed-in user (set by the auth unit) */
  owner?: string;
  /** "your station is coming" alerts already sent, and the next ETA with one still due (see arrivals.ts) */
  arrival?: ArrivalState & { next?: number };
}

const B62 = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = (n: number) => Array.from(randomBytes(n), (b) => B62[b % B62.length]).join('');
const M = 60_000, H = 3_600_000, DAY = 86_400_000;
export const MAX_LEGS = 8;
export const OLD_TIMETABLE_NOTE = 'Old timetable (2016), check times';

async function save(t: TripMeta) {
  await put(t as any);
  const end = Math.max(...t.legs.map((l) => l.schedArr), t.createdAt) + 6 * 3_600_000;
  await put({ pk: ACTIVE, sk: t.token, end, ttl: Math.floor(end / 1000) + 86400 });
  for (const l of t.legs.slice(0, -1)) await queueHotels(l.to); // hotels near each change station, fetched by the hotels function
}
export const load = (token: string) => get<TripMeta>(`TRIP#${token}`, 'META');

async function legsFromInput(text: string | undefined, pnrs: string[] | undefined, startIdx: number, started = Date.now()): Promise<TripLeg[]> {
  let list = pnrs?.filter((p) => /^\d{10}$/.test(p)) ?? [];
  if (!list.length && text) list = extractPnrs(text);
  if (!list.length && text && text.length > 20) list = await pnrsFromText(text);
  if (!list.length) throw new UserError('No 10-digit PNR found. Paste the booking SMS or type the PNR.');
  return legsFromPnrs(list, startIdx, started);
}

/** Time left for schedule lookups inside one request (API Gateway allows 29 s). */
const REQUEST_BUDGET = 26_000;

/** `started` is when the request began: reading a picture or an SMS with the AI helper uses up part of the budget. */
async function legsFromPnrs(list: string[], startIdx: number, started = Date.now()): Promise<TripLeg[]> {
  if (list.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  // in parallel, and the timetable only while time is left: a PNR lookup alone can take 10-25 s.
  // Without a current timetable the 2016 timetable fills in (labelled); without either the leg keeps the ticket's own times.
  return Promise.all(list.map(async (p, i) => {
    const info = await pnrStatus(p);
    if (!info) throw new UserError(`Could not look up PNR ${maskPnr(p)} right now. Try again in a minute, or use the demo trip.`, 502);
    const live = await within(schedule(info.trainNo, info.date, info.from).catch(() => null), Math.max(1_000, started + REQUEST_BUDGET - Date.now()));
    // checkedAt stays unset until a live reading arrives (refreshFeed): it is the time of the last live check
    if (live) return legFromPnr(info, `L${startIdx + i + 1}`, live.stops, live.runDate);
    const ymd = toYmd(info.date);
    const old = ymd ? fitToTicket(aligned(oldSchedule(info.trainNo, ymd), info.from, ymd), info) : null;
    if (old) {
      const leg: TripLeg = { ...legFromPnr(info, `L${startIdx + i + 1}`, old.stops, old.runDate), scheduleSource: 'timetable2016' };
      if (info.schedArr && leg.stops?.length) { leg.schedArr = info.schedArr; leg.stops[leg.stops.length - 1].arr = info.schedArr; }
      return leg;
    }
    return legFromPnr(info, `L${startIdx + i + 1}`);
  }));
}

/** 2016 times can be hours out: move them so the train leaves `from` exactly when the ticket says (the ticket is current). */
function fitToTicket(al: { stops: Stop[]; runDate: string } | null, info: PnrInfo): { stops: Stop[]; runDate: string } | null {
  const dep = al?.stops.find((s) => s.code === info.from)?.dep;
  if (!al || !info.schedDep || dep === undefined) return al;
  const off = info.schedDep - dep;
  const sh = (x?: number) => (x === undefined ? undefined : x + off);
  const stops = al.stops.map((s) => ({ ...s, arr: sh(s.arr), dep: sh(s.dep) }));
  const first = stops[0].dep ?? stops[0].arr;
  return { stops, runDate: first === undefined ? al.runDate : istYmd(first) };
}

/** 'YYYY-MM-DD' or 'DD-MM-YYYY' (or with slashes) -> 'YYYY-MM-DD', else null. */
function toYmd(d: string | undefined): string | null {
  const s = String(d ?? '').trim();
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s), b = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(s);
  const ymd = a ? `${a[1]}-${a[2]}-${a[3]}` : b ? `${b[3]}-${b[2]}-${b[1]}` : '';
  return validYmd(ymd) ? ymd : null;
}

/**
 * Shift a schedule by whole days so the train leaves `from` on dateYmd (schedules are anchored on the start date).
 * runDate is the date the run starts (first stop), which live status needs.
 */
function aligned(stops: Stop[] | null | undefined, from: string, dateYmd: string): { stops: Stop[]; runDate: string } | null {
  const i = stops ? stops.findIndex((s) => s.code === from) : -1;
  const dep = i >= 0 ? stops![i].dep : undefined;
  if (dep === undefined) return null;
  const days = Math.round((istToEpoch(dateYmd, '00:00') - istToEpoch(istDate(dep), '00:00')) / DAY);
  const sh = (x?: number) => (x === undefined ? undefined : x + days * DAY);
  const out = stops!.map((s) => ({ ...s, arr: sh(s.arr), dep: sh(s.dep) }));
  const first = out[0].dep ?? out[0].arr;
  return { stops: out, runDate: first === undefined ? dateYmd : istYmd(first) };
}

/** Stops from `from` to `to` (inclusive) leaving `from` on dateYmd, or null when the train does not run that way. */
function sliceTrip(stops: Stop[] | null | undefined, from: string, to: string, dateYmd: string): { stops: Stop[]; runDate: string } | null {
  const al = aligned(stops, from, dateYmd);
  if (!al) return null;
  const i = al.stops.findIndex((s) => s.code === from);
  const j = al.stops.findIndex((s, k) => k > i && s.code === to);
  if (j < 0) return null;
  const out = al.stops.slice(i, j + 1);
  const last = out[out.length - 1];
  if (last.arr === undefined) last.arr = last.dep;
  return last.arr === undefined ? null : { stops: out, runDate: al.runDate };
}

export interface TrainInput { trainNo: string; date: string; from: string; to: string; trainName?: string; cls?: string }
const CLASS_RE = /^(SL|3A|2A|1A|CC|3E|2S|EC)$/;

/** Track a train without a PNR (e.g. a searched route): current timetable (RailKit) first, then the 2016 timetable. */
async function legsFromTrains(trains: unknown): Promise<TripLeg[]> {
  if (!Array.isArray(trains) || !trains.length) throw new UserError('Add at least one train.');
  if (trains.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  const today = istDate(Date.now());
  const inputs = (trains as Partial<TrainInput>[]).map((x) => {
    const trainNo = String(x?.trainNo ?? '').trim(), date = String(x?.date ?? '').trim();
    const from = currentCode(String(x?.from ?? '')), to = currentCode(String(x?.to ?? '')); // old codes (CSTM) work too
    if (!/^\d{4,5}$/.test(trainNo)) throw new UserError('Train number must be 5 digits, like 12554.');
    if (!validYmd(date)) throw new UserError('Date must look like 2026-12-24.');
    if (date < addDays(today, -2) || date > addDays(today, 120)) throw new UserError('Pick a date from 2 days ago up to 120 days ahead.');
    if (!station(from) || !station(to) || from === to) throw new UserError(`Check the stations for train ${trainNo}: pick them from the list.`);
    const cls = typeof x?.cls === 'string' && CLASS_RE.test(x.cls.toUpperCase()) ? x.cls.toUpperCase() : undefined;
    return { trainNo, date, from, to, cls, trainName: x?.trainName };
  });
  const started = Date.now();
  return Promise.all(inputs.map(async ({ trainNo, date, from, to, cls, trainName }, n) => {
    let source: ScheduleSource = 'railkit';
    const live = await within(schedule(trainNo, date, from).catch(() => null), Math.max(1_000, started + REQUEST_BUDGET - Date.now()));
    let got = live ? sliceTrip(live.stops, from, to, date) : null;
    if (!got) { got = sliceTrip(oldSchedule(trainNo, date), from, to, date); source = 'timetable2016'; }
    if (!got) throw new UserError(`Could not find train ${trainNo} going from ${from} to ${to}. Check the train number and stations.`);
    const { stops, runDate } = got;
    const name = typeof trainName === 'string' && trainName.trim() ? trainName.trim().slice(0, 80) : (live?.trainName ?? oldTrainName(trainNo));
    const leg: TripLeg = { id: `L${n + 1}`, trainNo, trainName: name, from, to, schedDep: stops[0].dep!, schedArr: stops[stops.length - 1].arr!, stops, runDate, scheduleSource: source };
    if (cls) leg.cls = cls;
    return leg;
  }));
}

/** Ticket screenshot -> PNRs. */
async function pnrsFromPicture(image: unknown): Promise<string[]> {
  if (typeof image !== 'string' || !image.startsWith('data:image/')) throw new UserError('Send the ticket as a picture (PNG or JPEG).');
  let list: string[] | null;
  try { list = await pnrsFromImage(image); }
  catch (e) { throw new UserError(String((e as Error).message) === 'too-large' ? 'That picture is too large. Use one under 4 MB.' : 'Could not read that picture. Use a PNG or JPEG screenshot.'); }
  if (list === null) throw new UserError('Reading ticket pictures is not available right now. Type or paste the PNR instead.');
  if (!list.length) throw new UserError('No 10-digit PNR found in the picture. Type or paste the PNR instead.');
  return list;
}

const stationName = (code: string) => station(code)?.name ?? code;

export function sortAndCheck(legs: Leg[]): { legs: Leg[]; warnings: string[] } {
  const sorted = [...legs].sort((a, b) => a.schedDep - b.schedDep);
  const warnings: string[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    const rel = cityRelation(a.to, b.from, station);
    if (rel === 'same-station') continue;
    const at = stationName(a.to), next = stationName(b.from);
    if (rel === 'same-city') warnings.push(`You change stations in ${cityOf(a.to)?.name ?? 'the same city'} (${at} → ${next}). We allow ${defaultTransfer(a.to, b.from, station)} min to cross town.`);
    else if (rel === 'different') warnings.push(`Train ${a.trainNo} ends at ${at} but train ${b.trainNo} starts at ${next}: different cities. This change is not possible; check the tickets.`);
    else warnings.push(`Train ${a.trainNo} ends at ${a.to} but train ${b.trainNo} starts at ${b.from}. Check the order.`);
  }
  return { legs: sorted, warnings };
}

/** Tracking starts 2 h before the first train leaves. */
export const defaultTrackingFrom = (legs: Leg[]) => Math.min(...legs.map((l) => l.schedDep)) - 2 * H;
export const trackingStarted = (t: TripMeta, now = Date.now()) => !!t.demo || now >= (t.trackingFrom ?? defaultTrackingFrom(t.legs));

async function newTrip(legs: TripLeg[], opts: { lang?: 'en' | 'hi'; owner?: string; demo?: TripMeta['demo']; trackingFrom?: number }, token = rnd(16)): Promise<TripMeta> {
  const code = 'NR-' + rnd(4).toUpperCase();
  const now = Date.now();
  const t: TripMeta = {
    pk: `TRIP#${token}`, sk: 'META', token, code, createdAt: now, lang: opts.lang === 'hi' ? 'hi' : 'en', legs, state: emptyState(), demo: opts.demo, alerts: [],
    trackingFrom: opts.trackingFrom ?? defaultTrackingFrom(legs), owner: opts.owner,
  };
  await save(t);
  await put({ pk: `CODE#${code}`, sk: 'META', token, ttl: ttl(30) });
  return t;
}

const renumber = (legs: TripLeg[]) => legs.map((l, i) => ({ ...l, id: `L${i + 1}` }));

export interface CreateInput { text?: string; pnrs?: string[]; demo?: boolean; lang?: 'en' | 'hi'; trains?: TrainInput[]; image?: string; owner?: string }

/** New trip(s). Tickets that do not connect (different places or days) become separate trips; `token` is the first. */
export async function createTrip(input: CreateInput) {
  if (input.demo) {
    const token = rnd(16), now = Date.now();
    const t = await newTrip(demoTrip(token, now).legs, { lang: input.lang, owner: input.owner, demo: { t0: now, createdAt: now }, trackingFrom: now }, token);
    return { token: t.token, code: t.code, warnings: [] as string[], trips: [{ token: t.token, code: t.code }] };
  }
  const started = Date.now();
  let legs: TripLeg[];
  if (input.trains !== undefined) legs = await legsFromTrains(input.trains);
  else if (input.image !== undefined) legs = await legsFromPnrs(await pnrsFromPicture(input.image), 0, started);
  else legs = await legsFromInput(input.text, input.pnrs, 0, started);
  const groups = groupLegs(legs, station) as TripLeg[][];
  const warnings: string[] = [];
  if (groups.length > 1) warnings.push(`These tickets do not connect, so they are saved as ${groups.length} separate trips.`);
  const trips: { token: string; code: string }[] = [];
  for (const g of groups) {
    const { legs: sorted, warnings: w } = sortAndCheck(g);
    const t = await newTrip(renumber(sorted as TripLeg[]), { lang: input.lang, owner: input.owner });
    warnings.push(...w);
    trips.push({ token: t.token, code: t.code });
  }
  return { token: trips[0].token, code: trips[0].code, warnings, trips };
}

/** Start tracking now (otherwise it starts 2 h before the first train). */
export async function startTracking(token: string) {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  const now = Date.now();
  t.trackingFrom = Math.min(t.trackingFrom ?? defaultTrackingFrom(t.legs), now);
  await put(t as any);
  return { tracking: { from: t.trackingFrom, started: true } };
}

/** Copy alert subscriptions (push, WhatsApp) from one trip to another. */
async function copySubscriptions(from: string, to: string) {
  for (const prefix of ['PUSH#', 'WA#']) for (const r of await query<any>(`TRIP#${from}`, prefix)) await put({ ...r, pk: `TRIP#${to}` });
}

/** Legs from legId onward become a new trip. */
export async function splitTrip(token: string, legId: unknown) {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  if (t.demo) throw new UserError('The demo trip cannot be changed.');
  const i = t.legs.findIndex((l) => l.id === legId);
  if (i < 0) throw new UserError('Unknown train. Pick a train from this trip.');
  if (i === 0) throw new UserError('Pick a later train: the trip would be empty.');
  const rest = renumber(t.legs.slice(i));
  t.legs = t.legs.slice(0, i);
  t.state = emptyState();
  await save(t);
  const n = await newTrip(rest, { lang: t.lang, owner: t.owner });
  await copySubscriptions(t.token, n.token);
  return { token: n.token, code: n.code };
}

/** Merge trip b into trip a (b is removed). */
export async function mergeTrips(tokens: unknown) {
  if (!Array.isArray(tokens) || tokens.length !== 2 || !tokens.every((x) => typeof x === 'string' && x)) throw new UserError('Send two trip links to merge.');
  if (tokens[0] === tokens[1]) throw new UserError('Pick two different trips.');
  const [a, b] = await Promise.all(tokens.map((x) => load(x as string)));
  if (!a || !b) throw new UserError('Trip not found', 404);
  if (a.demo || b.demo) throw new UserError('The demo trip cannot be merged.');
  if (a.owner && b.owner && a.owner !== b.owner) throw new UserError('These trips belong to different accounts.', 403);
  if (a.legs.length + b.legs.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  const { legs, warnings } = sortAndCheck([...a.legs, ...b.legs]);
  a.legs = renumber(legs as TripLeg[]);
  a.state = emptyState();
  a.owner = a.owner ?? b.owner;
  a.trackingFrom = Math.min(a.trackingFrom ?? defaultTrackingFrom(a.legs), b.trackingFrom ?? defaultTrackingFrom(b.legs));
  await save(a);
  await copySubscriptions(b.token, a.token);
  for (const r of await query<{ phone: string }>(`TRIP#${b.token}`, 'WA#')) {
    const link = await get<{ token: string }>(`PHONE#${r.phone}`, 'META');
    if (link?.token === b.token) await put({ ...(link as any), pk: `PHONE#${r.phone}`, sk: 'META', token: a.token });
  }
  for (const r of await query<any>(`TRIP#${b.token}`)) await del(r.pk, r.sk);
  await del(ACTIVE, b.token);
  await del(`CODE#${b.code}`, 'META');
  return { token: a.token, code: a.code, warnings };
}

export async function addLegs(token: string, input: { text?: string; pnrs?: string[] }) {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  if (t.demo) throw new UserError('Demo trips cannot take real PNRs. Start a new trip.');
  if (t.legs.length >= MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  const more = await legsFromInput(input.text, input.pnrs, t.legs.length);
  const known = new Set(t.legs.map((l) => l.pnr));
  const { legs, warnings } = sortAndCheck([...t.legs, ...more.filter((l) => !known.has(l.pnr))]);
  t.legs = legs.map((l, i) => ({ ...l, id: l.id ?? `L${i + 1}` }));
  t.trackingFrom = Math.min(t.trackingFrom ?? Infinity, defaultTrackingFrom(t.legs)); // an earlier train moves the start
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

export const DATA_NOTE = 'Live data unavailable, showing timetable';
const FEED_EVERY = 5 * M;

/**
 * Live running status for a real trip once tracking has started (trackingFrom, else 2 h before the first train),
 * at most every 5 minutes. Never for demo trips. Sets t.dataNote when the source fails, clears it when it works.
 * The caller saves t. Returns true when it asked the feed.
 */
export async function refreshFeed(t: TripMeta, now = Date.now()): Promise<boolean> {
  if (t.demo || !t.legs.length) return false;
  if (!trackingStarted(t, now) || (t.feedAt && now - t.feedAt < FEED_EVERY)) return false; // no live calls before tracking starts (budget)
  t.feedAt = now;
  let failed = false, worked = false;
  await Promise.all(t.legs.map(async (l) => {
    if (l.arrivedAt || now < l.schedDep - 3 * H || now > l.schedArr + 6 * H) return;
    const r = await liveFeed(l.trainNo, l.runDate ?? istYmd(l.schedDep), { from: l.from, to: l.to }, now);
    if (r.obs) {
      worked = true;
      l.checkedAt = r.obs.at;
      if (r.obs.arrivedAt) l.arrivedAt = r.obs.arrivedAt; // stop asking about a train the passenger has left
      await put({ pk: `TRIP#${t.token}`, sk: `OBS#${new Date(r.obs.at).toISOString()}#${l.id}`, obs: r.obs, ttl: ttl(3) });
    } else if (r.failed && (r.reason !== 'api' || now >= l.schedDep)) failed = true; // "not available" before departure is normal
  }));
  if (failed) t.dataNote = DATA_NOTE;
  else if (worked) t.dataNote = undefined;
  return true;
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
  // station positions and names for the change rules (same city, or impossible between two cities)
  return { now, obs, ...tick(trip, obs, now, t.state, { coords: station, stationName: (c) => station(c)?.name }) };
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

/** Honest notes for a real trip: live data failed (realdata) and/or times from the 2016 timetable (trips). */
function dataNote(t: TripMeta): string | undefined {
  if (t.demo) return undefined;
  const notes = [t.dataNote, t.legs.some((l) => l.scheduleSource === 'timetable2016') ? OLD_TIMETABLE_NOTE : undefined].filter(Boolean);
  return notes.length ? notes.join('. ') : undefined;
}

/** Public view: never includes PNRs or phone numbers. */
export function view(t: TripMeta, ev: Awaited<ReturnType<typeof evaluate>>) {
  const latestBy = (trainNo: string) => ev.obs.filter((o) => o.trainNo === trainNo).sort((a, b) => b.at - a.at)[0];
  const trackingFrom = t.trackingFrom ?? defaultTrackingFrom(t.legs);
  const arr = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  return {
    tracking: { from: trackingFrom, started: trackingStarted(t) },
    dataNote: dataNote(t),
    token: t.token, code: t.code, demo: !!t.demo, speed: t.demo ? DEMO_SPEED : 1, now: ev.now, lang: t.lang, level: ev.result.level,
    legs: t.legs.map((l) => { const o = latestBy(l.trainNo); return { id: l.id, pnr: l.pnr ? maskPnr(l.pnr) : undefined, trainNo: l.trainNo, trainName: l.trainName, from: l.from, to: l.to, fromName: station(l.from)?.name, toName: station(l.to)?.name, schedDep: l.schedDep, schedArr: l.schedArr, stops: l.stops?.map(({ code, name, lat, lon, arr, dep }) => ({ code, name, lat, lon, arr, dep })), delayMin: o?.delayMin, source: o?.source, dataAt: o?.at, cancelled: o?.cancelled,
      scheduleSource: t.demo ? 'demo' : l.scheduleSource, checkedAt: t.demo ? undefined : l.checkedAt }; }),
    connections: ev.result.connections,
    alerts: t.alerts.slice(-10),
    /** stations still ahead where the passenger gets down (none after a missed change) */
    arrivals: upcomingArrivals(arr.targets, arr.etas, ev.now),
  };
}
