import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn(), trainsBetween: vi.fn(async () => []) }));
// The picture reader talks to the Anthropic API through fetch; it is faked below.
process.env.LLM_PROVIDER = 'anthropic';
const fetchMock = vi.fn(async (..._a: any[]): Promise<any> => { throw new Error('offline in tests'); });
globalThis.fetch = fetchMock as any;

const rail = await import('./rail');
const { handler } = await import('./handlers/api');
const { createTrip, load, refreshFeed, OLD_TIMETABLE_NOTE } = await import('./trips');
const { useTimetable } = await import('./timetable');
const { addDays, istDate } = await import('./search');
const { istToEpoch } = rail;
const schedule = vi.mocked(rail.schedule), pnrStatus = vi.mocked(rail.pnrStatus), liveFeed = vi.mocked(rail.liveFeed);

const call = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const H = 3_600_000;
const D = istDate(Date.now() + 3 * 86_400_000), D1 = addDays(D, 1), D9 = addDays(D, 9);
const stop = (code: string, name: string, lat: number, lon: number, date: string, arr?: string, dep?: string) =>
  ({ code, name, lat, lon, arr: arr ? istToEpoch(date, arr) : undefined, dep: dep ? istToEpoch(date, dep) : undefined });
/** Live schedule of the Vaishali Express, anchored on the start date. */
const vaishali = (date: string) => ({ source: 'railkit' as const, runDate: date, trainName: 'VAISHALI EXP', stops: [
  stop('NDLS', 'New Delhi', 28.64, 77.22, date, undefined, '19:50'),
  stop('LJN', 'Lucknow Jn', 26.83, 80.92, addDays(date, 1), '03:45', '04:05'),
  stop('DBG', 'Darbhanga', 26.16, 85.91, addDays(date, 1), '14:00', undefined),
] });

beforeEach(() => {
  store.clear(); vi.useRealTimers();
  schedule.mockReset().mockImplementation(async (no: string, date: string) => (no === '12554' ? vaishali(date) : null));
  pnrStatus.mockReset().mockImplementation(async () => null);
  liveFeed.mockReset().mockImplementation(async (trainNo: string) => ({ obs: { trainNo, at: Date.now(), delayMin: 5, source: 'feed' as const }, failed: false }));
  fetchMock.mockReset().mockImplementation(async () => { throw new Error('offline in tests'); });
  delete process.env.ANTHROPIC_API_KEY;
  useTimetable({ trains: { '15211': ['Jan Nayak Express', 'SL', [['LJN', -1, 600], ['GKP', 900, 910], ['DBG', 1300, -1]]] } });
});
afterEach(() => useTimetable(undefined));

