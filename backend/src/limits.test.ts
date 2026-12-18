import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
const { allows, resetSalt } = await import('./limits');

describe('per-address limits', () => {
  beforeEach(() => { store.clear(); resetSalt(); delete process.env.LIMITS_SALT; });
  it('counts per address under an HMAC with a stored salt, never a plain hash of the address', async () => {
    const ip = '203.0.113.9';
    for (let i = 0; i < 3; i++) expect(await allows(ip, 'TEST', 3, 3_600_000)).toBe(true);
    expect(await allows(ip, 'TEST', 3, 3_600_000)).toBe(false);
    expect(await allows('198.51.100.7', 'TEST', 3, 3_600_000)).toBe(true);
    const keys = [...store.keys()].filter((k) => k.startsWith('IP#'));
    expect(keys).toHaveLength(2);
    const plain = `IP#${createHash('sha256').update(ip).digest('hex').slice(0, 24)}`;
    expect(keys.some((k) => k.startsWith(plain))).toBe(false);
    expect(JSON.stringify([...store.entries()])).not.toContain(ip);
    expect(store.get('CONFIG|LIMITS').value).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    // the same salt after a cold start: the count goes on
    resetSalt();
    expect(await allows(ip, 'TEST', 3, 3_600_000)).toBe(false);
  });
  it('no address (local runs): never limited', async () => {
    for (let i = 0; i < 5; i++) expect(await allows(undefined, 'TEST', 1, 60_000)).toBe(true);
    expect(store.size).toBe(0);
  });
});
