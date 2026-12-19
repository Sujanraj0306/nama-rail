/**
 * Old open timetable (datameet, CC0, 2016), built by scripts/build-timetable.mjs. Used only to suggest change
 * stations and as a last-resort schedule, always labelled. It has no running days, so it never says a train
 * runs on a given date. Loaded on first use so cold starts stay fast.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIG_JUNCTIONS, canChange, CITIES, cityCodes, cityOf, cityProper, currentCode, distKm, NEARBY_KM, Stop } from '@nama/engine';
import { istToEpoch, station } from './rail';

const M = 60_000;
type TStop = [code: string, arrMin: number, depMin: number];
export interface Timetable { trains: Record<string, [name: string, classes: string, stops: TStop[]]> }
export interface OldTrain { trainNo: string; trainName: string; from: string; to: string; dep: number; arr: number; classes: string[] }

let tt: Timetable | null | undefined;
let at = new Map<string, [trainNo: string, idx: number][]>();

function paths(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  // bundled: next to index.mjs (build.mjs copies it); source: backend/data
  return [process.env.TIMETABLE_PATH ?? '', join(here, 'timetable2016.json'), join(here, '../data/timetable2016.json'), join(process.cwd(), 'backend/data/timetable2016.json')].filter(Boolean);
}

export function timetable(): Timetable | null {
  if (tt !== undefined) return tt;
  const p = paths().find((f) => existsSync(f));
  try { tt = p ? (JSON.parse(readFileSync(p, 'utf8')) as Timetable) : null; } catch (e) { console.warn('timetable2016 unreadable', String(e)); tt = null; }
  if (!tt) console.warn('timetable2016 not found');
  index();
  return tt;
}

/** Index trains by station. Old codes become current codes first (ALD -> PRYJ), the codes PNRs and RailKit use. */
function index() {
  at = new Map();
  for (const [no, [, , stops]] of Object.entries(tt?.trains ?? {}))
    stops.forEach((s, i) => { const code = (s[0] = currentCode(s[0])); const l = at.get(code); if (l) l.push([no, i]); else at.set(code, [[no, i]]); });
}

/** For tests: use the given timetable instead of the file (undefined = load the file again). */
export function useTimetable(t: Timetable | null | undefined) { tt = t; if (t !== undefined) index(); }

/** Trains that stop at a station, with the index of that stop in the train's list. */
export function trainsAt(code: string): [trainNo: string, idx: number][] {
  timetable();
  return at.get(currentCode(code)) ?? [];
}

export const oldTrainName = (trainNo: string): string | undefined => timetable()?.trains[trainNo]?.[0];

/** Stops of a train starting (day 1) on dateYmd, with IST times. Stations without coordinates are left out. */
export function oldSchedule(trainNo: string, dateYmd: string): Stop[] | null {
  const t = timetable()?.trains[trainNo];
  if (!t) return null;
  const base = istToEpoch(dateYmd, '00:00');
  const stops: Stop[] = [];
  for (const [code, a, d] of t[2]) {
    const s = station(code);
    if (!s) continue;
    stops.push({ code, name: s.name, lat: s.lat, lon: s.lon, arr: a >= 0 ? base + a * M : undefined, dep: d >= 0 ? base + d * M : undefined });
  }
  return stops.length >= 2 ? stops : null;
}

/** Trains from `from` to `to` in the old timetable, leaving `from` on dateYmd (running days unknown). */
export function oldTrainsBetween(from: string, to: string, dateYmd: string): OldTrain[] {
  const tab = timetable();
  if (!tab) return [];
  const base = istToEpoch(dateYmd, '00:00');
  const out: OldTrain[] = [];
  for (const [no, i] of trainsAt(from)) {
    const [name, cls, stops] = tab.trains[no];
    const j = stops.findIndex((s, k) => k > i && s[0] === to);
    if (j < 0 || stops[i][2] < 0) continue;
    const depMin = stops[i][2], arrMin = stops[j][1] >= 0 ? stops[j][1] : stops[j][2];
    const dep = base + (depMin % 1440) * M;
    out.push({ trainNo: no, trainName: name, from, to, dep, arr: dep + (arrMin - depMin) * M, classes: cls ? cls.split(',') : [] });
  }
  return out.sort((a, b) => a.dep - b.dep);
}

