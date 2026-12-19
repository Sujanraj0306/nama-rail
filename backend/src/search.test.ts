import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), trainsBetween: vi.fn(), trainsBetweenResult: vi.fn(), fare: vi.fn(), availability: vi.fn() }));
const rail = await import('./rail');
const { search, parseSearch, searchStations, TIMETABLE_NOTE, PARTLY_NOTE, BOOK_URL, addDays, istDate } = await import('./search');
const { useTimetable } = await import('./timetable');
const { istToEpoch } = rail;

const M = 60_000;
const NOW = Date.UTC(2026, 11, 18, 6, 0); // 18 Dec 2026, 11:30 IST
const DATE = '2026-12-24';
const at = (date: string, hhmm: string) => istToEpoch(date, hhmm);
type T = { trainNo: string; trainName: string; from: string; to: string; dep: number; arr: number; classes: string[]; runningDays?: string };
const tr = (trainNo: string, from: string, to: string, date: string, dep: string, arrMin: number, extra: Partial<T> = {}): T =>
  ({ trainNo, trainName: `Train ${trainNo}`, from, to, dep: at(date, dep), arr: at(date, dep) + arrMin * M, classes: ['SL', '3A'], ...extra });

let lists: Record<string, T[]>;
const failing = new Set<string>();
const between = vi.mocked(rail.trainsBetween), fare = vi.mocked(rail.fare), avail = vi.mocked(rail.availability);

beforeEach(() => {
  lists = {};
  between.mockReset().mockImplementation(async (f: string, t: string, d: string) => (lists[`${f}-${t}-${d}`] ?? []) as any);
  // the live search: `between` gives the list; a throw (or a code in `failing`) is a failed search, not "no trains"
  vi.mocked(rail.trainsBetweenResult).mockReset().mockImplementation(async (f: string, t: string, d: string) => {
    if (failing.has(`${f}-${t}`)) return { list: [], ok: false };
    try { return { list: await between(f, t, d), ok: true, at: NOW - 5 * M }; } catch { return { list: [], ok: false }; }
  });
  failing.clear();
  fare.mockReset().mockImplementation(async () => 400 as any); // RailKit unit returns totalFare as a number
  avail.mockReset().mockImplementation(async () => ({ seats: 'AVAILABLE-0042' })); // no fare in the seat answer: fareLookup fills in
  // change suggestions from a small timetable: LKO -> GKP -> DBG
  useTimetable({ trains: {
    '20001': ['A', 'SL', [['LKO', -1, 600], ['GKP', 900, -1]]],
    '20002': ['B', 'SL', [['GKP', -1, 960], ['DBG', 1300, -1]]],
    '15000': ['Old Direct', 'SL,3A', [['LKO', -1, 1200], ['GKP', 1500, 1510], ['DBG', 1900, -1]]],
  } });
});
afterEach(() => useTimetable(undefined));

describe('search: validation', () => {
  const ok = { from: 'LKO', to: 'DBG', date: DATE };
  it.each([
    [{ ...ok, pax: '0' }, /1 to 20/], [{ ...ok, pax: '21' }, /1 to 20/], [{ ...ok, pax: '1.5' }, /1 to 20/], [{ ...ok, pax: 'two' }, /1 to 20/],
    [{ ...ok, date: '2026-12-17' }, /today up to 120 days/], [{ ...ok, date: addDays('2026-12-18', 121) }, /120 days/],
    [{ ...ok, date: '24-12-2026' }, /2026-12-24/], [{ ...ok, date: '2026-02-30' }, /2026-12-24/],
    [{ ...ok, from: 'ZZZZ' }, /Unknown station code ZZZZ/], [{ ...ok, to: '' }, /Choose where/], [{ ...ok, to: 'lko' }, /same station/],
    [{ ...ok, cls: 'XX' }, /Class must be/],
  ])('%o -> 400', (q, msg) => {
    expect(() => parseSearch(q as any, NOW)).toThrow(msg);
    try { parseSearch(q as any, NOW); } catch (e: any) { expect(e.status).toBe(400); }
  });
  it('defaults and limits: today and +120 days are fine, pax 20, codes are case-insensitive', () => {
    expect(parseSearch({ from: 'lko', to: 'dbg', date: '2026-12-18' }, NOW)).toEqual({ from: 'LKO', to: 'DBG', date: '2026-12-18', pax: 1, cls: 'SL', fares: true });
    expect(parseSearch({ ...ok, date: addDays('2026-12-18', 120), pax: '20', cls: '3a' }, NOW).pax).toBe(20);
  });
  it('changes and fares switches; old station codes mean the current station', () => {
    expect(parseSearch({ ...ok, changes: '1', fares: '0' }, NOW)).toMatchObject({ changes: true, fares: false });
    expect(parseSearch({ ...ok, changes: '0' }, NOW)).toMatchObject({ changes: false, fares: true });
    expect(parseSearch({ ...ok, changes: '' }, NOW).changes).toBeUndefined();
    expect(() => parseSearch({ ...ok, changes: 'maybe' }, NOW)).toThrow(/changes must be 0 or 1/);
    expect(() => parseSearch({ ...ok, fares: '2' }, NOW)).toThrow(/fares must be 0 or 1/);
    expect(parseSearch({ from: 'cstm', to: 'ald', date: DATE }, NOW)).toMatchObject({ from: 'CSMT', to: 'PRYJ' });
  });
});

