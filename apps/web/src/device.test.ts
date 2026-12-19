import { describe, expect, it } from 'vitest';
import { DEVICE_RE, deviceId, newDeviceId } from './device';

const mem = (init: Record<string, string> = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m }; };

describe('device id', () => {
  it('is random, url-safe and fits the server rule (10-40 characters)', () => {
    const a = newDeviceId(), b = newDeviceId();
    expect(a).toMatch(DEVICE_RE);
    expect(a).toHaveLength(22);
    expect(a).not.toBe(b);
  });
  it('is made once and kept', () => {
    const s = mem();
    const id = deviceId(s);
    expect(deviceId(s)).toBe(id);
    expect(s.m.get('nama:device')).toBe(id);
  });
  it('keeps an old id that fits, and replaces one that does not', () => {
    expect(deviceId(mem({ 'nama:device': 'k3j4h5g6f7' }))).toBe('k3j4h5g6f7');
    const s = mem({ 'nama:device': 'abc' });
    expect(deviceId(s)).not.toBe('abc');
    expect(deviceId(s)).toMatch(DEVICE_RE);
  });
});
