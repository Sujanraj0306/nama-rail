/**
 * Train search: direct trains and one-change routes for a date, with fares and seats for the top few only (budget).
 * Live data comes from rail.ts. When the live source gives nothing at all we fall back to the 2016 timetable with an
 * honest note. The change level is the engine's arithmetic (defaultTransfer + levelForMargin), never a model.
 * A search between two cities covers all their stations (Chennai = MAS, MS, TBM, ...): RailKit lists them itself, the
 * 2016 timetable is asked for each pair, and a change may arrive at one station of a city and leave from another.
 */
import stations from '../../packages/engine/data/stations.json';
import overrides from '../../packages/engine/data/station-overrides.json';
import { BIG_JUNCTIONS, canChange, CITIES, cityCodes, cityOf, currentCode, Level, levelForMargin, rank, REGIONS, RoadLookup, TransferInfo, transferPlan } from '@nama/engine';
import { UserError } from './errors';
import { countCalls } from './railkit';
import { availability, fare, station, stationAsync, stationsByNameLive, TrainOption, trainsBetweenResult, within } from './rail';
import { changeCandidates, oldTrainsBetween, roadChangePairs, trainsAt } from './timetable';
import { cachedRoads } from './road';

const M = 60_000, DAY = 86_400_000, IST = 5.5 * 3_600_000;
export const CLASSES = ['SL', '3A', '2A', '1A', 'CC', '3E', '2S', 'EC'];
// TODO (Notion task "Book button opens the right search"): no IRCTC deep-link format is confirmed yet, so this opens the search page.
export const BOOK_URL = 'https://www.irctc.co.in/nget/train-search';
export const TIMETABLE_NOTE = 'Live data unavailable, showing the 2016 timetable. Check times before you travel.';
export const NOTHING_NOTE = 'No trains found between these stations on this date. Live data may be unavailable; check IRCTC before you travel.';
export const PARTLY_NOTE = 'Some train searches failed; the list may be incomplete. Check IRCTC before you travel.';
/** Two stations of one city (MAS -> MS): only trains between exactly these two are listed; none found. */
export const sameCityNote = (city: string) => `Both stations are in ${city}: only trains between these two stations are listed, and none was found. Crossing town is quicker by road or local train.`;
const MAX_CHANGE_MIN = 12 * 60;
const PRICE_DEADLINE = 25_000;
/** One-change routes are looked for when fewer direct trains than this run that day (or the query asks, changes=1). */
const ENOUGH_DIRECT = 3;
/** Change places asked about per search: 1 RailKit call each for the first leg, 1-2 for the second (only when a first leg runs). */
const CHANGE_PLACES = 4;

export interface Option {
  trainNo: string; trainName: string; from: string; to: string; fromName: string; toName: string;
  dep: number; arr: number; durationMin: number; classes: string[]; runsOnDate: boolean;
  /** old timetable: we do not know the running days, so runsOnDate is false and this is true */
  runningDaysUnknown?: boolean;
  fare?: { cls: string; perPerson: number; total: number }; seats?: string; bookUrl: string;
}
/** transfer: a change between two different stations by road (same city or a nearby town), with km, road time and approx. fares */
export interface Route { legs: [Option, Option]; changeAt: string; changeName: string; changeMin: number; transferMin: number; level: Level; totalFare?: number; perPerson?: number; transfer?: TransferInfo }
export interface SearchMeta {
  /** RailKit SDK calls this search made (cache hits not counted) */
  railkitCalls: number;
  /** one-change routes were looked for (fewer than 3 direct trains that day, or changes=1) */
  changesSearched: boolean;
  /** the change places asked about (main station code of each city), best first; for a change by road to a nearby
   *  town, the station the first train ends at (the same code may then appear twice) */
  changePlaces: string[];
  /** the current name of each change place, same order (so the app can name places no route passes through); a change
   *  by road reads 'Coimbatore Jn → Mettupalayam' */
  changePlaceNames: string[];
  /** fares and seats were looked up (not with fares=0, never on the old timetable) */
  faresSearched: boolean;
  /** both stations are in this city: only trains between exactly these two, never one-change routes */
  sameCity?: string;
  /** the live search for direct trains failed (other searches worked): `direct` is not "no trains" */
  directFailed?: boolean;
  /** then the direct trains come from the 2016 timetable (labelled in the app, check times) */
  directSource?: 'timetable2016';
}
/** noteCode names the note for the app (shown in the user's language); note is the English text. */
export interface SearchResult { checkedAt: number; source: 'live' | 'timetable'; note?: string; noteCode?: 'timetable2016' | 'nothing' | 'partly' | 'sameCity'; direct: Option[]; oneChange: Route[]; meta: SearchMeta }
/** changes: true = always look for one-change routes, false = never, undefined = when fewer than 3 direct trains run. */
export interface SearchQuery { from: string; to: string; date: string; pax: number; cls: string; changes?: boolean; fares: boolean }

