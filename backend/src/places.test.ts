import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
import { LIVE_BUDGET_MS, LIVE_FIELDS, NEARBY_URL, placesNow, prefetchPlaceIds, stationCity, stationLabel, stationQuery, TEXT_URL, toHits } from './places';
import { station } from './rail';

// Made-up places in the documented Places API (New) response shape (no key in CI, so no recorded responses).
const KEY = 'fake-places-key-never-logged-1';
const MAS = { code: 'MAS', name: 'MGR Chennai Central (Chennai Central)', lat: 13.0848, lon: 80.2749 };
const place = (id: string, name: string, lat: number, lon: number, extra: Record<string, unknown> = {}) =>
  ({ id, displayName: { text: name, languageCode: 'en' }, location: { latitude: lat, longitude: lon }, ...extra });
const NEARBY = [
  place('p-mid', 'Test Lodge Mid', 13.0890, 80.2790, { rating: 3.9, userRatingCount: 210, priceLevel: 'PRICE_LEVEL_INEXPENSIVE' }),
  place('p-near-low', 'Test Hotel Near Low', 13.0860, 80.2760, { rating: 3.1, userRatingCount: 40 }),
  place('p-near-high', 'Test Hotel Near High', 13.0860, 80.2760, {
    rating: 4.4, userRatingCount: 1532, priceLevel: 'PRICE_LEVEL_MODERATE', currentOpeningHours: { openNow: true },
    nationalPhoneNumber: '044 2535 0000', googleMapsUri: 'https://maps.google.com/?cid=123',
  }),
  { id: 'p-noname', location: { latitude: 13.085, longitude: 80.275 } },
  place('p-badlink', 'Test Inn', 13.0870, 80.2770, { googleMapsUri: 'javascript:alert(1)' }),
];

type Call = { url: string; headers: Record<string, string>; body: any };
let calls: Call[] = [];
const answer = (places: unknown[] | undefined, status = 200) => ({ ok: status < 400, status, json: async () => (places ? { places } : {}) });
const mockFetch = (reply: (url: string, n: number) => any) => {
  globalThis.fetch = (async (url: string, init: any) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return reply(url, calls.length); }) as any;
};

