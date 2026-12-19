/**
 * Pure helpers for the trip flow screens (search, my trips, live): no React, no fetch, so they are unit tested.
 * The risk level itself always comes from the engine (arithmetic); these only word it.
 */
import type { ConnectionResult } from '@nama/engine';
import { canChange, prettyStation } from '@nama/engine';
import type { Lang } from './i18n';

const M = 60_000, H = 3_600_000, DAY = 86_400_000, IST = 5.5 * H;

/** 'YYYY-MM-DD' of an instant in India. */
export const istYmd = (t: number) => new Date(t + IST).toISOString().slice(0, 10);
export const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
/** Whole calendar days (India) between two instants: 1 when a train arrives the next day. */
export const dayDiff = (a: number, b: number) => Math.round((Date.parse(istYmd(b)) - Date.parse(istYmd(a))) / DAY);

/** A bracket that only repeats words already in the name goes: 'MGR Chennai Central (Chennai Central)' -> 'MGR Chennai Central'. */
const dropEcho = (s: string) => s.split(' → ').map((part) => {
  const outside = ` ${part.replace(/\([^)]*\)/g, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  return part.replace(/\s*\(([^)]*)\)/g, (m, inner: string) => {
    const words = inner.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
    return words.length && words.every((w) => outside.includes(` ${w} `)) ? '' : m;
  });
}).join(' → ');

/** 'LUCKNOW' -> 'Lucknow', 'DARBHANGA JN' -> 'Darbhanga JN'. Missing names fall back to the code. */
export const pretty = (name: string | undefined, code = '') => (name ? dropEcho(prettyStation(name)).replace(/\(([a-z]{2,5})\)/g, (_, x: string) => `(${x.toUpperCase()})`) : code);

/**
 * The name for tight places (train rows, timelines, change chips): without the bracketed old or local name, which the
 * picker still shows and search still finds ('KSR Bengaluru (Bangalore City)' -> 'KSR Bengaluru').
 */
export const short = (name: string | undefined, code = '') =>
  pretty(name, code).split(' → ').map((p) => p.replace(/\s*\([^)]*\)\s*$/, '').trim() || p).join(' → ');

/** The first train of an option or route has already left (a search for today, late in the day): not trackable. */
export const departed = (legs: { dep: number }[], now = Date.now()) => legs.length > 0 && legs[0].dep < now;

/** '18 h 10 min' / '45 min' (no sign) */
export function dur(min: number, lang: Lang = 'en'): string {
  const m = Math.max(0, Math.round(min)), h = Math.floor(m / 60), r = m % 60;
  const u = lang === 'hi' ? { h: 'घंटे', m: 'मिनट' } : { h: 'h', m: 'min' };
  return h ? (r ? `${h} ${u.h} ${r} ${u.m}` : `${h} ${u.h}`) : `${r} ${u.m}`;
}

export type Phase = 'before' | 'running' | 'done';

/**
 * Time until a train leaves (`left` ms, more than 0), in the largest sensible units. Every unit is a whole number rounded
 * down, so it never says more time than is left, and each band starts exactly at its edge:
 *   14 days or more   'In 2 weeks 3 days' ('In 2 weeks' when the days are 0; '1 day' singular)   '2 हफ़्ते 3 दिन में'
 *   1 to 13 days      'In 3 days' / 'In 1 day'                                                      '3 दिन में'
 *   1 h to under 24 h 'In 5 h 20 min' ('In 5 h' when the minutes are 0)                             '5 घं 20 मि में'
 *   1 to 59 min       'Departs in 12 min'                                                           '12 मि में रवाना'
 *   under 1 min       'Departs now'                                                                 'अभी रवाना'
 */
export function timeToGo(left: number, lang: Lang = 'en'): string {
  const hi = lang === 'hi';
  if (left < M) return hi ? 'अभी रवाना' : 'Departs now';
  if (left < H) {
    const m = Math.floor(left / M);
    return hi ? `${m} मि में रवाना` : `Departs in ${m} min`;
  }
  if (left < DAY) {
    const h = Math.floor(left / H), m = Math.floor((left % H) / M);
    return hi ? `${h} घं${m ? ` ${m} मि` : ''} में` : `In ${h} h${m ? ` ${m} min` : ''}`;
  }
  const d = Math.floor(left / DAY);
  const days = (n: number) => (hi ? `${n} दिन` : `${n} ${n === 1 ? 'day' : 'days'}`);
  if (d < 14) return hi ? `${days(d)} में` : `In ${days(d)}`;
  // 'हफ़्ते' before 'में' is right for one week too (oblique case); in English 1 week is singular
  const w = Math.floor(d / 7), r = d % 7;
  const weeks = hi ? `${w} हफ़्ते` : `${w} ${w === 1 ? 'week' : 'weeks'}`;
  return hi ? `${weeks}${r ? ` ${days(r)}` : ''} में` : `In ${weeks}${r ? ` ${days(r)}` : ''}`;
}

/**
 * Countdown to the first departure: `timeToGo` before it ('In 3 days', 'In 5 h 20 min', 'Departs in 12 min'),
 * 'On the way' between the first departure and the last arrival, 'Trip finished' after.
 */
export function countdown(firstDep: number, lastArr: number, now: number, lang: Lang = 'en'): { phase: Phase; text: string } {
  const hi = lang === 'hi';
  if (now >= lastArr) return { phase: 'done', text: hi ? 'यात्रा पूरी हुई' : 'Trip finished' };
  if (now >= firstDep) return { phase: 'running', text: hi ? 'यात्रा जारी है' : 'On the way' };
  return { phase: 'before', text: timeToGo(firstDep - now, lang) };
}

/** A train as the countdowns read it (a trip view's leg). */
export interface LegTimes { schedDep: number; schedArr: number; delayMin?: number; cancelled?: boolean }
/** A change as the countdowns read it (the engine's ConnectionResult): `expectedDep` is when train index+2 should leave. */
type ConnTimes = Pick<ConnectionResult, 'index' | 'expectedDep'>;

/**
 * When each train is expected to leave (0 when its time is unknown): for train 2 onwards the engine's expected departure
 * for that change (the timetable plus that train's reported delay, or when it actually left); for train 1, or with no
 * change result, the timetable plus the train's reported delay (never earlier than the timetable).
 */
export function expectedDeps(legs: LegTimes[], conns: ConnTimes[] = []): number[] {
  return legs.map((l, i) => {
    if (!(l.schedDep > 0)) return 0;
    const c = i > 0 ? conns.find((x) => x.index === i - 1) : undefined;
    return c && c.expectedDep > 0 ? c.expectedDep : l.schedDep + Math.max(0, l.delayMin ?? 0) * M;
  });
}

/**
 * The trip's countdown times: the first train's expected departure and the last train's arrival with its known delay
 * (a late trip stays 'On the way' past its timetable arrival). 0 when a time is unknown (no countdown then).
 */
export function tripTimes(v: { legs: LegTimes[]; connections?: ConnTimes[] }): { firstDep: number; lastArr: number } {
  const z = v.legs[v.legs.length - 1];
  return { firstDep: expectedDeps(v.legs.slice(0, 1))[0] ?? 0, lastArr: z && z.schedArr > 0 ? z.schedArr + (z.delayMin ?? 0) * M : 0 };
}

/**
 * My trips, inside a trip of two or more trains: each train that has not left yet gets its own countdown, to when it is
 * expected to leave (a late train 2 counts to its late time, as the change chip does); null once it has left, when its
 * time is unknown, and for a cancelled train (the card says 'Cancelled' instead). A one-train trip gets none here: the
 * trip's own countdown already says it.
 */
export function legCountdowns(legs: LegTimes[], now: number, lang: Lang = 'en', conns: ConnTimes[] = []): (string | null)[] {
  const dep = expectedDeps(legs, conns);
  return legs.map((l, i) => (legs.length > 1 && !l.cancelled && dep[i] > 0 && now < dep[i] ? timeToGo(dep[i] - now, lang) : null));
}

/** How often a countdown on screen is redrawn (minutes are the smallest unit shown). */
export const COUNTDOWN_TICK_MS = 15_000;

/** Minutes between arriving and the next train leaving (negative: it leaves before you get there). */
export const changeGap = (c: Pick<ConnectionResult, 'expectedArr' | 'expectedDep'>) => Math.round((c.expectedDep - c.expectedArr) / M);

/**
 * One status line per change, e.g. head 'Change at Lucknow', level 'Tight', detail '25 min to change, decide by 9:40 pm'.
 * `time` formats the decide-by time (IST).
 */
export function riskLine(c: ConnectionResult, stationName: string, levelName: string, time: (t: number) => string, lang: Lang = 'en') {
  const hi = lang === 'hi';
  const gap = changeGap(c);
  // the time a change needs here (platform change, or crossing town) is the gap minus the engine's margin
  const need = gap - c.marginMin;
  // always said, so '2 h 48 min to change (about 30 min needed)' matches the '2 h 18 min to spare' below it
  const tight = gap >= 0 && need > 0 ? (hi ? ` (लगभग ${dur(need, 'hi')} चाहिए)` : ` (about ${dur(need)} needed)`) : '';
  const parts = [gap >= 0 ? (hi ? `बदलने के लिए ${dur(gap, 'hi')}${tight}` : `${dur(gap)} to change${tight}`) : (hi ? `अगली ट्रेन जाने के ${dur(-gap, 'hi')} बाद पहुँचेंगे` : `you arrive ${dur(-gap)} after the next train leaves`)];
  if (c.decideBy) parts.push(hi ? `${time(c.decideBy)} तक फ़ैसला करें` : `decide by ${time(c.decideBy)}`);
  if (c.dependsOnPlanB) parts.push(hi ? 'प्लान B पर निर्भर' : 'depends on plan B');
  const head = hi ? `${stationName} पर ट्रेन बदलें` : `Change at ${stationName}`;
  const detail = parts.join(', ');
  return { head, level: levelName, detail, text: `${head}: ${levelName} — ${detail}` };
}

/**
 * When the user travels: train inputs for POST /trips { trains } from searched options (date = day the train leaves
 * `from`, IST), with the times the search showed and where they came from (`source`), so the server keeps that run.
 */
export interface TrainPick { trainNo: string; trainName?: string; from: string; to: string; dep: number; arr?: number; runningDaysUnknown?: boolean }
export const trainsFor = (opts: TrainPick[], cls?: string, source?: 'live' | 'timetable') =>
  opts.map((o) => {
    // a 2016-timetable option inside a live answer (the direct search failed) keeps its own source
    const src = o.runningDaysUnknown ? 'timetable' : source;
    return {
      trainNo: o.trainNo, date: istYmd(o.dep), from: o.from, to: o.to, ...(o.trainName ? { trainName: o.trainName } : {}), ...(cls ? { cls } : {}),
      ...(o.arr ? { dep: o.dep, arr: o.arr } : {}), ...(src ? { source: src } : {}),
    };
  });

/** A trip as My trips shows it: device and account trips, with the view when it loaded. */
export interface TripItem { token: string; title: string; firstDep?: number; lastArr?: number; demo?: boolean }
/**
 * Time order: trips that are on the way or ahead first (earliest departure first, so train 1, train 2 … even days apart),
 * then finished ones, most recent first. A trip with unknown times goes last among the current ones. My trips passes
 * `lastArr` with the last train's known delay (`tripTimes`), so a late trip is not filed under past trips while running.
 */
export function orderTrips<T extends TripItem>(items: T[], now: number, keepMs = 6 * H): { current: T[]; past: T[] } {
  const done = (x: T) => x.lastArr !== undefined && x.lastArr > 0 && now > x.lastArr + keepMs;
  const key = (x: T) => (x.firstDep && x.firstDep > 0 ? x.firstDep : Infinity);
  const current = items.filter((x) => !done(x)).sort((a, b) => key(a) - key(b));
  const past = items.filter(done).sort((a, b) => (b.lastArr ?? 0) - (a.lastArr ?? 0));
  return { current, past };
}

type LegLike = { from: string; to: string; schedDep: number; schedArr: number; stops?: { code: string; lat: number; lon: number }[] };
/** "Join with the next trip" only when trip b can follow trip a: b leaves after a arrives, from the same station or city, or a nearby town by road. */
export function tripsConnect(a: { legs: LegLike[] }, b: { legs: LegLike[] }): boolean {
  const x = a.legs[a.legs.length - 1], y = b.legs[0];
  if (!x || !y || !(y.schedDep > x.schedArr)) return false;
  const at = (code: string) => [...a.legs, ...b.legs].flatMap((l) => l.stops ?? []).find((s) => s.code === code);
  return canChange(x.to, y.from, at);
}

/** Scale a picture to fit within `max` px on its longer side (never enlarged). */
export function fitWithin(w: number, h: number, max = 1600): { w: number; h: number } {
  const s = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/** 'Checked 3 min ago' style, or the time for older readings. */
export function checkedText(at: number, now: number, time: (t: number) => string, lang: Lang = 'en'): string {
  const m = Math.max(0, Math.round((now - at) / M));
  if (lang === 'hi') return m < 1 ? 'अभी जाँचा' : m < 60 ? `${m} मिनट पहले जाँचा` : `${time(at)} पर जाँचा`;
  return m < 1 ? 'Checked just now' : m < 60 ? `Checked ${m} min ago` : `Checked at ${time(at)}`;
}

/**
 * Seat status as RailKit or the sample trains word it ('Available', 'AVAILABLE-0042', 'Few left', 'GNWL12/WL8', 'RAC 4',
 * 'REGRET/WL'), in Hindi when the app is: the quota codes stay as IRCTC shows them, the words are translated.
 */
export function seatText(s: string, lang: Lang = 'en'): string {
  if (lang !== 'hi') return s;
  return s.replace(/\bNOT\s+AVAILABLE\b/gi, 'उपलब्ध नहीं').replace(/\bAVAILABLE\b[-\s]*0*(\d+)/gi, 'उपलब्ध $1').replace(/\bAvailable\b/gi, 'उपलब्ध')
    .replace(/\bFew left\b/gi, 'कुछ ही बचे').replace(/\bREGRET\b/gi, 'सीट नहीं').replace(/\b(?:GN|PQ|RL|TQ|RS|CK)?WL\s*(\d+)/g, 'वेटिंग $1');
}

/** Indian rupees with grouping: 12,345. */
export const rupees = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');

/** A change between two trains in different cities cannot be made: red 'Not possible', never green. */
export function impossibleChange(x: object): boolean {
  const c = x as { impossible?: boolean; transferMin?: number | null }; // a search route, or a trip's connection (newer engines)
  return c.impossible === true || c.transferMin === null;
}

/** Direct trains that can be taken that day (running, or running days unknown on the old timetable). */
type Runs = { runsOnDate: boolean; runningDaysUnknown?: boolean };
const usable = (o: Runs) => o.runsOnDate || !!o.runningDaysUnknown;
/**
 * 'Show routes with one change': the server skips one-change routes when 3 or more direct trains run (to save lookups).
 * Offered then, while fewer than 3 routes are shown, until the user has asked once.
 */
export function offerChanges(r: { direct: Runs[]; oneChange: unknown[]; meta?: { changesSearched?: boolean; sameCity?: string } }, asked: boolean): boolean {
  return !asked && !r.meta?.sameCity && r.meta?.changesSearched !== true && r.direct.filter(usable).length >= 3 && r.oneChange.length < 3;
}
