// Who may change a trip, what the family link can do, the WhatsApp webhook without its secret, and trip-code guessing.
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
const sent: { to: string; text: string }[] = [];
vi.mock('./whatsapp', async (orig) => ({
  ...(await orig<any>()),
  sendText: async (to: string, text: string) => { sent.push({ to, text }); return true; },
  sendButtons: async (to: string, text: string) => { sent.push({ to, text }); return true; },
  sendTemplate: async () => true,
}));
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn() }));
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
const waMsg = (from: string, text: string, id?: string) => ({ entry: [{ changes: [{ value: { messages: [{ from, id, text: { body: text } }] } }] }] });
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
  '15708': (d) => ({ source: 'railkit', runDate: d, stops: [stop('LKO', 26.83, 80.92, d, undefined, '06:00'), stop('SPJ', 25.86, 85.78, d, '16:00', undefined)] }),
};
const TWO = [{ trainNo: '12554', date: D, from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: D1, from: 'LJN', to: 'DBG' }];

beforeEach(() => {
  store.clear(); sent.length = 0;
  process.env.LOCAL_DB = '1'; delete process.env.WA_APP_SECRET;
  vi.mocked(rail.schedule).mockReset().mockImplementation(async (no: string, d: string) => sched[no]?.(d) ?? null);
});

describe('a trip of an account', () => {
  it('only its account can claim, split, merge, track or change its trains; strangers get 403', async () => {
    const owner = await signIn('9876543210');
    const t = (await call('POST', '/trips', { trains: TWO }, owner)).body.token;
    const other = await signIn('9123456789');
    expect((await call('POST', '/me/claim', { tokens: [t] }, other)).body).toEqual({ claimed: 0 });
    expect((await call('GET', '/me/trips', undefined, other)).body.trips).toEqual([]);
    expect(store.has(`TRIP#${t}|WA#919123456789`)).toBe(false);
    for (const [m, p, b] of [['POST', `/trips/${t}/split`, { legId: 'L2' }], ['POST', `/trips/${t}/track`, {}], ['DELETE', `/trips/${t}/legs/L1`, undefined], ['POST', `/trips/${t}/legs`, { text: '1234567890' }]] as const) {
      expect((await call(m, p, b)).status).toBe(403); // anonymous
      expect((await call(m, p, b, other)).status).toBe(403); // another account
    }
    const anon = (await call('POST', '/trips', { trains: [{ trainNo: '12554', date: addDays(D, -1), from: 'NDLS', to: 'LJN' }] })).body.token;
    expect((await call('POST', '/trips/merge', { tokens: [anon, t] })).status).toBe(403);
    expect((await call('POST', '/trips/merge', { tokens: [t, anon] }, other)).status).toBe(403);
    expect((await load(t))!.legs).toHaveLength(2); // untouched
    expect((await call('POST', `/trips/${t}/split`, { legId: 'L2' }, owner)).status).toBe(200);
  });

  it('the family link is a separate read-only token: its view has no trip token, code or PNR, and it cannot change the trip', async () => {
    const owner = await signIn('9876543210');
    const t = (await call('POST', '/trips', { trains: TWO }, owner)).body.token;
    const v = (await call('GET', `/trips/${t}`, undefined, owner)).body;
    expect(v.family).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(v.family).not.toBe(t);
    const f = await call('GET', `/f/${v.family}`);
    expect(f.status).toBe(200);
    expect(f.body.legs.map((l: any) => l.trainNo)).toEqual(['12554', '15211']);
    expect(JSON.stringify(f.body)).not.toContain(t);
    expect(f.body.code).toBe('');
    expect(f.body.family).toBeUndefined();
    expect((await call('GET', `/trips/${v.family}`)).status).toBe(404); // the family token opens nothing else
    expect((await call('POST', `/trips/${v.family}/split`, { legId: 'L2' })).status).toBe(404);
    expect((await call('GET', '/f/nope')).status).toBe(404);
  });

  it('trains that do not connect are not merged (far apart, or the next leaves first)', async () => {
    const a = (await call('POST', '/trips', { trains: [{ trainNo: '15708', date: D1, from: 'LKO', to: 'SPJ' }] })).body.token;
    const b = (await call('POST', '/trips', { trains: [{ trainNo: '12554', date: D1, from: 'NDLS', to: 'LJN' }] })).body.token;
    const m = await call('POST', '/trips/merge', { tokens: [a, b] });
    expect(m.status).toBe(400);
    expect(m.body.error).toMatch(/do not connect/);
    expect((await load(a))!.legs).toHaveLength(1);
    expect((await load(b))).toBeTruthy();
  });

  it('removing a middle train that would leave two cities apart is refused (split the trip instead); the last one can go', async () => {
    sched['15000'] = (d) => ({ source: 'railkit', runDate: d, stops: [stop('DBG', 26.16, 85.91, d, undefined, '23:30'), stop('SPJ', 25.86, 85.78, addDays(d, 1), '01:00', undefined)] });
    try {
      const t = (await call('POST', '/trips', { trains: [...TWO, { trainNo: '15000', date: D1, from: 'DBG', to: 'SPJ' }] })).body.token;
      expect((await load(t))!.legs.map((l) => l.trainNo)).toEqual(['12554', '15211', '15000']);
      const mid = (await load(t))!.legs[1].id;
      const r = await call('DELETE', `/trips/${t}/legs/${mid}`);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'not-connected' });
      expect(r.body.error).toMatch(/12554.*15000/);
      expect((await load(t))!.legs).toHaveLength(3); // untouched
      expect((await call('DELETE', `/trips/${t}/legs/${(await load(t))!.legs[2].id}`)).status).toBe(200);
      expect((await load(t))!.legs.map((l) => l.trainNo)).toEqual(['12554', '15211']);
    } finally { delete sched['15000']; }
  });
});

