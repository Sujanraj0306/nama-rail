import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { aggregate, delayFromGps, emptyState, estimateProgress, extractPnrs, levelForMargin, LEVELS, Observation, rank, step, tick, Trip } from './index';

const T0 = Date.UTC(2026, 11, 24, 17, 0); // 22:30 IST
const M = 60_000;
const trip = (): Trip => ({
  id: 't', legs: [
    { id: 'a', trainNo: '11111', from: 'NDLS', to: 'LKO', schedDep: T0, schedArr: T0 + 450 * M },
    { id: 'b', trainNo: '22222', from: 'LKO', to: 'DBG', schedDep: T0 + 600 * M, schedArr: T0 + 1000 * M },
  ],
});
const ob = (trainNo: string, minAfterT0: number, delayMin: number, extra: Partial<Observation> = {}): Observation => ({ trainNo, at: T0 + minAfterT0 * M, delayMin, source: 'feed', ...extra });

describe('levels', () => {
  it('boundaries', () => {
    expect(levelForMargin(61)).toBe('green');
    expect(levelForMargin(60)).toBe('amber');
    expect(levelForMargin(20)).toBe('amber');
    expect(levelForMargin(19)).toBe('orange');
    expect(levelForMargin(0)).toBe('orange');
    expect(levelForMargin(-1)).toBe('red');
  });
});

describe('connection', () => {
  it('on time is green (150 min buffer minus 30 transfer)', () => {
    const r = tick(trip(), [ob('11111', 10, 0)], T0 + 10 * M, emptyState());
    expect(r.result.connections[0].marginMin).toBe(120);
    expect(r.result.level).toBe('green');
    expect(r.alerts).toHaveLength(0);
  });
  it('no reading yet is not "on time": the reason says the times are from the timetable', () => {
    const r = tick(trip(), [], T0 - 60 * M, emptyState());
    expect(r.result.connections[0].reason).toBe('No live report for train 11111 yet; times are from the timetable.');
    expect(tick(trip(), [ob('11111', 10, 0)], T0 + 10 * M, emptyState()).result.connections[0].reason).toBe('Train 11111 is on time.');
  });
  it('trains that end and start far apart do not connect: red, whatever the times', () => {
    const t = trip();
    t.legs[0].stops = [{ code: 'LKO', name: 'Lucknow', lat: 26.83, lon: 80.92 }];
    t.legs[1] = { ...t.legs[1], from: 'NDLS', stops: [{ code: 'NDLS', name: 'New Delhi', lat: 28.64, lon: 77.22 }] };
    const c = tick(t, [ob('11111', 10, 0)], T0 + 10 * M, emptyState()).result.connections[0];
    expect(c.level).toBe('red');
    expect(c.reason).toMatch(/different cities. This change is not possible/);
    t.legs[1] = { ...t.legs[1], from: 'LJN', stops: [{ code: 'LJN', name: 'Lucknow Jn', lat: 26.86, lon: 80.94 }] }; // same city: the cross-town time applies
    expect(tick(t, [ob('11111', 10, 0)], T0 + 10 * M, emptyState()).result.connections[0].level).toBe('green');
  });
  it('late second train eases the level', () => {
    const o = [ob('11111', 300, 110), ob('22222', 300, 0)];
    expect(tick(trip(), o, T0 + 300 * M, emptyState()).result.level).toBe('orange');
    o.push(ob('22222', 301, 30));
    expect(tick(trip(), o, T0 + 301 * M, emptyState()).result.level).toBe('amber');
  });
  it('cancelled train is red', () => {
    expect(tick(trip(), [ob('22222', 5, 0, { cancelled: true })], T0 + 5 * M, emptyState()).result.level).toBe('red');
  });
  it('stale data while running is at least amber and uncertain', () => {
    const r = tick(trip(), [ob('11111', 10, 0)], T0 + 100 * M, emptyState()).result.connections[0];
    expect(r.uncertain).toBe(true);
    expect(r.level).toBe('amber');
  });
  it('growing delay is projected forward', () => {
    const o = [ob('11111', 120, 10), ob('11111', 150, 30), ob('11111', 180, 50)];
    const r = tick(trip(), o, T0 + 180 * M, emptyState()).result.connections[0];
    expect(r.projectedDelayMin).toBeGreaterThan(50);
  });
  it('later connections depend on plan B once one breaks', () => {
    const t = trip();
    t.legs.push({ id: 'c', trainNo: '33333', from: 'DBG', to: 'XYZ', schedDep: T0 + 1100 * M, schedArr: T0 + 1200 * M });
    const r = tick(t, [ob('11111', 300, 200)], T0 + 300 * M, emptyState()).result;
    expect(r.connections[0].level).toBe('red');
    expect(r.connections[1].dependsOnPlanB).toBe(true);
  });
});

