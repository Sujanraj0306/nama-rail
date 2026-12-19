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

describe('offline estimate', () => {
  it('starts from the server\'s projected delay: the time to change matches the level it confirmed', async () => {
    const { evaluateTrip } = await import('@nama/engine');
    const v = cached();
    // online: train 1 is 46 min late and still losing time; the server projects 151 min at Lucknow (arrive after train 2 leaves)
    const obsOnline = [0, 30, 60, 90].map((m) => ({ trainNo: '12554', at: T0 + (210 + m) * M, delayMin: Math.round(m / 2), source: 'feed' as const }));
    obsOnline.push({ trainNo: '12554', at: T0 + 300 * M, delayMin: 46, source: 'feed' });
    const online = evaluateTrip({ id: 'tok', legs: v.legs }, obsOnline, T0 + 300 * M);
    const server = { ...online.connections[0], projectedDelayMin: 151, marginMin: -1, level: 'orange' as const, expectedArr: T0 + (450 + 151) * M };
    const view = { ...v, connections: [server], level: 'orange' as const, legs: v.legs.map((l, i) => (i ? l : { ...l, delayMin: 46 })) };
    const r = localEvaluate(view, T0 + 300 * M + 10_000, T0 + 300 * M, null);
    const c = r.result.connections[0];
    expect(r.source).toBe('estimate');
    expect(c.level).toBe('orange');
    expect(c.marginMin).toBe(server.marginMin); // not "59 min to change"
    expect(c.expectedArr).toBe(server.expectedArr);
    expect(c.reason).toMatch(/estimate/);
    expect(r.progress).toBeGreaterThan(0); // the marker follows the last real reading
  });
});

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

import { freshLocalAlerts, legByClock, localAlertsFrom, offlineMarker, offlineSummary, onlineMarker, seedMonitorState, simStartFor } from './offline';

/** A point `km` to the side of the straight line between Kanpur and Lucknow, at scheduled minute `min`. */
const sideways = (min: number, km: number, at: number, extra: Partial<{ accuracyM: number; speedKmh: number }> = {}) => {
  const f = fixAt(min, at);
  return { ...f, lat: f.lat + km / 111, ...extra };
};

describe('offline tracking: the marker follows the GPS (root cause of the frozen marker)', () => {
  // two long stretches with no halt in between: the old rule dropped any fix more than 3 km from the straight line
  const longRoute = [
    { code: 'NDLS', name: 'NEW DELHI', lat: 28.643, lon: 77.219, dep: T0 },
    { code: 'CNB', name: 'KANPUR CENTRAL', lat: 26.454, lon: 80.351, arr: T0 + 330 * M, dep: T0 + 335 * M },
  ];
  const v = (): TripView => ({ ...cached(), legs: [{ ...cached().legs[0], to: 'CNB', toName: 'KANPUR CENTRAL', schedArr: T0 + 330 * M, stops: longRoute }] });
  const along = (f: number, km: number, at: number) => ({ lat: 28.643 + (26.454 - 28.643) * f + km / 111, lon: 77.219 + (80.351 - 77.219) * f, at });

  it('a fix 8 km off the straight line between two halts 400 km apart is used, and two fixes move the marker', () => {
    const now = T0 + 120 * M;
    const a = localEvaluate(v(), now, T0, along(0.3, 8, now));
    expect(a.source).toBe('gps');
    const b = localEvaluate(v(), now + 60_000, T0, along(0.32, 8, now + 60_000));
    expect(b.source).toBe('gps');
    const ma = offlineMarker(a)!, mb = offlineMarker(b)!;
    expect(ma.kind).toBe('gps');
    expect(mb.lat).not.toBe(ma.lat);
    expect(b.progress!).toBeGreaterThan(a.progress!);
  });

  it('weak accuracy (inside a coach) or no fix for 2 minutes: the timetable with the last known delay', () => {
    const now = T0 + 430 * M;
    const weak = localEvaluate(cached(), now, T0 + 300 * M, { ...fixAt(430, now), accuracyM: 900 });
    expect(weak.source).toBe('estimate');
    expect(weak.gps).toBe('weak');
    const stale = localEvaluate(cached(), now, T0 + 300 * M, fixAt(430, now - 3 * M));
    expect(stale.gps).toBe('stale');
    expect(stale.source).toBe('estimate');
    expect(offlineMarker(stale)!.kind).toBe('estimate');
    const good = localEvaluate(cached(), now, T0 + 300 * M, { ...fixAt(430, now), accuracyM: 40 });
    expect(good.source).toBe('gps');
  });

  it('a good fix far from the route says so and falls back to the timetable', () => {
    const now = T0 + 430 * M;
    const r = localEvaluate(cached(), now, T0 + 300 * M, { lat: 19.07, lon: 72.87, at: now });
    expect(r.source).toBe('estimate');
    expect(r.offRoute).toBe(true);
  });

  it('a late train past its clock window is still found by GPS', () => {
    const now = T0 + 450 * M + 2 * 3_600_000; // 2 h after the scheduled arrival, last known delay 0
    expect(legByClock(cached(), now)?.id).toBe(undefined);
    const r = localEvaluate(cached(), now, T0 + 300 * M, fixAt(440, now));
    expect(r.runningLegId).toBe('L1');
    expect(r.source).toBe('gps');
    expect(r.delayMin!).toBeGreaterThan(100);
  });

  it('standing at a station before its departure is waiting, not early', () => {
    const now = T0 + 320 * M; // Kanpur dep at 335
    const r = localEvaluate(cached(), now, T0 + 300 * M, { lat: 26.454, lon: 80.351, at: now });
    expect(r.source).toBe('gps');
    expect(r.delayMin).toBe(0);
  });
});

