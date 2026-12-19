// A trip with a change between two different stations by road: Madurai -> Coimbatore Jn, then the Nilgiri train
// 56136 Mettupalayam 07:10 -> Udagamandalam (Ooty). Schedules are mocked (the first train's times are synthetic).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn(), trainsBetween: vi.fn(async () => []) }));
import osrmCbeMtp from './fixtures/osrm/cbe-mtp.json';
process.env.LLM_PROVIDER = 'off';
const fetchMock = vi.fn(async (..._a: any[]): Promise<any> => { throw new Error('offline in tests'); });
globalThis.fetch = fetchMock as any;

const rail = await import('./rail');
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { load, sortAndCheck } = await import('./trips');
const { pairRoutes } = await import('./search');
const { changeGap } = await import('./recovery');
const { addDays, istDate } = await import('./search');
const { istToEpoch } = rail;
const schedule = vi.mocked(rail.schedule);

const call = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const M = 60_000;
const D = istDate(Date.now() + 3 * 86_400_000), D1 = addDays(D, 1);
const stop = (code: string, name: string, lat: number, lon: number, date: string, arr?: string, dep?: string) =>
  ({ code, name, lat, lon, arr: arr ? istToEpoch(date, arr) : undefined, dep: dep ? istToEpoch(date, dep) : undefined });
let cbeArr = '04:30';
const night = (date: string) => ({ source: 'railkit' as const, runDate: date, trainName: 'SAMPLE NIGHT EXP', stops: [
  stop('MDU', 'Madurai Jn', 9.9199, 78.1103, date, undefined, '23:15'),
  stop('DG', 'Dindigul Jn', 10.3538, 77.9855, addDays(date, 1), '00:20', '00:22'),
  stop('CBE', 'Coimbatore Jn', 10.9976, 76.9663, addDays(date, 1), cbeArr, undefined),
] });
const nilgiri = (date: string) => ({ source: 'railkit' as const, runDate: date, trainName: 'NILGIRI PASSENGER', stops: [
  stop('MTP', 'Mettupalayam', 11.2997, 76.9345, date, undefined, '07:10'),
  stop('ONR', 'Coonoor', 11.3437, 76.7913, date, '10:30', '10:40'),
  stop('UAM', 'Udagamandalam', 11.4046, 76.6947, date, '12:00', undefined),
] });
const trains = [{ trainNo: '16609', date: D, from: 'MDU', to: 'CBE' }, { trainNo: '56136', date: D1, from: 'MTP', to: 'UAM' }];
const osrmUp = () => fetchMock.mockImplementation(async (url: any) => {
  if (!String(url).startsWith('https://router.project-osrm.org/')) throw new Error('unexpected ' + url);
  return { ok: true, status: 200, json: async () => osrmCbeMtp };
});
const osrmCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('project-osrm')).length;

