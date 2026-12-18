/**
 * "Stay the night" near the station where the passenger is stuck, for any station in India, with no scraping:
 * - links that always work with no key: Google Maps "hotels near <station> railway station", and Booking.com /
 *   MakeMyTrip searches for tonight;
 * - with GOOGLE_MAPS_KEY: a list from Google Places, fetched live (places.ts; Google's terms forbid caching it);
 * - otherwise, or when Google fails: the OpenStreetMap list, looked up in the background by the hotels function
 *   (handlers/hotels.ts) and cached, so a request never waits for the slow public servers.
 * - with SEARCH_API_KEY: "rooms near the station" web results as cards (websearch.ts), searched in the background by the
 *   hotels function and cached; `web.pending` while queued.
 * Partner slots (partnerId, commissionPct, bookUrl) are for hotel partners later; empty now. No payments here.
 */
import { currentCode } from '@nama/engine';
import { get, put } from './db';
import { istYmd, StationInfo, stationAsync } from './rail';
import { PlaceHit, placeIdsKnown, placesNow, placesOn, stationCity, stationLabel, stationQuery } from './places';
import { StayWeb, webCached, webSearchOn, webView } from './websearch';

const DAY = 86_400_000;
export type HotelSource = 'google' | 'osm';
export interface Hotel {
  name: string; source: HotelSource;
  rating?: number; ratingCount?: number; priceLevel?: number; openNow?: boolean; phone?: string;
  distM: number; walkMin: number;
  /** OpenStreetMap items only: Google's terms forbid showing Places content on a non-Google map. */
  lat?: number; lon?: number; kind?: string;
  /** Google Maps page of the hotel; directions walk from the station */
  mapsUrl: string; directionsUrl: string;
  /** search for this hotel tonight */
  bookingUrl: string; mmtUrl: string;
  /** hotel partners later (affiliate link in bookUrl); always null for now */
  partnerId: string | null; commissionPct: number | null; bookUrl: string | null;
}
export interface StayHotels {
  hotels: Hotel[]; pending: boolean;
  /** who the list comes from: the app shows "Hotel data from Google Maps" or "Hotel data from OpenStreetMap" */
  attribution: HotelSource;
  /** station-level links, always present, no key needed */
  googleMapsUrl: string; bookingUrl: string; mmtUrl: string;
  /** "rooms near the station" from a web search, as cards (empty with source 'none' when off, capped or failed) */
  web: StayWeb;
  /** the OpenStreetMap servers failed (not "no hotels"): the app says the list could not be loaded; asked again after an hour */
  lookupFailed?: boolean;
}
export type RawHotel = { name: string; lat: number; lon: number; kind: string; distM: number; walkMin: number };
/** The cached OpenStreetMap answer. `failed`: the lookup failed (kept 1 hour), not an empty map. */
export type OsmRow = { hotels: RawHotel[]; failed?: boolean; ttl?: number };

export function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000, r = Math.PI / 180;
  const s = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
export const walkMin = (d: number) => Math.max(2, Math.round(d / 75));

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
/** Google Maps search, no key needed (Maps URLs). */
export const mapsSearchUrl = (query: string, placeId?: string) => `https://www.google.com/maps/search/?${q({ api: '1', query, ...(placeId ? { query_place_id: placeId } : {}) })}`;
/** Walking directions from the station to the hotel. */
export const directionsUrl = (s: { lat: number; lon: number }, to: { lat: number; lon: number } | { name: string; placeId: string }) =>
  `https://www.google.com/maps/dir/?${q({ api: '1', origin: `${s.lat},${s.lon}`, ...('placeId' in to ? { destination: to.name, destination_place_id: to.placeId } : { destination: `${to.lat},${to.lon}` }), travelmode: 'walking' })}`;
