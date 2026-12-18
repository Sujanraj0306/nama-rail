/**
 * Routes across India with real RailKit answers (fixtures/railkit/india/*.json and between-LKO-DBG.json): the parser,
 * station names and codes, and the whole search through railkit.ts (cache, call count) with the SDK mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const sdk = vi.hoisted(() => ({ configure: vi.fn(), checkPNRStatus: vi.fn(), getTrainInfo: vi.fn(), trackTrainV2: vi.fn(), searchTrainBetweenStations: vi.fn(), fareLookup: vi.fn(), getAvailability: vi.fn(), stationByCode: vi.fn(), stationsByName: vi.fn() }));
vi.mock('railkit', () => sdk);
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
import { parseBetween, parseSchedule, station } from './rail';
import { search } from './search';
import { sortAndCheck } from './trips';
import { cityOf, Leg } from '@nama/engine';

const fx = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/railkit/${name}`, import.meta.url), 'utf8'));
const NOW = Date.UTC(2026, 11, 18, 6, 0); // 18 Dec 2026, 11:30 IST
const DATE = '2026-12-24'; // a Thursday

/** Each fixture: region, file, the cities searched, and station codes RailKit put in the answer (other stations of those cities). */
const ROUTES = [
  { region: 'south', file: 'india/between-mdu-mas.json', from: 'MDU', to: 'MAS', codes: ['MS', 'TBM', 'MAS'] },
  { region: 'south', file: 'india/between-mas-sbc.json', from: 'MAS', to: 'SBC', codes: ['PER', 'SMVB', 'SBC'] },
  { region: 'south', file: 'india/between-mdu-sbc.json', from: 'MDU', to: 'SBC', codes: ['YNK', 'BNC', 'SMVB', 'SBC'] },
  { region: 'west', file: 'india/between-csmt-mao.json', from: 'CSMT', to: 'MAO', codes: ['CSMT', 'LTT', 'KYN', 'BSR'] },
  { region: 'west', file: 'india/between-adi-jp.json', from: 'ADI', to: 'JP', codes: ['ADI', 'SBIB', 'GG', 'ASV', 'GNC'] },
  { region: 'east and north-east', file: 'india/between-ghy-hwh.json', from: 'GHY', to: 'HWH', codes: ['GHY', 'KYQ', 'HWH', 'KOAA', 'SDAH'] },
  { region: 'central', file: 'india/between-bpl-ngp.json', from: 'BPL', to: 'NGP', codes: ['BPL', 'RKMP', 'NGP'] },
  { region: 'north', file: 'between-LKO-DBG.json', from: 'LKO', to: 'DBG', codes: ['LKO', 'GTNR', 'DBG'] },
];

describe.each(ROUTES)('$region: $from -> $to (real RailKit answer)', ({ file, to, codes }) => {
  const list = parseBetween(fx(file).data, DATE);
  it('parses every train with IST times, durations and bookable classes', () => {
    expect(list.length).toBeGreaterThan(0);
    for (const t of list) {
      expect(t.trainNo).toMatch(/^\d{5}$/);
      expect(t.arr).toBeGreaterThan(t.dep);
      expect(t.durationMin).toBe(Math.round((t.arr - t.dep) / 60_000));
      expect(t.classes).not.toContain('GEN');
      expect(typeof t.runsOnDate).toBe('boolean');
    }
  });
  it('keeps the real station codes, including other stations of the same city, each with a name', () => {
    const seen = new Set(list.flatMap((t) => [t.from, t.to]));
    for (const c of codes) expect(seen, c).toContain(c);
    for (const t of list) { expect(t.fromName, t.from).toBeTruthy(); expect(t.toName, t.to).toBeTruthy(); }
    // where both are in listed cities, every train ends in the searched city (Kolkata: Howrah, Sealdah, Chitpur)
    for (const t of list) if (cityOf(t.to) && cityOf(to)) expect(cityOf(t.to)!.id, t.to).toBe(cityOf(to)!.id);
  });
});