describe('trips from trains (no PNR)', () => {
  it('two connecting trains make one trip; live schedule then the 2016 timetable, labelled; tracking starts 2 h before', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }, { trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    expect(c.status).toBe(201);
    expect(c.body.trips).toEqual([{ token: c.body.token, code: c.body.code }]);
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs.map((l: any) => [l.id, l.trainNo, l.from, l.to, l.scheduleSource])).toEqual([['L1', '12554', 'NDLS', 'LJN', 'railkit'], ['L2', '15211', 'LJN', 'DBG', 'timetable2016']]);
    expect(v.legs[0].schedDep).toBe(istToEpoch(D, '19:50'));
    expect(v.legs[0].schedArr).toBe(istToEpoch(D1, '03:45'));
    expect(v.legs[0].trainName).toBe('VAISHALI EXP'); // the current timetable's name when the client sends none
    expect(v.legs[1].trainName).toBe('Jan Nayak Express');
    expect(v.legs[1].schedDep).toBe(istToEpoch(D1, '10:00'));
    expect(v.legs[1].stops.map((s: any) => s.code)).toEqual(['LJN', 'GKP', 'DBG']);
    expect(v.dataNote).toBe(OLD_TIMETABLE_NOTE);
    expect(v.tracking).toEqual({ from: istToEpoch(D, '19:50') - 2 * H, started: false });
    expect(v.connections).toHaveLength(1);
  });
  it('boarding mid-route on day 2 of the train: times follow the date the passenger boards', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D1, from: 'LJN', to: 'DBG', trainName: 'Vaishali Express' }] });
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs[0]).toMatchObject({ trainName: 'Vaishali Express', schedDep: istToEpoch(D1, '04:05'), schedArr: istToEpoch(D1, '14:00') });
    expect(v.dataNote).toBeUndefined();
  });
  it('trains that do not connect become separate trips', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: D9, from: 'LJN', to: 'DBG' }] });
    expect(c.status).toBe(201);
    expect(c.body.trips).toHaveLength(2);
    expect(c.body.token).toBe(c.body.trips[0].token);
    expect(c.body.warnings[0]).toMatch(/2 separate trips/);
    expect((await call('GET', `/trips/${c.body.trips[1].token}`)).body.legs[0].trainNo).toBe('15211');
  });
  it.each([
    [{ trains: [{ trainNo: '99999', date: D, from: 'NDLS', to: 'LJN' }] }, /Could not find train 99999/],
    [{ trains: [{ trainNo: '12554', date: D, from: 'LJN', to: 'NDLS' }] }, /Could not find train 12554/], // wrong direction
    [{ trains: [{ trainNo: 'abc', date: D, from: 'NDLS', to: 'LJN' }] }, /5 digits/],
    [{ trains: [{ trainNo: '12554', date: '2026-13-01', from: 'NDLS', to: 'LJN' }] }, /2026-12-24/],
    [{ trains: [{ trainNo: '12554', date: addDays(D, 200), from: 'NDLS', to: 'LJN' }] }, /120 days/],
    [{ trains: [{ trainNo: '12554', date: D, from: 'XXXX', to: 'LJN' }] }, /Check the stations/],
    [{ trains: [] }, /at least one train/],
  ])('%o -> 400', async (body, msg) => {
    const r = await call('POST', '/trips', body);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(msg);
  });
  it('a train is not tracked on a day it does not run (current timetable), and the error names the next day it leaves', async () => {
    const dow = (new Date(D + 'T00:00:00Z').getUTCDay() + 6) % 7; // Mon..Sun index of the run date
    const days = Array.from({ length: 7 }, (_, i) => (i === dow ? '0' : '1')).join('');
    schedule.mockImplementation(async (no: string, date: string) => (no === '12554' ? { ...vaishali(date), runningDays: days } : null));
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    expect(c.status).toBe(400);
    expect(c.body.error).toMatch(new RegExp(`^Train 12554 does not run from NDLS on \\w{3} \\d+ \\w{3}\\. The next one leaves on \\w{3} \\d+ \\w{3}\\.$`));
    expect((await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D1, from: 'NDLS', to: 'LJN' }] })).status).toBe(201);
  });
  it('a station of the same city the train does not stop at: the one it does stop at is used, and named', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LKO' }] }); // 12554 stops at LJN
    expect(c.status).toBe(201);
    expect(c.body.warnings.join(' ')).toMatch(/Train 12554 stops at Lucknow Jn \(LJN\), not .+ \(LKO\)\. We used that station\./);
    expect((await load(c.body.token))!.legs[0].to).toBe('LJN');
    const far = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'CNB' }] });
    expect(far.status).toBe(400);
    expect(far.body.error).toMatch(/It stops at NDLS, LJN, DBG\./);
  });
  it('a searched route with no current timetable: one trip, the searched run and stations, never two unrelated trips', async () => {
    // 2016: 12651 left Madurai at 23:55 and 12296 ran Chennai Central -> Krishnarajapuram (no Perambur, no SMVT then)
    useTimetable({ trains: {
      '12651': ['Sampark Kranti', 'SL,3A', [['MDU', -1, 1435], ['MS', 1970, 1980]]],
      '12296': ['Sanghamitra Express', 'SL,3A', [['MAS', -1, 840], ['KJM', 1176, -1]]],
    } });
    const t = (d: string, hm: string) => istToEpoch(d, hm);
    const route = [
      { trainNo: '12651', date: D, from: 'MDU', to: 'MS', dep: t(D, '01:05'), arr: t(D, '08:25'), source: 'live' },
      { trainNo: '12296', date: D, from: 'PER', to: 'SMVB', dep: t(D, '09:45'), arr: t(D, '16:10'), source: 'live' },
    ];
    const c = await call('POST', '/trips', { trains: route, route: true });
    expect(c.status).toBe(201);
    expect(c.body.trips).toHaveLength(1);
    expect(c.body.warnings.join(' ')).toMatch(/You change stations in Chennai \(Chennai Egmore → Perambur\)/);
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs.map((l: any) => [l.trainNo, l.from, l.to, l.schedDep, l.schedArr, l.scheduleSource])).toEqual([
      ['12651', 'MDU', 'MS', t(D, '01:05'), t(D, '08:25'), 'railkit'], // 70 min off the 2016 run: the searched times
      ['12296', 'PER', 'SMVB', t(D, '09:45'), t(D, '16:10'), 'railkit'], // 2016 lacks both stations: never swapped
    ]);
    expect(v.legs[1].stops.map((x: any) => x.code)).toEqual(['PER', 'SMVB']);
    expect(v.connections).toHaveLength(1);
    expect(v.connections[0].at).toBe('MS');
    // a searched time within an hour of a 2016 run picks that run (the right day), labelled 2016
    const near = await call('POST', '/trips', { trains: [{ trainNo: '12651', date: D1, from: 'MDU', to: 'MS', dep: t(D1, '00:20'), arr: t(D1, '08:30'), source: 'live' }] });
    const l = (await load(near.body.token))!.legs[0];
    expect([l.schedDep, l.schedArr, l.scheduleSource]).toEqual([t(D, '23:55'), t(D1, '08:50'), 'timetable2016']);
    // times from a 2016 search are labelled 2016 too; without searched times the old rule applies (run of that date)
    const old = await call('POST', '/trips', { trains: [{ trainNo: '12296', date: D, from: 'PER', to: 'SMVB', dep: t(D, '09:45'), arr: t(D, '16:10'), source: 'timetable' }] });
    expect((await load(old.body.token))!.legs[0].scheduleSource).toBe('timetable2016');
    const bare = await call('POST', '/trips', { trains: [{ trainNo: '12651', date: D, from: 'MDU', to: 'MS' }] });
    expect((await load(bare.body.token))!.legs[0].schedDep).toBe(t(D, '23:55'));
    // nonsense times are ignored (the date must match, the arrival must follow)
    const bad = await call('POST', '/trips', { trains: [{ trainNo: '12651', date: D, from: 'MDU', to: 'MS', dep: t(D1, '01:05'), arr: t(D, '08:25') }] });
    expect((await load(bad.body.token))!.legs[0].schedDep).toBe(t(D, '23:55'));
  });
  it('a route whose trains look wrong stays one trip, with the reason as a warning', async () => {
    const c = await call('POST', '/trips', { route: true, trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: D9, from: 'LJN', to: 'DBG' }] });
    expect(c.body.trips).toHaveLength(1);
    expect((await load(c.body.token))!.legs.map((l) => l.trainNo)).toEqual(['12554', '15211']);
  });
  it('the request body cannot set the owner; createTrip can (auth unit)', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }], owner: 'someone' });
    expect((await load(c.body.token))!.owner).toBeUndefined();
    const d = await createTrip({ trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }], owner: 'user-1' });
    expect((await load(d.token))!.owner).toBe('user-1');
  });
});

