import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Local mode: in-memory table we can inspect, no Cognito, WhatsApp sends captured.
process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
const sent: { to: string; text: string }[] = [];
const templates: { to: string; name: string; params: string[]; opts?: { lang?: string; copyCode?: string } }[] = [];
vi.mock('./whatsapp', async (orig) => ({
  ...(await orig<any>()),
  sendText: async (to: string, text: string) => { sent.push({ to, text }); return true; },
  sendTemplate: async (to: string, name: string, params: string[], opts?: { lang?: string; copyCode?: string }) => { templates.push({ to, name, params, opts }); return true; },
}));
process.env.LLM_PROVIDER = 'off';
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;

const { handler } = await import('./handlers/api');
const { verifyWebhookSignature } = await import('./auth');

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const auth = (idToken: string) => ({ authorization: `Bearer ${idToken}` });
const waMsg = (from: string, text: string) => ({ entry: [{ changes: [{ value: { messages: [{ from, text: { body: text } }] } }] }] });
const A = '9876543210', B = '9123456789';

async function signIn(phone10: string) {
  const s = await call('POST', '/auth/start', { phone: phone10 });
  expect(s.status).toBe(200);
  await call('POST', '/whatsapp', waMsg('91' + phone10, s.body.waText));
  const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
  expect(v.status).toBe(200);
  return v.body as { idToken: string; accessToken: string; refreshToken: string; expiresIn: number; phoneMasked: string };
}
const digitsOnly = (code: string) => new RegExp(`(^|[^0-9])${code}([^0-9]|$)`);

