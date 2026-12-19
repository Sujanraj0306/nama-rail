/**
 * The trip screen's train cards (g3-trip), as plain functions: each train's status line, last station, platforms,
 * reliability, the one coloured line for the change after it, the refund link, and the map's start/change/end markers.
 * Only what the data says: no platform is ever guessed, no percentage made from under 3 runs.
 */
import type { ConnectionResult, Level } from '@nama/engine';
import type { LegView } from './api';
import { changeGap, dur, impossibleChange, pretty, short } from './flow';
import { dict, Lang, LEVEL_UI, time } from './i18n';
import { tripText } from './i18n-trip';

export type StatusKind = 'ok' | 'late' | 'bad' | 'unknown';
/** Within this a train counts as on time for the pill's colour (Indian Railways' own rule). */
export const ON_TIME_MIN = 15;
/** Fewer runs than this: no on-time percentage. */
export const MIN_RUNS = 3;

/** 'On time' / 'Late by 25 min' / 'Cancelled' / 'No live reading yet'. `estDelay`: the phone's offline estimate for this train;
 *  null: offline with no estimate yet, so the server's old reading is not shown as current. */
export function trainStatus(l: Pick<LegView, 'cancelled' | 'delayMin'>, lang: Lang, estDelay?: number | null): { text: string; kind: StatusKind; estimate: boolean } {
  const x = tripText(lang);
  if (l.cancelled) return { text: x.cancelled, kind: 'bad', estimate: false };
  const estimate = estDelay !== undefined && estDelay !== null;
  const d = estDelay === null ? undefined : estimate ? estDelay : l.delayMin;
  if (d === undefined) return { text: x.noReading, kind: 'unknown', estimate: false };
  if (Math.round(d) <= 0) return { text: x.onTime, kind: 'ok', estimate };
  return { text: x.lateBy(dur(d, lang)), kind: d > ON_TIME_MIN ? 'late' : 'ok', estimate };
}

/** The last station the train reached: the live feed's (with the time it was checked), or offline the phone's estimate. */
export function lastStationText(l: Pick<LegView, 'lastStn'>, lang: Lang, offlineLast?: { code: string; name: string }): string | undefined {
  const x = tripText(lang);
  if (offlineLast) return `${x.lastStn(short(offlineLast.name, offlineLast.code))} (${x.estimate})`;
  if (!l.lastStn) return undefined;
  return `${x.lastStn(short(l.lastStn.name, l.lastStn.code))} · ${x.checked(time(l.lastStn.at, lang))}`;
}

/** Platforms at the boarding and get-down stations: live 'Platform 4', else 'Platform 4 (timetable)'; absent: nothing. */
export function platformItems(l: Pick<LegView, 'platformFrom' | 'platformTo'>, lang: Lang): { label: string; text: string; live: boolean }[] {
  const x = tripText(lang);
  const one = (label: string, p?: { no: string; live: boolean }) => (p?.no ? [{ label, text: p.live ? x.platform(p.no) : x.platformTt(p.no), live: p.live }] : []);
  return [...one(x.board, l.platformFrom), ...one(x.getDown, l.platformTo)];
}

/** What GET /api/trains/:no/record answers (our own finished trips; the demo's is a labelled sample). */
export interface TrainRecord { runs: number; onTime?: number; avgDelayMin?: number; typicalDelayMin?: number; rating?: number | null; sample?: boolean }
export interface ReliabilityLine { pct?: number; head: string; sub?: string; sample: boolean; rating?: number }
/**
 * The train's reliability, best source first: its last completed runs (RailKit, `reliability`) as 'On time 80%' with
 * 'average delay 12 min, last 10 runs'; else the 3-month averages (`history`): 'Average delay 11 min over 88 runs (3
 * months)'; else our own record (the demo's sample, labelled). Null when nothing is known.
 */
export function reliabilityLine(l: Pick<LegView, 'reliability' | 'history' | 'to' | 'stops'>, lang: Lang, rec?: TrainRecord | null): ReliabilityLine | null {
  const x = tripText(lang);
  const r = l.reliability;
  if (r && r.runs >= MIN_RUNS) {
    const at = r.at && r.at !== l.to ? ` · ${x.atStation(short(l.stops?.find((s) => s.code === r.at)?.name, r.at))}` : '';
    return { pct: r.onTimePct, head: x.onTimePct(r.onTimePct), sub: x.avgLast(dur(r.avgDelayMin, lang), r.runs) + at, sample: false };
  }
  const h = l.history;
  if (h && h.runs > 0) return { head: x.avgOver(dur(h.avgDelayMin, lang), h.runs), sample: false };
  if (rec && rec.runs >= MIN_RUNS && rec.onTime !== undefined) {
    const pct = Math.round((100 * rec.onTime) / rec.runs);
    const avg = rec.avgDelayMin;
    return { pct, head: x.onTimePct(pct), sub: avg !== undefined ? x.avgLast(dur(avg, lang), rec.runs) : undefined, sample: !!rec.sample, rating: rec.rating ?? undefined };
  }
  return null;
}