export const istDate = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
export const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export function validYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

const code = (x?: string) => String(x ?? '').trim().toUpperCase();

export function parseSearch(q: Record<string, string | undefined>, now = Date.now()): SearchQuery {
  const from = currentCode(code(q.from)), to = currentCode(code(q.to)); // old codes (CSTM, ALD) mean today's station
  if (!from || !to) throw new UserError('Choose where you start and where you are going.');
  for (const c of [from, to]) if (!station(c)) throw new UserError(/^[A-Z0-9]{1,8}$/.test(c) ? `Unknown station code ${c}. Pick a station from the list.` : 'Unknown station. Pick a station from the list.');
  if (from === to) throw new UserError('Start and destination are the same station.');
  return { from, to, ...parseRest(q, now) };
}

/** Date, passengers and class: checked before any station lookup, so a bad search never costs a RailKit call. */
function parseRest(q: Record<string, string | undefined>, now: number): Omit<SearchQuery, 'from' | 'to'> {
  const date = String(q.date ?? '').trim();
  if (!validYmd(date)) throw new UserError('Date must look like 2026-12-24.');
  const today = istDate(now), last = addDays(today, 120);
  if (date < today || date > last) throw new UserError(`Pick a date from today up to 120 days ahead (${today} to ${last}).`);
  const pax = q.pax === undefined || q.pax === '' ? 1 : Number(q.pax);
  if (!Number.isInteger(pax) || pax < 1 || pax > 20) throw new UserError('Passengers must be a whole number from 1 to 20.');
  const cls = code(q.cls) || 'SL';
  if (!CLASSES.includes(cls)) throw new UserError(`Class must be one of ${CLASSES.join(', ')}.`);
  const changes = flag(q.changes, 'changes'), fares = flag(q.fares, 'fares') ?? true;
  return { date, pax, cls, ...(changes === undefined ? {} : { changes }), fares };
}

/** '1' / '0' (also true/false, yes/no); empty means not given. */
function flag(v: string | undefined, name: string): boolean | undefined {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return undefined;
  if (['1', 'true', 'yes'].includes(s)) return true;
  if (['0', 'false', 'no'].includes(s)) return false;
  throw new UserError(`${name} must be 0 or 1.`);
}

/** What the live provider may add to a TrainOption (field names from the RailKit unit). */
type Live = TrainOption & { runsOnDate?: boolean; runningDays?: string };

function runsOn(o: Live, dateYmd: string): boolean {
  if (typeof o.runsOnDate === 'boolean') return o.runsOnDate;
  if (typeof o.runningDays === 'string' && /^[01]{7}$/.test(o.runningDays)) return o.runningDays[(new Date(dateYmd + 'T00:00:00Z').getUTCDay() + 6) % 7] === '1'; // Mon..Sun
  return true; // the live search listed it for this date
}

function option(o: Live, runsOnDate: boolean, unknownDays = false): Option | null {
  if (!o || !(o.arr > o.dep)) return null;
  const raw: unknown = o.classes;
  const classes = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  return {
    trainNo: String(o.trainNo), trainName: o.trainName ?? '', from: o.from, to: o.to,
    // current name from our list, else RailKit's own name for a station we do not know yet, else the code
    fromName: station(o.from)?.name ?? o.fromName ?? o.from, toName: station(o.to)?.name ?? o.toName ?? o.to,
    dep: o.dep, arr: o.arr, durationMin: Math.round((o.arr - o.dep) / M), classes, runsOnDate,
    ...(unknownDays ? { runningDaysUnknown: true } : {}), bookUrl: BOOK_URL,
  };
}
const isOption = (o: Option | null): o is Option => !!o;