describe('current names on live results', () => {
  it('Chennai Central and KSR Bengaluru by their current names; SMVB and RKMP known', () => {
    const mas = parseBetween(fx('india/between-mas-sbc.json').data, DATE);
    const t = mas.find((x) => x.from === 'MAS' && x.to === 'SBC')!;
    expect(t).toMatchObject({ fromName: 'MGR Chennai Central (Chennai Central)', toName: 'KSR Bengaluru (Bangalore City)' });
    expect(mas.find((x) => x.to === 'SMVB')!.toName).toBe('SMVT Bengaluru');
    expect(parseBetween(fx('india/between-bpl-ngp.json').data, DATE).find((x) => x.from === 'RKMP')!.fromName).toBe('Rani Kamlapati (Bhopal)');
  });
  it('a station we do not list keeps RailKit name (Gandhinagar Capital is in the 2016 list, Sabarmati BG is an override)', () => {
    const adi = parseBetween(fx('india/between-adi-jp.json').data, DATE);
    expect(adi.find((x) => x.from === 'SBIB')!.fromName).toBe('Sabarmati BG (Ahmedabad)');
    expect(adi.find((x) => x.from === 'GNC')!.fromName).toBe('Gandhinagar Capital');
  });
  it('a RailKit timetable with a new code keeps its route coordinates (12636 Vaigai, Madurai -> Chennai Egmore)', () => {
    const s = parseSchedule(fx('india/info-12636.json').data, DATE)!;
    expect(s.stops.map((x) => x.code)).toEqual(['MDU', 'SDN', 'DG', 'MPA', 'TPJ', 'SRGM', 'ALU', 'VRI', 'VM', 'MLMR', 'CGL', 'TBM', 'MBM', 'MS']);
    expect(s.stops.at(-1)!.name).toBe('Chennai Egmore');
    expect(station('MS')!.lat).toBeCloseTo(13.0777, 3);
  });
});

