/**
 * Landslide and flood watch (Group 5b): rain over the 48 h before the train is due at a place, from the SAME Open-Meteo
 * request the weather watch already makes (its hourly range starts 48 h before the earliest hour asked; no extra call).
 *
 * - Hill and ghat sections (backend/data/hill-sections.json): a section is on a leg when enough of its stations are stops
 *   of the train between where the passenger boards and gets off; its stations on the route (first, middle, last) are
 *   checked. Heavy rain there: "Landslides and cancellations are possible."
 * - Any other place the weather watch samples: heavy rain there: "Flooding and delays are possible."
 * - Thresholds (IMD): 64.5 mm in a day is heavy rain, 115.6 mm very heavy; or 100 / 200 mm over the 48 h.
 * Worded as a possibility, never a delay; it never changes the arithmetic risk level.
 */
import { prettyStation, type Leg } from '@nama/engine';
import HILL from '../data/hill-sections.json';
import type { WxItem, WxPoint, WxReading } from './weather';

const M = 60_000, H = 3_600_000;
export interface HillSection {
  id: string; name: string; nameHi: string; stations: string[]; minStations?: number;
  /** at least one of these must be among the matched stations (the real hill stations of a line that starts in the plains) */
  mustInclude?: string[];
  /** the boarding / alighting station counts only when the passenger's part also has one of these (the far side of a ghat) */
  otherSide?: string[];
}
export const SECTIONS: HillSection[] = HILL.sections;
export const RAIN = HILL.thresholds;

/** The passenger's part of a leg: its stops from where they board to where they get off (the whole list if not found). */
export function ridden<S extends { code: string }>(l: Pick<Leg, 'from' | 'to'> & { stops?: S[] }): S[] {
  const s = l.stops ?? [];
  const i = s.findIndex((x) => x.code === l.from), j = s.findIndex((x) => x.code === l.to);
  return i >= 0 && j > i ? s.slice(i, j + 1) : s;
}

/** Hill sections on a leg, each with its station codes on the route in order. A leg without stops uses its two stations. */
export function sectionsOnLeg(l: Pick<Leg, 'from' | 'to' | 'stops'>, sections: HillSection[] = SECTIONS): { section: HillSection; codes: string[] }[] {
  const route = l.stops?.length ? ridden(l).map((s) => s.code) : [l.from, l.to];
  const out: { section: HillSection; codes: string[] }[] = [];
  const last = route.length - 1;
  for (const section of sections) {
    const far = section.otherSide ? route.some((c) => section.otherSide!.includes(c)) : true;
    const codes = route.filter((c, i) => section.stations.includes(c) && (far || (i > 0 && i < last)));
    if (section.mustInclude && !codes.some((c) => section.mustInclude!.includes(c))) continue;
    if (codes.length >= (section.minStations ?? 2)) out.push({ section, codes });
  }
  return out;
}

/** The hill sections a whole trip runs on (each once). */
export const sectionsOnRoute = (legs: Pick<Leg, 'from' | 'to' | 'stops'>[]) =>
  [...new Map(legs.flatMap((l) => sectionsOnLeg(l)).map((x) => [x.section.id, x.section])).values()];

/**
 * Rain at one place in the 48 h up to `hour` (Open-Meteo hourly precipitation: each value is the hour before its time):
 * the total, the wettest 24 h in it, and how much of it has already fallen (times up to `now`). Undefined when fewer
 * than RAIN.minHours of the 48 hours have a value.
 */
export function rainStats(times: number[], precip: (number | null)[], hour: number, now: number): { rain48: number; rain24max: number; rainPast: number } | undefined {
  const rows: { t: number; v: number }[] = [];
  times.forEach((t, j) => { const v = precip[j]; if (t > hour - 48 * H && t <= hour && typeof v === 'number' && Number.isFinite(v)) rows.push({ t, v }); });
  if (rows.length < RAIN.minHours) return undefined;
  rows.sort((a, b) => a.t - b.t);
  let rain48 = 0, rainPast = 0, rain24max = 0;
  for (const r of rows) { rain48 += r.v; if (r.t <= now) rainPast += r.v; }
  for (const r of rows) { const s = rows.filter((x) => x.t > r.t - 24 * H && x.t <= r.t).reduce((a, x) => a + x.v, 0); if (s > rain24max) rain24max = s; }
  const round = (x: number) => Math.round(x * 10) / 10;
  return { rain48: round(rain48), rain24max: round(rain24max), rainPast: round(rainPast) };
}

export interface RainHit { kind: 'landslide' | 'flood'; level: 'watch' | 'warning'; recorded: boolean; mm: number }
/** Heavy rain over the 48 h before the train is due: a landslide watch on a hill section, else a flood watch. */
export function rainHit(r: WxReading | null | undefined, onHill: boolean): RainHit | undefined {
  const r48 = r?.rain48, r24 = r?.rain24max;
  if (typeof r48 !== 'number' || typeof r24 !== 'number') return undefined;
  const level = r48 >= RAIN.veryHeavy48Mm || r24 >= RAIN.veryHeavy24Mm ? 'warning' : r48 >= RAIN.heavy48Mm || r24 >= RAIN.heavy24Mm ? 'watch' : undefined;
  if (!level) return undefined;
  // "in the last 2 days" only when a heavy day's worth has already fallen; else it is a forecast
  return { kind: onHill ? 'landslide' : 'flood', level, recorded: (r?.rainPast ?? 0) >= RAIN.heavy24Mm, mm: r48 };
}

