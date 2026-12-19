import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), liveMapPositions: vi.fn(), trainHistory: vi.fn() }));

const rail = await import('./rail');
const { parseLiveMap, parseDelays } = await import('./rail');
const { fillHistory, refreshPositions, runningRuns, tripPosition } = await import('./trips');
const fx = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${f}`, import.meta.url), 'utf8'));
const M = 60_000, H = 3_600_000;

describe('Live Train Map (real Scale-plan answer)', () => {
  const d = fx('livemap.scale.json').data;
  it('keeps only the runs asked for, by train and start date', () => {
    const got = parseLiveMap(d, new Set(['22503#2026-12-16', '22503#2026-12-17', '99999#2026-12-16']));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ trainNo: '22503', runDate: '2026-12-16', stnCode: 'KMRJ', nextCode: 'SRPU' });
    expect(got[0].lat).toBeCloseTo(25.218, 2);
    expect(got[0].sweepAt).toBe(Date.parse('2026-12-19T08:22:40.765+05:30'));
    expect(got[0].at).toBe(Date.parse('2026-12-19T08:13:36.766+05:30'));
  });
  it('a stale snapshot gives nothing', () => {
    expect(parseLiveMap({ ...d, stale: true }, new Set(['22503#2026-12-16']))).toEqual([]);
  });
});

describe('train delay record (real getTrainDelays answer)', () => {
  it('averages, period and this leg’s stations only', () => {
    const h = parseDelays(fx('delays-12637.scale.json').data, ['MS', 'TPJ', 'MDU'])!;
    expect(h).toMatchObject({ runs: 88, avgDelayMin: 11, avgArrDelayMin: 3, from: '2026-09-19', to: '2026-12-19' });
    expect(Object.keys(h.stations!).sort()).toEqual(['MDU', 'MS', 'TPJ']);
    expect(h.stations!.TPJ).toBe(4);
    expect(parseDelays({ summary: { totalRuns: 0 } })).toBeNull();
  });
});

const trip = (now: number, extra: any = {}) => ({
  pk: 'TRIP#tok', sk: 'META', token: 'tok', code: 'NR-ABCD', createdAt: now - H, lang: 'en', alerts: [], state: {} as any, trackingFrom: now - H,
  legs: [{ id: 'L1', trainNo: '12637', from: 'MS', to: 'MDU', schedDep: now - 2 * H, schedArr: now + 5 * H, runDate: '2026-12-18', stops: [{ code: 'MS', name: 'Chennai Egmore', lat: 13, lon: 80 }] }],
  ...extra,
}) as any;

describe('positions and history on a trip', () => {
  beforeEach(() => { store.clear(); vi.mocked(rail.liveMapPositions).mockReset(); vi.mocked(rail.trainHistory).mockReset(); });

  it('one map call per 5 minutes for all running runs; the view gets a fresh position only', async () => {
    const now = Date.parse('2026-12-19T02:00:00Z');
    const t = trip(now);
    expect(runningRuns(t, now)).toEqual(['12637#2026-12-18']);
    expect(runningRuns({ ...t, demo: { t0: 0, createdAt: 0 } }, now)).toEqual([]);
    vi.mocked(rail.liveMapPositions).mockResolvedValue([{ trainNo: '12637', runDate: '2026-12-18', stnCode: 'TPJ', lat: 10.8, lon: 78.7, nextCode: 'DG', nextLat: 10.36, nextLon: 77.98, at: now - 4 * M, sweepAt: now - M }]);
    expect(await refreshPositions(new Set(runningRuns(t, now)), now)).toBe(1);
    expect(await refreshPositions(new Set(runningRuns(t, now)), now + 2 * M)).toBeNull(); // throttled
    expect(rail.liveMapPositions).toHaveBeenCalledTimes(1);
    expect(await tripPosition(t, now)).toMatchObject({ legId: 'L1', stnCode: 'TPJ', nextCode: 'DG', source: 'live-map' });
    expect(await tripPosition(t, now + 20 * M)).toBeUndefined(); // snapshot over 15 min old
    expect(await tripPosition({ ...t, demo: { t0: 0, createdAt: 0 } }, now)).toBeUndefined();
    expect(await refreshPositions(new Set(), now + 10 * M)).toBeNull(); // nothing running: no call
  });

  it('history once per leg, retried after 12 h when unknown, never for the demo', async () => {
    const now = Date.now();
    vi.mocked(rail.trainHistory).mockResolvedValueOnce(null).mockResolvedValue({ runs: 88, avgDelayMin: 11, from: 'a', to: 'b' });
    const t = trip(now);
    t.legs[0].schedArr = now + 40 * H; // a long run: still ahead 26 h later
    expect(await fillHistory(t, now)).toBe(true);
    expect(t.legs[0].history).toBeUndefined();
    expect(await fillHistory(t, now + H)).toBe(false); // unknown: not asked again within 12 h
    expect(await fillHistory(t, now + 13 * H)).toBe(true);
    expect(t.legs[0].history).toMatchObject({ runs: 88 });
    expect(await fillHistory(t, now + 26 * H)).toBe(false); // known: never asked again
    expect(await fillHistory(trip(now, { demo: { t0: 0, createdAt: 0 } }), now)).toBe(false);
    expect(rail.trainHistory).toHaveBeenCalledTimes(2);
    expect(vi.mocked(rail.trainHistory).mock.calls[0]).toEqual(['12637', ['MS']]);
  });
});
