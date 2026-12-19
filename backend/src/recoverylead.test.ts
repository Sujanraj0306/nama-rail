// Travel options list only trains the passenger can still reach: leaving at least 30 min from now (and after the
// arrival plus the change allowance), from the station or another station of the same city, running that day.
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
const { usableTrains, LEAD_MIN } = await import('./recovery');

const M = 60_000;
const now = Date.UTC(2026, 11, 19, 12, 0);
const opt = (trainNo: string, from: string, depMin: number, runsOnDate = true) => ({ trainNo, trainName: trainNo, from, to: 'DBG', dep: now + depMin * M, arr: now + (depMin + 600) * M, durationMin: 600, runsOnDate, classes: ['SL'] });

describe('travel options: trains from now + 30 min', () => {
  it('drops trains leaving sooner than now + 30 min, even when the arrival was long ago', () => {
    const list = [opt('A', 'LKO', 10), opt('B', 'LKO', 29), opt('C', 'LKO', 30), opt('D', 'LKO', 90)];
    // arrived 3 h ago: the old rule (arrival + 20 min) let A and B through
    expect(usableTrains(list, 'LKO', now - 180 * M, now).map((o) => o.trainNo)).toEqual(['C', 'D']);
    expect(LEAD_MIN).toBe(30);
  });
  it('a later arrival still needs the change allowance after it', () => {
    const list = [opt('A', 'LKO', 40), opt('B', 'LKO', 70)];
    // arrives in 30 min: 20 min to change, so A (40 min) is too soon
    expect(usableTrains(list, 'LKO', now + 30 * M, now).map((o) => o.trainNo)).toEqual(['B']);
  });
  it('earliest first; not running that day or from another town: never', () => {
    const list = [opt('LATE', 'LKO', 300), opt('OFF', 'LKO', 60, false), opt('FAR', 'CNB', 60), opt('EARLY', 'LKO', 45)];
    expect(usableTrains(list, 'LKO', now - 60 * M, now).map((o) => o.trainNo)).toEqual(['EARLY', 'LATE']);
  });
  it('one-train trip (after = now): nothing leaving within 30 min', () => {
    expect(usableTrains([opt('A', 'LKO', 25), opt('B', 'LKO', 35)], 'LKO', now, now).map((o) => o.trainNo)).toEqual(['B']);
  });
  it('none left: an empty list (the app says there are no more trains today)', () => {
    expect(usableTrains([opt('A', 'LKO', -60), opt('B', 'LKO', 5)], 'LKO', now - 120 * M, now)).toEqual([]);
  });
});
