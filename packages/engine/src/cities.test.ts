import { describe, expect, it } from 'vitest';
import { changeRelation, CITIES, cityCodes, cityOf, cityProper, cityRelation, crossTownMin, currentCode, oldCodes, REGIONS, sameCity } from './cities';
import stations from '../data/stations.json';
import overrides from '../data/station-overrides.json';
import { distKm } from './geo';
import { defaultTransfer } from './risk';

const LOCAL = stations as unknown as Record<string, [number, number, string]>;
const OVR = overrides.stations as Record<string, { name: string; coordsOf?: string; lat?: number; lon?: number }>;
/** Position of a current code from the bundled data, the way backend/src/rail.ts station() resolves it. */
const pos = (code: string) => {
  const c = currentCode(code), o = OVR[c];
  if (o?.lat !== undefined) return { lat: o.lat, lon: o.lon! };
  const s = LOCAL[c] ?? (o?.coordsOf ? LOCAL[o.coordsOf] : undefined);
  return s ? { lat: s[0], lon: s[1] } : undefined;
};

describe('station codes', () => {
  it('old codes resolve to the current code', () => {
    expect(['CSTM', 'ALD', 'MGS', 'HBJ', 'JHS', 'FD', 'BCT', 'KCVL', 'MUV', 'ALY'].map(currentCode)).toEqual(['CSMT', 'PRYJ', 'DDU', 'RKMP', 'VGLB', 'AYC', 'MMCT', 'TVCN', 'BSBS', 'PRRB']);
    expect(currentCode(' cstm ')).toBe('CSMT');
    expect(currentCode('NDLS')).toBe('NDLS');
    expect(oldCodes('CSMT')).toEqual(['CSTM']);
  });
  it('every override has a name and real coordinates: its own, the old code, or a RailKit answer', () => {
    for (const [code, o] of Object.entries(OVR)) {
      expect(o.name, code).toBeTruthy();
      expect(pos(code), code).toBeDefined();
      if (o.coordsOf) expect(LOCAL[o.coordsOf], `${code} coordsOf ${o.coordsOf}`).toBeDefined();
    }
    // an alias target always has a station entry with a current name
    for (const cur of Object.values(overrides.aliases)) expect(OVR[cur], cur).toBeDefined();
    expect(pos('SMVB')).toEqual({ lat: 12.998794, lon: 77.64315 }); // RailKit stationByCode (fixtures/railkit/india)
  });
});

