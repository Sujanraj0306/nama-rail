/**
 * Station codes, cities and the change-time rules that depend on them, for all of India.
 * - Old codes (CSTM, ALD, MGS, ...) are aliases of the current code (PNRs and RailKit use current codes).
 * - City groups list the stations of one city, so a change from Chennai Egmore to Chennai Central is a change
 *   "across town", while a change from Chennai to Bengaluru is impossible.
 * - Cities not listed: two different stations within SAME_CITY_KM are the same city.
 * - Two different cities or towns within NEARBY_KM (60 km, straight line) are a change by road (changeRelation 'nearby'):
 *   Coimbatore Jn -> Mettupalayam. The minutes come from transfer.ts (road time + station buffer).
 */
import overrides from '../data/station-overrides.json';
import { distKm } from './geo';
import { TRANSFER } from './transfer';

export type Coords = (code: string) => { lat: number; lon: number } | undefined;

const ALIASES = overrides.aliases as Record<string, string>;

/** Current code for a station code: trims, upper-cases and follows renames (CSTM -> CSMT). */
export function currentCode(code: string): string {
  const c = String(code ?? '').trim().toUpperCase();
  return ALIASES[c] ?? c;
}

/** Old codes that now mean this station (CSMT -> ['CSTM']). */
export function oldCodes(code: string): string[] {
  const c = currentCode(code);
  return Object.keys(ALIASES).filter((k) => ALIASES[k] === c);
}

export interface City {
  id: string;
  name: string;
  /** current codes; the first is the main station (used to search trains to and from the city) */
  codes: string[];
  /** words that find the city in the station picker: current, old and local spellings (lower case) */
  names: string[];
  /** minutes to cross town between two different stations of this city (default CROSS_TOWN_MIN) */
  crossTownMin?: number;
  /**
   * Metro-area stations outside the city proper (Thane, Kalyan, Ghaziabad, Mughalsarai): the same city for changes
   * (cross-town time) and for train searches, listed after the city's own stations in the picker, and a change place
   * and a hotel search place of their own (a train through Kalyan is not a train to Mumbai CSMT).
   */
  area?: string[];
}

/** Different station in the same city: get out, travel across town, find the platform. */
export const CROSS_TOWN_MIN = 75;
/** Cities not listed below: different stations closer than this are one city. */
export const SAME_CITY_KM = 12;
/** Different cities or towns closer than this (straight line) are a change by road (transfer-rates.json). */
export const NEARBY_KM = TRANSFER.nearbyKm;

/*
 * Longer cross-town times, from the distances between the stations (stations.json) and city traffic:
 * - Mumbai: CSMT to LTT is about 14 km, CSMT to BDTS 17 km and CSMT to Panvel about 30 km; by road or by suburban train
 *   with a change, plus walking inside two big terminals, 2 hours is the safe allowance.
 * - Kolkata: Howrah and Sealdah are on opposite banks of the Hooghly (Howrah Bridge traffic), Santragachi and Shalimar
 *   are on the Howrah side, Kolkata (Chitpur) is in the north: 90 minutes.
 * - Delhi: New Delhi to Anand Vihar is about 10 km, Nizamuddin to Sarai Rohilla about 11 km, Delhi Cantt further out;
 *   Delhi traffic and the metro change: 90 minutes.
 */
