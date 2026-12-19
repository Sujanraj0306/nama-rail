/**
 * Train data from RailKit (railkit.ts adds the cache, budget and timeouts), normalised to the engine's shapes.
 * Every function fails soft: no data means null / undefined / [], never a throw.
 * Dates are IST journey dates 'YYYY-MM-DD'; RailKit wants 'DD-MM-YYYY'. Shapes: backend/src/fixtures/railkit/.
 */
import stations from '../../packages/engine/data/stations.json';
import overrides from '../../packages/engine/data/station-overrides.json';
import { currentCode, Leg, maskPnr, Observation, Stop } from '@nama/engine';
import { call, RkFail } from './railkit';
import { takeStationLookup } from './budget';
import { get, put } from './db';
import { routeFromTrack, RoutePt, RouteStn, TrainRoute } from './route';

const IST = 5.5 * 3_600_000, DAY = 86_400_000, M = 60_000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export type StationInfo = { code: string; lat: number; lon: number; name: string };
/** Stations learned at run time (RailKit timetables and station lookups), so new stations anywhere in India work too. */
const learned = new Map<string, StationInfo>();
const LOCAL = stations as unknown as Record<string, [number, number, string]>;
/**
 * Current names, renamed and new stations (packages/engine/data/station-overrides.json): coordinates from the old code
 * of the same place, or from a real RailKit answer.
 */
type Override = { name: string; coordsOf?: string; lat?: number; lon?: number };
const OVERRIDES = overrides.stations as Record<string, Override>;

/** Any station by code, old codes included: CSTM gives CSMT with its current name. */
export function station(code: string): StationInfo | undefined {
  const c = currentCode(code);
  const o = OVERRIDES[c];
  if (o?.lat !== undefined && o.lon !== undefined) return { code: c, lat: o.lat, lon: o.lon, name: o.name };
  const s = LOCAL[c] ?? (o?.coordsOf ? LOCAL[o.coordsOf] : undefined);
  if (s) return { code: c, lat: s[0], lon: s[1], name: o?.name ?? s[2] };
  return learned.get(c);
}

/** Remember a station seen in RailKit data (in memory now, in DynamoDB for the other functions). Never throws. */
export function rememberStation(s: StationInfo) {
  if (!/^[A-Z0-9]{1,8}$/.test(s.code) || !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || station(s.code)) return;
  learned.set(s.code, s);
  put({ pk: `STATION#${s.code}`, sk: 'META', ...s }).catch(() => {});
}

const toInfo = (x: any): StationInfo | undefined => {
  const code = String(x?.code ?? x?.stationCode ?? x?.stnCode ?? '').toUpperCase(), name = String(x?.name ?? x?.stationName ?? x?.stnName ?? '').trim();
  const lat = num(x?.lat ?? x?.latitude ?? x?.coordinates?.latitude), lon = num(x?.lon ?? x?.lng ?? x?.longitude ?? x?.coordinates?.longitude);
  return code && name && lat !== undefined && lon !== undefined ? { code, name, lat, lon } : undefined;
};

const NOT_FOUND_DAYS = 7;
/**
 * Any station code in India: the bundled list, renamed codes, stations learned before, then one RailKit lookup (90 days).
 * Station codes are letters only (1 to 5). Anyone can ask for any code, so a code RailKit does not know is remembered
 * as unknown for a week, and lookups have their own daily share of the budget (budget.ts).
 */
export async function stationAsync(code: string, mayLookup?: () => Promise<boolean>): Promise<StationInfo | undefined> {
  code = currentCode(String(code ?? '').trim().toUpperCase());
  const known = /^[A-Z0-9]{1,8}$/.test(code) ? station(code) : undefined;
  if (known) return known;
  if (!/^[A-Z]{1,5}$/.test(code)) return undefined;
  const saved = await get<StationInfo & { missing?: boolean; exp?: number }>(`STATION#${code}`, 'META').catch(() => undefined);
  if (saved?.lat !== undefined) { learned.set(code, { code, name: saved.name, lat: saved.lat, lon: saved.lon }); return learned.get(code); }
  if (saved?.missing && (saved.exp ?? 0) > Date.now()) return undefined;
  // `mayLookup`: the caller's share of lookups (GET /hotels/:code takes any code from anyone)
  if (mayLookup && !(await mayLookup().catch(() => false))) return undefined;
  if (!(await takeStationLookup().catch(() => false))) return undefined;
  const r = await call('stationByCode', [code], 90 * 86400);
  const s = r?.ok ? toInfo(r.data?.station ?? r.data) : undefined;
  if (s && s.code === code) { rememberStation(s); return s; }
  // a definite "no such station" (not a timeout or the budget): do not ask again for a week
  if (r && (r.ok || r.reason === 'api')) await put({ pk: `STATION#${code}`, sk: 'META', missing: true, exp: Date.now() + NOT_FOUND_DAYS * 86_400_000, ttl: Math.floor(Date.now() / 1000) + NOT_FOUND_DAYS * 86400 }).catch(() => {});
  return undefined;
}

