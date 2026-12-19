// Real trips end to end through the API and the tick, with the RailKit SDK mocked by real (and labelled synthetic) responses.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const sdk = vi.hoisted(() => ({ configure: vi.fn(), checkPNRStatus: vi.fn(), getTrainInfo: vi.fn(), trackTrainV2: vi.fn(), searchTrainBetweenStations: vi.fn(), fareLookup: vi.fn(), getAvailability: vi.fn() }));
vi.mock('railkit', () => sdk);
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
process.env.LLM_PROVIDER = 'off';
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { useTimetable } = await import('./timetable');

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${name}`, import.meta.url), 'utf8'));
const IST = (s: string) => Date.parse(s + '+05:30');
const api = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const sdkCalls = () => Object.entries(sdk).filter(([k]) => k !== 'configure').reduce((n, [, f]) => n + f.mock.calls.length, 0);

// Trip: 12554 New Delhi 19 Dec 20:40 → Lucknow 20 Dec 05:00, then 19165 Lucknow 20 Dec 07:00 → Darbhanga (synthetic PNRs).
const pnrA = fx('pnr-ok.synthetic.json');
const pnrB = structuredClone(pnrA);
pnrB.data.train = { number: '19165', name: 'SABARMATI EXP' };
pnrB.data.journey = { ...pnrB.data.journey, dateOfJourney: '20 Dec 2026, 07:00:00 am', arrivalDate: '21 Dec 2026, 01:00:00 am', source: { code: 'LKO' }, boardingPoint: { code: 'LKO' }, destination: { code: 'DBG' } };
const running = (delayMin: number) => ({ success: true, data: { status: 'running', isLive: true, route: [
  { stnCode: 'NDLS', isHalt: true, status: 'passed', arrival: { scheduled: '20:40 19-Dec', actual: 'SRC' }, departure: { scheduled: '20:40 19-Dec', actual: '20:40 19-Dec' } },
  { stnCode: 'GZB', isHalt: true, status: 'passed', arrival: { scheduled: '21:23 19-Dec', actual: `21:${23 + delayMin} 19-Dec` }, departure: { scheduled: '21:25 19-Dec', actual: `21:${25 + delayMin} 19-Dec` } },
  { stnCode: 'ALJN', isHalt: true, status: 'upcoming', arrival: { scheduled: '22:33 19-Dec', actual: null }, departure: { scheduled: '22:35 19-Dec', actual: null } },
] } });

async function realTrip() {
  const c = await api('POST', '/trips', { text: 'PNR 1111111111 and PNR 2222222222' });
  expect(c.status).toBe(201);
  return c.body.token as string;
}

describe('real trips on RailKit data', () => {
  beforeEach(() => {
    store.clear(); vi.clearAllMocks();
    useTimetable({ trains: {} }); // RailKit only here; the 2016 fallback is tested in trips.test.ts
    vi.stubEnv('RAPIDAPI_KEY', 'test-key-not-real');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.useFakeTimers({ now: IST('2026-12-19T12:00:00'), toFake: ['Date'] });
    sdk.checkPNRStatus.mockImplementation(async (p: string) => (p === '1111111111' ? pnrA : p === '2222222222' ? pnrB : fx('pnr-flushed.json')));
    sdk.getTrainInfo.mockImplementation(async (n: string) => (n === '12554' ? fx('train-info-12554.json') : { success: false, error: 'Train not found' }));
    sdk.searchTrainBetweenStations.mockImplementation(async (_f: string, to: string) => (to === 'DBG' ? fx('between-LKO-DBG.json') : { success: true, data: [] }));
    sdk.getAvailability.mockResolvedValue(fx('seats-ok.synthetic.json'));
    sdk.fareLookup.mockResolvedValue(fx('fare-ok.synthetic.json'));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); useTimetable(undefined); });

  it('demo trips never call RailKit, in the tick or in recovery', async () => {
    const c = await api('POST', '/trips', { demo: true });
    for (let i = 0; i < 3; i++) { vi.setSystemTime(Date.now() + 6 * 60_000); await tick(); }
    const rec = await api('GET', `/trips/${c.body.token}/recovery`);
    expect(rec.body.sample).toBe(true);
    expect(rec.body.onward[0].trainNo).toBe('SAMPLE');
    expect(typeof rec.body.checkedAt).toBe('number');
    const v = (await api('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs.map((l: any) => l.scheduleSource)).toEqual(['demo', 'demo']);
    expect(v.dataNote).toBeUndefined();
    expect(sdkCalls()).toBe(0);
  });

  it('a trip with push and WhatsApp followers still evaluates (their rows sort after OBS# in the same partition)', async () => {
    const token = await realTrip();
    store.set(`TRIP#${token}|OBS#${new Date().toISOString()}#L1`, { pk: `TRIP#${token}`, sk: `OBS#${new Date().toISOString()}#L1`, obs: { trainNo: '12554', at: Date.now(), delayMin: 30, source: 'feed' } });
    store.set(`TRIP#${token}|PUSH#abc`, { pk: `TRIP#${token}`, sk: 'PUSH#abc', sub: { endpoint: 'https://push.test/x' } });
    store.set(`TRIP#${token}|WA#919876543210`, { pk: `TRIP#${token}`, sk: 'WA#919876543210', phone: '919876543210' });
    const v = await api('GET', `/trips/${token}`);
    expect(v.status).toBe(200);
    expect(v.body.legs[0].delayMin).toBe(30);
  });

  it('live status: only while tracking, at most every 5 minutes; dataNote on failure, cleared when it works', async () => {
    const token = await realTrip();
    let v = (await api('GET', `/trips/${token}`)).body;
    expect(v.legs.map((l: any) => [l.trainNo, l.scheduleSource])).toEqual([['12554', 'railkit'], ['19165', 'railkit']]);
    expect(v.legs[0].schedDep).toBe(IST('2026-12-19T20:40:00'));
    expect(v.dataNote).toBeUndefined();
    expect(JSON.stringify(v)).not.toMatch(/\b\d{10}\b/);

    await tick(); // 12:00, tracking starts 2 h before the first train
    expect(sdk.trackTrainV2).not.toHaveBeenCalled();

    vi.setSystemTime(IST('2026-12-19T21:40:00'));
    sdk.trackTrainV2.mockResolvedValue({ success: false, error: 'Service unavailable', statusCode: 503 });
    await tick();
    expect(sdk.trackTrainV2).toHaveBeenCalledTimes(1); // train 2 is not in its window yet
    expect(sdk.trackTrainV2).toHaveBeenCalledWith('12554', '19-12-2026');
    v = (await api('GET', `/trips/${token}`)).body;
    expect(v.dataNote).toBe('Live data unavailable, showing timetable');
    expect(v.legs[0].checkedAt).toBeUndefined();

    vi.setSystemTime(IST('2026-12-19T21:42:00'));
    await tick();
    expect(sdk.trackTrainV2).toHaveBeenCalledTimes(1); // throttled

    vi.setSystemTime(IST('2026-12-19T21:46:00'));
    sdk.trackTrainV2.mockResolvedValue(running(25));
    await tick();
    expect(sdk.trackTrainV2).toHaveBeenCalledTimes(2);
    v = (await api('GET', `/trips/${token}`)).body;
    expect(v.dataNote).toBeUndefined();
    expect(v.legs[0]).toMatchObject({ delayMin: 25, source: 'feed', checkedAt: IST('2026-12-19T21:46:00') });
  });

  it('over budget: no more SDK calls, honest note', async () => {
    const token = await realTrip();
    vi.stubEnv('RAILKIT_MONTHLY_LIMIT', '1'); // already used by the PNR and timetable lookups
    vi.setSystemTime(IST('2026-12-19T21:40:00'));
    await tick();
    expect(sdk.trackTrainV2).not.toHaveBeenCalled();
    expect((await api('GET', `/trips/${token}`)).body.dataNote).toBe('Live data unavailable, showing timetable');
  });

  it('recovery lists real onward trains with fares and seats, never sample trains', async () => {
    const token = await realTrip();
    vi.setSystemTime(IST('2026-12-19T23:00:00'));
    const rec = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(rec.sample).toBe(false);
    expect(JSON.stringify(rec)).not.toContain('SAMPLE');
    expect(rec.at).toBe('LKO');
    // after 05:00 + 20 min at LKO (75 min for Gomti Nagar / Aishbagh), Sunday then Monday
    expect(rec.onward.map((o: any) => `${o.trainNo}@${o.from}`)).toEqual(['14650@LKO', '15562@GTNR', '19725@ASH', '19725@ASH']);
    expect(rec.onward[0]).toMatchObject({ fares: { SL: 380 }, seats: { SL: 'AVAILABLE-0042' }, runsOnDate: true });
    expect(rec.onward[3].fares).toBeUndefined(); // fares for the top 3 only
    expect(sdk.getAvailability).toHaveBeenCalledTimes(3);
    expect(sdk.getAvailability).toHaveBeenCalledWith('14650', 'LKO', 'DBG', '20-12-2026', 'SL', 'GN'); // the ticket's class
    expect(sdk.fareLookup).not.toHaveBeenCalled(); // the availability answer carried the fare
    expect(rec.back).toEqual([]);
    expect(rec.checkedAt).toBe(IST('2026-12-19T23:00:00'));
    expect(rec.note).toBeUndefined();
  });

  it('recovery when the train API is down: no trains, no samples, an honest note', async () => {
    const token = await realTrip();
    sdk.searchTrainBetweenStations.mockResolvedValue({ success: false, error: 'Service unavailable', statusCode: 503 });
    const rec = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(rec.onward).toEqual([]);
    expect(rec.note).toMatch(/not available/);
    expect(JSON.stringify(rec)).not.toContain('SAMPLE');
  });

  it('a one-train trip: options for the train itself (other trains NDLS to LKO, a room, the refund before it leaves); once it has left, a room at LKO', async () => {
    const row = (no: string, dep: string, arr: string) => ({ train_no: no, train_name: `TRAIN ${no}`, classes_of_travel: '3A,SL', from_stn_code: 'NDLS', from_stn_name: 'NEW DELHI', to_stn_code: 'LKO', to_stn_name: 'LUCKNOW NR', from_time: dep, to_time: arr, travel_time: '08:00 hrs', running_days: '1111111', distance: '511', halts: 5 });
    sdk.searchTrainBetweenStations.mockImplementation(async (f: string, to: string) => (f === 'NDLS' && to === 'LKO' ? { success: true, data: [row('12004', '06:10', '12:40'), row('12554', '20:40', '05:00'), row('12230', '22:05', '06:10')] } : { success: true, data: [] }));
    const c = await api('POST', '/trips', { text: 'PNR 1111111111' });
    expect(c.status).toBe(201);
    const token = c.body.token as string;
    const rec = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(rec.none).toBeUndefined();
    expect(rec).toMatchObject({ single: true, at: 'NDLS', back: [], sample: false });
    // after now (12:00 + 20 min), never the booked run itself (tomorrow's 12554 is an option): 22:05 today, then tomorrow's
    expect(rec.onward.map((o: any) => `${o.trainNo}@${new Date(o.dep + 330 * 60_000).toISOString().slice(5, 16)}`)).toEqual(['12230@12-19T22:05', '12004@12-20T06:10', '12554@12-20T20:40', '12230@12-20T22:05']);
    // on time: no fare or seat calls (budget); the list is enough
    expect(sdk.getAvailability).not.toHaveBeenCalled();
    expect(rec.onward[0].fares).toBeUndefined();
    expect(rec.refund).toMatchObject({ deadline: IST('2026-12-19T20:40:00'), trainNo: '12554', linkedNeeded: false });
    expect(rec.refund.steps.join(' ')).toMatch(/more than three hours/);
    expect(rec.stay.retiringRoomUrl).toBeTruthy();
    // on the train: no list to board, a room where it arrives
    vi.setSystemTime(IST('2026-12-19T22:00:00'));
    const on = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(on).toMatchObject({ single: true, at: 'LKO', onward: [], noteCode: 'onBoard' });
  });

  const oneTrain = () => {
    const row = (no: string, dep: string, arr: string) => ({ train_no: no, train_name: `TRAIN ${no}`, classes_of_travel: '3A,SL', from_stn_code: 'NDLS', from_stn_name: 'NEW DELHI', to_stn_code: 'LKO', to_stn_name: 'LUCKNOW NR', from_time: dep, to_time: arr, travel_time: '08:00 hrs', running_days: '1111111', distance: '511', halts: 5 });
    sdk.searchTrainBetweenStations.mockImplementation(async (f: string, to: string) => (f === 'NDLS' && to === 'LKO' ? { success: true, data: [row('12004', '06:10', '12:40'), row('12554', '20:40', '05:00'), row('12230', '22:05', '06:10')] } : { success: true, data: [] }));
  };

  it('a one-train trip whose train is cancelled, opened after its departure time: still at the boarding station, other trains with fares, an automatic refund', async () => {
    oneTrain();
    const token = (await api('POST', '/trips', { text: 'PNR 1111111111' })).body.token as string;
    vi.setSystemTime(IST('2026-12-19T21:30:00'));
    const at = Date.now();
    store.set(`TRIP#${token}|OBS#${new Date(at).toISOString()}#L1`, { pk: `TRIP#${token}`, sk: `OBS#${new Date(at).toISOString()}#L1`, obs: { trainNo: '12554', at, delayMin: 0, source: 'feed', cancelled: true } });
    const rec = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(rec).toMatchObject({ single: true, at: 'NDLS' });
    expect(rec.noteCode).not.toBe('onBoard');
    expect(rec.onward.map((o: any) => o.trainNo)).toEqual(['12230', '12004', '12554', '12230']);
    expect(rec.refund).toMatchObject({ cancelled: true, trainNo: '12554' });
    expect(rec.refund.deadline).toBeUndefined();
    expect(rec.refund.steps[0]).toMatch(/cancelled.*refunded in full on its own/);
    expect(sdk.getAvailability).toHaveBeenCalled(); // in trouble: fares and seats for the top 3
    expect(rec.onward[0].fares).toEqual({ SL: 380 });
  });

  it('a one-train trip a week ahead: trains on the trip\'s own day and the next, a room for that night', async () => {
    vi.setSystemTime(IST('2026-12-12T10:00:00'));
    oneTrain();
    const token = (await api('POST', '/trips', { text: 'PNR 1111111111' })).body.token as string;
    const rec = (await api('GET', `/trips/${token}/recovery`)).body;
    expect(sdk.searchTrainBetweenStations.mock.calls.map((c: any[]) => c[2])).toEqual(['19-12-2026', '20-12-2026']);
    // 19 Dec 06:10 (before the booked train, same day) first; nothing on 12 or 13 Dec
    expect(rec.onward[0].dep).toBe(IST('2026-12-19T06:10:00'));
    expect(rec.stay.night).toBe(IST('2026-12-19T20:40:00'));
    expect(rec.refund.deadline).toBe(IST('2026-12-19T20:40:00'));
  });

  it('Plan B screens are shared per network: past the hourly share a 429, never more RailKit calls', async () => {
    oneTrain();
    const token = (await api('POST', '/trips', { text: 'PNR 1111111111' })).body.token as string;
    const codes: number[] = [];
    const fromIp = async () => (await handler({ requestContext: { http: { method: 'GET', sourceIp: '203.0.113.7' } }, rawPath: `/api/trips/${token}/recovery`, queryStringParameters: {} } as any) as any).statusCode;
    for (let i = 0; i < 31; i++) codes.push(await fromIp());
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes[30]).toBe(429);
  });
});