/** Stations with this many trains count as big junctions, besides the engine's list. */
const HUB_TRAINS = 150;
const km = (a: string, b: string) => { const x = station(a), y = station(b); return x && y ? distKm(x.lat, x.lon, y.lat, y.lon) : Infinity; };
/** A change city: the city's id for listed cities (all its own stations count), else the station code itself (also a
 *  metro-area station such as Kalyan or Mughalsarai: trains through it do not reach the city's main station). */
const placeOf = (code: string) => cityProper(code)?.id ?? code;
const mainOf = (place: string) => CITIES.find((c) => c.id === place)?.codes[0] ?? place;

export interface Candidate { code: string; place: string; big: boolean; n1: number; n2: number; detourKm: number; score: number }

/** Places reached by a train from the start's city (out1) and places with a train to the destination's city (in2),
 *  each with the trains, leaving out trains that run all the way. */
function reachMaps(from: string, to: string) {
  const tab = timetable();
  if (!tab) return null;
  const fromSet = cityCodes(from), toSet = new Set(cityCodes(to));
  const fromPlace = placeOf(from), toPlace = placeOf(to);
  const direct = new Set<string>();
  for (const f of fromSet) for (const [no, i] of trainsAt(f)) if (tab.trains[no][2].some((s, k) => k > i && toSet.has(s[0]))) direct.add(no);
  const reach = (codes: Iterable<string>, after: boolean) => {
    const n = new Map<string, Set<string>>();
    for (const code of codes) for (const [no, i] of trainsAt(code)) {
      if (direct.has(no)) continue; // the same train all the way is not a change
      const stops = tab.trains[no][2];
      for (let k = after ? i + 1 : 0; after ? k < stops.length : k < i; k++) { const p = placeOf(stops[k][0]); (n.get(p) ?? n.set(p, new Set()).get(p)!).add(no); }
    }
    return n;
  };
  return { out1: reach(fromSet, true), in2: reach(toSet, false), fromPlace, toPlace };
}

/**
 * Places B (a city, or a station outside the listed cities) where some train runs from -> B and another B -> to, using
 * every station of the start, change and destination cities (a train into Chennai Egmore and one out of Chennai Central
 * meet at "Chennai"). The code is the city's main station, which live searches use (RailKit also lists trains from the
 * other stations of that city). The whole network counts: any station or city in any zone can be a change place.
 *
 * Score: trains each way (the smaller side) shrunk by the detour, (1 + detour / trip)^2, halved for stations that are not
 * big junctions. Detours up to 40% of the trip (150 km at least) are kept; a big hub with 5+ trains each way may take a
 * detour up to 1.2 times the trip, and the best such hub (trains / (1 + detour / trip)) is always in the top 4, so
 * Madurai -> Bengaluru offers Chennai next to Erode and Salem.
 */
export function rankCandidates(from: string, to: string): Candidate[] {
  const m = reachMaps(from, to);
  if (!m) return [];
  const { out1, in2, fromPlace, toPlace } = m;
  const directKm = Math.max(1, km(from, to));
  const all = [...out1.keys()].filter((p) => in2.has(p) && p !== fromPlace && p !== toPlace)
    .flatMap((place) => {
      const code = mainOf(place), n1 = out1.get(place)!, n2 = in2.get(place)!;
      // a real place, not next to either end, and at least two different trains (else it is one train passing through)
      if (!station(code) || !(km(from, code) > 30 && km(code, to) > 30) || n1.size + n2.size < 2 || (n1.size === 1 && n2.size === 1 && [...n1][0] === [...n2][0])) return [];
      const big = (cityProper(code)?.codes ?? [code]).some((c) => BIG_JUNCTIONS.has(c) || trainsAt(c).length >= HUB_TRAINS);
      const detourKm = Math.round(km(from, code) + km(code, to) - directKm), r = Math.max(0, detourKm) / directKm;
      return [{ code, place, big, n1: n1.size, n2: n2.size, detourKm, score: (Math.min(n1.size, n2.size) / (1 + r) ** 2) * (big ? 1 : 0.5) }];
    });
  const hub = (c: Candidate) => c.big && Math.min(c.n1, c.n2) >= 5 && c.detourKm <= 1.2 * directKm;
  const near = (c: Candidate) => c.detourKm <= Math.max(150, 0.4 * directKm) || hub(c);
  // keep sensible detours when there are any
  const kept = all.some(near) ? all.filter(near) : all;
  const out = kept.sort((x, y) => y.score - x.score || Number(y.big) - Number(x.big) || x.detourKm - y.detourKm);
  const hubScore = (c: Candidate) => Math.min(c.n1, c.n2) / (1 + Math.max(0, c.detourKm) / directKm);
  const best = out.filter(hub).sort((x, y) => hubScore(y) - hubScore(x))[0];
  if (best && out.indexOf(best) > 3) { out.splice(out.indexOf(best), 1); out.splice(3, 0, best); }
  return out;
}

