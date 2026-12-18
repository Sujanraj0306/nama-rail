import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  ARRIVAL_THRESHOLDS, arrivalAlert, arrivalLine, arrivalStateFromAlerts, arrivalStep, ArrivalState, arrivalTargets, arrivalText, emptyArrivalState,
  etaFor, etaFromGps, evaluateTrip, nextArrivalDue, Observation, planArrivals, prettyStation, reachableTargets, REARM_BEYOND_MIN, Stop, Trip, upcomingArrivals,
} from './index';

const T0 = Date.UTC(2026, 11, 24, 17, 0); // 22:30 IST
const M = 60_000;
const stops: Stop[] = [
  { code: 'NDLS', name: 'NEW DELHI', lat: 28.643, lon: 77.219, dep: T0 },
  { code: 'CNB', name: 'KANPUR CENTRAL', lat: 26.454, lon: 80.351, arr: T0 + 330 * M, dep: T0 + 335 * M },
  { code: 'LKO', name: 'LUCKNOW', lat: 26.832, lon: 80.923, arr: T0 + 450 * M },
];
const trip = (): Trip => ({
  id: 't', legs: [
    { id: 'a', trainNo: '11111', from: 'NDLS', to: 'LKO', schedDep: T0, schedArr: T0 + 450 * M, stops },
    { id: 'b', trainNo: '22222', from: 'LKO', to: 'DBG', schedDep: T0 + 600 * M, schedArr: T0 + 1000 * M },
  ],
});
const names: Record<string, string> = { LKO: 'LUCKNOW', DBG: 'DARBHANGA JN' };
const ob = (trainNo: string, minAfterT0: number, delayMin: number, extra: Partial<Observation> = {}): Observation => ({ trainNo, at: T0 + minAfterT0 * M, delayMin, source: 'feed', ...extra });

/** Run checks at the given minutes with ETAs from `eta(min)` for every target; returns "CODE:threshold@minute". */
function run(etaMin: (min: number, code: string) => number | undefined, mins: number[], state: ArrivalState = emptyArrivalState()) {
  const targets = arrivalTargets(trip(), (c) => names[c]);
  const out: string[] = [];
  for (const m of mins) {
    const r = arrivalStep(state, targets, targets.map((t) => { const e = etaMin(m, t.code); return e === undefined ? undefined : T0 + e * M; }), T0 + m * M);
    state = r.state;
    for (const a of r.alerts) out.push(`${a.code}:${a.threshold}@${m}`);
  }
  return { out, state };
}
const range = (a: number, b: number, step = 1) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);

describe('arrival targets', () => {
  it('each leg\'s get-down station, last one final, names tidied', () => {
    const t = arrivalTargets(trip(), (c) => names[c]);
    expect(t.map((x) => [x.code, x.name, x.final, x.legId])).toEqual([['LKO', 'Lucknow', false, 'a'], ['DBG', 'Darbhanga JN', true, 'b']]);
    expect(arrivalTargets(trip())[1].name).toBe('DBG'); // unknown name: the code, untouched
    expect(prettyStation('Lucknow')).toBe('Lucknow');
  });
  it('stations after a missed change are dropped', () => {
    const r = evaluateTrip(trip(), [ob('11111', 300, 200)], T0 + 300 * M);
    expect(r.connections[0].level).toBe('red');
    expect(reachableTargets(arrivalTargets(trip()), r.connections).map((t) => t.code)).toEqual(['LKO']);
    expect(reachableTargets(arrivalTargets(trip()), []).map((t) => t.code)).toEqual(['LKO', 'DBG']);
  });
});