/** Booking.com and MakeMyTrip searches for one night from `night` (IST dates). */
export function bookingLinks(text: string, night: number) {
  const ci = istYmd(night), co = istYmd(night + DAY);
  const mmt = (ymd: string) => ymd.slice(5, 7) + ymd.slice(8, 10) + ymd.slice(0, 4); // MMDDYYYY
  return {
    bookingUrl: `https://www.booking.com/searchresults.html?${q({ ss: text, checkin: ci, checkout: co, group_adults: '1' })}`,
    mmtUrl: `https://www.makemytrip.com/hotels/hotel-listing/?${q({ checkin: mmt(ci), checkout: mmt(co), searchText: text })}`,
  };
}
/**
 * Links that work for any station with no key: Google Maps hotels near the station, Booking.com and MakeMyTrip for
 * tonight. The station's current name, plus its city when the name does not say it ('Hazrat Nizamuddin ..., Delhi').
 */
export function stayLinks(s: { code: string; name: string }, night: number) {
  const place = stationQuery(s);
  return { googleMapsUrl: mapsSearchUrl(`hotels near ${place}`), ...bookingLinks(place, night) };
}
/** A hotel is searched on booking sites by its name and the city ('Hotel X, Bengaluru'), else the station's name. */
const hotelSearch = (hotel: string, s: StationInfo) => `${hotel}, ${stationCity(s.code) ?? stationLabel(s.name)}`;

const PARTNER = { partnerId: null, commissionPct: null, bookUrl: null };

export function osmHotel(h: RawHotel, s: StationInfo, night: number): Hotel {
  return {
    name: h.name, source: 'osm', distM: h.distM, walkMin: h.walkMin, lat: h.lat, lon: h.lon, kind: h.kind,
    mapsUrl: mapsSearchUrl(`${h.name} near ${stationQuery(s)}`), directionsUrl: directionsUrl(s, h),
    ...bookingLinks(hotelSearch(h.name, s), night), ...PARTNER,
  };
}

export function googleHotel(p: PlaceHit, s: StationInfo, night: number): Hotel {
  return {
    name: p.name, source: 'google', rating: p.rating, ratingCount: p.ratingCount, priceLevel: p.priceLevel, openNow: p.openNow, phone: p.phone,
    distM: p.distM, walkMin: walkMin(p.distM),
    mapsUrl: p.mapsUri ?? mapsSearchUrl(p.name, p.placeId), directionsUrl: directionsUrl(s, { name: p.name, placeId: p.placeId }),
    ...bookingLinks(hotelSearch(p.name, s), night), ...PARTNER,
  };
}

/**
 * The cached OpenStreetMap row of a station (current code), or undefined when there is none or it has expired
 * (DynamoDB TTL deletes late, up to 48 h, and the local stores never do; rows without a ttl are kept).
 */
export async function osmCached(code: string): Promise<OsmRow | undefined> {
  const r = await get<OsmRow>(`HOTELS#${code}`, 'LIST').catch(() => undefined);
  return r && Array.isArray(r.hotels) && (!r.ttl || r.ttl * 1000 > Date.now()) ? r : undefined;
}

/**
 * OpenStreetMap hotels from the cache (the hotels function fills it). undefined = not looked up yet.
 * Any station in India (rail.ts stationAsync: bundled, renamed, learned or looked up in RailKit); rows are kept under the
 * current code, so CSTM and CSMT share one list.
 */
export async function hotelsCached(code: string, night: number): Promise<Hotel[] | undefined> {
  const s = await stationAsync(code);
  if (!s) return [];
  const ck = await osmCached(s.code);
  return ck ? ck.hotels.map((h) => osmHotel(h, s, night)) : undefined;
}

/**
 * Ask the hotels function to look up this station: the OpenStreetMap list unless cached, and with `google` (a
 * connection is no longer green) the Google place IDs too, when Google hotels are on and the IDs are not known yet,
 * and with `web` the web search for rooms, when it is on and no fresh answer is cached. Flags already queued are kept.
 */
