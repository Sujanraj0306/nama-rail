import { Leg } from './types';

const HOUR = 3_600_000;
export type Coords = (code: string) => { lat: number; lon: number } | undefined;

/** Two stations are one city (e.g. LKO and LJN) when they are within about 0.3 degrees, roughly 30 km. */
export function sameCity(a: string, b: string, coords?: Coords): boolean {
  if (a === b) return true;
  const pa = coords?.(a), pb = coords?.(b);
  return !!pa && !!pb && Math.hypot(pa.lat - pb.lat, pa.lon - pb.lon) <= 0.3;
}

/**
 * Train b continues the journey of train a: same station or same city, leaving after a arrives and within 24 h.
 * When a time is unknown (0, e.g. no schedule could be found) only the stations decide.
 */
export function connects(a: Leg, b: Leg, coords?: Coords): boolean {
  const gap = b.schedDep - a.schedArr;
  if (a.schedArr > 0 && b.schedDep > 0 && !(gap > 0 && gap <= 24 * HOUR)) return false;
  return sameCity(a.to, b.from, (code) => coords?.(code) ?? stopAt(a, code) ?? stopAt(b, code));
}

const stopAt = (l: Leg, code: string) => l.stops?.find((s) => s.code === code);

/**
 * Split tickets into trips. Legs are sorted by departure; a leg joins the trip before it when it connects
 * (see `connects`), otherwise it starts a new trip. `coords` looks up station positions for the same-city
 * test; without it the legs' own stop lists are used.
 */
export function groupLegs(legs: Leg[], coords?: Coords): Leg[][] {
  const out: Leg[][] = [];
  for (const l of [...legs].sort((a, b) => a.schedDep - b.schedDep)) {
    const cur = out[out.length - 1];
    if (cur && connects(cur[cur.length - 1], l, coords)) cur.push(l);
    else out.push([l]);
  }
  return out;
}
