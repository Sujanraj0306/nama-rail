import { afterEach, describe, expect, it } from 'vitest';
import { istToEpoch } from './rail';
import { changeCandidates, oldSchedule, oldTrainName, oldTrainsBetween, rankCandidates, roadChangePairs, trainsAt, useTimetable } from './timetable';

const M = 60_000;

describe('old timetable (real 2016 file)', () => {
  afterEach(() => useTimetable(undefined));
  it('loads lazily and has the Vaishali Express with IST times', () => {
    expect(oldTrainName('12554')).toMatch(/Vaishali/);
    const s = oldSchedule('12554', '2026-12-24')!;
    expect(s[0]).toMatchObject({ code: 'NDLS', arr: undefined });
    expect(s[0].dep).toBe(istToEpoch('2026-12-24', '19:50'));
    const lko = s.find((x) => x.code === 'LJN')!;
    expect(lko.arr).toBe(istToEpoch('2026-12-25', '03:45')); // next day
    for (let i = 1; i < s.length; i++) expect(s[i].arr! >= (s[i - 1].dep ?? s[i - 1].arr!)).toBe(true);
    expect(s.at(-1)!.dep).toBeUndefined();
  });
  it('indexes trains by station and finds direct trains', () => {
    expect(trainsAt('LKO').length).toBeGreaterThan(50);
    const d = oldTrainsBetween('NDLS', 'LKO', '2026-12-24');
    expect(d.length).toBeGreaterThan(3);
    for (const o of d) { expect(o.arr).toBeGreaterThan(o.dep); expect(o.dep).toBeGreaterThanOrEqual(istToEpoch('2026-12-24', '00:00')); }
  });
  it('suggests change stations for Lucknow to Darbhanga, never the ends or their own city', () => {
    const c = changeCandidates('LKO', 'DBG', 5);
    expect(c.length).toBeGreaterThan(0);
    expect(c).not.toContain('LKO');
    expect(c).not.toContain('LJN');
    expect(c).not.toContain('DBG');
  });
  it('uses current station codes: Allahabad (ALD) trains are Prayagraj Jn (PRYJ) trains, Mumbai CST is CSMT', () => {
    expect(trainsAt('PRYJ').length).toBeGreaterThan(50);
    expect(trainsAt('ALD')).toEqual(trainsAt('PRYJ'));
    expect(oldTrainsBetween('CSMT', 'PUNE', '2026-12-24').length).toBeGreaterThan(3);
    const s = oldSchedule('12302', '2026-12-24')!; // Howrah Rajdhani: NDLS CNB ALD MGS GAYA ... HWH in 2016
    expect(s.map((x) => x.code)).toEqual(['NDLS', 'CNB', 'PRYJ', 'DDU', 'GAYA', 'PNME', 'DHN', 'HWH']);
  });
  it('Madurai -> Bengaluru: change places from the whole network, Chennai with Erode and Salem, Tiruchirappalli further down', () => {
    const r = rankCandidates('MDU', 'SBC');
    const top = r.slice(0, 4).map((c) => c.code);
    expect(top).toEqual(expect.arrayContaining(['MAS', 'ED', 'SA']));
    expect(r.slice(0, 8).map((c) => c.code)).toContain('TPJ');
    // one entry per city, never the ends' cities
    expect(new Set(r.map((c) => c.place)).size).toBe(r.length);
    for (const c of r) expect(['MDU', 'SBC', 'YPR', 'SMVB', 'BNC', 'KJM', 'YNK', 'BNCE', 'BAND']).not.toContain(c.code);
    expect(changeCandidates('MDU', 'SBC', 4)).toEqual(top);
  });
  it('change places in every region', () => {
    expect(changeCandidates('GHY', 'HWH', 4)).toContain('NJP'); // north-east to east via Siliguri
    expect(changeCandidates('LKO', 'DBG', 4)).toEqual(expect.arrayContaining(['SPJ', 'BJU']));
    expect(changeCandidates('NDLS', 'MAS', 4)).toContain('NGP');
    expect(changeCandidates('CBE', 'HWH', 4)).toContain('BZA');
  });
  it('unknown train: null', () => {
    expect(oldSchedule('99999', '2026-12-24')).toBeNull();
  });
});

