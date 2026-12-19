import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('./db', () => import('./testing/memdb'));
import { put, store } from './testing/memdb';
vi.mock('./railkit', async (orig) => ({ ...(await orig<typeof import('./railkit')>()), call: vi.fn() }));

const rk = await import('./railkit');
const { routeFromTrack, sliceRoute, loadRoute } = await import('./route');
const { liveFeed } = await import('./rail');
const { fillPaths, refreshFeed, setPath, view, evaluate } = await import('./trips');
const fx = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${f}`, import.meta.url), 'utf8'));
const H = 3_600_000;
const live = fx('live-12637.scale.json').data;

describe('route line from the live status (real trackTrainV2 answer)', () => {
  const r = routeFromTrack(live)!;
  it('keeps every station passed, halts and non-halts, in order, with 4-decimal points', () => {
    expect(r.stns).toHaveLength(live.route.length);
    expect(r.stns.filter((s) => s.halt).map((s) => s.code)).toEqual(['MS', 'TBM', 'CGL', 'MLMR', 'VM', 'VRI', 'SRGM', 'TPJ', 'MPA']);
    expect(r.stns[1]).toMatchObject({ code: 'MSC', name: 'Chetpet', halt: false, i: 1 });
    expect(r.path[0]).toEqual([13.0786, 80.2612]);
    for (const p of r.path) for (const x of p) expect(Math.round(x * 1e4) / 1e4).toBe(x);
    for (const s of r.stns) expect(r.path[s.i]).toBeDefined();
  });
  it('the same point twice in a row is kept once; points with no coordinates are skipped; under 2 points: null', () => {
    const rows = [
      { sequence: 2, stnCode: 'B', isHalt: false, cord: { lat: 10.00001, lon: 77 } },
      { sequence: 1, stnCode: 'A', isHalt: true, cord: { lat: 10, lon: 77 } },
      { sequence: 3, stnCode: 'C', isHalt: true, cord: null },
      { sequence: 4, stnCode: 'D', isHalt: true, cord: { lat: 10.5, lon: 77.5 } },
    ];
    const x = routeFromTrack({ route: rows })!;
    expect(x.path).toEqual([[10, 77], [10.5, 77.5]]);
    expect(x.stns.map((s) => [s.code, s.i])).toEqual([['A', 0], ['B', 0], ['D', 1]]);
    expect(routeFromTrack({ route: rows.slice(0, 2) })).toBeNull();
    expect(routeFromTrack(null)).toBeNull();
    expect(routeFromTrack({ line: x })).toEqual(x); // the trimmed (cached) answer gives the same line
  });
  it('slices to the passenger’s stations, indexes moved to the slice', () => {
    const s = sliceRoute(r, 'CGL', 'TPJ')!;
    expect(s.stns[0]).toMatchObject({ code: 'CGL', i: 0 });
    expect(s.stns[s.stns.length - 1]).toMatchObject({ code: 'TPJ', i: s.path.length - 1 });
    expect(s.stns.length).toBeGreaterThan(5);
    expect(s.stns.some((x) => !x.halt)).toBe(true);
    expect(sliceRoute(r, 'TPJ', 'CGL')).toBeNull(); // wrong way
    expect(sliceRoute(r, 'MS', 'NDLS')).toBeNull();
  });
});

describe('route line kept per train and on the leg', () => {
  beforeEach(() => { store.clear(); vi.mocked(rk.call).mockReset(); });
  const now = Date.parse('2026-12-19T00:30:00+05:30');
  const trip = (extra: any = {}) => ({
    pk: 'TRIP#tok', sk: 'META', token: 'tok', code: 'NR-ABCD', createdAt: now - H, lang: 'en', alerts: [], state: {} as any, trackingFrom: now - 3 * H,
    legs: [{ id: 'L1', trainNo: '12637', from: 'MS', to: 'TPJ', schedDep: now - 3 * H, schedArr: now + 3 * H, runDate: '2026-12-18',
      stops: [{ code: 'MS', name: 'Chennai Egmore', lat: 13.07855, lon: 80.26119, dep: now - 3 * H }, { code: 'TPJ', name: 'Tiruchchirappalli', lat: 10.79, lon: 78.68, arr: now + 3 * H }] }],
    ...extra,
  }) as any;

  it('the live status the tick reads carries the line (no extra call): saved per train and sliced on the leg', async () => {
    vi.mocked(rk.call).mockResolvedValue({ ok: true, data: live, at: now, cached: false });
    const f = await liveFeed('12637', '2026-12-18', { from: 'MS', to: 'TPJ' }, now);
    expect(f.line?.stns.length).toBe(live.route.length);
    const t = trip();
    expect(await refreshFeed(t, now)).toBe(true);
    expect(rk.call).toHaveBeenCalledTimes(2); // liveFeed above + the tick's one: nothing more
    expect(t.legs[0].path.length).toBeGreaterThan(50);
    expect(t.legs[0].pathStns[0].code).toBe('MS');
    expect(t.legs[0].pathStns[t.legs[0].pathStns.length - 1].code).toBe('TPJ');
    expect((await loadRoute('12637'))?.stns.length).toBe(live.route.length);
    // in the view (saved with the trip on the phone); the stops keep their shape
    const v = view(t, await evaluate(t, now));
    expect(v.legs[0].path?.length).toBe(t.legs[0].path.length);
    expect(v.legs[0].pathStns?.[1]).toMatchObject({ code: 'MSC', halt: false });
  });

  it('a trip with no line takes the saved one (before tracking too), at most every 6 h; never the demo', async () => {
    const t = trip({ trackingFrom: now + 5 * H });
    expect(await fillPaths(t, now)).toBe(true);
    expect(t.legs[0].path).toBeUndefined(); // none saved yet
    await put({ pk: 'ROUTE#12637', sk: 'LINE', line: routeFromTrack(live) }); // saved by another trip's live reading
    expect(await fillPaths(t, now + H)).toBe(false); // looked 1 h ago
    expect(await fillPaths(t, now + 7 * H - 3 * H)).toBe(false);
    t.legs[0].schedArr = now + 20 * H;
    expect(await fillPaths(t, now + 7 * H)).toBe(true);
    expect(t.legs[0].pathStns[0].code).toBe('MS');
    expect(await fillPaths(t, now + 14 * H)).toBe(false); // has one
    const d = trip({ demo: { t0: now, createdAt: now } });
    expect(await fillPaths(d, now)).toBe(false);
    expect(d.legs[0].path).toBeUndefined();
  });

  it('a leg whose stations are not on the line gets none', () => {
    const l: any = { from: 'NDLS', to: 'CNB' };
    expect(setPath(l, routeFromTrack(live)!)).toBe(false);
    expect(l.path).toBeUndefined();
  });
});

describe('the leg line uses every station passed from the boarding station (no straight first stretch)', () => {
  const rows = [
    { sequence: 1, stnCode: 'CBE', stnName: 'Coimbatore Jn', isHalt: true, cord: { lat: 11.0018, lon: 76.9663 } },
    { sequence: 2, stnCode: 'PLMD', stnName: 'Peelamedu', isHalt: false, cord: {} },
    { sequence: 3, stnCode: 'IGU', stnName: 'Irugur Jn', isHalt: false, cord: { lat: 0, lon: 0 } },
    { sequence: 4, stnCode: 'TUP', stnName: 'Tiruppur', isHalt: true, cord: { lat: 11.1085, lon: 77.3411 } },
    { sequence: 5, stnCode: 'ED', stnName: 'Erode Jn', isHalt: true, cord: { lat: 11.3428, lon: 77.7274 } },
  ];
  const coords: Record<string, { lat: number; lon: number }> = { PLMD: { lat: 11.0287, lon: 77.0124 }, IGU: { lat: 11.0187, lon: 77.0687 } };
  it('a station with no coordinates from the feed takes them from the station list instead of being dropped', () => {
    const old = routeFromTrack({ route: rows })!;
    expect(old.stns.map((s) => s.code)).toEqual(['CBE', 'TUP', 'ED']); // without the list: a straight jump CBE -> TUP
    const r = routeFromTrack({ route: rows }, (c) => coords[c])!;
    expect(r.stns.map((s) => s.code)).toEqual(['CBE', 'PLMD', 'IGU', 'TUP', 'ED']);
    expect(r.path[1]).toEqual([11.0287, 77.0124]);
    expect(sliceRoute(r, 'CBE', 'ED')!.stns.length).toBe(5);
  });
  it('a later line with more stations replaces the leg\'s first one; a poorer one does not', () => {
    const l: any = { from: 'CBE', to: 'ED' };
    expect(setPath(l, routeFromTrack({ route: rows })!)).toBe(true);
    expect(l.pathStns.length).toBe(3);
    expect(setPath(l, routeFromTrack({ route: rows }, (c) => coords[c])!)).toBe(true);
    expect(l.pathStns.length).toBe(5);
    expect(setPath(l, routeFromTrack({ route: rows })!)).toBe(false);
    expect(l.pathStns.length).toBe(5);
  });
});
