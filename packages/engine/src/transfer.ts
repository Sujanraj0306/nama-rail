/**
 * Changing trains between two different stations by road: another station of the same city, or a nearby town
 * (Coimbatore Jn -> Mettupalayam for the Ooty train). Pure arithmetic and the rates in data/transfer-rates.json.
 * The road time is an input (the backend asks OSRM or Google and caches it); without one it is estimated from the
 * straight-line distance. Fares are typical rates, always shown as approximate ranges.
 */
import rates from '../data/transfer-rates.json';

/** Rules and typical fares (data/transfer-rates.json): the one place to change them. */
export const TRANSFER = {
  /** different stations closer than this (straight line, km) can be joined by road */
  nearbyKm: rates.nearbyKm,
  /** getting out of one station and into the other (minutes), added to the road time */
  stationBufferMin: rates.stationBufferMin,
  /** road km per straight-line km, for the estimate */
  roadFactor: rates.roadFactor,
  /** average road speed for the estimate (km/h) */
  avgSpeedKmh: rates.avgSpeedKmh,
  /** routing services assume empty roads: their times are multiplied by this when a change is evaluated (roadMinutes),
   *  so a new factor applies at once to road times already cached or stored on trips */
  providerTimeFactor: rates.providerTimeFactor,
  cab: rates.cab, auto: rates.auto, bus: rates.bus,
};

export type RoadSource = 'osrm' | 'google' | 'estimate';
/** The road between two stations: km and driving minutes as the provider gave them (an estimate's minutes are final). */
export interface RoadTime { km: number; min: number; source: RoadSource }
/** Road times known for station pairs (from, to: current codes), e.g. OSRM answers cached by the backend. */
export type RoadLookup = (from: string, to: string) => RoadTime | undefined;
/** Rupees, rounded outwards to 5 (under 100) or 10. low === high reads "about ₹N". */
export interface FareRange { low: number; high: number }
/** autoFare only up to auto.maxKm (autos rarely go further). */
export interface Fares { cabFare: FareRange; autoFare?: FareRange; busFare: FareRange }

/** What a change between two different stations allows for, and what the app shows between the two trains. */
export interface TransferInfo extends Fares {
  from: string; to: string; fromName: string; toName: string;
  /** another station of the same city, or a station in a nearby town (within TRANSFER.nearbyKm) */
  kind: 'same-city' | 'nearby';
  km: number; roadMin: number; source: RoadSource;
  /** minutes the change needs: road + station buffer; a same-city change without a known road keeps the city's cross-town time */
  transferMin: number; bufferMin: number;
  /** Google Maps driving directions between the two stations (when both positions are known) */
  directionsUrl?: string;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Road km and minutes from the straight-line distance: km x roadFactor, at avgSpeedKmh. */
export function estimateRoad(straightKm: number): RoadTime {
  const km = round1(Math.max(0, straightKm) * TRANSFER.roadFactor);
  return { km, min: Math.max(1, Math.round((km / TRANSFER.avgSpeedKmh) * 60)), source: 'estimate' };
}

/** A routing service's answer (metres, seconds) as a RoadTime, or undefined when it is not a usable route. */
export function providerRoad(meters: unknown, seconds: unknown, source: 'osrm' | 'google'): RoadTime | undefined {
  const m = Number(meters), s = Number(seconds);
  if (!Number.isFinite(m) || !Number.isFinite(s) || m <= 0 || s <= 0 || m > 1_000_000) return undefined;
  return { km: round1(m / 1000), min: Math.max(0.1, round1(s / 60)), source };
}

/** Minutes a road takes as the app counts them: a provider's time x providerTimeFactor (traffic), an estimate as is. */
export const roadMinutes = (r: RoadTime): number =>
  r.source === 'estimate' ? r.min : Math.max(1, Math.round(r.min * TRANSFER.providerTimeFactor));

/** A usable road answer (finite, positive): anything else is ignored and the estimate is used. */
export const validRoad = (r: RoadTime | undefined): r is RoadTime =>
  !!r && Number.isFinite(r.km) && Number.isFinite(r.min) && r.km >= 0 && r.min > 0 && (r.source === 'osrm' || r.source === 'google' || r.source === 'estimate');

const step = (v: number) => (v < 100 ? 5 : 10);
function range(low: number, high: number, min: number): FareRange {
  const lo = Math.max(min, low), hi = Math.max(min, high, lo);
  return { low: Math.floor(lo / step(lo)) * step(lo), high: Math.ceil(hi / step(hi)) * step(hi) };
}

/** Typical cab, auto and bus fares for `km` of road: base + per km (low and high rate), at least the minimum fare. */
export function roadFares(km: number): Fares {
  const { cab, auto, bus } = TRANSFER, k = Math.max(0, Number.isFinite(km) ? km : 0);
  return {
    cabFare: range(cab.base + cab.perKmLow * k, cab.base + cab.perKmHigh * k, cab.minFare),
    ...(k <= auto.maxKm ? { autoFare: range(auto.base + auto.perKmLow * k, auto.base + auto.perKmHigh * k, auto.minFare) } : {}),
    busFare: range(bus.perKmLow * k, bus.perKmHigh * k, bus.minFare),
  };
}

/** '₹750–970', or '₹40' when both ends are the same. */
export const fareText = (f: FareRange) => (f.low === f.high ? `₹${f.low.toLocaleString('en-IN')}` : `₹${f.low.toLocaleString('en-IN')}–${f.high.toLocaleString('en-IN')}`);

/** Road minutes as people say them: to 5 minutes from 15 minutes up ('about 50 min', 'about 1 h 10 min'). */
export function roundRoadMin(min: number): number {
  const m = Math.max(1, Math.round(min));
  return m < 15 ? m : Math.round(m / 5) * 5;
}
/** '50 min', '1 h', '1 h 10 min' */
export function durText(min: number): string {
  const m = Math.max(0, Math.round(min)), h = Math.floor(m / 60), r = m % 60;
  return h ? (r ? `${h} h ${r} min` : `${h} h`) : `${r} min`;
}
/** '45 km', '3.2 km' */
export const kmText = (km: number) => `${km >= 10 ? Math.round(km) : round1(km)} km`;

/** Google Maps driving directions from one station to the other (the documented Maps URL, no key). */
export function directionsUrl(a: { lat: number; lon: number }, b: { lat: number; lon: number }): string {
  const p = (x: { lat: number; lon: number }) => `${x.lat.toFixed(5)},${x.lon.toFixed(5)}`;
  return `https://www.google.com/maps/dir/?api=1&origin=${p(a)}&destination=${p(b)}&travelmode=driving`;
}

/**
 * The reason line when a road transfer does not leave enough time:
 * 'Mettupalayam is about 50 min by road from Coimbatore Jn; with getting out and in at the stations allow 1 h 11 min,
 * and you have 50 min.'
 */
export function transferReason(t: TransferInfo, haveMin: number, fixedCityTime = false): string {
  const road = `${t.toName} is about ${durText(roundRoadMin(t.roadMin))} by road from ${t.fromName}${t.source === 'estimate' ? ' (estimate)' : ''}`;
  const allow = fixedCityTime ? `we allow ${durText(t.transferMin)} to cross town` : `with getting out and in at the stations allow ${durText(t.transferMin)}`;
  const have = haveMin > 0 ? `you have ${durText(haveMin)}` : 'you have no time left';
  return `${road}; ${allow}, and ${have}.`;
}