describe('tracking', () => {
  it('no live calls before tracking starts; POST /track starts it now', async () => {
    const now = istToEpoch(D, '17:20'); // the train leaves at 19:50: tracking would start at 17:50
    vi.useFakeTimers({ now, toFake: ['Date'] });
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    await refreshFeed((await load(c.body.token))!);
    expect(liveFeed).not.toHaveBeenCalled();
    const t = await call('POST', `/trips/${c.body.token}/track`);
    expect(t.body.tracking).toEqual({ from: now, started: true });
    expect((await call('GET', `/trips/${c.body.token}`)).body.tracking).toEqual({ from: now, started: true });
    await refreshFeed((await load(c.body.token))!);
    expect(liveFeed).toHaveBeenCalledTimes(1);
  });
  it('a live answer that is not live (stale) after departure keeps the honest note; before departure it is normal', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    liveFeed.mockResolvedValue({ obs: null, failed: true, reason: 'stale' });
    const t = (await load(c.body.token))!;
    await refreshFeed(t, istToEpoch(D, '19:00')); // before the train leaves
    expect(t.dataNote).toBeUndefined();
    t.feedAt = undefined;
    await refreshFeed(t, istToEpoch(D, '21:00'));
    expect(t.dataNote).toBe('Live data unavailable, showing timetable');
  });
  it('a train fact from the live status is shown until a later normal running reading clears it (no second push)', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    const t = (await load(c.body.token))!;
    const at = istToEpoch(D, '21:00');
    liveFeed.mockResolvedValue({ obs: null, failed: false, fact: { kind: 'diverted', at, source: 'live', feedText: 'Diverted via Kanpur' } });
    await refreshFeed(t, at);
    expect(t.legs[0].fact).toMatchObject({ kind: 'diverted' });
    t.legs[0].factSent = 'diverted';
    t.feedAt = undefined;
    liveFeed.mockResolvedValue({ obs: { trainNo: '12554', at: at + 10 * 60_000, delayMin: 12, source: 'feed' }, failed: false });
    await refreshFeed(t, at + 10 * 60_000);
    expect(t.legs[0].fact).toBeUndefined();
    expect(t.legs[0].factSent).toBe('diverted');
    liveFeed.mockReset();
  });
  it('the demo trip tracks from the start and keeps its shape', async () => {
    const c = await call('POST', '/trips', { demo: true });
    expect(c.body.trips).toEqual([{ token: c.body.token, code: c.body.code }]);
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.tracking.started).toBe(true);
    expect(v.demo).toBe(true);
    expect(v.dataNote).toBeUndefined();
    expect(v.legs.map((l: any) => [l.trainNo, l.scheduleSource])).toEqual([['DEMO1', 'demo'], ['DEMO2', 'demo']]);
  });
});

