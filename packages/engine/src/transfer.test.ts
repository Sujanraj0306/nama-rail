import { describe, expect, it } from 'vitest';
import { BIG_JUNCTIONS, defaultTransfer, evaluateTrip, Leg, Stop, tick, emptyState, Trip } from './index';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 24, 1, 15); // 24 Dec 2026, 06:45 IST
const st = (code: string, name: string, lat: number, lon: number, arr?: number, dep?: number): Stop => ({ code, name, lat, lon, arr, dep });

describe('change time rules, all India', () => {
  it('busy stations in every zone get 30 min, quiet ones 15', () => {
    for (const c of ['MAS', 'MS', 'TBM', 'SBC', 'YPR', 'SMVB', 'SC', 'HYB', 'KCG', 'BZA', 'VSKP', 'TVC', 'ERS', 'CBE', 'MDU', 'TPJ', 'MAQ', 'CSMT', 'LTT', 'BCT',
      'MMCT', 'DR', 'BDTS', 'PUNE', 'NGP', 'BPL', 'ADI', 'BRC', 'ST', 'JP', 'JU', 'HWH', 'SDAH', 'KOAA', 'BBS', 'GHY', 'RNC', 'R',
      'NDLS', 'DLI', 'ANVT', 'NZM', 'LKO', 'LJN', 'CNB', 'PRYJ', 'DDU', 'MFP', 'PNBE', 'GKP', 'BSB', 'MGS', 'ALD']) {
      expect(BIG_JUNCTIONS.has(c), c).toBe(true);
      expect(defaultTransfer(c, c), c).toBe(30);
    }
    expect(BIG_JUNCTIONS.has('RKMP')).toBe(true); // current code of a 2016 junction (HBJ)
    expect(defaultTransfer('SDN', 'SDN')).toBe(15); // Sholavandan
    expect(defaultTransfer('CSTM', 'CSMT')).toBe(30); // old and new code: same station
  });
  it('another station of the same city: cross-town time', () => {
    expect(defaultTransfer('MS', 'MAS')).toBe(75);
    expect(defaultTransfer('LKO', 'LJN')).toBe(75);
    expect(defaultTransfer('CSMT', 'LTT')).toBe(120);
    expect(defaultTransfer('HWH', 'SDAH')).toBe(90);
    expect(defaultTransfer('NZM', 'ANVT')).toBe(90);
  });
  it('different cities: impossible (null), never a made-up 75 min', () => {
    expect(defaultTransfer('MS', 'SBC')).toBeNull();
    expect(defaultTransfer('CNB', 'LKO')).toBeNull();
    const far = (c: string) => ({ AAA: { lat: 20, lon: 80 }, BBB: { lat: 21, lon: 80 }, CCC: { lat: 20.05, lon: 80 } } as Record<string, { lat: number; lon: number }>)[c];
    expect(defaultTransfer('AAA', 'BBB', far)).toBeNull();
    expect(defaultTransfer('AAA', 'CCC', far)).toBe(75); // 5.6 km: one town
    expect(defaultTransfer('AAA', 'QQQ')).toBe(75); // no positions at all: cannot tell, the cross-town allowance
  });
});

describe('impossible connection', () => {
  // Vaigai Express Madurai -> Chennai Egmore, then a ticket from KSR Bengaluru
  const a: Leg = { id: 'a', trainNo: '12636', from: 'MDU', to: 'MS', schedDep: T0, schedArr: T0 + 450 * M,
    stops: [st('MDU', 'Madurai Jn', 9.9199, 78.1103, undefined, T0), st('MS', 'Chennai Egmore', 13.0777, 80.2602, T0 + 450 * M)] };
  const b: Leg = { id: 'b', trainNo: '12027', from: 'SBC', to: 'MYS', schedDep: T0 + 600 * M, schedArr: T0 + 750 * M,
    stops: [st('SBC', 'KSR Bengaluru', 12.9776, 77.5681, undefined, T0 + 600 * M), st('MYS', 'Mysuru Jn', 12.3189, 76.646, T0 + 750 * M)] };
  const trip: Trip = { id: 'x', legs: [a, b] };

  it('is red with a plain reason, flagged, and only finite numbers', () => {
    const c = evaluateTrip(trip, [], T0 - 60 * M).connections[0];
    expect(c).toMatchObject({ level: 'red', alertLevel: 'red', impossible: true, uncertain: false });
    expect(c.reason).toBe('Train 12636 ends at Chennai Egmore but train 12027 starts at KSR Bengaluru: different cities. This change is not possible; check the tickets.');
    for (const k of ['marginMin', 'expectedArr', 'expectedDep', 'projectedDelayMin', 'nextDelayMin'] as const) expect(Number.isFinite(c[k]), k).toBe(true);
    expect(JSON.stringify({ ...c, dataAgeMin: 0 })).not.toMatch(/null|NaN|Infinity/);
  });
  it('alerts once, at the first check', () => {
    const r1 = tick(trip, [], T0 - 60 * M, emptyState());
    expect(r1.alerts.map((x) => x.to)).toEqual(['red']);
    const r2 = tick(trip, [], T0, r1.state);
    expect(r2.alerts).toEqual([]);
  });
  it('names come from the options when given', () => {
    const bare = { id: 'y', legs: [{ ...a, stops: undefined }, { ...b, stops: undefined }] };
    const c = evaluateTrip(bare, [], T0, { stationName: (x) => ({ MS: 'Chennai Egmore', SBC: 'KSR Bengaluru (Bangalore City)' } as Record<string, string>)[x] }).connections[0];
    expect(c.impossible).toBe(true);
    expect(c.reason).toMatch(/^Train 12636 ends at Chennai Egmore but train 12027 starts at KSR Bengaluru \(Bangalore City\): different cities/);
  });
  it('a normal connection has no impossible flag', () => {
    const ok: Trip = { id: 'z', legs: [a, { ...b, from: 'MAS', stops: undefined }] };
    const c = evaluateTrip(ok, [], T0).connections[0];
    expect(c.impossible).toBeUndefined();
    expect(Math.round((c.expectedDep - c.expectedArr) / M) - c.marginMin).toBe(75); // Chennai Egmore -> Chennai Central
  });
});
