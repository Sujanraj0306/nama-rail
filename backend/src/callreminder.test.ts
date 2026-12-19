// "Call me before my station" (callreminder.ts): per trip, default off, one call ~15 min before each get-down station,
// from the tick. A fake Twilio client: no real calls in tests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
delete process.env.TWILIO_DAILY_CAP;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
vi.mock('./whatsapp', async (orig) => ({
  ...(await orig<any>()),
  sendText: async () => true, sendButtons: async () => true, sendTemplate: async () => true,
}));
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
import { store } from './testing/memdb';

const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { emptyState } = await import('@nama/engine');
const cr = await import('./callreminder');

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
const M = 60_000;
// 12:00 IST: not night
const NOW = Date.UTC(2026, 11, 24, 6, 30, 0);

let calls: { to: string; twiml: string }[] = [];
let fail: any = null;
const fake = { async call(to: string, twiml: string) { if (fail) throw fail; calls.push({ to, twiml }); return { sid: `CA${calls.length}` }; } };

function putTrip(token: string, legs: any[], extra: any = {}) {
  store.set(`TRIP#${token}|META`, { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-' + token.slice(0, 4), createdAt: NOW - 500 * M, lang: 'en', legs, state: emptyState(), alerts: [], ...extra });
  store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: NOW + 1000 * M });
}
const twoLegs = (now: number) => [
  { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'LKO', schedDep: now - 400 * M, schedArr: now + 20 * M },
  { id: 'L2', trainNo: '15203', from: 'LKO', to: 'DBG', schedDep: now + 90 * M, schedArr: now + 160 * M },
];
const oneLeg = (arrIn: number) => [{ id: 'L1', trainNo: '12554', from: 'NDLS', to: 'LKO', schedDep: NOW - 300 * M, schedArr: NOW + arrIn * M }];
const meta = (token: string) => store.get(`TRIP#${token}|META`);

beforeEach(() => { store.clear(); calls = []; fail = null; cr.setTwilio(fake); vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); cr.setTwilio(undefined); delete process.env.TWILIO_DAILY_CAP; });