describe('Google Places hotels', () => {
  const old = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { store.clear(); calls = []; process.env.GOOGLE_MAPS_KEY = KEY; delete process.env.GOOGLE_PLACES_DAILY_CAP; log = vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => {
    // the key is never in a log line, and never stored
    for (const c of log.mock.calls) expect(JSON.stringify(c)).not.toContain(KEY);
    expect(JSON.stringify([...store.values()])).not.toContain(KEY);
    globalThis.fetch = old; delete process.env.GOOGLE_MAPS_KEY; vi.restoreAllMocks();
  });

  it('nearby search: the documented request, fields mapped, nearest first then best rated, nothing but place IDs stored', async () => {
    mockFetch(() => answer(NEARBY));
    const hits = (await placesNow(MAS))!;
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.url).toBe(NEARBY_URL);
    expect(c.headers['X-Goog-Api-Key']).toBe(KEY);
    expect(c.headers['X-Goog-FieldMask']).toBe(LIVE_FIELDS);
    for (const f of ['places.id', 'places.displayName', 'places.location', 'places.rating', 'places.userRatingCount', 'places.priceLevel', 'places.currentOpeningHours.openNow', 'places.nationalPhoneNumber', 'places.googleMapsUri'])
      expect(LIVE_FIELDS.split(',')).toContain(f);
    expect(c.body).toEqual({ includedTypes: ['hotel', 'lodging'], maxResultCount: 10, rankPreference: 'DISTANCE', locationRestriction: { circle: { center: { latitude: 13.0848, longitude: 80.2749 }, radius: 1500 } } });
    expect(hits.map((h) => h.name)).toEqual(['Test Hotel Near High', 'Test Hotel Near Low', 'Test Inn', 'Test Lodge Mid']);
    expect(hits[0]).toEqual({ placeId: 'p-near-high', name: 'Test Hotel Near High', distM: hits[0].distM, rating: 4.4, ratingCount: 1532, priceLevel: 2, openNow: true, phone: '044 2535 0000', mapsUri: 'https://maps.google.com/?cid=123' });
    expect(hits[0].distM).toBeGreaterThan(150);
    expect(hits[0].distM).toBeLessThan(200);
    expect(hits.find((h) => h.name === 'Test Lodge Mid')).toMatchObject({ priceLevel: 1, ratingCount: 210 });
    expect(hits.find((h) => h.name === 'Test Inn')!.mapsUri).toBeUndefined(); // only https links reach the app
    // Google's terms: place IDs may be stored, names and ratings may not
    const saved = store.get('GPLACES#MAS|IDS');
    expect(saved).toMatchObject({ ids: ['p-near-high', 'p-near-low', 'p-badlink', 'p-mid'], via: 'nearby' });
    expect(JSON.stringify([...store.values()])).not.toMatch(/Test Hotel|4\.4|2535/);
    expect(log.mock.calls[0][0]).toMatch(/^places MAS nearby 200 5 \d+ms$/);
  });

  it('nothing nearby: Text Search with a location bias, far answers dropped; the next lookup goes straight to Text Search', async () => {
    mockFetch((url) => (url === NEARBY_URL ? answer([]) : answer([place('t1', 'Test Text Hotel', 13.095, 80.28), place('far', 'Test Far Hotel', 13.2, 80.3)])));
    const hits = (await placesNow(MAS))!;
    expect(calls.map((c) => c.url)).toEqual([NEARBY_URL, TEXT_URL]);
    expect(calls[1].body).toEqual({ textQuery: 'hotels and lodges near MGR Chennai Central railway station', pageSize: 10, locationBias: { circle: { center: { latitude: 13.0848, longitude: 80.2749 }, radius: 1500 } } });
    expect(hits.map((h) => h.name)).toEqual(['Test Text Hotel']);
    calls = [];
    await placesNow(MAS);
    expect(calls.map((c) => c.url)).toEqual([TEXT_URL]);
  });

  it('daily cap: 200 calls a day (atomic counter), then no call at all', async () => {
    mockFetch(() => answer(NEARBY));
    const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    store.set(`GPLACES|D#${day}`, { pk: 'GPLACES', sk: `D#${day}`, n: 199 });
    expect(await placesNow(MAS)).toBeDefined();
    expect(store.get(`GPLACES|D#${day}`).n).toBe(200);
    calls = [];
    expect(await placesNow({ ...MAS, code: 'SBC' })).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(log.mock.calls.at(-1)![0]).toBe('places SBC nearby cap');
  });

  it('Google error or timeout: undefined (the caller shows OpenStreetMap), and no retry for that station for a while', async () => {
    mockFetch(() => ({ ok: false, status: 403, json: async () => ({ error: { message: 'API key not valid' } }) }));
    expect(await placesNow(MAS)).toBeUndefined();
    expect(log.mock.calls[0][0]).toMatch(/^places MAS nearby 403 0 \d+ms$/);
    calls = [];
    expect(await placesNow(MAS)).toBeUndefined();
    expect(calls).toHaveLength(0); // marked failed for 10 minutes; the app polls every 5 s
    // a timeout: the request is abandoned at the budget
    globalThis.fetch = ((_: string, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as any;
    const t0 = Date.now();
    expect(await placesNow({ ...MAS, code: 'MSB' }, 80)).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(log.mock.calls.at(-1)![0]).toMatch(/^places MSB nearby timeout 0/);
    expect(LIVE_BUDGET_MS).toBe(4000);
  });

  it('no key: never calls Google', async () => {
    delete process.env.GOOGLE_MAPS_KEY;
    mockFetch(() => answer(NEARBY));
    expect(await placesNow(MAS)).toBeUndefined();
    await prefetchPlaceIds(MAS);
    expect(calls).toHaveLength(0);
  });

  it('prefetch stores place IDs only (field mask without names), once', async () => {
    mockFetch(() => answer(NEARBY.map((p: any) => ({ id: p.id, location: p.location }))));
    await prefetchPlaceIds(MAS);
    await prefetchPlaceIds(MAS);
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['X-Goog-FieldMask']).toBe('places.id,places.location');
    expect(store.get('GPLACES#MAS|IDS')).toMatchObject({ ids: ['p-noname', 'p-near-low', 'p-near-high', 'p-badlink', 'p-mid'], via: 'nearby' });
  });

  it('Google has no hotels here: remembered, so the stay screen skips Google for this station', async () => {
    mockFetch(() => answer([]));
    expect(await placesNow(MAS)).toBeUndefined();
    expect(calls.length).toBe(2);
    expect(store.get('GPLACES#MAS|IDS')).toMatchObject({ ids: [], via: 'none' });
    calls = [];
    expect(await placesNow(MAS)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('search text: current station names without the bracketed old name, plus the city when the name does not say it', () => {
    const q = (code: string) => stationQuery(station(code)!);
    expect(q('MAS')).toBe('MGR Chennai Central railway station');
    expect(q('SBC')).toBe('KSR Bengaluru railway station');
    expect(q('MDU')).toBe('MADURAI Junction railway station');
    expect(q('NZM')).toBe('Hazrat Nizamuddin railway station, Delhi');
    expect(q('YPR')).toBe('Yesvantpur Junction railway station, Bengaluru');
    expect(q('KYQ')).toBe('KAMAKHYA railway station, Guwahati');
    expect(q('RKMP')).toBe('Rani Kamlapati railway station, Bhopal');
    expect(q('HBJ')).toBe('Rani Kamlapati railway station, Bhopal'); // old code
    expect(q('CSTM')).toBe('Mumbai CSMT railway station');
    expect(q('MAO')).toBe('Madgaon Junction railway station, Goa'); // Goa: a region, not one city for changes
    expect(q('ERS')).toBe('Ernakulam Junction railway station'); // 'ernakulam' is one of Kochi's names
    expect(q('DBG')).toBe('DARBHANGA Junction railway station'); // not in a city group
    expect(stationQuery({ code: 'ZZLRN', name: 'LEARNED HALT' })).toBe('LEARNED HALT railway station');
    expect(stationCity('ANVT')).toBe('Delhi');
    expect(stationCity('DBG')).toBeUndefined();
    expect(stationLabel('(odd)')).toBe('(odd)'); // never empty
  });

  it('toHits drops places without a name or a location', () => {
    expect(toHits(MAS, [{ id: 'x' }, { id: 'y', displayName: { text: 'A' } }, null], 1500)).toEqual([]);
  });
});