describe('city groups', () => {
  it('every station of every city is known and near the main station', () => {
    for (const c of [...CITIES, ...REGIONS]) {
      const main = pos(c.codes[0])!;
      expect(main, c.id).toBeDefined();
      for (const code of [...c.codes, ...(c.area ?? [])]) {
        const p = pos(code);
        expect(p, `${c.id} ${code}`).toBeDefined();
        // one metro area (Goa is a region for the picker only, its stations are further apart); Mumbai's area reaches
        // Kalyan (45 km) and Vasai Road (49 km), which RailKit lists for Mumbai
        expect(distKm(main.lat, main.lon, p!.lat, p!.lon), `${c.id} ${code}`).toBeLessThan(c.id === 'goa' ? 60 : c.id === 'mumbai' ? 55 : 40);
      }
    }
  });
  it('a station is in at most one city and codes are current codes', () => {
    const seen = new Map<string, string>();
    for (const c of CITIES) for (const code of [...c.codes, ...(c.area ?? [])]) {
      expect(seen.get(code), code).toBeUndefined();
      seen.set(code, c.id);
      expect(currentCode(code)).toBe(code);
    }
  });
  it('the metros', () => {
    expect(cityOf('MS')?.name).toBe('Chennai');
    expect(cityOf('SMVB')?.name).toBe('Bengaluru');
    expect(cityOf('BCT')?.name).toBe('Mumbai'); // old code
    expect(cityOf('KOAA')?.name).toBe('Kolkata');
    expect(cityOf('ANVT')?.name).toBe('Delhi');
    expect(cityOf('KCG')?.name).toBe('Hyderabad');
    expect(cityOf('XYZ')).toBeUndefined();
    expect(cityCodes('MS')[0]).toBe('MS');
    expect(cityCodes('MS')).toContain('MAS');
    expect(cityCodes('XYZ')).toEqual(['XYZ']);
  });
  it('sameCity: groups first, then 12 km by coordinates for stations not in a group', () => {
    expect(sameCity('MS', 'MAS')).toBe(true);
    expect(sameCity('TBM', 'PER')).toBe(true); // 25 km apart, one city
    expect(sameCity('MAS', 'SBC')).toBe(false);
    expect(sameCity('CSTM', 'CSMT')).toBe(true);
    expect(sameCity('LKO', 'CNB', pos)).toBe(false);
    // not in a group: by distance
    expect(sameCity('GZB', 'SBB', pos)).toBe(true); // Ghaziabad and Sahibabad, about 6 km
    expect(sameCity('GZB', 'MTC', pos)).toBe(false); // Ghaziabad and Meerut City, about 45 km
    expect(cityRelation('QQQ', 'ZZZ')).toBe('unknown');
    expect(sameCity('QQQ', 'ZZZ')).toBe(false);
  });
  it('metro-area changes main accepted stay possible: Thane, Ghaziabad, DDU and Aluva are in their cities (review, 19 Dec)', () => {
    for (const [a, b, min] of [['TNA', 'LTT', 120], ['GZB', 'NDLS', 90], ['DDU', 'BSB', 75], ['MGS', 'BSB', 75], ['AWY', 'ERS', 75], ['KYN', 'CSMT', 120], ['BSR', 'BDTS', 120], ['FDB', 'NZM', 90]] as const) {
      expect(cityRelation(a, b, pos), `${a} ${b}`).toBe('same-city');
      expect(defaultTransfer(a, b, pos), `${a} ${b}`).toBe(min);
    }
  });
  it('metro-area stations: one city for changes and searches, but not the city proper (own change place and hotel search)', () => {
    expect(cityOf('KYN')?.name).toBe('Mumbai');
    expect(cityProper('KYN')).toBeUndefined();
    expect(cityProper('LTT')?.name).toBe('Mumbai');
    expect(cityProper('MGS')).toBeUndefined(); // old code of DDU
    expect(cityCodes('CSMT')).toEqual(expect.arrayContaining(['LTT', 'KYN', 'TNA', 'BSR']));
    expect(cityCodes('CSMT').indexOf('KYN')).toBeGreaterThan(cityCodes('CSMT').indexOf('PNVL')); // the city's own first
  });
  it('a station in no group against a city: the nearest station of that city decides, whichever station of it is named', () => {
    // Sahibabad (not listed) is 6 km from Ghaziabad: Delhi, whether the other train uses New Delhi or Anand Vihar
    for (const d of ['NDLS', 'ANVT', 'NZM', 'GZB']) expect(cityRelation('SBB', d, pos), d).toBe('same-city');
    for (const d of ['NDLS', 'ANVT']) expect(cityRelation(d, 'SBB', pos), d).toBe('same-city'); // either order
    expect(defaultTransfer('SBB', 'NDLS', pos)).toBe(90);
    // Dombivli (not listed) is 5 km from Kalyan: Mumbai, also against CSMT 40 km away
    expect(cityRelation('DI', 'CSMT', pos)).toBe('same-city');
    // far from every station of the city: still another city
    expect(cityRelation('MTC', 'NDLS', pos)).toBe('different'); // Meerut City
    expect(cityRelation('KJT', 'CSMT', pos)).toBe('different'); // Karjat, over 20 km from Panvel and Kalyan
    // Meerut City is about 41 km from Ghaziabad: another city, but a change by road (estimate: 53 km at 35 km/h + 20 min)
    expect(changeRelation('MTC', 'GZB', pos)).toBe('nearby');
    expect(defaultTransfer('MTC', 'GZB', pos)).toBe(Math.round((Math.round(distKm(pos('MTC')!.lat, pos('MTC')!.lon, pos('GZB')!.lat, pos('GZB')!.lon) * 1.3 * 10) / 10 / 35) * 60) + 20);
    // beyond 60 km: not possible (Kanpur Central to Lucknow is about 71 km in a straight line)
    expect(changeRelation('CNB', 'LKO', pos)).toBe('different');
    expect(defaultTransfer('CNB', 'LKO', pos)).toBeNull();
  });
  it('cross-town minutes: 75 by default, longer in Mumbai, Kolkata and Delhi', () => {
    expect(crossTownMin('LKO', 'LJN')).toBe(75);
    expect(crossTownMin('MS', 'MAS')).toBe(75);
    expect(crossTownMin('CSMT', 'LTT')).toBe(120);
    expect(crossTownMin('HWH', 'SDAH')).toBe(90);
    expect(crossTownMin('NDLS', 'ANVT')).toBe(90);
  });
});