describe('offline panel summary', () => {
  it('last station, next stop with distance and ETA, the get-down station, the delay and the change colour', () => {
    const now = T0 + 380 * M;
    const fix = sideways(370, 0, now, { speedKmh: 60 }); // the train is 10 min late between Kanpur and Lucknow
    const view = { ...cached(), connections: [] };
    const r = localEvaluate(view, now, T0 + 300 * M, fix);
    const ar = localArrivals(view, r, fix);
    const s = offlineSummary(view, r, fix, ar.arrivals)!;
    expect(s.source).toBe('gps');
    expect(s.last?.code).toBe('CNB');
    expect(s.next).toBeUndefined(); // the next stop is where they get down: shown once, as the get-down station
    expect(s.getDown?.code).toBe('LKO');
    expect(s.getDown!.km).toBeGreaterThan(10);
    expect(s.getDown!.km).toBeLessThan(60);
    expect(s.getDown!.etaAt!).toBeGreaterThan(now);
    expect(Math.abs(s.delayMin! - 10)).toBeLessThanOrEqual(1);
    expect(s.lastLive).toEqual({ delayMin: 0, at: T0 + 300 * M });
    expect(s.change?.code).toBe('LKO');
    expect(['green', 'amber', 'orange', 'red']).toContain(s.change?.level);
  });
  it('before the last station: the next stop with its distance', () => {
    const now = T0 + 200 * M;
    const r = localEvaluate(cached(), now, T0 + 300 * M, null); // timetable estimate between Delhi and Kanpur
    const s = offlineSummary(cached(), r, null)!;
    expect(s.source).toBe('estimate');
    expect(s.last?.code).toBe('NDLS');
    expect(s.next?.code).toBe('CNB');
    expect(s.next!.etaAt).toBe(T0 + 330 * M);
  });
});

