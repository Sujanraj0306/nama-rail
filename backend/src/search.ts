/**
 * Train search: direct trains and one-change routes for a date, with fares and seats for the top few only (budget).
 * Live data comes from rail.ts. When the live source gives nothing at all we fall back to the 2016 timetable with an
 * honest note. The change level is the engine's arithmetic (defaultTransfer + levelForMargin), never a model.
 */
import stations from '../../packages/engine/data/stations.json';
import { defaultTransfer, Level, levelForMargin, rank, sameCity } from '@nama/engine';
import { UserError } from './errors';
import { availability, fare, station, stationAsync, stationsByNameLive, TrainOption, trainsBetweenResult, within } from './rail';
import { changeCandidates, oldTrainsBetween, trainsAt } from './timetable';

const M = 60_000, DAY = 86_400_000, IST = 5.5 * 3_600_000;
export const CLASSES = ['SL', '3A', '2A', '1A', 'CC', '3E', '2S', 'EC'];
// TODO (Notion task "Book button opens the right search"): no IRCTC deep-link format is confirmed yet, so this opens the search page.
export const BOOK_URL = 'https://www.irctc.co.in/nget/train-search';
export const TIMETABLE_NOTE = 'Live data unavailable, showing the 2016 timetable. Check times before you travel.';
export const NOTHING_NOTE = 'No trains found between these stations on this date. Live data may be unavailable; check IRCTC before you travel.';
export const PARTLY_NOTE = 'Some train searches failed; the list may be incomplete. Check IRCTC before you travel.';
const MAX_CHANGE_MIN = 12 * 60;
const PRICE_DEADLINE = 25_000;

export interface Option {
  trainNo: string; trainName: string; from: string; to: string; fromName: string; toName: string;
  dep: number; arr: number; durationMin: number; classes: string[]; runsOnDate: boolean;
  /** old timetable: we do not know the running days, so runsOnDate is false and this is true */
  runningDaysUnknown?: boolean;
  fare?: { cls: string; perPerson: number; total: number }; seats?: string; bookUrl: string;
}
export interface Route { legs: [Option, Option]; changeAt: string; changeName: string; changeMin: number; transferMin: number; level: Level; totalFare?: number; perPerson?: number }
/** noteCode names the note for the app (shown in the user's language); note is the English text. */
export interface SearchResult { checkedAt: number; source: 'live' | 'timetable'; note?: string; noteCode?: 'timetable2016' | 'nothing' | 'partly'; direct: Option[]; oneChange: Route[] }
export interface SearchQuery { from: string; to: string; date: string; pax: number; cls: string }

export const istDate = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
export const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
export function validYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

const code = (x?: string) => String(x ?? '').trim().toUpperCase();