/** Codes of the best change places (see rankCandidates). */
export function changeCandidates(from: string, to: string, limit = 5): string[] {
  return rankCandidates(from, to).slice(0, limit).map((c) => c.code);
}

/**
 * Changes by road for a search, [A, B]: a train from -> A, the road from A to B (another town within NEARBY_KM in a
 * straight line, e.g. Coimbatore Jn -> Mettupalayam for the Ooty train), then a train B -> to. Only where no train
 * meets: A has no train on to the destination and no train from the start reaches B. Shortest road first (the road is
 * the slow and costly part); a pair is kept only when it adds a train to the destination that a shorter road does not
 * already offer. Detours as in rankCandidates. Straight-line km only, never a routing call.
 */
export function roadChangePairs(from: string, to: string, limit = 2): [string, string][] {
  if (limit <= 0) return [];
  const m = reachMaps(from, to);
  if (!m) return [];
  const { out1, in2, fromPlace, toPlace } = m;
  const directKm = Math.max(1, km(from, to)), maxDetour = Math.max(150, 0.4 * directKm);
  const pos = (place: string) => { const code = mainOf(place), s = station(code); return s ? { place, code, lat: s.lat, lon: s.lon } : undefined; };
  const ends = [...out1.keys()].filter((p) => p !== fromPlace && p !== toPlace && !in2.has(p)).map(pos)
    .filter((a): a is NonNullable<typeof a> => !!a && km(from, a.code) > 30);
  const found: { a: string; b: string; roadKm: number; trains: Set<string> }[] = [];
  for (const p2 of in2.keys()) {
    if (p2 === fromPlace || p2 === toPlace || out1.has(p2)) continue;
    const b = pos(p2);
    if (!b) continue;
    // A: the place with the most trains from the start (a big junction counts double) for its road distance, so
    // Coimbatore Jn rather than a halt a few km nearer
    let best: (typeof found)[number] & { score: number } | undefined;
    for (const a of ends) {
      if (Math.abs(a.lat - b.lat) > 0.6 || Math.abs(a.lon - b.lon) > 0.7) continue; // cheap box before the distance
      const roadKm = distKm(a.lat, a.lon, b.lat, b.lon);
      if (!(roadKm <= NEARBY_KM) || !canChange(a.code, b.code, station)) continue;
      if (km(from, a.code) + roadKm + km(b.code, to) - directKm > maxDetour) continue;
      const big = (cityProper(a.code)?.codes ?? [a.code]).some((c) => BIG_JUNCTIONS.has(c) || trainsAt(c).length >= HUB_TRAINS);
      const score = (out1.get(a.place)!.size * (big ? 2 : 1)) / (1 + roadKm / 30);
      if (!best || score > best.score) best = { a: a.code, b: b.code, roadKm, trains: in2.get(p2)!, score };
    }
    if (best) found.push(best);
  }
  const out: [string, string][] = [], offered = new Set<string>();
  for (const f of found.sort((x, y) => x.roadKm - y.roadKm)) {
    if ([...f.trains].every((no) => offered.has(no))) continue;
    f.trains.forEach((no) => offered.add(no));
    out.push([f.a, f.b]);
    if (out.length === limit) break;
  }
  return out;
}