describe('call reminder', () => {
  it('per trip and off by default; only a signed-in user; another account cannot; the trip becomes the account\'s', async () => {
    const a = await signIn('9876543210'), b = await signIn('9123456789');
    putTrip('calltripAAAA1111', twoLegs(NOW));
    putTrip('calltripBBBB2222', twoLegs(NOW));
    expect((await call('GET', '/trips/calltripAAAA1111', undefined, a)).body.callReminder).toBeUndefined(); // no owner yet
    expect((await call('PUT', '/trips/calltripAAAA1111/call', { on: true })).status).toBe(401);
    const r = await call('PUT', '/trips/calltripAAAA1111/call', { on: true }, a);
    expect(r).toEqual({ status: 200, body: { callReminder: { on: true, night: false } } });
    expect(meta('calltripAAAA1111').owner).toBe('+919876543210');
    expect((await call('GET', '/trips/calltripAAAA1111', undefined, a)).body.callReminder).toEqual({ on: true, night: false });
    expect((await call('GET', '/trips/calltripAAAA1111', undefined, b)).body.callReminder).toBeUndefined(); // owner only
    expect((await call('GET', '/trips/calltripAAAA1111')).body.callReminder).toBeUndefined();
    expect((await call('PUT', '/trips/calltripAAAA1111/call', { on: false }, b)).status).toBe(403);
    // the other trip stays off, even once it is this account's
    await call('POST', '/me/claim', { tokens: ['calltripBBBB2222'] }, a);
    store.set('TRIP#calltripBBBB2222|META', { ...meta('calltripBBBB2222'), owner: '+919876543210' });
    expect((await call('GET', '/trips/calltripBBBB2222', undefined, a)).body.callReminder).toEqual({ on: false, night: false });
    expect((await call('GET', '/me/trips', undefined, a)).body.trips.map((x: any) => x.token)).toContain('calltripAAAA1111');
  });

  it('one call ~15 min before every get-down station, from the tick; never twice; arrival alerts unchanged', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripCCCC3333', twoLegs(NOW));
    await call('PUT', '/trips/calltripCCCC3333/call', { on: true }, a);
    const at: string[] = [];
    for (let m = 0; m <= 165; m++) {
      vi.setSystemTime(NOW + m * M);
      const n = calls.length;
      await tick();
      if (calls.length > n) at.push(`${m}:${calls.length - n}`);
    }
    expect(at).toEqual(["5:1", "145:1"]);
    expect(calls.map((c) => c.to)).toEqual(['+919876543210', '+919876543210']);
    expect(calls[0].twiml).toContain('Your train is about fifteen minutes from Lucknow. Please collect your luggage and get ready to get down. Have a safe journey.');
    expect(calls[0].twiml.match(/<Say /g)).toHaveLength(2); // said twice
    expect(calls[0].twiml).toContain('language="en-IN"');
    expect(calls[1].twiml).toContain('from Darbhanga JN.');
    const t = meta('calltripCCCC3333');
    expect(Object.keys(t.call.called).sort()).toEqual(['call:12554>LKO', 'call:15203>DBG']);
    expect(t.arrival.fired).toEqual({ '12554>LKO': [20, 10], '15203>DBG': [20, 10] }); // the arrival alerts' own keys
    expect(t.alerts.filter((x: any) => x.kind === 'arrival')).toHaveLength(4);
  });

  it('the "called" mark lost (trip changed before the tick saved it): still never a second call', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripLOST7777', oneLeg(8));
    await call('PUT', '/trips/calltripLOST7777/call', { on: true }, a);
    await tick();
    expect(calls).toHaveLength(1);
    const t = meta('calltripLOST7777');
    store.set('TRIP#calltripLOST7777|META', { ...t, call: { ...t.call, called: {} } }); // as if saveEvaluated gave up
    vi.setSystemTime(NOW + M); await tick();
    expect(calls).toHaveLength(1);
  });

  it('switched off while the tick was busy: the stale copy does not call', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripOFFF8888', oneLeg(8));
    await call('PUT', '/trips/calltripOFFF8888/call', { on: true }, a);
    const stale = structuredClone(meta('calltripOFFF8888'));
    await call('PUT', '/trips/calltripOFFF8888/call', { on: false }, a);
    const { evaluate } = await import('./trips');
    const ev: any = await evaluate(stale);
    expect(await cr.sendCalls(stale, ev)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('a trip already under way: turned on with 8 min to go calls on the next tick, once; a station already reached is not called', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripDDDD4444', oneLeg(8));
    putTrip('calltripEEEE5555', oneLeg(-2));
    await call('PUT', '/trips/calltripDDDD4444/call', { on: true }, a);
    await call('PUT', '/trips/calltripEEEE5555/call', { on: true }, a);
    await tick();
    vi.setSystemTime(NOW + M); await tick();
    vi.setSystemTime(NOW + 2 * M); await tick();
    expect(calls).toHaveLength(1);
  });

  it('Hindi: Hindi voice and text', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripHHHH0000', oneLeg(10), { lang: 'hi' });
    await call('PUT', '/trips/calltripHHHH0000/call', { on: true }, a);
    await tick();
    expect(calls[0].twiml).toContain('language="hi-IN"');
    expect(calls[0].twiml).toContain('नमस्ते, यह नामा रेल है।');
  });

  it('night window 23:00-05:00 IST: skipped unless "also at night"', async () => {
    expect(cr.isNightIst(Date.UTC(2026, 11, 24, 17, 29))).toBe(false); // 22:59
    expect(cr.isNightIst(Date.UTC(2026, 11, 24, 17, 30))).toBe(true); // 23:00
    expect(cr.isNightIst(Date.UTC(2026, 11, 24, 23, 29))).toBe(true); // 04:59
    expect(cr.isNightIst(Date.UTC(2026, 11, 24, 23, 30))).toBe(false); // 05:00
    const night = Date.UTC(2026, 11, 24, 18, 0, 0); // 23:30 IST
    vi.setSystemTime(night);
    const a = await signIn('9876543210');
    const leg = (tr: string) => [{ id: 'L1', trainNo: tr, from: 'NDLS', to: 'LKO', schedDep: night - 300 * M, schedArr: night + 10 * M }];
    putTrip('calltripFFFF6666', leg('12554'));
    putTrip('calltripGGGG7777', leg('12555'));
    await call('PUT', '/trips/calltripFFFF6666/call', { on: true }, a);
    await call('PUT', '/trips/calltripGGGG7777/call', { on: true, night: true }, a);
    await tick();
    vi.setSystemTime(night + M); await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].twiml).toContain('Lucknow');
    expect(meta('calltripGGGG7777').call.called['call:12555>LKO']).toBeTruthy();
  });

  it('limits: 3 calls per account a day, TWILIO_DAILY_CAP in total', async () => {
    const a = await signIn('9876543210'), b = await signIn('9123456789');
    for (let i = 0; i < 4; i++) { putTrip(`calltripCAP${i}aaaa`, [{ id: 'L1', trainNo: `1200${i}`, from: 'NDLS', to: 'LKO', schedDep: NOW - 300 * M, schedArr: NOW + 10 * M }]); await call('PUT', `/trips/calltripCAP${i}aaaa/call`, { on: true }, a); }
    await tick();
    expect(calls).toHaveLength(3);
    const capped = [0, 1, 2, 3].map((i) => meta(`calltripCAP${i}aaaa`).call.lastError).filter(Boolean);
    expect(capped).toEqual(['cap']);
    expect((await call('GET', '/trips/calltripCAP3aaaa', undefined, a)).body.callReminder).toEqual({ on: true, night: false, lastError: 'cap' });
    // global cap
    process.env.TWILIO_DAILY_CAP = '4';
    for (let i = 0; i < 3; i++) { putTrip(`calltripGLB${i}bbbb`, [{ id: 'L1', trainNo: `1300${i}`, from: 'NDLS', to: 'LKO', schedDep: NOW - 300 * M, schedArr: NOW + 10 * M }]); await call('PUT', `/trips/calltripGLB${i}bbbb/call`, { on: true }, b); }
    vi.setSystemTime(NOW + M); await tick();
    expect(calls).toHaveLength(4); // 3 + 1: the day's total is 4
  });

  it('Twilio says the number is not verified: the switch goes off for that trip, with the reason', async () => {
    const a = await signIn('9876543210');
    putTrip('calltripUNV01234', oneLeg(10));
    await call('PUT', '/trips/calltripUNV01234/call', { on: true }, a);
    fail = new cr.TwilioError("The number +91XXXXXXXXXX is unverified. Trial accounts cannot call unverified numbers", 21219, 400);
    await tick();
    expect((await call('GET', '/trips/calltripUNV01234', undefined, a)).body.callReminder).toEqual({ on: false, night: false, lastError: 'unverified' });
    fail = null;
    vi.setSystemTime(NOW + M); await tick();
    expect(calls).toHaveLength(0); // no retries
  });

  it('test call: signed in, owner, switch on', async () => {
    const a = await signIn('9876543210'), b = await signIn('9123456789');
    putTrip('calltripTST01234', twoLegs(NOW));
    expect((await call('POST', '/trips/calltripTST01234/call/test', {})).status).toBe(401);
    await call('PUT', '/trips/calltripTST01234/call', { on: false }, a);
    expect((await call('POST', '/trips/calltripTST01234/call/test', {}, a)).status).toBe(400);
    await call('PUT', '/trips/calltripTST01234/call', { on: true }, a);
    expect((await call('POST', '/trips/calltripTST01234/call/test', {}, b)).status).toBe(403);
    const r = await call('POST', '/trips/calltripTST01234/call/test', {}, a);
    expect(r).toEqual({ status: 200, body: { ok: true, callReminder: { on: true, night: false } } });
    expect(calls).toHaveLength(1);
    expect(calls[0].twiml).toContain('from Lucknow.');
    fail = new cr.TwilioError('unverified', 21219, 400);
    const u = await call('POST', '/trips/calltripTST01234/call/test', {}, a);
    expect(u.body).toEqual({ ok: false, error: 'unverified', callReminder: { on: false, night: false, lastError: 'unverified' } });
  });

  it('the real client: Twilio REST with fetch; no secrets or full numbers in the logs', async () => {
    cr.setTwilio(undefined);
    process.env.TWILIO_ACCOUNT_SID = 'ACtestsid000';
    process.env.TWILIO_AUTH_TOKEN = 'supersecret-token-xyz';
    process.env.TWILIO_FROM = '+15550001111';
    const sent: any[] = [];
    const was = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: any) => { sent.push({ url, init }); return new Response(JSON.stringify({ sid: 'CAreal1' }), { status: 201 }); }) as any;
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...x: any[]) => { logs.push(x.join(' ')); }));
    try {
      const a = await signIn('9876543210');
      putTrip('calltripREAL0123', oneLeg(10));
      await call('PUT', '/trips/calltripREAL0123/call', { on: true }, a);
      await tick();
      const tw = sent.find((s) => String(s.url).includes('api.twilio.com'));
      expect(tw.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtestsid000/Calls.json');
      const form = new URLSearchParams(tw.init.body);
      expect(form.get('To')).toBe('+919876543210');
      expect(form.get('From')).toBe('+15550001111');
      // trial accounts refuse inline Twiml: the message is fetched from our API by URL
      expect(form.get('Twiml')).toBeNull();
      expect(form.get('Url')).toMatch(/\/api\/twilio\/voice\?s=.+&l=en$/);
      expect(form.get('Method')).toBeNull(); // the trial refuses Method: Twilio POSTs (form body) to the Url
      const page = await handler({ requestContext: { http: { method: 'POST' } }, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'CallSid=CA1&From=%2B1',  rawPath: '/api/twilio/voice', queryStringParameters: Object.fromEntries(new URL(form.get('Url')!, 'http://x').searchParams) } as any) as any;
      expect(page.headers['content-type']).toBe('text/xml');
      expect(page.body).toMatch(/<Response><Say voice="Polly.Aditi" language="en-IN">Hello, this is Nama Rail\..*<\/Say><Say.*<Hangup\/><\/Response>$/);
      expect(logs.some((l) => l.includes('CAreal1'))).toBe(true);
      const all = logs.join('\n');
      expect(all).not.toContain('supersecret-token-xyz');
      expect(all).not.toContain(Buffer.from('ACtestsid000:supersecret-token-xyz').toString('base64'));
      expect(all).not.toContain('9876543210');
    } finally {
      spies.forEach((s) => s.mockRestore());
      globalThis.fetch = was;
      delete process.env.TWILIO_ACCOUNT_SID; delete process.env.TWILIO_AUTH_TOKEN; delete process.env.TWILIO_FROM;
    }
  });
});