/** Station names from RailKit for the picker, when the bundled list has few matches (new stations). Cached 30 days. */
export async function stationsByNameLive(q: string): Promise<{ code: string; name: string }[]> {
  if (q.trim().length < 4) return [];
  if (!(await takeStationLookup().catch(() => false))) return [];
  const r = await call('stationsByName', [q.trim().toLowerCase()], 30 * 86400);
  const list: any[] = r?.ok ? (r.data?.stations ?? []) : [];
  return list.map(toInfo).filter((s): s is StationInfo => !!s).map((s) => { rememberStation(s); return { code: s.code, name: s.name }; });
}

export type ScheduleSource = 'live' | 'railkit' | 'timetable2016' | 'demo';
/**
 * A trip leg as stored: the engine's Leg plus the ticket class, the run's start date (for live status), where its times
 * came from, the last live reading time, and the train's actual arrival at `to` once known.
 */
export type TripLeg = Leg & { cls?: string; runDate?: string; scheduleSource?: ScheduleSource; checkedAt?: number; arrivedAt?: number; history?: TrainHistory; historyAt?: number;
  /** on-time share over the last completed runs (getTrainHistory), when last asked, and asked for good (no retry) */
  reliability?: Reliability; reliabilityAt?: number; reliabilityDone?: boolean;
  /** what the live feed says about the train itself (cancelled / diverted / rescheduled), and the kind last pushed */
  fact?: TrainFact; factSent?: TrainFactKind;
  /**
   * A PNR whose lookup failed when the train was added (new bookings take a while to appear): the tick asks again (every
   * 10 min at first, then less often, until the journey ends; trips.ts pnrRetryGap) and moves it to `pnr` when the train matches. Never in a view.
   * pendingAt: last try; fromTicket: the leg was built from the ticket's own text or picture (note on the trip screen);
   * pnrMismatch: the PNR names another train (kept as a note, never applied); bookingStatus: CNF/RAC/WL as last read.
   */
  pendingPnr?: string; pendingAt?: number; fromTicket?: boolean; pnrMismatch?: boolean; bookingStatus?: string;
  /** pendingSince: when the first try was made; pendingTries: lookups counted against the cap; notFoundSince: start of an
   *  unbroken run of definite not-found answers; pnrStopped: retries ended (not found for over a day, or the cap) */
  pendingSince?: number; pendingTries?: number; notFoundSince?: number; pnrStopped?: 'not-found' | 'tries';
  /** the passenger's part of the train's route line through every station passed (route.ts), and when the saved line was last looked for */
  path?: RoutePt[]; pathStns?: RouteStn[]; pathAt?: number };
export type TrainFactKind = 'cancelled' | 'diverted' | 'rescheduled';
/** A fact about the train from the live status (trackTrainV2 status/statusText), never inferred from weather or delays. */
export interface TrainFact { kind: TrainFactKind; at: number; source: 'live'; /** the feed's own words, as given (max 140 chars) */ feedText?: string }
/**
 * Cancelled, diverted or rescheduled, from the words of the live feed's status / statusText (RailKit gives no separate
 * field for diversions or reschedules). Cancelled wins over the others.
 */
export function trainFactOf(d: any, at: number): TrainFact | undefined {
  const s = `${d?.status ?? ''} ${d?.statusText ?? ''}`;
  const kind: TrainFactKind | undefined = /cancel/i.test(s) ? 'cancelled' : /divert/i.test(s) ? 'diverted' : /re-?schedul/i.test(s) ? 'rescheduled' : undefined;
  if (!kind) return undefined;
  const feedText = String(d?.statusText ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return { kind, at, source: 'live', ...(feedText ? { feedText } : {}) };
}
export interface PnrInfo { pnr: string; trainNo: string; trainName?: string; from: string; to: string; date: string; schedDep?: number; schedArr?: number; cls?: string; status?: string; chartPrepared?: boolean }
export interface TrainOption {
  trainNo: string; trainName: string; from: string; to: string; fromName?: string; toName?: string;
  dep: number; arr: number; durationMin?: number; classes: string[]; runsOnDate?: boolean;
  fares?: Record<string, number>; seats?: Record<string, string>;
}
/** runningDays: '1111100' Mon..Sun, the days a run starts from the train's origin (when RailKit gives them). */
export interface Schedule { stops: Stop[]; source: 'railkit'; runDate: string; trainName?: string; runningDays?: string }

/** "24-12-2026" or "2026-12-24" + "22:30" in IST -> epoch ms */
export function istToEpoch(date: string, time: string): number {
  const [d, m, y] = date.includes('-') && date.split('-')[0].length === 4 ? date.split('-').reverse() : date.split(/[-/]/);
  const [hh, mm] = time.split(':').map(Number);
  return Date.UTC(Number(y), Number(m) - 1, Number(d), hh, mm) - IST;
}
export const istYmd = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
export const ymdToDmy = (ymd: string) => ymd.split('-').reverse().join('-');
/**
 * Wait for `p` at most `ms` (undefined after that). Requests have 29 s in API Gateway; a RailKit call that is still
 * running keeps going and lands in the cache for the next request.
 */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), Math.max(0, ms)); })]).finally(() => clearTimeout(timer));
}
const hhmm = (s: unknown) => { const m = String(s ?? '').trim().match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : undefined; };
const num = (x: unknown) => (x === undefined || x === null || x === '' || !Number.isFinite(Number(x)) ? undefined : Number(x));

// ---------- PNR ----------