beforeEach(() => {
  store.clear(); vi.useRealTimers(); cbeArr = '04:30';
  process.env.ROAD_PROVIDER = 'on';
  schedule.mockReset().mockImplementation(async (no: string, date: string) => (no === '16609' ? night(date) : no === '56136' ? nilgiri(date) : null));
  fetchMock.mockReset().mockImplementation(async () => { throw new Error('offline in tests'); });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { delete process.env.ROAD_PROVIDER; vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Coimbatore Jn -> Mettupalayam by road', () => {
  it('a searched route: one trip, the road time from OSRM at creation, a transfer card on the connection', async () => {
    osrmUp();
    const c = await call('POST', '/trips', { route: true, trains });
    expect(c.status).toBe(201);
    expect(c.body.trips).toHaveLength(1);
    expect(c.body.warnings).toEqual(['You change stations by road: Coimbatore JN → Mettupalayam, about 45 km and 50 min by road. We allow 1 h 11 min with getting out and in at the stations.']);
    const t = (await load(c.body.token))!;
    expect(t.roads?.['CBE>MTP']).toMatchObject({ km: 45.2, min: 42.5, source: 'osrm' });
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.connections).toHaveLength(1);
    const conn = v.connections[0];
    expect(conn.impossible).toBeUndefined();
    expect(conn.level).toBe('green'); // 04:30 -> 07:10 is 160 min; the change needs 71
    expect(conn.marginMin).toBe(160 - 71);
    expect(conn.transfer).toEqual({
      from: 'CBE', to: 'MTP', fromName: 'Coimbatore JN', toName: 'Mettupalayam', kind: 'nearby', km: 45.2, roadMin: 51, source: 'osrm',
      transferMin: 71, bufferMin: 20, cabFare: { low: 910, high: 1190 }, autoFare: { low: 700, high: 1030 }, busFare: { low: 25, high: 50 },
      directionsUrl: 'https://www.google.com/maps/dir/?api=1&origin=10.99760,76.96630&destination=11.29970,76.93450&travelmode=driving',
    });
    // the family link shows the same card
    const f = (await call('GET', `/f/${t.family}`)).body;
    expect(f.connections?.[0]?.transfer?.toName ?? f.view?.connections?.[0]?.transfer?.toName).toBe('Mettupalayam');
  });
  it('tickets added one by one (no route flag) stay one trip: not "different cities"', async () => {
    const c = await call('POST', '/trips', { trains });
    expect(c.body.trips).toHaveLength(1);
    expect(c.body.warnings.join(' ')).not.toMatch(/different cities|do not connect/);
    expect(c.body.warnings).toEqual(['You change stations by road: Coimbatore JN → Mettupalayam, about 44 km and 1 h 15 min by road (estimate). We allow 1 h 35 min with getting out and in at the stations.']);
  });
  it('the routing server is down at creation: the estimate, labelled; the tick asks again after an hour, not before', async () => {
    const c = await call('POST', '/trips', { route: true, trains });
    let v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.connections[0].transfer).toMatchObject({ source: 'estimate', km: 43.9, roadMin: 75, transferMin: 95 });
    expect(v.connections[0].level).toBe('green'); // 160 - 95 = 65
    const t0 = Date.now();
    expect(osrmCalls()).toBe(1); // asked at creation, failed
    fetchMock.mockClear();
    osrmUp();
    vi.useFakeTimers({ now: t0 + 10 * M, toFake: ['Date'] });
    await tick();
    expect(osrmCalls()).toBe(0); // asked 10 min ago
    vi.setSystemTime(t0 + 61 * M);
    await tick();
    expect(osrmCalls()).toBe(1);
    v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.connections[0].transfer).toMatchObject({ source: 'osrm', roadMin: 51, transferMin: 71 });
    await tick();
    expect(osrmCalls()).toBe(1); // known now: never asked again
  });
  it('the change does not fit: Missed, with how long the road takes and how long there is', async () => {
    osrmUp();
    cbeArr = '06:20';
    const c = await call('POST', '/trips', { route: true, trains });
    const conn = (await call('GET', `/trips/${c.body.token}`)).body.connections[0];
    expect(conn.level).toBe('red');
    expect(conn.impossible).toBeUndefined();
    expect(conn.reason).toMatch(/Mettupalayam is about 50 min by road from Coimbatore JN; with getting out and in at the stations allow 1 h 11 min, and you have 50 min\.$/);
  });
  it('slow train lookups at POST /trips leave less time for the road: never past the request budget (Lambda 29 s)', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {})); // the routing server hangs
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    // each schedule takes 12.5 s (on the clock the budget reads): 25 s of the 26 s budget gone when the road is asked
    schedule.mockImplementation(async (no: string, date: string) => { vi.setSystemTime(Date.now() + 12_500); return no === '16609' ? night(date) : nilgiri(date); });
    const t0 = performance.now();
    const c = await call('POST', '/trips', { route: true, trains });
    expect(c.status).toBe(201);
    expect(performance.now() - t0).toBeLessThan(2_000); // the 1 s left, not a fresh 4 s
    expect(osrmCalls()).toBe(1);
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.connections[0].transfer).toMatchObject({ source: 'estimate' });
  });
  it('no time left after the train lookups: no road call at all; the tick asks later', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    schedule.mockImplementation(async (no: string, date: string) => { vi.setSystemTime(Date.now() + 13_000); return no === '16609' ? night(date) : nilgiri(date); });
    const c = await call('POST', '/trips', { route: true, trains });
    expect(c.status).toBe(201);
    expect(osrmCalls()).toBe(0);
    expect((await load(c.body.token))!.roadTried).toBeUndefined(); // not asked: due at the next tick
    osrmUp();
    await tick();
    expect(osrmCalls()).toBe(1);
    expect((await load(c.body.token))!.roads?.['CBE>MTP']).toMatchObject({ source: 'osrm' });
  });
  it('the tick asks road times for at most 3 trips a run; the rest next run', async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 5; i++) tokens.push((await call('POST', '/trips', { route: true, trains })).body.token); // OSRM down: estimates
    expect(osrmCalls()).toBe(5);
    fetchMock.mockClear();
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0 + 61 * M, toFake: ['Date'] });
    await tick();
    expect(osrmCalls()).toBe(3);
    await tick();
    expect(osrmCalls()).toBe(5); // the other two next run
    await tick();
    expect(osrmCalls()).toBe(5); // all asked within the hour
  });
  it('a different city beyond 60 km is still not possible', () => {
    const at = (d: string, hm: string) => istToEpoch(d, hm);
    const legs = [
      { id: 'a', trainNo: '1', from: 'MDU', to: 'CBE', schedDep: at(D, '23:15'), schedArr: at(D1, '04:30') },
      { id: 'b', trainNo: '2', from: 'SBC', to: 'MYS', schedDep: at(D1, '09:00'), schedArr: at(D1, '12:00') },
    ];
    const r = sortAndCheck(legs);
    expect(r.broken).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/different cities/);
  });
});

