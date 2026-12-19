import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
// RailKit answers only the station lookup. SMVB (newer than the 2016 list) is now bundled with the coordinates of its
// recorded answer; ZZRK is a made-up code in the same answer shape, for a station known only through RailKit.
vi.mock('./railkit', async () => {
  const smvb = (await import('./fixtures/railkit/india/stationbycode-smvb.json')).default;
  const answers: Record<string, unknown> = { SMVB: smvb.data, ZZRK: { code: 'ZZRK', name: 'TEST RAILKIT HALT', lat: 11.25, lon: 77.5 } };
  return { call: async (fn: string, args: string[]) => (fn === 'stationByCode' && answers[args[0]] ? { ok: true, at: 1, cached: false, data: answers[args[0]] } : null) };
});
import { store } from './testing/memdb';
import { queueHotels, stayFor } from './stay';
import { NEARBY_URL } from './places';
import { station } from './rail';

const KEY = 'fake-places-key-never-shown-2';
const NIGHT = Date.UTC(2026, 11, 18, 15, 0); // 20:30 IST, 18 Dec 2026
const place = (id: string, name: string, lat: number, lon: number, extra: Record<string, unknown> = {}) =>
  ({ id, displayName: { text: name }, location: { latitude: lat, longitude: lon }, ...extra });
// Made-up places in the documented Places API (New) shape, near Bengaluru City (SBC 12.9776, 77.5681).
const SBC_PLACES = [
  place('g-lodge', 'Test Lodge Majestic', 12.9800, 77.5700, { rating: 4.0, userRatingCount: 88, currentOpeningHours: { openNow: true } }),
  place('g-res', 'Test Residency', 12.9785, 77.5690, { rating: 3.6, userRatingCount: 912, priceLevel: 'PRICE_LEVEL_INEXPENSIVE', nationalPhoneNumber: '080 2222 0000', googleMapsUri: 'https://maps.google.com/?cid=42' }),
];
const osmRow = (code: string, hotels: any[]) => store.set(`HOTELS#${code}|LIST`, { pk: `HOTELS#${code}`, sk: 'LIST', hotels });
const OSM_SBC = [{ name: 'Test OSM Hotel', lat: 12.979, lon: 77.57, kind: 'hotel', distM: 230, walkMin: 3 }];

let urls: string[] = [];
const answer = (places: unknown[]) => ({ ok: true, status: 200, json: async () => ({ places }) });

