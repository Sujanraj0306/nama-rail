import { randomBytes } from 'node:crypto';
import { Alert, aggregate, ArrivalState, changeRelation, cityOf, complete, CompleteTicket, currentCode, durText, emptyState, extractPnrs, groupLegs, kmText, Leg, maskPnr, MonitorState, Observation, parseTickets, planArrivals, prettyStation, RoadLookup, roundRoadMin, sameCity, Stop, TicketFields, tick, transferPlan, Trip, upcomingArrivals } from '@nama/engine';
import { ACTIVE, del, get, put, putIf, query, ttl } from './db';
import { DEMO_SPEED, demoClock, demoNow, demoObservations, demoTrip } from './demo';
import { UserError } from './errors';
import { istToEpoch, istYmd, legFromPnr, liveFeed, LivePos, liveMapPositions, PnrFail, PnrInfo, pnrStatus, runningDaysOf, schedule, ScheduleSource, station, trainHistory, trainRuns, TripLeg, within } from './rail';
import { llmEnabled, pnrsFromText, ticketsFromDocument, ticketsFromText } from './llm';
import { queueHotels } from './recovery';
import { addDays, istDate, validYmd } from './search';
import { oldSchedule, oldTrainName } from './timetable';
import type { CallState } from './callreminder';
import { duePairs, KnownRoad, ROAD_TIMEOUT_MS, roadLookup, roadsFor } from './road';
import { demoWeather, WeatherState, weatherView } from './weather';
import { factView } from './facts';
import { betterPath, loadRoute, saveRoute, sliceRoute, TrainRoute } from './route';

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
  /** bumped on every write; a write is refused when the trip changed since it was loaded (see writeTrip) */
  ver?: number;
  /** read-only token for the family link /f/<family> (the trip token itself can change the trip) */
  family?: string;
  /** random id of the phone that made the trip (no account needed): its push subscriptions get the alerts. Never in a view. */
  device?: string;
  /**
   * Road times for changes between two different stations ('CBE>MTP'), from OSRM or Google (road.ts); a change without
   * one uses the engine's estimate. roadTried: when each pair was last asked (the tick asks again at most hourly).
   */
  roads?: Record<string, KnownRoad>; roadTried?: Record<string, number>;
  /** weather watch along the route (weather.ts): set by the tick only, never inside a request */
  weather?: WeatherState;
  /** "Call me before my station" (callreminder.ts): per trip, off unless the owner turned it on */
  call?: CallState;
}

/** A device id from the app: random, 10-40 url-safe characters; anything else is ignored. */
export const validDevice = (x: unknown): string | undefined => (typeof x === 'string' && /^[A-Za-z0-9_-]{10,40}$/.test(x) ? x : undefined);

const B62 = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = (n: number) => Array.from(randomBytes(n), (b) => B62[b % B62.length]).join('');
const M = 60_000, H = 3_600_000, DAY = 86_400_000;
export const MAX_LEGS = 8;
export const OLD_TIMETABLE_NOTE = 'Old timetable (2016), check times';
/** Days a trip is kept after its last arrival (stated on /privacy). */
export const TRIP_KEEP_DAYS = 30;

/**
 * Every write of a trip bumps `ver` and only lands if nobody wrote it since it was loaded, so a slow writer (the tick
 * waiting on RailKit) can never undo a split, merge or added train. False on a conflict (t.ver is left as it was).
 */
async function writeTrip(t: TripMeta, isNew = false): Promise<boolean> {
  const was = t.ver;
  t.ver = (was ?? 0) + 1;
  if (await putIf(t as any, 'ver', was, !isNew)) return true;
  t.ver = was;
  return false;
}

async function save(t: TripMeta, isNew = false): Promise<boolean> {
  const end = Math.max(...t.legs.map((l) => l.schedArr), t.createdAt) + 6 * 3_600_000;
  // Privacy page: a trip is kept until 30 days after the journey, then DynamoDB's TTL deletes it (web-account unit).
  (t as TripMeta & { ttl?: number }).ttl = Math.floor(end / 1000) + TRIP_KEEP_DAYS * 86400;
  if (!(await writeTrip(t, isNew))) return false;
  // demo: the tick handles real trips first (handlers/tick.ts)
  await put({ pk: ACTIVE, sk: t.token, end, ttl: Math.floor(end / 1000) + 86400, ...(t.demo ? { demo: true } : {}) });
  if (t.family) await put({ pk: `FAMILY#${t.family}`, sk: 'META', token: t.token, ttl: (t as TripMeta & { ttl?: number }).ttl });
  for (const pk of scopeKeys(t)) await put({ pk, sk: t.token, ttl: (t as TripMeta & { ttl?: number }).ttl }); // for duplicates
  for (const l of t.legs.slice(0, -1)) await queueHotels(l.to); // hotels near each change station, fetched by the hotels function
  return true;
}

/**
 * Trips by who made them, to find duplicates: TRIPS#U:<phone> / <token> (the owning account) and TRIPS#D:<device> /
 * <token> (the phone that made it). Written on every save, removed with the trip.
 */
const scopeKeys = (x: { owner?: string; device?: string }) => [x.owner ? `TRIPS#U:${x.owner}` : '', validDevice(x.device) ? `TRIPS#D:${x.device}` : ''].filter(Boolean);
/** One train of a trip, for duplicates: train number, the day it leaves the boarding station (IST), from and to. */
export const legSig = (l: Leg) => `${l.trainNo}|${istYmd(l.schedDep)}|${l.from}|${l.to}`;
/** The trains of a trip, in any order. */
export const tripSig = (legs: Leg[]) => legs.map(legSig).sort().join(',');

/**
 * The caller's own trips with exactly these trains, oldest first: trips of the caller's account, or (no account on
 * the trip) made by this phone. A trip only linked to the account (opened from someone's link and moved in) is not
 * the caller's and never counts. Never the demo or a trip whose journey is over. Reads are strongly consistent (double taps).
 */
/** The journey is over: 6 h past the last train's timetable arrival (a new trip for the same trains is then allowed). */
const journeyOver = (t: TripMeta, now = Date.now()) => now > Math.max(...t.legs.map((l) => l.schedArr)) + 6 * H;
async function sameTrips(sig: string, owner?: string, device?: string): Promise<TripMeta[]> {
  const tokens = new Set<string>();
  for (const pk of scopeKeys({ owner, device })) for (const r of await query<{ sk: string }>(pk, undefined, { consistent: true })) tokens.add(r.sk);
  // trips of the account from before the index existed (accounts.ts USER#<phone> / TRIP#<token>; owner checked below)
  if (owner) for (const r of await query<{ sk: string }>(`USER#${owner}`, 'TRIP#')) tokens.add(r.sk.slice(5));
  const mine = (t: TripMeta) => (t.owner ? t.owner === owner : !!validDevice(device) && t.device === device);
  const out: TripMeta[] = [];
  for (const tok of [...tokens].slice(0, 60)) {
    const t = await get<TripMeta>(`TRIP#${tok}`, 'META', true);
    if (t && !t.demo && !t.ended && !journeyOver(t) && mine(t) && t.legs.length && tripSig(t.legs) === sig) out.push(t);
  }
  return out.sort((a, b) => a.createdAt - b.createdAt || (a.token < b.token ? -1 : 1));
}

/**
 * Ticket details a new copy of the same train brings (the PNR, class, booking status) go onto the leg the trip already
 * has, when that leg has none: a train tracked by number keeps the PNR pasted later (refund tab). True if it changed.
 */
export function takeTicket(l: TripLeg, inc: TripLeg): boolean {
  let changed = false;
  if (inc.pnr && !l.pnr) {
    l.pnr = inc.pnr; changed = true;
    l.pendingPnr = undefined; l.pendingAt = undefined; l.fromTicket = undefined; l.pnrMismatch = undefined;
    l.pendingSince = undefined; l.pendingTries = undefined; l.notFoundSince = undefined; l.pnrStopped = undefined;
    if (inc.bookingStatus) l.bookingStatus = inc.bookingStatus;
  } else if (inc.pendingPnr && !l.pnr && l.pendingPnr !== inc.pendingPnr && (!l.pendingPnr || l.pnrMismatch || l.pnrStopped)) {
    l.pendingPnr = inc.pendingPnr; changed = true;
    l.pendingAt = undefined; l.pnrMismatch = undefined; l.pendingSince = undefined; l.pendingTries = undefined; l.notFoundSince = undefined; l.pnrStopped = undefined;
  }
  if (inc.cls && !l.cls) { l.cls = inc.cls; changed = true; }
  return changed;
}

/**
 * Every row of a trip: its own rows (META, OBS#, PUSH#, WA#, ...), ACTIVE, CODE#, FAMILY#, the duplicate index, the
 * WhatsApp number links that point at it and the account links ("My trips") of its owner, its WhatsApp numbers and `also`.
 */
