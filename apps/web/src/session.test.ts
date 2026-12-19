import { describe, expect, it, vi } from 'vitest';
import { ApiError, createSession, needsRefresh, phoneFromInput, type Session, type Store } from './session';

const MIN = 60_000;
const memStore = (init?: Session) => {
  let v = init;
  const s: Store & { value: () => Session | undefined } = { get: async () => v, set: async (x) => { v = x; }, clear: async () => { v = undefined; }, value: () => v };
  return s;
};
type Call = { url: string; method: string; headers: Record<string, string>; body?: any };
/** A fake /api: `routes` answers by "METHOD /path"; every call is recorded. */
function fakeApi(routes: Record<string, (c: Call) => { status: number; body?: any }>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: any) => {
    const c: Call = { url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const h = routes[`${init.method} ${url.replace(/^\/api/, '')}`];
    if (!h) return { status: 404, ok: false, json: async () => ({ error: 'Not found' }) };
    const r = h(c);
    return { status: r.status, ok: r.status < 300, json: async () => r.body ?? {} };
  });
  return { fetch, calls };
}
const sess = (o: Partial<Session> = {}): Session => ({ idToken: 'id1', accessToken: 'ac1', refreshToken: 'rt1', expiresAt: 0, phoneMasked: '••••••3210', ...o });

describe('phone number typed next to +91', () => {
  it('accepts Indian mobiles in the usual forms and full international numbers', () => {
    expect(phoneFromInput('98765 43210')).toBe('+919876543210');
    expect(phoneFromInput('098765-43210')).toBe('+919876543210');
    expect(phoneFromInput('91 98765 43210')).toBe('+919876543210');
    expect(phoneFromInput('+91 98765 43210')).toBe('+919876543210');
    expect(phoneFromInput('+1 555 646 5795')).toBe('+15556465795');
    expect(phoneFromInput('0015556465795')).toBe('+15556465795');
  });
  it('rejects short, landline-looking and non-numeric input', () => {
    for (const x of ['', '12345', '5876543210', '+91 58765 43210', 'abc', '98765 4321', '+0123456789']) expect(phoneFromInput(x)).toBeNull();
  });
});

