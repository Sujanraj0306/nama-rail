/**
 * Demo trips replay a recorded foggy night on a fast clock, so anyone (judges included)
 * can watch the whole journey in minutes. Times are labelled as a demo in the app.
 */
import { Leg, Observation, Stop, Trip } from '@nama/engine';
import { station } from './rail';

const M = 60_000;
export const DEMO_SPEED = Number(process.env.DEMO_SPEED ?? 30); // 1 real second = 30 trip seconds: the 7.5 h first leg plays in 15 min

const ROUTE = ['NDLS', 'GZB', 'ALJN', 'TDL', 'ETW', 'CNB', 'LKO'];
const OFFS = [0, 30, 120, 165, 240, 330, 450];

export function demoTrip(id: string, t0: number): Trip {
  const stops: Stop[] = ROUTE.map((c, i) => { const s = station(c)!; return { code: c, name: s.name, lat: s.lat, lon: s.lon, arr: i ? t0 + OFFS[i] * M : undefined, dep: i < ROUTE.length - 1 ? t0 + (OFFS[i] + (i ? 2 : 0)) * M : undefined }; });
  const a: Leg = { id: 'L1', trainNo: 'DEMO1', trainName: 'Demo Express (Delhi → Lucknow)', from: 'NDLS', to: 'LKO', schedDep: t0, schedArr: t0 + 450 * M, stops };
  const b: Leg = { id: 'L2', trainNo: 'DEMO2', trainName: 'Demo Mail (Lucknow → Darbhanga)', from: 'LKO', to: 'DBG', schedDep: t0 + 600 * M, schedArr: t0 + 1060 * M };
  return { id, legs: [a, b] };
}

/** The recorded fog night: on time until Aligarh, then loses 160 min by Kanpur. Train 2 slips 45 min late. */
export function demoDelay(trainNo: string, tripMin: number): number {
  if (trainNo === 'DEMO2') return tripMin < 380 ? 0 : 45;
  if (tripMin < 120) return 0;
  if (tripMin < 330) return Math.round(((tripMin - 120) / 210) * 160);
  return 160 + Math.round((tripMin - 330) * 0.1);
}

/**
 * A demo opens already rolling: the first train left this many trip minutes ago and is at Aligarh, on time, as the fog
 * begins. At 30x the level turns Tight after about 1 real minute, At risk after 2 ("See a 2-minute demo"), Missed after 5.
 */
export const DEMO_START_MIN = Number(process.env.DEMO_START_MIN ?? 120);
/** t0 (the first departure, trip time) and createdAt (real ms) for a demo made at real time `now`: trip time = now then. */
export const demoClock = (now: number) => ({ t0: now - DEMO_START_MIN * M, createdAt: now - (DEMO_START_MIN * M) / DEMO_SPEED });

/** Virtual trip time for a demo created at `createdAt` (real ms). */
export const demoNow = (t0: number, createdAt: number, real = Date.now()) => t0 + (real - createdAt) * DEMO_SPEED;

export function demoObservations(trip: Trip, t0: number, virtualNow: number): Observation[] {
  const out: Observation[] = [];
  for (let m = 0; t0 + m * M <= virtualNow; m += 10)
    for (const l of trip.legs) {
      const delayMin = demoDelay(l.trainNo, m), at = t0 + m * M;
      // the last station the sample train has reached (timetable + the sample delay), like the live feed's
      const reached = (l.stops ?? []).filter((s) => (s.arr ?? s.dep ?? Infinity) + delayMin * M <= at).pop();
      out.push({ trainNo: l.trainNo, at, delayMin, source: 'feed', ...(reached ? { lastStn: reached.code } : {}) });
    }
  return out;
}