/** "22 Aug 2026, 04:35:00 pm", "22-08-2026" or "2026-08-22" (IST) -> date, and the time when one is given */
export function pnrDate(s: unknown): { ymd: string; at?: number } | undefined {
  const str = String(s ?? '').trim();
  let y: number, mo: number, d: number;
  // RailKit's real answers are month first ("Dec 19, 2026 3:15:00 PM"); older docs show day first ("19 Dec 2026, 08:40 pm")
  const mdy = str.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  const named = str.match(/^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s-]+(\d{4})/), dmy = str.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/), iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (mdy) { y = +mdy[3]; mo = MONTHS.indexOf(mdy[1].toLowerCase()); d = +mdy[2]; }
  else if (named) { y = +named[3]; mo = MONTHS.indexOf(named[2].toLowerCase()); d = +named[1]; }
  else if (dmy) { y = +dmy[3]; mo = +dmy[2] - 1; d = +dmy[1]; }
  else if (iso) { y = +iso[1]; mo = +iso[2] - 1; d = +iso[3]; }
  else return undefined;
  if (mo < 0 || mo > 11) return undefined;
  const ymd = `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = str.match(/[\sT,](\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]m)?/i);
  if (!t) return { ymd };
  let h = Number(t[1]);
  const ap = t[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return { ymd, at: Date.UTC(y, mo, d, h, Number(t[2])) - IST };
}

/** Keep only what we use: no booking details, coach, berth or passenger names are ever stored. */
const trimPnr = (d: any) => ({ train: d?.train, journey: d?.journey, chart: d?.chart, passengers: (Array.isArray(d?.passengers) ? d.passengers : []).map((p: any) => ({ current: { status: p?.current?.status } })) });

export function parsePnr(pnr: string, d: any): PnrInfo | null {
  const trainNo = String(d?.train?.number ?? '').trim();
  const j = d?.journey ?? {};
  const from = j.boardingPoint?.code ?? j.source?.code, to = j.destination?.code;
  const dep = pnrDate(j.dateOfJourney);
  if (!/^\d{4,5}$/.test(trainNo) || !from || !to || !dep) return null;
  const chart = String(d?.chart?.status ?? '');
  return {
    pnr, trainNo, trainName: d?.train?.name ?? undefined, from: currentCode(String(from)), to: currentCode(String(to)), date: dep.ymd, schedDep: dep.at, schedArr: pnrDate(j.arrivalDate)?.at,
    cls: j.class ?? undefined, chartPrepared: /prepared/i.test(chart) && !/not/i.test(chart), status: d?.passengers?.[0]?.current?.status ?? undefined,
  };
}

/**
 * A PNR lookup's outcome. `not-found`: RailKit answered definitely that the PNR does not exist (yet): "Flushed Pnr Or Pnr
 * Not Yet Generated", "PNR not found", "invalid PNR". `unavailable`: anything passing or ours: no key, the budget or the
 * quota pause, a timeout, a transient error ("Unable to Process the request"), or an answer we could not read.
 */
export type PnrLookup = { ok: true; info: PnrInfo } | { ok: false; why: 'not-found' | 'unavailable'; reason: RkFail | 'off' | 'parse'; error?: string };
const PNR_NOT_FOUND = /flushed|not\s*yet\s*generated|pnr\s*(?:is\s*)?not\s*found|invalid\s*pnr|pnr\s*(?:is\s*)?invalid|no\s*(?:such\s*)?pnr/i;
export const pnrNotFound = (error: string | undefined) => PNR_NOT_FOUND.test(String(error ?? ''));

/** `timeoutMs`: what is left of the request's time (a PNR lookup alone can take 25 s). Never logs the PNR itself. */
export async function pnrLookup(pnr: string, opts: { timeoutMs?: number } = {}): Promise<PnrLookup> {
  const r = await call('checkPNRStatus', [pnr], 600, { trim: trimPnr, timeoutMs: opts.timeoutMs });
  const tag = `pnr ${maskPnr(pnr)}`;
  if (!r) return { ok: false, why: 'unavailable', reason: 'off' };
  if (r.ok) {
    const info = parsePnr(pnr, r.data);
    if (info) return { ok: true, info };
    // a new answer shape: log which fields came (names only, no values), so the parser can be fixed
    const j = r.data?.journey ?? {};
    console.log(`${tag} parse failed train=${!!r.data?.train?.number} journey=${Object.keys(j).sort().join(',')} doj=${typeof j.dateOfJourney === 'string' ? j.dateOfJourney.replace(/\d/g, '9') : typeof j.dateOfJourney}`);
    return { ok: false, why: 'unavailable', reason: 'parse' };
  }
  const error = r.error?.slice(0, 120);
  const why = r.reason === 'api' && pnrNotFound(error) ? 'not-found' : 'unavailable';
  console.log(`${tag} ${why} ${r.reason}${error ? ` "${error}"` : ''}`);
  return { ok: false, why, reason: r.reason, ...(error ? { error } : {}) };
}

export type PnrFail = Extract<PnrLookup, { ok: false }>;
/**
 * The PNR's details, or null for any failure (backward compatible). `onFail` hears why it failed (a definite not-found
 * or unavailable); a caller that does not listen treats every null the same, as before.
 */
export async function pnrStatus(pnr: string, opts: { timeoutMs?: number; onFail?: (f: PnrFail) => void } = {}): Promise<PnrInfo | null> {
  const r = await pnrLookup(pnr, { timeoutMs: opts.timeoutMs });
  if (r.ok) return r.info;
  opts.onFail?.(r);
  return null;
}

// ---------- Timetable ----------

/** A platform as the source gives it ("4", "1A"); 0, blanks and dashes are "not given". */
export const platformOf = (p: unknown): string | undefined => { const s = String(p ?? '').trim(); return s && !/^(0|-+|na|null)$/i.test(s) ? s : undefined; };
const trimTrainInfo = (d: any) => ({
  trainInfo: d?.trainInfo,
  route: (Array.isArray(d?.route) ? d.route : []).map((r: any) => ({ stnCode: r?.stnCode, stnName: r?.stnName, arrival: r?.arrival, departure: r?.departure, day: r?.day, distance: r?.distance, coordinates: r?.coordinates, ...(platformOf(r?.platform) ? { platform: platformOf(r.platform) } : {}) })),
});

/**
 * Current timetable from getTrainInfo. `dateYmd` is the run's start date, or, when `at` is given, the date the train
 * leaves that station (what a ticket shows). Times become IST epochs from each stop's day and HH:MM.
 */
export function parseSchedule(d: any, dateYmd: string, at?: string): Schedule | null {
  const route: any[] = Array.isArray(d?.route) ? d.route : [];
  // minutes from 00:00 on day 1 of the run; days only move forward
  let last = -Infinity;
  const rows = route.map((r) => {
    const base = (Math.max(1, Number(r?.day) || 1) - 1) * 1440;
    const fix = (m: number | undefined) => { if (m === undefined) return undefined; let x = base + m; while (x < last) x += 1440; last = x; return x; };
    const arr = fix(hhmm(r?.arrival)), dep = fix(hhmm(r?.departure));
    return { r, arr, dep };
  });
  const iAt = at ? rows.findIndex((x) => x.r?.stnCode === at) : -1;
  const atMin = iAt >= 0 ? rows[iAt].dep ?? rows[iAt].arr ?? 0 : 0;
  const start = istToEpoch(dateYmd, '00:00') - Math.floor(atMin / 1440) * DAY;
  const stops: Stop[] = [];
  for (const { r, arr, dep } of rows) {
    const code = String(r?.stnCode ?? '');
    const s = station(code);
    const lat = s?.lat ?? num(r?.coordinates?.latitude), lon = s?.lon ?? num(r?.coordinates?.longitude);
    if (!code || lat === undefined || lon === undefined) continue;
    if (!s) rememberStation({ code, name: String(r?.stnName ?? code), lat, lon });
    const pf = platformOf(r?.platform);
    stops.push({ code, name: s?.name ?? String(r?.stnName ?? code), lat, lon, arr: arr === undefined ? undefined : start + arr * M, dep: dep === undefined ? undefined : start + dep * M, ...(pf ? { platform: pf } : {}) });
  }
  const trainName = String(d?.trainInfo?.train_name ?? '').trim() || undefined;
  const days = String(d?.trainInfo?.running_days ?? '').trim();
  return stops.length >= 2 ? { stops, source: 'railkit', runDate: istYmd(start), ...(trainName ? { trainName } : {}), ...(/^[01]{7}$/.test(days) ? { runningDays: days } : {}) } : null;
}

export async function schedule(trainNo: string, dateYmd: string, at?: string): Promise<Schedule | null> {
  const r = await call('getTrainInfo', [trainNo], 30 * 86400, { trim: trimTrainInfo });
  return r?.ok ? parseSchedule(r.data, dateYmd, at) : null;
}

// ---------- Live status ----------

/** "20:40 17-Dec" from a run that started on startYmd -> epoch ms (a late-December run can end in January). */
function trackTime(s: unknown, startYmd: string): number | undefined {
  const m = String(s ?? '').trim().match(/^(\d{1,2}):(\d{2})\s+(\d{1,2})-([A-Za-z]{3})/);
  if (!m) return undefined;
  const mo = MONTHS.indexOf(m[4].toLowerCase());
  if (mo < 0) return undefined;
  const y = Number(startYmd.slice(0, 4)), startMo = Number(startYmd.slice(5, 7)) - 1;
  return Date.UTC(mo < startMo - 6 ? y + 1 : y, mo, Number(m[3]), Number(m[1]), Number(m[2])) - IST;
}

const trimTrack = (d: any) => ({
  status: d?.status, statusText: d?.statusText, isLive: d?.isLive, delayMinutes: d?.delayMinutes, lastUpdatedAt: d?.lastUpdatedAt,
  currentLocation: d?.currentLocation ? { stnCode: d.currentLocation.stnCode, status: d.currentLocation.status, delayMinutes: d.currentLocation.delayMinutes } : undefined,
  // every station passed (non-halts too) as a compact line for the map (route.ts); the rows below keep halts only
  line: routeFromTrack(d, station) ?? undefined,
  // intermediate (non-halt) points carry scheduled times only, so they add nothing to the delay
  route: (Array.isArray(d?.route) ? d.route : []).filter((r: any) => r?.isHalt !== false)
    .map((r: any) => ({ stnCode: r?.stnCode, status: r?.status, arrival: r?.arrival, departure: r?.departure, ...(platformOf(r?.platform) ? { platform: platformOf(r.platform) } : {}) })),
});

// RailKit marks stops the train has reached as 'arrived' (live answers, Dec 2026) and older answers as 'passed';
// 'at-station' is where it stands now. Anything else known ('departed', ...) except 'upcoming' counts as reached.
const reachedStop = (s: any) => typeof s?.status === 'string' && s.status !== '' && s.status !== 'upcoming';
const atStop = (s: any) => s?.status === 'at-station';

/** "Dec 17, 2026, 20:40" (IST) -> epoch ms */
function updatedAt(s: unknown): number | undefined {
  const m = String(s ?? '').trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})/);
  const mo = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return m && mo >= 0 ? Date.UTC(Number(m[3]), mo, Number(m[2]), Number(m[4]), Number(m[5])) - IST : undefined;
}
/** A reading older than this is not live. */
const STALE_MS = 90 * M;
/**
 * The feed says this is not a live reading: isLive false, or its last update is old. RailKit answers a run it has lost
 * track of with the scheduled times as "actual" (an on-time train that never left), which must not count as a reading.
 */
export function staleTrack(d: any, at: number): boolean {
  if (d?.isLive === false) return true;
  const u = updatedAt(d?.lastUpdatedAt);
  return u !== undefined && at - u > STALE_MS;
}

/**
 * Delay = latest actual vs scheduled time at the last passed / at-station stop, else the feed's own delay figure.
 * Null while the run has not started, when the reading is not live (staleTrack), or when the data says nothing.
 * `leg` adds the passenger's actual departure and arrival.
 */
export function parseTrack(trainNo: string, startYmd: string, d: any, at: number, leg?: { from: string; to: string }): Observation | null {
  if (/cancel/i.test(`${d?.status ?? ''} ${d?.statusText ?? ''}`)) return { trainNo, at, delayMin: 0, source: 'feed', cancelled: true };
  if (staleTrack(d, at)) return null;
  const route: any[] = Array.isArray(d?.route) ? d.route : [];
  const reached = route.filter(reachedStop);
  if (!reached.length) return null;
  let delay: number | undefined;
  for (let i = reached.length - 1; i >= 0 && delay === undefined; i--) {
    const s = reached[i];
    for (const ev of atStop(s) ? [s.arrival, s.departure] : [s.departure, s.arrival]) {
      const a = trackTime(ev?.actual, startYmd), sc = trackTime(ev?.scheduled, startYmd);
      if (a !== undefined && sc !== undefined) { delay = Math.round((a - sc) / M); break; }
    }
  }
  delay ??= num(d?.currentLocation?.delayMinutes) ?? num(d?.delayMinutes);
  if (delay === undefined) return null;
  const o: Observation = { trainNo, at, delayMin: delay, source: 'feed' };
  if (reached.length && reached[reached.length - 1]?.stnCode) o.lastStn = String(reached[reached.length - 1].stnCode);
  if (leg) {
    const platforms: Record<string, string> = {};
    for (const code of [leg.from, leg.to]) { const pf = platformOf(route.find((s) => s?.stnCode === code)?.platform); if (pf) platforms[code] = pf; }
    if (Object.keys(platforms).length) o.platforms = platforms;
    // left the boarding station: a later stop is reached (its own 'arrived' can mean standing there)
    const i = route.findIndex((s) => s?.stnCode === leg.from);
    const left = i >= 0 && (/^(passed|departed)$/.test(route[i]?.status) || route.slice(i + 1).some(reachedStop)) ? route[i] : undefined;
    const dep = trackTime(left?.departure?.actual, startYmd);
    if (dep !== undefined) o.departedAt = dep;
    const there = route.find((s) => s?.stnCode === leg.to && reachedStop(s));
    const arr = trackTime(there?.arrival?.actual, startYmd);
    if (arr !== undefined) o.arrivedAt = arr;
  }
  return o;
}

/** Live reading plus whether the source failed (as opposed to "run not started yet"); 'stale': it answered, but not live. */
/** `line`: the train's whole route line (every station passed) whenever the feed answered, live or not (route.ts). */
export async function liveFeed(trainNo: string, startYmd: string, leg?: { from: string; to: string }, now = Date.now()): Promise<{ obs: Observation | null; failed: boolean; reason?: RkFail | 'no-key' | 'stale'; fact?: TrainFact; line?: TrainRoute }> {
  // RailKit tracks runs that started today or up to five days ago; other dates are not worth a call
  if (startYmd > istYmd(now) || startYmd < istYmd(now - 5 * DAY)) return { obs: null, failed: false };
  const r = await call('trackTrainV2', [trainNo, ymdToDmy(startYmd)], 300, { trim: trimTrack });
  if (!r) return { obs: null, failed: true, reason: 'no-key' };
  if (!r.ok) return { obs: null, failed: true, reason: r.reason };
  const cancelled = /cancel/i.test(`${r.data?.status ?? ''} ${r.data?.statusText ?? ''}`);
  // a diverted or rescheduled train is news even when the reading is not live (a rescheduled run has not started)
  const fact = trainFactOf(r.data, r.at);
  const ln = routeFromTrack(r.data, station), line = ln ? { line: ln } : {};
  if (!cancelled && staleTrack(r.data, r.at)) return fact ? { obs: null, failed: false, fact, ...line } : { obs: null, failed: true, reason: 'stale', ...line };
  return { obs: parseTrack(trainNo, startYmd, r.data, r.at, leg), failed: false, ...(fact ? { fact } : {}), ...line };
}

export async function liveStatus(trainNo: string, startDateYmd: string, leg?: { from: string; to: string }): Promise<Observation | null> {
  return (await liveFeed(trainNo, startDateYmd, leg)).obs;
}

// ---------- Live Train Map: every running train's position in one call ----------

/** Where a run is now (Live Train Map). runDate = the run's start date (YYYY-MM-DD), as on a leg. */
export interface LivePos { trainNo: string; runDate: string; stnCode: string; lat: number; lon: number; nextCode?: string; nextLat?: number; nextLon?: number; at: number; sweepAt: number }
const dmyToYmd = (s: unknown) => { const m = String(s ?? '').match(/^(\d{2})-(\d{2})-(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined; };
/** The runs asked for (`want`: "<trainNo>#<runDate>") from a Live Train Map answer; stale snapshots give nothing. */
export function parseLiveMap(d: any, want: Set<string>): LivePos[] {
  if (!d || d.stale === true) return [];
  const sweepAt = Date.parse(String(d.lastSweepAt ?? '')) || 0;
  const out: LivePos[] = [];
  for (const t of Array.isArray(d.trains) ? d.trains : []) {
    const trainNo = String(t?.trainNo ?? ''), runDate = dmyToYmd(t?.journeyDate);
    if (!runDate || !want.has(`${trainNo}#${runDate}`)) continue;
    const c = t.currentStation, n = t.upcomingStation;
    const lat = num(c?.lat), lon = num(c?.lon);
    if (lat === undefined || lon === undefined || !c?.code) continue;
    out.push({ trainNo, runDate, stnCode: String(c.code), lat, lon, sweepAt, at: Date.parse(String(t.lastChangedAt ?? '')) || sweepAt,
      ...(n?.code && num(n.lat) !== undefined && num(n.lon) !== undefined ? { nextCode: String(n.code), nextLat: num(n.lat), nextLon: num(n.lon) } : {}) });
  }
  return out;
}
/** One Live Train Map call (no cache row: the caller stores the runs it wants). Null when RailKit is not available. */
export async function liveMapPositions(want: Set<string>): Promise<LivePos[] | null> {
  if (!want.size) return [];
  const r = await call('getLiveTrainMap', [], 0, { cache: false, timeoutMs: 15_000, trim: (d) => ({ stale: d?.stale, lastSweepAt: d?.lastSweepAt, trains: parseLiveMap(d, want) }) });
  return r?.ok ? (r.data?.trains ?? []) : null;
}

