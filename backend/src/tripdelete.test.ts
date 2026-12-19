// Deleting a trip (DELETE /trips/:token: who may, which rows go) and no duplicate trips for the same account or phone.
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
vi.mock('./whatsapp', async (orig) => ({
  ...(await orig<any>()),
  sendText: async () => true, sendButtons: async () => true, sendTemplate: async () => true,
}));
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn() }));
vi.mock('./llm', async (orig) => ({ ...(await orig<any>()), pnrsFromImage: vi.fn(async () => ['1111111111']), ticketsFromDocument: vi.fn(async () => ({ pnrs: ['1111111111'], tickets: [] })) }));
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
import { store } from './testing/memdb';

const rail = await import('./rail');
const { handler } = await import('./handlers/api');
const { load } = await import('./trips');
const { addDays, istDate } = await import('./search');
const { istToEpoch } = rail;

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method, sourceIp: '203.0.113.9' } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} } as any);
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
const D = istDate(Date.now() + 3 * 86_400_000), D1 = addDays(D, 1);
const stop = (code: string, lat: number, lon: number, date: string, arr?: string, dep?: string) =>
  ({ code, name: code, lat, lon, arr: arr ? istToEpoch(date, arr) : undefined, dep: dep ? istToEpoch(date, dep) : undefined });
const sched: Record<string, (d: string) => any> = {
  '12554': (d) => ({ source: 'railkit', runDate: d, stops: [stop('NDLS', 28.64, 77.22, d, undefined, '19:50'), stop('LJN', 26.83, 80.92, addDays(d, 1), '03:45', '04:05')] }),
  '15211': (d) => ({ source: 'railkit', runDate: d, stops: [stop('LJN', 26.83, 80.92, d, undefined, '10:00'), stop('DBG', 26.16, 85.91, d, '21:40', undefined)] }),
};
const ONE = [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }];
const TWO = [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }];
const DEV = 'dev_AbCdEf123456789xyz', DEV2 = 'dev_ZyXwVu987654321abc';
const dev = (d: string) => ({ 'x-device-id': d });
const rowsOf = (token: string) => [...store.values()].filter((r) => JSON.stringify(r).includes(token));

beforeEach(() => {
  store.clear();
  vi.mocked(rail.schedule).mockReset().mockImplementation(async (no: string, d: string) => sched[no]?.(d) ?? null);
  vi.mocked(rail.pnrStatus).mockReset().mockImplementation(async (p: string) => ({ pnr: p, trainNo: '12554', from: 'NDLS', to: 'LJN', date: D }) as any);
});

