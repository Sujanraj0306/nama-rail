/**
 * Station codes, cities and the change-time rules that depend on them, for all of India.
 * - Old codes (CSTM, ALD, MGS, ...) are aliases of the current code (PNRs and RailKit use current codes).
 * - City groups list the stations of one city, so a change from Chennai Egmore to Chennai Central is a change
 *   "across town", while a change from Chennai to Bengaluru is impossible.
 * - Cities not listed: two different stations within SAME_CITY_KM are the same city.
 */
import overrides from '../data/station-overrides.json';
import { distKm } from './geo';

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
}

/** Different station in the same city: get out, travel across town, find the platform. */
export const CROSS_TOWN_MIN = 75;
/** Cities not listed below: different stations closer than this are one city. */
export const SAME_CITY_KM = 12;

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
  { id: 'mumbai', name: 'Mumbai', codes: ['CSMT', 'LTT', 'MMCT', 'DR', 'BDTS', 'BVI', 'ADH', 'PNVL'], names: ['mumbai', 'bombay'], crossTownMin: 120 },
  { id: 'kolkata', name: 'Kolkata', codes: ['HWH', 'SDAH', 'KOAA', 'SRC', 'SHM'], names: ['kolkata', 'calcutta'], crossTownMin: 90 },
  { id: 'delhi', name: 'Delhi', codes: ['NDLS', 'DLI', 'NZM', 'ANVT', 'DEE', 'DSA', 'DEC'], names: ['delhi', 'new delhi', 'dilli'], crossTownMin: 90 },
  { id: 'lucknow', name: 'Lucknow', codes: ['LKO', 'LJN', 'LC', 'GTNR', 'ASH', 'BNZ', 'UTR'], names: ['lucknow', 'lakhnau'] },
  { id: 'patna', name: 'Patna', codes: ['PNBE', 'RJPB', 'PPTA', 'DNR', 'PNC'], names: ['patna'] },
  { id: 'pune', name: 'Pune', codes: ['PUNE', 'SVJR', 'HDP', 'KK'], names: ['pune', 'poona'] },
  { id: 'ahmedabad', name: 'Ahmedabad', codes: ['ADI', 'SBIB', 'SBI', 'MAN', 'ASV', 'GG'], names: ['ahmedabad', 'amdavad'] },
  { id: 'kochi', name: 'Kochi', codes: ['ERS', 'ERN'], names: ['kochi', 'cochin', 'ernakulam'] },
  { id: 'thiruvananthapuram', name: 'Thiruvananthapuram', codes: ['TVC', 'TVCN'], names: ['thiruvananthapuram', 'trivandrum'] },
  { id: 'varanasi', name: 'Varanasi', codes: ['BSB', 'BSBS', 'BCY'], names: ['varanasi', 'banaras', 'benares', 'kashi'] },
  { id: 'prayagraj', name: 'Prayagraj', codes: ['PRYJ', 'PRRB', 'NYN', 'SFG'], names: ['prayagraj', 'allahabad'] },
  { id: 'kanpur', name: 'Kanpur', codes: ['CNB', 'CPA', 'GOY'], names: ['kanpur', 'cawnpore'] },
  { id: 'nagpur', name: 'Nagpur', codes: ['NGP', 'AJNI', 'ITR'], names: ['nagpur'] },
  { id: 'jaipur', name: 'Jaipur', codes: ['JP', 'GADJ', 'DPA'], names: ['jaipur'] },
  { id: 'bhopal', name: 'Bhopal', codes: ['BPL', 'RKMP'], names: ['bhopal', 'habibganj'] },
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
  { id: 'goa', name: 'Goa', codes: ['MAO', 'VSG', 'THVM', 'KRMI'], names: ['goa', 'madgaon', 'margao', 'vasco', 'thivim', 'karmali'] },
];

const BY_CODE = new Map<string, City>();
for (const c of CITIES) for (const code of c.codes) BY_CODE.set(code, c);

/** The listed city a station belongs to (old codes work too), or undefined. */
export const cityOf = (code: string): City | undefined => BY_CODE.get(currentCode(code));

/** All stations of the station's city, the station itself first (just the station when its city is not listed). */
export function cityCodes(code: string): string[] {
  const c = currentCode(code), city = cityOf(c);
  return city ? [c, ...city.codes.filter((x) => x !== c)] : [c];
}

export type CityRelation = 'same-station' | 'same-city' | 'different' | 'unknown';

/**
 * How two stations relate: the same station (after renames), two stations of one city (listed group, or within
 * SAME_CITY_KM when a station is not in a group), different cities, or unknown (no coordinates to tell).
 */
export function cityRelation(a: string, b: string, coords?: Coords): CityRelation {
  const x = currentCode(a), y = currentCode(b);
  if (x === y) return 'same-station';
  const cx = BY_CODE.get(x), cy = BY_CODE.get(y);
  if (cx && cy) return cx === cy ? 'same-city' : 'different';
  const px = coords?.(x) ?? coords?.(a), py = coords?.(y) ?? coords?.(b);
  if (!px || !py || !Number.isFinite(px.lat) || !Number.isFinite(py.lat)) return 'unknown';
  return distKm(px.lat, px.lon, py.lat, py.lon) <= SAME_CITY_KM ? 'same-city' : 'different';
}

/** Two stations are one city (e.g. LKO and LJN, MS and MAS). Unknown positions are not the same city. */
export function sameCity(a: string, b: string, coords?: Coords): boolean {
  const r = cityRelation(a, b, coords);
  return r === 'same-station' || r === 'same-city';
}

/** Minutes to cross town between two different stations of one city. */
export const crossTownMin = (a: string, b: string): number => (cityOf(a) ?? cityOf(b))?.crossTownMin ?? CROSS_TOWN_MIN;