// ---------- A train's record: average delays over its last 3 months of runs ----------

export interface TrainHistory { runs: number; avgDelayMin: number; avgArrDelayMin?: number; from: string; to: string; stations?: Record<string, number> }
const dmy = (s: unknown) => dmyToYmd(s) ?? '';
/** getTrainDelays answer -> averages; `stops` keeps only those stations' average arrival delays. */
export function parseDelays(d: any, stops?: string[]): TrainHistory | null {
  const runs = num(d?.summary?.totalRuns), avg = num(d?.summary?.averageDelayMinutes);
  if (!runs || avg === undefined) return null;
  const keep = stops ? new Set(stops) : undefined, stations: Record<string, number> = {};
  for (const st of Array.isArray(d?.stations) ? d.stations : []) {
    const v = num(st?.arrival?.averageDelayMinutes) ?? num(st?.departure?.averageDelayMinutes);
    if (st?.stationCode && v !== undefined && (!keep || keep.has(st.stationCode))) stations[st.stationCode] = Math.round(v);
  }
  const arr = num(d?.summary?.averageDestinationArrivalDelayMinutes);
  return { runs, avgDelayMin: Math.round(avg), ...(arr !== undefined ? { avgArrDelayMin: Math.round(arr) } : {}), from: dmy(d?.period?.fromDate), to: dmy(d?.period?.toDate), ...(Object.keys(stations).length ? { stations } : {}) };
}
/** Cached a day per train. Null when unknown (no runs in 3 months, RailKit down). */
export async function trainHistory(trainNo: string, stops?: string[]): Promise<TrainHistory | null> {
  const r = await call('getTrainDelays', [trainNo], 86400);
  return r?.ok ? parseDelays(r.data, stops) : null;
}