describe('search: direct trains', () => {
  it('lists live trains, running ones first, fares and seats for the top 3 only, total = per person x pax', async () => {
    lists[`LKO-DBG-${DATE}`] = [
      tr('11001', 'LKO', 'DBG', DATE, '06:00', 600),
      tr('11002', 'LKO', 'DBG', DATE, '08:00', 600, { runningDays: '1110111' }), // 24 Dec 2026 is a Thursday (Mon..Sun index 3): not running
      tr('11003', 'LKO', 'DBG', DATE, '10:00', 600),
      tr('11004', 'LKO', 'DBG', DATE, '12:00', 600),
      tr('11005', 'LKO', 'DBG', DATE, '14:00', 600),
      tr('11006', 'LKO', 'DBG', DATE, '16:00', 600, { classes: ['CC'] }),
    ];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, pax: '3', cls: 'SL' }, NOW);
    expect(r.source).toBe('live');
    expect(r.note).toBeUndefined();
    expect(r.direct.map((o) => o.trainNo)).toEqual(['11001', '11003', '11004', '11005', '11006', '11002']);
    expect(r.direct.at(-1)!.runsOnDate).toBe(false);
    expect(r.direct[0]).toMatchObject({ fromName: 'LUCKNOW', toName: 'DARBHANGA JN', durationMin: 600, classes: ['SL', '3A'], bookUrl: BOOK_URL, seats: 'AVAILABLE-0042', fare: { cls: 'SL', perPerson: 400, total: 1200 } });
    expect(r.direct.filter((o) => o.fare).map((o) => o.trainNo)).toEqual(['11001', '11003', '11004']);
    expect(fare).toHaveBeenCalledTimes(3);
    expect(avail).toHaveBeenCalledTimes(3);
    expect(fare).toHaveBeenCalledWith('11001', 'LKO', 'DBG', DATE, 'SL');
    expect(r.checkedAt).toBe(NOW - 5 * M); // when the answer was fetched, not when the page asked
  });
  it('a failed search is not "no trains": when any search fails the list says it may be incomplete', async () => {
    lists[`LKO-GKP-${DATE}`] = [tr('20001', 'LKO', 'GKP', DATE, '10:00', 300)];
    lists[`GKP-DBG-${DATE}`] = [tr('20002', 'GKP', 'DBG', DATE, '16:00', 340)];
    failing.add('LKO-DBG'); // the direct search fails
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.source).toBe('live');
    // never "no direct train": the 2016 timetable's direct trains, labelled, running days unknown, no fare lookups
    expect(r.direct.map((o) => [o.trainNo, o.runsOnDate, o.runningDaysUnknown])).toEqual([['15000', false, true]]);
    expect(r.meta).toMatchObject({ directFailed: true, directSource: 'timetable2016' });
    expect(fare).not.toHaveBeenCalledWith('15000', expect.anything(), expect.anything(), expect.anything(), expect.anything());
    expect(r.oneChange).toHaveLength(1);
    expect(r.note).toBe(PARTLY_NOTE);
    failing.clear(); failing.add('LKO-GKP'); failing.add('GKP-DBG'); // the change searches fail, the direct one works
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600)];
    const r2 = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r2.direct).toHaveLength(1);
    expect(r2.note).toBe(PARTLY_NOTE);
    expect(r2.meta.directFailed).toBeUndefined();
    failing.clear(); failing.add('LKO-DBG');
    useTimetable({ trains: {} }); // and with nothing in 2016 either: still marked as failed, not as "none"
    const r0 = await search({ from: 'LKO', to: 'DBG', date: DATE, changes: '1' }, NOW);
    expect(r0.direct).toEqual([]);
    expect(r0.meta.directFailed).toBe(true);
    expect(r0.meta.directSource).toBeUndefined();
  });
  it('a route with a train that has no seat in the class asked for comes after the others', async () => {
    lists[`LKO-GKP-${DATE}`] = [tr('20001', 'LKO', 'GKP', DATE, '10:00', 300, { classes: ['CC', '2S'] }), tr('20003', 'LKO', 'GKP', DATE, '08:00', 300)];
    lists[`GKP-DBG-${DATE}`] = [tr('20002', 'GKP', 'DBG', DATE, '16:00', 340), tr('20004', 'GKP', 'DBG', DATE, '17:00', 340)];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, changes: '1', fares: '0' }, NOW);
    // 20001 has no SL: the route through it arrives first but is listed after the bookable one
    expect(r.oneChange.map((x) => x.legs.map((o) => o.trainNo))).toEqual([['20003', '20002'], ['20003', '20004']]);
    // classes unknown (empty list): never counted against a route
    lists[`LKO-GKP-${DATE}`] = [tr('20001', 'LKO', 'GKP', DATE, '10:00', 300, { classes: [] }), tr('20003', 'LKO', 'GKP', DATE, '08:00', 300)];
    const unknown = await search({ from: 'LKO', to: 'DBG', date: DATE, changes: '1', fares: '0', cls: '3A' }, NOW);
    expect(unknown.oneChange.flatMap((x) => x.legs.map((o) => o.trainNo))).toContain('20002');
  });
  it('the seat answer carries the fare: one RailKit call per option, no fareLookup', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600)];
    avail.mockImplementation(async () => ({ seats: 'RAC 4', fare: 455 }));
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, pax: '2' }, NOW);
    expect(r.direct[0]).toMatchObject({ seats: 'RAC 4', fare: { cls: 'SL', perPerson: 455, total: 910 } });
    expect(fare).not.toHaveBeenCalled();
  });
  it('a train without fare data is not an error', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600)];
    fare.mockImplementation(async () => undefined);
    avail.mockImplementation(async () => { throw new Error('down'); });
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.direct[0].fare).toBeUndefined();
    expect(r.direct[0].seats).toBeUndefined();
  });
});