async function removeTripRows(t: TripMeta, also?: string) {
  await del(t.pk, 'META'); // first: a concurrent write (writeTrip needs the item) can no longer bring it back
  const rows = await query<{ pk: string; sk: string; phone?: string }>(`TRIP#${t.token}`);
  const phones = new Set([t.owner, also].filter((x): x is string => !!x));
  for (const r of rows) {
    if (r.sk.startsWith('WA#') && r.phone) {
      phones.add(`+${r.phone}`);
      const link = await get<{ token?: string }>(`PHONE#${r.phone}`, 'META');
      if (link?.token === t.token) await del(`PHONE#${r.phone}`, 'META');
    }
    await del(r.pk, r.sk);
  }
  for (const p of phones) await del(`USER#${p}`, `TRIP#${t.token}`);
  for (const pk of scopeKeys(t)) await del(pk, t.token);
  await del(ACTIVE, t.token);
  await del(`CODE#${t.code}`, 'META');
  if (t.family) await del(`FAMILY#${t.family}`, 'META');
}

/**
 * Who may delete a trip: its account (signed in with the number it belongs to); a trip without an account, the phone
 * that made it (X-Device-Id); a trip with neither (made before device ids), whoever holds its link, as for split and
 * merge, but never a demo. The family link is another token and can never reach this.
 */
export function mayDelete(t: TripMeta, phone?: string, device?: string): boolean {
  if (t.owner) return t.owner === phone;
  if (t.device) return t.device === device;
  return !t.demo;
}

/**
 * DELETE /trips/:token. A caller who may not delete it but has it in their account's "My trips" only loses that link
 * (`unlinked: true`); anyone else gets 403.
 */
export async function deleteTrip(token: string, phone?: string, device?: string): Promise<{ deleted: boolean; unlinked?: true }> {
  const t = await load(token);
  if (!t) throw new UserError('Trip not found', 404);
  if (!mayDelete(t, phone, validDevice(device))) {
    if (phone && (await get(`USER#${phone}`, `TRIP#${token}`))) { await del(`USER#${phone}`, `TRIP#${token}`); return { deleted: false, unlinked: true }; }
    throw new UserError('Only the phone or account that added this trip can delete it.', 403, 'delete-not-allowed');
  }
  await removeTripRows(t, phone);
  return { deleted: true };
}
export const load = (token: string) => get<TripMeta>(`TRIP#${token}`, 'META');

/** Load, change and save a trip; when another write landed in between, start again from the fresh copy. */
export async function mutate<R>(token: string, fn: (t: TripMeta) => R | Promise<R>): Promise<{ t: TripMeta; r: R }> {
  for (let i = 0; i < 4; i++) {
    const t = await load(token);
    if (!t) throw new UserError('Trip not found', 404);
    const r = await fn(t);
    if (await save(t)) return { t, r };
  }
  throw new UserError('This trip is being updated. Try again in a moment.', 409);
}

const legKey = (t: TripMeta) => t.legs.map((l) => `${l.id}|${l.trainNo}|${l.from}|${l.to}|${l.schedDep}`).join(',');
/**
 * Save what an evaluation changed (the tick, or a demo page read): alert state, alerts, arrival marks, feed time and note,
 * and per train the last live check and actual arrival. If the trip was written meanwhile and still has the same trains,
 * these fields are copied onto the fresh copy; if its trains changed (split, merge, added or removed), nothing is saved
 * and the next tick evaluates the new trains. False when nothing was saved.
 */
export async function saveEvaluated(t: TripMeta): Promise<boolean> {
  if (await writeTrip(t)) return true;
  const fresh = await load(t.token);
  if (!fresh || legKey(fresh) !== legKey(t)) return false;
  // call reminder: the switch as the fresh copy has it (the owner may have just changed it), the stations called from both
  if (t.call?.called) fresh.call = { ...(fresh.call ?? { on: false }), called: { ...fresh.call?.called, ...t.call.called }, ...(t.call.lastError ? { lastError: t.call.lastError } : {}), ...(t.call.lastError === 'unverified' ? { on: false } : {}) };
  Object.assign(fresh, { state: t.state, alerts: t.alerts, arrival: t.arrival, feedAt: t.feedAt, dataNote: t.dataNote, weather: t.weather, roads: { ...fresh.roads, ...t.roads }, roadTried: { ...fresh.roadTried, ...t.roadTried } });
  fresh.legs.forEach((l, i) => { const o = t.legs[i]; Object.assign(l, { checkedAt: o.checkedAt, arrivedAt: o.arrivedAt, history: o.history, historyAt: o.historyAt, reliability: o.reliability, reliabilityAt: o.reliabilityAt, reliabilityDone: o.reliabilityDone, fact: o.fact, factSent: o.factSent,
    pnr: o.pnr, pendingPnr: o.pendingPnr, pendingAt: o.pendingAt, fromTicket: o.fromTicket, pnrMismatch: o.pnrMismatch, cls: o.cls, bookingStatus: o.bookingStatus,
    pendingSince: o.pendingSince, pendingTries: o.pendingTries, notFoundSince: o.notFoundSince, pnrStopped: o.pnrStopped,
    path: o.path, pathStns: o.pathStns, pathAt: o.pathAt }); });
  return writeTrip(fresh);
}

/** The read-only family token of a trip (trips made before it existed get one now). */
export async function familyToken(t: TripMeta): Promise<string> {
  if (t.family) return t.family;
  const fam = rnd(16);
  const { t: saved } = await mutate(t.token, (x) => { x.family ??= fam; });
  return saved.family!;
}
/** The trip behind a family link, or undefined. */
export async function loadFamily(fam: string): Promise<TripMeta | undefined> {
  if (!/^[A-Za-z0-9]{8,40}$/.test(fam)) return undefined;
  const row = await get<{ token: string }>(`FAMILY#${fam}`, 'META');
  const t = row ? await load(row.token) : undefined;
  return t?.family === fam ? t : undefined;
}

const isStation = (c: string) => !!station(c);