describe('search through RailKit (SDK mocked with real answers)', () => {
  const answers: Record<string, string> = {
    'MDU MAS': 'india/between-mdu-mas.json', 'MAS SBC': 'india/between-mas-sbc.json', 'MDU SBC': 'india/between-mdu-sbc.json',
    'CSMT MAO': 'india/between-csmt-mao.json', 'GHY HWH': 'india/between-ghy-hwh.json', 'ADI JP': 'india/between-adi-jp.json',
    'BPL NGP': 'india/between-bpl-ngp.json', 'LKO DBG': 'between-LKO-DBG.json',
  };
  beforeEach(() => {
    store.clear(); vi.clearAllMocks();
    vi.stubEnv('RAPIDAPI_KEY', 'test-key-not-real');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sdk.searchTrainBetweenStations.mockImplementation(async (f: string, t: string) => (answers[`${f} ${t}`] ? fx(answers[`${f} ${t}`]) : { success: false, error: 'No direct trains found' }));
    sdk.getAvailability.mockResolvedValue(fx('seats-error.json'));
    sdk.fareLookup.mockResolvedValue(fx('fare-error.json'));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it.each(Object.keys(answers).map((k) => k.split(' ')))('%s -> %s: live trains with names, fares=0 and changes=0 cost one call', async (from, to) => {
    const r = await search({ from, to, date: DATE, fares: '0', changes: '0' }, NOW);
    expect(r.source).toBe('live');
    expect(r.direct.length).toBeGreaterThan(0);
    for (const o of r.direct) { expect(o.fromName).not.toBe(''); expect(o.toName).not.toBe(''); }
    expect(r.meta).toEqual({ railkitCalls: 1, changesSearched: false, changePlaces: [], changePlaceNames: [], faresSearched: false });
    expect(sdk.getAvailability).not.toHaveBeenCalled();
  });

  it('Madurai -> Bengaluru with changes=1: direct trains to Yelahanka, Cantt, SMVT and KSR; via Chennai with the cross-town change', async () => {
    const r = await search({ from: 'MDU', to: 'SBC', date: DATE, fares: '0', changes: '1' }, NOW);
    expect(r.direct.filter((o) => o.runsOnDate).map((o) => o.to).sort()).toEqual(['BNC', 'SBC', 'SMVB', 'SMVB']);
    expect(r.meta.changePlaces).toEqual(expect.arrayContaining(['MAS', 'ED', 'SA']));
    // each place also by its current name, same order (the app names places no route passes through)
    expect(r.meta.changePlaceNames[r.meta.changePlaces.indexOf('MAS')]).toBe('MGR Chennai Central (Chennai Central)');
    expect(r.meta.changePlaceNames).toHaveLength(r.meta.changePlaces.length);
    expect(r.oneChange.length).toBeGreaterThan(0);
    for (const x of r.oneChange) {
      expect(cityOf(x.legs[0].to)?.id).toBe('chennai');
      expect(cityOf(x.legs[1].from)?.id).toBe('chennai');
      expect(x.transferMin).toBe(x.legs[0].to === x.legs[1].from ? 30 : 75);
      expect(x.changeMin).toBeGreaterThanOrEqual(x.transferMin);
    }
    // 1 direct + 1 per change place for the first leg + MAS -> SBC on the 2 days the Madurai trains reach Chennai
    expect(r.meta.railkitCalls).toBe(1 + r.meta.changePlaces.length + 2);
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledWith('MAS', 'SBC', '24-12-2026');
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledWith('MAS', 'SBC', '25-12-2026');
    // the same search again: everything from the cache
    const again = await search({ from: 'MDU', to: 'SBC', date: DATE, fares: '0', changes: '1' }, NOW);
    expect(again.meta.railkitCalls).toBe(0);
    expect(again.oneChange).toEqual(r.oneChange);
  });

  it('auto: 4 direct trains run that Thursday, so no change search and one call', async () => {
    const r = await search({ from: 'MDU', to: 'SBC', date: DATE, fares: '0' }, NOW);
    expect(r.meta).toMatchObject({ changesSearched: false, railkitCalls: 1 });
  });

  it('fares on: seat and fare lookups for the top 3 only, counted; no fare data is not an error', async () => {
    const r = await search({ from: 'GHY', to: 'HWH', date: DATE, changes: '0' }, NOW);
    expect(r.meta.faresSearched).toBe(true);
    // 3 trains run that Thursday; the Vande Bharat sleeper has no SL class, so 2 get a seat and a fare lookup
    expect(r.direct.filter((o) => o.runsOnDate).map((o) => o.trainNo)).toEqual(['12346', '27576', '13126']);
    expect(sdk.getAvailability).toHaveBeenCalledTimes(2);
    expect(sdk.fareLookup).toHaveBeenCalledTimes(2);
    expect(r.meta.railkitCalls).toBe(1 + 2 + 2);
    expect(r.direct.every((o) => o.fare === undefined)).toBe(true);
  });

  it('an old code in the query searches the current one (CSTM -> CSMT)', async () => {
    const r = await search({ from: 'CSTM', to: 'MAO', date: DATE, fares: '0', changes: '0' }, NOW);
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledWith('CSMT', 'MAO', '24-12-2026');
    expect(r.direct.some((o) => o.fromName.startsWith('Mumbai CSMT'))).toBe(true);
  });

  it('two stations of one city (MAS -> MS, SBC -> YPR): only trains between exactly those two, no round-trip change routes', async () => {
    // RailKit answers a same-city search with trains of the whole city, both ways (in its own answer shape)
    const t = (no: string, from: string, to: string, dep: string, arr: string, hrs: string) => ({ train_no: no, train_name: `TEST ${no}`, from_stn_code: from, to_stn_code: to, from_time: dep, to_time: arr, travel_time: `${hrs} hrs`, running_days: '1111111', classes_of_travel: 'SL,3A' });
    const city: Record<string, unknown> = {
      'MAS MS': { success: true, data: [t('06002', 'PER', 'MAS', '05:10', '05:30', '00:20'), t('11064', 'TBM', 'MS', '06:00', '06:40', '00:40'), t('16100', 'MAS', 'MS', '07:00', '07:20', '00:20')] },
      'SBC YPR': { success: true, data: [t('16209', 'YPR', 'SBC', '05:00', '05:25', '00:25'), t('56233', 'SBC', 'RMGM', '06:00', '07:30', '01:30'), t('16591', 'SBC', 'YPR', '08:00', '08:15', '00:15')] },
    };
    sdk.searchTrainBetweenStations.mockImplementation(async (f: string, to: string) => city[`${f} ${to}`] ?? { success: false, error: 'No direct trains found' });
    const mas = await search({ from: 'MAS', to: 'MS', date: DATE, fares: '0', changes: '1' }, NOW);
    expect(mas.direct.map((o) => `${o.trainNo} ${o.from}-${o.to}`)).toEqual(['16100 MAS-MS']);
    expect(mas.oneChange).toEqual([]);
    expect(mas.meta).toMatchObject({ changesSearched: false, changePlaces: [], sameCity: 'Chennai', railkitCalls: 1 });
    const sbc = await search({ from: 'SBC', to: 'YPR', date: DATE, fares: '0', changes: '1' }, NOW);
    expect(sbc.direct.map((o) => `${o.trainNo} ${o.from}-${o.to}`)).toEqual(['16591 SBC-YPR']);
    expect(sbc.oneChange).toEqual([]);
    expect(sdk.searchTrainBetweenStations).toHaveBeenCalledTimes(2); // no change places asked
    // none at all: an honest note that says why, not "live data may be unavailable"
    sdk.searchTrainBetweenStations.mockImplementation(async () => ({ success: true, data: [t('06002', 'PER', 'MAS', '05:10', '05:30', '00:20')] }));
    const none = await search({ from: 'MS', to: 'MAS', date: '2026-12-26', fares: '0' }, NOW);
    expect(none.direct).toEqual([]);
    expect(none).toMatchObject({ noteCode: 'sameCity', note: expect.stringMatching(/^Both stations are in Chennai/) });
    // two different cities still cover every station of both (MDU -> MAS lists Egmore and Tambaram too)
    sdk.searchTrainBetweenStations.mockImplementation(async (f: string, to: string) => (answers[`${f} ${to}`] ? fx(answers[`${f} ${to}`]) : { success: false }));
    const mdu = await search({ from: 'MDU', to: 'MAS', date: DATE, fares: '0', changes: '0' }, NOW);
    expect(new Set(mdu.direct.map((o) => o.to))).toEqual(new Set(['MS', 'TBM', 'MAS']));
    expect(mdu.meta.sameCity).toBeUndefined();
  });
});

describe('tickets that do not connect', () => {
  const T = Date.UTC(2026, 11, 24, 1, 15);
  const leg = (trainNo: string, from: string, to: string, depH: number, arrH: number): Leg => ({ id: trainNo, trainNo, from, to, schedDep: T + depH * 3_600_000, schedArr: T + arrH * 3_600_000 });
  it('different cities, same city, same station', () => {
    expect(sortAndCheck([leg('12636', 'MDU', 'MS', 0, 7.5), leg('12027', 'SBC', 'MYS', 10, 12)]).warnings).toEqual([
      'Train 12636 ends at Chennai Egmore but train 12027 starts at KSR Bengaluru (Bangalore City): different cities. This change is not possible; check the tickets.',
    ]);
    expect(sortAndCheck([leg('12636', 'MDU', 'MS', 0, 7.5), leg('12007', 'MAS', 'SBC', 10, 14)]).warnings).toEqual([
      'You change stations in Chennai (Chennai Egmore → MGR Chennai Central (Chennai Central)). We allow 75 min to cross town.',
    ]);
    expect(sortAndCheck([leg('10104', 'MAO', 'CSMT', 0, 9), leg('12619', 'LTT', 'MAQ', 12, 20)]).warnings[0]).toMatch(/^You change stations in Mumbai .* We allow 120 min/);
    expect(sortAndCheck([leg('1', 'MDU', 'MAS', 0, 7.5), leg('2', 'MAS', 'SBC', 10, 14)]).warnings).toEqual([]);
  });
});