describe('arrival ETA', () => {
  it('schedule plus projected delay; actual arrival wins; cancelled has none', () => {
    const l = trip().legs[0];
    expect(etaFor(l, [], T0)).toBe(l.schedArr);
    expect(etaFor(l, [ob('11111', 100, 25)], T0 + 100 * M)).toBe(l.schedArr + 25 * M);
    const growing = [ob('11111', 120, 10), ob('11111', 150, 30), ob('11111', 180, 50)];
    expect(etaFor(l, growing, T0 + 180 * M)!).toBeGreaterThan(l.schedArr + 50 * M);
    expect(etaFor(l, [ob('11111', 460, 5, { arrivedAt: T0 + 455 * M })], T0 + 460 * M)).toBe(T0 + 455 * M);
    expect(etaFor(l, [ob('11111', 100, 0, { cancelled: true })], T0 + 100 * M)).toBeUndefined();
    expect(etaFor({ ...l, cancelled: true }, [], T0)).toBeUndefined();
  });
  it('offline GPS: on time midway gives the scheduled arrival; speed is used when known', () => {
    const f = 0.5; // halfway NDLS -> CNB, on time at scheduled minute 165
    const lat = 28.643 + (26.454 - 28.643) * f, lon = 77.219 + (80.351 - 77.219) * f;
    const now = T0 + 165 * M;
    const sched = etaFromGps(stops, lat, lon, undefined, now)!;
    expect(Math.abs(sched.etaAt - (T0 + 450 * M)) / M).toBeLessThanOrEqual(2);
    expect(etaFromGps(stops, lat, lon, 2, now)!.etaAt).toBe(sched.etaAt); // at a halt: timetable pace
    const fast = etaFromGps(stops, lat, lon, 100, now)!;
    expect(fast.etaAt).toBeCloseTo(now + (fast.remainingKm / 100) * 3_600_000, -2);
    expect(fast.remainingKm).toBeGreaterThan(200);
    expect(etaFromGps(stops, lat, lon, undefined, now, 'CNB')!.remainingKm).toBeLessThan(fast.remainingKm);
    expect(etaFromGps(stops, 30, 70, 80, now)).toBeNull(); // off route
    expect(etaFromGps(stops, lat, lon, 80, now, 'XXX')).toBeNull(); // unknown station
  });
  it('property: GPS ETA is never before now and moves earlier as the train moves on', () => {
    fc.assert(fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.option(fc.integer({ min: 0, max: 200 })), (a, b, speed) => {
      const at = (f: number) => { const seg = f < 0.5 ? 0 : 1, t = f < 0.5 ? f * 2 : (f - 0.5) * 2; const s = stops[seg], e = stops[seg + 1]; return [s.lat + (e.lat - s.lat) * t, s.lon + (e.lon - s.lon) * t] as const; };
      const now = T0 + 100 * M;
      const ea = etaFromGps(stops, ...at(Math.min(a, b)), speed, now)!, eb = etaFromGps(stops, ...at(Math.max(a, b)), speed, now)!;
      expect(ea.etaAt).toBeGreaterThanOrEqual(now);
      expect(eb.remainingKm).toBeLessThanOrEqual(ea.remainingKm + 1e-6);
      if (speed !== null && speed >= 5) expect(eb.etaAt).toBeLessThanOrEqual(ea.etaAt + 1);
    }), { numRuns: 500 });
  });
});

describe('arrival alerts', () => {
  it('fires 20 then 10 once each at each station (on time, checked every minute)', () => {
    const { out } = run((_, c) => (c === 'LKO' ? 450 : 1000), range(300, 1010));
    expect(out).toEqual(['LKO:20@430', 'LKO:10@440', 'DBG:20@980', 'DBG:10@990']);
  });
  it('late start fires only the nearest threshold', () => {
    expect(run(() => 450, range(443, 460)).out.filter((x) => x.startsWith('LKO'))).toEqual(['LKO:10@443']);
    expect(run(() => 450, range(435, 460)).out.filter((x) => x.startsWith('LKO'))).toEqual(['LKO:20@435', 'LKO:10@440']);
    expect(run(() => 450, range(450, 470)).out.filter((x) => x.startsWith('LKO'))).toEqual([]); // already there
    // a coarse check (every 15 min) that lands once inside the window sends that one alert
    expect(run(() => 450, range(300, 480, 15)).out.filter((x) => x.startsWith('LKO'))).toEqual(['LKO:20@435']);
  });
  it('minutes in the text are the real minutes left', () => {
    const targets = arrivalTargets(trip(), (c) => names[c]);
    const r = arrivalStep(emptyArrivalState(), targets, [T0 + 450 * M, undefined], T0 + 443 * M);
    expect(r.alerts[0]).toMatchObject({ code: 'LKO', threshold: 10, minutes: 7, final: false, name: 'Lucknow' });
  });
  it('jitter around a threshold does not repeat it', () => {
    const jitter = [21, 19, 21, 20, 19.4, 22, 18, 20.6, 12, 9, 11, 10.4, 8, 11, 9];
    const { out } = run((m, c) => (c === 'LKO' ? m + jitter[m] : 9999), range(0, jitter.length - 1));
    expect(out).toEqual(['LKO:20@1', 'LKO:10@9']);
  });
  it('re-arms only when the ETA moves back out beyond 35 minutes', () => {
    // fired at 20, train stops: ETA goes to 30 min away (no re-arm), then 40 (re-arm), then comes back
    const away = [25, 20, 30, 28, 20, 10, 40, 30, 20, 10];
    const { out } = run((m, c) => (c === 'LKO' ? m + away[m] : 9999), range(0, away.length - 1));
    expect(out).toEqual(['LKO:20@1', 'LKO:10@5', 'LKO:20@8', 'LKO:10@9']);
    expect(REARM_BEYOND_MIN).toBe(35);
  });
  it('multiple stations are independent', () => {
    // both stations' ETAs cross their thresholds at different times, interleaved
    const { out, state } = run((m, c) => (c === 'LKO' ? 30 : 35), range(0, 30));
    expect(out).toEqual(['LKO:20@10', 'DBG:20@15', 'LKO:10@20', 'DBG:10@25']);
    expect(state.fired).toEqual({ '11111>LKO': [20, 10], '22222>DBG': [20, 10] });
    // a state that already fired one station does not silence the other
    const pre: ArrivalState = { fired: { '11111>LKO': [20, 10] } };
    expect(run((m, c) => (c === 'LKO' ? 30 : 35), range(0, 30), pre).out).toEqual(['DBG:20@15', 'DBG:10@25']);
  });
  it('property: an alert only fires inside its window and never twice without a re-arm', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.double({ min: -10, max: 60, noNaN: true }), fc.double({ min: -10, max: 60, noNaN: true })), { minLength: 1, maxLength: 120 }), (rows) => {
      const targets = arrivalTargets(trip());
      let st = emptyArrivalState();
      const armed: Record<string, Set<number>> = {};
      rows.forEach(([a, b], i) => {
        const now = T0 + i * M;
        const away = [a, b];
        const r = arrivalStep(st, targets, away.map((x) => now + x * M), now);
        st = r.state;
        targets.forEach((t, k) => { if (away[k] > REARM_BEYOND_MIN) armed[t.key] = new Set(); });
        for (const al of r.alerts) {
          const m = away[targets.findIndex((t) => t.key === al.key)];
          expect(m).toBeGreaterThanOrEqual(0.5);
          expect(m).toBeLessThanOrEqual(al.threshold + 0.5);
          expect(ARRIVAL_THRESHOLDS).toContain(al.threshold);
          const sent = (armed[al.key] ??= new Set());
          expect(sent.has(al.threshold)).toBe(false);
          for (const x of ARRIVAL_THRESHOLDS) if (x >= al.threshold) sent.add(x);
        }
      });
    }), { numRuns: 1000 });
  });
  it('property: a steadily approaching train gets exactly one 20 and one 10, whatever the check interval', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 5 }), fc.integer({ min: 0, max: 4 }), (every, offset) => {
      const { out } = run((_, c) => (c === 'LKO' ? 450 : 99999), range(380 + offset, 460, every));
      expect(out.map((x) => x.split('@')[0])).toEqual(['LKO:20', 'LKO:10']);
    }));
  });
});

