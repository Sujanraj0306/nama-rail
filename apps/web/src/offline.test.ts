import { describe, expect, it } from 'vitest';
import type { TripView } from './api';
import { localArrivals, localEvaluate } from './offline';

const T0 = Date.UTC(2026, 11, 24, 17, 0);
const M = 60_000;
const stops = [
  { code: 'NDLS', name: 'NEW DELHI', lat: 28.643, lon: 77.219, dep: T0 },
  { code: 'CNB', name: 'KANPUR CENTRAL', lat: 26.454, lon: 80.351, arr: T0 + 330 * M, dep: T0 + 335 * M },
  { code: 'LKO', name: 'LUCKNOW', lat: 26.832, lon: 80.923, arr: T0 + 450 * M },
];
const cached = (alerts: TripView['alerts'] = []): TripView => ({
  token: 'tok', code: 'NR-TEST', demo: false, speed: 1, now: T0 + 300 * M, lang: 'en', level: 'green', connections: [], alerts,
  legs: [
    { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'LKO', toName: 'LUCKNOW', schedDep: T0, schedArr: T0 + 450 * M, stops, delayMin: 0, dataAt: T0 + 300 * M, source: 'feed' },
    { id: 'L2', trainNo: '15203', from: 'LKO', to: 'DBG', toName: 'DARBHANGA JN', schedDep: T0 + 600 * M, schedArr: T0 + 1060 * M },
  ],
});
/** GPS fix where the timetable puts the train at scheduled minute `min` (between Kanpur and Lucknow). */
const fixAt = (min: number, at: number, speedKmh?: number) => {
  const f = (min - 335) / (450 - 335);
  return { lat: stops[1].lat + (stops[2].lat - stops[1].lat) * f, lon: stops[1].lon + (stops[2].lon - stops[1].lon) * f, at, speedKmh };
};

describe('offline arrival alerts on the phone', () => {
  it('GPS ETA fires "Lucknow in about 20 min" once, then the 10 min alert', () => {
    const v = cached();
    const at = (min: number, gpsMin = min, state?: any) => { const now = T0 + min * M; const r = localEvaluate(v, now, T0 + 300 * M, fixAt(gpsMin, now)); return localArrivals(v, r, fixAt(gpsMin, now), state); };
    const a = at(430);
    expect(a.alerts.map((x) => [x.code, x.threshold, x.minutes])).toEqual([['LKO', 20, 20]]);
    expect(a.arrivals.map((x) => x.code)).toEqual(['LKO', 'DBG']);
    expect(at(433, 433, a.state).alerts).toEqual([]);
    expect(at(440, 440, a.state).alerts.map((x) => x.threshold)).toEqual([10]);
    // GPS says 25 min late: no alert yet, though the timetable alone would say 5 min to go
    expect(at(445, 420).alerts).toEqual([]);
    // an old fix is ignored: back to the last known delay (on time, 5 min to go)
    const now = T0 + 445 * M, old = fixAt(420, now - 30 * M);
    expect(localArrivals(v, localEvaluate(v, now, T0 + 300 * M, null), old).alerts.map((x) => x.threshold)).toEqual([10]);
  });
  it('uses the GPS speed when known', () => {
    const v = cached();
    const now = T0 + 430 * M;
    const fix = fixAt(430, now, 60);
    const a = localArrivals(v, localEvaluate(v, now, T0 + 300 * M, fix), fix);
    expect(a.alerts[0].minutes).toBeGreaterThan(5);
    expect(a.alerts[0].minutes).toBeLessThan(20);
  });
  it('never repeats an alert the server already sent', () => {
    const sent = { to: 'green' as const, at: 'LKO', reason: 'Lucknow in about 20 min. Get ready to get down.', time: T0 + 429 * M, kind: 'arrival', key: 'arrive:12554>LKO:20', arrival: { code: 'LKO', name: 'Lucknow', minutes: 20, threshold: 20, etaAt: T0 + 450 * M, final: false } };
    const v = cached([sent]);
    const now = T0 + 431 * M;
    expect(localArrivals(v, localEvaluate(v, now, T0 + 300 * M, fixAt(431, now)), fixAt(431, now)).alerts).toEqual([]);
  });
});