/** One live search. `ok` false means the search failed (timeout, budget, provider down), not "no trains". */
async function live(from: string, to: string, date: string): Promise<{ opts: Option[]; ok: boolean; at?: number }> {
  let r: { list: Live[]; ok: boolean; at?: number };
  try { r = await trainsBetweenResult(from, to, date); } catch { r = { list: [], ok: false }; }
  return { opts: (Array.isArray(r.list) ? r.list : []).map((o) => option(o, runsOn(o, date))).filter(isOption), ok: r.ok, at: r.at };
}
/** 2016 timetable between every station of both cities (the given stations first), one entry per train; `exact`: only these two. */
function old(from: string, to: string, date: string, exact = false): Option[] {
  const seen = new Set<string>(), out: Option[] = [];
  for (const f of exact ? [from] : cityCodes(from)) for (const t of exact ? [to] : cityCodes(to)) for (const o of oldTrainsBetween(f, t, date)) {
    if (seen.has(o.trainNo)) continue;
    seen.add(o.trainNo);
    const opt = option(o, false, true);
    if (opt) out.push(opt);
  }
  return out.sort((a, b) => a.dep - b.dep);
}
const usable = (o: Option) => o.runsOnDate || !!o.runningDaysUnknown;
/**
 * Change places for a search, [A, B]: the train from the start ends at A and the next leaves from B. The same place
 * (A === B, rankCandidates) first; the places left are filled with changes by road to a nearby town where no train
 * meets (roadChangePairs: Madurai -> Coimbatore Jn, by road to Mettupalayam, Mettupalayam -> Udagamandalam).
 */
export function changePairs(from: string, to: string, n = CHANGE_PLACES): [string, string][] {
  const same = changeCandidates(from, to, n).map((c) => [c, c] as [string, string]);
  return [...same, ...roadChangePairs(from, to, n - same.length)];
}
/** The city both stations belong to (MAS and MS: Chennai), else undefined. */
const oneCity = (a: string, b: string) => { const c = cityOf(a); return c && c === cityOf(b) ? c : undefined; };

/**
 * Pair first legs with second legs that leave the same station (or the same city, or a nearby town by road) after the
 * transfer time and within 12 h. `road`: cached road times between two different stations (never a live call per
 * result); without one the engine's estimate (or the city's cross-town time) is used.
 */
export function pairRoutes(first: Option[], second: Option[], road?: RoadLookup): Route[] {
  const out: Route[] = [];
  for (const a of first.filter(usable)) for (const b of second.filter(usable)) {
    if (a.trainNo === b.trainNo || !canChange(a.to, b.from, station)) continue;
    const changeMin = Math.round((b.dep - a.arr) / M);
    // another station needs the road time (Chennai Egmore -> Chennai Central: 75 min across town, or the road time)
    const plan = transferPlan(a.to, b.from, station, road, (c) => station(c)?.name);
    const transferMin = plan.min;
    if (transferMin === null || changeMin < transferMin || changeMin > MAX_CHANGE_MIN) continue;
    const changeName = a.to === b.from ? a.toName : `${a.toName} → ${b.fromName}`;
    out.push({ legs: [a, b], changeAt: a.to, changeName, changeMin, transferMin, level: levelForMargin(changeMin - transferMin), ...(plan.info ? { transfer: plan.info } : {}) });
  }
  return out;
}

/** Cached road times for every change between two different stations these legs could make (DynamoDB reads only). */
function roadsBetween(pairs: [Option[], Option[]][]): Promise<RoadLookup> {
  const keys: [string, string][] = [];
  for (const [first, second] of pairs) {
    const ends = new Set(first.filter(usable).map((o) => o.to)), starts = new Set(second.filter(usable).map((o) => o.from));
    for (const a of ends) for (const b of starts) if (a !== b && canChange(a, b, station)) keys.push([a, b]);
  }
  return keys.length ? cachedRoads(keys) : Promise.resolve(() => undefined);
}

