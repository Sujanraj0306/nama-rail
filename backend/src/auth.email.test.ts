// Email sign-in in local mode (no Cognito): the code goes to the local mailbox (devmail.ts) that e2e reads.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
process.env.LLM_PROVIDER = 'off';
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;

const { handler } = await import('./handlers/api');
const { resetFlags } = await import('./flags');
const { put } = await import('./db');

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}, ip?: string, q: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method, sourceIp: ip } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: q } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const mailCode = async (to: string) => {
  const m = await call('GET', '/dev/last-email', undefined, {}, undefined, { to });
  expect(m.status).toBe(200);
  return /\b(\d{6})\b/.exec(m.body.text)![1];
};
const logs: string[] = [];

describe('email sign-in (local mode)', () => {
  beforeEach(() => {
    store.clear(); logs.length = 0; resetFlags(); delete process.env.WA_ENABLED;
    for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')); });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it('start with phone + email -> code by email -> verify gives tokens; the session works and /me shows the masked email', async () => {
    const s = await call('POST', '/auth/start', { phone: '98765 43210', email: ' Asha.K@Gmail.com ' });
    expect(s.status).toBe(200);
    expect(s.body).toEqual({ loginId: expect.any(String), via: 'email', emailMasked: 'a***@gmail.com', codeSent: true });
    const mail = (await call('GET', '/dev/last-email', undefined, {}, undefined, { to: 'asha.k@gmail.com' })).body;
    expect(mail.subject).toBe('Your Nama Rail sign-in code');
    expect(mail.text).toMatch(/^Your Nama Rail sign-in code is \d{6}\./);
    const code = await mailCode('asha.k@gmail.com');
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(202); // no code yet
    const v = await call('POST', '/auth/verify', { loginId: s.body.loginId, code });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ phoneMasked: '••••••3210', expiresIn: 3600 });
    const me = await call('GET', '/me', undefined, { authorization: `Bearer ${v.body.idToken}` });
    expect(me.body).toEqual({ phoneMasked: '••••••3210', waOptIn: false, onboarded: false, emailMasked: 'a***@gmail.com' });
    // refresh keeps the session going (30 days)
    expect((await call('POST', '/auth/refresh', { refreshToken: v.body.refreshToken })).status).toBe(200);
    // the address and the code never reach a log, nor the table
    const all = logs.join('\n') + JSON.stringify([...store.values()]);
    expect(all).not.toContain('asha.k@gmail.com');
    expect(logs.join('\n')).not.toContain(code);
    expect(logs.join('\n')).toContain('auth email code sent ••••••3210');
  });

  it('a wrong code says how many tries are left; 4 wrong codes end that login, the number can start again', async () => {
    const s = await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' });
    const code = await mailCode('a@b.in');
    const bad = code === '000000' ? '111111' : '000000';
    expect(await call('POST', '/auth/verify', { loginId: s.body.loginId, code: bad })).toMatchObject({ status: 400, body: { error: 'Wrong code. 3 tries left.' } });
    await call('POST', '/auth/verify', { loginId: s.body.loginId, code: bad });
    await call('POST', '/auth/verify', { loginId: s.body.loginId, code: bad });
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId, code: bad })).status).toBe(429);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId, code })).status).toBe(410); // gone
    const again = await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' });
    expect((await call('POST', '/auth/verify', { loginId: again.body.loginId, code: await mailCode('a@b.in') })).status).toBe(200);
  });

  it('an emailed code expires after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' });
    const code = await mailCode('a@b.in');
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1000);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId, code })).status).toBe(410);
  });

  it('refuses a bad email or number with a clear message', async () => {
    expect(await call('POST', '/auth/start', { phone: '9876543210', email: 'not-an-email' })).toMatchObject({ status: 400, body: { code: 'email-bad' } });
    expect((await call('POST', '/auth/start', { phone: '12345', email: 'a@b.in' })).status).toBe(400);
  });

  it('the first email binds the number: another email gets the same answer, but no email and no way in', async () => {
    const s = await call('POST', '/auth/start', { phone: '9876543210', email: 'owner@b.in' });
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId, code: await mailCode('owner@b.in') })).status).toBe(200);
    const x = await call('POST', '/auth/start', { phone: '9876543210', email: 'stranger@b.in' });
    // same shape as a real start: the answer does not tell that the number has an account
    expect(x).toEqual({ status: 200, body: { loginId: expect.any(String), via: 'email', emailMasked: 's***@b.in', codeSent: true } });
    expect((await call('GET', '/dev/last-email', undefined, {}, undefined, { to: 'stranger@b.in' })).status).toBe(404);
    for (const code of ['000000', '123456', '999999']) expect((await call('POST', '/auth/verify', { loginId: x.body.loginId, code })).status).toBe(400);
    expect((await call('POST', '/auth/verify', { loginId: x.body.loginId, code: '111111' })).status).toBe(429);
    // the owner still signs in with their own email
    const o = await call('POST', '/auth/start', { phone: '9876543210', email: 'OWNER@b.in' });
    expect((await call('POST', '/auth/verify', { loginId: o.body.loginId, code: await mailCode('owner@b.in') })).status).toBe(200);
  });

  it('an account made by WhatsApp cannot be taken by an email', async () => {
    const { upsertUser } = await import('./accounts');
    await upsertUser('+919876543210', { waLastInbound: Date.now() });
    const x = await call('POST', '/auth/start', { phone: '9876543210', email: 'stranger@b.in' });
    expect(x.status).toBe(200);
    expect((await call('GET', '/dev/last-email', undefined, {}, undefined, { to: 'stranger@b.in' })).status).toBe(404);
    expect((await call('POST', '/auth/verify', { loginId: x.body.loginId, code: '123456' })).status).toBe(400);
    expect(logs.join('\n')).toContain('auth email start refused');
  });

  it('two emails racing for a new number: only the first to finish binds it', async () => {
    const a = await call('POST', '/auth/start', { phone: '9876543210', email: 'one@b.in' });
    const b = await call('POST', '/auth/start', { phone: '9876543210', email: 'two@b.in' });
    const ca = await mailCode('one@b.in'), cb = await mailCode('two@b.in');
    expect((await call('POST', '/auth/verify', { loginId: a.body.loginId, code: ca })).status).toBe(200);
    expect((await call('POST', '/auth/verify', { loginId: b.body.loginId, code: cb })).status).toBe(409);
  });

  it('limits: 3 codes per number per 10 minutes, 10 starts per address, a daily cap for everyone', async () => {
    for (let i = 0; i < 3; i++) expect((await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' })).status).toBe(200);
    expect(await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' })).toMatchObject({ status: 429, body: { code: 'codes-10min' } });
    // per client address (10 starts per 10 minutes, with or without email)
    for (let i = 0; i < 10; i++) await call('POST', '/auth/start', { phone: `98765432${String(i).padStart(2, '0')}`, email: `x${i}@b.in` }, {}, '203.0.113.9');
    expect((await call('POST', '/auth/start', { phone: '9123456789', email: 'y@b.in' }, {}, '203.0.113.9')).status).toBe(429);
    // everyone's daily cap (Cognito's own email sends about 50 a day)
    process.env.EMAIL_DAILY_CAP = '2';
    store.clear();
    await call('POST', '/auth/start', { phone: '9123456781', email: 'p@b.in' });
    await call('POST', '/auth/start', { phone: '9123456782', email: 'q@b.in' });
    expect(await call('POST', '/auth/start', { phone: '9123456783', email: 'r@b.in' })).toMatchObject({ status: 429, body: { code: 'email-cap' } });
    delete process.env.EMAIL_DAILY_CAP;
  });

  it('the local mailbox is only there in local mode', async () => {
    await call('POST', '/auth/start', { phone: '9876543210', email: 'a@b.in' });
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'api';
    try { expect((await call('GET', '/dev/last-email', undefined, {}, undefined, { to: 'a@b.in' })).status).toBe(404); }
    finally { delete process.env.AWS_LAMBDA_FUNCTION_NAME; }
    expect((await call('GET', '/dev/last-email', undefined, {}, undefined, { to: 'nobody@b.in' })).status).toBe(404);
  });

  it('without an email the WhatsApp start still answers (the app offers it only while WA_ENABLED is on)', async () => {
    const s = await call('POST', '/auth/start', { phone: '9876543210' });
    expect(s.body.waText).toMatch(/^LOGIN \d{6}$/);
  });

  it('/api/config says whether WhatsApp is on: table row first, then env WA_ENABLED, default off', async () => {
    expect((await call('GET', '/config')).body.waEnabled).toBe(false);
    process.env.WA_ENABLED = 'true'; resetFlags();
    expect((await call('GET', '/config')).body.waEnabled).toBe(true);
    await put({ pk: 'CONFIG', sk: 'FLAGS', waEnabled: false }); resetFlags();
    expect((await call('GET', '/config')).body.waEnabled).toBe(false);
    await put({ pk: 'CONFIG', sk: 'FLAGS', waEnabled: true }); delete process.env.WA_ENABLED; resetFlags();
    expect((await call('GET', '/config')).body.waEnabled).toBe(true);
  });
});
