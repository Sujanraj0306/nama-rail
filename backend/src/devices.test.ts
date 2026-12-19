// Trips without an account: the phone's random device id is kept on the trip (never shown) and its push subscriptions
// get the trip's alerts, together with the trip page's own subscriptions, each endpoint once.
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
const pushed = vi.hoisted(() => [] as string[]);
vi.mock('web-push', () => ({
  default: { generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }), setVapidDetails: () => {}, sendNotification: async (sub: any) => { pushed.push(sub.endpoint); } },
}));
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
import { store } from './testing/memdb';

const { handler } = await import('./handlers/api');
const { notify, pushSubs } = await import('./notify');
const { get } = await import('./db');

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const DEV = 'dev_AbCdEf123456789xyz';
const sub = (n: number) => ({ endpoint: `https://push.example/ep${n}`, keys: { p256dh: 'k', auth: 'a' } });
const alert = { key: 'L1>L2', at: 'LKO', from: 'green', to: 'amber', kind: 'worse', reason: 'Train is late.', time: Date.now() } as any;

describe('device id: trips and push without an account', () => {
  beforeEach(() => { store.clear(); pushed.length = 0; });

  it('POST /trips keeps the X-Device-Id on the trip, never in the trip view', async () => {
    const r = await call('POST', '/trips', { demo: true }, { 'X-Device-Id': DEV });
    expect(r.status).toBe(201);
    expect((await get<any>(`TRIP#${r.body.token}`, 'META'))!.device).toBe(DEV);
    const v = await call('GET', `/trips/${r.body.token}`);
    expect(JSON.stringify(v.body)).not.toContain(DEV);
  });

  it('body.device works too; a bad device id is ignored (the trip is still made)', async () => {
    const a = await call('POST', '/trips', { demo: true, device: DEV });
    expect((await get<any>(`TRIP#${a.body.token}`, 'META'))!.device).toBe(DEV);
    for (const bad of ['short', 'has spaces in it here', 'x'.repeat(41), '../../etc/passwd']) {
      const b = await call('POST', '/trips', { demo: true }, { 'x-device-id': bad });
      expect(b.status).toBe(201);
      expect((await get<any>(`TRIP#${b.body.token}`, 'META'))!.device).toBeUndefined();
    }
  });

  it('POST /devices/:id/push checks the id and the subscription', async () => {
    expect((await call('POST', `/devices/bad id/push`, { subscription: sub(1) })).status).toBe(400);
    expect((await call('POST', `/devices/${DEV}/push`, {})).status).toBe(400);
    expect((await call('POST', `/devices/${DEV}/push`, { subscription: { endpoint: 'http://not-https' } })).status).toBe(400);
    expect((await call('POST', `/devices/${DEV}/push`, { sub: sub(1) })).status).toBe(200); // `sub` or `subscription`
  });

  it("an alert goes to the device's subscriptions and the trip's own, the same endpoint once", async () => {
    const t = (await call('POST', '/trips', { demo: true }, { 'x-device-id': DEV })).body.token;
    await call('POST', `/devices/${DEV}/push`, { subscription: sub(1) });
    await call('POST', `/devices/${DEV}/push`, { subscription: sub(2) });
    await call('POST', `/trips/${t}/push`, { subscription: sub(1) }); // same browser, also per trip
    await call('POST', `/trips/${t}/push`, { subscription: sub(3) });
    expect((await pushSubs(t)).map((s) => s.sub.endpoint).sort()).toEqual([sub(1).endpoint, sub(2).endpoint, sub(3).endpoint]);
    await notify(t, alert);
    expect(pushed.sort()).toEqual([sub(1).endpoint, sub(2).endpoint, sub(3).endpoint]);
  });

  it("another device's subscriptions get nothing", async () => {
    const t = (await call('POST', '/trips', { demo: true }, { 'x-device-id': DEV })).body.token;
    await call('POST', `/devices/other_device_1234/push`, { subscription: sub(9) });
    await notify(t, alert);
    expect(pushed).toEqual([]);
  });
});
