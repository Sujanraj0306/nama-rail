import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('idb-keyval', () => ({ get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v); }, del: async (k: string) => { store.delete(k); } }));
vi.mock('./session', () => ({ authHeader: async () => ({}), refreshSession: async () => false }));
import { api, ApiError, TRIP_TIMEOUT_MS, unreachable } from './api';

const view = { token: 'tok', legs: [], connections: [], alerts: [] };
beforeEach(() => {
  store.clear();
  vi.stubGlobal('location', { origin: 'http://localhost', hostname: 'localhost', search: '' });
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('trip poll falls back to the saved copy (the frozen-marker root cause)', () => {
  it('a request that hangs on the train gives up after 12 s and the saved trip is used, marked offline', async () => {
    store.set('trip:tok', { view, savedAt: 123 });
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_u: string, init: { signal?: AbortSignal }) => new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
    const p = api.trip('tok');
    await vi.advanceTimersByTimeAsync(TRIP_TIMEOUT_MS + 10);
    await expect(p).resolves.toEqual({ view, offline: true, savedAt: 123 });
  });
  it('a gateway error (504) or no network: the saved copy', async () => {
    store.set('trip:tok', { view, savedAt: 5 });
    vi.stubGlobal('fetch', async () => ({ status: 504, ok: false, json: async () => ({}) }));
    expect((await api.trip('tok')).offline).toBe(true);
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    expect((await api.trip('tok')).offline).toBe(true);
  });
  it('offline by the browser: the saved copy at once, no request', async () => {
    store.set('trip:tok', { view, savedAt: 9 });
    vi.stubGlobal('navigator', { onLine: false });
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect(await api.trip('tok')).toEqual({ view, offline: true, savedAt: 9 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('online: saves the view with when it was fetched; a missing trip (404) is an error, not offline', async () => {
    vi.stubGlobal('fetch', async () => ({ status: 200, ok: true, json: async () => view }));
    const r = await api.trip('tok');
    expect(r.offline).toBe(false);
    expect((store.get('trip:tok') as any).savedAt).toBe(r.savedAt);
    vi.stubGlobal('fetch', async () => ({ status: 404, ok: false, json: async () => ({ error: 'Trip not found' }) }));
    await expect(api.trip('tok')).rejects.toThrow('Trip not found');
  });
  it('what counts as unreachable', () => {
    expect(unreachable(new TypeError('x'))).toBe(true);
    expect(unreachable(new ApiError('x', 503))).toBe(true);
    expect(unreachable(new ApiError('x', 404))).toBe(false);
    expect(unreachable(new Error('x'))).toBe(false);
  });
});

import { newestOnly } from './api';
describe('overlapping polls', () => {
  it('a slow poll that answers after a newer one was used is dropped', () => {
    const p = newestOnly();
    const a = p.start(), b = p.start();
    expect(p.use(b)).toBe(true); // the newer one (back online) answers first
    expect(p.use(a)).toBe(false); // the hung one times out later: ignored
    const c = p.start();
    expect(p.use(c)).toBe(true);
  });
});