export function parseSearch(q: Record<string, string | undefined>, now = Date.now()): SearchQuery {
  const from = code(q.from), to = code(q.to);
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
  return { date, pax, cls };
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
    fromName: station(o.from)?.name ?? o.from, toName: station(o.to)?.name ?? o.to,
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
const old = (from: string, to: string, date: string) => oldTrainsBetween(from, to, date).map((o) => option(o, false, true)).filter(isOption);

/** Pair first legs with second legs that leave the same station (or same city) after the transfer time and within 12 h. */
export function pairRoutes(first: Option[], second: Option[]): Route[] {
  const usable = (o: Option) => o.runsOnDate || !!o.runningDaysUnknown;
  const out: Route[] = [];
  for (const a of first.filter(usable)) for (const b of second.filter(usable)) {
    if (a.trainNo === b.trainNo || !sameCity(a.to, b.from, station)) continue;
    const changeMin = Math.round((b.dep - a.arr) / M);
    const transferMin = defaultTransfer(a.to, b.from);
    if (changeMin < transferMin || changeMin > MAX_CHANGE_MIN) continue;
    out.push({ legs: [a, b], changeAt: a.to, changeName: a.toName, changeMin, transferMin, level: levelForMargin(changeMin - transferMin) });
  }
  return out;
}

/** Earliest final arrival first; one route per second train (the safest change, then the shortest wait). */
export function bestRoutes(routes: Route[], n = 3): Route[] {
  const sorted = [...routes].sort((x, y) => x.legs[1].arr - y.legs[1].arr || rank(x.level) - rank(y.level) || y.legs[0].dep - x.legs[0].dep);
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

export async function search(raw: Record<string, string | undefined>, now = Date.now()): Promise<SearchResult> {
  const started = Date.now(); // the whole request counts toward the price deadline, lookups included
  parseRest(raw, now);
  if (!code(raw.from) || !code(raw.to) || code(raw.from) === code(raw.to)) parseSearch(raw, now); // the clear error, no lookup
  // Stations newer than the bundled list (anywhere in India) are looked up once so parseSearch knows them.
  await Promise.all([raw.from, raw.to].map((c) => within(stationAsync(String(c ?? '')).catch(() => undefined), 8_000)));
  const q = parseSearch(raw, now);
  const next = addDays(q.date, 1);
  const cands = changeCandidates(q.from, q.to, 3);
  const searches = await Promise.all([
    live(q.from, q.to, q.date),
    ...cands.flatMap((b) => [live(q.from, b, q.date), live(b, q.to, q.date), live(b, q.to, next)]),
  ]);
  const [direct, ...legs] = searches.map((x) => x.opts);
  const worked = searches.filter((x) => x.ok);
  let source: SearchResult['source'] = 'live', note: string | undefined;
  let directOpts = direct, routes: Route[] = [];
  if (direct.length || legs.some((l) => l.length)) {
    routes = cands.flatMap((_, i) => pairRoutes(legs[3 * i], [...legs[3 * i + 1], ...legs[3 * i + 2]]));
    // a failed search looks like "no trains": say so when any of them failed (direct or a change leg)
    if (worked.length < searches.length) note = PARTLY_NOTE;
  } else {
    // nothing live at all: no key, budget used up, or the provider is down
    const oldDirect = old(q.from, q.to, q.date);
    const oldRoutes = cands.flatMap((b) => pairRoutes(old(q.from, b, q.date), [...old(b, q.to, q.date), ...old(b, q.to, next)]));
    if (oldDirect.length || oldRoutes.length) { source = 'timetable'; note = TIMETABLE_NOTE; directOpts = oldDirect; routes = oldRoutes; }
    else note = NOTHING_NOTE;
  }
  directOpts.sort((a, b) => Number(b.runsOnDate) - Number(a.runsOnDate) || a.dep - b.dep);
  // a route using a train that also runs direct is pointless: board that train at the start instead
  const directNos = new Set(directOpts.filter((o) => o.runsOnDate || o.runningDaysUnknown).map((o) => o.trainNo));
  const oneChange = bestRoutes(routes.filter((r) => !directNos.has(r.legs[0].trainNo) && !directNos.has(r.legs[1].trainNo)), 3);
  if (source === 'live') {
    // fares and seats for the top 3 options only: running direct trains first, then routes
    const top = [...directOpts.filter((o) => o.runsOnDate).map((o) => [o]), ...oneChange.map((r) => [...r.legs])].slice(0, 3);
    // prices only while the request has time (API Gateway: 29 s); late answers still land in the cache for the next search
    await within(Promise.all([...new Set(top.flat())].map((o) => price(o, q.cls, q.pax))), Math.max(1_000, PRICE_DEADLINE - (Date.now() - started)));
    for (const r of oneChange) if (r.legs[0].fare && r.legs[1].fare) { r.perPerson = r.legs[0].fare.perPerson + r.legs[1].fare.perPerson; r.totalFare = r.perPerson * q.pax; }
  }
  // when the live list was fetched (the oldest answer used; cached answers can be up to 15 minutes old)
  const ats = worked.map((x) => x.at).filter((x): x is number => typeof x === 'number');
  const checkedAt = source === 'live' && ats.length ? Math.min(...ats) : Date.now();
  const noteCode = note === TIMETABLE_NOTE ? 'timetable2016' as const : note === NOTHING_NOTE ? 'nothing' as const : note === PARTLY_NOTE ? 'partly' as const : undefined;
  return { checkedAt, source, ...(note ? { note, noteCode } : {}), direct: directOpts, oneChange };
}

const ALL = Object.entries(stations as unknown as Record<string, [number, number, string]>).map(([code, [, , name]]) => ({ code, name, low: name.toLowerCase() }));

/** Station picker: exact code first, then name words or codes starting with the text, then anywhere; busy stations first. */
export function searchStations(q: string, max = 8): { code: string; name: string }[] {
  const s = String(q ?? '').trim().toLowerCase().slice(0, 40);
  if (!s) return [];
  const S = s.toUpperCase();
  const hits: { code: string; name: string; score: number; trains: number }[] = [];
  for (const st of ALL) {
    const score = st.code === S ? 0 : st.code.startsWith(S) || st.low.startsWith(s) || st.low.split(/[\s\-.()/]+/).some((w) => w.startsWith(s)) ? 1 : st.low.includes(s) ? 2 : -1;
    if (score >= 0) hits.push({ code: st.code, name: st.name, score, trains: trainsAt(st.code).length });
  }
  hits.sort((a, b) => a.score - b.score || b.trains - a.trains || a.name.length - b.name.length);
  return hits.slice(0, Math.max(1, Math.min(max, 8))).map(({ code, name }) => ({ code, name }));
}

/** Picker across all of India: the bundled list first; when it has few matches, RailKit's station search (new stations). */
/** `mayAsk` is checked only when RailKit would be asked (the caller's share of lookups, see api.ts). */
export async function searchStationsAll(q: string, max = 8, mayAsk: () => Promise<boolean> = async () => true): Promise<{ code: string; name: string }[]> {
  const local = searchStations(q, max);
  if (local.length >= 3 || String(q ?? '').trim().length < 4 || !(await mayAsk())) return local;
  const live = await stationsByNameLive(String(q ?? '').slice(0, 40)).catch(() => []);
  const seen = new Set(local.map((s) => s.code));
  return [...local, ...live.filter((s) => !seen.has(s.code) && seen.add(s.code))].slice(0, max);
}
