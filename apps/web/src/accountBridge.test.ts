import { describe, expect, it, vi } from 'vitest';
import { makeBridge } from './accountBridge';
import { createSession, type Session, type Store } from './session';

const MIN = 60_000;
const memStore = (v?: Session): Store => ({ get: async () => v, set: async (x) => { v = x; }, clear: async () => { v = undefined; } });
const trip = { token: 'tok12345', title: 'New Delhi → Darbhanga', firstDep: 1, lastArr: 2, legs: 2 };

/** A fake /api with sign-in, refresh, sign-out and /me/trips. */
function setup(now: () => number, opts: { tripsStatus?: number } = {}) {
  const fetch = vi.fn(async (url: string, init: any) => {
    const r = ({
      'POST /api/auth/verify': { status: 200, body: { idToken: 'id1', accessToken: 'a1', refreshToken: 'r1', expiresIn: 3600, phoneMasked: '••••••3210' } },
      'POST /api/auth/refresh': { status: 200, body: { idToken: 'id2', accessToken: 'a2', expiresIn: 3600 } },
      'POST /api/auth/signout': { status: 200, body: { ok: true } },
      'GET /api/me/trips': { status: opts.tripsStatus ?? 200, body: { trips: [trip] } },
    } as Record<string, { status: number; body: any }>)[`${init.method} ${url}`] ?? { status: 404, body: {} };
    return { status: r.status, ok: r.status < 300, json: async () => r.body };
  });
  const s = createSession({ store: memStore(), fetch, now });
  return { s, fetch, b: makeBridge(s) };
}

describe('My trips ↔ account bridge', () => {
  it('signed out: no account trips and no call to /me/trips', async () => {
    const { b, fetch } = setup(() => 0);
    expect(await b.accountTrips()).toEqual([]);
    expect(b.isSignedIn()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('signed in: lists the account trips; tells My trips once on sign-in and once on sign-out, not on a token refresh', async () => {
    let t = 1_000_000;
    const { s, b } = setup(() => t);
    const f = vi.fn();
    b.onAccountChange(f);
    await s.verifyLogin('login1');
    expect(f).toHaveBeenCalledTimes(1);
    expect(await b.accountTrips()).toEqual([trip]);
    t += 58 * MIN; // under 5 minutes left: the next call refreshes silently
    expect(await s.authHeader()).toEqual({ authorization: 'Bearer id2' });
    expect(f).toHaveBeenCalledTimes(1);
    await s.signOut();
    expect(f).toHaveBeenCalledTimes(2);
    expect(await b.accountTrips()).toEqual([]);
  });

  it('a failing /me/trips (offline, server error) leaves My trips with the phone trips only', async () => {
    const { s, b } = setup(() => 1_000_000, { tripsStatus: 500 });
    await s.verifyLogin('login1');
    expect(await b.accountTrips()).toEqual([]);
  });
});

import { tripsToMove } from './accountBridge';
describe('after sign-in: which trips to offer to move', () => {
  it("this phone's own trips the account does not have; never the demo or trips copied in from an account", () => {
    const local = [{ token: 'aaaaaaaa1' }, { token: 'bbbbbbbb2', demo: true }, { token: 'cccccccc3', fromAccount: true }, { token: 'dddddddd4' }];
    expect(tripsToMove(local, ['dddddddd4', 'zzzzzzzz9'])).toEqual(['aaaaaaaa1']);
    expect(tripsToMove([], ['x'])).toEqual([]);
  });
});