/** The line, in English and Hindi. `place` is the hill section's name (landslide) or the station's (flood). */
export function hazardText(h: Pick<RainHit, 'kind' | 'recorded'>, place: string, placeHi: string): { text: string; textHi: string } {
  if (h.kind === 'landslide') return h.recorded
    ? { text: `Heavy rain on the ${place} hill section in the last 2 days. Landslides and cancellations are possible. Check before you leave.`,
        textHi: `पिछले 2 दिनों में ${placeHi} पहाड़ी खंड पर भारी बारिश हुई है। भूस्खलन और ट्रेन रद्द होने की आशंका है। निकलने से पहले जाँच लें।` }
    : { text: `Heavy rain forecast on the ${place} hill section before your train gets there. Landslides and cancellations are possible. Check before you leave.`,
        textHi: `आपकी ट्रेन के पहुँचने से पहले ${placeHi} पहाड़ी खंड पर भारी बारिश का अनुमान है। भूस्खलन और ट्रेन रद्द होने की आशंका है। निकलने से पहले जाँच लें।` };
  return h.recorded
    ? { text: `Heavy rain near ${place} in the last 2 days. Flooding and delays are possible.`, textHi: `पिछले 2 दिनों में ${placeHi} के पास भारी बारिश हुई है। बाढ़ और देरी की आशंका है।` }
    : { text: `Heavy rain forecast near ${place} before your train gets there. Flooding and delays are possible.`, textHi: `आपकी ट्रेन के पहुँचने से पहले ${placeHi} के पास भारी बारिश का अनुमान है। बाढ़ और देरी की आशंका है।` };
}

type Coords = (code: string) => { lat: number; lon: number; name: string } | undefined;
const okCoord = (lat: unknown, lon: unknown) => typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);

/**
 * Extra places for the hill sections on the route: the section's first, middle and last station on the passenger's part
 * of the train, at the time it is due there (timetable + delay). Same window rules as the weather sampling.
 */
export function hillPoints(legs: (Leg & { arrivedAt?: number })[], delays: Record<string, number>, now: number, coords: Coords, horizonMs: number): WxPoint[] {
  const out: WxPoint[] = [];
  for (const l of legs) {
    if (l.arrivedAt) continue;
    const delay = Math.max(0, delays[l.trainNo] ?? 0) * M;
    for (const { section, codes } of sectionsOnLeg(l)) {
      const pick = [...new Set([codes[0], codes[Math.floor(codes.length / 2)], codes[codes.length - 1]])];
      for (const code of pick) {
        const s = l.stops?.find((x) => x.code === code);
        const c = s && okCoord(s.lat, s.lon) ? s : coords(code);
        const t = s ? (s.arr ?? s.dep) : code === l.from ? l.schedDep : code === l.to ? l.schedArr : undefined;
        if (!c || !okCoord(c.lat, c.lon) || t === undefined) continue;
        const due = t + delay;
        if (!Number.isFinite(due) || due < now - 30 * M || due > now + horizonMs) continue;
        out.push({ legId: l.id, trainNo: l.trainNo, code, name: prettyStation(c.name || code), lat: c.lat, lon: c.lon, due, section: section.id });
      }
    }
  }
  return out;
}

/**
 * One item per train and hill section (landslide) and per train (flood): the worst level, then the earliest; at most 2,
 * warnings first. `at` is the hour the train is due at the place.
 */
export function hazardItems(points: WxPoint[], got: (WxReading | null)[], hourOf: (t: number) => number): WxItem[] {
  const rank = (l: string) => (l === 'warning' ? 2 : 1);
  const best = new Map<string, { p: WxPoint; hit: RainHit }>();
  points.forEach((p, i) => {
    const hit = rainHit(got[i], !!p.section);
    if (!hit) return;
    const k = `${p.legId}|${hit.kind}|${p.section ?? ''}`, cur = best.get(k);
    if (!cur || rank(hit.level) > rank(cur.hit.level) || (hit.level === cur.hit.level && p.due < cur.p.due)) best.set(k, { p, hit });
  });
  return [...best.values()]
    .sort((a, b) => rank(b.hit.level) - rank(a.hit.level) || a.p.due - b.p.due)
    .slice(0, 2)
    .map(({ p, hit }) => {
      const sec = p.section ? SECTIONS.find((s) => s.id === p.section) : undefined;
      const place = sec?.name ?? p.name;
      return { legId: p.legId, kind: hit.kind, level: hit.level, code: p.code, place, at: hourOf(p.due), ...hazardText(hit, place, sec?.nameHi ?? p.name) };
    });
}
