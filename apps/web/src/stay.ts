/**
 * Pure helpers for "Stay the night" and the station picker: no React, no fetch, so they are unit tested.
 * Every field from the server is optional here, so the screen works with older and newer servers alike.
 */
import type { Hotel, HotelsResponse, Station, Stay, WebResult, WebRooms } from './api';
import { istYmd, pretty, rupees } from './flow';
import type { Lang } from './i18n';

const DAY = 86_400_000;

/** Only web links (http/https) leave the app: a search result must never become a javascript: or data: link. */
export function safeUrl(u: unknown, httpsOnly = false): string | undefined {
  if (typeof u !== 'string' || !u) return undefined;
  try {
    const x = new URL(u);
    if (x.protocol === 'https:' || (!httpsOnly && x.protocol === 'http:')) return x.href;
  } catch { /* not a URL */ }
  return undefined;
}

/** 'MADURAI JN' -> 'Madurai Junction railway station' (what Google Maps and the booking sites read best). */
export const stationQuery = (name: string) => `${pretty(name).replace(/\bJN\b\.?/gi, 'Junction').trim()} railway station`;

/** Booking.com and MakeMyTrip searches for one night from `night` (dates in India). */
export function bookingLinks(text: string, night: number) {
  const ci = istYmd(night), co = istYmd(night + DAY);
  const mmt = (ymd: string) => ymd.slice(5, 7) + ymd.slice(8, 10) + ymd.slice(0, 4); // MMDDYYYY
  const q = (p: Record<string, string>) => new URLSearchParams(p).toString();
  return {
    bookingUrl: `https://www.booking.com/searchresults.html?${q({ ss: text, checkin: ci, checkout: co, group_adults: '1' })}`,
    mmtUrl: `https://www.makemytrip.com/hotels/hotel-listing/?${q({ checkin: mmt(ci), checkout: mmt(co), searchText: text })}`,
  };
}

/**
 * The three station buttons that always work, no key needed: the server's links when it sends them, else built here
 * from the station name (older servers), so the buttons are there for every station in India.
 */
export function stationLinks(stay: Stay | undefined, stationName: string, night: number) {
  const place = stationQuery(stationName);
  const own = bookingLinks(place, night);
  return {
    googleMapsUrl: safeUrl(stay?.googleMapsUrl) ?? `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: `hotels near ${place}` })}`,
    bookingUrl: safeUrl(stay?.bookingUrl) ?? own.bookingUrl,
    mmtUrl: safeUrl(stay?.mmtUrl) ?? own.mmtUrl,
  };
}

/**
 * Price line of a web result: 'from ₹684 / night' when the site showed a rupee price per night, 'from ₹684' when it did
 * not say per what (night: false), else null ('See price on site'). Older servers send no `night`: per night.
 */
export function priceLine(price: WebResult['price'] | undefined, lang: Lang = 'en'): string | null {
  const n = Number(price?.amount);
  if (!price || !Number.isFinite(n) || n <= 0 || n > 10_00_000) return null;
  // the server sends rupees only; a text naming another currency is dropped rather than shown as rupees
  if (/\$|€|£|\bUSD\b|\bEUR\b|\bBRL\b|R\$/i.test(price.text ?? '')) return null;
  const night = price.night !== false;
  return lang === 'hi' ? `${rupees(n)} से${night ? ' / रात' : ''}` : `from ${rupees(n)}${night ? ' / night' : ''}`;
}

/** 'www.makemytrip.com' -> 'makemytrip.com' */
export function domainOf(r: Pick<WebResult, 'domain' | 'url'>): string {
  const d = (r.domain || (() => { try { return new URL(r.url).hostname; } catch { return ''; } })()).toLowerCase();
  return d.replace(/^(www\d?|m)\./, '');
}

const AVATAR = ['#1667F2', '#0E7A6B', '#7A4BD1', '#B4530F', '#0F6FA8', '#A3365E', '#3E6B12', '#5B5F97'];
/** A letter avatar for a site with no icon (or one that fails to load): 'oyorooms.com' -> O, a steady colour per site. */
export function letterAvatar(domain: string): { letter: string; color: string } {
  const d = domain.toLowerCase().replace(/^(www\d?|m)\./, '');
  const letter = (d.match(/[a-z0-9]/)?.[0] ?? '?').toUpperCase();
  let h = 0;
  for (const c of d) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return { letter, color: AVATAR[h % AVATAR.length] };
}

/** Web results the screen may show: a web link, a title, and an icon only over https. */
export function webResults(web: WebRooms | undefined): WebResult[] {
  if (!web || !Array.isArray(web.results)) return [];
  return web.results.flatMap((r) => {
    const url = safeUrl(r?.url);
    if (!url || !r.title) return [];
    return [{ ...r, url, domain: domainOf({ domain: r.domain, url }), iconUrl: safeUrl(r.iconUrl, true), snippet: String(r.snippet ?? '') }];
  });
}

/**
 * Pins for our map: OpenStreetMap hotels with a position only. Google's terms forbid showing Places items on a
 * non-Google map, so Google hotels never get a pin. The label is the hotel's number in the list.
 */