// ---------- Reliability: arrival delay at one station over the train's last completed runs (getTrainHistory) ----------

/** runs: completed runs counted; onTimePct: share arriving <= ON_TIME_MIN late; at: station code; last: delays, newest first. */
export interface Reliability { runs: number; onTimePct: number; avgDelayMin: number; at: string; last: number[] }
export const ON_TIME_MIN = 15;
/** Fewer runs than this: no percentage (never one made from one or two runs). */
export const RELIABLE_MIN_RUNS = 3;
/** Dates asked per leg, at most. */
export const RUNS_MAX = 10;
const RUN_DONE_TTL = 30 * 86400, RUN_OPEN_TTL = 6 * 3600, RUN_NONE_TTL = 12 * 3600;

const trimHistory = (d: any) => ({
  journeyDate: d?.journeyDate, destinationStationCode: d?.destinationStationCode,
  stations: (Array.isArray(d?.stations) ? d.stations : []).map((s: any) => ({ stationCode: s?.stationCode, arrival: s?.arrival })),
});
/** "00:09" -> 9, "On Time" -> 0, else undefined. */
const delayText = (s: unknown) => { const x = String(s ?? '').trim(); if (/^on\s*time$/i.test(x)) return 0; const m = x.match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : undefined; };

/**
 * One getTrainHistory answer -> the arrival delay (whole minutes, early = 0) at `at`, else at the run's destination.
 * Undefined when the run has not reached that station (still running, or no such run).
 */