describe('arrival text and helpers', () => {
  it('English and Hindi, change station and final destination', () => {
    expect(arrivalText({ name: 'Lucknow', minutes: 20, final: false })).toBe('Lucknow in about 20 min. Get ready to get down.');
    expect(arrivalText({ name: 'Darbhanga', minutes: 10, final: true })).toBe('You reach Darbhanga in about 10 min.');
    expect(arrivalText({ name: 'Lucknow', minutes: 20, final: false }, 'hi')).toBe('Lucknow लगभग 20 मिनट में आएगा। उतरने की तैयारी करें।');
    expect(arrivalText({ name: 'Darbhanga', minutes: 10, final: true }, 'hi')).toBe('आप लगभग 10 मिनट में Darbhanga पहुँचेंगे।');
    const line = arrivalLine({ name: 'Lucknow', minutes: 20, final: false, link: 'https://x/t/abc' }).split('\n');
    expect(line).toEqual(['🚉 Lucknow · 20 min', 'Lucknow in about 20 min. Get ready to get down.', 'https://x/t/abc']);
  });
  it('as a trip alert, and the phone can rebuild the fired marks from those alerts', () => {
    const targets = arrivalTargets(trip(), (c) => names[c]);
    const r = arrivalStep(emptyArrivalState(), targets, [T0 + 450 * M, T0 + 1000 * M], T0 + 443 * M);
    const al = arrivalAlert(r.alerts[0], 'amber', 'en');
    expect(al).toMatchObject({ kind: 'arrival', at: 'LKO', from: 'amber', to: 'amber', reason: 'Lucknow in about 7 min. Get ready to get down.' });
    expect(arrivalStateFromAlerts([al, { kind: 'worse' }])).toEqual(r.state);
    // the rebuilt state does not fire LKO again
    expect(arrivalStep(arrivalStateFromAlerts([al]), targets, [T0 + 450 * M, T0 + 1000 * M], T0 + 445 * M).alerts).toEqual([]);
  });
  it('plan, upcoming list and next due', () => {
    const { targets, etas } = planArrivals(trip(), [ob('11111', 400, 30)], T0 + 400 * M, [], (c) => names[c]);
    expect(etas).toEqual([T0 + 480 * M, T0 + 1000 * M]);
    expect(upcomingArrivals(targets, etas, T0 + 400 * M)).toEqual([
      { code: 'LKO', name: 'Lucknow', etaAt: T0 + 480 * M, minutesAway: 80, final: false },
      { code: 'DBG', name: 'Darbhanga JN', etaAt: T0 + 1000 * M, minutesAway: 600, final: true },
    ]);
    expect(upcomingArrivals(targets, etas, T0 + 500 * M).map((a) => a.code)).toEqual(['DBG']);
    expect(nextArrivalDue(emptyArrivalState(), targets, etas, T0 + 400 * M)).toBe(T0 + 480 * M);
    expect(nextArrivalDue({ fired: { '11111>LKO': [20, 10] } }, targets, etas, T0 + 400 * M)).toBe(T0 + 1000 * M);
  });
});