describe('split and merge', () => {
  const twoLegs = () => call('POST', '/trips', { trains: [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }] });
  it('split moves the later trains (and alert subscriptions) to a new trip; merge puts them back', async () => {
    const a = (await twoLegs()).body.token;
    await call('POST', `/trips/${a}/push`, { subscription: { endpoint: 'https://push.example/abc', keys: {} } });
    const s = await call('POST', `/trips/${a}/split`, { legId: 'L2' });
    expect(s.status).toBe(200);
    const b = s.body.token;
    expect(b).toBeTruthy();
    expect((await call('GET', `/trips/${a}`)).body.legs.map((l: any) => l.trainNo)).toEqual(['12554']);
    const vb = (await call('GET', `/trips/${b}`)).body;
    expect(vb.legs.map((l: any) => [l.id, l.trainNo])).toEqual([['L1', '15211']]);
    expect(vb.tracking.from).toBe(istToEpoch(D1, '10:00') - 2 * H);
    expect([...store.keys()].some((k) => k.startsWith(`TRIP#${b}|PUSH#`))).toBe(true);

    const m = await call('POST', '/trips/merge', { tokens: [a, b] });
    expect(m.status).toBe(200);
    expect(m.body.token).toBe(a);
    expect((await call('GET', `/trips/${a}`)).body.legs.map((l: any) => [l.id, l.trainNo])).toEqual([['L1', '12554'], ['L2', '15211']]);
    expect((await call('GET', `/trips/${b}`)).status).toBe(404);
    expect(store.has(`ACTIVE|${b}`)).toBe(false);
  });
  it('clear errors: first train, unknown train, demo trips, bad merge requests, other accounts', async () => {
    const a = (await twoLegs()).body.token;
    expect((await call('POST', `/trips/${a}/split`, { legId: 'L1' })).body.error).toMatch(/later train/);
    expect((await call('POST', `/trips/${a}/split`, { legId: 'L9' })).status).toBe(400);
    const demo = (await call('POST', '/trips', { demo: true })).body.token;
    expect((await call('POST', `/trips/${demo}/split`, { legId: 'L2' })).status).toBe(400);
    expect((await call('POST', '/trips/merge', { tokens: [a, demo] })).body.error).toMatch(/demo/);
    expect((await call('POST', '/trips/merge', { tokens: [a] })).status).toBe(400);
    expect((await call('POST', '/trips/merge', { tokens: [a, a] })).status).toBe(400);
    expect((await call('POST', '/trips/merge', { tokens: [a, 'nope'] })).status).toBe(404);
    const x = await createTrip({ trains: [{ trainNo: '12554', date: D9, from: 'NDLS', to: 'LJN' }], owner: 'u1' });
    const y = await createTrip({ trains: [{ trainNo: '15211', date: addDays(D9, 1), from: 'LJN', to: 'DBG' }], owner: 'u2' });
    expect((await call('POST', '/trips/merge', { tokens: [x.token, y.token] })).status).toBe(403);
  });
});

