import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const sdk = vi.hoisted(() => ({ configure: vi.fn(), checkPNRStatus: vi.fn(), getTrainInfo: vi.fn(), trackTrainV2: vi.fn(), searchTrainBetweenStations: vi.fn(), fareLookup: vi.fn(), getAvailability: vi.fn() }));
vi.mock('railkit', () => sdk);
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
import { availability, fare, legFromPnr, within, liveFeed, platformOf, parseBetween, parsePnr, parseSchedule, parseTrack, pnrDate, pnrLookup, pnrNotFound, pnrStatus, schedule, seats, trainsBetween } from './rail';

// Real RailKit responses (fixtures/railkit/*.json) unless the file name says synthetic.
const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${name}`, import.meta.url), 'utf8'));
const IST = (s: string) => Date.parse(s + '+05:30');

beforeEach(() => { store.clear(); vi.clearAllMocks(); vi.stubEnv('RAPIDAPI_KEY', 'test-key-not-real'); vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('trains between stations (real LKO→DBG response)', () => {
  const data = fx('between-LKO-DBG.json').data;
  it('IST epochs, arrival day from travel time, bookable classes only, same-city stations kept', () => {
    const list = parseBetween(data, '2026-12-20'); // a Sunday
    expect(list.map((t) => t.trainNo)).toEqual(['19165', '14650', '15562', '19725']);
    const s = list[0];
    expect(s).toMatchObject({ trainName: 'SABARMATI EXP', from: 'LKO', to: 'DBG', durationMin: 18 * 60 + 15, runsOnDate: true, classes: ['1A', '2A', '3A', '3E', 'SL'] });
    expect(s.dep).toBe(IST('2026-12-20T01:10:00'));
    expect(s.arr).toBe(IST('2026-12-20T19:25:00'));
    const ab = list.find((t) => t.trainNo === '15562')!;
    expect(ab.from).toBe('GTNR');
    expect(ab.arr).toBe(IST('2026-12-21T01:50:00'));
    expect(list.every((t) => t.runsOnDate)).toBe(true);
  });
  it('runsOnDate from running_days (Mon..Sun)', () => {
    const sat = parseBetween(data, '2026-12-19');
    expect(sat.filter((t) => t.runsOnDate).map((t) => t.trainNo)).toEqual([]);
    const tue = parseBetween(data, '2026-12-22');
    expect(tue.filter((t) => t.runsOnDate).map((t) => t.trainNo)).toEqual(['19165', '14650', '19725']);
  });
  it('through the SDK with the date as DD-MM-YYYY; failure is an empty list', async () => {
    sdk.searchTrainBetweenStations.mockResolvedValue(fx('between-LKO-DBG.json'));
    expect(await trainsBetween('LKO', 'DBG', '2026-12-20')).toHaveLength(4);
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledWith('LKO', 'DBG', '20-12-2026');
    sdk.searchTrainBetweenStations.mockRejectedValue(new Error('down'));
    expect(await trainsBetween('LKO', 'NDLS', '2026-12-20')).toEqual([]);
  });
});

describe('timetable (real getTrainInfo 12554)', () => {
  const data = fx('train-info-12554.json').data;
  it('IST epochs from day and HH:MM, origin has no arrival', () => {
    const s = parseSchedule(data, '2026-12-17')!;
    expect(s.source).toBe('railkit');
    expect(s.runDate).toBe('2026-12-17');
    expect(s.trainName).toBe('VAISHALI EXP');
    expect(s.stops.map((x) => x.code)).toEqual(['NDLS', 'GZB', 'ALJN', 'TDL']);
    expect(s.stops[0]).toMatchObject({ name: 'NEW DELHI', arr: undefined, dep: IST('2026-12-17T20:40:00') });
    expect(s.stops[1]).toMatchObject({ arr: IST('2026-12-17T21:23:00'), dep: IST('2026-12-17T21:25:00') });
    expect(s.stops[3].arr).toBe(IST('2026-12-17T23:38:00'));
  });
  it('a ticket date at a day-2 station maps back to the run start; unknown codes use route coordinates', () => {
    const route = [
      { stnCode: 'NDLS', arrival: '--', departure: '22:00', day: '1', coordinates: { latitude: 28.6, longitude: 77.2 } },
      { stnCode: 'ZZZQ', stnName: 'New Halt', arrival: '23:50', departure: '00:05', day: '1', coordinates: { latitude: 27.5, longitude: 78.1 } },
      { stnCode: 'LKO', arrival: '06:30', departure: '--', day: '2', coordinates: { latitude: 26.8, longitude: 80.9 } },
    ];
    const s = parseSchedule({ route }, '2026-12-18', 'ZZZQ')!;
    expect(s.runDate).toBe('2026-12-17');
    expect(s.stops[1]).toMatchObject({ name: 'New Halt', lat: 27.5, lon: 78.1, arr: IST('2026-12-17T23:50:00'), dep: IST('2026-12-18T00:05:00') });
    expect(s.stops[2].arr).toBe(IST('2026-12-18T06:30:00'));
  });
  it('through the SDK, cached for 30 days: a second trip on the same train costs no call', async () => {
    sdk.getTrainInfo.mockResolvedValue(fx('train-info-12554.json'));
    expect((await schedule('12554', '2026-12-19'))?.stops[0].dep).toBe(IST('2026-12-19T20:40:00'));
    expect((await schedule('12554', '2026-12-20', 'GZB'))?.stops[1].dep).toBe(IST('2026-12-20T21:25:00'));
    expect(sdk.getTrainInfo).toHaveBeenCalledTimes(1);
  });
});

describe('live status (trackTrainV2)', () => {
  const route = [
    { stnCode: 'NDLS', status: 'passed', arrival: { scheduled: '20:40 17-Dec', actual: 'SRC' }, departure: { scheduled: '20:40 17-Dec', actual: '20:52 17-Dec', delay: 12 } },
    { stnCode: 'GZB', status: 'passed', arrival: { scheduled: '21:23 17-Dec', actual: '21:58 17-Dec' }, departure: { scheduled: '21:25 17-Dec', actual: '22:05 17-Dec' } },
    { stnCode: 'ALJN', status: 'at-station', arrival: { scheduled: '22:33 17-Dec', actual: '23:20 17-Dec' }, departure: { scheduled: '22:35 17-Dec', actual: null } },
    { stnCode: 'TDL', status: 'upcoming', arrival: { scheduled: '23:38 17-Dec', actual: null }, departure: { scheduled: '23:40 17-Dec', actual: null } },
  ];
  it('real response that is not live (isLive false, last update a day old): no reading, never "on time"', async () => {
    const d = fx('track-v2-12554.json').data, asked = IST('2026-12-18T20:16:00');
    expect(parseTrack('12554', '2026-12-17', d, asked)).toBeNull();
    expect(parseTrack('12554', '2026-12-17', { ...d, isLive: undefined }, asked)).toBeNull(); // last update 23.5 h old
    expect(parseTrack('12554', '2026-12-17', { ...d, isLive: true, lastUpdatedAt: 'Dec 18, 2026, 19:50' }, asked)).toMatchObject({ delayMin: 0 });
    sdk.trackTrainV2.mockResolvedValue(fx('track-v2-12554.json'));
    expect(await liveFeed('12554', '2026-12-17', undefined, asked)).toMatchObject({ obs: null, failed: true, reason: 'stale' });
  });
  it('synthetic running train: delay at the last reached stop, plus the passenger’s actual departure and arrival', () => {
    const o = parseTrack('12554', '2026-12-17', { route }, 5, { from: 'NDLS', to: 'ALJN' })!;
    expect(o.delayMin).toBe(47);
    expect(o.departedAt).toBe(IST('2026-12-17T20:52:00'));
    expect(o.arrivedAt).toBe(IST('2026-12-17T23:20:00'));
    const before = parseTrack('12554', '2026-12-17', { route: route.slice(0, 2).concat({ ...route[2], status: 'upcoming' }) }, 5, { from: 'GZB', to: 'ALJN' })!;
    expect(before).toMatchObject({ delayMin: 40, departedAt: IST('2026-12-17T22:05:00') });
    expect(before.arrivedAt).toBeUndefined();
  });
  it('real Scale-plan answer (Dec 2026): reached stops say "arrived", platforms kept, delay from the feed when no actual times', () => {
    const d = fx('live-12637.scale.json').data;
    expect(new Set(d.route.map((r: any) => r.status))).toEqual(new Set(['arrived']));
    // mid-run copy of the real answer: reached up to Tiruchchirappalli (real actual departure 02:53 for 02:50)
    const tpj = d.route.findIndex((r: any) => r.stnCode === 'TPJ');
    const mid = { ...d, isLive: true, lastUpdatedAt: 'Dec 19, 2026, 02:10', currentLocation: { ...d.currentLocation, stnCode: 'TPJ', delayMinutes: 14 },
      route: d.route.map((r: any, i: number) => (i > tpj ? { ...r, status: 'upcoming' } : r)) };
    const o = parseTrack('12637', '2026-12-18', mid, IST('2026-12-19T02:15:00'), { from: 'MS', to: 'MDU' })!;
    expect(o.delayMin).toBe(3);
    expect(o.arrivedAt).toBeUndefined();
    // no actual times at any reached stop: the feed's own figure
    const bare = { ...mid, route: mid.route.map((r: any) => ({ ...r, arrival: { scheduled: r.arrival.scheduled }, departure: { scheduled: r.departure.scheduled } })) };
    expect(parseTrack('12637', '2026-12-18', bare, IST('2026-12-19T02:15:00'))!.delayMin).toBe(14);
    // with actual times at the last reached stop the delay comes from them
    const withActual = { ...mid, route: mid.route.map((r: any) => (r.stnCode === 'TPJ' ? { ...r, departure: { scheduled: '02:00 19-Dec', actual: '02:21 19-Dec' } } : r)) };
    expect(parseTrack('12637', '2026-12-18', withActual, IST('2026-12-19T02:15:00'))!.delayMin).toBe(21);
    // finished run (isLive false): no reading
    expect(parseTrack('12637', '2026-12-18', d, IST('2026-12-19T08:23:00'))).toBeNull();
    // last halt reached and the passenger's platforms, as the feed gives them (Egmore 4; Madurai has none in this answer)
    expect(o.lastStn).toBe('TPJ');
    const pf = parseTrack('12637', '2026-12-18', mid, IST('2026-12-19T02:15:00'), { from: 'MS', to: 'TBM' })!;
    expect(pf.platforms).toEqual({ MS: '4', TBM: '7' });
  });
  it('real PNR answer (Current Booking, class 2S, month-first dates) parses', () => {
    const p = parsePnr('0000000000', fx('pnr-ok.real-2s.json').data)!;
    expect(p).toMatchObject({ trainNo: '12676', trainName: 'KOVAI SF EXP', from: 'CBE', to: 'ED', date: '2026-12-19', cls: '2S', chartPrepared: true, status: 'CNF' });
    expect(p.schedDep).toBe(IST('2026-12-19T15:15:00'));
    expect(p.schedArr).toBe(IST('2026-12-19T16:40:00'));
  });
  it('platforms: the timetable\'s per stop; 0, blanks and dashes are not platforms', () => {
    const s = parseSchedule(fx('info-12637.scale.json').data, '2026-12-18')!;
    expect(s.stops.find((x) => x.code === 'MS')?.platform).toBe('4');
    expect(platformOf(0)).toBeUndefined(); expect(platformOf('--')).toBeUndefined(); expect(platformOf(' ')).toBeUndefined(); expect(platformOf('1A')).toBe('1A');
  });
  it('not started is null; cancelled is flagged; feed delay used when no stop has times; New Year rollover', () => {
    expect(parseTrack('1', '2026-12-17', { route: [route[3]] }, 1)).toBeNull();
    expect(parseTrack('1', '2026-12-17', { status: 'Cancelled', route: [] }, 1)).toMatchObject({ cancelled: true });
    expect(parseTrack('1', '2026-12-17', { route: [{ stnCode: 'X', status: 'passed', arrival: {}, departure: {} }], delayMinutes: 33 }, 1)?.delayMin).toBe(33);
    expect(parseTrack('1', '2026-12-31', { route: [{ stnCode: 'X', status: 'passed', departure: { scheduled: '23:50 31-Dec', actual: '00:20 01-Jan' } }] }, 1)?.delayMin).toBe(30);
  });
  it('no call for a run that has not started or is too old; a failed source is reported as failed', async () => {
    const now = IST('2026-12-18T12:00:00');
    expect(await liveFeed('12554', '2026-12-19', undefined, now)).toEqual({ obs: null, failed: false });
    expect(await liveFeed('12554', '2026-12-10', undefined, now)).toEqual({ obs: null, failed: false });
    expect(sdk.trackTrainV2).not.toHaveBeenCalled();
    sdk.trackTrainV2.mockResolvedValue(fx('track-v1-not-available.json'));
    expect(await liveFeed('12554', '2026-12-17', undefined, now)).toMatchObject({ obs: null, failed: true, reason: 'api' });
    expect(sdk.trackTrainV2).toHaveBeenCalledWith('12554', '17-12-2026');
    vi.stubEnv('RAPIDAPI_KEY', '');
    expect(await liveFeed('12554', '2026-12-18', undefined, now)).toMatchObject({ obs: null, failed: true, reason: 'no-key' });
  });
});

describe('PNR', () => {
  it('dates in the documented and plain formats', () => {
    expect(pnrDate('22 Aug 2026, 04:35:00 pm')).toEqual({ ymd: '2026-08-22', at: IST('2026-08-22T16:35:00') });
    expect(pnrDate('20 Dec 2026, 12:10:00 am')?.at).toBe(IST('2026-12-20T00:10:00'));
    expect(pnrDate('19-12-2026')).toEqual({ ymd: '2026-12-19' });
    // RailKit's real answers are month first (19 Dec 2026)
    expect(pnrDate('Dec 19, 2026 3:15:00 PM')).toEqual({ ymd: '2026-12-19', at: IST('2026-12-19T15:15:00') });
    expect(pnrDate('Dec 19, 2026 12:05:00 AM')?.at).toBe(IST('2026-12-19T00:05:00'));
    expect(pnrDate('2026-12-19')).toEqual({ ymd: '2026-12-19' });
    expect(pnrDate('soon')).toBeUndefined();
  });
  it('synthetic success: parsed, and no coach, berth or booking details are kept', async () => {
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-ok.synthetic.json'));
    const p = await pnrStatus('1111111111');
    expect(p).toMatchObject({ pnr: '1111111111', trainNo: '12554', trainName: 'VAISHALI EXP', from: 'NDLS', to: 'LKO', date: '2026-12-19', cls: 'SL', chartPrepared: false, status: 'CNF' });
    expect(p!.schedDep).toBe(IST('2026-12-19T20:40:00'));
    expect(p!.schedArr).toBe(IST('2026-12-20T05:00:00'));
    const stored = JSON.stringify([...store.entries()]);
    expect(stored).not.toMatch(/S4|berth|details|bookingDate|1111111111/);
  });
  it('lookup outcomes: ok, a definite not-found, and unavailable (transient, timeout-like, no key, new shape)', async () => {
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-ok.real-2s.json'));
    expect(await pnrLookup('1212121212')).toMatchObject({ ok: true, info: { trainNo: '12676', from: 'CBE', to: 'ED', cls: '2S' } });
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-flushed.json'));
    expect(await pnrLookup('2323232323')).toMatchObject({ ok: false, why: 'not-found', reason: 'api', error: 'Flushed Pnr Or Pnr Not Yet Generated' });
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-unable.real.json'));
    expect(await pnrLookup('3434343434')).toMatchObject({ ok: false, why: 'unavailable', reason: 'api' });
    sdk.checkPNRStatus.mockResolvedValue({ success: true, data: { train: { number: '12676' }, journey: { when: 'later' } } });
    expect(await pnrLookup('4545454545')).toMatchObject({ ok: false, why: 'unavailable', reason: 'parse' });
    sdk.checkPNRStatus.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    expect(await pnrLookup('5656565656')).toMatchObject({ ok: false, why: 'unavailable', reason: 'error' });
    vi.stubEnv('RAPIDAPI_KEY', '');
    expect(await pnrLookup('6767676767')).toMatchObject({ ok: false, why: 'unavailable', reason: 'off' });
    // the logs carry masked PNRs only
    const logged = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(logged).toMatch(/pnr ••••23 not-found api "Flushed Pnr/);
    expect(logged).not.toMatch(/\d{10}/);
  });
  it('not-found words; pnrStatus tells callers who listen why it failed', async () => {
    expect(['Flushed Pnr Or Pnr Not Yet Generated', 'PNR not found', 'Invalid PNR', 'PNR is invalid'].every(pnrNotFound)).toBe(true);
    expect(['Unable to Process the request, please report..,!!!', 'timeout', undefined].some(pnrNotFound)).toBe(false);
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-flushed.json'));
    const why: string[] = [];
    expect(await pnrStatus('7878787878', { onFail: (f) => why.push(f.why) })).toBeNull();
    expect(why).toEqual(['not-found']);
  });
  it('flushed PNR (real error) is null', async () => {
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-flushed.json'));
    expect(await pnrStatus('2222222222')).toBeNull();
    expect(parsePnr('1', { train: { number: 'x' } })).toBeNull();
  });
  it('leg from a PNR and the timetable: stops between boarding and destination, run date kept', () => {
    const p = parsePnr('1111111111', { ...fx('pnr-ok.synthetic.json').data, journey: { ...fx('pnr-ok.synthetic.json').data.journey, destination: { code: 'TDL' }, arrivalDate: '19 Dec 2026, 11:38:00 pm' } })!;
    const s = parseSchedule(fx('train-info-12554.json').data, p.date, p.from)!;
    const l = legFromPnr(p, 'L1', s.stops, s.runDate);
    expect(l).toMatchObject({ trainNo: '12554', from: 'NDLS', to: 'TDL', schedDep: IST('2026-12-19T20:40:00'), schedArr: IST('2026-12-19T23:38:00'), cls: 'SL', runDate: '2026-12-19', scheduleSource: 'railkit' });
    expect(l.stops?.map((x) => x.code)).toEqual(['NDLS', 'GZB', 'ALJN', 'TDL']);
    // timetable read for the wrong day: trust the ticket's date
    const off = parseSchedule(fx('train-info-12554.json').data, '2026-12-18')!;
    expect(legFromPnr(p, 'L1', off.stops, off.runDate)).toMatchObject({ schedDep: IST('2026-12-19T20:40:00'), runDate: '2026-12-19' });
  });
});

describe('fares and seats', () => {
  it('synthetic fare and availability; the availability answer carries the fare too', async () => {
    sdk.fareLookup.mockResolvedValue(fx('fare-ok.synthetic.json'));
    sdk.getAvailability.mockResolvedValue(fx('seats-ok.synthetic.json'));
    expect(await fare('14650', 'LKO', 'DBG', '2026-12-20', 'SL')).toBe(380);
    expect(sdk.fareLookup).toHaveBeenCalledWith('14650', 'LKO', 'DBG', '20-12-2026', 'SL', 'GN');
    expect(await seats('14650', 'LKO', 'DBG', '2026-12-20', 'SL')).toBe('AVAILABLE-0042');
    expect(await availability('14650', 'LKO', 'DBG', '2026-12-20', 'SL')).toEqual({ seats: 'AVAILABLE-0042', fare: 380 });
    expect(sdk.getAvailability).toHaveBeenCalledTimes(1); // cached
  });
  it('real error answers mean "not shown", not an error', async () => {
    sdk.fareLookup.mockResolvedValue(fx('fare-error.json'));
    sdk.getAvailability.mockResolvedValue(fx('seats-error.json'));
    expect(await fare('19165', 'LKO', 'DBG', '2026-12-21', 'SL')).toBeUndefined();
    expect(await seats('19165', 'LKO', 'DBG', '2026-12-21', 'SL')).toBeUndefined();
  });
});

describe('within (request deadline)', () => {
  it('returns the value in time, undefined after the deadline', async () => {
    expect(await within(Promise.resolve(7), 1000)).toBe(7);
    expect(await within(new Promise(() => {}), 10)).toBeUndefined();
  });
});
