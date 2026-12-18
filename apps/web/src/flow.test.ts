import { describe, expect, it } from 'vitest';
import type { ConnectionResult } from '@nama/engine';
import { addDays, changeGap, checkedText, countdown, dayDiff, departed, dur, fitWithin, istYmd, orderTrips, pretty, riskLine, rupees, seatText, short, trainsFor, tripsConnect } from './flow';
import { dict } from './i18n';

const M = 60_000, H = 3_600_000, DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 19, 2, 0); // 19 Dec 2026, 7:30 am IST
const conn = (p: Partial<ConnectionResult>): ConnectionResult => ({
  index: 0, at: 'LKO', level: 'amber', marginMin: 0, expectedArr: T0, expectedDep: T0 + 25 * M, projectedDelayMin: 0, nextDelayMin: 0,
  uncertain: false, dataAgeMin: 0, reason: '', dependsOnPlanB: false, alertLevel: 'amber', ...p,
});
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);

describe('countdown', () => {
  it('says "Starts in" a day or more ahead, with whole days and hours', () => {
    expect(countdown(T0 + DAY + 3 * H + 20 * M, T0 + 3 * DAY, T0).text).toBe('Starts in 1 day 3 h');
    expect(countdown(T0 + 2 * DAY, T0 + 3 * DAY, T0).text).toBe('Starts in 2 days');
    expect(countdown(T0 + DAY + 3 * H, T0 + 3 * DAY, T0, 'hi').text).toBe('1 दिन 3 घंटे में शुरू');
  });
  it('says "Departs in" within a day, rounding minutes up', () => {
    expect(countdown(T0 + H, T0 + 5 * H, T0)).toEqual({ phase: 'before', text: 'Departs in 1 h' });
    expect(countdown(T0 + 90 * M + 30_000, T0 + 5 * H, T0).text).toBe('Departs in 1 h 31 min');
    expect(countdown(T0 + 10_000, T0 + 5 * H, T0).text).toBe('Departs in 1 min');
    expect(countdown(T0 + 45 * M, T0 + 5 * H, T0, 'hi').text).toBe('45 मिनट में रवाना');
  });
  it('is "On the way" between the first departure and last arrival, then finished', () => {
    expect(countdown(T0, T0 + 5 * H, T0 + H).phase).toBe('running');
    expect(countdown(T0, T0 + 5 * H, T0 + 5 * H)).toEqual({ phase: 'done', text: 'Trip finished' });
  });
});

describe('join with the next trip', () => {
  const leg = (from: string, to: string, dep: number, arr: number, pts: [string, number, number][]) => ({ from, to, schedDep: dep, schedArr: arr, stops: pts.map(([code, lat, lon]) => ({ code, lat, lon })) });
  const a = { legs: [leg('LKO', 'SPJ', T0, T0 + 10 * H, [['LKO', 26.83, 80.92], ['SPJ', 25.86, 85.78]])] };
  it('only when the next trip starts where (or in the same city as) the first ends, after it arrives', () => {
    expect(tripsConnect(a, { legs: [leg('SPJ', 'DBG', T0 + 11 * H, T0 + 13 * H, [['SPJ', 25.86, 85.78], ['DBG', 26.16, 85.91]])] })).toBe(true);
    expect(tripsConnect(a, { legs: [leg('NDLS', 'LJN', T0 + 11 * H, T0 + 19 * H, [['NDLS', 28.64, 77.22], ['LJN', 26.86, 80.94]])] })).toBe(false); // 1000 km away
    expect(tripsConnect(a, { legs: [leg('SPJ', 'DBG', T0 + 9 * H, T0 + 12 * H, [['SPJ', 25.86, 85.78], ['DBG', 26.16, 85.91]])] })).toBe(false); // leaves before a arrives
    expect(tripsConnect({ legs: [leg('NDLS', 'LKO', T0, T0 + 8 * H, [['NDLS', 28.64, 77.22], ['LKO', 26.83, 80.92]])] }, { legs: [leg('LJN', 'DBG', T0 + 10 * H, T0 + 20 * H, [['LJN', 26.86, 80.94], ['DBG', 26.16, 85.91]])] })).toBe(true); // same city
  });
});