export function mapPins(hotels: Hotel[] | undefined): { lat: number; lon: number; label: string; href?: string }[] {
  return (hotels ?? []).flatMap((h, i) =>
    h.source !== 'google' && Number.isFinite(h.lat) && Number.isFinite(h.lon) ? [{ lat: h.lat!, lon: h.lon!, label: String(i + 1), href: safeUrl(h.directionsUrl) ?? safeUrl(h.bookingUrl) }] : []);
}

/** Who the hotel list comes from: Google when the server says so (or the items do), else OpenStreetMap. */
export const attributionOf = (stay: Stay | undefined): 'google' | 'osm' =>
  stay?.attribution ?? (stay?.hotels?.some((h) => h.source === 'google') ? 'google' : 'osm');

/** '450 m' / '1.2 km' */
export const distText = (m: number, lang: Lang = 'en') =>
  m < 1000 ? `${Math.round(m / 10) * 10} ${lang === 'hi' ? 'मी' : 'm'}` : `${(m / 1000).toFixed(1)} ${lang === 'hi' ? 'किमी' : 'km'}`;

/** The links of one hotel card: Call (tel:), Directions (walking, from the station), Book (a partner link later, else Booking.com). */
export function hotelLinks(h: Hotel) {
  const tel = typeof h.phone === 'string' ? h.phone.replace(/[^\d+]/g, '') : '';
  const pos = Number.isFinite(h.lat) && Number.isFinite(h.lon) ? `${h.lat},${h.lon}` : '';
  return {
    call: tel.replace(/\D/g, '').length >= 6 ? `tel:${tel}` : undefined,
    directions: safeUrl(h.directionsUrl) ?? (pos ? `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination: pos, travelmode: 'walking' })}` : safeUrl(h.mapsUrl)),
    book: safeUrl(h.bookUrl ?? undefined) ?? safeUrl(h.bookingUrl),
    mmt: safeUrl(h.mmtUrl),
  };
}

/**
 * A hotels poll answer folded into the stay (fields the server did not send stay as they were). Polls never ask Google
 * (google=0), so a Google list already shown stays, with its attribution, while the rooms online arrive.
 */
export function mergeHotels(stay: Stay, h: HotelsResponse): Stay {
  const keepGoogle = attributionOf(stay) === 'google' && !!stay.hotels?.length && h.attribution !== 'google';
  if (keepGoogle) return { ...stay, hotelsPending: false, ...(h.web ? { web: h.web } : {}) };
  return {
    ...stay,
    hotels: Array.isArray(h.hotels) && (h.hotels.length || !h.pending) ? h.hotels : stay.hotels,
    hotelsPending: !!h.pending,
    lookupFailed: !!h.lookupFailed,
    ...(h.attribution ? { attribution: h.attribution } : {}),
    ...(h.googleMapsUrl ? { googleMapsUrl: h.googleMapsUrl } : {}),
    ...(h.bookingUrl ? { bookingUrl: h.bookingUrl } : {}),
    ...(h.mmtUrl ? { mmtUrl: h.mmtUrl } : {}),
    ...(h.web ? { web: h.web } : {}),
  };
}

/** Ask the server again while the hotel list or the web search is still being looked up. */
export const stayPending = (stay: Stay | undefined) => !!stay && (!!stay.hotelsPending || !!stay.web?.pending);

/**
 * How a picked or suggested station reads: 'KSR Bengaluru · SBC'. The city is added when the name does not say it
 * ('Yesvantpur JN · YPR', city Bengaluru -> the list shows 'Bengaluru' under it).
 */
export function pickerLabel(s: Station): { name: string; city?: string } {
  const name = pretty(s.name, s.code);
  const city = s.city?.trim();
  return city && !name.toLowerCase().includes(city.toLowerCase()) ? { name, city } : { name };
}

/** Google's price level (1 cheap .. 4 very expensive) as an approximate rupee range per night; never shown as exact. */
const LEVEL_RANGE: Record<number, [number, number?]> = { 1: [800, 1500], 2: [1500, 3000], 3: [3000, 6000], 4: [6000] };
export function priceLevelText(level: number | undefined, lang: Lang = 'en'): string | null {
  const r = typeof level === 'number' ? LEVEL_RANGE[Math.round(level)] : undefined;
  if (!r) return null;
  const range = r[1] ? `${rupees(r[0])}–${rupees(r[1]).slice(1)}` : `${rupees(r[0])}+`;
  return lang === 'hi' ? `लगभग ${range} / रात` : `approx. ${range} / night`;
}

/** Seat status colour: available green, RAC / waitlist amber, regret / not available red, anything else grey. */
export function seatTone(s: string | undefined): 'ok' | 'wait' | 'none' | 'unknown' {
  if (!s) return 'unknown';
  const x = s.toUpperCase();
  if (/REGRET|NOT\s*AVAILABLE|NO\s*SEAT|DEPARTED|CANCEL|TRAIN\s*CANCELLED|NOSEAT/.test(x)) return 'none';
  if (/RAC|WL\b|WL\s*\d|WAIT|RLWL|PQWL|GNWL|TQWL/.test(x)) return 'wait';
  if (/AVAILABLE|AVL|FEW\s*LEFT|CURR_AVBL|^\d+$/.test(x)) return 'ok';
  return 'unknown';
}
