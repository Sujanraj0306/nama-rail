import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
const sdk = vi.hoisted(() => ({ configure: vi.fn(), getTrainHistory: vi.fn(), getTrainInfo: vi.fn() }));
vi.mock('railkit', () => sdk);

const { runDelay, reliabilityOf, pastRunDates, trainRuns } = await import('./rail');
const { fillReliability, view } = await import('./trips');
const fx = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${f}`, import.meta.url), 'utf8'));
const M = 60_000, H = 3_600_000, DAY = 86_400_000;
const IST = (s: string) => Date.parse(s + '+05:30');

describe('one completed run (real getTrainHistory answer, 12637 on 18 Dec)', () => {
  const d = fx('history-12637.scale.json').data;
  it('arrival delay at the get-down station, early counts as 0', () => {
    expect(runDelay(d, 'DG')).toEqual({ at: 'DG', delayMin: 8 }); // 03:52 due, 04:00 actual
    expect(runDelay(d, 'KQN')).toEqual({ at: 'KQN', delayMin: 13 });
    expect(runDelay(d, 'MDU')).toEqual({ at: 'MDU', delayMin: 0 }); // 29 min early: on time
  });
  it('a station the run does not have falls back to the destination; a run not there yet gives nothing', () => {
    expect(runDelay(d, 'NDLS')).toEqual({ at: 'MDU', delayMin: 0 });
    const open = { ...d, stations: d.stations.map((s: any) => (s.stationCode === 'MDU' ? { ...s, arrival: { scheduled: s.arrival.scheduled, actual: '-' } } : s)) };
    expect(runDelay(open, 'MDU')).toBeUndefined();
    expect(runDelay({ stations: [] })).toBeUndefined();
  });
});

describe('reliability from runs', () => {
  it('on time = arrival 15 min late at most; never a percentage from under 3 runs', () => {
    expect(reliabilityOf([0, 10, 15, 16, 40], 'LKO')).toEqual({ runs: 5, onTimePct: 60, avgDelayMin: 16, at: 'LKO', last: [0, 10, 15, 16, 40] });
    expect(reliabilityOf([0, 5], 'LKO')).toBeNull();
    expect(reliabilityOf([], 'LKO')).toBeNull();
  });
  it('dates: only runs that surely reached the station, only running days, at most 10', () => {
    const now = IST('2026-12-19T12:00:00');
    // due at 05:25 the next morning (offset 29 h 25 min): yesterday's run is not done until 08:25 today + slack
    const daily = pastRunDates(now, 29 * 60 + 25);
    expect(daily[0]).toBe('2026-12-18');
    expect(daily).toHaveLength(10);
    expect(pastRunDates(IST('2026-12-19T07:00:00'), 29 * 60 + 25)[0]).toBe('2026-12-17');
    // runs Mondays and Thursdays only (Mon..Sun): 19 Dec 2026 is a Saturday
    const twice = pastRunDates(now, 600, '1001000');
    expect(twice.slice(0, 3)).toEqual(['2026-12-17', '2026-12-14', '2026-12-10']);
    expect(twice.length).toBeLessThanOrEqual(10);
    expect(twice.every((x) => [1, 4].includes(new Date(x + 'T00:00:00Z').getUTCDay()))).toBe(true);
  });
});

describe('trainRuns through the RailKit door', () => {
  beforeEach(() => { store.clear(); sdk.getTrainHistory.mockReset(); process.env.RAPIDAPI_KEY = 'test-key'; });
  const run = (ymd: string, late: number) => {
    const [y, m, d] = ymd.split('-');
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
    const mm = String(late % 60).padStart(2, '0'), hh = String(10 + Math.floor(late / 60)).padStart(2, '0');
    return { success: true, data: { journeyDate: `${d}-${m}-${y}`, destinationStationCode: 'LKO', stations: [{ stationCode: 'LKO', arrival: { scheduled: `10:00 ${d}-${mon}`, actual: `${hh}:${mm} ${d}-${mon}` } }] } };
  };
  it('10 dates asked once; completed runs cached; "no run" answers skipped and cached 12 h', async () => {
    const now = IST('2026-12-19T20:00:00');
    sdk.getTrainHistory.mockImplementation(async (_no: string, dmy: string) => {
      const [d, m, y] = dmy.split('-'); const ymd = `${y}-${m}-${d}`;
      if (ymd === '2026-12-15') return { success: false, error: 'Train history not found', statusCode: 404 };
      return run(ymd, ymd === '2026-12-19' ? 45 : 5); // today's run arrived at 10:45, done by 20:00
    });
    const a = await trainRuns('12345', { at: 'LKO', arrOffsetMin: 600, now });
    expect(sdk.getTrainHistory).toHaveBeenCalledTimes(10);
    expect(a.transient).toBe(false);
    expect(a.reliability).toMatchObject({ runs: 9, onTimePct: 89, at: 'LKO' });
    expect(a.reliability!.last[0]).toBe(45); // newest first
    // asked again: every answer comes from the cache, the missing date included
    await trainRuns('12345', { at: 'LKO', arrOffsetMin: 600, now: now + H });
    expect(sdk.getTrainHistory).toHaveBeenCalledTimes(10);
  });
  it('quota, rate-limit, server or unknown failures are transient, stop the rest and are not cached as "no run"', async () => {
    const now = IST('2026-12-19T20:00:00');
    for (const bad of [
      { success: false, error: 'You have exceeded the MONTHLY quota for Requests on your current plan', statusCode: 429 },
      { success: false, error: 'Internal server error', statusCode: 500 },
      { success: false, error: 'socket hang up' },
    ]) {
      store.clear(); sdk.getTrainHistory.mockReset(); (await import('./railkit')).resetPause();
      sdk.getTrainHistory.mockResolvedValue(bad);
      const r = await trainRuns('12345', { at: 'LKO', arrOffsetMin: 600, now });
      expect(r).toMatchObject({ reliability: null, transient: true });
      expect(sdk.getTrainHistory).toHaveBeenCalledTimes(1); // one date after another: the first failure stops the rest
      // not cached as "no run" (12 h): at most the 10-minute cache of any failure
      const rows = [...store.values()].filter((x) => String(x.pk).startsWith('RKCACHE#getTrainHistory'));
      for (const x of rows) expect(x.exp - x.at).toBeLessThanOrEqual(600_000);
    }
    store.delete('RAILKIT|OFF'); (await import('./railkit')).resetPause();
  });
  it('no key: nothing asked, transient (tried again later)', async () => {
    delete process.env.RAPIDAPI_KEY;
    const r = await trainRuns('12345', { at: 'LKO', arrOffsetMin: 600, now: IST('2026-12-19T20:00:00') });
    expect(r).toMatchObject({ reliability: null, transient: true });
    expect(sdk.getTrainHistory).not.toHaveBeenCalled();
  });
});

const trip = (now: number, extra: any = {}) => ({
  pk: 'TRIP#tok', sk: 'META', token: 'tok', code: 'NR-ABCD', createdAt: now - H, lang: 'en', alerts: [], state: {} as any, trackingFrom: now + 10 * H,
  legs: [{ id: 'L1', trainNo: '12345', from: 'NDLS', to: 'LKO', schedDep: now + 12 * H, schedArr: now + 20 * H, runDate: '2026-12-20', stops: [] }],
  ...extra,
}) as any;

describe('fillReliability on a trip (tick only)', () => {
  beforeEach(() => { store.clear(); sdk.getTrainHistory.mockReset(); sdk.getTrainInfo.mockReset(); process.env.RAPIDAPI_KEY = 'test-key'; });
  it('once per leg; a train with too few runs is not asked again; never for the demo', async () => {
    const now = IST('2026-12-19T20:00:00');
    sdk.getTrainInfo.mockResolvedValue({ success: false, error: 'not found', statusCode: 404 });
    sdk.getTrainHistory.mockResolvedValue({ success: false, error: 'not found', statusCode: 404 });
    const t = trip(now);
    expect(await fillReliability(t, now)).toBe(true);
    expect(t.legs[0].reliability).toBeUndefined();
    expect(t.legs[0].reliabilityDone).toBe(true);
    const calls = sdk.getTrainHistory.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(10);
    expect(await fillReliability(t, now + 13 * H)).toBe(false);
    expect(sdk.getTrainHistory.mock.calls.length).toBe(calls);
    expect(await fillReliability(trip(now, { demo: { t0: 0, createdAt: 0 } }), now)).toBe(false);
  });
  it('found: kept on the leg and in the view', async () => {
    const now = IST('2026-12-19T20:00:00');
    sdk.getTrainInfo.mockResolvedValue({ success: true, data: { trainInfo: { running_days: '1111111' }, route: [] } });
    sdk.getTrainHistory.mockImplementation(async (_no: string, dmy: string) => {
      const [d, m] = dmy.split('-');
      const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
      return { success: true, data: { journeyDate: dmy, destinationStationCode: 'LKO', stations: [{ stationCode: 'LKO', arrival: { scheduled: `10:00 ${d}-${mon}`, actual: `10:20 ${d}-${mon}` } }] } };
    });
    const t = trip(now);
    t.legs[0].schedArr = IST('2026-12-21T10:00:00'); // due the morning after the run starts
    expect(await fillReliability(t, now)).toBe(true);
    expect(t.legs[0].reliability).toMatchObject({ runs: 10, onTimePct: 0, avgDelayMin: 20, at: 'LKO' });
    const v = view(t, { obs: [], now, result: { level: 'green', connections: [] } } as any);
    expect(v.legs[0].reliability).toMatchObject({ runs: 10, onTimePct: 0 });
    expect(await fillReliability(t, now + DAY)).toBe(false); // known: never asked again
    void M;
  });
});
