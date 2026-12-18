import { describe, expect, it } from 'vitest';
import { groupLegs, Leg, sameCity } from './index';

const T0 = Date.UTC(2026, 11, 24, 17, 0);
const H = 3_600_000;
const COORDS: Record<string, { lat: number; lon: number }> = {
  NDLS: { lat: 28.64, lon: 77.22 }, LKO: { lat: 26.83, lon: 80.92 }, LJN: { lat: 26.86, lon: 80.94 },
  DBG: { lat: 26.15, lon: 85.9 }, CNB: { lat: 26.45, lon: 80.35 }, BSB: { lat: 25.33, lon: 82.99 },
};
const coords = (c: string) => COORDS[c];
const leg = (id: string, from: string, to: string, depH: number, arrH: number): Leg => ({ id, trainNo: id, from, to, schedDep: T0 + depH * H, schedArr: T0 + arrH * H });
const ids = (g: Leg[][]) => g.map((t) => t.map((l) => l.id));

describe('groupLegs', () => {
  it('same station, given out of order: one trip, sorted', () => {
    expect(ids(groupLegs([leg('b', 'LKO', 'DBG', 10, 17), leg('a', 'NDLS', 'LKO', 0, 7.5)], coords))).toEqual([['a', 'b']]);
  });
  it('same city (LKO -> LJN) counts as a connection', () => {
    expect(sameCity('LKO', 'LJN', coords)).toBe(true);
    expect(sameCity('LKO', 'CNB', coords)).toBe(false);
    expect(ids(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LJN', 'DBG', 10, 17)], coords))).toEqual([['a', 'b']]);
  });
  it('same city also works from the legs own stop lists', () => {
    const a = { ...leg('a', 'NDLS', 'LKO', 0, 7.5), stops: [{ code: 'NDLS', name: 'New Delhi', ...COORDS.NDLS }, { code: 'LKO', name: 'Lucknow', ...COORDS.LKO }] };
    const b = { ...leg('b', 'LJN', 'DBG', 10, 17), stops: [{ code: 'LJN', name: 'Lucknow Jn', ...COORDS.LJN }, { code: 'DBG', name: 'Darbhanga', ...COORDS.DBG }] };
    expect(ids(groupLegs([a, b]))).toEqual([['a', 'b']]);
  });
  it('2 days apart: separate trips', () => {
    expect(ids(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LKO', 'DBG', 48, 55)], coords))).toEqual([['a'], ['b']]);
  });
  it('overlapping times: separate trips', () => {
    expect(ids(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LKO', 'DBG', 7, 14)], coords))).toEqual([['a'], ['b']]);
  });
  it('different cities: separate trips; a return trip a week later is separate too', () => {
    expect(ids(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'BSB', 'DBG', 10, 17)], coords))).toEqual([['a'], ['b']]);
    const g = groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LKO', 'DBG', 10, 17), leg('c', 'DBG', 'LKO', 168, 175), leg('d', 'LKO', 'NDLS', 177, 184)], coords);
    expect(ids(g)).toEqual([['a', 'b'], ['c', 'd']]);
  });
  it('exactly 24 h later still connects; just over does not', () => {
    expect(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LKO', 'DBG', 31.5, 40)], coords)).toHaveLength(1);
    expect(groupLegs([leg('a', 'NDLS', 'LKO', 0, 7.5), leg('b', 'LKO', 'DBG', 31.6, 40)], coords)).toHaveLength(2);
  });
  it('unknown times (no schedule found): the stations decide', () => {
    const a = { ...leg('a', 'NDLS', 'LKO', 0, 0), schedDep: 0, schedArr: 0 };
    expect(groupLegs([a, leg('b', 'LKO', 'DBG', 10, 17)], coords)).toHaveLength(1);
    expect(groupLegs([a, leg('b', 'BSB', 'DBG', 10, 17)], coords)).toHaveLength(2);
  });
});
