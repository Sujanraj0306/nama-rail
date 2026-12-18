import { describe, expect, it } from 'vitest';
import { CITIES, cityCodes, cityOf, cityRelation, crossTownMin, currentCode, oldCodes, REGIONS, sameCity } from './cities';
import stations from '../data/stations.json';
import overrides from '../data/station-overrides.json';
import { distKm } from './geo';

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
      for (const code of c.codes) {
        const p = pos(code);
        expect(p, `${c.id} ${code}`).toBeDefined();
        // one metro area (Goa is a region for the picker only, its stations are further apart)
        expect(distKm(main.lat, main.lon, p!.lat, p!.lon), `${c.id} ${code}`).toBeLessThan(c.id === 'goa' ? 60 : 40);
      }
    }
  });
  it('a station is in at most one city and codes are current codes', () => {
    const seen = new Map<string, string>();
    for (const c of CITIES) for (const code of c.codes) {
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
  it('cross-town minutes: 75 by default, longer in Mumbai, Kolkata and Delhi', () => {
    expect(crossTownMin('LKO', 'LJN')).toBe(75);
    expect(crossTownMin('MS', 'MAS')).toBe(75);
    expect(crossTownMin('CSMT', 'LTT')).toBe(120);
    expect(crossTownMin('HWH', 'SDAH')).toBe(90);
    expect(crossTownMin('NDLS', 'ANVT')).toBe(90);
  });
});