describe('tickets', () => {
  const info = (pnr: string, trainNo: string, from: string, to: string, date: string) => ({ pnr, trainNo, from, to, date });
  it('PNRs that do not connect become separate trips; old timetable fills in when the live schedule is missing', async () => {
    pnrStatus.mockImplementation(async (p: string) => (p === '1111111111' ? info(p, '12554', 'NDLS', 'LJN', D) : info(p, '15211', 'LJN', 'DBG', D9)) as any);
    const c = await call('POST', '/trips', { pnrs: ['1111111111', '2222222222'] });
    expect(c.status).toBe(201);
    expect(c.body.trips).toHaveLength(2);
    const v2 = (await call('GET', `/trips/${c.body.trips[1].token}`)).body;
    expect(v2.legs[0]).toMatchObject({ trainNo: '15211', scheduleSource: 'timetable2016', schedDep: istToEpoch(D9, '10:00') });
    expect(v2.dataNote).toBe(OLD_TIMETABLE_NOTE);
    expect(JSON.stringify(v2)).not.toMatch(/2222222222/);
  });
  it('2016 fallback follows the ticket: leaves when the ticket says, arrives when it says, run date from the first stop', async () => {
    pnrStatus.mockImplementation(async (p: string) => ({ ...info(p, '15211', 'LJN', 'DBG', D9), schedDep: istToEpoch(D9, '11:30'), schedArr: istToEpoch(D9, '22:15') }) as any);
    const c = await call('POST', '/trips', { pnrs: ['3333333333'] });
    expect(c.status).toBe(201);
    const leg = (await load(c.body.token))!.legs[0];
    expect(leg).toMatchObject({ scheduleSource: 'timetable2016', schedDep: istToEpoch(D9, '11:30'), schedArr: istToEpoch(D9, '22:15'), runDate: D9 });
    expect(leg.stops!.map((s) => s.dep ?? s.arr)).toEqual([istToEpoch(D9, '11:30'), istToEpoch(D9, '16:40'), istToEpoch(D9, '22:15')]);
    expect(leg.checkedAt).toBeUndefined(); // set only by a live reading
  });
  it('picture: clear errors when it is not a picture, too large, or the AI helper is off', async () => {
    expect((await call('POST', '/trips', { image: 'hello' })).body.error).toMatch(/picture/);
    expect((await call('POST', '/trips', { image: 'data:image/png;base64,' + 'A'.repeat(6 * 1024 * 1024) })).body.error).toMatch(/under 4 MB/);
    const off = await call('POST', '/trips', { image: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(off.status).toBe(400);
    expect(off.body).toMatchObject({ code: 'vision-off' });
    expect(off.body.error).toMatch(/Train no\. tab/);
  });
  it('picture: PNRs read with an image block become a trip', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: '1111111111' }] }) }));
    pnrStatus.mockImplementation(async (p: string) => info(p, '12554', 'NDLS', 'LJN', D) as any);
    const c = await call('POST', '/trips', { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' });
    expect(c.status).toBe(201);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQSkZJRg==' } });
    expect((await call('GET', `/trips/${c.body.token}`)).body.legs[0]).toMatchObject({ trainNo: '12554', scheduleSource: 'railkit' });
  });
  it('picture without a PNR: clear error', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'NONE' }] }) }));
    const r = await call('POST', '/trips', { image: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/No 10-digit PNR found in the picture/);
  });
});

describe('search and stations routes', () => {
  it('GET /search validates and answers; GET /stations', async () => {
    expect((await call('GET', '/search')).status).toBe(400);
    const r: any = await handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/api/search', queryStringParameters: { from: 'LJN', to: 'DBG', date: D, pax: '2' } } as any);
    const body = JSON.parse(r.body);
    expect(r.statusCode).toBe(200);
    expect(body.source).toBe('timetable');
    expect(body.direct[0].trainNo).toBe('15211');
    const s: any = await handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/api/stations', queryStringParameters: { q: 'darbh' } } as any);
    expect(JSON.parse(s.body).stations[0]).toEqual({ code: 'DBG', name: 'DARBHANGA JN' });
  });
});

// web-account unit: the privacy page says trips are kept until 30 days after the journey
describe('retention', () => {
  it('a trip is stored with a TTL 30 days after its last arrival (+6 h)', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }, { trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }] });
    const t: any = await load(c.body.token);
    expect(t.ttl).toBe(Math.floor((istToEpoch(D1, '21:40') + 6 * H) / 1000) + 30 * 86400);
    expect((await call('GET', `/trips/${c.body.token}`)).body.ttl).toBeUndefined(); // not part of the view
  });
});