describe('DELETE /trips/:token: who may delete', () => {
  it("a trip of an account: only that account; another account, the phone alone, the family link and no sign-in can't", async () => {
    const owner = await signIn('9876543210'), other = await signIn('9123456789');
    const c = await call('POST', '/trips', { trains: TWO }, { ...owner, ...dev(DEV) });
    const tok = c.body.token, fam = (await load(tok))!.family!;
    expect((await call('GET', `/trips/${tok}`, undefined, { ...owner, ...dev(DEV) })).body.canDelete).toBe(true);
    expect((await call('GET', `/trips/${tok}`, undefined, dev(DEV))).body.canDelete).toBe(false);
    for (const h of [other, dev(DEV), {}]) {
      const r = await call('DELETE', `/trips/${tok}`, undefined, h);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('delete-not-allowed');
    }
    expect((await call('DELETE', `/trips/${fam}`, undefined, owner)).status).toBe(404); // the family token is not a trip token
    expect((await call('GET', `/f/${fam}`)).body.canDelete).toBeUndefined();
    expect(await load(tok)).toBeTruthy();
    const r = await call('DELETE', `/trips/${tok}`, undefined, owner);
    expect(r).toEqual({ status: 200, body: { deleted: true } });
    expect(await load(tok)).toBeUndefined();
  });

  it('a trip without an account: only the phone that made it', async () => {
    const tok = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    expect((await call('GET', `/trips/${tok}`, undefined, dev(DEV))).body.canDelete).toBe(true);
    expect((await call('GET', `/trips/${tok}`, undefined, dev(DEV2))).body.canDelete).toBe(false);
    expect((await call('DELETE', `/trips/${tok}`, undefined, dev(DEV2))).status).toBe(403);
    expect((await call('DELETE', `/trips/${tok}`)).status).toBe(403);
    expect((await call('DELETE', `/trips/${tok}`, undefined, await signIn('9123456789'))).status).toBe(403);
    expect((await call('DELETE', `/trips/${tok}`, undefined, dev(DEV))).status).toBe(200);
  });

  it('an old trip with neither account nor phone: whoever holds its link (as split and merge); never an old demo', async () => {
    const tok = (await call('POST', '/trips', { trains: ONE })).body.token;
    expect((await call('DELETE', `/trips/${tok}`)).status).toBe(200);
    const demo = (await call('POST', '/trips', { demo: true })).body.token;
    expect((await call('DELETE', `/trips/${demo}`)).status).toBe(403);
  });

  it('the demo: its maker may delete it, nobody else', async () => {
    const tok = (await call('POST', '/trips', { demo: true }, dev(DEV))).body.token;
    expect((await call('DELETE', `/trips/${tok}`, undefined, dev(DEV2))).status).toBe(403);
    expect((await call('DELETE', `/trips/${tok}`, undefined, dev(DEV))).status).toBe(200);
  });

  it('every row of the trip goes (META, ACTIVE, CODE, FAMILY, PUSH, WA, index, account link); a second delete is 404', async () => {
    const owner = await signIn('9876543210');
    const tok = (await call('POST', '/trips', { trains: TWO }, { ...owner, ...dev(DEV) })).body.token;
    await call('POST', `/trips/${tok}/push`, { subscription: { endpoint: 'https://push.example/1', keys: {} } });
    expect((await call('GET', '/me/trips', undefined, owner)).body.trips).toHaveLength(1);
    expect(rowsOf(tok).map((r) => r.pk.split('#')[0]).sort()).toEqual(expect.arrayContaining(['ACTIVE', 'CODE', 'FAMILY', 'TRIP', 'TRIPS', 'USER']));
    expect((await call('DELETE', `/trips/${tok}`, undefined, owner)).status).toBe(200);
    expect(rowsOf(tok)).toEqual([]);
    expect((await call('GET', '/me/trips', undefined, owner)).body.trips).toEqual([]);
    expect((await call('GET', `/trips/${tok}`)).status).toBe(404);
    expect((await call('DELETE', `/trips/${tok}`, undefined, owner)).status).toBe(404);
  });

  it("an account that only linked someone else's trip loses the link, the trip stays", async () => {
    const tok = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const other = await signIn('9123456789');
    expect((await call('POST', '/me/claim', { tokens: [tok] }, other)).body.claimed).toBe(1);
    const r = await call('DELETE', `/trips/${tok}`, undefined, { ...other, ...dev(DEV2) });
    expect(r).toEqual({ status: 200, body: { deleted: false, unlinked: true } });
    expect((await call('GET', '/me/trips', undefined, other)).body.trips).toEqual([]);
    expect(await load(tok)).toBeTruthy();
  });
});