describe('alerts', () => {
  it('worse alerts at once, better needs two checks', () => {
    let s = { level: 'green' as const } as any;
    let d = step(s, 'orange'); expect(d.alert?.to).toBe('orange'); s = d.state;
    d = step(s, 'amber'); expect(d.alert).toBeUndefined(); s = d.state;
    d = step(s, 'amber'); expect(d.alert?.to).toBe('amber');
  });
  it('property: never alerts when unchanged, never twice for one change, level always valid', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom(...LEVELS), { minLength: 1, maxLength: 200 }), (seq) => {
      let s: any = { level: null };
      let prev: string | null = null;
      for (const l of seq) {
        const d = step(s, l);
        if (d.alert) {
          expect(d.alert.to).not.toBe(prev);
          expect(d.state.level).toBe(d.alert.to);
          if (d.alert.kind === 'worse') expect(prev === null || rank(d.alert.to) > rank(prev as any)).toBe(true);
        } else expect(d.state.level).toBe(prev ?? d.state.level);
        expect(LEVELS).toContain(d.state.level);
        prev = d.state.level; s = d.state;
      }
    }), { numRuns: 2000 });
  });
  it('property: random delays never crash and margins are finite', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 900 }), fc.integer({ min: -30, max: 900 }), fc.boolean()), { maxLength: 60 }), (rows) => {
      const o = rows.map(([t, d, which]) => ob(which ? '11111' : '22222', t, d));
      let st = emptyState();
      for (let m = 0; m <= 900; m += 5) {
        const r = tick(trip(), o, T0 + m * M, st); st = r.state;
        for (const c of r.result.connections) expect(Number.isFinite(c.marginMin)).toBe(true);
      }
    }), { numRuns: 300 });
  });
});

const stops = [
  { code: 'NDLS', name: 'New Delhi', lat: 28.6430, lon: 77.2190, dep: T0 },
  { code: 'CNB', name: 'Kanpur', lat: 26.4540, lon: 80.3510, arr: T0 + 330 * M, dep: T0 + 335 * M },
  { code: 'LKO', name: 'Lucknow', lat: 26.8320, lon: 80.9230, arr: T0 + 450 * M },
];

describe('geo', () => {
  it('gps on route gives delay; far point rejected', () => {
    const mid = { lat: (28.643 + 26.454) / 2, lon: (77.219 + 80.351) / 2 };
    const r = delayFromGps(stops, mid.lat, mid.lon, T0 + 225 * M)!;
    expect(Math.abs(r.delayMin - 60)).toBeLessThanOrEqual(2);
    expect(delayFromGps(stops, 30, 70, T0)).toBeNull();
  });
  it('estimate progresses with time and respects delay', () => {
    expect(estimateProgress(stops, 0, T0 + 100 * M)).toBeLessThan(estimateProgress(stops, 0, T0 + 200 * M));
    expect(estimateProgress(stops, 60, T0 + 200 * M)).toBeLessThan(estimateProgress(stops, 0, T0 + 200 * M));
  });
  it('crowd: needs two agreeing, rejects off-route point', () => {
    const now = T0 + 200 * M;
    const p = (device: string, lat: number, lon: number) => ({ device, lat, lon, at: now - M });
    const on = (t: number) => [28.643 + (26.454 - 28.643) * t, 77.219 + (80.351 - 77.219) * t] as const;
    const r = aggregate(stops, [p('a', ...on(0.5)), p('b', ...on(0.505)), p('c', 30.5, 75.0)], now)!;
    expect(r.sharers).toBe(2);
    expect(r.rejected).toContain('c');
    expect(aggregate(stops, [p('a', ...on(0.5))], now)).toBeNull();
  });
});

describe('pnr', () => {
  it('extracts from SMS', () => {
    expect(extractPnrs('PNR:2412345691,TRN:12345,DOJ:24-12-26 and PNR No. 4512345678')).toEqual(['2412345691', '4512345678']);
  });
});