describe('online marker: never frozen between polls, live position when fresh', () => {
  it('the estimate moves with the clock', () => {
    const v = cached();
    const a = onlineMarker(v, T0 + 100 * M, T0 + 100 * M)!, b = onlineMarker(v, T0 + 140 * M, T0 + 140 * M)!;
    expect(a.kind).toBe('estimate');
    expect(b.lat).not.toBe(a.lat);
  });
  it('a Live Train Map position under 15 min old is the marker, labelled live; older is ignored', () => {
    const at = T0 + 200 * M;
    const v = { ...cached(), position: { trainNo: '12554', legId: 'L1', lat: 27.1, lon: 79.9, stnCode: 'ETW', at, sweepAt: at, source: 'live-map' as const } };
    expect(onlineMarker(v, at + 5 * M, at + 5 * M)).toMatchObject({ kind: 'live', lat: 27.1, lon: 79.9, at });
    expect(onlineMarker(v, at + 20 * M, at + 20 * M)!.kind).toBe('estimate');
  });
});

describe('no duplicate alerts offline and after reconnecting', () => {
  it('going offline with the server at orange does not alert orange again', () => {
    const v = cached();
    const conn = { index: 0, at: 'LKO', level: 'orange' as const, alertLevel: 'orange' as const, marginMin: 5, expectedArr: T0 + 500 * M, expectedDep: T0 + 600 * M, projectedDelayMin: 50, nextDelayMin: 0, uncertain: false, dataAgeMin: 0, reason: 'late', dependsOnPlanB: false };
    const view = { ...v, connections: [conn], legs: v.legs.map((l, i) => (i ? l : { ...l, delayMin: 50 })) };
    expect(seedMonitorState(view)).toEqual({ conn: { 'L1>L2': { level: 'orange' } } });
    const r = localEvaluate(view, T0 + 310 * M, T0 + 300 * M, null);
    expect(r.alerts).toEqual([]);
  });
  it('an alert the server sent, or the phone showed in the last 3 h, is not shown again', () => {
    const now = T0 + 400 * M;
    const cands = localAlertsFrom([{ key: 'L1>L2', at: 'LKO', from: 'amber', to: 'orange', kind: 'worse', reason: 'x', time: now }], [{ key: '12554>LKO', legId: 'L1', code: 'LKO', name: 'Lucknow', final: false, threshold: 20, minutes: 20, etaAt: now, time: now }], now, 'gps');
    expect(cands.map((a) => a.sig)).toEqual(['L1>L2:orange', 'arrive:12554>LKO:20']);
    const server = [{ to: 'orange' as const, at: 'LKO', reason: 'x', time: now - M, kind: 'worse', key: 'L1>L2' }];
    expect(freshLocalAlerts(cands, {}, server, now).map((a) => a.sig)).toEqual(['arrive:12554>LKO:20']);
    expect(freshLocalAlerts(cands, { 'arrive:12554>LKO:20': now - 60 * M }, server, now)).toEqual([]);
    expect(freshLocalAlerts(cands, { 'arrive:12554>LKO:20': now - 4 * 60 * M }, server, now).length).toBe(1);
    expect(freshLocalAlerts([...cands, ...cands], {}, [], now).length).toBe(2);
  });
});

describe('GPS replay start (test mode)', () => {
  it('starts on the running leg at its timetable place; never on the demo', () => {
    const s = simStartFor(cached(), T0 + 200 * M)!;
    expect(s.stops[0].code).toBe('NDLS');
    expect(s.progress).toBeGreaterThan(0);
    expect(simStartFor({ ...cached(), demo: true }, T0 + 200 * M)).toBeNull();
  });
});

describe('ETA from GPS', () => {
  it('far away: the timetable plus the GPS delay, not distance over speed (which skips every halt)', async () => {
    const { gpsEta } = await import('./offline');
    const now = T0 + 100 * M;
    const f = { ...fixAt(0, now), lat: 28.643 + (26.454 - 28.643) * 0.25, lon: 77.219 + (80.351 - 77.219) * 0.25, speedKmh: 110 };
    expect(gpsEta(stops, f, 'LKO', 20, T0 + 450 * M)).toBe(T0 + 470 * M);
    // within 30 km: the speed decides
    const near = { ...fixAt(440, now), speedKmh: 60 };
    const e = gpsEta(stops, near, 'LKO', 0, T0 + 450 * M)!;
    expect(e).toBeGreaterThan(now);
    expect(e).toBeLessThan(now + 20 * M);
  });
});
