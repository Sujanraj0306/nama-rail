import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
const calls: { fn: string; args: string[] }[] = [];
let answer: (fn: string, args: string[]) => any = () => null;
vi.mock('./railkit', () => ({ call: async (fn: string, args: string[]) => { calls.push({ fn, args }); return answer(fn, args); } }));
import { store } from './testing/memdb';
import { BIG_JUNCTIONS, defaultTransfer } from '@nama/engine';
import { station, stationAsync } from './rail';
import { searchStations, searchStationsAll } from './search';

describe('stations across India', () => {
  beforeEach(() => { store.clear(); calls.length = 0; answer = () => null; });

  it('busy junctions are spread across India, not one region', () => {
    for (const c of ['NDLS', 'HWH', 'MAS', 'SBC', 'SC', 'BZA', 'CSTM', 'CSMT', 'ADI', 'PUNE', 'NGP', 'GHY', 'ERS', 'TVC', 'BBS', 'PRYJ', 'DDU']) expect(BIG_JUNCTIONS.has(c), c).toBe(true);
    expect(BIG_JUNCTIONS.size).toBeGreaterThan(150);
    expect(defaultTransfer('MAS', 'MAS')).toBe(30);
    expect(defaultTransfer('SBC', 'SBC')).toBe(30);
  });

  it('renamed stations keep their place and show the current name; old codes give the current station', () => {
    expect(station('PRYJ')?.name).toBe('Prayagraj Jn (Allahabad)');
    expect(station('RKMP')?.name).toBe('Rani Kamlapati (Bhopal)');
    expect(station('ALD')).toEqual(station('PRYJ'));
    expect(station('ALD')?.code).toBe('PRYJ');
    expect(station('CSTM')).toMatchObject({ code: 'CSMT', name: 'Mumbai CSMT (Chhatrapati Shivaji Maharaj Terminus)' });
    for (const [old, cur] of [['MGS', 'DDU'], ['HBJ', 'RKMP'], ['JHS', 'VGLB'], ['FD', 'AYC'], ['BCT', 'MMCT'], ['KCVL', 'TVCN'], ['MUV', 'BSBS']])
      expect(station(old)?.code, old).toBe(cur);
  });

  it('current names and new stations, coordinates never made up', () => {
    expect(station('MAS')?.name).toBe('MGR Chennai Central (Chennai Central)');
    expect(station('SBC')?.name).toBe('KSR Bengaluru (Bangalore City)');
    expect(station('SMVB')).toEqual({ code: 'SMVB', name: 'SMVT Bengaluru', lat: 12.998794, lon: 77.64315 }); // fixtures/railkit/india/stationbycode-smvb.json
    expect(station('ANVT')?.name).toBe('Anand Vihar Terminal (Delhi)');
    expect(station('SBIB')?.lat).toBe(station('SBI')!.lat); // Sabarmati BG sits at Sabarmati
    // the demo route keeps its names
    expect(['NDLS', 'GZB', 'ALJN', 'TDL', 'ETW', 'CNB', 'LKO', 'DBG'].map((c) => station(c)?.name)).toEqual(['NEW DELHI', 'GHAZIABAD', 'ALIGARH JN', 'TUNDLA JN', 'ETAWAH', 'KANPUR CENTRAL', 'LUCKNOW', 'DARBHANGA JN']);
  });

  it('an old code is looked up as the current code, with no RailKit call', async () => {
    expect((await stationAsync('cstm'))?.code).toBe('CSMT');
    expect(calls.length).toBe(0);
  });

  it('a station missing from the bundled list is looked up once in RailKit, then remembered', async () => {
    answer = (fn) => (fn === 'stationByCode' ? { ok: true, at: 1, cached: false, data: { code: 'ZZNEW', name: 'NEW HALT', lat: 12.9, lon: 77.6 } } : null);
    expect(station('ZZNEW')).toBeUndefined();
    const s = await stationAsync('ZZNEW');
    expect(s).toEqual({ code: 'ZZNEW', name: 'NEW HALT', lat: 12.9, lon: 77.6 });
    expect(station('ZZNEW')?.name).toBe('NEW HALT');
    expect(store.get('STATION#ZZNEW|META')?.name).toBe('NEW HALT');
    await stationAsync('ZZNEW');
    expect(calls.filter((c) => c.fn === 'stationByCode').length).toBe(1);
  });

  it('bad codes and unknown answers never throw', async () => {
    expect(await stationAsync('x y')).toBeUndefined();
    expect(await stationAsync('QQQQQ')).toBeUndefined();
  });

  it('the picker asks RailKit only when the bundled list has few matches', async () => {
    answer = (fn) => (fn === 'stationsByName' ? { ok: true, at: 1, cached: false, data: { stations: [{ code: 'ZZQH', name: 'ZZQ NEW HALT', lat: 26.85, lon: 81.0 }] } } : null);
    const many = await searchStationsAll('chennai');
    expect(many.length).toBeGreaterThanOrEqual(3);
    expect(calls.length).toBe(0);
    const few = await searchStationsAll('zzq new');
    expect(few.map((s) => s.code)).toContain('ZZQH');
    expect(station('ZZQH')?.name).toBe('ZZQ NEW HALT');
  });
});

