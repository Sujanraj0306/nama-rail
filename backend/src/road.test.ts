import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
// A real OSRM answer, recorded once: router.project-osrm.org, Coimbatore Jn -> Mettupalayam, 19 Dec 2026
import osrmCbeMtp from './fixtures/osrm/cbe-mtp.json';
import { cachedRoad, cachedRoads, duePairs, parseGoogle, parseOsrm, roadKey, roadPairs, roadsFor, roadTime, ROAD_RETRY_MS } from './road';
import type { Leg } from '@nama/engine';

const H = 3_600_000;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
let calls: { url: string; init: any }[] = [];
const fetchMock = vi.fn(async (url: any, init?: any): Promise<Response> => { calls.push({ url: String(url), init }); return ok(osrmCbeMtp); });
const old = globalThis.fetch;
const leg = (id: string, from: string, to: string, dep: number, arr: number): Leg => ({ id, trainNo: id, from, to, schedDep: dep, schedArr: arr });
const T = Date.UTC(2026, 11, 24, 17, 0);

beforeEach(() => {
  store.clear(); calls = [];
  fetchMock.mockReset().mockImplementation(async (url: any, init?: any) => { calls.push({ url: String(url), init }); return ok(osrmCbeMtp); });
  globalThis.fetch = fetchMock as any;
  process.env.ROAD_PROVIDER = 'on';
  delete process.env.GOOGLE_MAPS_KEY; delete process.env.ROAD_DAILY_CAP; delete process.env.GOOGLE_ROUTES_DAILY_CAP;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { globalThis.fetch = old; delete process.env.ROAD_PROVIDER; delete process.env.GOOGLE_MAPS_KEY; vi.restoreAllMocks(); });

describe('parsing', () => {
  it('OSRM: the recorded answer is 45.2 km and 42.5 min on empty roads, 51 min with traffic', () => {
    expect(parseOsrm(osrmCbeMtp)).toEqual({ km: 45.2, min: 42.5, source: 'osrm' });
    expect(parseOsrm({ code: 'NoRoute', routes: [] })).toBeUndefined();
    expect(parseOsrm({ code: 'Ok', routes: [] })).toBeUndefined();
    expect(parseOsrm(null)).toBeUndefined();
  });
  it('Google computeRoutes: distanceMeters and a duration like "3000s"', () => {
    expect(parseGoogle({ routes: [{ distanceMeters: 44800, duration: '3000s' }] })).toEqual({ km: 44.8, min: 50, source: 'google' });
    expect(parseGoogle({ routes: [{ distanceMeters: 44800, duration: 'soon' }] })).toBeUndefined();
    expect(parseGoogle({})).toBeUndefined();
  });
});

describe('road time between two stations', () => {
  it('OSRM with a generic User-Agent, lon,lat order, then cached for 30 days per station pair', async () => {
    const r = await roadTime('CBE', 'MTP');
    expect(r).toEqual({ km: 45.2, min: 42.5, source: 'osrm' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://router.project-osrm.org/route/v1/driving/76.9663,10.9976;76.9345,11.2997?overview=false');
    expect(calls[0].init.headers['user-agent']).toBe('NamaRail/0.1 (hackathon)');
    const row = store.get('ROAD#CBE#MTP|META');
    expect(row.road).toEqual(r);
    expect(row.ttl).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
    // second time: the cache, no call
    expect(await roadTime('CBE', 'MTP')).toEqual(r);
    expect(calls).toHaveLength(1);
    expect(await cachedRoad('CBE', 'MTP')).toEqual(r);
  });
  it('a failure or a timeout: undefined (the engine estimates), nothing cached', async () => {
    fetchMock.mockImplementation(async () => { throw new Error('down'); });
    expect(await roadTime('CBE', 'MTP')).toBeUndefined();
    fetchMock.mockImplementation(async () => ({ ok: false, status: 429, json: async () => ({}) }) as any);
    expect(await roadTime('CBE', 'MTP')).toBeUndefined();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const t = Date.now();
    expect(await roadTime('CBE', 'MTP', 500)).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(1_500);
    expect(store.has('ROAD#CBE#MTP|META')).toBe(false);
  });
  it('Google Routes when GOOGLE_MAPS_KEY is set: one POST with the field mask; not kept in the shared cache', async () => {
    process.env.GOOGLE_MAPS_KEY = 'test-key';
    fetchMock.mockImplementation(async (url: any, init?: any) => { calls.push({ url: String(url), init }); return ok({ routes: [{ distanceMeters: 44800, duration: '3000s' }] }); });
    expect(await roadTime('CBE', 'MTP')).toEqual({ km: 44.8, min: 50, source: 'google' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({ 'X-Goog-Api-Key': 'test-key', 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration' });
    expect(JSON.parse(calls[0].init.body)).toEqual({ origin: { location: { latLng: { latitude: 10.9976, longitude: 76.9663 } } }, destination: { location: { latLng: { latitude: 11.2997, longitude: 76.9345 } } }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE' });
    expect(store.has('ROAD#CBE#MTP|META')).toBe(false);
  });
  it('Google fails: OSRM instead', async () => {
    process.env.GOOGLE_MAPS_KEY = 'test-key';
    fetchMock.mockImplementation(async (url: any, init?: any) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('googleapis')) throw new Error('403');
      return ok(osrmCbeMtp);
    });
    expect(await roadTime('CBE', 'MTP')).toEqual({ km: 45.2, min: 42.5, source: 'osrm' });
    expect(calls.map((c) => new URL(c.url).host)).toEqual(['routes.googleapis.com', 'router.project-osrm.org']);
  });
  it('daily caps, ROAD_PROVIDER=off, unknown stations and the same station: no call', async () => {
    process.env.ROAD_DAILY_CAP = '1';
    expect(await roadTime('CBE', 'MTP')).toBeDefined();
    expect(await roadTime('MS', 'MAS')).toBeUndefined(); // cap reached today
    expect(calls).toHaveLength(1);
    process.env.ROAD_PROVIDER = 'off';
    delete process.env.ROAD_DAILY_CAP;
    expect(await roadTime('LKO', 'LJN')).toBeUndefined();
    process.env.ROAD_PROVIDER = 'on';
    expect(await roadTime('QQQZZ', 'MTP')).toBeUndefined();
    expect(await roadTime('CBE', 'CBE')).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
  it('searches read the cache only', async () => {
    store.set('ROAD#CBE#MTP|META', { pk: 'ROAD#CBE#MTP', sk: 'META', road: { km: 45.2, min: 42.5, source: 'osrm' } });
    const look = await cachedRoads([['CBE', 'MTP'], ['MS', 'MAS'], ['CBE', 'MTP']]);
    expect(look('CBE', 'MTP')).toEqual({ km: 45.2, min: 42.5, source: 'osrm' });
    expect(look('MS', 'MAS')).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe('a trip\'s changes by road', () => {
  const legs = [leg('a', 'MDU', 'CBE', T, T + 6 * H), leg('b', 'MTP', 'UAM', T + 8.5 * H, T + 13 * H), leg('c', 'UAM', 'UAM', T + 14 * H, T + 15 * H)];
  it('pairs: two different stations a road can join, not the same station, not two far cities', () => {
    expect(roadPairs(legs)).toEqual([['CBE', 'MTP']]);
    expect(roadPairs([leg('a', 'MDU', 'MS', T, T + H), leg('b', 'MAS', 'SBC', T + 3 * H, T + 9 * H)])).toEqual([['MS', 'MAS']]);
    expect(roadPairs([leg('a', 'MDU', 'MS', T, T + H), leg('b', 'SBC', 'MYS', T + 3 * H, T + 9 * H)])).toEqual([]);
    expect(roadKey('CBE', 'MTP')).toBe('CBE>MTP');
  });
  it('asks once, then not again within an hour; found and asked are kept apart', async () => {
    fetchMock.mockImplementation(async () => { throw new Error('down'); });
    const now = Date.now();
    const r1 = await roadsFor(legs, 4_000, {}, {}, now);
    expect(r1).toEqual({ found: {}, tried: { 'CBE>MTP': now } });
    expect(duePairs(legs, {}, r1.tried, now + 30 * 60_000)).toEqual([]);
    expect(duePairs(legs, {}, r1.tried, now + ROAD_RETRY_MS)).toEqual(['CBE>MTP']);
    fetchMock.mockImplementation(async () => ok(osrmCbeMtp));
    const r2 = await roadsFor(legs, 4_000, {}, r1.tried, now + ROAD_RETRY_MS);
    expect(r2.found['CBE>MTP']).toMatchObject({ km: 45.2, min: 42.5, source: 'osrm' });
    expect(duePairs(legs, r2.found, {}, now)).toEqual([]);
  });
});