describe('changeCandidates ranking', () => {
  afterEach(() => useTimetable(undefined));
  it('trains each way count, a big junction counts double, a far detour is dropped; one train passing through is not a change', () => {
    useTimetable({ trains: {
      // via Gorakhpur (big junction): two trains each way
      '20001': ['A', 'SL', [['LKO', -1, 600], ['GKP', 900, -1]]],
      '20011': ['A2', 'SL', [['LKO', -1, 610], ['GKP', 910, -1]]],
      '20002': ['B', 'SL', [['GKP', -1, 960], ['DBG', 1300, -1]]],
      '20012': ['B2', 'SL', [['GKP', -1, 970], ['DBG', 1310, -1]]],
      // via Khalilabad (not big): three trains each way
      '20003': ['C', 'SL', [['LKO', -1, 500], ['KLD', 700, -1]]],
      '20004': ['D', 'SL', [['LKO', -1, 520], ['KLD', 720, -1]]],
      '20013': ['D2', 'SL', [['LKO', -1, 530], ['KLD', 730, -1]]],
      '20005': ['E', 'SL', [['KLD', -1, 800], ['DBG', 1300, -1]]],
      '20006': ['F', 'SL', [['KLD', -1, 820], ['DBG', 1320, -1]]],
      '20016': ['F2', 'SL', [['KLD', -1, 830], ['DBG', 1330, -1]]],
      // one direct train through Siwan: not a change station
      '20007': ['G', 'SL', [['LKO', -1, 400], ['SV', 900, 905], ['DBG', 1200, -1]]],
      // far detour via Howrah
      '20008': ['H', 'SL', [['LKO', -1, 400], ['HWH', 1500, -1]]],
      '20009': ['I', 'SL', [['HWH', -1, 1600], ['DBG', 2400, -1]]],
    } });
    expect(changeCandidates('LKO', 'DBG', 5)).toEqual(['GKP', 'KLD']);
    expect(oldTrainsBetween('LKO', 'DBG', '2026-12-24').map((t) => t.trainNo)).toEqual(['20007']);
    expect(oldTrainsBetween('LKO', 'DBG', '2026-12-24')[0].arr - oldTrainsBetween('LKO', 'DBG', '2026-12-24')[0].dep).toBe(800 * M);
  });
  it('a change city counts all its stations: in at Chennai Egmore, out of Chennai Central', () => {
    useTimetable({ trains: {
      '20001': ['A', 'SL', [['MDU', -1, 400], ['MS', 900, -1]]],
      '20002': ['B', 'SL', [['MDU', -1, 420], ['TBM', 880, -1]]],
      '20003': ['C', 'SL', [['MAS', -1, 1000], ['SBC', 1300, -1]]],
      '20004': ['D', 'SL', [['PER', -1, 1100], ['SMVB', 1400, -1]]],
    } });
    expect(rankCandidates('MDU', 'SBC')).toMatchObject([{ code: 'MAS', place: 'chennai', n1: 2, n2: 2 }]);
  });
  it('no timetable file: empty answers, no crash', () => {
    useTimetable(null);
    expect(changeCandidates('LKO', 'DBG')).toEqual([]);
    expect(oldSchedule('12554', '2026-12-24')).toBeNull();
    expect(trainsAt('LKO')).toEqual([]);
  });
});

describe('changes by road to a nearby town (real 2016 file)', () => {
  it('Madurai -> Udagamandalam: no train meets, so Coimbatore Jn by road to Mettupalayam first, then Coonoor', () => {
    expect(rankCandidates('MDU', 'UAM')).toEqual([]);
    expect(roadChangePairs('MDU', 'UAM', 4)).toEqual([['CBE', 'MTP'], ['CBE', 'ONR']]);
    expect(roadChangePairs('MDU', 'UAM', 1)).toEqual([['CBE', 'MTP']]);
    expect(roadChangePairs('MDU', 'UAM', 0)).toEqual([]);
  });
  it('every pair is two different places within the nearby limit, never next to the start', () => {
    for (const [a, b] of roadChangePairs('MDU', 'SBC', 4)) {
      expect(a).not.toBe(b);
      expect(rankCandidates('MDU', 'SBC').map((c) => c.code)).not.toContain(a);
    }
  });
});