describe('auth (local mode)', () => {
  beforeEach(() => { store.clear(); sent.length = 0; templates.length = 0; process.env.LOCAL_DB = '1'; delete process.env.WA_APP_SECRET; delete process.env.WA_OTP_TEMPLATE; delete process.env.WA_TOKEN; });
  afterEach(() => { vi.useRealTimers(); });

  it('start -> WhatsApp LOGIN message -> verify gives tokens -> /me works', async () => {
    process.env.WA_NUMBER = '+1 555 646 5795';
    const s = await call('POST', '/auth/start', { phone: '98765 43210' });
    expect(s.status).toBe(200);
    expect(s.body.waText).toMatch(/^LOGIN \d{6}$/);
    expect(s.body.waLink).toBe(`https://wa.me/15556465795?text=${encodeURIComponent(s.body.waText)}`);
    expect(s.body.codeSent).toBe(false);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(202); // still waiting
    await call('POST', '/whatsapp', waMsg('919876543210', s.body.waText));
    expect(sent.at(-1)).toEqual({ to: '919876543210', text: 'You are signed in to Nama Rail. Go back to the app.' });
    const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ expiresIn: 3600, phoneMasked: '••••••3210' });
    expect(v.body.idToken.split('.')).toHaveLength(3);
    expect(v.body.refreshToken.length).toBeGreaterThan(30);
    const me = await call('GET', '/me', undefined, auth(v.body.idToken));
    expect(me).toEqual({ status: 200, body: { phoneMasked: '••••••3210', waOptIn: false, onboarded: false } });
    expect(JSON.stringify(me.body)).not.toContain('9876543210');
    // a login is used once
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(410);
  });

  it('a LOGIN message from another number, or with another code, does not sign in', async () => {
    const s = await call('POST', '/auth/start', { phone: A });
    await call('POST', '/whatsapp', waMsg('91' + B, s.body.waText)); // right code, wrong phone
    expect(sent.at(-1)!.text).toMatch(/expired or is not for this number/);
    await call('POST', '/whatsapp', waMsg('91' + A, s.body.waText === 'LOGIN 000000' ? 'LOGIN 111111' : 'LOGIN 000000'));
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(202);
    // the code the client got cannot be typed in instead of sending it from the phone
    const typed = await call('POST', '/auth/verify', { loginId: s.body.loginId, code: s.body.waText.slice(6) });
    expect(typed.status).toBe(400);
    expect(typed.body.error).toMatch(/WhatsApp/);
  });

  it('login expires after 5 minutes', async () => {
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const s = await call('POST', '/auth/start', { phone: A });
    vi.setSystemTime(t0 + 5 * 60_000 + 1);
    await call('POST', '/whatsapp', waMsg('91' + A, s.body.waText));
    expect(sent.at(-1)!.text).toMatch(/expired/);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(410);
  });

  it('bad phone numbers are refused with a clear message', async () => {
    const r = await call('POST', '/auth/start', { phone: '12345' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/mobile number/);
  });

  it('typed code (sent by template): 4 wrong codes end that sign-in; the number is not locked', async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const s = await call('POST', '/auth/start', { phone: A });
    expect(s.body.codeSent).toBe(true);
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({ to: '919876543210', name: 'nama_login' });
    const otp = templates[0].params[0];
    expect(templates[0].opts).toEqual({ lang: 'en_US', copyCode: otp }); // authentication template: copy-code button
    expect(otp).toMatch(/^\d{6}$/);
    expect(s.body.waText).not.toContain(otp); // the typed code never goes back to the client
    const wrong = otp === '000000' ? '111111' : '000000';
    for (const left of [3, 2, 1]) {
      const r = await call('POST', '/auth/verify', { loginId: s.body.loginId, code: wrong });
      expect(r.status).toBe(400);
      expect(r.body.error).toContain(`${left} tr`);
    }
    const fourth = await call('POST', '/auth/verify', { loginId: s.body.loginId, code: wrong });
    expect(fourth.status).toBe(429);
    expect(fourth.body.error).toMatch(/Start again/);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId, code: otp })).status).toBe(410); // that sign-in is gone, even for the right code
    const s2 = await call('POST', '/auth/start', { phone: A }); // the number can start again at once
    expect(s2.status).toBe(200);
    expect(s2.body.codeSent).toBe(true);
    const ok = await call('POST', '/auth/verify', { loginId: s2.body.loginId, code: templates.at(-1)!.params[0] });
    expect(ok.status).toBe(200);
    expect(ok.body.idToken).toBeTruthy();
  });

  it('parallel guesses: only 4 codes are ever checked, even the right one is refused after that', async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const s = await call('POST', '/auth/start', { phone: A });
    const otp = templates[0].params[0];
    const guesses = Array.from({ length: 11 }, (_, i) => String((Number(otp) + 1 + i) % 1_000_000).padStart(6, '0')).concat(otp);
    const res = await Promise.all(guesses.map((code) => call('POST', '/auth/verify', { loginId: s.body.loginId, code })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(0);
    expect(res.filter((r) => r.status === 400)).toHaveLength(3);
    expect(res.filter((r) => r.status === 429)).toHaveLength(9);
  });

  it('wrong codes count in a 15-minute window', async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const s1 = await call('POST', '/auth/start', { phone: A });
    const bad = (otp: string) => (otp === '000000' ? '111111' : '000000');
    for (let i = 0; i < 3; i++) expect((await call('POST', '/auth/verify', { loginId: s1.body.loginId, code: bad(templates[0].params[0]) })).status).toBe(400);
    vi.setSystemTime(t0 + 16 * 60_000);
    const s2 = await call('POST', '/auth/start', { phone: A });
    const r = await call('POST', '/auth/verify', { loginId: s2.body.loginId, code: bad(templates[1].params[0]) });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('3 tries left');
  });

  it('template codes: 3 per number per 10 minutes, even when started in parallel; after that the WhatsApp LOGIN path still works', async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const t0 = Math.floor(Date.now() / 600_000) * 600_000 + 1000; // start of a 10-minute window
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const r = await Promise.all(Array.from({ length: 6 }, (_, i) => call('POST', '/auth/start', { phone: i % 2 ? A : '+91 98765 43210' })));
    expect(r.every((x) => x.status === 200)).toBe(true); // nobody can keep the number from signing in
    expect(r.filter((x) => x.body.codeSent)).toHaveLength(3);
    expect(templates).toHaveLength(3);
    const last = r.find((x) => !x.body.codeSent)!;
    await call('POST', '/whatsapp', waMsg('91' + A, last.body.waText));
    expect((await call('POST', '/auth/verify', { loginId: last.body.loginId })).status).toBe(200);
    expect((await call('POST', '/auth/start', { phone: B })).body.codeSent).toBe(true); // other numbers unaffected
    vi.setSystemTime(t0 + 10 * 60_000);
    expect((await call('POST', '/auth/start', { phone: A })).body.codeSent).toBe(true);
  });

  it("a stranger's wrong codes and starts do not stop the owner signing in through WhatsApp", async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const mine = (await call('POST', '/auth/start', { phone: A })).body;
    const theirs = (await call('POST', '/auth/start', { phone: A })).body;
    for (let i = 0; i < 6; i++) await call('POST', '/auth/verify', { loginId: theirs.loginId, code: String(100000 + i) });
    for (let i = 0; i < 4; i++) expect((await call('POST', '/auth/start', { phone: A })).status).toBe(200);
    await call('POST', '/whatsapp', waMsg('91' + A, mine.waText));
    expect((await call('POST', '/auth/verify', { loginId: mine.loginId })).status).toBe(200);
  });

  it('per address: 10 starts per 10 minutes', async () => {
    const t0 = Math.floor(Date.now() / 600_000) * 600_000 + 1000;
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const from = (ip: string, phone: string) => handler({ requestContext: { http: { method: 'POST', sourceIp: ip } }, headers: {}, rawPath: '/api/auth/start', body: JSON.stringify({ phone }), queryStringParameters: {} } as any) as Promise<any>;
    for (let i = 0; i < 10; i++) expect((await from('198.51.100.7', `98765000${String(i).padStart(2, '0')}`)).statusCode).toBe(200);
    expect((await from('198.51.100.7', '9876500099')).statusCode).toBe(429);
    expect((await from('198.51.100.8', '9876500099')).statusCode).toBe(200); // another address
  });

  it('codes are never stored in plain text', async () => {
    process.env.WA_OTP_TEMPLATE = 'nama_login'; process.env.WA_TOKEN = 'test';
    const s = await call('POST', '/auth/start', { phone: A });
    const codes = [s.body.waText.slice(6), templates[0].params[0]];
    const rows = [...store.values()].map((r) => JSON.stringify(r));
    expect(rows.some((r) => r.includes('"phone":"+919876543210"'))).toBe(true); // we are looking at the login rows
    for (const c of codes) for (const r of rows) expect(r).not.toMatch(digitsOnly(c));
    for (const r of rows) expect(r).not.toContain(s.body.loginId);
    // and the rows that hold the hashes expire
    const login = [...store.values()].find((r) => r.sk.startsWith('LOGIN#'))!;
    expect(login.ttl * 1000 - Date.now()).toBeLessThanOrEqual(5 * 60_000 + 61_000);
  });

  it("another user's token cannot read the first user's trips; forged tokens are refused", async () => {
    const a = await signIn(A);
    const b = await signIn(B);
    const trip = await call('POST', '/trips', { demo: true }, auth(a.idToken));
    expect(trip.status).toBe(201);
    const mine = await call('GET', '/me/trips', undefined, auth(a.idToken));
    expect(mine.body.trips).toHaveLength(1);
    expect(mine.body.trips[0]).toMatchObject({ token: trip.body.token, legs: 2 });
    expect(mine.body.trips[0].title).toBe('New Delhi → Darbhanga Jn');
    expect((await call('GET', '/me/trips', undefined, auth(b.idToken))).body.trips).toEqual([]);
    // B swaps the phone in its token's payload: signature no longer matches
    const [h, p, sig] = b.idToken.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    const forged = [h, Buffer.from(JSON.stringify({ ...claims, sub: '+919876543210', phone_number: '+919876543210' })).toString('base64url'), sig].join('.');
    expect((await call('GET', '/me/trips', undefined, auth(forged))).status).toBe(401);
    expect((await call('GET', '/me/trips', undefined, auth(a.accessToken))).status).toBe(401); // access token is not an id token
    for (const [m, path] of [['GET', '/me'], ['GET', '/me/trips'], ['POST', '/me/claim'], ['POST', '/me/prefs'], ['DELETE', '/me']])
      expect((await call(m, path, {})).status, `${m} ${path}`).toBe(401);
  });

  it('claim device trips, sorted by first departure; prefs', async () => {
    const a = await signIn(A);
    const t1 = await call('POST', '/trips', { demo: true }); // made on this device before signing in
    const t2 = await call('POST', '/trips', { demo: true });
    const c = await call('POST', '/me/claim', { tokens: [t2.body.token, t1.body.token, 'nope', 42, t1.body.token] }, auth(a.idToken));
    expect(c.body).toEqual({ claimed: 2 });
    const list = (await call('GET', '/me/trips', undefined, auth(a.idToken))).body.trips;
    expect(list.map((t: any) => t.token).sort()).toEqual([t1.body.token, t2.body.token].sort());
    expect(list[0].firstDep).toBeLessThanOrEqual(list[1].firstDep);
    // "Remove" in My trips: the trip leaves the account and does not come back; signed out it is refused
    expect((await call('DELETE', `/me/trips/${t1.body.token}`, undefined, auth(a.idToken))).status).toBe(200);
    expect((await call('GET', '/me/trips', undefined, auth(a.idToken))).body.trips.map((t: any) => t.token)).toEqual([t2.body.token]);
    expect((await call('DELETE', `/me/trips/${t2.body.token}`)).status).toBe(401);
    expect((await call('DELETE', '/me/trips/bad!token', undefined, auth(a.idToken))).status).toBe(400);
    const p = await call('POST', '/me/prefs', { waOptIn: true, onboarded: true, phone: '+910000000000' }, auth(a.idToken));
    expect(p.body).toEqual({ phoneMasked: '••••••3210', waOptIn: true, onboarded: true });
  });

  it('refresh gives a new id token; tokens expire after 60 minutes', async () => {
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const a = await signIn(A);
    vi.setSystemTime(t0 + 61 * 60_000);
    expect((await call('GET', '/me', undefined, auth(a.idToken))).status).toBe(401);
    const r = await call('POST', '/auth/refresh', { refreshToken: a.refreshToken });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['accessToken', 'expiresIn', 'idToken']);
    expect((await call('GET', '/me', undefined, auth(r.body.idToken))).status).toBe(200);
    expect((await call('POST', '/auth/refresh', { refreshToken: 'x' + a.refreshToken })).status).toBe(401);
    vi.setSystemTime(t0 + 31 * 24 * 3_600_000);
    expect((await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
  });

  it('signout revokes the refresh token and the id token', async () => {
    const a = await signIn(A);
    const other = await signIn(A); // second device stays signed in
    expect((await call('POST', '/auth/signout', { refreshToken: a.refreshToken }, auth(a.idToken))).status).toBe(200);
    expect((await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
    expect((await call('GET', '/me', undefined, auth(a.idToken))).status).toBe(401);
    expect((await call('GET', '/me', undefined, auth(other.idToken))).status).toBe(200);
    // signing out with only the id token also ends that session's refresh token
    expect((await call('POST', '/auth/signout', {}, auth(other.idToken))).status).toBe(200);
    expect((await call('POST', '/auth/refresh', { refreshToken: other.refreshToken })).status).toBe(401);
  });

  it('DELETE /me removes the profile, trip links, sessions and WhatsApp alerts', async () => {
    const a = await signIn(A);
    const trip = await call('POST', '/trips', { demo: true }, auth(a.idToken));
    await call('POST', '/whatsapp', waMsg('919876543210', trip.body.code)); // WhatsApp alerts for this trip
    expect(store.has(`TRIP#${trip.body.token}|WA#919876543210`)).toBe(true);
    const b = await signIn(B);
    await call('POST', '/trips', { demo: true }, auth(b.idToken));
    await call('POST', '/auth/start', { phone: A }); // a pending login goes too
    expect((await call('DELETE', '/me', undefined, auth(a.idToken))).status).toBe(200);
    expect((await call('DELETE', '/me', undefined, auth(a.idToken))).status).toBe(401); // already gone
    const left = [...store.values()].filter((r) => JSON.stringify(r).includes('9876543210'));
    // only the short-lived rate-limit rows stay, so deleting the account does not reset the limits
    expect(left.filter((r) => !/^START#|^FAILS$|^LOCK$/.test(r.sk)).map((r) => `${r.pk}|${r.sk}`)).toEqual([]);
    for (const r of left) expect(r.ttl * 1000 - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    expect((await call('GET', '/me', undefined, auth(a.idToken))).status).toBe(401);
    expect((await call('POST', '/auth/refresh', { refreshToken: a.refreshToken })).status).toBe(401);
    expect((await call('GET', `/trips/${trip.body.token}`)).status).toBe(200); // the trip itself stays for its link
    expect((await call('GET', '/me/trips', undefined, auth(b.idToken))).body.trips).toHaveLength(1); // B untouched
  });

  it('the webhook is shut outside local mode when WA_APP_SECRET is not set: a LOGIN message does nothing', async () => {
    const s = await call('POST', '/auth/start', { phone: A });
    delete process.env.LOCAL_DB;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await call('POST', '/whatsapp', waMsg('919876543210', s.body.waText))).status).toBe(503);
      expect((await call('POST', '/whatsapp', waMsg('919876543210', s.body.waText))).status).toBe(503);
      expect(sent).toHaveLength(0); // nothing ran, not even a reply
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('WA_APP_SECRET')).length).toBeLessThanOrEqual(1); // warned once per process
    } finally { warn.mockRestore(); process.env.LOCAL_DB = '1'; }
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(202);
  });

  it('webhook signature: correct HMAC accepted, wrong or missing refused', async () => {
    const secret = 'test-app-secret';
    const raw = JSON.stringify(waMsg('919876543210', 'hello'));
    const good = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyWebhookSignature(raw, good, secret)).toBe(true);
    expect(verifyWebhookSignature(Buffer.from(raw), good.toUpperCase().replace('SHA256=', 'sha256='), secret)).toBe(true);
    expect(verifyWebhookSignature(raw + ' ', good, secret)).toBe(false);
    expect(verifyWebhookSignature(raw, 'sha256=' + createHmac('sha256', 'other').update(raw).digest('hex'), secret)).toBe(false);
    expect(verifyWebhookSignature(raw, 'sha256=abc', secret)).toBe(false);
    expect(verifyWebhookSignature(raw, undefined, secret)).toBe(false);
    expect(verifyWebhookSignature(raw, good, '')).toBe(false);

    // through the webhook, outside local mode: signed LOGIN works, unsigned is rejected before anything runs
    const s = await call('POST', '/auth/start', { phone: A });
    delete process.env.LOCAL_DB;
    process.env.WA_APP_SECRET = secret;
    try {
      const login = JSON.stringify(waMsg('919876543210', s.body.waText));
      const sign = (b: string) => ({ 'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(b).digest('hex') });
      expect((await call('POST', '/whatsapp', login)).status).toBe(401);
      expect((await call('POST', '/whatsapp', login, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).status).toBe(401);
      expect(sent).toHaveLength(0);
      expect((await call('POST', '/whatsapp', login, sign(login))).status).toBe(200);
      expect(sent.at(-1)!.text).toMatch(/signed in/);
    } finally { process.env.LOCAL_DB = '1'; delete process.env.WA_APP_SECRET; }
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(200);
  });
});
