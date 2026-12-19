import { describe, expect, it } from 'vitest';
import { dayLabel, groupByDay } from './Alerts';

const now = Date.parse('2026-12-19T12:00:00+05:30');
describe('Alerts notification center', () => {
  it('labels Today, Yesterday, then the date (India time)', () => {
    expect(dayLabel(now - 3_600_000, now, 'en')).toBe('Today');
    expect(dayLabel(now - 86_400_000, now, 'en')).toBe('Yesterday');
    expect(dayLabel(now - 86_400_000, now, 'hi')).toBe('कल');
    expect(dayLabel(now - 3 * 86_400_000, now, 'en')).toMatch(/16/);
  });
  it('groups newest first by day', () => {
    const g = groupByDay([{ time: now - 90_000_000 }, { time: now - 1000 }, { time: now - 5000 }], now, 'en');
    expect(g.map((x) => x.day)).toEqual(['Today', 'Yesterday']);
    expect(g[0].items.map((x) => x.time)).toEqual([now - 1000, now - 5000]);
  });
});
