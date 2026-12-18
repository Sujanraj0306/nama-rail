/**
 * Old open timetable (datameet, CC0, 2016), built by scripts/build-timetable.mjs. Used only to suggest change
 * stations and as a last-resort schedule, always labelled. It has no running days, so it never says a train
 * runs on a given date. Loaded on first use so cold starts stay fast.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIG_JUNCTIONS, currentCode, distKm, Stop } from '@nama/engine';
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

/**
 * Stations B where some train runs from -> B and another B -> to, best first: big junctions, then the number of
 * trains each way (the smaller side), then the shortest detour. Same-city stations of either end are skipped.
 */
export function changeCandidates(from: string, to: string, limit = 5): string[] {
  const tab = timetable();
  if (!tab) return [];
  const direct = new Set(trainsAt(from).filter(([no, i]) => tab.trains[no][2].some((s, k) => k > i && s[0] === to)).map(([no]) => no));
  const reach = (code: string, after: boolean) => {
    const n = new Map<string, Set<string>>();
    for (const [no, i] of trainsAt(code)) {
      if (direct.has(no)) continue; // the same train all the way is not a change
      const stops = tab.trains[no][2];
      for (let k = after ? i + 1 : 0; after ? k < stops.length : k < i; k++) { const c = stops[k][0]; (n.get(c) ?? n.set(c, new Set()).get(c)!).add(no); }
    }
    return n;
  };
  const out1 = reach(from, true), in2 = reach(to, false);
  const directKm = km(from, to);
  const all = [...out1.keys()].filter((b) => in2.has(b) && b !== from && b !== to && km(from, b) > 30 && km(b, to) > 30 && station(b))
    .map((b) => {
      const n1 = out1.get(b)!, n2 = in2.get(b)!;
      const big = BIG_JUNCTIONS.has(b) || trainsAt(b).length >= HUB_TRAINS;
      // at least two different trains, else it is one train passing through
      const ok = n1.size + n2.size > 1 && !(n1.size === 1 && n2.size === 1 && [...n1][0] === [...n2][0]);
      return { b, big, n: Math.min(n1.size, n2.size), detour: km(from, b) + km(b, to) - directKm, ok };
    })
    .filter((c) => c.ok);
  // keep sensible detours when there are any
  const near = all.filter((c) => c.detour <= Math.max(150, 0.4 * directKm));
  return (near.length ? near : all)
    .sort((x, y) => Number(y.big) - Number(x.big) || y.n - x.n || x.detour - y.detour)
    .slice(0, limit)
    .map((c) => c.b);
}