describe('search: one change', () => {
  it('pairs legs at the change station using the transfer time; level from the margin; 3 best by arrival', async () => {
    const next = addDays(DATE, 1);
    lists[`LKO-GKP-${DATE}`] = [tr('12001', 'LKO', 'GKP', DATE, '10:00', 300)]; // arrives GKP 15:00
    lists[`GKP-DBG-${DATE}`] = [
      tr('13001', 'GKP', 'DBG', DATE, '15:20', 300), // 20 min: less than the 30 min a big junction needs -> no route
      tr('13002', 'GKP', 'DBG', DATE, '15:45', 300), // 45 min: margin 15 -> orange
      tr('13003', 'GKP', 'DBG', DATE, '16:30', 300), // 90 min: margin 60 -> amber
      tr('13004', 'GKP', 'DBG', DATE, '17:40', 300), // 160 min: margin 130 -> green
      tr('13005', 'GKP', 'DBG', DATE, '19:00', 300), // later arrival, 4th -> dropped
      tr('12001', 'GKP', 'DBG', DATE, '15:10', 300), // same train continuing: not a change
    ];
    lists[`GKP-DBG-${next}`] = [tr('13006', 'GKP', 'DBG', next, '04:00', 300)]; // 13 h wait -> no route
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, pax: '2' }, NOW);
    expect(r.source).toBe('live');
    expect(r.direct).toEqual([]);
    expect(r.oneChange.map((x) => [x.legs[1].trainNo, x.changeMin, x.transferMin, x.level])).toEqual([
      ['13002', 45, 30, 'orange'], ['13003', 90, 30, 'amber'], ['13004', 160, 30, 'green'],
    ]);
    expect(r.oneChange[0]).toMatchObject({ changeAt: 'GKP', changeName: 'GORAKHPUR JN' });
    // no direct trains, so the top 3 priced options are the routes (both legs each)
    expect(r.oneChange[0]).toMatchObject({ perPerson: 800, totalFare: 1600 });
    expect(r.oneChange.every((x) => x.legs[1].fare)).toBe(true);
    expect(between).toHaveBeenCalledWith('GKP', 'DBG', next);
  });
  it('a change across town (different station, same city) needs 75 min', async () => {
    useTimetable({ trains: {
      '20001': ['A', 'SL', [['NDLS', -1, 600], ['LKO', 1000, -1]]],
      '20002': ['B', 'SL', [['LKO', -1, 1100], ['DBG', 1500, -1]]],
    } });
    lists[`NDLS-LKO-${DATE}`] = [tr('12001', 'NDLS', 'LKO', DATE, '10:00', 300)]; // arrives LKO 15:00
    lists[`LKO-DBG-${DATE}`] = [tr('13001', 'LJN', 'DBG', DATE, '16:00', 300), tr('13002', 'LJN', 'DBG', DATE, '17:00', 300)];
    const r = await search({ from: 'NDLS', to: 'DBG', date: DATE }, NOW);
    expect(r.oneChange.map((x) => [x.legs[1].trainNo, x.transferMin, x.level])).toEqual([['13002', 75, 'amber']]);
    expect(r.oneChange[0]).toMatchObject({ changeAt: 'LKO', changeName: 'LUCKNOW → LUCKNOW JN' });
  });
  it('the old timetable covers every station of both cities, and a change across Chennai', async () => {
    useTimetable({ trains: {
      '30001': ['To Egmore', 'SL', [['MDU', -1, 400], ['TBM', 820, 822], ['MS', 870, -1]]], // 06:40 -> Chennai Egmore 14:30
      '30002': ['Central to Bengaluru', 'SL', [['MAS', -1, 960], ['SBC', 1260, -1]]], // Chennai Central 16:00 -> 21:00
      '30003': ['Perambur to SMVT', 'SL', [['PER', -1, 900], ['SMVB', 1290, -1]]], // Perambur 15:00: 30 min after Egmore, too tight
      '30004': ['Madurai to Yesvantpur', 'SL', [['MDU', -1, 1200], ['YPR', 1800, -1]]],
    } });
    const r = await search({ from: 'MDU', to: 'SBC', date: DATE }, NOW);
    expect(r.source).toBe('timetable');
    expect(r.direct.map((o) => [o.trainNo, o.to, o.toName])).toEqual([['30004', 'YPR', 'Yesvantpur Jn (Bengaluru)']]);
    expect(r.meta.changePlaces).toEqual(['MAS']);
    expect(r.oneChange.map((x) => [x.legs[0].trainNo, x.legs[0].to, x.legs[1].trainNo, x.legs[1].from, x.changeMin, x.transferMin, x.level])).toEqual([
      ['30001', 'MS', '30002', 'MAS', 90, 75, 'orange'],
    ]);
    expect(r.oneChange[0].changeName).toBe('Chennai Egmore → MGR Chennai Central (Chennai Central)');
  });
  it('direct trains take the fare budget first (routes asked for with changes=1)', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600), tr('11002', 'LKO', 'DBG', DATE, '07:00', 600), tr('11003', 'LKO', 'DBG', DATE, '08:00', 600)];
    lists[`LKO-GKP-${DATE}`] = [tr('12001', 'LKO', 'GKP', DATE, '10:00', 300)];
    lists[`GKP-DBG-${DATE}`] = [tr('13004', 'GKP', 'DBG', DATE, '17:40', 300)];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, changes: '1' }, NOW);
    expect(r.oneChange).toHaveLength(1);
    expect(r.oneChange[0].totalFare).toBeUndefined();
    expect(fare).toHaveBeenCalledTimes(3);
    expect(r.meta).toMatchObject({ changesSearched: true, changePlaces: ['GKP'], faresSearched: true, railkitCalls: 0 });
  });
  it('3 or more direct trains that day: no one-change search (RailKit budget) unless asked', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600), tr('11002', 'LKO', 'DBG', DATE, '07:00', 600), tr('11003', 'LKO', 'DBG', DATE, '08:00', 600)];
    lists[`LKO-GKP-${DATE}`] = [tr('12001', 'LKO', 'GKP', DATE, '10:00', 300)];
    lists[`GKP-DBG-${DATE}`] = [tr('13004', 'GKP', 'DBG', DATE, '17:40', 300)];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.oneChange).toEqual([]);
    expect(between).toHaveBeenCalledTimes(1);
    expect(r.meta).toMatchObject({ changesSearched: false, changePlaces: [] });
  });
  it('2 direct trains running (a third does not run that day): one-change routes are looked for', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600), tr('11002', 'LKO', 'DBG', DATE, '07:00', 600), tr('11003', 'LKO', 'DBG', DATE, '08:00', 600, { runningDays: '1110111' })];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.meta.changesSearched).toBe(true);
  });
  it('changes=0: never, even with no direct train', async () => {
    lists[`LKO-GKP-${DATE}`] = [tr('12001', 'LKO', 'GKP', DATE, '10:00', 300)];
    lists[`GKP-DBG-${DATE}`] = [tr('13004', 'GKP', 'DBG', DATE, '17:40', 300)];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, changes: '0' }, NOW);
    expect(r.oneChange).toEqual([]);
    expect(r.meta.changesSearched).toBe(false);
  });
  it('fares=0: no fare or seat lookups', async () => {
    lists[`LKO-DBG-${DATE}`] = [tr('11001', 'LKO', 'DBG', DATE, '06:00', 600)];
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE, fares: '0' }, NOW);
    expect(r.direct[0].fare).toBeUndefined();
    expect(fare).not.toHaveBeenCalled();
    expect(avail).not.toHaveBeenCalled();
    expect(r.meta.faresSearched).toBe(false);
  });
  it('second legs only on the days a running first leg reaches the change place', async () => {
    lists[`LKO-GKP-${DATE}`] = [tr('12001', 'LKO', 'GKP', DATE, '06:00', 300)]; // in at 11:00, a change waits up to 23:00 the same day
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.meta.changePlaces).toEqual(['GKP']);
    expect(between.mock.calls.map((c) => c.slice(0, 3).join(' '))).toEqual([`LKO DBG ${DATE}`, `LKO GKP ${DATE}`, `GKP DBG ${DATE}`]);
  });
});

