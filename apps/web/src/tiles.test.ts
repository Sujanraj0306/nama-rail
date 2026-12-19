import { describe, expect, it } from 'vitest';
import type { TripView } from './api';
import { corridor, latToY, lonToX, routeSig, routeTiles, TILE_CAP, tileUrl, wantTiles } from './tiles';

const route = [
  { lat: 28.643, lon: 77.219 }, { lat: 26.454, lon: 80.351 }, { lat: 26.832, lon: 80.923 }, { lat: 26.152, lon: 85.897 },
];

describe('tiles along the route', () => {
  it('slippy-map tile numbers', () => {
    expect(lonToX(0, 1)).toBe(1);
    expect(latToY(0, 1)).toBe(1);
    expect([lonToX(77.219, 10), latToY(28.643, 10)]).toEqual([731, 426]); // New Delhi at z10 (checked by hand: y = 426.9)
  });
  it('a corridor covers both ends and has no gaps', () => {
    const c = corridor(route.slice(0, 2), 9, 0);
    expect(c).toContainEqual({ z: 9, x: lonToX(77.219, 9), y: latToY(28.643, 9) });
    expect(c).toContainEqual({ z: 9, x: lonToX(80.351, 9), y: latToY(26.454, 9) });
    expect(c.length).toBeGreaterThan(5);
    expect(corridor(route.slice(0, 1), 9, 1).length).toBe(9);
  });
  it('a 1,200 km trip stays under about 400 tiles, low zooms first, with a close look at the stations', () => {
    const t = routeTiles(route, [route[2], route[3]]);
    expect(t.length).toBeLessThanOrEqual(TILE_CAP);
    expect(t.length).toBeGreaterThan(100);
    expect(t[0].z).toBe(5);
    expect(t.some((x) => x.z === 12)).toBe(true);
    expect(new Set(t.map((x) => `${x.z}/${x.x}/${x.y}`)).size).toBe(t.length);
    expect(routeTiles([], [])).toEqual([]);
    expect(routeTiles(route, [], { cap: 50 }).length).toBeLessThanOrEqual(50);
  });
  it('fills a TileJSON template', () => {
    expect(tileUrl('https://tiles.openfreemap.org/planet/x/{z}/{x}/{y}.pbf', { z: 7, x: 91, y: 53 })).toBe('https://tiles.openfreemap.org/planet/x/7/91/53.pbf');
  });
  it('fetched once per route a week, online, never by a test robot or with data saver', () => {
    const now = Date.UTC(2026, 11, 24, 10);
    const v = { token: 't', demo: false, legs: [{ id: 'L1', to: 'CNB', schedArr: now + 3_600_000, stops: [{ code: 'NDLS', lat: 1, lon: 2 }, { code: 'CNB', lat: 2, lon: 3 }] }] } as unknown as TripView;
    const env = { online: true, webdriver: false, saveData: false };
    expect(wantTiles(v, null, env, now)).toBe(true);
    expect(wantTiles(v, null, { ...env, online: false }, now)).toBe(false);
    expect(wantTiles(v, null, { ...env, webdriver: true }, now)).toBe(false);
    expect(wantTiles(v, null, { ...env, saveData: true }, now)).toBe(false);
    expect(wantTiles(v, { sig: routeSig(v), at: now - 86_400_000, ok: 300, failed: 0 }, env, now)).toBe(false);
    expect(wantTiles(v, { sig: 'other', at: now, ok: 300, failed: 0 }, env, now)).toBe(true);
    expect(wantTiles(v, null, env, now + 10 * 3_600_000)).toBe(false); // the trip is over
  });
});

import { tileBudget } from './tiles';
describe('tile budget by connection', () => {
  it('mobile data or a slow network saves fewer tiles and bytes than Wi-Fi; unknown (iPhone) is treated as Wi-Fi', () => {
    const wifi = tileBudget({ type: 'wifi', effectiveType: '4g' });
    expect(wifi.cap).toBe(400);
    expect(wifi.maxBytes).toBe(30 * 1024 * 1024);
    expect(tileBudget({ type: 'cellular', effectiveType: '4g' })).toEqual({ cap: 150, maxBytes: 8 * 1024 * 1024 });
    expect(tileBudget({ effectiveType: '3g' }).cap).toBe(150);
    expect(tileBudget(undefined)).toEqual(wifi);
  });
});
