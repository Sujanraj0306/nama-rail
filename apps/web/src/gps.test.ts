import { describe, expect, it } from 'vitest';
import { fixFromPosition, gpsQuality, simAllowed, simulatedFix, STALE_FIX_MS } from './gps';

const T = Date.UTC(2026, 11, 24, 15, 0);
const stops = [
  { code: 'NDLS', name: 'New Delhi', lat: 28.643, lon: 77.219, dep: T },
  { code: 'CNB', name: 'Kanpur', lat: 26.454, lon: 80.351, arr: T + 330 * 60_000 },
];

describe('GPS quality', () => {
  it('good, weak over 500 m, stale after 2 min, none', () => {
    expect(gpsQuality({ lat: 1, lon: 2, at: T, accuracyM: 30 }, T)).toBe('good');
    expect(gpsQuality({ lat: 1, lon: 2, at: T }, T)).toBe('good');
    expect(gpsQuality({ lat: 1, lon: 2, at: T, accuracyM: 800 }, T)).toBe('weak');
    expect(gpsQuality({ lat: 1, lon: 2, at: T - STALE_FIX_MS - 1 }, T)).toBe('stale');
    expect(gpsQuality(null, T)).toBe('none');
  });
  it('a browser position becomes a fix with speed in km/h and its own time', () => {
    const f = fixFromPosition({ coords: { latitude: 26.5, longitude: 80.3, speed: 20, accuracy: 12 }, timestamp: T - 3000 }, T);
    expect(f).toEqual({ lat: 26.5, lon: 80.3, at: T - 3000, speedKmh: 72, accuracyM: 12 });
    // a phone clock far off: the time it arrived instead
    expect(fixFromPosition({ coords: { latitude: 1, longitude: 2, speed: null, accuracy: 5 }, timestamp: T - 3_600_000 }, T).at).toBe(T);
  });
});

describe('GPS replay (test mode)', () => {
  it('only on localhost, 127.0.0.1 or *.localhost, never on the live host', () => {
    expect(simAllowed('localhost', '?simulateGps=1')).toBe(true);
    expect(simAllowed('127.0.0.1', '?x=2&simulateGps=1')).toBe(true);
    expect(simAllowed('app.localhost', '?simulateGps=1')).toBe(true);
    expect(simAllowed('lu58qruhgf.execute-api.ap-southeast-2.amazonaws.com', '?simulateGps=1')).toBe(false);
    expect(simAllowed('localhost.evil.com', '?simulateGps=1')).toBe(false);
    expect(simAllowed('localhost', '')).toBe(false);
  });
  it('replayed fixes move forward along the route at the given speed and stop at the end', () => {
    const a = simulatedFix(stops, 0.2, 0, 90, T)!, b = simulatedFix(stops, 0.2, 60_000, 90, T + 60_000)!;
    expect(a.simulated).toBe(true);
    expect(b.lat).toBeLessThan(a.lat); // heading south-east to Kanpur
    expect(b.lon).toBeGreaterThan(a.lon);
    const end = simulatedFix(stops, 0.99, 3_600_000, 90, T)!;
    expect(end.lat).toBeCloseTo(26.454, 5);
    expect(end.speedKmh).toBe(0);
  });
});

import { simStartAt } from './gps';
import { placeAtProgress } from '@nama/engine';
describe('GPS replay start km before the end (test mode)', () => {
  it('starts 12 km before the last stop; without the option, where it was', () => {
    const s = { stops, progress: 0.1 };
    const p = simStartAt(s, 12);
    const at = placeAtProgress(stops, p.progress)!;
    expect(at.totalKm - at.progressKm).toBeCloseTo(12, 3);
    expect(simStartAt(s)).toBe(s);
  });
});