export const CITIES: City[] = [
  { id: 'chennai', name: 'Chennai', codes: ['MAS', 'MS', 'TBM', 'MSB', 'PER', 'MBM'], names: ['chennai', 'madras'] },
  { id: 'bengaluru', name: 'Bengaluru', codes: ['SBC', 'YPR', 'SMVB', 'BNC', 'KJM', 'YNK', 'BNCE', 'BAND'], names: ['bengaluru', 'bangalore', 'bengalooru'] },
  { id: 'hyderabad', name: 'Hyderabad', codes: ['SC', 'HYB', 'KCG', 'LPI', 'CHZ'], names: ['hyderabad'] },
  // Thane, Kalyan and Vasai Road: long-distance trains to and from Mumbai stop there, and RailKit lists them for Mumbai
  { id: 'mumbai', name: 'Mumbai', codes: ['CSMT', 'LTT', 'MMCT', 'DR', 'BDTS', 'BVI', 'ADH', 'PNVL'], area: ['TNA', 'KYN', 'BSR'], names: ['mumbai', 'bombay'], crossTownMin: 120 },
  { id: 'kolkata', name: 'Kolkata', codes: ['HWH', 'SDAH', 'KOAA', 'SRC', 'SHM'], names: ['kolkata', 'calcutta'], crossTownMin: 90 },
  // Ghaziabad, Faridabad and Shakur Basti: National Capital Region stations where Delhi trains start, end or stop
  { id: 'delhi', name: 'Delhi', codes: ['NDLS', 'DLI', 'NZM', 'ANVT', 'DEE', 'DSA', 'DEC'], area: ['GZB', 'FDB', 'SSB'], names: ['delhi', 'new delhi', 'dilli'], crossTownMin: 90 },
  { id: 'lucknow', name: 'Lucknow', codes: ['LKO', 'LJN', 'LC', 'GTNR', 'ASH', 'BNZ', 'UTR'], names: ['lucknow', 'lakhnau'] },
  { id: 'patna', name: 'Patna', codes: ['PNBE', 'RJPB', 'PPTA', 'DNR', 'PNC'], names: ['patna'] },
  { id: 'pune', name: 'Pune', codes: ['PUNE', 'SVJR', 'HDP', 'KK'], names: ['pune', 'poona'] },
  { id: 'ahmedabad', name: 'Ahmedabad', codes: ['ADI', 'SBIB', 'SBI', 'MAN', 'ASV', 'GG'], names: ['ahmedabad', 'amdavad'] },
  { id: 'kochi', name: 'Kochi', codes: ['ERS', 'ERN'], area: ['AWY'], names: ['kochi', 'cochin', 'ernakulam'] },
  { id: 'thiruvananthapuram', name: 'Thiruvananthapuram', codes: ['TVC', 'TVCN'], names: ['thiruvananthapuram', 'trivandrum'] },
  // Pt. Deen Dayal Upadhyaya Jn (Mughalsarai) is 17 km from Varanasi Jn, across the Ganga: Varanasi's main-line junction
  { id: 'varanasi', name: 'Varanasi', codes: ['BSB', 'BSBS', 'BCY'], area: ['DDU'], names: ['varanasi', 'banaras', 'benares'] },
  { id: 'prayagraj', name: 'Prayagraj', codes: ['PRYJ', 'PRRB', 'NYN', 'SFG'], names: ['prayagraj', 'allahabad'] },
  { id: 'kanpur', name: 'Kanpur', codes: ['CNB', 'CPA', 'GOY'], names: ['kanpur', 'cawnpore'] },
  { id: 'nagpur', name: 'Nagpur', codes: ['NGP', 'AJNI', 'ITR'], names: ['nagpur'] },
  { id: 'jaipur', name: 'Jaipur', codes: ['JP', 'GADJ', 'DPA'], names: ['jaipur'] },
  { id: 'bhopal', name: 'Bhopal', codes: ['BPL', 'RKMP'], names: ['bhopal'] },
  { id: 'indore', name: 'Indore', codes: ['INDB', 'LMNR'], names: ['indore'] },
  { id: 'visakhapatnam', name: 'Visakhapatnam', codes: ['VSKP', 'DVD'], names: ['visakhapatnam', 'vishakhapatnam', 'vishakapatnam', 'vizag', 'waltair'] },
  { id: 'guwahati', name: 'Guwahati', codes: ['GHY', 'KYQ'], names: ['guwahati', 'gauhati'] },
  { id: 'coimbatore', name: 'Coimbatore', codes: ['CBE', 'CBF', 'PTJ'], names: ['coimbatore', 'kovai'] },
  { id: 'mangaluru', name: 'Mangaluru', codes: ['MAJN', 'MAQ'], names: ['mangaluru', 'mangalore'] },
  { id: 'agra', name: 'Agra', codes: ['AGC', 'AF', 'IDH', 'RKM'], names: ['agra'] },
  { id: 'jabalpur', name: 'Jabalpur', codes: ['JBP', 'MML'], names: ['jabalpur'] },
  { id: 'surat', name: 'Surat', codes: ['ST', 'UDN'], names: ['surat'] },
  { id: 'vadodara', name: 'Vadodara', codes: ['BRC', 'VS'], names: ['vadodara', 'baroda'] },
  { id: 'ranchi', name: 'Ranchi', codes: ['RNC', 'HTE'], names: ['ranchi'] },
  { id: 'jodhpur', name: 'Jodhpur', codes: ['JU', 'BGKT'], names: ['jodhpur'] },
  { id: 'siliguri', name: 'Siliguri', codes: ['NJP', 'SGUJ', 'SGUT'], names: ['siliguri', 'new jalpaiguri'] },
  { id: 'tiruchirappalli', name: 'Tiruchirappalli', codes: ['TPJ', 'SRGM'], names: ['tiruchirappalli', 'tiruchchirappalli', 'trichy', 'tiruchi'] },
  { id: 'madurai', name: 'Madurai', codes: ['MDU'], names: ['madurai'] },
  { id: 'mysuru', name: 'Mysuru', codes: ['MYS'], names: ['mysuru', 'mysore'] },
  { id: 'hubballi', name: 'Hubballi', codes: ['UBL'], names: ['hubballi', 'hubli'] },
  { id: 'belagavi', name: 'Belagavi', codes: ['BGM'], names: ['belagavi', 'belgaum'] },
  { id: 'puducherry', name: 'Puducherry', codes: ['PDY'], names: ['puducherry', 'pondicherry', 'pondy'] },
  { id: 'gurugram', name: 'Gurugram', codes: ['GGN'], names: ['gurugram', 'gurgaon'] },
  { id: 'kozhikode', name: 'Kozhikode', codes: ['CLT'], names: ['kozhikode', 'calicut'] },
  { id: 'thrissur', name: 'Thrissur', codes: ['TCR'], names: ['thrissur', 'trichur'] },
  { id: 'vijayawada', name: 'Vijayawada', codes: ['BZA'], names: ['vijayawada', 'bezawada'] },
  { id: 'bhubaneswar', name: 'Bhubaneswar', codes: ['BBS'], names: ['bhubaneswar', 'bhubaneshwar'] },
  { id: 'tirupati', name: 'Tirupati', codes: ['TPTY'], names: ['tirupati'] },
];

