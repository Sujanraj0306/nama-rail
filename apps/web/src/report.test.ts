import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
vi.stubGlobal('location', { origin: 'https://namarail.app', pathname: '/t/abc', search: '?tab=map' });
const { recordError, lastError, forgetError } = await import('./report');

describe('errors worth a bug report', () => {
  beforeEach(() => store.clear());
  it('keeps our own errors with the page, ignores other sites and browser noise', () => {
    expect(recordError('TypeError: x is undefined', 'at f (https://namarail.app/assets/index-a.js:1:2)', 'https://namarail.app/assets/index-a.js')).toBe(true);
    expect(lastError()).toMatchObject({ message: 'TypeError: x is undefined', page: '/t/abc?tab=map' });
    store.clear();
    expect(recordError('boom', undefined, 'https://tiles.openfreemap.org/x.js')).toBe(false);
    expect(recordError('ResizeObserver loop completed with undelivered notifications.')).toBe(false);
    expect(recordError('Script error.')).toBe(false);
    expect(recordError('TypeError: Failed to fetch')).toBe(false);
    expect(lastError()).toBeNull();
    expect(recordError('x'.repeat(1000))).toBe(true);
    expect(lastError()!.message).toHaveLength(400);
    forgetError(); expect(lastError()).toBeNull();
  });
});