describe('risk line per change', () => {
  it('reads like "Change at Lucknow: Tight — 25 min to change, decide by …"', () => {
    const l = riskLine(conn({ decideBy: T0 - 60 * M, marginMin: 25 }), 'Lucknow', 'Tight', hhmm);
    expect(l.text).toBe('Change at Lucknow: Tight — 25 min to change, decide by 01:00');
    expect(l.head).toBe('Change at Lucknow');
  });
  it('says when the next train leaves before you arrive, and when it depends on plan B', () => {
    const l = riskLine(conn({ expectedArr: T0 + 70 * M, expectedDep: T0, level: 'red', dependsOnPlanB: true }), 'Lucknow', 'Missed', hhmm);
    expect(l.detail).toBe('you arrive 1 h 10 min after the next train leaves, depends on plan B');
    expect(changeGap(conn({ expectedArr: T0 + 70 * M, expectedDep: T0 }))).toBe(-70);
  });
  it('says how long the change needs, so the time to change and the time to spare add up', () => {
    // 29 min between the trains, a big junction needs 30: one minute short
    expect(riskLine(conn({ expectedDep: T0 + 29 * M, marginMin: -1, level: 'orange' }), 'Lucknow', 'At risk', hhmm).detail).toBe('29 min to change (about 30 min needed)');
    expect(riskLine(conn({ expectedDep: T0 + 2 * H, marginMin: 90, level: 'green' }), 'Lucknow', 'On track', hhmm).detail).toBe('2 h to change (about 30 min needed)');
  });
  it('has a Hindi line', () => {
    expect(riskLine(conn({ marginMin: 25 }), 'लखनऊ', 'कम समय', hhmm, 'hi').text).toBe('लखनऊ पर ट्रेन बदलें: कम समय — बदलने के लिए 25 मिनट');
    expect(riskLine(conn({ marginMin: 10 }), 'लखनऊ', 'खतरे में', hhmm, 'hi').detail).toBe('बदलने के लिए 25 मिनट (लगभग 15 मिनट चाहिए)');
  });
});

describe('my trips order', () => {
  const now = T0;
  it('puts current trips in departure order (even days apart) and finished ones after, newest first', () => {
    const items = [
      { token: 'c', title: 'C', firstDep: now + 5 * DAY, lastArr: now + 5 * DAY + 8 * H },
      { token: 'a', title: 'A', firstDep: now - H, lastArr: now + 6 * H },
      { token: 'old1', title: 'O1', firstDep: now - 5 * DAY, lastArr: now - 4 * DAY },
      { token: 'u', title: 'unknown times' },
      { token: 'b', title: 'B', firstDep: now + DAY, lastArr: now + DAY + 9 * H },
      { token: 'old2', title: 'O2', firstDep: now - 2 * DAY, lastArr: now - DAY },
    ];
    const { current, past } = orderTrips(items, now);
    expect(current.map((x) => x.token)).toEqual(['a', 'b', 'c', 'u']);
    expect(past.map((x) => x.token)).toEqual(['old2', 'old1']);
  });
  it('keeps a trip that just finished in the current list for 6 h', () => {
    expect(orderTrips([{ token: 'x', title: '', firstDep: now - 9 * H, lastArr: now - 5 * H }], now).current).toHaveLength(1);
  });
});

describe('track a searched trip', () => {
  it('sends each train with the IST date it leaves its boarding station (a next-day second train gets the next date)', () => {
    const late = Date.UTC(2026, 11, 19, 19, 0); // 20 Dec, 0:30 am IST
    expect(trainsFor([{ trainNo: '15708', trainName: 'Amrapali Express', from: 'LKO', to: 'MFP', dep: T0 }, { trainNo: '12562', from: 'MFP', to: 'DBG', dep: late }], '3A')).toEqual([
      { trainNo: '15708', date: '2026-12-19', from: 'LKO', to: 'MFP', trainName: 'Amrapali Express', cls: '3A' },
      { trainNo: '12562', date: '2026-12-20', from: 'MFP', to: 'DBG', cls: '3A' },
    ]);
  });
  it('sends the times the search showed and their source, so the server keeps that run', () => {
    const arr = T0 + 6 * H;
    expect(trainsFor([{ trainNo: '12651', from: 'MDU', to: 'MS', dep: T0, arr }], 'SL', 'live')).toEqual([
      { trainNo: '12651', date: '2026-12-19', from: 'MDU', to: 'MS', cls: 'SL', dep: T0, arr, source: 'live' },
    ]);
    // a 2016 train in a live answer (the direct search failed) is sent as from the timetable
    expect(trainsFor([{ trainNo: '16731', from: 'MDU', to: 'SBC', dep: T0, arr, runningDaysUnknown: true }], 'SL', 'live')[0].source).toBe('timetable');
  });
});