/** A train without the class asked for (when its classes are known) cannot be booked in it. */
const lacks = (o: Option, cls?: string) => !!cls && o.classes.length > 0 && !o.classes.includes(cls);
/**
 * Earliest final arrival first; one route per second train (the safest change, then the shortest wait). With `cls`,
 * routes where a train has no such class (when known) come after the others.
 */
export function bestRoutes(routes: Route[], n = 3, cls?: string): Route[] {
  const noCls = (r: Route) => Number(r.legs.some((o) => lacks(o, cls)));
  const sorted = [...routes].sort((x, y) => noCls(x) - noCls(y) || x.legs[1].arr - y.legs[1].arr || rank(x.level) - rank(y.level) || y.legs[0].dep - x.legs[0].dep);
  const seen = new Set<string>();
  const out: Route[] = [];
  for (const r of sorted) {
    const k = `${r.legs[1].trainNo}|${istDate(r.legs[1].dep)}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(r);
    if (out.length === n) break;
  }
  return out;
}

async function price(o: Option, cls: string, pax: number) {
  if (o.classes.length && !o.classes.includes(cls)) return;
  const d = istDate(o.dep);
  // the seat answer usually carries the fare too: one RailKit call instead of two (fareLookup only when it does not)
  const a = await availability(o.trainNo, o.from, o.to, d, cls).catch(() => ({} as { seats?: string; fare?: number }));
  const s: unknown = a.seats;
  const f: unknown = a.fare ?? (await fare(o.trainNo, o.from, o.to, d, cls).catch(() => undefined));
  const per = typeof f === 'number' ? f : (f as Record<string, number> | undefined)?.[cls];
  if (typeof per === 'number' && per > 0) o.fare = { cls, perPerson: per, total: per * pax };
  if (typeof s === 'string' && s) o.seats = s;
}

/** Search, counting the RailKit calls it makes (meta.railkitCalls). */
export async function search(raw: Record<string, string | undefined>, now = Date.now()): Promise<SearchResult> {
  const started = Date.now(); // the whole request counts toward the price deadline, lookups included
  parseRest(raw, now);
  if (!code(raw.from) || !code(raw.to) || code(raw.from) === code(raw.to)) parseSearch(raw, now); // the clear error, no lookup
  const { value, calls } = await countCalls(() => runSearch(raw, now, started));
  value.meta.railkitCalls = calls;
  return value;
}

async function runSearch(raw: Record<string, string | undefined>, now: number, started: number): Promise<SearchResult> {
  // Stations newer than the bundled list (anywhere in India) are looked up once so parseSearch knows them.
  await Promise.all([raw.from, raw.to].map((c) => within(stationAsync(String(c ?? '')).catch(() => undefined), 8_000)));
  const q = parseSearch(raw, now);
  const next = addDays(q.date, 1);
  // RailKit lists the trains from and to the other stations of both cities too (MDU -> MAS includes Chennai Egmore).
  // Two stations of ONE city (MAS -> MS, SBC -> YPR): only trains between exactly these two, never the city's other
  // stations (they would include trains going the other way) and no change routes (they would start and end in the city).
  const city = oneCity(q.from, q.to);
  const searches: Awaited<ReturnType<typeof live>>[] = [];
  const ask = async (from: string, to: string, date: string) => { const r = await live(from, to, date); searches.push(r); return r.opts; };
  const direct = (await ask(q.from, q.to, q.date)).filter((o) => !city || (currentCode(o.from) === q.from && currentCode(o.to) === q.to));
  const directOk = searches[0].ok;
  // one-change routes cost RailKit calls: only when few direct trains run that day, or when asked (changes=1)
  const wantChanges = (opts: Option[]) => !city && (q.changes ?? opts.filter(usable).length < ENOUGH_DIRECT);
  let places: [string, string][] = [], routes: Route[] = [], liveLegs = false, changesSearched = false;
  if (wantChanges(direct)) {
    changesSearched = true;
    places = changePairs(q.from, q.to);
    // two road changes from one place (Coimbatore Jn -> Mettupalayam, -> Coonoor) share the first leg's search
    const firstTo = new Map<string, Promise<Option[]>>();
    const first = await Promise.all(places.map(([a]) => firstTo.get(a) ?? firstTo.set(a, ask(q.from, a, q.date)).get(a)!));
    // second legs only on the days a running first leg reaches the change city (a change waits at most 12 h)
    const days = first.map((l) => [...new Set(l.filter((o) => o.runsOnDate).flatMap((a) => [istDate(a.arr), istDate(a.arr + MAX_CHANGE_MIN * M)]))]);
    const second = await Promise.all(places.map(([, b], i) => Promise.all(days[i].map((d) => ask(b, q.to, d))).then((x) => x.flat())));
    const road = await roadsBetween(places.map((_, i) => [first[i], second[i]]));
    routes = places.flatMap((_, i) => pairRoutes(first[i], second[i], road));
    liveLegs = first.some((l) => l.length > 0) || second.some((l) => l.length > 0);
  }
  const worked = searches.filter((x) => x.ok);
  let source: SearchResult['source'] = 'live', note: string | undefined;
  let directOpts = direct, directOld = false;
  const directFailed = !directOk;
  // a failed search looks like "no trains": say so when any of them failed (direct or a change leg)
  if (direct.length || liveLegs) {
    if (worked.length < searches.length) note = PARTLY_NOTE;
    // the direct search itself failed while change legs came back: never "no direct train"; the 2016 timetable's
    // direct trains fill in, labelled (they are often the quickest way, e.g. Madurai -> Bengaluru)
    if (!directOk) {
      directOpts = old(q.from, q.to, q.date, !!city);
      directOld = directOpts.length > 0;
    }
  }
  else {
    // nothing live at all: no key, budget used up, or the provider is down
    const oldDirect = old(q.from, q.to, q.date, !!city);
    changesSearched = wantChanges(oldDirect);
    places = changesSearched ? (places.length ? places : changePairs(q.from, q.to)) : [];
    const legs = places.map(([a, b]) => [old(q.from, a, q.date), [...old(b, q.to, q.date), ...old(b, q.to, next)]] as [Option[], Option[]]);
    const road = await roadsBetween(legs);
    const oldRoutes = legs.flatMap(([a, b]) => pairRoutes(a, b, road));
    if (oldDirect.length || oldRoutes.length) { source = 'timetable'; note = TIMETABLE_NOTE; directOpts = oldDirect; routes = oldRoutes; }
    else note = city ? sameCityNote(city.name) : NOTHING_NOTE;
  }
  directOpts.sort((a, b) => Number(b.runsOnDate) - Number(a.runsOnDate) || a.dep - b.dep);
  // a route using a train that also runs direct is pointless: board that train at the start instead
  const directNos = new Set(directOpts.filter(usable).map((o) => o.trainNo));
  const oneChange = bestRoutes(routes.filter((r) => !directNos.has(r.legs[0].trainNo) && !directNos.has(r.legs[1].trainNo)), 3, q.cls);
  const faresSearched = source === 'live' && q.fares;
  if (faresSearched) {
    // fares and seats for the top 3 options only: running direct trains first, then routes
    const top = [...directOpts.filter((o) => o.runsOnDate).map((o) => [o]), ...oneChange.map((r) => [...r.legs])].slice(0, 3);
    // prices only while the request has time (API Gateway: 29 s); late answers still land in the cache for the next search
    await within(Promise.all([...new Set(top.flat())].map((o) => price(o, q.cls, q.pax))), Math.max(1_000, PRICE_DEADLINE - (Date.now() - started)));
    for (const r of oneChange) if (r.legs[0].fare && r.legs[1].fare) { r.perPerson = r.legs[0].fare.perPerson + r.legs[1].fare.perPerson; r.totalFare = r.perPerson * q.pax; }
  }
  // when the live list was fetched (the oldest answer used; cached answers can be up to 15 minutes old)
  const ats = worked.map((x) => x.at).filter((x): x is number => typeof x === 'number');
  const checkedAt = source === 'live' && ats.length ? Math.min(...ats) : Date.now();
  const name = (c: string) => station(c)?.name ?? c;
  const noteCode = note === TIMETABLE_NOTE ? 'timetable2016' as const : note === NOTHING_NOTE ? 'nothing' as const : note === PARTLY_NOTE ? 'partly' as const : city && note ? 'sameCity' as const : undefined;
  return {
    checkedAt, source, ...(note ? { note, noteCode } : {}), direct: directOpts, oneChange,
    meta: {
      railkitCalls: 0, changesSearched, changePlaces: places.map(([a]) => a),
      changePlaceNames: places.map(([a, b]) => (a === b ? name(a) : `${name(a)} → ${name(b)}`)), faresSearched, ...(city ? { sameCity: city.name } : {}),
      ...(directFailed ? { directFailed } : {}), ...(directOld ? { directSource: 'timetable2016' as const } : {}),
    },
  };
}

const LOCAL = stations as unknown as Record<string, [number, number, string]>;
type Entry = { code: string; name: string; words: string[]; names: string[] };
let INDEX: Entry[] | undefined;

/**
 * One entry per current station: the bundled list plus new and renamed stations (station-overrides.json), with the
 * current name and every older name (CSMT is also "Mumbai CST", PRYJ also "Allahabad Jn").
 */
function index(): Entry[] {
  if (INDEX) return INDEX;
  const names = new Map<string, Set<string>>();
  const add = (code: string, name: string) => (names.get(code) ?? names.set(code, new Set()).get(code)!).add(name.toLowerCase());
  for (const [code, [, , name]] of Object.entries(LOCAL)) add(currentCode(code), name);
  for (const code of Object.keys(overrides.stations)) add(code, station(code)?.name ?? code);
  INDEX = [...names].flatMap(([code, set]) => {
    const s = station(code);
    // signal cabins, yards, goods sidings and panels are not where passengers board (unless trains stop there)
    if (!s || (NOT_FOR_PASSENGERS.test(s.name) && !trainsAt(code).length)) return [];
    const all = [s.name.toLowerCase(), ...set];
    return [{ code, name: s.name, names: all, words: all.flatMap((n) => n.split(/[\s\-.()/,]+/).filter(Boolean)) }];
  });
  return INDEX;
}

const NOT_FOR_PASSENGERS = /\b(CABIN|CABINE|CAB|YARD|GOODS?|PANEL|BLOCK HUT|SIDING|MARSHALL?ING)\b|\bJN\.?\s+[A-Z]$/i;

/** Old and local spellings: each city's own words (cities.ts), plus a few station names (hill stations, old names). */
const SYNONYMS: string[][] = [...CITIES.map((c) => c.names), ['madgaon', 'margao'], ['mughalsarai', 'deen dayal'], ['jhansi', 'virangana'],
  ['ooty', 'udagamandalam', 'udhagamandalam'], ['tanjore', 'thanjavur'], ['simla', 'shimla']];

/** The text as typed plus the same text in the other spellings: "bombay central" -> "mumbai central", "bangal" -> "bengaluru". */
export function spellings(q: string): string[] {
  const out = new Set([q]);
  // a whole word from 3 letters ("goa"), the start of one from 4 ("bang"): "new" alone would pull in all of Delhi
  if (q.length >= 3) for (const g of SYNONYMS) for (const w of g) {
    if (w === q || (q.length >= 4 && w.startsWith(q))) g.forEach((v) => out.add(v));
    else if (q.startsWith(w + ' ')) g.forEach((v) => out.add(v + q.slice(w.length)));
  }
  return [...out];
}

/** Cities (and Goa) named by the text: the whole name from 3 letters, its start from 4; exact names first. */
function citiesFor(q: string) {
  if (q.length < 3) return [];
  const all = [...CITIES, ...REGIONS];
  const words = (c: (typeof all)[number]) => [c.name.toLowerCase(), ...c.names];
  const hit = (c: (typeof all)[number]) => (words(c).includes(q) ? 0 : q.length >= 4 && words(c).some((n) => n.startsWith(q)) ? 1 : -1);
  return all.map((c) => ({ c, h: hit(c) })).filter((x) => x.h >= 0).sort((a, b) => a.h - b.h).map((x) => x.c);
}

/**
 * How busy a station is: big junctions first (the engine's list, which has new terminals such as SMVB that the 2016
 * data lacks), then the express trains (numbers starting 1 or 2) stopping there in the 2016 timetable.
 */
const busy = (code: string) => (BIG_JUNCTIONS.has(code) ? 10_000 : 0) + trainsAt(code).filter(([no]) => /^[12]/.test(no)).length;

export interface StationHit { code: string; name: string; city?: string }

/**
 * Station picker: exact code (old codes too) first; then, when the text is a city (Chennai, Madras, Bombay, Goa...),
 * all its stations, main station first, then the busiest; then names or codes starting with the text in any spelling,
 * then (only when nothing starts with it) names containing it. Busy stations first within each group. Each hit has its
 * current name and its city. Cabins, yards and goods sidings without trains are left out.
 */
export function searchStations(q: string, max = 8): StationHit[] {
  const s = String(q ?? '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 40);
  if (!s) return [];
  const S = s.toUpperCase(), exact = currentCode(S);
  const vs = spellings(s);
  const score = new Map<string, number>();
  const better = (code: string, n: number) => { if (!(score.get(code)! <= n)) score.set(code, n); };
  // a city typed in full ("goa", "pune") comes before a station code that happens to match it (GOA is Gohad Road)
  citiesFor(s).forEach((c, ci) => {
    const [main, ...rest] = c.codes.filter((code) => station(code));
    const area = (c.area ?? []).filter((code) => station(code)); // metro area (Thane, Ghaziabad) after the city's own
    const base = [c.name.toLowerCase(), ...c.names].includes(s) ? -1 : 1;
    [main, ...rest.sort((a, b) => busy(b) - busy(a)), ...area.sort((a, b) => busy(b) - busy(a))].forEach((code, i) => better(code, base + ci * 0.01 + i * 0.0001));
  });
  for (const st of index()) {
    if (st.code === exact) better(st.code, 0);
    else if (st.code.startsWith(S) || vs.some((v) => st.words.some((w) => w.startsWith(v)) || st.names.some((n) => n.startsWith(v)))) better(st.code, 2);
    else if (vs.some((v) => st.names.some((n) => n.includes(v)))) better(st.code, 3);
  }
  // a name merely containing the text ("Gooty" for "ooty") only when nothing starts with it
  const all = [...score].map(([code, sc]) => ({ code, sc, n: sc >= 2 ? busy(code) : 0, name: station(code)!.name }));
  const hits = all.some((h) => h.sc < 3) ? all.filter((h) => h.sc < 3) : all;
  hits.sort((a, b) => a.sc - b.sc || b.n - a.n || a.name.length - b.name.length);
  return hits.slice(0, Math.max(1, Math.min(max, 8))).map(({ code, name }) => hit(code, name));
}

const hit = (code: string, name: string): StationHit => { const city = cityOf(code)?.name; return city ? { code, name, city } : { code, name }; };

/** Picker across all of India: the bundled list first; when it has few matches, RailKit's station search (new stations). */
/** `mayAsk` is checked only when RailKit would be asked (the caller's share of lookups, see api.ts). */
export async function searchStationsAll(q: string, max = 8, mayAsk: () => Promise<boolean> = async () => true): Promise<StationHit[]> {
  const local = searchStations(q, max);
  if (local.length >= 3 || String(q ?? '').trim().length < 4 || !(await mayAsk())) return local;
  const live = await stationsByNameLive(String(q ?? '').slice(0, 40)).catch(() => []);
  const seen = new Set(local.map((s) => s.code));
  return [...local, ...live.filter((s) => !seen.has(s.code) && seen.add(s.code)).map((s) => hit(s.code, s.name))].slice(0, max);
}