describe('recovery: onward trains', () => {
  it('from the same station or another station of the city, never from a nearby town', () => {
    expect(changeGap('CBE', 'CBE')).toBe(20);
    expect(changeGap('MS', 'MAS')).toBe(75); // Chennai: cross-town time
    expect(changeGap('CBE', 'MTP')).toBeNull(); // Mettupalayam, 34 km: a road trip the recovery list does not offer
    expect(changeGap('CBE', 'SBC')).toBeNull();
  });
});

describe('search routes with a change by road', () => {
  const opt = (trainNo: string, from: string, to: string, dep: number, arr: number) => ({ trainNo, trainName: trainNo, from, to, fromName: rail.station(from)!.name, toName: rail.station(to)!.name, dep, arr, durationMin: (arr - dep) / M, classes: [], runsOnDate: true, bookUrl: '' });
  const a = opt('16609', 'MDU', 'CBE', istToEpoch(D, '23:15'), istToEpoch(D1, '04:30'));
  const b = opt('56136', 'MTP', 'UAM', istToEpoch(D1, '07:10'), istToEpoch(D1, '12:00'));
  it('uses the cached road time, else the estimate; the route carries the transfer', () => {
    const cached = pairRoutes([a], [b], (x, y) => (x === 'CBE' && y === 'MTP' ? { km: 45.2, min: 42.5, source: 'osrm' } : undefined));
    expect(cached).toHaveLength(1);
    expect(cached[0]).toMatchObject({ changeAt: 'CBE', changeMin: 160, transferMin: 71, level: 'green' });
    expect(cached[0].transfer).toMatchObject({ source: 'osrm', roadMin: 51, toName: 'Mettupalayam' });
    const est = pairRoutes([a], [b]);
    expect(est[0]).toMatchObject({ transferMin: 95, level: 'green' });
    expect(est[0].transfer?.source).toBe('estimate');
  });
  it('a change that the road cannot make in time is not offered', () => {
    const late = { ...a, arr: istToEpoch(D1, '06:20') };
    expect(pairRoutes([late], [b], () => ({ km: 45.2, min: 42.5, source: 'osrm' }))).toEqual([]);
  });
});