describe('WhatsApp', () => {
  it('trip codes: 8 characters; wrong codes from one number stop being looked up; another account\'s trip is followed with the read-only link', async () => {
    const owner = await signIn('9876543210');
    const c = (await call('POST', '/trips', { trains: TWO }, owner)).body;
    expect(c.code).toMatch(/^NR-[A-Z0-9]{8}$/);
    for (let i = 0; i < 6; i++) await call('POST', '/whatsapp', waMsg('919000000002', `NR-${String(i).padStart(8, '0')}`, `g${i}`));
    expect(sent.filter((x) => /not found/.test(x.text))).toHaveLength(5);
    expect(sent.at(-1)!.text).toMatch(/Too many wrong trip codes/);
    await call('POST', '/whatsapp', waMsg('919000000002', c.code, 'hit'));
    expect(sent.at(-1)!.text).toMatch(/Too many wrong trip codes/); // even the right one, once over the limit
    expect(store.has(`TRIP#${c.token}|WA#919000000002`)).toBe(false);

    // a signed-in stranger with the right code: follows the trip, but it is not added to their account and no trip link
    const other = await signIn('9123456789');
    await call('POST', '/whatsapp', waMsg('919123456789', c.code, 'other'));
    const reply = sent.at(-1)!.text;
    expect(reply).toMatch(/You will get alerts for this trip here/);
    expect(reply).not.toContain(`/t/${c.token}`);
    expect(reply).toContain('/f/');
    expect((await call('GET', '/me/trips', undefined, other)).body.trips).toEqual([]);
  });
});