describe('stay the night: any station in India', () => {
  const old = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    store.clear(); urls = []; delete process.env.GOOGLE_MAPS_KEY; delete process.env.SEARCH_API_KEY; delete process.env.WEB_SEARCH_ON;
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    globalThis.fetch = (async (url: string) => { urls.push(url); throw new Error('offline'); }) as any;
  });
  afterEach(() => {
    for (const c of log.mock.calls) expect(JSON.stringify(c)).not.toContain(KEY);
    globalThis.fetch = old; delete process.env.GOOGLE_MAPS_KEY; vi.restoreAllMocks();
  });

  it('no key: links that work for southern stations (Google Maps, Booking.com, MakeMyTrip for tonight), OpenStreetMap queued', async () => {
    const mas = await stayFor('MAS', NIGHT);
    expect(mas).toEqual({
      hotels: [], pending: true, attribution: 'osm',
      googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=hotels+near+MGR+Chennai+Central+railway+station',
      bookingUrl: 'https://www.booking.com/searchresults.html?ss=MGR+Chennai+Central+railway+station&checkin=2026-12-18&checkout=2026-12-19&group_adults=1',
      mmtUrl: 'https://www.makemytrip.com/hotels/hotel-listing/?checkin=12182026&checkout=12192026&searchText=MGR+Chennai+Central+railway+station',
      web: { results: [], pending: false, source: 'none' }, // no search key: no web results (websearch.test.ts)
    });
    expect(store.has('HOTELQ|MAS')).toBe(true);
    expect((await stayFor('MDU', NIGHT)).googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+MADURAI+Junction+railway+station');
    expect((await stayFor('SBC', NIGHT)).googleMapsUrl).toContain('query=hotels+near+KSR+Bengaluru+railway+station');
    expect(urls).toEqual([]); // no Google call without a key, and OpenStreetMap only in the background
  });

  it('OpenStreetMap items: maps search, walking directions from the station, booking for tonight, partner slots empty', async () => {
    osmRow('SBC', OSM_SBC);
    const r = await stayFor('SBC', NIGHT);
    expect(r.pending).toBe(false);
    expect(r.attribution).toBe('osm');
    const h = r.hotels[0];
    expect(h).toMatchObject({ name: 'Test OSM Hotel', source: 'osm', distM: 230, walkMin: 3, lat: 12.979, lon: 77.57 });
    expect(h.mapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=Test+OSM+Hotel+near+KSR+Bengaluru+railway+station');
    expect(h.directionsUrl).toBe('https://www.google.com/maps/dir/?api=1&origin=12.9776%2C77.5681&destination=12.979%2C77.57&travelmode=walking');
    expect(h.bookingUrl).toBe('https://www.booking.com/searchresults.html?ss=Test+OSM+Hotel%2C+Bengaluru&checkin=2026-12-18&checkout=2026-12-19&group_adults=1');
    expect(h.mmtUrl).toContain('checkin=12182026&checkout=12192026&searchText=Test+OSM+Hotel%2C+Bengaluru');
    expect(h).toHaveProperty('partnerId', null);
    expect(h).toHaveProperty('commissionPct', null);
    expect(h).toHaveProperty('bookUrl', null);
  });

  it('with a key: Google list, nearest first, Google Maps links, no coordinates (no Places content on our non-Google map)', async () => {
    process.env.GOOGLE_MAPS_KEY = KEY;
    globalThis.fetch = (async (url: string) => { urls.push(url); return answer(SBC_PLACES); }) as any;
    const r = await stayFor('SBC', NIGHT);
    expect(urls).toEqual([NEARBY_URL]);
    expect(r.attribution).toBe('google');
    expect(r.pending).toBe(false);
    expect(r.googleMapsUrl).toContain('hotels+near+KSR+Bengaluru');
    expect(r.hotels.map((h) => h.name)).toEqual(['Test Residency', 'Test Lodge Majestic']);
    const [a, b] = r.hotels;
    expect(a).toMatchObject({ source: 'google', rating: 3.6, ratingCount: 912, priceLevel: 1, phone: '080 2222 0000', mapsUrl: 'https://maps.google.com/?cid=42', partnerId: null, commissionPct: null, bookUrl: null });
    expect(a.walkMin).toBe(Math.max(2, Math.round(a.distM / 75)));
    expect(a).not.toHaveProperty('lat');
    expect(a).not.toHaveProperty('lon');
    expect(a.directionsUrl).toBe('https://www.google.com/maps/dir/?api=1&origin=12.9776%2C77.5681&destination=Test+Residency&destination_place_id=g-res&travelmode=walking');
    expect(a.bookingUrl).toContain('ss=Test+Residency%2C+Bengaluru&checkin=2026-12-18');
    expect(b).toMatchObject({ openNow: true, rating: 4 });
    expect(b.mapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=Test+Lodge+Majestic&query_place_id=g-lodge');
    expect(JSON.stringify(r)).not.toContain(KEY);
    // names and ratings are not stored (Google's terms); the OpenStreetMap fallback is still queued
    expect(JSON.stringify([...store.values()])).not.toMatch(/Test Residency|Test Lodge|ratingCount|"rating"/) // field names, not digits: a timestamp may contain 912;
    expect(store.has('HOTELQ|SBC')).toBe(true);
  });

  it('with a key: Google error, timeout or daily cap -> the OpenStreetMap list, labelled OpenStreetMap', async () => {
    process.env.GOOGLE_MAPS_KEY = KEY;
    osmRow('SBC', OSM_SBC);
    globalThis.fetch = (async (url: string) => { urls.push(url); return { ok: false, status: 500, json: async () => ({}) }; }) as any;
    let r = await stayFor('SBC', NIGHT);
    expect(urls).toEqual([NEARBY_URL]);
    expect(r).toMatchObject({ attribution: 'osm', pending: false });
    expect(r.hotels.map((h) => h.name)).toEqual(['Test OSM Hotel']);

    osmRow('MAS', [{ name: 'Test OSM Chennai', lat: 13.086, lon: 80.276, kind: 'guest_house', distM: 180, walkMin: 2 }]);
    globalThis.fetch = ((_: string, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as any;
    const t0 = Date.now();
    r = await stayFor('MAS', NIGHT, { budgetMs: 100 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r).toMatchObject({ attribution: 'osm', hotels: [{ name: 'Test OSM Chennai', source: 'osm' }] });

    const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    store.set(`GPLACES|D#${day}`, { pk: 'GPLACES', sk: `D#${day}`, n: 200 });
    osmRow('MDU', []);
    urls = [];
    globalThis.fetch = (async (url: string) => { urls.push(url); return answer(SBC_PLACES); }) as any;
    r = await stayFor('MDU', NIGHT);
    expect(urls).toEqual([]);
    expect(r).toMatchObject({ attribution: 'osm', hotels: [], pending: false });
    expect(r.googleMapsUrl).toContain('MADURAI+Junction'); // the links still work
  });

  it('a station only known through RailKit, a new one bundled from RailKit (SMVB) or learned before (DynamoDB row): links and Google list both work', async () => {
    expect(station('ZZRK')).toBeUndefined();
    const rk = await stayFor('ZZRK', NIGHT);
    expect(rk.googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+TEST+RAILKIT+HALT+railway+station');
    expect(store.has('HOTELQ|ZZRK')).toBe(true);

    expect(station('SMVB')).toMatchObject({ lat: 12.998794, lon: 77.64315 }); // RailKit's coordinates, bundled
    const noKey = await stayFor('SMVB', NIGHT);
    expect(noKey.googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+SMVT+Bengaluru+railway+station');
    expect(store.has('HOTELQ|SMVB')).toBe(true);

    process.env.GOOGLE_MAPS_KEY = KEY;
    globalThis.fetch = (async (url: string) => { urls.push(url); return answer([place('g-smvb', 'Test Stay Baiyappanahalli', 12.9995, 77.6440)]); }) as any;
    const r = await stayFor('SMVB', NIGHT);
    expect(r.attribution).toBe('google');
    expect(r.hotels[0].distM).toBeGreaterThan(50);
    expect(r.hotels[0].distM).toBeLessThan(150); // measured from SMVB's own coordinates
    expect(r.hotels[0].directionsUrl).toContain('origin=12.998794%2C77.64315');

    delete process.env.GOOGLE_MAPS_KEY;
    store.set('STATION#ZZLRN|META', { pk: 'STATION#ZZLRN', sk: 'META', code: 'ZZLRN', name: 'LEARNED HALT', lat: 10.5, lon: 76.2 });
    osmRow('ZZLRN', [{ name: 'Test Halt Lodge', lat: 10.501, lon: 76.2, kind: 'hotel', distM: 111, walkMin: 2 }]);
    const l = await stayFor('ZZLRN', NIGHT);
    expect(l.hotels[0].directionsUrl).toContain('origin=10.5%2C76.2');
    expect(l.googleMapsUrl).toContain('LEARNED+HALT+railway+station');
  });

  it('old codes and city names: CSTM is Mumbai CSMT (one cached list, one queue row); a station whose name lacks its city gets it', async () => {
    const old = await stayFor('CSTM', NIGHT);
    expect(old.googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+Mumbai+CSMT+railway+station');
    expect(store.has('HOTELQ|CSMT')).toBe(true);
    expect(store.has('HOTELQ|CSTM')).toBe(false);
    osmRow('CSMT', [{ name: 'Test CSMT Hotel', lat: 18.941, lon: 72.836, kind: 'hotel', distM: 150, walkMin: 2 }]);
    const r = await stayFor('CSTM', NIGHT);
    expect(r).toMatchObject({ pending: false, hotels: [{ name: 'Test CSMT Hotel', source: 'osm' }] });
    expect(r.hotels[0].bookingUrl).toContain('ss=Test+CSMT+Hotel%2C+Mumbai&');
    expect((await stayFor('NZM', NIGHT)).googleMapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=hotels+near+Hazrat+Nizamuddin+railway+station%2C+Delhi');
    expect((await stayFor('HBJ', NIGHT)).bookingUrl).toContain('ss=Rani+Kamlapati+railway+station%2C+Bhopal&');
    expect(store.has('HOTELQ|RKMP')).toBe(true);
  });

  it('unknown station code: links only, nothing queued, no crash', async () => {
    const r = await stayFor('QQQQQ', NIGHT);
    expect(r).toMatchObject({ hotels: [], pending: false, attribution: 'osm' });
    expect(r.googleMapsUrl).toContain('QQQQQ');
    expect(store.has('HOTELQ|QQQQQ')).toBe(false);
  });

  it('mayQueue (GET /hotels/:code): asked only before a new station is queued; refused -> nothing queued, nothing pending', async () => {
    process.env.WEB_SEARCH_ON = '1';
    let asked = 0, allow = false;
    const mayQueue = async () => { asked++; return allow; };
    const no = await stayFor('MDU', NIGHT, { mayQueue });
    expect(asked).toBe(1);
    expect(store.has('HOTELQ|MDU')).toBe(false);
    expect(no).toMatchObject({ hotels: [], pending: false, web: { results: [], pending: false, source: 'none' } });
    allow = true;
    const yes = await stayFor('MDU', NIGHT, { mayQueue });
    expect(asked).toBe(2);
    expect(store.get('HOTELQ|MDU')).toMatchObject({ web: true });
    expect(yes).toMatchObject({ pending: true, web: { pending: true } });
    // polling a station already queued is not asked again
    allow = false;
    expect(await stayFor('MDU', NIGHT, { mayQueue })).toMatchObject({ pending: true, web: { pending: true } });
    expect(asked).toBe(2);
  });

  it('queue: Google place IDs are prefetched only for stations where a connection is no longer green, and only with a key', async () => {
    osmRow('MAS', OSM_SBC);
    await queueHotels('MAS', { google: true });
    expect(store.has('HOTELQ|MAS')).toBe(false); // no key, OpenStreetMap cached: nothing to do
    process.env.GOOGLE_MAPS_KEY = KEY;
    await queueHotels('MAS');
    expect(store.has('HOTELQ|MAS')).toBe(false); // trip creation alone does not spend Google calls
    await queueHotels('MAS', { google: true });
    expect(store.get('HOTELQ|MAS').google).toBe(true);
    // the tick function has no key (it never calls Places); the stack tells it Google is on
    store.delete('HOTELQ|MAS'); delete process.env.GOOGLE_MAPS_KEY; process.env.GOOGLE_PLACES_ON = '1';
    try { await queueHotels('MAS', { google: true }); } finally { delete process.env.GOOGLE_PLACES_ON; }
    expect(store.get('HOTELQ|MAS').google).toBe(true);
  });
});