/** The connection after train `i` (between legs[i] and legs[i+1]), if any. */
export const connAfter = (conns: ConnectionResult[], i: number) => conns.find((c) => c.index === i);

/** One coloured line per change: 'Change at Lucknow', '1 h 50 min to change', 'Tight' (or 'Not possible: different cities'). */
export function changeLine(c: ConnectionResult, legs: Pick<LegView, 'toName' | 'to'>[], lang: Lang): { level: Level; head: string; detail: string; levelName: string; text: string } {
  const x = tripText(lang), d = dict(lang);
  const head = x.changeAt(short(legs[c.index]?.toName, c.at));
  if (impossibleChange(c)) return { level: c.level, head, detail: d.diffCities, levelName: d.notPossible, text: `${head}: ${d.diffCities}` };
  const gap = changeGap(c);
  const detail = (gap >= 0 ? x.toChange(dur(gap, lang)) : x.arriveAfter(dur(-gap, lang))) + (c.dependsOnPlanB ? ` · ${d.planB}` : '');
  const levelName = LEVEL_UI[c.level][lang];
  return { level: c.level, head, detail, levelName, text: `${head}: ${detail}. ${levelName}` };
}

/** The refund (TDR) button: a missed change that could have been made (never a change between two cities: a ticket mistake). */
export const showRefund = (c?: Pick<ConnectionResult, 'level'> & object) => !!c && c.level === 'red' && !impossibleChange(c);
/** Opens the Recovery screen's refund tab for that change. */
export const refundUrl = (token: string, connIndex: number) => `/t/${token}/recovery?i=${connIndex}&tab=refund`;

export type PointKind = 'start' | 'change' | 'end';
export interface MapPoint { code: string; kind: PointKind; label: string; lat: number; lon: number; color?: string }
/**
 * The map's labelled markers: where the trip starts and ends, and each station where the passenger changes trains
 * (both stations when the change is by road), coloured by that change's level. Stations without coordinates are left out.
 */
export function mapPoints(legs: LegView[], conns: ConnectionResult[], lang: Lang): MapPoint[] {
  const x = tripText(lang);
  const stops = legs.flatMap((l) => l.stops ?? []);
  const at = (code: string) => stops.find((s) => s.code === code);
  const out: MapPoint[] = [];
  const add = (code: string | undefined, kind: PointKind, word: string, color?: string) => {
    const s = code ? at(code) : undefined;
    if (!s || out.some((p) => p.code === s.code)) return;
    out.push({ code: s.code, kind, label: `${word} · ${short(s.name, s.code)}`, lat: s.lat, lon: s.lon, ...(color ? { color } : {}) });
  };
  legs.forEach((l, i) => {
    if (i === legs.length - 1) return;
    const c = connAfter(conns, i);
    const color = c ? LEVEL_UI[c.level].color : undefined;
    add(l.to, 'change', x.mapChange, color);
    if (legs[i + 1].from !== l.to) add(legs[i + 1].from, 'change', x.mapChange, color);
  });
  add(legs[0]?.from, 'start', x.mapStart);
  add(legs[legs.length - 1]?.to, 'end', x.mapEnd);
  return out;
}

/** Times as the card shows them: the departure, and the arrival with the expected time when the train is late. */
export function legTimes(l: Pick<LegView, 'schedDep' | 'schedArr' | 'delayMin' | 'fromName' | 'from' | 'toName' | 'to'>, lang: Lang, estDelay?: number | null) {
  const d = estDelay === null ? undefined : estDelay ?? l.delayMin;
  return {
    from: pretty(l.fromName, l.from), to: pretty(l.toName, l.to),
    dep: time(l.schedDep, lang), arr: time(l.schedArr, lang),
    expectedArr: d !== undefined && d > 0 ? tripText(lang).expected(time(l.schedArr + d * 60_000, lang)) : undefined,
  };
}

/** 'Sat 19 Dec' (IST): the day under a time, so an overnight train reads right. */
export const dayOf = (t: number, lang: Lang) => new Date(t).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

const RANK: Record<Level, number> = { green: 0, amber: 1, orange: 2, red: 3 };
/** The change Plan B is about: the worst one that does not depend on plan B (the first of equals); undefined with no change. */
export function worstChange<C extends Pick<ConnectionResult, 'level' | 'dependsOnPlanB'>>(conns: C[]): C | undefined {
  const own = conns.filter((c) => !c.dependsOnPlanB);
  return (own.length ? own : conns).reduce<C | undefined>((w, c) => (!w || RANK[c.level] > RANK[w.level] ? c : w), undefined);
}
