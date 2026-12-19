import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ConnectionResult } from '@nama/engine';

vi.mock('./api', () => ({ api: { record: vi.fn(async () => ({ runs: 0 })) } }));
import type { LegView } from './api';
import { dict } from './i18n';
import { changeLine, lastStationText, legTimes, mapPoints, platformItems, refundUrl, reliabilityLine, showRefund, trainStatus, worstChange } from './trip';
import { TrainCards } from './TripCards';

const M = 60_000, H = 3_600_000;
const T0 = Date.parse('2026-12-19T20:00:00+05:30');
const stop = (code: string, name: string, lat: number, lon: number, at: number) => ({ code, name, lat, lon, arr: at, dep: at + 2 * M });
const L1: LegView = { id: 'L1', trainNo: '12554', trainName: 'Vaishali Exp', from: 'NDLS', to: 'LKO', fromName: 'New Delhi', toName: 'Lucknow NR (Lucknow)', schedDep: T0, schedArr: T0 + 8 * H,
  stops: [stop('NDLS', 'New Delhi', 28.64, 77.22, T0), stop('CNB', 'Kanpur Central', 26.45, 80.35, T0 + 6 * H), stop('LKO', 'Lucknow NR (Lucknow)', 26.83, 80.92, T0 + 8 * H)] };
const L2: LegView = { id: 'L2', trainNo: '15203', trainName: 'Lucknow Barauni Exp', from: 'LKO', to: 'DBG', toName: 'Darbhanga Jn', schedDep: T0 + 10 * H, schedArr: T0 + 20 * H,
  stops: [stop('LKO', 'Lucknow NR (Lucknow)', 26.83, 80.92, T0 + 10 * H), stop('DBG', 'Darbhanga Jn', 26.15, 85.9, T0 + 20 * H)] };
const conn = (level: ConnectionResult['level'], extra: Partial<ConnectionResult> = {}): ConnectionResult => ({
  index: 0, at: 'LKO', level, marginMin: 80, expectedArr: T0 + 8 * H, expectedDep: T0 + 10 * H, projectedDelayMin: 0, nextDelayMin: 0, uncertain: false,
  dataAgeMin: 0, reason: '', dependsOnPlanB: false, alertLevel: level, ...extra,
});

describe('status line per train', () => {
  it('on time, late by, cancelled, and honest when there is no reading', () => {
    // offline with no estimate yet: the server's old 25 min is not shown as current
    expect(trainStatus({ delayMin: 25 }, 'en', null)).toEqual({ text: 'No live reading yet', kind: 'unknown', estimate: false });
    expect(legTimes({ schedDep: 0, schedArr: 3_600_000, delayMin: 25, from: 'A', to: 'B' } as any, 'en', null).expectedArr).toBeUndefined();
    expect(trainStatus({ delayMin: 0 }, 'en')).toEqual({ text: 'On time', kind: 'ok', estimate: false });
    expect(trainStatus({ delayMin: -4 }, 'en').text).toBe('On time');
    expect(trainStatus({ delayMin: 25 }, 'en')).toEqual({ text: 'Late by 25 min', kind: 'late', estimate: false });
    expect(trainStatus({ delayMin: 95 }, 'hi').text).toBe('1 घंटे 35 मिनट देर से');
    expect(trainStatus({ delayMin: 25, cancelled: true }, 'en')).toMatchObject({ text: 'Cancelled', kind: 'bad' });
    expect(trainStatus({}, 'en')).toMatchObject({ text: 'No live reading yet', kind: 'unknown' });
    expect(trainStatus({}, 'en', 40)).toEqual({ text: 'Late by 40 min', kind: 'late', estimate: true }); // offline: the phone's estimate
  });
  it('last station: live with the time checked, offline the estimate', () => {
    expect(lastStationText({ lastStn: { code: 'CNB', name: 'Kanpur Central', at: T0 + 6 * H } }, 'en')).toBe('Last station: Kanpur Central · checked 2:00 am');
    expect(lastStationText({}, 'en')).toBeUndefined();
    expect(lastStationText({}, 'en', { code: 'ETW', name: 'Etawah Jn' })).toBe('Last station: Etawah Jn (estimate)');
    expect(lastStationText({}, 'hi', { code: 'ETW', name: 'Etawah Jn' })).toBe('पिछला स्टेशन: Etawah Jn (अनुमान)');
  });
  it('platforms: live, else (timetable); never guessed', () => {
    expect(platformItems({ platformFrom: { no: '4', live: true }, platformTo: { no: '1', live: false } }, 'en')).toEqual([
      { label: 'Board', text: 'Platform 4', live: true }, { label: 'Get down', text: 'Platform 1 (timetable)', live: false }]);
    expect(platformItems({}, 'en')).toEqual([]);
    expect(platformItems({ platformTo: { no: '2', live: true } }, 'hi')).toEqual([{ label: 'उतरें', text: 'प्लेटफ़ॉर्म 2', live: true }]);
  });
  it('arrival shows the expected time when late', () => {
    expect(legTimes({ ...L1, delayMin: 30 }, 'en')).toMatchObject({ dep: '8:00 pm', arr: '4:00 am', expectedArr: 'expected 4:30 am', to: 'Lucknow NR' });
    expect(legTimes(L1, 'en').expectedArr).toBeUndefined();
  });
});