describe('writers that overlap', () => {
  it('a tick waiting on the live feed does not undo a split made meanwhile', async () => {
    const now = Date.now(), H = 3_600_000;
    const dep1 = now - H, arr1 = now + 2 * H, dep2 = now + 3 * H, arr2 = now + 8 * H;
    const st = (code: string, lat: number, lon: number, arr?: number, dep?: number) => ({ code, name: code, lat, lon, arr, dep });
    vi.mocked(rail.schedule).mockImplementation(async (no: string) => (no === '12554'
      ? { source: 'railkit', runDate: istDate(dep1), stops: [st('NDLS', 28.64, 77.22, undefined, dep1), st('LJN', 26.83, 80.92, arr1, arr1 + 10 * 60_000)] }
      : { source: 'railkit', runDate: istDate(dep2), stops: [st('LJN', 26.83, 80.92, undefined, dep2), st('DBG', 26.16, 85.91, arr2, undefined)] }) as any);
    const t = (await call('POST', '/trips', { trains: [{ trainNo: '12554', date: istDate(dep1), from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: istDate(dep2), from: 'LJN', to: 'DBG' }] })).body.token;
    expect((await load(t))!.legs).toHaveLength(2);
    let open!: () => void, asked!: () => void;
    const gate = new Promise<void>((r) => { open = r; }), called = new Promise<void>((r) => { asked = r; });
    vi.mocked(rail.liveFeed).mockReset().mockImplementation(async (trainNo: string) => { asked(); await gate; return { obs: { trainNo, at: Date.now(), delayMin: 10, source: 'feed' }, failed: false }; });
    const { handler: tick } = await import('./handlers/tick');
    const run = tick();
    await called; // the tick is waiting on RailKit
    const s = await call('POST', `/trips/${t}/split`, { legId: 'L2' });
    expect(s.status).toBe(200);
    open();
    await run;
    expect((await load(t))!.legs.map((l) => l.trainNo)).toEqual(['12554']); // the split stands
    expect((await load(s.body.token))!.legs.map((l) => l.trainNo)).toEqual(['15211']);
  });

  it('the same alert from the same copy of a trip is sent once (tick and page read at the same moment)', async () => {
    const { notifyOnce } = await import('./notify');
    const c = (await call('POST', '/trips', { demo: true })).body;
    store.set(`TRIP#${c.token}|WA#919000000005`, { pk: `TRIP#${c.token}`, sk: 'WA#919000000005', phone: '919000000005' });
    store.set('PHONE#919000000005|META', { pk: 'PHONE#919000000005', sk: 'META', token: c.token, waLastInbound: Date.now() });
    const alert = { key: 'c0', at: 'LKO', from: 'green' as const, to: 'amber' as const, kind: 'worse' as const, reason: 'Train DEMO1 is 40 min late.', time: Date.now() };
    const copy = async () => { const t = (await load(c.token))!; t.alerts.push(alert); return t; }; // what the tick and a page read each do
    sent.length = 0;
    const [a, b] = await Promise.all([copy(), copy()]);
    await Promise.all([notifyOnce(a, alert), notifyOnce(b, alert)]);
    expect(sent.filter((x) => x.to === '919000000005')).toHaveLength(1);
    await notifyOnce(await copy(), alert); // the save was lost and it comes up again: not sent twice
    expect([...store.keys()].filter((k) => k.startsWith(`SENT#${c.token}|`))).toHaveLength(1);
    const later = await copy(); later.alerts.unshift(alert, alert); // the same change again, later in the trip: new
    await notifyOnce(later, alert);
    expect([...store.keys()].filter((k) => k.startsWith(`SENT#${c.token}|`))).toHaveLength(2);
  });

  it('demo trips: 20 per address an hour; the tick handles real trips before demo trips', async () => {
    for (let i = 0; i < 20; i++) expect((await call('POST', '/trips', { demo: true })).status).toBe(201);
    const r = await call('POST', '/trips', { demo: true });
    expect(r.status).toBe(429);
    expect(r.body.error).toMatch(/demo trips/);
    const real = (await call('POST', '/trips', { trains: TWO })).body.token;
    expect(store.get(`ACTIVE|${real}`).demo).toBeUndefined();
    const demoRows = [...store.values()].filter((x) => x.pk === 'ACTIVE' && x.demo);
    expect(demoRows).toHaveLength(20);
    const { tickOrder } = await import('./handlers/tick');
    const order = tickOrder([...store.values()].filter((x) => x.pk === 'ACTIVE'));
    expect(order[0].sk).toBe(real);
    expect(order.slice(1).every((x) => x.demo)).toBe(true);
  });
});
