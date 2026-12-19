import { describe, expect, it } from 'vitest';
import { cumulativeKm, delayAtPlace, distKm, estimateProgress, placeAtProgress, placeOnRoute, routeToleranceKm } from './geo';

const T0 = Date.UTC(2026, 11, 24, 15, 0);
const M = 60_000;
// New Delhi - Kanpur - Lucknow: two long stretches (about 400 km and 70 km)
const stops = [
  { code: 'NDLS', name: 'New Delhi', lat: 28.643, lon: 77.219, dep: T0 },
  { code: 'CNB', name: 'Kanpur', lat: 26.454, lon: 80.351, arr: T0 + 330 * M, dep: T0 + 335 * M },
  { code: 'LKO', name: 'Lucknow', lat: 26.832, lon: 80.923, arr: T0 + 450 * M },
];
const along = (t: number) => ({ lat: stops[0].lat + (stops[1].lat - stops[0].lat) * t, lon: stops[0].lon + (stops[1].lon - stops[0].lon) * t });

describe('route snap helpers (offline tracking)', () => {
  it('cumulative distance along the stops', () => {
    const c = cumulativeKm(stops);
    expect(c[0]).toBe(0);
    expect(c[1]).toBeCloseTo(distKm(28.643, 77.219, 26.454, 80.351), 6);
    expect(c[2]).toBeGreaterThan(c[1]);
  });

  it('tolerance grows with a long stretch, within 3 to 25 km', () => {
    expect(routeToleranceKm(5)).toBe(3);
    expect(routeToleranceKm(100)).toBe(15);
    expect(routeToleranceKm(400)).toBe(25);
  });

  it('a fix 10 km off the straight line of a 400 km stretch is still on the route (the old 3 km rule dropped it)', () => {
    const mid = along(0.5);
    const off = { lat: mid.lat + 0.07, lon: mid.lon + 0.06 }; // about 10 km to the side
    const p = placeOnRoute(stops, off.lat, off.lon)!;
    expect(p.offRouteKm).toBeGreaterThan(8);
    expect(p.onRoute).toBe(true);
    expect(p.segment).toBe(0);
    expect(p.lastIdx).toBe(0);
    expect(p.nextIdx).toBe(1);
    expect(p.kmToNext!).toBeGreaterThan(150);
    // the marker goes on the line, not where the fix is
    expect(Math.abs(p.lat - mid.lat)).toBeLessThan(0.1);
    expect(placeOnRoute(stops, 30.5, 75)!.onRoute).toBe(false); // far away: not on this route
  });

  it('moving fixes move the place forward; passing a stop changes last and next', () => {
    const a = placeOnRoute(stops, along(0.3).lat, along(0.3).lon)!;
    const b = placeOnRoute(stops, along(0.6).lat, along(0.6).lon)!;
    expect(b.progress).toBeGreaterThan(a.progress);
    expect(b.lat).not.toBe(a.lat);
    const atKanpur = placeOnRoute(stops, 26.455, 80.352)!;
    expect(atKanpur.lastIdx).toBe(1);
    expect(atKanpur.nextIdx).toBe(2);
    const end = placeOnRoute(stops, 26.832, 80.923)!;
    expect(end.lastIdx).toBe(2);
    expect(end.nextIdx).toBeUndefined();
  });

  it('delay at a GPS place: an hour behind the timetable', () => {
    const p = placeOnRoute(stops, along(0.5).lat, along(0.5).lon)!;
    expect(Math.abs(delayAtPlace(stops, p, T0 + 225 * M)! - 60)).toBeLessThanOrEqual(2);
  });

  it('a place from the timetable estimate sits on the line and agrees with the progress', () => {
    const pr = estimateProgress(stops, 20, T0 + 200 * M);
    const p = placeAtProgress(stops, pr)!;
    expect(p.progress).toBeCloseTo(pr, 6);
    expect(p.onRoute).toBe(true);
    expect(p.offRouteKm).toBe(0);
    expect(placeAtProgress(stops, 0)!.lat).toBeCloseTo(28.643, 6);
    expect(placeAtProgress(stops, 1)!.lon).toBeCloseTo(80.923, 6);
    expect(placeAtProgress([stops[0]], 0.5)).toBeNull();
  });
});
