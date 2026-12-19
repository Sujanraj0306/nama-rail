import { describe, expect, it } from 'vitest';
import type { ConnectionResult } from '@nama/engine';
import { addDays, changeGap, checkedText, countdown, dayDiff, departed, dur, fitWithin, istYmd, legCountdowns, orderTrips, pretty, riskLine, rupees, seatText, short, timeToGo, trainsFor, tripsConnect } from './flow';
import { dict } from './i18n';

const M = 60_000, H = 3_600_000, DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 19, 2, 0); // 19 Dec 2026, 7:30 am IST
const conn = (p: Partial<ConnectionResult>): ConnectionResult => ({
  index: 0, at: 'LKO', level: 'amber', marginMin: 0, expectedArr: T0, expectedDep: T0 + 25 * M, projectedDelayMin: 0, nextDelayMin: 0,
  uncertain: false, dataAgeMin: 0, reason: '', dependsOnPlanB: false, alertLevel: 'amber', ...p,
});
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);

describe('time to go (largest sensible units, rounded down)', () => {
  const S = 1000, WEEK = 7 * DAY;
  it('14 days or more: weeks and days, dropping 0 days, 1 day singular', () => {
    expect(timeToGo(14 * DAY)).toBe('In 2 weeks');
    expect(timeToGo(2 * WEEK + 3 * DAY)).toBe('In 2 weeks 3 days');
    expect(timeToGo(2 * WEEK + DAY + 5 * H)).toBe('In 2 weeks 1 day');
    expect(timeToGo(3 * WEEK - S)).toBe('In 2 weeks 6 days');
    expect(timeToGo(3 * WEEK)).toBe('In 3 weeks');
    expect(timeToGo(17 * WEEK + DAY)).toBe('In 17 weeks 1 day'); // the 120-day booking window
  });
  it('1 to 13 days: whole days only', () => {
    expect(timeToGo(14 * DAY - S)).toBe('In 13 days');
    expect(timeToGo(3 * DAY + 20 * H)).toBe('In 3 days');
    expect(timeToGo(2 * DAY - S)).toBe('In 1 day');
    expect(timeToGo(DAY)).toBe('In 1 day');
  });
  it('1 h to under 24 h: hours and minutes, dropping 0 min', () => {
    expect(timeToGo(DAY - S)).toBe('In 23 h 59 min');
    expect(timeToGo(5 * H + 20 * M + 59 * S)).toBe('In 5 h 20 min');
    expect(timeToGo(5 * H + 30 * S)).toBe('In 5 h');
    expect(timeToGo(H)).toBe('In 1 h');
  });
  it('under 1 h: "Departs in M min"; under 1 min: "Departs now"', () => {
    expect(timeToGo(H - S)).toBe('Departs in 59 min');
    expect(timeToGo(12 * M + 40 * S)).toBe('Departs in 12 min');
    expect(timeToGo(M)).toBe('Departs in 1 min');
    expect(timeToGo(M - S)).toBe('Departs now');
    expect(timeToGo(1)).toBe('Departs now');
  });
  it('the same bands in Hindi', () => {
    expect(timeToGo(2 * WEEK + 3 * DAY, 'hi')).toBe('2 हफ़्ते 3 दिन में');
    expect(timeToGo(14 * DAY, 'hi')).toBe('2 हफ़्ते में');
    expect(timeToGo(2 * WEEK + DAY, 'hi')).toBe('2 हफ़्ते 1 दिन में');
    expect(timeToGo(3 * DAY, 'hi')).toBe('3 दिन में');
    expect(timeToGo(DAY, 'hi')).toBe('1 दिन में');
    expect(timeToGo(5 * H + 20 * M, 'hi')).toBe('5 घं 20 मि में');
    expect(timeToGo(5 * H, 'hi')).toBe('5 घं में');
    expect(timeToGo(12 * M, 'hi')).toBe('12 मि में रवाना');
    expect(timeToGo(30 * S, 'hi')).toBe('अभी रवाना');
  });
});

describe('countdown', () => {
  it('uses the time to go before the first train leaves', () => {
    expect(countdown(T0 + 2 * DAY, T0 + 3 * DAY, T0)).toEqual({ phase: 'before', text: 'In 2 days' });
    expect(countdown(T0 + 5 * H + 20 * M, T0 + DAY, T0).text).toBe('In 5 h 20 min');
    expect(countdown(T0 + 12 * M, T0 + 5 * H, T0, 'hi').text).toBe('12 मि में रवाना');
    expect(countdown(T0 + 1, T0 + 5 * H, T0)).toEqual({ phase: 'before', text: 'Departs now' });
  });
  it('is "On the way" between the first departure and last arrival, then finished', () => {
    expect(countdown(T0, T0 + 5 * H, T0)).toEqual({ phase: 'running', text: 'On the way' });
    expect(countdown(T0, T0 + 5 * H, T0 + H, 'hi')).toEqual({ phase: 'running', text: 'यात्रा जारी है' });
    expect(countdown(T0, T0 + 5 * H, T0 + 5 * H)).toEqual({ phase: 'done', text: 'Trip finished' });
  });
});

describe('a countdown per train inside a trip', () => {
  const legs = [{ schedDep: T0 + 3 * DAY }, { schedDep: T0 + 3 * DAY + 20 * H }];
  it('every train that has not left has its own', () => {
    expect(legCountdowns(legs, T0)).toEqual(['In 3 days', 'In 3 days']);
    expect(legCountdowns(legs, T0 + 2 * DAY + 10 * H)).toEqual(['In 14 h', 'In 1 day']);
    expect(legCountdowns(legs, T0, 'hi')).toEqual(['3 दिन में', '3 दिन में']);
  });
  it('none once a train has left, and none for a one-train trip (the trip countdown says it)', () => {
    expect(legCountdowns(legs, T0 + 3 * DAY + H)).toEqual([null, 'In 19 h']);
    expect(legCountdowns(legs, T0 + 3 * DAY + 20 * H)).toEqual([null, null]);
    expect(legCountdowns([legs[0]], T0)).toEqual([null]);
    expect(legCountdowns([{ schedDep: 0 }, legs[1]], T0)).toEqual([null, 'In 3 days']); // unknown time: no countdown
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
  it('tickets for different dates: one row each, by departure, each with its own countdown', () => {
    // pasted in any order: 3 weeks ahead, tomorrow, 25 min from now
    const items = [
      { token: 'jan', title: 'Darbhanga → New Delhi', firstDep: now + 3 * 7 * DAY + 2 * DAY, lastArr: now + 3 * 7 * DAY + 3 * DAY },
      { token: 'tmrw', title: 'New Delhi → Lucknow', firstDep: now + DAY + 2 * H, lastArr: now + DAY + 10 * H },
      { token: 'soon', title: 'Lucknow → Kanpur', firstDep: now + 25 * M, lastArr: now + 3 * H },
    ];
    const { current } = orderTrips(items, now);
    expect(current.map((x) => [x.token, countdown(x.firstDep, x.lastArr, now).text])).toEqual([
      ['soon', 'Departs in 25 min'], ['tmrw', 'In 1 day'], ['jan', 'In 3 weeks 2 days'],
    ]);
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