async function legsFromInput(text: unknown, pnrs: unknown, startIdx: number, started = Date.now()): Promise<TripLeg[]> {
  // fields of the wrong type are the caller's mistake: a clear 400, never a crash
  if (text !== undefined && text !== null && typeof text !== 'string') throw new UserError('Send the ticket as text.');
  if (pnrs !== undefined && pnrs !== null && !Array.isArray(pnrs)) throw new UserError('Send the PNRs as a list of 10-digit numbers.');
  let list = Array.isArray(pnrs) ? pnrs.filter((p): p is string => typeof p === 'string' && /^\d{10}$/.test(p)) : [];
  const txt = typeof text === 'string' ? text : '';
  // the ticket's own details (SMS or e-ticket text): the trip is built from them when the PNR cannot be checked
  const tickets: TicketFields[] = txt ? parseTickets(txt, isStation) : [];
  if (!list.length && txt) {
    list = extractPnrs(txt);
    // an e-ticket or agent ticket also carries other 10-digit numbers (a mobile number): when every ticket read names its
    // PNR, only those and numbers labelled "PNR" are looked up, so a stray number can never fail the whole paste
    const named = new Set(tickets.map((t) => t.pnr).filter(Boolean));
    if (tickets.length && tickets.every((t) => t.pnr)) {
      for (const m of txt.matchAll(/PNR(?:\s*(?:No\.?|Number))?\s*[:\-#]?\s*(\d{10})(?!\d)/gi)) named.add(m[1]);
      list = list.filter((p) => named.has(p));
    }
  }
  if (!list.length && !tickets.length && txt.length > 20) list = await pnrsFromText(txt);
  if (!list.length && !tickets.length) throw new UserError('No 10-digit PNR found. Paste the booking SMS or type the PNR.', 400, 'no-pnr');
  return legsFromPnrs(list, startIdx, started, { tickets, text: txt });
}

/** Time left for schedule lookups inside one request (API Gateway allows 29 s). */
const REQUEST_BUDGET = 26_000;

export const PNR_PENDING_TEXT = "We couldn't check this PNR yet (new bookings can take a while to appear). Add the train by number instead.";
export const PNR_NOT_FOUND_TEXT = 'PNR not found. Check the 10 digits. If you booked in the last few minutes it can take a while to appear: add the train by number instead.';
/** Notes on the trip screen for a leg whose PNR is not confirmed yet (built from the ticket, or added by number with a PNR). */
export const FROM_TICKET_NOTE = 'From your ticket. PNR details not confirmed yet.';
export const PNR_PENDING_NOTE = 'PNR not checked yet. We keep trying and add it when it appears.';
/** The PNR's retries ended (it names another train, or was not found for a day): the train is still tracked. */
export const PNR_UNCHECKED_NOTE = 'PNR could not be confirmed. The train is tracked by its number.';
/** The lookup failed and the ticket gave no train to build from: a definite not-found, else "not checked yet". */
/** `keep`: the full PNR, only for a picture or PDF (the phone did not type it, so it cannot keep it for the Train no.
 *  tab otherwise). It goes back only to the phone that sent the ticket, and never into a log. */
const pnrError = (pnr: string, why: PnrFail['why'], full = false) => {
  const params = { pnr: maskPnr(pnr), ...(full ? { keep: pnr } : {}) };
  return why === 'not-found' ? new UserError(PNR_NOT_FOUND_TEXT, 404, 'pnr-not-found', params) : new UserError(PNR_PENDING_TEXT, 502, 'pnr-pending', params);
};

/**
 * `started` is when the request began: reading a picture or an SMS with the AI helper uses up part of the budget.
 * A PNR whose lookup fails is built from the ticket's own details when the paste or picture has them (train number,
 * date and both stations), with the PNR kept as `pendingPnr` for the tick; otherwise the error says what to do next.
 */
async function legsFromPnrs(list: string[], startIdx: number, started = Date.now(), from: { tickets?: TicketFields[]; text?: string; picture?: boolean } = {}): Promise<TripLeg[]> {
  if (list.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  // in parallel, and the timetable only while time is left: a PNR lookup alone can take 10-25 s.
  // Without a current timetable the 2016 timetable fills in (labelled); without either the leg keeps the ticket's own times.
  const failed: { pnr: string; why: PnrFail['why']; i: number }[] = [];
  const got = await Promise.all(list.map(async (p, i) => {
    // the lookup gets what is left of the request's time, at least 5 s (the AI helper may have used some already)
    let why: PnrFail['why'] = 'unavailable';
    const info = await pnrStatus(p, { timeoutMs: Math.max(5_000, started + REQUEST_BUDGET - 2_000 - Date.now()), onFail: (f) => { why = f.why; } });
    if (!info) { failed.push({ pnr: p, why, i }); return null; }
    return legFromInfo(info, `L${startIdx + i + 1}`, started);
  }));
  const legs = got.filter((l): l is TripLeg => !!l);
  let tickets = (from.tickets ?? []).filter(complete);
  // tickets for the failed PNRs: the ticket that names the PNR, or the only ticket when only one PNR was given
  const ticketFor = (p: string) => tickets.find((t) => t.pnr === p) ?? (list.length === 1 && tickets.length === 1 && !tickets[0].pnr ? tickets[0] : undefined);
  const unmatched = () => failed.filter((f) => !ticketFor(f.pnr));
  if (unmatched().length && from.text && from.text.length > 40 && llmEnabled() && Date.now() < started + REQUEST_BUDGET - 14_000) {
    // text the regex could not read (another layout): the AI helper, kept to the same strict fields
    const read = (await ticketsFromText(from.text, Math.max(3_000, started + REQUEST_BUDGET - 12_000 - Date.now()))).filter(complete).filter((t) => isStation(t.from) && isStation(t.to));
    tickets = [...tickets, ...read.filter((t) => !tickets.some((x) => x.pnr && x.pnr === t.pnr))];
  }
  const miss = unmatched()[0];
  if (miss) throw pnrError(miss.pnr, miss.why, !!from.picture);
  const built = await Promise.all([
    ...failed.map((f) => legFromTicket(ticketFor(f.pnr)!, startIdx + f.i, started, f.pnr)),
    // tickets without any PNR in the text (an SMS cut short): built as they are
    ...(list.length ? [] : tickets.map((t, k) => legFromTicket(t, startIdx + k, started))),
  ]);
  return [...legs, ...built];
}

/** A leg from a PNR's details: current timetable, else the 2016 timetable fitted to the ticket, else the ticket's times. */
async function legFromInfo(info: PnrInfo, id: string, started: number): Promise<TripLeg> {
  const live = await within(schedule(info.trainNo, info.date, info.from).catch(() => null), Math.max(1_000, started + REQUEST_BUDGET - Date.now()));
  // checkedAt stays unset until a live reading arrives (refreshFeed): it is the time of the last live check
  if (live) return legFromPnr(info, id, live.stops, live.runDate);
  const ymd = toYmd(info.date);
  const old = ymd ? fitToTicket(aligned(oldSchedule(info.trainNo, ymd), info.from, ymd), info) : null;
  if (old) {
    const leg: TripLeg = { ...legFromPnr(info, id, old.stops, old.runDate), scheduleSource: 'timetable2016' };
    if (info.schedArr && leg.stops?.length) { leg.schedArr = info.schedArr; leg.stops[leg.stops.length - 1].arr = info.schedArr; }
    return leg;
  }
  return legFromPnr(info, id);
}

/** A leg from the ticket's own details (the PNR could not be checked): the train-number path, PNR kept for the tick. */
async function legFromTicket(f: CompleteTicket, n: number, started: number, pnr?: string): Promise<TripLeg> {
  const inp = parseTrainInput({ trainNo: f.trainNo, date: f.date, from: f.from, to: f.to, cls: f.cls, trainName: f.trainName });
  const dep = f.dep ? istToEpoch(f.date, f.dep) : undefined;
  let arr = f.arr ? istToEpoch(f.arrDate ?? f.date, f.arr) : undefined;
  if (dep !== undefined && arr !== undefined && arr <= dep && !f.arrDate) arr += DAY; // overnight, date not printed
  const leg = await buildTrainLeg({ ...inp, ticket: { dep, arr: arr !== undefined && dep !== undefined && arr > dep && arr - dep <= 4 * DAY ? arr : undefined } }, n, started, []);
  leg.fromTicket = true;
  if (pnr) leg.pendingPnr = pnr;
  console.log(`trip leg from ticket ${pnr ? maskPnr(pnr) : 'no-pnr'} ${f.trainNo} ${leg.from}-${leg.to} ${leg.scheduleSource}`);
  return leg;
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

/**
 * A train to track without a PNR. From a search result the app also sends the times it showed (`dep`/`arr`, epoch ms)
 * and where they came from (`source`): when the current timetable cannot be read, they pick the right run of the 2016
 * timetable or, failing that, become the leg's times (they are the search's times, never made up).
 */
export interface TrainInput { trainNo: string; date: string; from: string; to: string; trainName?: string; cls?: string; dep?: number; arr?: number; source?: 'live' | 'timetable'; /** a PNR not checked yet (kept as pendingPnr) */ pnr?: string }
/** A 2016 run counts as the searched train when it leaves within this of the searched time. */
const OLD_RUN_SLACK = 60 * M;
const CLASS_RE = /^(SL|3A|2A|1A|CC|3E|2S|EC)$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayName = (ymd: string) => { const d = new Date(ymd + 'T00:00:00Z'); return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`; };
/** running_days is Mon..Sun for the day a run starts from the train's origin. */
const runsOn = (days: string, runYmd: string) => days[(new Date(runYmd + 'T00:00:00Z').getUTCDay() + 6) % 7] === '1';

/**
 * Stops from `from` to `to` on dateYmd; when the train does not stop at a station the user picked, a station of the same
 * city on its route (LKO for LJN, ~30 km) is used instead and named in a warning.
 */
function sliceNear(trainNo: string, stops: Stop[] | null | undefined, from: string, to: string, dateYmd: string): { got: ReturnType<typeof sliceTrip>; from: string; to: string; warning?: string } {
  const exact = sliceTrip(stops, from, to, dateYmd);
  if (exact || !stops?.length) return { got: exact, from, to };
  const at = (c: string) => station(c) ?? stops.find((s) => s.code === c);
  const near = (c: string) => [c, ...stops.map((s) => s.code).filter((x) => x !== c && sameCity(c, x, at))];
  for (const f of near(from)) for (const t of near(to)) {
    const got = sliceTrip(stops, f, t, dateYmd);
    if (!got) continue;
    const nm = (c: string) => stops.find((s) => s.code === c)?.name ?? station(c)?.name ?? c;
    const moved = [[from, f], [to, t]].filter(([a, b]) => a !== b).map(([a, b]) => `${nm(b)} (${b}), not ${nm(a)} (${a})`);
    return { got, from: f, to: t, warning: `Train ${trainNo} stops at ${moved.join(' and ')}. We used ${moved.length > 1 ? 'those stations' : 'that station'}.` };
  }
  return { got: null, from, to };
}

type ParsedTrain = { trainNo: string; date: string; from: string; to: string; cls?: string; trainName?: unknown; pnr?: string;
  searched?: { dep: number; arr: number; live: boolean }; ticket?: { dep?: number; arr?: number } };

/** Check one train of a request (or a ticket): a clear 400 for anything wrong. */
function parseTrainInput(x: Partial<TrainInput> | undefined): ParsedTrain {
  const today = istDate(Date.now());
  const trainNo = String(x?.trainNo ?? '').trim(), date = String(x?.date ?? '').trim();
  const from = currentCode(String(x?.from ?? '')), to = currentCode(String(x?.to ?? '')); // old codes (CSTM) work too
  if (!/^\d{4,5}$/.test(trainNo)) throw new UserError('Train number must be 5 digits, like 12554.');
  if (!validYmd(date)) throw new UserError('Date must look like 2026-12-24.');
  if (date < addDays(today, -2) || date > addDays(today, 120)) throw new UserError('Pick a date from 2 days ago up to 120 days ahead.');
  if (!station(from) || !station(to) || from === to) throw new UserError(`Check the stations for train ${trainNo}: pick them from the list.`);
  const cls = typeof x?.cls === 'string' && CLASS_RE.test(x.cls.toUpperCase()) ? x.cls.toUpperCase() : undefined;
  // searched times: only a sane pair that leaves `from` on that date (else ignored, as from an older app)
  const dep = Number(x?.dep), arr = Number(x?.arr);
  const searched = Number.isFinite(dep) && Number.isFinite(arr) && arr > dep && arr - dep <= 4 * DAY && istDate(dep) === date
    ? { dep, arr, live: x?.source === 'live' } : undefined;
  // a PNR the app kept from a lookup that failed (POST /trips said pnr-pending): the tick checks it later
  const pnr = typeof x?.pnr === 'string' && /^\d{10}$/.test(x.pnr) ? x.pnr : undefined;
  return { trainNo, date, from, to, cls, trainName: x?.trainName, searched, pnr };
}

/** Track a train without a PNR (e.g. a searched route): current timetable (RailKit) first, then the 2016 timetable. */
async function legsFromTrains(trains: unknown): Promise<{ legs: TripLeg[]; warnings: string[] }> {
  if (!Array.isArray(trains) || !trains.length) throw new UserError('Add at least one train.');
  if (trains.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  const inputs = (trains as Partial<TrainInput>[]).map(parseTrainInput);
  const started = Date.now();
  const warnings: string[] = [];
  const legs = await Promise.all(inputs.map((x, n) => buildTrainLeg(x, n, started, warnings)));
  return { legs, warnings };
}

/**
 * One train's leg: current timetable (RailKit), else the searched times or the 2016 timetable. A ticket's own times
 * (`ticket`) move the 2016 times so the train leaves when the ticket says, and are the leg's times when no timetable has
 * the train.
 */
async function buildTrainLeg({ trainNo, date, from, to, cls, trainName, searched, ticket, pnr }: ParsedTrain, n: number, started: number, warnings: string[]): Promise<TripLeg> {
  let source: ScheduleSource = 'railkit';
  const live = await within(schedule(trainNo, date, from).catch(() => null), Math.max(1_000, started + REQUEST_BUDGET - Date.now()));
  let s = sliceNear(trainNo, live?.stops, from, to, date);
  if (s.got && live?.runningDays && !runsOn(live.runningDays, s.got.runDate)) {
    // the current timetable says no run starts that day: never save times for a train that does not run
    const k = [1, 2, 3, 4, 5, 6, 7].find((i) => runsOn(live.runningDays!, addDays(s.got!.runDate, i)));
    throw new UserError(`Train ${trainNo} does not run from ${s.from} on ${dayName(date)}.${k ? ` The next one leaves on ${dayName(addDays(date, k))}.` : ''}`, 400, 'not-running', { trainNo, from: s.from, date, ...(k ? { next: addDays(date, k) } : {}) });
  }
  if (!s.got && searched) {
    // a searched train: the 2016 run that leaves nearest the searched time, at the searched stations only; else the
    // search's own times (a 2016 run can be a day out, and a station the 2016 data lacks must not be swapped)
    const old = nearestOldRun(trainNo, from, to, date, searched.dep);
    if (old && Math.abs(old.stops[0].dep! - searched.dep) <= OLD_RUN_SLACK) { s = { got: old, from, to }; source = 'timetable2016'; }
    else { s = { got: searchedStops(from, to, searched, old), from, to }; source = searched.live ? 'railkit' : 'timetable2016'; }
  }
  if (!s.got) {
    s = sliceNear(trainNo, oldSchedule(trainNo, date), from, to, date); source = 'timetable2016';
    if (s.got && ticket?.dep !== undefined && s.from === from) s = { ...s, got: fitTimes(s.got, ticket.dep, s.to === to ? ticket.arr : undefined) };
  }
  if (!s.got && ticket?.dep !== undefined && ticket.arr !== undefined) { s = { got: searchedStops(from, to, { dep: ticket.dep, arr: ticket.arr }, null), from, to }; source = 'railkit'; }
  if (!s.got) {
    const on = (live?.stops ?? oldSchedule(trainNo, date) ?? []).map((x) => x.code);
    const hint = on.length ? ` It stops at ${on.length > 12 ? `${on.slice(0, 12).join(', ')}, …` : on.join(', ')}.` : ' Check the train number.';
    throw new UserError(`Could not find train ${trainNo} going from ${from} to ${to}.${hint}`, 400, 'train-not-found', { trainNo, from, to, ...(on.length ? { stops: on.slice(0, 12).join(', ') } : {}) });
  }
  if (s.warning) warnings.push(s.warning);
  const { stops, runDate } = s.got;
  const name = typeof trainName === 'string' && trainName.trim() ? trainName.trim().slice(0, 80) : (live?.trainName ?? oldTrainName(trainNo));
  const leg: TripLeg = { id: `L${n + 1}`, trainNo, trainName: name, from: s.from, to: s.to, schedDep: stops[0].dep!, schedArr: stops[stops.length - 1].arr!, stops, runDate, scheduleSource: source };
  if (cls) leg.cls = cls;
  if (pnr) leg.pendingPnr = pnr;
  return leg;
}

/** Move 2016 times so the train leaves at the ticket's time (when within 6 h: the ticket is current), and arrives at its time. */
function fitTimes(got: { stops: Stop[]; runDate: string }, dep: number, arr?: number): { stops: Stop[]; runDate: string } {
  const off = dep - got.stops[0].dep!;
  if (Math.abs(off) > 6 * H) return got;
  const sh = (x?: number) => (x === undefined ? undefined : x + off);
  const stops = got.stops.map((x) => ({ ...x, arr: sh(x.arr), dep: sh(x.dep) }));
  if (arr !== undefined && arr > dep) stops[stops.length - 1].arr = arr;
  return { stops, runDate: got.runDate };
}

/** The 2016 run of a train from `from` to `to` (these stations exactly) whose departure is nearest `dep`. */
function nearestOldRun(trainNo: string, from: string, to: string, date: string, dep: number): { stops: Stop[]; runDate: string } | null {
  let best: { stops: Stop[]; runDate: string } | null = null;
  for (const d of [addDays(date, -1), date, addDays(date, 1)]) {
    const got = sliceTrip(oldSchedule(trainNo, date), from, to, d);
    if (got && (!best || Math.abs(got.stops[0].dep! - dep) < Math.abs(best.stops[0].dep! - dep))) best = got;
  }
  return best;
}

/**
 * A leg from the searched times alone: the two stations with their positions. The run's start date (for live status)
 * keeps the 2016 run's day count when that run exists, else the day the train leaves.
 */
function searchedStops(from: string, to: string, t: { dep: number; arr: number }, old: { stops: Stop[]; runDate: string } | null): { stops: Stop[]; runDate: string } {
  const at = (code: string, x: { arr?: number; dep?: number }): Stop => { const st = station(code)!; return { code, name: st.name, lat: st.lat, lon: st.lon, ...x }; };
  const days = old ? Math.round((istToEpoch(istYmd(old.stops[0].dep!), '00:00') - istToEpoch(old.runDate, '00:00')) / DAY) : 0;
  return { stops: [at(from, { dep: t.dep }), at(to, { arr: t.arr })], runDate: addDays(istYmd(t.dep), -days) };
}

/** Ticket screenshot or e-ticket PDF -> PNRs and each ticket's details (train, date, stations), read by the AI helper. */
async function readPicture(image: unknown): Promise<{ pnrs: string[]; tickets: CompleteTicket[] }> {
  if (typeof image !== 'string' || !/^data:(image\/|application\/pdf)/.test(image)) throw new UserError('Send the ticket as a picture (PNG or JPEG) or the e-ticket PDF.');
  let r: Awaited<ReturnType<typeof ticketsFromDocument>>;
  try { r = await ticketsFromDocument(image); }
  catch (e) { throw new UserError(String((e as Error).message) === 'too-large' ? 'That file is too large. Use one under 4 MB.' : 'Could not read that file. Use a PNG or JPEG screenshot or the e-ticket PDF.'); }
  if (r === null) throw new UserError('Reading ticket pictures is not available right now. Type the PNR in the Paste tab, or add the train in the Train no. tab.', 400, 'vision-off');
  const tickets = r.tickets.filter(complete).filter((t) => isStation(t.from) && isStation(t.to));
  if (!r.pnrs.length && !tickets.length) throw new UserError('No 10-digit PNR found in the picture. Type or paste the PNR, or add the train in the Train no. tab.', 400, 'no-pnr-picture');
  return { pnrs: r.pnrs, tickets };
}

/** Where a station is: the station list, else the legs' own stop lists. */
const coordsIn = (legs: Leg[]) => (code: string) => station(code) ?? legs.flatMap((l) => l.stops ?? []).find((s) => s.code === code);
const stationName = (code: string) => prettyStation(station(code)?.name ?? code); // 'PERAMBUR' -> 'Perambur'

/**
 * Trains in time order, with a warning for each change between different stations. `broken` lists changes that
 * cannot work: the next train starts in another city (beyond a nearby town) than where the last one ends, or leaves
 * before it arrives. A change to a nearby town is made by road: the warning says how far and how long (`road`: known
 * road times, else the estimate).
 */
export function sortAndCheck(legs: Leg[], road?: RoadLookup): { legs: Leg[]; warnings: string[]; broken: string[] } {
  const sorted = [...legs].sort((a, b) => a.schedDep - b.schedDep);
  const warnings: string[] = [], broken: string[] = [];
  const at = coordsIn(sorted);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (a.schedArr > 0 && b.schedDep > 0 && b.schedDep < a.schedArr) broken.push(`Train ${b.trainNo} leaves before train ${a.trainNo} arrives.`);
    const rel = changeRelation(a.to, b.from, at);
    if (rel === 'same-station') continue;
    const end = stationName(a.to), next = stationName(b.from);
    const plan = transferPlan(a.to, b.from, at, road), info = plan.info;
    const by = info ? `about ${kmText(info.km)} and ${durText(roundRoadMin(info.roadMin))} by road${info.source === 'estimate' ? ' (estimate)' : ''}` : '';
    if (rel === 'same-city') warnings.push(`You change stations in ${cityOf(a.to)?.name ?? 'the same city'} (${end} → ${next}${info && info.source !== 'estimate' ? `, ${by}` : ''}). We allow ${plan.min} min to cross town.`);
    else if (rel === 'nearby') warnings.push(`You change stations by road: ${end} → ${next}, ${by}. We allow ${durText(plan.min!)} with getting out and in at the stations.`);
    else if (rel === 'different') {
      warnings.push(`Train ${a.trainNo} ends at ${end} but train ${b.trainNo} starts at ${next}: different cities. This change is not possible; check the tickets.`);
      broken.push(`Train ${a.trainNo} ends at ${end} but train ${b.trainNo} starts at ${next}.`);
    } else warnings.push(`Train ${a.trainNo} ends at ${a.to} but train ${b.trainNo} starts at ${b.from}. Check the order.`);
  }
  return { legs: sorted, warnings, broken };
}
const notConnected = (broken: string[]) => new UserError(`These trains do not connect: ${broken.join(' ')} Keep them as separate trips.`, 400, 'not-connected');

/** A trip that belongs to an account changes only for that account: its link alone is not enough. */
export function assertCanChange(t: TripMeta, phone: string | undefined) {
  if (t.owner && t.owner !== phone) throw new UserError('Sign in with the number this trip belongs to, to change it.', 403, 'owner-only');
}

/** Tracking starts 2 h before the first train leaves. */
export const defaultTrackingFrom = (legs: Leg[]) => Math.min(...legs.map((l) => l.schedDep)) - 2 * H;
export const trackingStarted = (t: TripMeta, now = Date.now()) => !!t.demo || now >= (t.trackingFrom ?? defaultTrackingFrom(t.legs));

async function newTrip(legs: TripLeg[], opts: { lang?: 'en' | 'hi'; owner?: string; device?: string; demo?: TripMeta['demo']; trackingFrom?: number } & Pick<TripMeta, 'roads' | 'roadTried'>, token = rnd(16)): Promise<TripMeta> {
  // 8 characters (about 10^12 codes): a trip code links a WhatsApp number to the trip, so it must not be guessable
  const code = 'NR-' + rnd(8).toUpperCase();
  const now = Date.now();
  const t: TripMeta = {
    pk: `TRIP#${token}`, sk: 'META', token, code, createdAt: now, lang: opts.lang === 'hi' ? 'hi' : 'en', legs, state: emptyState(), demo: opts.demo, alerts: [],
    trackingFrom: opts.trackingFrom ?? defaultTrackingFrom(legs), owner: opts.owner, family: rnd(16),
    ...(validDevice(opts.device) ? { device: opts.device } : {}),
    ...(opts.roads && Object.keys(opts.roads).length ? { roads: opts.roads } : {}), ...(opts.roadTried && Object.keys(opts.roadTried).length ? { roadTried: opts.roadTried } : {}),
  };
  await save(t, true);
  await put({ pk: `CODE#${code}`, sk: 'META', token, ttl: ttl(30) });
  return t;
}

const renumber = (legs: TripLeg[]) => legs.map((l, i) => ({ ...l, id: `L${i + 1}` }));

/** route: the trains are one searched route (search -> Track this trip): always one trip, with warnings, never split. */
export interface CreateInput { text?: string; pnrs?: string[]; demo?: boolean; lang?: 'en' | 'hi'; trains?: TrainInput[]; image?: string; owner?: string; route?: boolean; device?: string }

/** New trip(s). Tickets that do not connect (different places or days) become separate trips; `token` is the first. */
export async function createTrip(input: CreateInput) {
  if (input.demo) {
    const token = rnd(16), now = Date.now(), clock = demoClock(now); // opens already rolling (demo.ts)
    const t = await newTrip(demoTrip(token, clock.t0).legs, { lang: input.lang, owner: input.owner, device: input.device, demo: clock, trackingFrom: clock.t0 }, token);
    return { token: t.token, code: t.code, warnings: [] as string[], trips: [{ token: t.token, code: t.code }] };
  }
  const started = Date.now();
  let legs: TripLeg[];
  const warnings: string[] = [];
  if (input.trains !== undefined) { const r = await legsFromTrains(input.trains); legs = r.legs; warnings.push(...r.warnings); }
  else if (input.image !== undefined) { const r = await readPicture(input.image); legs = await legsFromPnrs(r.pnrs, 0, started, { tickets: r.tickets, picture: true }); }
  else legs = await legsFromInput(input.text, input.pnrs, 0, started);
  // changes between two different stations: the road time (OSRM or Google, road.ts), 4 s for the whole request and
  // never past the request's budget (slow PNR or schedule lookups leave less; the tick fills the road time in later)
  const roadsBy = Math.min(Date.now() + ROAD_TIMEOUT_MS, started + REQUEST_BUDGET);
  const roadsOf = async (ls: Leg[]) => { const r = await roadsFor([...ls].sort((a, b) => a.schedDep - b.schedDep), Math.max(0, roadsBy - Date.now())); return { roads: r.found, roadTried: r.tried }; };
  if (input.route === true && input.trains !== undefined && legs.length > 1) {
    // the user picked these trains as one journey: keep them together, in their order, and say what looks wrong
    const r = await roadsOf(legs);
    const c = sortAndCheck(legs, roadLookup(r.roads));
    warnings.push(...c.warnings, ...c.broken.filter((b) => !c.warnings.some((w) => w.startsWith(b.slice(0, -1)))));
    const { t, duplicate } = await newOrSame(legs, { lang: input.lang, owner: input.owner, device: input.device, ...r });
    if (duplicate) return { token: t.token, code: t.code, warnings: [] as string[], trips: [{ token: t.token, code: t.code, duplicate }], duplicate };
    return { token: t.token, code: t.code, warnings, trips: [{ token: t.token, code: t.code }] };
  }
  const groups = groupLegs(legs, station) as TripLeg[][];
  if (groups.length > 1) warnings.push(`These tickets do not connect, so they are saved as ${groups.length} separate trips.`);
  const trips: { token: string; code: string; duplicate?: true }[] = [];
  for (const g of groups) {
    const r: Pick<TripMeta, 'roads' | 'roadTried'> = g.length > 1 ? await roadsOf(g) : {};
    const { legs: sorted, warnings: w } = sortAndCheck(g, roadLookup(r.roads)); // groups connect by construction (groupLegs)
    const { t, duplicate } = await newOrSame(renumber(sorted as TripLeg[]), { lang: input.lang, owner: input.owner, device: input.device, ...r });
    if (!duplicate) warnings.push(...w);
    trips.push({ token: t.token, code: t.code, ...(duplicate ? { duplicate } : {}) });
  }
  // every trip was already there: the app opens it and says so ("You already have this trip.")
  const duplicate = trips.every((x) => x.duplicate);
  return { token: trips[0].token, code: trips[0].code, warnings: duplicate ? [] : warnings, trips, ...(duplicate ? { duplicate: true as const } : {}) };
}

/**
 * A new trip for these trains, or the caller's own trip with the same trains (same account or same phone; `duplicate`).
 * Two requests at once (a double tap) can both find none: each looks again after saving, and the newer trip goes.
 * Without an account or a device id there is nothing to compare with, and a new trip is made.
 */
async function newOrSame(legs: TripLeg[], opts: Parameters<typeof newTrip>[1]): Promise<{ t: TripMeta; duplicate?: true }> {
  const keyed = !!opts.owner || !!validDevice(opts.device), sig = tripSig(legs);
  if (keyed) { const [old] = await sameTrips(sig, opts.owner, opts.device); if (old) return { t: await withTickets(old, legs), duplicate: true }; }
  const t = await newTrip(legs, opts);
  if (keyed) {
    const [first] = await sameTrips(sig, opts.owner, opts.device);
    if (first && first.token !== t.token) { await removeTripRows(t); return { t: await withTickets(first, legs), duplicate: true }; }
  }
  return { t };
}

/** The existing trip, with the ticket details (PNR, class) the new copy brought (takeTicket). */
async function withTickets(old: TripMeta, legs: TripLeg[]): Promise<TripMeta> {
  const by = new Map(legs.map((l) => [legSig(l), l]));
  if (!old.legs.some((l) => { const inc = by.get(legSig(l)); return inc && takeTicket({ ...l }, inc); })) return old;
  const { t } = await mutate(old.token, (x) => { for (const l of x.legs) { const inc = by.get(legSig(l)); if (inc) takeTicket(l, inc); } });
  return t;
}

/** Start tracking now (otherwise it starts 2 h before the first train). */
export async function startTracking(token: string, by?: string) {
  const now = Date.now();
  const { t } = await mutate(token, (x) => { assertCanChange(x, by); x.trackingFrom = Math.min(x.trackingFrom ?? defaultTrackingFrom(x.legs), now); });
  return { tracking: { from: t.trackingFrom!, started: true } };
}

/** Copy alert subscriptions (push, WhatsApp) from one trip to another. */
async function copySubscriptions(from: string, to: string) {
  for (const prefix of ['PUSH#', 'WA#']) for (const r of await query<any>(`TRIP#${from}`, prefix)) await put({ ...r, pk: `TRIP#${to}` });
}

/** Legs from legId onward become a new trip. */
export async function splitTrip(token: string, legId: unknown, by?: string) {
  const { t, r: rest } = await mutate(token, (x) => {
    assertCanChange(x, by);
    if (x.demo) throw new UserError('The demo trip cannot be changed.');
    const i = x.legs.findIndex((l) => l.id === legId);
    if (i < 0) throw new UserError('Unknown train. Pick a train from this trip.');
    if (i === 0) throw new UserError('Pick a later train: the trip would be empty.');
    const rest = renumber(x.legs.slice(i));
    x.legs = x.legs.slice(0, i);
    x.state = emptyState();
    return rest;
  });
  const n = await newTrip(rest, { lang: t.lang, owner: t.owner, device: t.device });
  await copySubscriptions(t.token, n.token);
  return { token: n.token, code: n.code };
}

/**
 * Merge trip b into trip a (b is removed). `by` is the signed-in caller: a trip that belongs to an account can only be
 * merged by that account. Trains that cannot connect (far apart, or the next one leaves first) are refused.
 */
export async function mergeTrips(tokens: unknown, by?: string) {
  if (!Array.isArray(tokens) || tokens.length !== 2 || !tokens.every((x) => typeof x === 'string' && x)) throw new UserError('Send two trip links to merge.');
  if (tokens[0] === tokens[1]) throw new UserError('Pick two different trips.');
  const b = await load(tokens[1] as string);
  if (!b || !(await load(tokens[0] as string))) throw new UserError('Trip not found', 404);
  let warnings: string[] = [];
  const { t: a } = await mutate(tokens[0] as string, (a) => {
    if (a.demo || b.demo) throw new UserError('The demo trip cannot be merged.');
    if (a.owner && b.owner && a.owner !== b.owner) throw new UserError('These trips belong to different accounts.', 403);
    assertCanChange(a, by); assertCanChange(b, by);
    // a train both trips have is kept once (the same train added twice, e.g. by "Add the next train")
    const have = new Set(a.legs.map(legSig)), extra = b.legs.filter((l) => !have.has(legSig(l)));
    if (a.legs.length + extra.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
    const c = sortAndCheck([...a.legs, ...extra]);
    if (c.broken.length) throw notConnected(c.broken);
    warnings = c.warnings;
    const trackingFrom = Math.min(a.trackingFrom ?? defaultTrackingFrom(a.legs), b.trackingFrom ?? defaultTrackingFrom(b.legs));
    a.legs = renumber(c.legs as TripLeg[]);
    a.state = emptyState();
    a.owner = a.owner ?? b.owner;
    a.device = a.device ?? b.device;
    a.trackingFrom = trackingFrom;
  });
  await copySubscriptions(b.token, a.token);
  for (const r of await query<{ phone: string }>(`TRIP#${b.token}`, 'WA#')) {
    const link = await get<{ token: string }>(`PHONE#${r.phone}`, 'META');
    if (link?.token === b.token) await put({ ...(link as any), pk: `PHONE#${r.phone}`, sk: 'META', token: a.token });
  }
  for (const r of await query<any>(`TRIP#${b.token}`)) await del(r.pk, r.sk);
  for (const pk of scopeKeys(b)) await del(pk, b.token);
  await del(ACTIVE, b.token);
  await del(`CODE#${b.code}`, 'META');
  if (b.family) await del(`FAMILY#${b.family}`, 'META');
  return { token: a.token, code: a.code, warnings };
}

export const ALREADY_IN_TRIP = 'This train is already in this trip.';
/** The train was already in the trip; the ticket (PNR, class) was added to it. */
export const TICKET_ADDED = 'This train is already in this trip. Its ticket was added.';
export async function addLegs(token: string, input: { text?: string; pnrs?: string[] }, by?: string) {
  const first = await load(token);
  if (!first) throw new UserError('Trip not found', 404);
  const check = (t: TripMeta) => {
    assertCanChange(t, by);
    if (t.demo) throw new UserError('Demo trips cannot take real PNRs. Start a new trip.');
    if (t.legs.length >= MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
  };
  check(first);
  const more = await legsFromInput(input.text, input.pnrs, first.legs.length); // slow (PNR lookups): before the write
  const { r: warnings } = await mutate(token, (t) => {
    check(t);
    // the same PNR twice, or a train the trip already has, is one train (its ticket details go onto that leg: takeTicket)
    const pnrOf = (l: TripLeg) => l.pnr ?? l.pendingPnr;
    const known = new Set(t.legs.map(pnrOf).filter(Boolean));
    const bySig = new Map(t.legs.map((l) => [legSig(l), l]));
    let took = false;
    const add = more.filter((l) => {
      const had = bySig.get(legSig(l));
      if (had) { took = takeTicket(had, l) || took; return false; }
      return !pnrOf(l) || !known.has(pnrOf(l));
    });
    if (t.legs.length + add.length > MAX_LEGS) throw new UserError(`A trip can have up to ${MAX_LEGS} trains.`);
    const c = sortAndCheck([...t.legs, ...add]);
    if (c.broken.length) throw notConnected(c.broken);
    const ids = new Set(t.legs.map((l) => l.id));
    let n = t.legs.length;
    const nextId = () => { while (ids.has(`L${++n}`)); ids.add(`L${n}`); return `L${n}`; };
    t.legs = (c.legs as TripLeg[]).map((l) => (add.includes(l) ? { ...l, id: nextId() } : l));
    t.trackingFrom = Math.min(t.trackingFrom ?? Infinity, defaultTrackingFrom(t.legs)); // an earlier train moves the start
    return add.length ? c.warnings : [...c.warnings, took ? TICKET_ADDED : ALREADY_IN_TRIP];
  });
  return { warnings };
}

export async function removeLeg(token: string, legId: string, by?: string) {
  await mutate(token, (t) => {
    assertCanChange(t, by);
    if (!t.legs.some((l) => l.id === legId)) throw new UserError('Unknown train. Pick a train from this trip.');
    if (t.legs.length === 1) throw new UserError('This is the only train of the trip. Remove the trip instead.');
    // the trains left must still connect (removing a middle train can leave two cities apart): split the trip instead
    const c = sortAndCheck(t.legs.filter((l) => l.id !== legId));
    if (c.broken.length) throw notConnected(c.broken);
    t.legs = c.legs;
    t.state = emptyState();
  });
}

/** Account deleted: its trips stay (shared by link) but no longer name the number as their owner. */
export async function dropOwner(token: string, phone: string) {
  if ((await load(token))?.owner !== phone) return;
  await mutate(token, (t) => { if (t.owner === phone) delete t.owner; });
}

export const tripNow = (t: TripMeta, real = Date.now()) => (t.demo ? demoNow(t.demo.t0, t.demo.createdAt, real) : real);

export async function observations(t: TripMeta, now: number): Promise<Observation[]> {
  if (t.demo) return demoObservations({ id: t.token, legs: t.legs }, t.demo.t0, now);
  const rows = await query<{ obs: Observation }>(`TRIP#${t.token}`, 'OBS#', { since: `OBS#${new Date(now - 12 * 3_600_000).toISOString()}` });
  // "sk >= OBS#<time>" also returns the trip's PUSH# and WA# rows (they sort after OBS#): keep observations only
  return rows.map((r) => r.obs).filter((o): o is Observation => !!o);
}

/** A pending PNR is asked again at most this often (the first hours after it was added, and near departure). */
export const PNR_RETRY_EVERY = 10 * M;
/** Lookups per leg at most (a mistyped PNR on a trip weeks ahead must not use up the RailKit plan). */
export const PNR_MAX_TRIES = 40;
/** Definite not-found answers for this long without a break: the PNR is taken as wrong and no longer asked. */
export const PNR_NOT_FOUND_STOP = DAY;
/**
 * The wait before the next try: 10 min for the first 2 h after the first try (a new booking appearing), 30 min from 12 h
 * before departure until the journey ends, else 12 h. About 12 + 2 a day + 24 tries for a trip weeks ahead, capped.
 */
export function pnrRetryGap(l: TripLeg, now: number): number {
  if (now - (l.pendingSince ?? now) < 2 * H) return PNR_RETRY_EVERY;
  if (l.schedDep - now < 12 * H) return 30 * M;
  return 12 * H;
}
const pnrDue = (l: TripLeg, now: number) => !!l.pendingPnr && !l.pnrMismatch && !l.pnrStopped && now < l.schedArr
  && (!l.pendingAt || now - l.pendingAt >= pnrRetryGap(l, now));
/** A leg of this trip has a PNR to check again now (no call made). */
export const pendingPnrDue = (t: TripMeta, now = Date.now()) => !t.demo && t.legs.some((l) => pnrDue(l, now));
/**
 * From the tick only: check each pending PNR again (RailKit budget applies, at most `max` lookups, none started after
 * `deadline`, each lookup cut at the time left). When it works and the train is the same, it becomes the leg's PNR (class
 * and booking status from it) and the "not confirmed" note goes; when it names another train, the note stays and nothing
 * changes (a masked line in the log). A definite not-found for over a day, or PNR_MAX_TRIES lookups, stops the retries.
 * When RailKit is paused, out of budget or has no key, nothing is counted and the rest wait for a later run.
 * The caller saves t. Returns how many lookups were tried (0: nothing changed).
 */
export async function retryPendingPnrs(t: TripMeta, now = Date.now(), max = 3, deadline = Infinity): Promise<number> {
  if (t.demo) return 0;
  let n = 0;
  for (const l of t.legs) {
    if (n >= max || !pnrDue(l, now)) continue;
    const left = deadline - Date.now();
    if (left < 3_000) break;
    n++;
    l.pendingAt = now;
    l.pendingSince ??= now;
    const p = l.pendingPnr!;
    let fail: PnrFail | undefined;
    const info = await pnrStatus(p, { timeoutMs: Math.min(10_000, left), onFail: (f) => { fail = f; } });
    if (!info) {
      if (fail && (fail.reason === 'budget' || fail.reason === 'off')) break; // no call made: not counted, later runs
      l.pendingTries = (l.pendingTries ?? 0) + 1;
      if (fail?.why === 'not-found') {
        l.notFoundSince ??= now;
        if (now - l.notFoundSince > PNR_NOT_FOUND_STOP) { l.pnrStopped = 'not-found'; console.log(`pnr ${maskPnr(p)} not found for a day: no more tries`); }
      } else l.notFoundSince = undefined;
      if (!l.pnrStopped && l.pendingTries >= PNR_MAX_TRIES) { l.pnrStopped = 'tries'; console.log(`pnr ${maskPnr(p)} ${PNR_MAX_TRIES} tries: no more`); }
      continue;
    }
    if (info.trainNo !== l.trainNo) {
      l.pnrMismatch = true;
      console.log(`pnr ${maskPnr(p)} names train ${info.trainNo}, trip has ${l.trainNo}: not applied`);
      continue;
    }
    l.pnr = p;
    l.pendingPnr = undefined; l.pendingAt = undefined; l.fromTicket = undefined;
    l.pendingSince = undefined; l.pendingTries = undefined; l.notFoundSince = undefined;
    if (info.cls) l.cls = info.cls;
    if (info.status) l.bookingStatus = info.status;
    console.log(`pnr ${maskPnr(p)} confirmed for ${l.trainNo}`);
  }
  return n;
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
    // the route line through every station passed comes with the same answer (no extra call): kept per train and on the leg
    if (r.line) { await saveRoute(l.trainNo, r.line, now); setPath(l, r.line); }
    // the train itself cancelled / diverted / rescheduled: a new kind replaces it; a later normal running reading (no such
    // words, a live observation) clears it so the card never contradicts the live status (factSent stays: no second push)
    if (r.fact && r.fact.kind !== l.fact?.kind) l.fact = r.fact;
    else if (!r.fact && r.obs && !r.obs.cancelled && l.fact) l.fact = undefined;
    if (r.obs) {
      worked = true;
      l.checkedAt = r.obs.at;
      if (r.obs.arrivedAt) l.arrivedAt = r.obs.arrivedAt; // stop asking about a train the passenger has left
      await put({ pk: `TRIP#${t.token}`, sk: `OBS#${new Date(r.obs.at).toISOString()}#${l.id}`, obs: r.obs, ttl: ttl(3) });
    } else if (r.failed && ((r.reason !== 'api' && r.reason !== 'stale') || now >= l.schedDep)) failed = true; // "not available" / not live before departure is normal
  }));
  if (failed) t.dataNote = DATA_NOTE;
  else if (worked) t.dataNote = undefined;
  return true;
}

/** The leg's part of a train's route line; nothing when the leg's stations are not on it. */
export function setPath(l: TripLeg, line: TrainRoute): boolean {
  const part = sliceRoute(line, l.from, l.to);
  // a newer line replaces the leg's only when it covers more (a first line with stations missing is not kept for good)
  if (!part || !betterPath(l, part)) return false;
  l.path = part.path; l.pathStns = part.stns;
  return true;
}
const PATH_RETRY = 6 * H;
/**
 * Route lines saved for the trip's trains (ROUTE#<trainNo>, from any trip's live status in the last 30 days), for legs
 * that have none yet: looked for at most every 6 h per leg, before tracking starts too, so the line is on the phone
 * before the network goes. Never for the demo (its line goes through its stops). The caller saves t. True when it changed.
 */
export async function fillPaths(t: TripMeta, now = Date.now()): Promise<boolean> {
  if (t.demo) return false;
  let changed = false;
  for (const l of t.legs) {
    if (l.path || (l.pathAt && now - l.pathAt < PATH_RETRY) || now > l.schedArr + 6 * H) continue;
    l.pathAt = now; changed = true;
    const line = await loadRoute(l.trainNo);
    if (line) setPath(l, line);
  }
  return changed;
}

/**
 * Road times for a real trip's changes between two different stations that are still an estimate (none at creation, or
 * a train added since): asked again at most hourly per pair, 4 s in all. The caller saves t. True when it asked.
 */
export async function refreshRoads(t: TripMeta, now = Date.now()): Promise<boolean> {
  if (t.demo || !duePairs(t.legs, t.roads, t.roadTried, now).length) return false;
  const r = await roadsFor(t.legs, ROAD_TIMEOUT_MS, t.roads, t.roadTried, now);
  t.roads = { ...t.roads, ...r.found };
  t.roadTried = { ...t.roadTried, ...r.tried };
  return true;
}

/** A train's 3-month delay record (RailKit getTrainDelays), once per leg, retried every 12 h when unknown. True when asked. */
export async function fillHistory(t: TripMeta, now = Date.now()): Promise<boolean> {
  if (t.demo) return false;
  const due = t.legs.filter((l) => !l.history && (!l.historyAt || now - l.historyAt > 12 * H) && l.schedArr > now && l.schedDep < now + 7 * DAY);
  await Promise.all(due.map(async (l) => {
    l.historyAt = now;
    const h = await trainHistory(l.trainNo, (l.stops ?? []).map((s) => s.code));
    if (h) l.history = h;
  }));
  return due.length > 0;
}

/**
 * The train's on-time share over its last up-to-10 completed runs (RailKit getTrainHistory, rail.ts trainRuns), once per
 * leg, from the tick only. Asked again after 12 h only when a date failed for a passing reason (budget, timeout); a
 * train with fewer than 3 runs found is not asked again. Completed runs are cached 30 days, so another trip on the same
 * train costs only the newer dates. True when asked.
 */
const reliabilityLegs = (t: TripMeta, now: number) => (t.demo ? [] : t.legs.filter((l) => !l.reliability && !l.reliabilityDone && (!l.reliabilityAt || now - l.reliabilityAt > 12 * H) && l.schedArr > now && l.schedDep < now + 7 * DAY));
/** A leg of this trip still waits for its reliability (no call made). */
export const reliabilityDue = (t: TripMeta, now = Date.now()) => reliabilityLegs(t, now).length > 0;
export async function fillReliability(t: TripMeta, now = Date.now()): Promise<boolean> {
  const due = reliabilityLegs(t, now);
  for (const l of due) {
    l.reliabilityAt = now;
    const runDate = l.runDate ?? istYmd(l.schedDep);
    const arrOffsetMin = Math.max(0, Math.round((l.schedArr - istToEpoch(runDate, '00:00')) / M));
    const r = await trainRuns(l.trainNo, { at: l.to, arrOffsetMin, runningDays: await runningDaysOf(l.trainNo), now });
    if (r.reliability) l.reliability = r.reliability;
    else if (!r.transient) l.reliabilityDone = true;
  }
  return due.length > 0;
}

/** Runs being tracked right now ("<trainNo>#<runDate>"), for the Live Train Map. */
export function runningRuns(t: TripMeta, now = Date.now()): string[] {
  if (t.demo || !trackingStarted(t, now)) return [];
  return t.legs.filter((l) => !l.arrivedAt && now >= l.schedDep - 30 * M && now <= l.schedArr + 6 * H).map((l) => `${l.trainNo}#${l.runDate ?? istYmd(l.schedDep)}`);
}
const MAP_EVERY = 5 * M, POS_FRESH = 15 * M;
/**
 * One Live Train Map call for every run being tracked, at most every 5 minutes (RAILKIT / MAPAT), from the tick only.
 * The runs found are kept as LIVEPOS#<trainNo>#<runDate> for an hour. Returns how many were found (null: not called).
 */
export async function refreshPositions(want: Set<string>, now = Date.now()): Promise<number | null> {
  if (!want.size) return null;
  const last = await get<{ at: number }>('RAILKIT', 'MAPAT');
  if (last && now - last.at < MAP_EVERY) return null;
  await put({ pk: 'RAILKIT', sk: 'MAPAT', at: now, ttl: Math.floor(now / 1000) + 3600 });
  const list = await liveMapPositions(want);
  for (const p of list ?? []) await put({ pk: `LIVEPOS#${p.trainNo}#${p.runDate}`, sk: 'V', ...p, ttl: Math.floor(now / 1000) + 3600 });
  return list ? list.length : null;
}
export interface Position { trainNo: string; legId: string; lat: number; lon: number; stnCode: string; stnName?: string; nextCode?: string; nextName?: string; nextLat?: number; nextLon?: number; at: number; sweepAt: number; source: 'live-map' }
/** The running train's position from the Live Train Map when the snapshot is under 15 minutes old (real trips only). */
export async function tripPosition(t: TripMeta, now = Date.now()): Promise<Position | undefined> {
  if (t.demo) return undefined;
  const l = t.legs.find((x) => !x.arrivedAt && now >= x.schedDep - 30 * M && now <= x.schedArr + 6 * H);
  if (!l) return undefined;
  const p = await get<LivePos>(`LIVEPOS#${l.trainNo}#${l.runDate ?? istYmd(l.schedDep)}`, 'V').catch(() => undefined);
  if (!p || now - p.sweepAt > POS_FRESH) return undefined;
  return { trainNo: l.trainNo, legId: l.id, lat: p.lat, lon: p.lon, stnCode: p.stnCode, stnName: station(p.stnCode)?.name, at: p.at, sweepAt: p.sweepAt, source: 'live-map',
    ...(p.nextCode ? { nextCode: p.nextCode, nextName: station(p.nextCode)?.name, nextLat: p.nextLat, nextLon: p.nextLon } : {}) };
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
  // road times for changes between two different stations (else the engine's estimate)
  return { now, obs, ...tick(trip, obs, now, t.state, { coords: station, stationName: (c) => station(c)?.name, road: roadLookup(t.roads) }) };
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
const ticketNote = (t: TripMeta) => {
  if (t.legs.some((l) => l.fromTicket)) return 'fromTicket' as const;
  const pending = t.legs.filter((l) => l.pendingPnr);
  if (!pending.length) return undefined;
  // retries over (another train, not found for a day, or the cap): "we keep trying" would no longer be true
  return pending.every((l) => l.pnrMismatch || l.pnrStopped) ? 'pnrUnchecked' as const : 'pnrPending' as const;
};
function dataNote(t: TripMeta): string | undefined {
  if (t.demo) return undefined;
  const tn = ticketNote(t);
  const notes = [tn === 'fromTicket' ? FROM_TICKET_NOTE.slice(0, -1) : tn === 'pnrPending' ? PNR_PENDING_NOTE.slice(0, -1) : tn === 'pnrUnchecked' ? PNR_UNCHECKED_NOTE.slice(0, -1) : undefined, t.dataNote, t.legs.some((l) => l.scheduleSource === 'timetable2016') ? OLD_TIMETABLE_NOTE : undefined].filter(Boolean);
  return notes.length ? notes.join('. ') : undefined;
}
/** The same notes as codes, for the app to show in the user's language. */
type NoteCode = 'fromTicket' | 'pnrPending' | 'pnrUnchecked' | 'liveDown' | 'timetable2016';
function dataNoteCodes(t: TripMeta): NoteCode[] | undefined {
  if (t.demo) return undefined;
  const codes = [ticketNote(t), t.dataNote ? 'liveDown' as const : undefined, t.legs.some((l) => l.scheduleSource === 'timetable2016') ? 'timetable2016' as const : undefined].filter((x): x is NoteCode => !!x);
  return codes.length ? codes : undefined;
}

/** Platform at a station: the live feed's, else the timetable's (`live: false`); undefined when neither gives one. */
function platformAt(o: Observation | undefined, l: TripLeg, code: string): { no: string; live: boolean } | undefined {
  const live = o?.platforms?.[code];
  if (live) return { no: live, live: true };
  const sched = l.stops?.find((s) => s.code === code)?.platform;
  return sched ? { no: sched, live: false } : undefined;
}

/** Public view: never includes PNRs or phone numbers. */
export function view(t: TripMeta, ev: Awaited<ReturnType<typeof evaluate>>) {
  const latestBy = (trainNo: string) => ev.obs.filter((o) => o.trainNo === trainNo).sort((a, b) => b.at - a.at)[0];
  const trackingFrom = t.trackingFrom ?? defaultTrackingFrom(t.legs);
  const arr = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  return {
    tracking: { from: trackingFrom, started: trackingStarted(t) },
    dataNote: dataNote(t), dataNotes: dataNoteCodes(t),
    token: t.token, code: t.code, family: t.family, demo: !!t.demo, speed: t.demo ? DEMO_SPEED : 1, now: ev.now, lang: t.lang, level: ev.result.level,
    legs: t.legs.map((l) => { const o = latestBy(l.trainNo); return { id: l.id, pnr: l.pnr ? maskPnr(l.pnr) : undefined,
      // the PNR is not confirmed yet (never the PNR itself): built from the ticket, or added by number with a PNR
      ...(l.pendingPnr || l.fromTicket ? { pnrPending: true } : {}), ...(l.fromTicket ? { fromTicket: true } : {}), trainNo: l.trainNo, trainName: l.trainName, from: l.from, to: l.to, fromName: station(l.from)?.name, toName: station(l.to)?.name, schedDep: l.schedDep, schedArr: l.schedArr, stops: l.stops?.map(({ code, name, lat, lon, arr, dep, platform }) => ({ code, name, lat, lon, arr, dep, ...(platform ? { platform } : {}) })),
      // the track through every station passed (live status route line), for the map and "next station"; never on the demo
      ...(!t.demo && l.path && l.path.length >= 2 ? { path: l.path, pathStns: l.pathStns } : {}), delayMin: o?.delayMin, source: o?.source, dataAt: o?.at, cancelled: o?.cancelled,
      scheduleSource: t.demo ? 'demo' : l.scheduleSource, checkedAt: t.demo ? undefined : l.checkedAt,
      history: t.demo ? undefined : l.history,
      // on-time share at the get-down station over the train's last completed runs (never for the demo)
      reliability: t.demo ? undefined : l.reliability,
      // last halt reached and platforms: only what the live feed or the timetable says, never a guess
      lastStn: o?.lastStn ? { code: o.lastStn, name: station(o.lastStn)?.name ?? l.stops?.find((s) => s.code === o.lastStn)?.name ?? o.lastStn, at: o.at } : undefined,
      platformFrom: platformAt(o, l, l.from), platformTo: platformAt(o, l, l.to),
      // the train itself cancelled / diverted / rescheduled, from the live status (facts.ts): shown before the weather
      trainFact: t.demo ? undefined : factView(l) }; }),
    connections: ev.result.connections,
    alerts: t.alerts.slice(-10),
    /** stations still ahead where the passenger gets down (none after a missed change) */
    arrivals: upcomingArrivals(arr.targets, arr.etas, ev.now),
    /** weather watch along the route: a separate line, never part of the level above (demo: a labelled sample) */
    weather: t.demo ? demoWeather(t.legs, t.demo.t0, ev.now) : weatherView(t, ev.now),
  };
}

/** What the family link shows: the same live view, without anything that can change the trip or follow it on WhatsApp. */
export function familyView(v: ReturnType<typeof view>) {
  return { ...v, token: '', code: '', family: undefined, legs: v.legs.map((l) => ({ ...l, pnr: undefined })) };
}
