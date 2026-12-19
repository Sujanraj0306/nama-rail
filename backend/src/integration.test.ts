// Cross-unit wiring: trips created, split and merged while signed in belong to the account (owner + "My trips").
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
vi.mock('./whatsapp', async (orig) => ({ ...(await orig<any>()), sendText: async () => true, sendTemplate: async () => true }));
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn() }));
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
import { store } from './testing/memdb';

const rail = await import('./rail');
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { load } = await import('./trips');
const { addDays, istDate } = await import('./search');
const { istToEpoch } = rail;

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const waMsg = (from: string, text: string) => ({ entry: [{ changes: [{ value: { messages: [{ from, text: { body: text } }] } }] }] });
async function signIn(phone10: string) {
  const s = await call('POST', '/auth/start', { phone: phone10 });
  await call('POST', '/whatsapp', waMsg('91' + phone10, s.body.waText));
  const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
  expect(v.status).toBe(200);
  return { authorization: `Bearer ${v.body.idToken}` };
}

const D = istDate(Date.now() + 3 * 86_400_000), D1 = addDays(D, 1), D9 = addDays(D, 9);
const stop = (code: string, lat: number, lon: number, date: string, arr?: string, dep?: string) =>
  ({ code, name: code, lat, lon, arr: arr ? istToEpoch(date, arr) : undefined, dep: dep ? istToEpoch(date, dep) : undefined });
const sched: Record<string, (d: string) => any> = {
  '12554': (d) => ({ source: 'railkit', runDate: d, stops: [stop('NDLS', 28.64, 77.22, d, undefined, '19:50'), stop('LJN', 26.83, 80.92, addDays(d, 1), '03:45', '04:05')] }),
  '15211': (d) => ({ source: 'railkit', runDate: d, stops: [stop('LJN', 26.83, 80.92, d, undefined, '10:00'), stop('DBG', 26.16, 85.91, d, '21:40', undefined)] }),
  // leaves Lucknow 10 min after 12554 arrives: a change that is already tight on paper
  '15000': (d) => ({ source: 'railkit', runDate: d, stops: [stop('LJN', 26.83, 80.92, d, undefined, '03:55'), stop('DBG', 26.16, 85.91, d, '13:00', undefined)] }),
};
const NDLS_LJN = { trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' };

describe('trips and accounts', () => {
  beforeEach(() => {
    store.clear();
    vi.mocked(rail.schedule).mockReset().mockImplementation(async (no: string, d: string) => sched[no]?.(d) ?? null);
  });

  it('signed in: a single trip and grouped trips are all owned and listed in My trips; anonymous trips have no owner', async () => {
    const a = await signIn('9876543210');
    const one = await call('POST', '/trips', { trains: [NDLS_LJN] }, a);
    expect(one.status).toBe(201);
    expect((await load(one.body.token))!.owner).toBe('+919876543210');
    const two = await call('POST', '/trips', { trains: [NDLS_LJN, { trainNo: '15211', date: D9, from: 'LJN', to: 'DBG' }] }, a);
    expect(two.body.trips).toHaveLength(2);
    // the first train is the trip the account already has: that trip comes back, not a copy (no duplicates)
    expect(two.body.trips[0]).toMatchObject({ token: one.body.token, duplicate: true });
    expect(two.body.duplicate).toBeUndefined();
    for (const x of two.body.trips) expect((await load(x.token))!.owner).toBe('+919876543210');
    const mine = (await call('GET', '/me/trips', undefined, a)).body.trips.map((x: any) => x.token).sort();
    expect(mine).toEqual(two.body.trips.map((x: any) => x.token).sort());

    const anon = await call('POST', '/trips', { trains: [NDLS_LJN], owner: '+919876543210' }, { authorization: 'Bearer forged' });
    expect(anon.status).toBe(201);
    expect((await load(anon.body.token))!.owner).toBeUndefined();
  });

  it('split: the new trip is owned and listed too; merge keeps it in My trips; deleting the account clears the owner', async () => {
    const a = await signIn('9876543210');
    const t = (await call('POST', '/trips', { trains: [NDLS_LJN, { trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }] }, a)).body.token;
    // a trip of an account changes only for that account: the link alone is not enough
    expect((await call('POST', `/trips/${t}/split`, { legId: 'L2' })).status).toBe(403);
    const s = await call('POST', `/trips/${t}/split`, { legId: 'L2' }, a);
    expect(s.status).toBe(200);
    expect((await load(s.body.token))!.owner).toBe('+919876543210');
    expect((await call('GET', '/me/trips', undefined, a)).body.trips.map((x: any) => x.token).sort()).toEqual([t, s.body.token].sort());
    const m = await call('POST', '/trips/merge', { tokens: [t, s.body.token] }, a);
    expect(m.status).toBe(200);
    expect((await call('GET', '/me/trips', undefined, a)).body.trips.map((x: any) => [x.token, x.legs])).toEqual([[t, 2]]);
    expect((await call('DELETE', '/me', undefined, a)).status).toBe(200);
    expect((await load(t))!.owner).toBeUndefined();
    expect(JSON.stringify([...store.values()].filter((r) => r.pk.startsWith('TRIP#')))).not.toContain('9876543210');
  });

  it('tick: no live calls and no alerts before tracking starts; after POST /track the level alert goes out', async () => {
    vi.mocked(rail.liveFeed).mockReset().mockResolvedValue({ obs: null, failed: false });
    const c = await call('POST', '/trips', { trains: [NDLS_LJN, { trainNo: '15000', date: D1, from: 'LJN', to: 'DBG' }] });
    expect(c.body.trips).toHaveLength(1);
    await tick();
    let t = (await load(c.body.token))!;
    expect(t.alerts).toEqual([]);
    expect(rail.liveFeed).not.toHaveBeenCalled();
    await call('POST', `/trips/${c.body.token}/track`);
    await tick();
    t = (await load(c.body.token))!;
    expect(t.alerts.map((a) => [a.at, a.kind])).toEqual([['LJN', 'worse']]);
    expect(rail.liveFeed).not.toHaveBeenCalled(); // tracking, but the trains are days away: outside their live window
  });
});