export function runDelay(d: any, at?: string): { at: string; delayMin: number } | undefined {
  const st: any[] = Array.isArray(d?.stations) ? d.stations : [];
  const start = dmyToYmd(d?.journeyDate);
  const s = (at && st.find((x) => x?.stationCode === at)) || st.find((x) => x?.stationCode === d?.destinationStationCode) || st[st.length - 1];
  if (!s?.stationCode || !start) return undefined;
  const a = trackTime(s.arrival?.actual, start), sc = trackTime(s.arrival?.scheduled, start);
  const min = a !== undefined && sc !== undefined ? Math.round((a - sc) / M) : a !== undefined ? delayText(s.arrival?.delay) : undefined;
  return min === undefined ? undefined : { at: String(s.stationCode), delayMin: Math.max(0, min) };
}

/** Delays of completed runs (newest first) -> the reliability shown; null under RELIABLE_MIN_RUNS. */
export function reliabilityOf(delays: number[], at: string): Reliability | null {
  if (delays.length < RELIABLE_MIN_RUNS) return null;
  return { runs: delays.length, onTimePct: Math.round((100 * delays.filter((x) => x <= ON_TIME_MIN).length) / delays.length), avgDelayMin: Math.round(delays.reduce((s, x) => s + x, 0) / delays.length), at, last: delays };
}

