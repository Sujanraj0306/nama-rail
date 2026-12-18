import { describe, expect, it } from 'vitest';
import { buzzStep, dueStation, thresholdFor } from './arrivalBanner';

const a = (code: string, minutesAway: number, final = false) => ({ code, name: code === 'LKO' ? 'Lucknow' : 'Darbhanga', etaAt: 0, minutesAway, final });

describe('station banner', () => {
  it('shows the nearest station 20 minutes away or less', () => {
    expect(dueStation(undefined)).toBeUndefined();
    expect(dueStation([a('LKO', 21)])).toBeUndefined();
    expect(dueStation([a('LKO', 20)])?.code).toBe('LKO');
    expect(dueStation([a('DBG', 400, true), a('LKO', 12)])?.code).toBe('LKO');
    expect(dueStation([a('LKO', -1)])).toBeUndefined();
  });
  it('thresholds match the server alerts (20 and 10 minutes)', () => {
    expect([20, 14, 11, 10, 3, 0].map(thresholdFor)).toEqual([20, 20, 20, 10, 10, 10]);
  });
  it('buzzes once per station and threshold; first seen at 8 min marks 20 as done too', () => {
    let f: string[] = [];
    let r = buzzStep(f, a('LKO', 19)); expect(r.buzz).toBe(true); f = r.fired;
    r = buzzStep(f, a('LKO', 15)); expect(r.buzz).toBe(false);
    r = buzzStep(f, a('LKO', 9)); expect(r.buzz).toBe(true); f = r.fired;
    r = buzzStep(f, a('LKO', 4)); expect(r.buzz).toBe(false);
    r = buzzStep(f, a('LKO', 18)); expect(r.buzz).toBe(false); // ETA jitter back out: no repeat
    const g = buzzStep([], a('DBG', 8, true));
    expect(g).toEqual({ buzz: true, fired: ['DBG:20', 'DBG:10'] });
    expect(buzzStep(g.fired, a('DBG', 16, true)).buzz).toBe(false);
  });
});
