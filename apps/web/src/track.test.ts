import { describe, expect, it } from 'vitest';
import { estimateProgress, placeAtProgress } from '@nama/engine';
import type { LegView } from './api';
import { bearingOf, kmOnTrack, legTrack, nextStation, passedPart, pointAt, snapKm, trainOnTrack } from './track';

const H = 3_600_000, T0 = Date.parse('2026-12-19T10:00:00Z');
// A -> B -> C going north, the track bending east between them; X and Y passed without stopping
const stops = [
  { code: 'A', name: 'Alpha Jn', lat: 10, lon: 77, dep: T0 },
  { code: 'B', name: 'Bravo', lat: 10.2, lon: 77, arr: T0 + H, dep: T0 + H + 5 * 60_000, platform: '2' },
  { code: 'C', name: 'Charlie', lat: 10.4, lon: 77, arr: T0 + 2 * H },
];
const leg: LegView = {
  id: 'L1', trainNo: '12345', from: 'A', to: 'C', toName: 'Charlie', schedDep: T0, schedArr: T0 + 2 * H, stops,
  path: [[10, 77], [10.1, 77.05], [10.2, 77], [10.3, 77.05], [10.4, 77]],
  pathStns: [{ code: 'A', name: 'ALPHA JN', i: 0, halt: true }, { code: 'X', name: 'Xray', i: 1, halt: false }, { code: 'B', name: 'BRAVO', i: 2, halt: true }, { code: 'Y', name: 'Yankee', i: 3, halt: false }, { code: 'C', name: 'CHARLIE', i: 4, halt: true }],
  platformTo: { no: '5', live: true },
};

describe('track of a leg', () => {
  it('the route line through every station passed, names and times from the timetable', () => {
    const t = legTrack(leg)!;
    expect(t.real).toBe(true);
    expect(t.stns.map((s) => [s.code, s.halt])).toEqual([['A', true], ['X', false], ['B', true], ['Y', false], ['C', true]]);
    expect(t.stns[2]).toMatchObject({ name: 'Bravo', arr: T0 + H, platform: '2' });
    expect(t.cum[4]).toBeGreaterThan(44.2); // longer than the straight 44 km: it bends
  });
  it('no route line (the demo, no live reading yet): straight lines through the stops', () => {
    const t = legTrack({ ...leg, path: undefined, pathStns: undefined })!;
    expect(t.real).toBe(false);
    expect(t.path).toEqual(stops.map((s) => [s.lat, s.lon]));
    expect(t.stns.every((s) => s.halt)).toBe(true);
    expect(legTrack({ ...leg, path: [[1, 2]], stops: [stops[0]] })).toBeNull();
  });
  it('points along it and the direction of travel', () => {
    const t = legTrack(leg)!;
    expect(pointAt(t, 0)).toMatchObject({ lat: 10, lon: 77 });
    expect(pointAt(t, 1e6)).toMatchObject({ lat: 10.4, lon: 77 });
    const mid = pointAt(t, t.cum[1] / 2);
    expect(mid.lat).toBeCloseTo(10.05, 3); expect(mid.lon).toBeCloseTo(77.025, 3);
    expect(mid.bearing).toBeGreaterThan(0); expect(mid.bearing).toBeLessThan(45); // north-north-east
    expect(pointAt(t, t.cum[1] + 1).bearing).toBeGreaterThan(315); // north-north-west
    expect(bearingOf([10, 77], [10, 78])).toBe(90);
    expect(bearingOf([10, 77], [9, 77])).toBe(180);
  });
  it('a place snaps to the nearest point of the track', () => {
    const t = legTrack(leg)!;
    expect(snapKm(t, 10.1, 77.06)).toBeCloseTo(t.cum[1], 0);
    expect(snapKm(t, 9.9, 77)).toBe(0);
  });
  it('an estimate keeps its share of the stretch between the same two stations on the track', () => {
    const t = legTrack(leg)!;
    const p = placeAtProgress(stops, estimateProgress(stops, 0, T0 + 30 * 60_000))!; // half way A -> B by the timetable
    const km = kmOnTrack(t, stops, p.lat, p.lon, 'estimate');
    expect(km).toBeCloseTo(t.stns[2].km / 2, 1);
    const on = trainOnTrack([leg], { lat: p.lat, lon: p.lon, kind: 'estimate', legId: 'L1' })!;
    expect(on.lat).toBeCloseTo(10.1, 2); expect(on.lon).toBeCloseTo(77.05, 2); // on the bend, not the straight line
    expect(trainOnTrack([leg], { lat: p.lat, lon: p.lon, kind: 'estimate', legId: 'L9' })).toBeNull();
    expect(trainOnTrack([leg], null)).toBeNull();
  });
  it('offline GPS: the fix itself snaps to a real track, not its place on the straight line between stops', () => {
    const t = legTrack(leg)!;
    const fix = { lat: 10.12, lon: 77.04 }; // just past X, on the bend
    const marker = { lat: 10.12, lon: 77, kind: 'gps' as const, legId: 'L1' }; // the same fix put on the straight line A -> B
    const on = trainOnTrack([leg], marker, fix)!;
    expect(on.km).toBeCloseTo(snapKm(t, fix.lat, fix.lon), 6);
    expect(on.lon).toBeGreaterThan(77.03);
    // no real track (the demo): the marker as before
    const flat = { ...leg, path: undefined, pathStns: undefined };
    expect(trainOnTrack([flat], marker, fix)).toMatchObject({ lat: 10.12, lon: 77 });
  });
});

describe('next station', () => {
  const t = legTrack(leg)!;
  it('the next stop with distance, expected time (delay added), timetable platform, the stop after it, a station passed before it', () => {
    const n = nextStation(leg, t, 2, 10)!;
    expect(n).toMatchObject({ code: 'B', name: 'Bravo', getDown: false, etaAt: T0 + H + 10 * 60_000, platform: { no: '2', live: false }, then: { code: 'C', name: 'Charlie' } });
    expect(n.km).toBeCloseTo(t.stns[2].km - 2, 5);
    expect(n.passing).toMatchObject({ code: 'X', name: 'Xray' });
  });
  it('the get-down station: the live platform, no stop after it; nothing past the end', () => {
    const n = nextStation(leg, t, t.stns[2].km + 1, undefined)!;
    expect(n).toMatchObject({ code: 'C', getDown: true, etaAt: T0 + 2 * H, platform: { no: '5', live: true } });
    expect(n.then).toBeUndefined();
    expect(n.passing?.code).toBe('Y');
    expect(nextStation(leg, t, t.cum[4], 0)).toBeUndefined();
  });
  it('passed part: the line behind the train and the stations passed', () => {
    const p = passedPart(t, t.stns[2].km + 0.1);
    expect([...p.passed].sort()).toEqual([0, 1, 2]);
    expect(p.line.length).toBe(4);
    expect(passedPart(t, 0).line).toEqual([]);
  });
});