/** Places the station picker knows by name that are not one city for changing trains (Goa's stations are 20-40 km apart). */
export const REGIONS: Omit<City, 'crossTownMin'>[] = [
  { id: 'goa', name: 'Goa', codes: ['MAO', 'VSG', 'THVM', 'KRMI'], names: ['goa'] },
];

/** Every station of a city: its own, then its metro area. */
export const cityStations = (c: City): string[] => [...c.codes, ...(c.area ?? [])];

const BY_CODE = new Map<string, City>();
for (const c of CITIES) for (const code of cityStations(c)) BY_CODE.set(code, c);

/** The listed city a station belongs to, metro area included (old codes work too), or undefined. */
export const cityOf = (code: string): City | undefined => BY_CODE.get(currentCode(code));

/** The city a station is in proper (not its metro area): Kalyan is Mumbai for changes but a place of its own. */
export const cityProper = (code: string): City | undefined => { const c = cityOf(code); return c?.codes.includes(currentCode(code)) ? c : undefined; };

/** All stations of the station's city, metro area included, the station itself first (just the station when not listed). */
export function cityCodes(code: string): string[] {
  const c = currentCode(code), city = cityOf(c);
  return city ? [c, ...cityStations(city).filter((x) => x !== c)] : [c];
}

export type CityRelation = 'same-station' | 'same-city' | 'different' | 'unknown';

/**
 * How two stations relate: the same station (after renames), two stations of one city (listed group, or within
 * SAME_CITY_KM when a station is not in a group), different cities, or unknown (no coordinates to tell).
 * A listed station against one that is not: the distance to the NEAREST station of the listed one's city, so the
 * answer is the same whichever station of that city it is (Ghaziabad is as near New Delhi as it is to Anand Vihar).
 */
export function cityRelation(a: string, b: string, coords?: Coords): CityRelation {
  const x = currentCode(a), y = currentCode(b);
  if (x === y) return 'same-station';
  const cx = BY_CODE.get(x), cy = BY_CODE.get(y);
  if (cx && cy) return cx === cy ? 'same-city' : 'different';
  const at = (code: string, asked: string) => { const p = coords?.(code) ?? coords?.(asked); return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? p : undefined; };
  const px = at(x, a), py = at(y, b);
  if (!px || !py) return 'unknown';
  const city = cx ?? cy, other = cx ? py : px;
  const near = city
    ? Math.min(...[cx ? x : y, ...cityStations(city)].map((c) => at(c, c)).filter((p): p is { lat: number; lon: number } => !!p).map((p) => distKm(p.lat, p.lon, other.lat, other.lon)))
    : distKm(px.lat, px.lon, py.lat, py.lon);
  return near <= SAME_CITY_KM ? 'same-city' : 'different';
}

/** Two stations are one city (e.g. LKO and LJN, MS and MAS). Unknown positions are not the same city. */
export function sameCity(a: string, b: string, coords?: Coords): boolean {
  const r = cityRelation(a, b, coords);
  return r === 'same-station' || r === 'same-city';
}

/** Minutes to cross town between two different stations of one city. */
export const crossTownMin = (a: string, b: string): number => (cityOf(a) ?? cityOf(b))?.crossTownMin ?? CROSS_TOWN_MIN;

/** Straight-line km between two stations, or undefined when a position is unknown. */
export function stationKm(a: string, b: string, coords?: Coords): number | undefined {
  const at = (asked: string) => { const p = coords?.(currentCode(asked)) ?? coords?.(asked); return p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? p : undefined; };
  const pa = at(a), pb = at(b);
  return pa && pb ? distKm(pa.lat, pa.lon, pb.lat, pb.lon) : undefined;
}

/** How a change between two stations can be made: also 'nearby' = another town within NEARBY_KM, by road (transfer.ts). */
export type ChangeRelation = CityRelation | 'nearby';

/**
 * cityRelation, plus 'nearby': two stations of different cities (or towns) whose straight-line distance is within
 * NEARBY_KM (transfer-rates.json, 60 km) can be joined by road, e.g. Coimbatore Jn -> Mettupalayam for the Ooty train.
 * Farther apart, or positions unknown for two listed cities, stays 'different' (the change is not possible).
 */
export function changeRelation(a: string, b: string, coords?: Coords): ChangeRelation {
  const r = cityRelation(a, b, coords);
  if (r !== 'different') return r;
  const km = stationKm(a, b, coords);
  return km !== undefined && km <= NEARBY_KM ? 'nearby' : 'different';
}

/** Train b can follow train a here: the same station, the same city, or a nearby town by road (unknown positions: no). */
export function canChange(a: string, b: string, coords?: Coords): boolean {
  const r = changeRelation(a, b, coords);
  return r === 'same-station' || r === 'same-city' || r === 'nearby';
}