describe('search: no live data', () => {
  it('falls back to the 2016 timetable with the note, never claims running days, no fare calls', async () => {
    const r = await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW);
    expect(r.source).toBe('timetable');
    expect(r.note).toBe(TIMETABLE_NOTE);
    expect(r.direct).toHaveLength(1);
    expect(r.direct[0]).toMatchObject({ trainNo: '15000', trainName: 'Old Direct', runsOnDate: false, runningDaysUnknown: true, dep: at(DATE, '20:00'), durationMin: 700 });
    expect(r.oneChange.map((x) => x.legs.map((l) => l.trainNo))).toEqual([['20001', '20002']]);
    expect(fare).not.toHaveBeenCalled();
    expect(r.meta).toMatchObject({ changesSearched: true, faresSearched: false, railkitCalls: 0 });
    expect(istDate(r.direct[0].dep)).toBe(DATE);
  });
  it('a provider error counts as no data', async () => {
    between.mockImplementation(async () => { throw new Error('boom'); });
    expect((await search({ from: 'LKO', to: 'DBG', date: DATE }, NOW)).source).toBe('timetable');
  });
});

describe('stations', () => {
  afterEach(() => useTimetable(undefined));
  it('exact code first, busy stations before quiet ones, at most 8', () => {
    useTimetable(undefined); // real timetable for train counts
    expect(searchStations('luck')[0]).toEqual({ code: 'LKO', name: 'LUCKNOW', city: 'Lucknow' });
    expect(searchStations('dbg')[0].code).toBe('DBG');
    expect(searchStations('delhi').map((s) => s.code)).toContain('NDLS');
    expect(searchStations('a').length).toBe(8);
    expect(searchStations('  ')).toEqual([]);
    expect(searchStations('zzzzqq')).toEqual([]);
  });
});