describe('session', () => {
  it('loads the saved session (IndexedDB) on start and sends the id token', async () => {
    const now = 1_000_000;
    const { fetch } = fakeApi({});
    const s = createSession({ store: memStore(sess({ expiresAt: now + 60 * MIN })), fetch, now: () => now });
    await s.ready;
    expect(s.isSignedIn()).toBe(true);
    expect(s.getPhoneMasked()).toBe('••••••3210');
    expect(await s.authHeader()).toEqual({ authorization: 'Bearer id1' });
    expect(fetch).not.toHaveBeenCalled(); // 60 min left: no refresh
  });

  it('refreshes silently when less than 5 minutes are left, once for parallel requests', async () => {
    let now = 1_000_000;
    const store = memStore(sess({ expiresAt: now + 4 * MIN }));
    const { fetch, calls } = fakeApi({ 'POST /auth/refresh': () => ({ status: 200, body: { idToken: 'id2', accessToken: 'ac2', expiresIn: 3600 } }) });
    const s = createSession({ store, fetch, now: () => now });
    expect(needsRefresh({ expiresAt: now + 4 * MIN }, now)).toBe(true);
    expect(needsRefresh({ expiresAt: now + 6 * MIN }, now)).toBe(false);
    const [a, b] = await Promise.all([s.authHeader(), s.authHeader()]);
    expect(a).toEqual({ authorization: 'Bearer id2' });
    expect(b).toEqual({ authorization: 'Bearer id2' });
    expect(calls.filter((c) => c.url === '/api/auth/refresh')).toHaveLength(1);
    expect(calls[0].body).toEqual({ refreshToken: 'rt1' });
    expect(store.value()).toMatchObject({ idToken: 'id2', refreshToken: 'rt1', expiresAt: now + 3600_000 }); // saved for the next start
    now += 10 * MIN;
    await s.authHeader();
    expect(calls).toHaveLength(1);
  });

  it('on a 401 it refreshes once and retries; if the refresh is refused the session is cleared', async () => {
    const now = 1_000_000;
    const { fetch, calls } = fakeApi({
      'GET /me': (c) => (c.headers.authorization === 'Bearer id2' ? { status: 200, body: { phoneMasked: '••••••3210', waOptIn: false, onboarded: true } } : { status: 401, body: { error: 'Please sign in.' } }),
      'POST /auth/refresh': () => ({ status: 200, body: { idToken: 'id2', accessToken: 'ac2', expiresIn: 3600 } }),
    });
    const s = createSession({ store: memStore(sess({ expiresAt: now + 30 * MIN })), fetch, now: () => now });
    expect(await s.me()).toMatchObject({ onboarded: true });
    expect(calls.map((c) => `${c.method} ${c.url} ${c.headers.authorization ?? ''}`)).toEqual(['GET /api/me Bearer id1', 'POST /api/auth/refresh ', 'GET /api/me Bearer id2']);
    expect(s.current()?.onboarded).toBe(true);

    // account deleted elsewhere: /me 401 and the refresh is refused -> signed out here too
    const store = memStore(sess({ expiresAt: now + 30 * MIN }));
    const dead = fakeApi({ 'GET /me': () => ({ status: 401, body: { error: 'Please sign in.' } }), 'POST /auth/refresh': () => ({ status: 401, body: { error: 'Please sign in again.' } }) });
    const s2 = createSession({ store, fetch: dead.fetch, now: () => now });
    await expect(s2.me()).rejects.toBeInstanceOf(ApiError);
    expect(s2.isSignedIn()).toBe(false);
    expect(store.value()).toBeUndefined();
    expect(dead.calls.filter((c) => c.url === '/api/me')).toHaveLength(1); // no retry after a refused refresh
  });

  it('offline refresh keeps the session; an expired token is not sent', async () => {
    let now = 1_000_000;
    const fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const s = createSession({ store: memStore(sess({ expiresAt: now + 2 * MIN })), fetch: fetch as any, now: () => now });
    expect(await s.authHeader()).toEqual({ authorization: 'Bearer id1' }); // still valid for 2 minutes
    expect(s.isSignedIn()).toBe(true);
    now += 3 * MIN;
    expect(await s.authHeader()).toEqual({});
    expect(s.isSignedIn()).toBe(true); // tries again when back online
  });

  it('login: 202 is pending, 200 saves the tokens; errors carry their status', async () => {
    const now = 5_000_000;
    let ready = false;
    const store = memStore();
    const { fetch, calls } = fakeApi({
      'POST /auth/start': (c) => (c.body.phone === '+919876543210' ? { status: 200, body: { loginId: 'L1', waLink: 'https://wa.me/15556465795?text=LOGIN%20123456', waText: 'LOGIN 123456', codeSent: false } } : { status: 400, body: { error: 'Enter your mobile number' } }),
      'POST /auth/verify': () => (ready ? { status: 200, body: { idToken: 'id9', accessToken: 'ac9', refreshToken: 'rt9', expiresIn: 3600, phoneMasked: '••••••3210' } } : { status: 202, body: { pending: true } }),
    });
    const s = createSession({ store, fetch, now: () => now });
    const changes = vi.fn();
    s.subscribe(changes);
    const st = await s.startLogin('+919876543210');
    expect(st.waText).toBe('LOGIN 123456');
    await expect(s.startLogin('x')).rejects.toMatchObject({ status: 400 });
    expect(await s.verifyLogin('L1')).toBe('pending');
    expect(s.isSignedIn()).toBe(false);
    ready = true;
    expect(await s.verifyLogin('L1')).toBe('done');
    expect(s.isSignedIn()).toBe(true);
    expect(store.value()).toEqual({ idToken: 'id9', accessToken: 'ac9', refreshToken: 'rt9', expiresAt: now + 3600_000, phoneMasked: '••••••3210' });
    expect(changes).toHaveBeenCalled();
    expect(calls.find((c) => c.url === '/api/auth/verify')?.body).toEqual({ loginId: 'L1' }); // no code unless typed
  });

  it('sign out clears this phone at once and revokes on the server; delete calls DELETE /me then signs out', async () => {
    const now = 1_000_000;
    const store = memStore(sess({ expiresAt: now + 30 * MIN }));
    const { fetch, calls } = fakeApi({ 'POST /auth/signout': () => ({ status: 200, body: { ok: true } }), 'DELETE /me': () => ({ status: 200, body: { ok: true } }) });
    const s = createSession({ store, fetch, now: () => now });
    await s.ready;
    await s.signOut();
    expect(s.isSignedIn()).toBe(false);
    expect(store.value()).toBeUndefined();
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/auth/signout', body: { refreshToken: 'rt1' }, headers: { authorization: 'Bearer id1' } });

    const store2 = memStore(sess({ expiresAt: now + 30 * MIN }));
    const s2 = createSession({ store: store2, fetch, now: () => now });
    await s2.deleteAccount();
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/me', headers: { authorization: 'Bearer id1' } });
    expect(s2.isSignedIn()).toBe(false);
    expect(store2.value()).toBeUndefined();
  });

  it('claims device trips and lists account trips with the sign-in header', async () => {
    const now = 1_000_000;
    const { fetch, calls } = fakeApi({
      'POST /me/claim': (c) => ({ status: 200, body: { claimed: c.body.tokens.length } }),
      'GET /me/trips': () => ({ status: 200, body: { trips: [{ token: 'abcdefgh12', title: 'New Delhi → Darbhanga', firstDep: 1, lastArr: 2, legs: 2 }] } }),
      'POST /me/prefs': (c) => ({ status: 200, body: { phoneMasked: '••••••3210', waOptIn: !!c.body.waOptIn, onboarded: true } }),
    });
    const s = createSession({ store: memStore(sess({ expiresAt: now + 30 * MIN })), fetch, now: () => now });
    expect(await s.claimTrips(['abcdefgh12', 'zyxwvuts98'])).toEqual({ claimed: 2 });
    expect((await s.accountTrips())[0].title).toBe('New Delhi → Darbhanga');
    await s.setPrefs({ waOptIn: true, onboarded: true });
    expect(s.current()).toMatchObject({ waOptIn: true, onboarded: true });
    expect(calls.every((c) => c.headers.authorization === 'Bearer id1')).toBe(true);
  });
});