describe('station picker: every spelling finds the place', () => {
  const codes = (q: string) => searchStations(q).map((s) => s.code);
  it.each([
    ['bangalore', 'SBC'], ['bengaluru', 'SBC'], ['madras', 'MAS'], ['chennai', 'MAS'], ['bombay', 'CSMT'], ['mumbai', 'CSMT'],
    ['trivandrum', 'TVC'], ['thiruvananthapuram', 'TVC'], ['calcutta', 'HWH'], ['kolkata', 'HWH'], ['allahabad', 'PRYJ'], ['prayagraj', 'PRYJ'],
    ['cochin', 'ERS'], ['kochi', 'ERS'], ['ernakulam', 'ERS'], ['mysore', 'MYS'], ['mysuru', 'MYS'], ['poona', 'PUNE'], ['pune', 'PUNE'],
    ['baroda', 'BRC'], ['vadodara', 'BRC'], ['benares', 'BSB'], ['banaras', 'BSB'], ['varanasi', 'BSB'], ['gurgaon', 'GGN'], ['gurugram', 'GGN'],
    ['mangalore', 'MAJN'], ['mangaluru', 'MAJN'], ['hubli', 'UBL'], ['hubballi', 'UBL'], ['belgaum', 'BGM'], ['belagavi', 'BGM'],
    ['vizag', 'VSKP'], ['visakhapatnam', 'VSKP'], ['pondicherry', 'PDY'], ['puducherry', 'PDY'], ['gauhati', 'GHY'], ['guwahati', 'GHY'],
    ['trichy', 'TPJ'], ['tiruchirappalli', 'TPJ'], ['madurai', 'MDU'], ['goa', 'MAO'], ['madgaon', 'MAO'], ['margao', 'MAO'],
  ])('%s finds %s first', (q, code) => expect(codes(q)[0]).toBe(code));

  it('three letters only match a whole city name: "new" is not all of Delhi', () => {
    expect(codes('new').filter((c) => ['NDLS', 'DLI', 'NZM', 'ANVT', 'DEE', 'DSA', 'DEC'].includes(c)).length).toBeLessThanOrEqual(1);
    expect(codes('kolk')[0]).toBe('HWH');
  });
  it('Goa lists its stations, not Gohad Road (code GOA) first', () => {
    expect(codes('goa').slice(0, 4).sort()).toEqual(['KRMI', 'MAO', 'THVM', 'VSG']);
    expect(codes('vasco')[0]).toBe('VSG');
    expect(codes('thivim')[0]).toBe('THVM');
  });
  it('a city name lists all its stations with current names, main station first', () => {
    const r = searchStations('chennai');
    expect(r.slice(0, 6).map((s) => s.code).sort()).toEqual(['MAS', 'MBM', 'MS', 'MSB', 'PER', 'TBM']);
    expect(r[0]).toEqual({ code: 'MAS', name: 'MGR Chennai Central (Chennai Central)', city: 'Chennai' });
    expect(codes('bangalore')).toEqual(expect.arrayContaining(['SBC', 'YPR', 'SMVB', 'BNC']));
    expect(searchStations('bangalore').every((s) => s.city === 'Bengaluru')).toBe(true);
    expect(codes('hyderabad').slice(0, 4)).toEqual(expect.arrayContaining(['SC', 'HYB', 'KCG']));
    expect(codes('mumbai')).toEqual(expect.arrayContaining(['CSMT', 'LTT', 'MMCT', 'DR', 'BDTS']));
    expect(codes('kolkata').slice(0, 5).sort()).toEqual(['HWH', 'KOAA', 'SDAH', 'SHM', 'SRC']);
    expect(codes('delhi').slice(0, 7).sort()).toEqual(['ANVT', 'DEC', 'DEE', 'DLI', 'DSA', 'NDLS', 'NZM']);
  });
  it('old codes and old names find the current station; a code is never listed twice', () => {
    expect(searchStations('cstm')[0]).toMatchObject({ code: 'CSMT', city: 'Mumbai' });
    expect(codes('ald')[0]).toBe('PRYJ');
    expect(codes('habibganj')[0]).toBe('RKMP');
    expect(codes('mughal')).toContain('DDU');
    expect(codes('kochuveli')[0]).toBe('TVCN');
    expect(codes('bombay central')[0]).toBe('MMCT');
    expect(codes('mumbai')).not.toContain('CSTM');
    for (const q of ['a', 'mumbai', 'chennai', 'ald']) expect(new Set(codes(q)).size).toBe(codes(q).length);
  });
});