describe('search: one change by road to a nearby town', () => {
  it('Madurai -> Udagamandalam: a train to Coimbatore Jn, the road to Mettupalayam, the Nilgiri train; the route carries the road', async () => {
    useTimetable({ trains: {
      '16609': ['Night', 'SL,3A', [['MDU', -1, 1395], ['CBE', 1710, -1]]],
      '56136': ['Nilgiri', '2S', [['MTP', -1, 430], ['ONR', 630, 640], ['UAM', 720, -1]]],
    } });
    const next = addDays(DATE, 1);
    lists[`MDU-CBE-${DATE}`] = [tr('16609', 'MDU', 'CBE', DATE, '23:15', 315)];
    lists[`MTP-UAM-${next}`] = [tr('56136', 'MTP', 'UAM', next, '07:10', 290, { classes: ['2S'] })];
    const r = await search({ from: 'MDU', to: 'UAM', date: DATE, fares: '0' }, NOW);
    expect(r.meta.changesSearched).toBe(true);
    expect(r.meta.changePlaces).toEqual(['CBE']);
    expect(r.meta.changePlaceNames[0]).toMatch(/Coimbatore.* → Mettupalayam/i);
    expect(r.oneChange).toHaveLength(1);
    const rt = r.oneChange[0];
    expect(rt.legs.map((o) => o.trainNo)).toEqual(['16609', '56136']);
    expect(rt).toMatchObject({ changeAt: 'CBE', changeMin: 160, transferMin: 95, level: 'green' }); // no cached road: the estimate
    expect(rt.transfer).toMatchObject({ from: 'CBE', to: 'MTP', kind: 'nearby', source: 'estimate' });
    expect(between.mock.calls.filter(([f, t]) => f === 'MDU' && t === 'CBE')).toHaveLength(1);
  });
});