/**
 * Start dates (YYYY-MM-DD, newest first) of the train's last runs that have surely reached the station: `arrOffsetMin` is
 * how long after the run-start midnight (IST) the train is due there; 3 h slack for delays. With `runningDays` only the
 * days it runs, up to 30 days back; without, the last days in a row. At most `max`.
 */
export function pastRunDates(now: number, arrOffsetMin: number, runningDays?: string, max = RUNS_MAX): string[] {
  const out: string[] = [];
  const known = !!runningDays && /^[01]{7}$/.test(runningDays) && runningDays.includes('1');
  for (let k = 0; k <= 30 && out.length < max; k++) {
    const ymd = istYmd(now - k * DAY);
    if (istToEpoch(ymd, '00:00') + (arrOffsetMin + 180) * M > now) continue;
    if (known && runningDays![(new Date(ymd + 'T00:00:00Z').getUTCDay() + 6) % 7] !== '1') continue;
    out.push(ymd);
  }
  return out;
}

/**
 * The train's last up-to-10 completed runs (getTrainHistory, one call per date) -> reliability at `at` (the passenger's
 * get-down station, else the destination). A completed run is cached 30 days, a run still under way 6 h, "no run on this
 * date" 12 h. `transient`: a date failed for a reason worth retrying later (budget, quota, rate limit, 5xx, timeout, no key); only a
 * real not-found answer counts as "no run".
 * Tick only: never call this inside a user request.
 */
export async function trainRuns(trainNo: string, o: { at?: string; arrOffsetMin: number; runningDays?: string; now?: number }): Promise<{ reliability: Reliability | null; transient: boolean; asked: number }> {
  const dates = pastRunDates(o.now ?? Date.now(), o.arrOffsetMin, o.runningDays);
  const ttlFor = (d: any) => (!d?.stations?.length ? RUN_NONE_TTL : runDelay(d) ? RUN_DONE_TTL : RUN_OPEN_TTL);
  let transient = false, at = o.at ?? '';
  const delays: number[] = [];
  // One date after another: a quota, rate-limit or server answer stops the rest (nothing more spent, retried later).
  for (const ymd of dates) {
    const r = await call('getTrainHistory', [trainNo, ymdToDmy(ymd)], RUN_DONE_TTL, { trim: trimHistory, ttlFor, failTtl: RUN_NONE_TTL });
    if (!r || (!r.ok && !r.notFound)) { transient = true; break; }
    if (!r.ok) continue; // a real "no run that day"
    const d = runDelay(r.data, o.at);
    if (d) { delays.push(d.delayMin); at = d.at; }
  }
  return { reliability: reliabilityOf(delays, at), transient, asked: dates.length };
}
/** The days a train runs ('1111100', Mon..Sun) from its cached timetable (getTrainInfo, 30 days). */
export async function runningDaysOf(trainNo: string): Promise<string | undefined> {
  const r = await call('getTrainInfo', [trainNo], 30 * 86400, { trim: trimTrainInfo });
  const days = r?.ok ? String(r.data?.trainInfo?.running_days ?? '').trim() : '';
  return /^[01]{7}$/.test(days) ? days : undefined;
}

// ---------- Trains between stations, fares, seats ----------