describe('reliability', () => {
  it('a score from the last runs, else the 3-month average, else our record (sample labelled); never invented', () => {
    expect(reliabilityLine({ ...L1, reliability: { runs: 10, onTimePct: 80, avgDelayMin: 12, at: 'LKO', last: [] } }, 'en'))
      .toEqual({ pct: 80, head: 'On time 80%', sub: 'average delay 12 min, last 10 runs', sample: false });
    // measured at the destination when the get-down station was not in the runs
    expect(reliabilityLine({ ...L1, reliability: { runs: 5, onTimePct: 60, avgDelayMin: 20, at: 'CNB', last: [] } }, 'en')!.sub).toBe('average delay 20 min, last 5 runs · at Kanpur Central');
    expect(reliabilityLine({ ...L1, history: { runs: 88, avgDelayMin: 11, from: 'a', to: 'b' } }, 'en')).toEqual({ head: 'Average delay 11 min over 88 runs (3 months)', sample: false });
    expect(reliabilityLine(L1, 'en', { runs: 20, onTime: 4, avgDelayMin: 96, sample: true })).toEqual({ pct: 20, head: 'On time 20%', sub: 'average delay 1 h 36 min, last 20 runs', sample: true, rating: undefined });
    expect(reliabilityLine(L1, 'en', { runs: 2, onTime: 2 })).toBeNull(); // too few runs: no percentage
    expect(reliabilityLine(L1, 'en', null)).toBeNull();
    expect(reliabilityLine(L1, 'hi', { runs: 20, onTime: 4, avgDelayMin: 96, sample: true })!.head).toBe('20% बार समय पर');
  });
});

describe('one change line per change, and the refund button on a missed one', () => {
  it('station, time to change, level', () => {
    expect(changeLine(conn('amber', { expectedDep: T0 + 8 * H + 25 * M }), [L1, L2], 'en')).toMatchObject({ head: 'Change at Lucknow NR', detail: '25 min to change', levelName: 'Tight' });
    expect(changeLine(conn('red', { expectedArr: T0 + 11 * H }), [L1, L2], 'en').detail).toBe('arrive 1 h after it leaves');
    expect(changeLine(conn('red', { impossible: true }), [L1, L2], 'en')).toMatchObject({ detail: 'Not possible: different cities', levelName: 'Not possible' });
    expect(changeLine(conn('green'), [L1, L2], 'hi')).toMatchObject({ head: 'Lucknow NR पर ट्रेन बदलें', detail: 'बदलने के लिए 2 घंटे', levelName: 'समय पर' });
  });
  it('refund only for a missed change that was possible; the link opens the refund tab', () => {
    expect(showRefund(conn('red'))).toBe(true);
    expect(showRefund(conn('orange'))).toBe(false);
    expect(showRefund(conn('red', { impossible: true }))).toBe(false);
    expect(showRefund(undefined)).toBe(false);
    expect(refundUrl('abc', 0)).toBe('/t/abc/recovery?i=0&tab=refund');
  });
  it('renders the cards in order with one change line between them; Missed adds the refund button to train 1 only', () => {
    const html = (level: ConnectionResult['level'], family = false) => renderToStaticMarkup(createElement(TrainCards, { legs: [L1, L2], conns: [conn(level)], token: 'tok', t: dict('en'), lang: 'en', family }));
    const red = html('red');
    expect(red.indexOf('data-train="12554"')).toBeLessThan(red.indexOf('class="change-line"'));
    expect(red.indexOf('class="change-line"')).toBeLessThan(red.indexOf('data-train="15203"'));
    expect(red.match(/class="change-line"/g)).toHaveLength(1);
    expect(red.match(/Claim refund \(TDR\)/g)).toHaveLength(1);
    expect(red).toContain('data-level="red"');
    expect(html('orange')).not.toContain('Claim refund');
    expect(html('red', true)).not.toContain('Claim refund'); // the family's read-only view
    expect(red).not.toMatch(/class="chip"/);
  });
});

describe('map markers', () => {
  it('start, end and the change station, labelled; both stations of a change by road', () => {
    const p = mapPoints([L1, L2], [conn('amber')], 'en');
    expect(p.map((x) => [x.code, x.kind, x.label])).toEqual([['LKO', 'change', 'Change · Lucknow NR'], ['NDLS', 'start', 'Start · New Delhi'], ['DBG', 'end', 'End · Darbhanga Jn']]);
    expect(p[0].color).toBe('#D97706');
    const M2 = { ...L2, from: 'LJN', stops: [stop('LJN', 'Lucknow Jn', 26.82, 80.91, T0 + 10 * H), ...L2.stops!.slice(1)] };
    expect(mapPoints([L1, M2], [conn('green')], 'hi').filter((x) => x.kind === 'change').map((x) => x.label)).toEqual(['बदलें · Lucknow NR', 'बदलें · Lucknow Jn']);
    // a train with no stops (the demo's second train): no end marker rather than a wrong place
    expect(mapPoints([L1, { ...L2, stops: undefined }], [conn('red')], 'en').map((x) => x.kind)).toEqual(['change', 'start']);
  });
});

describe('worstChange (the Plan B button)', () => {
  it('a Missed change 2 wins over a Tight change 1; a change that depends on plan B is skipped', () => {
    const c = (level: any, dependsOnPlanB = false) => ({ level, dependsOnPlanB });
    const conns = [c('amber'), c('red'), c('red', true)];
    expect(worstChange(conns)).toBe(conns[1]);
    expect(worstChange([c('green'), c('green')])).toEqual(c('green'));
    expect(worstChange([c('green'), c('orange', true)])?.level).toBe('green');
    expect(worstChange([])).toBeUndefined();
  });
});
