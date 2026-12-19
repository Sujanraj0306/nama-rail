import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const sdk = vi.hoisted(() => ({ configure: vi.fn(), checkPNRStatus: vi.fn(), getTrainInfo: vi.fn(), trackTrainV2: vi.fn(), searchTrainBetweenStations: vi.fn(), fareLookup: vi.fn(), getAvailability: vi.fn() }));
vi.mock('railkit', () => sdk);
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
import { call, resetPause } from './railkit';
import { usage } from './budget';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${name}`, import.meta.url), 'utf8'));
const fareArgs = (d: string) => ['19165', 'LKO', 'DBG', d, 'SL', 'GN'];

describe('railkit wrapper', () => {
  beforeEach(() => { store.clear(); resetPause(); vi.clearAllMocks(); vi.stubEnv('RAPIDAPI_KEY', 'test-key-not-real'); vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it('no key: returns null without calling the SDK or touching the database', async () => {
    vi.stubEnv('RAPIDAPI_KEY', '');
    expect(await call('getTrainInfo', ['12554'], 60)).toBeNull();
    expect(sdk.getTrainInfo).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('cache hit avoids the SDK call; an expired entry calls again; every call is counted', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-18T12:00:00+05:30'), toFake: ['Date'] });
    sdk.getTrainInfo.mockResolvedValue(fx('train-info-12554.json'));
    const a = await call('getTrainInfo', ['12554'], 60);
    const b = await call('getTrainInfo', ['12554'], 60);
    expect(a).toMatchObject({ ok: true, cached: false });
    expect(b).toMatchObject({ ok: true, cached: true });
    expect(b?.ok && b.data.route[0].stnCode).toBe('NDLS');
    expect(sdk.getTrainInfo).toHaveBeenCalledTimes(1);
    expect(sdk.getTrainInfo).toHaveBeenCalledWith('12554');
    expect(store.has('RKCACHE#getTrainInfo#12554|V')).toBe(true);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await call('getTrainInfo', ['12554'], 60)).toMatchObject({ ok: true, cached: false });
    expect(sdk.getTrainInfo).toHaveBeenCalledTimes(2);
    expect(await usage()).toMatchObject({ month: 2, day: 2 });
    expect(store.has('RAILKIT|M#2026-12')).toBe(true);
    expect(store.has('RAILKIT|D#2026-12-18')).toBe(true);
  });

  it('budget: stops at 90% of RAILKIT_MONTHLY_LIMIT without calling the SDK; cached answers still work', async () => {
    vi.stubEnv('RAILKIT_MONTHLY_LIMIT', '10'); // 90% = 9 calls
    sdk.fareLookup.mockResolvedValue(fx('fare-ok.synthetic.json'));
    for (let d = 10; d < 19; d++) expect((await call('fareLookup', fareArgs(`${d}-12-2026`), 900))?.ok).toBe(true);
    expect(await call('fareLookup', fareArgs('30-12-2026'), 900)).toMatchObject({ ok: false, reason: 'budget' });
    expect(sdk.fareLookup).toHaveBeenCalledTimes(9);
    expect(await usage()).toMatchObject({ month: 9, limit: 10, cap: 9 });
    expect(await call('fareLookup', fareArgs('10-12-2026'), 900)).toMatchObject({ ok: true, cached: true });
  });

  it('budget: a day can use at most RAILKIT_DAILY_LIMIT calls (default a tenth of the month), so one bad day cannot use up the month', async () => {
    vi.stubEnv('RAILKIT_DAILY_LIMIT', '3');
    sdk.fareLookup.mockResolvedValue(fx('fare-ok.synthetic.json'));
    for (let d = 10; d < 13; d++) expect((await call('fareLookup', fareArgs(`${d}-12-2026`), 900))?.ok).toBe(true);
    expect(await call('fareLookup', fareArgs('20-12-2026'), 900)).toMatchObject({ ok: false, reason: 'budget' });
    expect(sdk.fareLookup).toHaveBeenCalledTimes(3);
    vi.unstubAllEnvs(); vi.stubEnv('RAPIDAPI_KEY', 'test-key-not-real');
    const { dailyCap } = await import('./budget');
    expect(dailyCap()).toBe(1800); // 20000 a month (Scale plan): 18000 usable, 1800 a day
  });

  it('timeouts and thrown errors fail soft', async () => {
    sdk.trackTrainV2.mockReturnValue(new Promise(() => {}));
    expect(await call('trackTrainV2', ['12554', '17-12-2026'], 300, { timeoutMs: 20 })).toMatchObject({ ok: false, reason: 'timeout' });
    sdk.getAvailability.mockRejectedValue(new Error('socket hang up'));
    expect(await call('getAvailability', fareArgs('20-12-2026'), 900)).toMatchObject({ ok: false, reason: 'error' });
  });

  it('a definite API answer is cached briefly; rate limits and server errors are not', async () => {
    sdk.fareLookup.mockResolvedValue(fx('fare-error.json'));
    expect(await call('fareLookup', fareArgs('20-12-2026'), 900)).toMatchObject({ ok: false, reason: 'api', error: expect.stringMatching(/No valid Profile/) });
    expect(await call('fareLookup', fareArgs('20-12-2026'), 900)).toMatchObject({ ok: false, reason: 'api' });
    expect(sdk.fareLookup).toHaveBeenCalledTimes(1);
    sdk.getAvailability.mockResolvedValue({ success: false, error: 'Service unavailable', statusCode: 503 });
    await call('getAvailability', fareArgs('20-12-2026'), 900);
    await call('getAvailability', fareArgs('20-12-2026'), 900);
    expect(sdk.getAvailability).toHaveBeenCalledTimes(2);
    // RailKit's real "Unable to Process the request" for a fresh PNR (no status code): asked again next time
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-unable.real.json'));
    await call('checkPNRStatus', ['1234567890'], 600);
    await call('checkPNRStatus', ['1234567890'], 600);
    expect(sdk.checkPNRStatus).toHaveBeenCalledTimes(2);
  });

  it('quota used up: no RailKit call for an hour (shared through the table, nothing counted); a rate limit pauses a minute', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-19T00:30:00+05:30'), toFake: ['Date'] });
    sdk.searchTrainBetweenStations.mockResolvedValue({ success: false, error: 'You have exceeded the MONTHLY quota for Requests on your current plan, BASIC.', statusCode: 429 });
    expect(await call('searchTrainBetweenStations', ['MDU', 'SBC', '22-12-2026'], 900)).toMatchObject({ ok: false, reason: 'api' });
    const month = (await usage()).month;
    expect(store.get('RAILKIT|OFF')).toMatchObject({ why: 'quota' });
    resetPause(); // another Lambda instance: it reads the row
    expect(await call('searchTrainBetweenStations', ['MDU', 'MAS', '22-12-2026'], 900)).toMatchObject({ ok: false, reason: 'budget' });
    expect(await call('getTrainInfo', ['12651'], 60)).toMatchObject({ ok: false, reason: 'budget' });
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledTimes(1);
    expect(sdk.getTrainInfo).not.toHaveBeenCalled();
    expect((await usage()).month).toBe(month);
    expect(vi.mocked(console.log).mock.calls.map((c) => c[0])).toContain('railkit off quota 60m');
    vi.setSystemTime(Date.now() + 61 * 60_000);
    sdk.getTrainInfo.mockResolvedValue(fx('train-info-12554.json'));
    expect(await call('getTrainInfo', ['12554'], 60)).toMatchObject({ ok: true });
    sdk.getAvailability.mockResolvedValue({ success: false, error: 'Too many requests', statusCode: 429 });
    await call('getAvailability', fareArgs('20-12-2026'), 900);
    expect(await call('getAvailability', fareArgs('21-12-2026'), 900)).toMatchObject({ reason: 'budget' });
    vi.setSystemTime(Date.now() + 61_000);
    await call('getAvailability', fareArgs('21-12-2026'), 900);
    expect(sdk.getAvailability).toHaveBeenCalledTimes(2);
  });

  it('one log line per SDK call, with no key and no PNR digits anywhere', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    sdk.checkPNRStatus.mockResolvedValue(fx('pnr-flushed.json'));
    expect(await call('checkPNRStatus', ['8123456789'], 600)).toMatchObject({ ok: false, reason: 'api' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^railkit checkPNRStatus \d+ fail month=1 api$/);
    const everything = JSON.stringify(log.mock.calls) + JSON.stringify([...store.entries()]);
    expect(everything).not.toContain('8123456789');
    expect(everything).not.toContain('test-key-not-real');
  });
});