export async function queueHotels(code: string, opts: { google?: boolean; web?: boolean } = {}) {
  const s = await stationAsync(code);
  if (!s) return;
  const osm = !(await osmCached(s.code));
  const google = !!opts.google && placesOn() && !(await placeIdsKnown(s.code));
  const web = !!opts.web && webSearchOn() && !(await webCached(s.code));
  if (!osm && !google && !web) return;
  const prev = await get<{ google?: boolean; web?: boolean }>('HOTELQ', s.code);
  const flags = { ...(google || prev?.google ? { google: true } : {}), ...(web || prev?.web ? { web: true } : {}) };
  await put({ pk: 'HOTELQ', sk: s.code, ...flags, ttl: Math.floor(Date.now() / 1000) + 86400 });
}

export interface StayOpts {
  /** time Google may take before the OpenStreetMap list is used (places.ts LIVE_BUDGET_MS) */
  budgetMs?: number;
  /** asked only before a station that is not queued yet is added (each client address may add only a few an hour) */
  mayQueue?: () => Promise<boolean>;
  /** false: no live Google call (the app's polls: Google was asked once, when the screen opened) */
  google?: boolean;
  /** asked just before a live Google call: each client address gets a few an hour (the daily cap is everyone's) */
  mayGoogle?: () => Promise<boolean>;
  /** false: never queue a web search, only report one already queued (GET /hotels/:code, which takes any code) */
  web?: boolean;
  /** asked before a RailKit lookup of a station we do not know yet */
  mayLookup?: () => Promise<boolean>;
}

/**
 * Hotels for the stay screen: Google when it answers within its budget, else OpenStreetMap; links always; web results
 * from the cache (a missing answer is queued for the hotels function, never searched inside the request).
 * GET /hotels/:code takes any code from anyone, so it passes `mayQueue`, `mayGoogle` and `mayLookup` (per-address
 * shares) and `web: false` (web searches are queued only for a trip's own change station: recovery and the tick).
 */
export async function stayFor(code: string, night: number, opts: StayOpts = {}): Promise<StayHotels> {
  const s = await stationAsync(code, opts.mayLookup);
  const links = stayLinks(s ?? { code: currentCode(code), name: currentCode(code) }, night);
  const [hits, cachedWeb, queuedRow] = await Promise.all([
    s && opts.google !== false ? placesNow(s, opts.budgetMs, opts.mayGoogle) : undefined,
    s ? webCached(s.code) : undefined,
    s ? get<{ web?: boolean }>('HOTELQ', s.code).catch(() => undefined) : undefined,
  ]);
  const queue = async (web: boolean) => {
    if (!s) return false;
    if (opts.mayQueue && !queuedRow && !(await opts.mayQueue())) return false;
    await queueHotels(s.code, { web });
    return true;
  };
  const webMissing = !!s && !cachedWeb && webSearchOn();
  // this request may queue the web search; one queued before (recovery, tick) is reported as pending either way
  let wantWeb = webMissing && opts.web !== false;
  const webQueued = webMissing && !!queuedRow?.web;
  const osmRow = s ? await osmCached(s.code) : undefined;
  if (hits?.length) {
    // the OpenStreetMap list stays the fallback for when Google fails later
    if ((wantWeb || !osmRow) && !(await queue(wantWeb))) wantWeb = false;
    return { hotels: hits.map((h) => googleHotel(h, s!, night)), pending: false, attribution: 'google', ...links, web: webView(cachedWeb, wantWeb || webQueued) };
  }
  const osm = !s ? [] : osmRow ? osmRow.hotels.map((h) => osmHotel(h, s, night)) : undefined;
  const queued = !osm || wantWeb ? await queue(wantWeb) : true;
  if (!queued) wantWeb = false;
  const web = webView(cachedWeb, wantWeb || webQueued);
  return { hotels: osm ?? [], pending: !osm && queued, attribution: 'osm', ...links, web, ...(osmRow?.failed ? { lookupFailed: true } : {}) };
}