import { emailFromInput } from './session';
describe('email sign-in', () => {
  it('reads the typed email like the server does', () => {
    expect(emailFromInput('  Asha@Gmail.com ')).toBe('asha@gmail.com');
    for (const bad of ['', 'asha', 'asha@gmail', 'a b@x.in', 'a..b@x.in']) expect(emailFromInput(bad), bad).toBeNull();
  });

  it('start sends phone and email; the emailed code signs in and the session is saved', async () => {
    const now = 5_000_000;
    const { fetch, calls } = fakeApi({
      'POST /auth/start': (c) => ({ status: 200, body: { loginId: 'L1', via: 'email', emailMasked: 'a***@gmail.com', codeSent: true, echo: c.body } }),
      'POST /auth/verify': (c) => (c.body.code === '123456'
        ? { status: 200, body: { idToken: 'idE', accessToken: 'acE', refreshToken: 'rtE', expiresIn: 3600, phoneMasked: '••••••3210' } }
        : { status: 400, body: { error: 'Wrong code. 3 tries left.' } }),
    });
    const store = memStore();
    const s = createSession({ store, fetch, now: () => now });
    const st = await s.startEmailLogin('+919876543210', 'asha@gmail.com');
    expect(st).toMatchObject({ loginId: 'L1', via: 'email', emailMasked: 'a***@gmail.com' });
    expect(calls[0].body).toEqual({ phone: '+919876543210', email: 'asha@gmail.com' });
    await expect(s.verifyLogin('L1', '000000')).rejects.toMatchObject({ status: 400 });
    expect(await s.verifyLogin('L1', '123456')).toBe('done');
    expect(store.value()).toMatchObject({ idToken: 'idE', refreshToken: 'rtE', expiresAt: now + 3600_000 });
  });

  it('keeps the server error code (email-mismatch, email-cap) for the Hindi message', async () => {
    const { fetch } = fakeApi({ 'POST /auth/start': () => ({ status: 409, body: { error: 'This number signs in with a different email.', code: 'email-mismatch' } }) });
    const s = createSession({ store: memStore(), fetch });
    await expect(s.startEmailLogin('+919876543210', 'x@y.in')).rejects.toMatchObject({ status: 409, code: 'email-mismatch' });
  });
});