describe('seat status in Hindi', () => {
  it('translates the words and keeps the numbers and IRCTC codes', () => {
    expect(seatText('Available', 'hi')).toBe('उपलब्ध');
    expect(seatText('Few left', 'hi')).toBe('कुछ ही बचे');
    expect(seatText('AVAILABLE-0042', 'hi')).toBe('उपलब्ध 42');
    expect(seatText('GNWL12/WL8', 'hi')).toBe('वेटिंग 12/वेटिंग 8');
    expect(seatText('RAC 4', 'hi')).toBe('RAC 4');
    expect(seatText('NOT AVAILABLE', 'hi')).toBe('उपलब्ध नहीं');
    expect(seatText('Few left', 'en')).toBe('Few left');
  });
});

describe('small helpers', () => {
  it('scales screenshots to at most 1600 px on the longer side, never up', () => {
    expect(fitWithin(1080, 2400)).toEqual({ w: 720, h: 1600 });
    expect(fitWithin(3200, 1800)).toEqual({ w: 1600, h: 900 });
    expect(fitWithin(800, 600)).toEqual({ w: 800, h: 600 });
  });
  it('formats durations, money, dates and checked times', () => {
    expect(dur(1090)).toBe('18 h 10 min');
    expect(dur(120)).toBe('2 h');
    expect(dur(45, 'hi')).toBe('45 मिनट');
    expect(rupees(12345)).toBe('₹12,345');
    expect(istYmd(Date.UTC(2026, 11, 18, 19, 0))).toBe('2026-12-19'); // 0:30 am IST next day
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayDiff(T0, T0 + 20 * H)).toBe(1);
    expect(checkedText(T0 - 3 * M, T0, hhmm)).toBe('Checked 3 min ago');
    expect(checkedText(T0 - 2 * H, T0, hhmm)).toBe('Checked at 00:00');
    expect(pretty('DARBHANGA JN', 'DBG')).toBe('Darbhanga JN');
    expect(pretty(undefined, 'DBG')).toBe('DBG');
    expect(pretty('LUCKNOW WEST (ALH)', 'LNWT')).toBe('Lucknow West (ALH)');
  });
  it('station names: a bracket that repeats the name goes; tight places drop the old name (review, 19 Dec)', () => {
    expect(pretty('MGR Chennai Central (Chennai Central)', 'MAS')).toBe('MGR Chennai Central');
    expect(pretty('KSR Bengaluru (Bangalore City)', 'SBC')).toBe('KSR Bengaluru (Bangalore City)'); // the picker keeps the old name
    expect(pretty('Chennai Egmore → MGR Chennai Central (Chennai Central)')).toBe('Chennai Egmore → MGR Chennai Central');
    expect(short('KSR Bengaluru (Bangalore City)', 'SBC')).toBe('KSR Bengaluru');
    expect(short('Thiruvananthapuram Central (Trivandrum)', 'TVC')).toBe('Thiruvananthapuram Central');
    expect(short('Chennai Egmore → Yesvantpur Jn (Bengaluru)')).toBe('Chennai Egmore → Yesvantpur Jn');
    expect(short('MADURAI JN', 'MDU')).toBe('Madurai JN');
    expect(short(undefined, 'MDU')).toBe('MDU');
  });
  it('a train that already left today cannot be tracked (search at 23:41 for today)', () => {
    const now = Date.UTC(2026, 11, 18, 18, 11); // 23:41 IST
    expect(departed([{ dep: now - 60_000 }], now)).toBe(true);
    expect(departed([{ dep: now - 6 * 3_600_000 }, { dep: now + 3_600_000 }], now)).toBe(true); // a route: its first train
    expect(departed([{ dep: now + 60_000 }], now)).toBe(false);
    expect(departed([], now)).toBe(false);
  });
});

describe('i18n', () => {
  it('has every English string in Hindi too', () => {
    expect(Object.keys(dict('hi')).sort()).toEqual(Object.keys(dict('en')).sort());
    for (const k of ['clsNames', 'schedSrc'] as const) expect(Object.keys(dict('hi')[k]).sort()).toEqual(Object.keys(dict('en')[k]).sort());
  });
});
