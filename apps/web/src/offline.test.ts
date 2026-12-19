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
  it('a new Live Train Map reading is the marker (labelled live) for about a minute; older than 15 min is ignored', () => {
    const at = T0 + 200 * M;
    // ETW lies on the straight line NDLS -> CNB, a little ahead of the timetable place at T0 + 200 min
    const etw = { lat: 28.643 + (26.454 - 28.643) * 0.65, lon: 77.219 + (80.351 - 77.219) * 0.65 };
    const v = { ...cached(), position: { trainNo: '12554', legId: 'L1', ...etw, stnCode: 'ETW', at, sweepAt: at, source: 'live-map' as const } };
    expect(onlineMarker(v, at + 30_000, at + 30_000, { seenAt: at })).toMatchObject({ kind: 'live', lat: etw.lat, lon: etw.lon, at });
    expect(onlineMarker(v, at + 20 * M, at + 20 * M)!.kind).toBe('estimate');
  });
  it('between live readings the train moves on as an estimate, never behind the last live station (the stuck icon)', () => {
    const at = T0 + 200 * M;
    const cbe = { lat: 28.643 + (26.454 - 28.643) * 0.3, lon: 77.219 + (80.351 - 77.219) * 0.3 }; // behind the timetable place
    const v = { ...cached(), legs: cached().legs.map((l, i) => (i ? l : { ...l, delayMin: 7 })), position: { trainNo: '12554', legId: 'L1', ...cbe, stnCode: 'X', at, sweepAt: at + 4 * M, source: 'live-map' as const } };
    const a = onlineMarker(v, at + 5 * M, at + 5 * M, { seenAt: at + 5 * M })!;
    expect(a.kind).toBe('estimate'); // a fresh reading behind the estimate is not a step back
    const b = onlineMarker(v, at + 8 * M, at + 8 * M, { seenAt: at + 5 * M })!;
    expect(b.kind).toBe('estimate');
    expect(b.lat).not.toBe(a.lat); // keeps moving with the clock
    // the reading is ahead of the timetable (the delay it implies is smaller): the estimate starts from it and moves on
    const ahead = { lat: 28.643 + (26.454 - 28.643) * 0.8, lon: 77.219 + (80.351 - 77.219) * 0.8 };
    const w = { ...v, position: { ...v.position, ...ahead } };
    expect(onlineMarker(w, at + 30_000, at + 30_000, { seenAt: at })!.kind).toBe('live');
    const c = onlineMarker(w, at + 3 * M, at + 3 * M, { seenAt: at })!, d = onlineMarker(w, at + 6 * M, at + 6 * M, { seenAt: at })!;
    expect(c.kind).toBe('estimate');
    expect(c.lat).toBeLessThanOrEqual(ahead.lat + 1e-9); // never behind the live station (latitude falls towards Kanpur)
    expect(d.lat).toBeLessThan(c.lat);
  });
  it('online, a good GPS fix on the route beats the live reading and the estimate', () => {
    const now = T0 + 400 * M;
    const v = { ...cached(), now };
    const m = onlineMarker(v, now, now, { fix: fixAt(400, now) })!;
    expect(m.kind).toBe('gps');
    expect(onlineMarker({ ...v, demo: true }, now, now, { fix: fixAt(400, now) })!.kind).toBe('estimate');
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

import { matchGps, stepDue } from './offline';
import { distKm, evaluateTrip } from '@nama/engine';

describe('review fixes: GPS on long stretches, weak GPS keeps the GPS delay, legs, early trains, alerts', () => {
  const LKO = { lat: 26.8307, lon: 80.9253 }, CNB = { lat: 26.4542, lon: 80.351 };
  /** a point on the line from Kanpur, `km` before Lucknow */
  const beforeLko = (km: number, at: number) => { const f = km / distKm(CNB.lat, CNB.lon, LKO.lat, LKO.lon); return { lat: LKO.lat + (CNB.lat - LKO.lat) * f, lon: LKO.lon + (CNB.lon - LKO.lon) * f, at, accuracyM: 30 }; };
  const l2stops = [
    { code: 'LKO', name: 'LUCKNOW', lat: 26.832, lon: 80.923, dep: T0 + 600 * M },
    { code: 'GKP', name: 'GORAKHPUR', lat: 26.7606, lon: 83.3732, arr: T0 + 900 * M, dep: T0 + 905 * M },
    { code: 'DBG', name: 'DARBHANGA JN', lat: 26.1542, lon: 85.8918, arr: T0 + 1060 * M },
  ];
  /** two trains, the server's last reading: train 1 on time, the change green */
  const twoLegs = (): TripView => {
    const v = cached();
    const legs = v.legs.map((l, i) => (i ? { ...l, stops: l2stops } : l));
    const c = evaluateTrip({ id: 'tok', legs }, [{ trainNo: '12554', at: T0 + 300 * M, delayMin: 0, source: 'feed' }], T0 + 300 * M).connections[0];
    return { ...v, legs, connections: [{ ...c, alertLevel: c.level }], level: c.level };
  };

  it('Rajdhani NDLS-CNB: a fix at Tundla (63 km off the line) moves the marker when its delay fits; not when it is hours off', () => {
    const raj = [
      { code: 'NDLS', name: 'NEW DELHI', lat: 28.6423, lon: 77.22, dep: T0 },
      { code: 'CNB', name: 'KANPUR CENTRAL', lat: 26.4542, lon: 80.351, arr: T0 + 300 * M },
    ];
    const v: TripView = { ...cached(), legs: [{ ...cached().legs[0], to: 'CNB', toName: 'KANPUR CENTRAL', schedArr: T0 + 300 * M, stops: raj, delayMin: 10, dataAt: T0 }] };
    const now = T0 + 140 * M; // Tundla is about a third of the way (the straight-line place is near minute 125)
    const r = localEvaluate(v, now, T0, { lat: 27.2077, lon: 78.2333, at: now, accuracyM: 20 });
    expect(r.source).toBe('gps');
    expect(offlineMarker(r)!.kind).toBe('gps');
    expect(Math.abs(r.delayMin! - 10)).toBeLessThan(60);
    // the same place 5 h later does not fit a train last seen 10 min late: the timetable instead
    const late = T0 + 440 * M;
    expect(localEvaluate(v, late, T0, { lat: 27.2077, lon: 78.2333, at: late, accuracyM: 20 }).source).toBe('estimate');
  });

  it('GPS 90 min late, then weak GPS: the delay stays 90, no false "On track", no early "station coming"', () => {
    const v = twoLegs();
    expect(v.connections[0].level).toBe('green');
    const now = T0 + 430 * M;
    const a = localEvaluate(v, now, T0 + 300 * M, { ...fixAt(340, now), accuracyM: 30 }, undefined, {});
    expect(a.source).toBe('gps');
    expect(a.delayMin).toBe(90);
    expect(a.alerts.map((x) => x.kind)).toEqual(['worse']);
    const ar1 = localArrivals(v, a, fixAt(340, now));
    const later = now + 10_000;
    const weakFix = { ...fixAt(342, later), accuracyM: 900 };
    const b = localEvaluate(v, later, T0 + 300 * M, weakFix, a.state, a.mem);
    expect(b.source).toBe('estimate');
    expect(b.delayMin).toBe(90);
    expect(b.alerts).toEqual([]);
    expect(localArrivals(v, b, weakFix, ar1.state).alerts).toEqual([]);
    // the marker stays near the GPS place, not 90 min of travel ahead
    expect(Math.abs(b.place!.progress - a.place!.progress)).toBeLessThan(0.02);
    // and many checks later, still no good news from a guess
    let st = b.state;
    for (let i = 1; i <= 3; i++) { const x = localEvaluate(v, later + i * 60_000, T0 + 300 * M, weakFix, st, b.mem); expect(x.alerts).toEqual([]); st = x.state; }
  });

  it('a fix 20 km before Lucknow on train 1 (3.5 h late) is not train 2 leaving Lucknow', () => {
    const v = twoLegs();
    const t1 = T0 + 605 * M, t2 = T0 + 620 * M;
    const a = localEvaluate(v, t1, T0 + 300 * M, beforeLko(30, t1), undefined, {});
    expect(a.runningLegId).toBe('L1');
    expect(a.delayMin!).toBeGreaterThan(180);
    const b = localEvaluate(v, t2, T0 + 300 * M, beforeLko(20, t2), a.state, a.mem);
    expect(b.runningLegId).toBe('L1');
    expect(b.delayMin!).toBeGreaterThan(180);
    expect(b.alerts.filter((x) => x.to === 'green')).toEqual([]);
    expect(b.result.connections[0].level).toBe('red');
    // later, waiting at Lucknow for train 2 (train 1 arrived): train 2's leg
    const t3 = T0 + 700 * M; // train 2 leaves at 600 + its own delay; nothing known: at the station before its departure is 0
    const atLko = { lat: 26.832, lon: 80.925, at: t3, accuracyM: 30 };
    const m = matchGps({ ...v, legs: v.legs.map((l, i) => (i ? { ...l, schedDep: T0 + 720 * M, stops: l2stops.map((s, j) => (j ? s : { ...s, dep: T0 + 720 * M })) } : l)) }, t3, atLko, b.mem)!;
    expect(m.leg.id).toBe('L2');
    expect(m.delayMin).toBe(0);
  });

  it('on the platform 0.8 km from New Delhi 30 min before departure: not 31 min early; mid-route never more than 5 min early', () => {
    const now = T0 - 30 * M;
    const f = 0.8 / distKm(stops[0].lat, stops[0].lon, stops[1].lat, stops[1].lon);
    const fix = { lat: stops[0].lat + (stops[1].lat - stops[0].lat) * f, lon: stops[0].lon + (stops[1].lon - stops[0].lon) * f, at: now, accuracyM: 30 };
    const r = localEvaluate(cached(), now, T0 - 40 * M, fix);
    expect(r.source).toBe('gps');
    expect(r.delayMin).toBe(0);
    const mid = T0 + 370 * M;
    expect(localEvaluate(cached(), mid, T0 + 300 * M, fixAt(400, mid)).delayMin).toBe(-5);
  });

  it('a real change back to an earlier level alerts offline (orange, amber, then orange again)', () => {
    const now = T0 + 400 * M;
    const server = [
      { to: 'orange' as const, at: 'LKO', reason: 'x', time: now - 100 * M, kind: 'worse', key: 'L1>L2' },
      { to: 'amber' as const, at: 'LKO', reason: 'y', time: now - 10 * M, kind: 'better', key: 'L1>L2' },
    ];
    const lvl = (to: 'orange' | 'amber') => localAlertsFrom([{ key: 'L1>L2', at: 'LKO', from: 'amber', to, kind: 'worse', reason: 'z', time: now }], [], now, 'gps');
    expect(freshLocalAlerts(lvl('orange'), {}, server, now, now - 5 * M).map((a) => a.sig)).toEqual(['L1>L2:orange']);
    expect(freshLocalAlerts(lvl('amber'), {}, server, now, now - 5 * M)).toEqual([]); // the server's latest
    // this phone: orange, then amber, then orange again: each one shows
    const seen = { 'L1>L2:orange': now - 20 * M, 'L1>L2:amber': now - 5 * M };
    expect(freshLocalAlerts(lvl('orange'), seen, server, now, now - 30 * M).length).toBe(1);
    expect(freshLocalAlerts(lvl('amber'), seen, server, now, now - 30 * M)).toEqual([]);
  });

  it('the alert state moves at most once a minute', () => {
    expect(stepDue({}, 1000)).toBe(true);
    expect(stepDue({ stepAt: 1000 }, 30_000)).toBe(false);
    expect(stepDue({ stepAt: 1000 }, 61_000)).toBe(true);
  });
});
