import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
const calls: { fn: string; args: string[] }[] = [];
let answer: (fn: string, args: string[]) => any = () => null;
vi.mock('./railkit', () => ({ call: async (fn: string, args: string[]) => { calls.push({ fn, args }); return answer(fn, args); } }));
import { store } from './testing/memdb';
import { BIG_JUNCTIONS, defaultTransfer } from '@nama/engine';
import { station, stationAsync } from './rail';
import { searchStationsAll } from './search';

describe('stations across India', () => {
  beforeEach(() => { store.clear(); calls.length = 0; answer = () => null; });

  it('busy junctions are spread across India, not one region', () => {
    for (const c of ['NDLS', 'HWH', 'MAS', 'SBC', 'SC', 'BZA', 'CSTM', 'CSMT', 'ADI', 'PUNE', 'NGP', 'GHY', 'ERS', 'TVC', 'BBS', 'PRYJ', 'DDU']) expect(BIG_JUNCTIONS.has(c), c).toBe(true);
    expect(BIG_JUNCTIONS.size).toBeGreaterThan(150);
    expect(defaultTransfer('MAS', 'MAS')).toBe(30);
    expect(defaultTransfer('SBC', 'SBC')).toBe(30);
  });

  it('renamed stations keep their place and show the current name', () => {
    expect(station('PRYJ')?.name).toBe('PRAYAGRAJ JN');
    expect(station('RKMP')?.name).toBe('RANI KAMLAPATI');
    expect(station('PRYJ')?.lat).toBeCloseTo(station('ALD')!.lat, 3);
  });

  it('a station missing from the bundled list is looked up once in RailKit, then remembered', async () => {
    answer = (fn) => (fn === 'stationByCode' ? { ok: true, at: 1, cached: false, data: { code: 'ZZNEW', name: 'NEW HALT', lat: 12.9, lon: 77.6 } } : null);
    expect(station('ZZNEW')).toBeUndefined();
    const s = await stationAsync('ZZNEW');
    expect(s).toEqual({ code: 'ZZNEW', name: 'NEW HALT', lat: 12.9, lon: 77.6 });
    expect(station('ZZNEW')?.name).toBe('NEW HALT');
    expect(store.get('STATION#ZZNEW|META')?.name).toBe('NEW HALT');
    await stationAsync('ZZNEW');
    expect(calls.filter((c) => c.fn === 'stationByCode').length).toBe(1);
  });

  it('bad codes and unknown answers never throw', async () => {
    expect(await stationAsync('x y')).toBeUndefined();
    expect(await stationAsync('QQQQQ')).toBeUndefined();
  });

  it('RailKit budget: codes that cannot be stations are never looked up; an unknown code is asked once a week; lookups have a daily share', async () => {
    answer = (fn) => (fn === 'stationByCode' ? { ok: false, reason: 'api', at: 1, error: 'not found' } : null);
    for (const c of ['QX1', 'Q-X', 'TOOLONG', '']) expect(await stationAsync(c)).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(await stationAsync('QXYZ')).toBeUndefined();
    expect(await stationAsync('qxyz')).toBeUndefined();
    expect(calls).toHaveLength(1); // remembered as unknown
    expect(store.get('STATION#QXYZ|META')?.missing).toBe(true);
    store.set(`RAILKIT|S#${new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)}`, { pk: 'RAILKIT', sk: 'S#x', n: 200 });
    expect(await stationAsync('QABC')).toBeUndefined();
    expect(calls).toHaveLength(1); // today's share is used up: no call
    const { search } = await import('./search');
    await expect(search({ from: 'QDEF', to: 'QGHI', date: 'not a date' })).rejects.toThrow(/Date must look like/);
    expect(calls).toHaveLength(1); // a bad search never costs a lookup
  });

  it('the picker asks RailKit only when the bundled list has few matches', async () => {
    answer = (fn) => (fn === 'stationsByName' ? { ok: true, at: 1, cached: false, data: { stations: [{ code: 'ZZQH', name: 'ZZQ NEW HALT', lat: 26.85, lon: 81.0 }] } } : null);
    const many = await searchStationsAll('chennai');
    expect(many.length).toBeGreaterThanOrEqual(3);
    expect(calls.length).toBe(0);
    const few = await searchStationsAll('zzq new');
    expect(few.map((s) => s.code)).toContain('ZZQH');
    expect(station('ZZQH')?.name).toBe('ZZQ NEW HALT');
  });
});