const NOT_BOOKABLE = new Set(['GEN', 'GN', 'UR', 'PWD', 'PC', 'SLR']);

export function parseBetween(data: any, dateYmd: string): TrainOption[] {
  const dow = (new Date(dateYmd + 'T00:00:00Z').getUTCDay() + 6) % 7; // running_days is Mon..Sun
  const out: TrainOption[] = [];
  for (const t of Array.isArray(data) ? data : []) {
    const trainNo = String(t?.train_no ?? '').trim(), depMin = hhmm(t?.from_time);
    const dm = String(t?.travel_time ?? '').match(/(\d+):(\d{2})/), dur = dm ? Number(dm[1]) * 60 + Number(dm[2]) : undefined;
    if (!trainNo || depMin === undefined || dur === undefined || !t?.from_stn_code || !t?.to_stn_code) continue;
    const from = String(t.from_stn_code), to = String(t.to_stn_code), days = String(t.running_days ?? '');
    const dep = istToEpoch(dateYmd, '00:00') + depMin * M;
    out.push({
      trainNo, trainName: String(t.train_name ?? ''), from, to, fromName: station(from)?.name ?? t.from_stn_name, toName: station(to)?.name ?? t.to_stn_name,
      dep, arr: dep + dur * M, durationMin: dur,
      classes: String(t.classes_of_travel ?? '').split(',').map((c) => c.trim()).filter((c) => c && !NOT_BOOKABLE.has(c)),
      runsOnDate: /^[01]{7}$/.test(days) ? days[dow] === '1' : true, // the search was for this date; trust it when the field is missing
    });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

export async function trainsBetweenResult(from: string, to: string, dateYmd: string): Promise<{ list: TrainOption[]; ok: boolean; at?: number }> {
  const r = await call('searchTrainBetweenStations', [from, to, ymdToDmy(dateYmd)], 900);
  return r?.ok ? { list: parseBetween(r.data, dateYmd), ok: true, at: r.at } : { list: [], ok: false };
}

/** Direct trains leaving `from` on dateYmd (same-city stations included, e.g. GTNR for LKO); check runsOnDate. */
export async function trainsBetween(from: string, to: string, dateYmd: string): Promise<TrainOption[]> {
  return (await trainsBetweenResult(from, to, dateYmd)).list;
}

export const parseFare = (d: any): number | undefined => { const n = num(d?.totalFare); return n && n > 0 ? Math.round(n) : undefined; };

/** Total fare per person (general quota). Call only for a date the train runs from `from`; many trains have no fare data. */
export async function fare(trainNo: string, from: string, to: string, dateYmd: string, cls: string): Promise<number | undefined> {
  const r = await call('fareLookup', [trainNo, from, to, ymdToDmy(dateYmd), cls, 'GN'], 900);
  return r?.ok ? parseFare(r.data) : undefined;
}

export function parseAvailability(d: any): { seats?: string; fare?: number } {
  const first = Array.isArray(d?.availability) ? d.availability[0] : undefined;
  const text = first?.availabilityText ?? first?.status;
  return { seats: text ? String(text) : undefined, fare: parseFare(d?.fare) };
}

/** Seat status and, when the answer carries it, the fare: one call instead of two. */
export async function availability(trainNo: string, from: string, to: string, dateYmd: string, cls: string): Promise<{ seats?: string; fare?: number }> {
  const r = await call('getAvailability', [trainNo, from, to, ymdToDmy(dateYmd), cls, 'GN'], 900);
  return r?.ok ? parseAvailability(r.data) : {};
}

export async function seats(trainNo: string, from: string, to: string, dateYmd: string, cls: string): Promise<string | undefined> {
  return (await availability(trainNo, from, to, dateYmd, cls)).seats;
}

// ---------- Legs ----------

export function legFromPnr(p: PnrInfo, id: string, stops?: Stop[] | null, runDate?: string): TripLeg {
  let route = stops ?? undefined;
  // If the timetable's day count disagrees with the ticket by whole days, trust the ticket's date.
  const iF = route?.findIndex((s) => s.code === p.from) ?? -1;
  if (route && iF >= 0 && p.schedDep && route[iF].dep) {
    const days = Math.round((p.schedDep - route[iF].dep!) / DAY);
    if (days) { const sh = (t?: number) => (t === undefined ? t : t + days * DAY); route = route.map((s) => ({ ...s, arr: sh(s.arr), dep: sh(s.dep) })); runDate = runDate && istYmd(istToEpoch(runDate, '00:00') + days * DAY); }
  }
  const iFrom = route?.findIndex((s) => s.code === p.from) ?? -1, iTo = route?.findIndex((s) => s.code === p.to) ?? -1;
  const dep = iFrom >= 0 ? route![iFrom].dep : p.schedDep, arr = iTo >= 0 ? route![iTo].arr : p.schedArr;
  return {
    id, pnr: p.pnr, trainNo: p.trainNo, trainName: p.trainName, from: p.from, to: p.to, schedDep: dep ?? 0, schedArr: arr ?? 0,
    stops: iFrom >= 0 && iTo > iFrom ? route!.slice(iFrom, iTo + 1) : undefined,
    cls: p.cls, runDate: runDate ?? p.date, scheduleSource: 'railkit',
  };
}