describe('no duplicate trips', () => {
  const count = () => [...store.values()].filter((r) => r.sk === 'META' && r.pk.startsWith('TRIP#')).length;

  it.each([
    ['train number', { trains: ONE }],
    ['search route', { trains: TWO, route: true }],
    ['PNR', { pnrs: ['1111111111'] }],
    ['pasted text', { text: 'PNR 1111111111 Trn 12554' }],
    ['picture', { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }],
  ])('%s: the same trains again from the same phone open the same trip (duplicate: true)', async (_n, body) => {
    const a = await call('POST', '/trips', body, dev(DEV));
    expect(a.status).toBe(201);
    expect(a.body.duplicate).toBeUndefined();
    const b = await call('POST', '/trips', body, dev(DEV));
    expect(b.status).toBe(200);
    expect(b.body).toMatchObject({ token: a.body.token, duplicate: true, warnings: [] });
    expect(count()).toBe(1);
    // another phone, or no phone id at all (older app), makes its own
    expect((await call('POST', '/trips', body, dev(DEV2))).body.token).not.toBe(a.body.token);
    expect(count()).toBe(2);
  });

  it('the same account on another phone gets its trip back; an ended or deleted trip does not count', async () => {
    const owner = await signIn('9876543210');
    const a = (await call('POST', '/trips', { trains: ONE }, { ...owner, ...dev(DEV) })).body.token;
    const b = await call('POST', '/trips', { trains: ONE }, { ...owner, ...dev(DEV2) });
    expect(b.body).toMatchObject({ token: a, duplicate: true });
    await call('DELETE', `/trips/${a}`, undefined, owner);
    const c = await call('POST', '/trips', { trains: ONE }, { ...owner, ...dev(DEV) });
    expect(c.status).toBe(201);
    expect(c.body.token).not.toBe(a);
  });

  it('a double tap (two requests at once) leaves one trip', async () => {
    const [a, b] = await Promise.all([call('POST', '/trips', { trains: ONE }, dev(DEV)), call('POST', '/trips', { trains: ONE }, dev(DEV))]);
    expect(a.body.token).toBe(b.body.token);
    expect(count()).toBe(1);
  });

  it('a different train, date or station is a new trip', async () => {
    const a = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const b = await call('POST', '/trips', { trains: [{ ...ONE[0], date: D1 }] }, dev(DEV));
    expect(b.status).toBe(201);
    expect(b.body.token).not.toBe(a);
  });

  it('add the next train: a train the trip already has is not added again (PNR and merge)', async () => {
    const tok = (await call('POST', '/trips', { trains: TWO, route: true }, dev(DEV))).body.token;
    const r = await call('POST', `/trips/${tok}/legs`, { pnrs: ['1111111111'] }, dev(DEV)); // 12554 NDLS-LJN on D
    expect(r.body.warnings).toContain('This train is already in this trip. Its ticket was added.'); // the PNR goes onto that train
    expect((await load(tok))!.legs).toHaveLength(2);
    expect((await load(tok))!.legs[0].pnr).toBe('1111111111');
    const again = await call('POST', `/trips/${tok}/legs`, { pnrs: ['1111111111'] }, dev(DEV));
    expect(again.body.warnings).toContain('This train is already in this trip.');
    // by number: a one-train trip of the same train (made earlier, e.g. on another phone) merged in: kept once
    const one = (await call('POST', '/trips', { trains: ONE }, dev(DEV2))).body.token;
    const m = await call('POST', '/trips/merge', { tokens: [tok, one] }, dev(DEV));
    expect(m.status).toBe(200);
    expect((await load(tok))!.legs.map((l) => l.trainNo)).toEqual(['12554', '15211']);
    expect(await load(one)).toBeUndefined();
  });

  it("someone else's trip linked to the account (opened from a link, moved in) is never a duplicate", async () => {
    const theirs = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const me = await signIn('9123456789');
    expect((await call('POST', '/me/claim', { tokens: [theirs] }, me)).body.claimed).toBe(1);
    const mine = await call('POST', '/trips', { trains: ONE }, { ...me, ...dev(DEV2) });
    expect(mine.status).toBe(201);
    expect(mine.body.token).not.toBe(theirs);
    expect((await load(mine.body.token))!.owner).toBe('+919123456789');
  });

  it('a PNR for a train already tracked by number goes onto that trip (refund tab), no second trip', async () => {
    const a = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const b = await call('POST', '/trips', { pnrs: ['1111111111'] }, dev(DEV));
    expect(b.body).toMatchObject({ token: a, duplicate: true });
    expect((await load(a))!.legs[0].pnr).toBe('1111111111');
    expect(count()).toBe(1);
  });

  it('a PNR not checked yet, sent with the train (Train no. after a failed lookup), is kept on the existing trip', async () => {
    const a = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const b = await call('POST', '/trips', { trains: [{ ...ONE[0], pnr: '2222222222' }] }, dev(DEV));
    expect(b.body).toMatchObject({ token: a, duplicate: true });
    expect((await load(a))!.legs[0].pendingPnr).toBe('2222222222');
  });

  it('a trip whose journey is over does not count: the same trains make a new trip', async () => {
    const a = (await call('POST', '/trips', { trains: ONE }, dev(DEV))).body.token;
    const t = (await load(a))!;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Math.max(...t.legs.map((l) => l.schedArr)) + 7 * 3_600_000);
      const b = await call('POST', '/trips', { trains: ONE }, dev(DEV));
      expect(b.body.duplicate).toBeUndefined();
      expect(b.body.token).not.toBe(a);
    } finally { vi.useRealTimers(); }
  });
});
