import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
import tavilyChennai from './fixtures/tavily/chennai-central.json';
import serperMadurai from './fixtures/serper/synthetic-madurai.json';
import {
  BOOKING_DOMAINS, brandOf, cleanTitle, parsePrice, prefetchWeb, priceOf, roomsQuery, searchRooms, SERPER_URL, shapeResults, TAVILY_URL, webCached,
} from './websearch';
import { queueHotels, stayFor } from './stay';
import { fetchQueuedHotels, PHOTON } from './handlers/hotels';
import { station } from './rail';

// Plainly fake key: the tests check it never reaches a log line or the database.
const KEY = 'fake-search-key-never-logged-3';
const NIGHT = Date.UTC(2026, 11, 18, 15, 0);
const MAS = station('MAS')!;
const MDU = station('MDU')!;
const day = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

type Seen = { url: string; headers: Record<string, string>; body: any };
let seen: Seen[] = [];
const reply = (json: unknown, status = 200) => ({ ok: status < 400, status, json: async () => json });
const mockFetch = (answer: (url: string, body: any, n: number) => any) => {
  globalThis.fetch = (async (url: string, init: any) => {
    const body = init?.body && String(init.body).startsWith('{') ? JSON.parse(init.body) : init?.body;
    seen.push({ url, headers: init?.headers ?? {}, body });
    return answer(url, body, seen.length);
  }) as any;
};
const searches = () => seen.filter((s) => s.url === TAVILY_URL || s.url === SERPER_URL);

describe('web search for rooms near a station', () => {
  const old = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    store.clear(); seen = [];
    for (const k of ['SEARCH_API_KEY', 'SEARCH_PROVIDER', 'WEB_SEARCH_ON', 'SEARCH_DAILY_CAP', 'SEARCH_MONTHLY_CAP', 'GOOGLE_MAPS_KEY']) delete process.env[k];
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockFetch(() => { throw new Error('offline'); });
  });
  afterEach(() => {
    // the key is never logged and never stored
    for (const c of log.mock.calls) expect(JSON.stringify(c)).not.toContain(KEY);
    expect(JSON.stringify([...store.values()])).not.toContain(KEY);
    globalThis.fetch = old;
    for (const k of ['SEARCH_API_KEY', 'SEARCH_PROVIDER', 'WEB_SEARCH_ON']) delete process.env[k];
    vi.restoreAllMocks();
  });

  it('real Tavily answer (Chennai Central): social media and blogs dropped, booking sites first, rupee prices only, titles and icons', () => {
    const r = shapeResults(tavilyChennai.results);
    expect(r.map((x) => x.domain)).toEqual(['momondo.in', 'oyorooms.com', 'thetophotels.com', 'google.com.ng']);
    expect(r.some((x) => /instagram|toptenatlas|uparhotels/.test(x.url))).toBe(false); // 2 Instagram pages, 2 blogs
    const [momondo, oyo, top, google] = r;
    expect(oyo).toMatchObject({
      url: 'https://www.oyorooms.com/hotels-near-chennai-central-railway-station-chennai',
      iconUrl: 'https://www.oyorooms.com/favicon.ico',
      price: { amount: 684, text: 'from ₹684 (as shown on the site)', night: false }, // "Starting @ ₹684" in the title: not said per night
    });
    expect(momondo.price).toEqual({ amount: 2455, text: 'from ₹2,455 (as shown on the site)', night: false }); // "from ₹ 2,455"
    expect(momondo.title).toBe('The Greens - Near Chennai Central Railway Station in Chennai, India from ₹ 2,455: Deals, Reviews, Photos');
    expect(top.title).toBe('Top Hotels near Chennai Central Railway Station in Chennai — Special offers 2026');
    // "From R$ 103 /night" (Brazilian reals) comes first and is skipped; the page's own "Prices start around ₹1500 per night" is used
    expect(top.price).toEqual({ amount: 1500, text: 'from ₹1,500 / night (as shown on the site)', night: true });
    expect(google.title).toBe('OYO Flagship White Inn');
    expect(google.price).toBeUndefined(); // "R$132 /night"
    expect(google.iconUrl).toBe('https://www.gstatic.com/travel-trips-fe/travel_logo_32.png');
    expect(google.snippet).toMatch(/^rating 0\.1 km away Holiday rentals nearby 29 Dec 2026/); // "R$132 /night" left out
    expect(r.map((x) => x.snippet).join(' ')).not.toMatch(/R\$/);
    for (const x of r) {
      expect(x.snippet.length).toBeLessThanOrEqual(221);
      expect(x.snippet).not.toMatch(/^#|\n/);
      expect(Object.keys(x).sort()).toEqual(expect.arrayContaining(['title', 'url', 'domain', 'snippet']));
    }
  });

  it('blogs only fill a short list; at most 8 cards; one card per link; only http(s) links and https icons', () => {
    const blog = (n: number) => ({ title: `Best stays ${n}`, url: `https://example${n}.in/blog/stays`, content: 'Rooms from ₹900' });
    const few = shapeResults([blog(1), { title: 'Test Lodge - Booking.com', url: 'https://www.booking.com/hotel/in/t.html', content: '' }, blog(2)]);
    expect(few.map((x) => x.domain)).toEqual(['booking.com', 'example1.in', 'example2.in']);
    expect(few[0].title).toBe('Test Lodge');
    const many = shapeResults(Array.from({ length: 12 }, (_, i) => ({ title: `Hotel ${i}`, url: `https://www.site${i % 6}.in/h/${i}`, content: '' })));
    expect(many).toHaveLength(8);
    const odd = shapeResults([
      { title: 'A', url: 'javascript:alert(1)' }, { title: 'B', url: 'https://www.agoda.com/b', favicon: 'http://insecure.example/icon.ico' },
      { title: 'B again', url: 'https://www.agoda.com/b' }, { title: 'Reel', url: 'https://in.pinterest.com/pin/1' }, { title: 'Post', url: 'https://x.com/a/status/1' },
    ]);
    expect(odd).toEqual([{ title: 'B', url: 'https://www.agoda.com/b', domain: 'agoda.com', snippet: '' }]);
  });

  it('live review (19 Dec): at most 2 cards per site, no train-ticket pages, entities decoded, booking-page clutter gone', () => {
    const oyo = (n: number, extra = '') => ({ title: `OYO ${n} Hotel near Lucknow Station`, url: `https://www.oyorooms.com/h/${n}`, content: extra });
    const r = shapeResults([
      oyo(1, 'Near me Wed, 16 Dec – Thu, 17 Dec 1 Room, 1 Guest Search en 0124-6201611 Call us to Book now Login / Signup india &gt; lucknow Hotels &gt; Hotels near Charbagh. Rooms from ₹999.'),
      oyo(2, 'Sun, 20 Sep–Mon, 21 Sep 1 Room, 1 Guest Couple friendly rooms &amp; free Wi-Fi'), oyo(3), oyo(4), oyo(5),
      { title: 'Kanpur Central to Lucknow Ne Trains | Check Train Time Table, Fare, Seat Availability', url: 'https://www.yatra.com/indian-railways/kanpur-central-cnb-to-lucknow-ne-ljn-train-tickets', content: '' },
      { title: 'Lucknow to Kanpur train tickets', url: 'https://www.makemytrip.com/railways/lucknow-to-kanpur-train-tickets.html', content: '' },
      { title: 'Hotels near Lucknow Railway Station', url: 'https://www.makemytrip.com/hotels/hotels-near-lucknow-railway-station.html', content: '' },
      { title: 'Hotel Gomti &amp; Lodge', url: 'https://www.goibibo.com/hotels/gomti', content: '' },
    ]);
    expect(r.map((x) => x.domain)).toEqual(['oyorooms.com', 'oyorooms.com', 'makemytrip.com', 'goibibo.com']);
    expect(r.some((x) => /yatra|train-tickets/.test(x.url))).toBe(false);
    expect(r[3].title).toBe('Hotel Gomti & Lodge');
    expect(r[0].snippet).toBe('india lucknow Hotels Hotels near Charbagh. Rooms from ₹999.');
    expect(r[1].snippet).toBe('Couple friendly rooms & free Wi-Fi');
    expect(r[0].price?.amount).toBe(999);
    // only one site answered: its third card comes back so the list still has 3
    expect(shapeResults([oyo(1), oyo(2), oyo(3), oyo(4)]).map((x) => x.url)).toEqual(['https://www.oyorooms.com/h/1', 'https://www.oyorooms.com/h/2', 'https://www.oyorooms.com/h/3']);
  });

  it('rupee prices only, as shown: ₹, Rs., INR; not R$, $, €, taxes, discounts, or amounts outside 200..50,000', () => {
    expect(parsePrice('Starting @ ₹684')).toBe(684);
    expect(parsePrice('₹684')).toBe(684);
    expect(parsePrice('Rooms Rs. 1,332 per night')).toBe(1332);
    expect(parsePrice('INR 2,499 onwards')).toBe(2499);
    expect(parsePrice('Rs 1,00,000')).toBeUndefined();
    expect(parsePrice('₹684, near the station')).toBe(684);
    expect(parsePrice('R$132 /night')).toBeUndefined();
    expect(parsePrice('From R$ 103 /night')).toBeUndefined();
    expect(parsePrice('$45 a night, €40')).toBeUndefined();
    expect(parsePrice('₹150 dorm bed')).toBeUndefined();
    expect(parsePrice('₹75,000 suite')).toBeUndefined();
    expect(parsePrice('WIZARD MEMBER ₹1332 ₹7889 80% off + ₹215 taxes & fees')).toBe(1332);
    expect(parsePrice('+ ₹215 taxes')).toBeUndefined();
    expect(parsePrice('Save ₹500 today')).toBeUndefined();
    expect(parsePrice('Upto ₹1,000 cashback')).toBeUndefined();
    expect(parsePrice('Hotels near the station')).toBeUndefined();
  });

  it('amounts that are not a nightly room price are never shown as one (review, 19 Dec)', () => {
    expect(parsePrice('Best hotels under ₹1,000 near Chennai Central')).toBeUndefined(); // a bound, not a price
    expect(parsePrice('Budget rooms below Rs 1500')).toBeUndefined();
    expect(parsePrice('Rooms less than ₹2,000 a night')).toBeUndefined();
    expect(parsePrice('PG near station rent ₹4,500 per month')).toBeUndefined();
    expect(parsePrice('Hostel beds ₹6,000/month')).toBeUndefined();
    expect(parsePrice('Flights Chennai to Bengaluru from ₹2,199')).toBeUndefined();
    expect(parsePrice('Book train tickets from Rs. 450 and hotels')).toBeUndefined();
    expect(parsePrice('Taxes ₹ 250 extra')).toBeUndefined();
    expect(parsePrice('₹800 per hour')).toBeUndefined();
    expect(parsePrice('Rs. 700 per person')).toBeUndefined();
    expect(parsePrice('GST: ₹ 360')).toBeUndefined();
    // a room price next to one of those is still found; a nightly one is preferred to a plain amount
    expect(parsePrice('Flights from ₹2,199. Hotels near MGR Chennai Central from ₹899 per night')).toBe(899);
    expect(parsePrice('Hotels under ₹1,000: Test Lodge starting @ ₹650')).toBe(650);
    expect(parsePrice('Deluxe room ₹2,400 (was ₹3,000). Standard rooms from ₹1,250')).toBe(1250);
    expect(parsePrice('Test Residency ₹1,180')).toBe(1180); // a plain amount when nothing says otherwise
    // through the cards: a booking site's flight offer is no room price
    const [card] = shapeResults([{ title: 'Hotels near Chennai Central - Booking.com', url: 'https://www.booking.com/city/in/chennai.html', content: 'Flights Chennai to Bengaluru from ₹2,199. Hotels near the station with free cancellation.' }]);
    expect(card.price).toBeUndefined();
    // "/ night" only when the site says so
    expect(priceOf('Rooms Rs. 1,332 per night')).toEqual({ amount: 1332, night: true });
    expect(priceOf('₹999/night')).toEqual({ amount: 999, night: true });
    expect(priceOf('Price per night from ₹1,100')).toEqual({ amount: 1100, night: true });
    expect(priceOf('Starting @ ₹684')).toEqual({ amount: 684, night: false });
  });

  it('title clean-up drops a trailing site name only', () => {
    expect(cleanTitle('Hotel Test Inn - Booking.com', 'booking.com')).toBe('Hotel Test Inn');
    expect(cleanTitle('Hotels near Madurai Junction | MakeMyTrip', 'makemytrip.com')).toBe('Hotels near Madurai Junction');
    expect(cleanTitle('Test Stay - Chennai | Hotels.com', 'in.hotels.com')).toBe('Test Stay - Chennai');
    expect(cleanTitle('Hotel Chennai - Near Central', 'oyorooms.com')).toBe('Hotel Chennai - Near Central');
    expect(brandOf('google.com.ng')).toBe('google');
    expect(brandOf('airbnb.co.in')).toBe('airbnb');
  });

  it('query: current station name, "railway station", and the city when the name does not say it', () => {
    expect(roomsQuery({ code: 'MAS', name: 'CHENNAI CENTRAL' })).toBe('hotels near CHENNAI CENTRAL railway station');
    expect(roomsQuery({ code: 'MDU', name: 'MADURAI JN' })).toBe('hotels near MADURAI Junction railway station');
    expect(roomsQuery({ code: 'SBC', name: 'KSR Bengaluru (Bangalore City)' })).toBe('hotels near KSR Bengaluru railway station');
    expect(roomsQuery({ code: 'NZM', name: 'Hazrat Nizamuddin' })).toBe('hotels near Hazrat Nizamuddin railway station, Delhi');
  });

  it('Tavily: booking sites first, the documented request, one call when they give 3 or more cards; cached 12 h; counters', async () => {
    process.env.SEARCH_API_KEY = KEY;
    mockFetch(() => reply(tavilyChennai));
    const before = Date.now();
    await prefetchWeb(MAS);
    expect(searches()).toHaveLength(1);
    const c = seen[0];
    expect(c.url).toBe(TAVILY_URL);
    expect(c.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(c.body).toEqual({ query: 'hotels near MGR Chennai Central railway station', max_results: 10, search_depth: 'basic', include_favicon: true, country: 'india', include_domains: BOOKING_DOMAINS });
    expect(BOOKING_DOMAINS).toEqual(expect.arrayContaining(['oyorooms.com', 'makemytrip.com', 'goibibo.com', 'booking.com', 'agoda.com', 'zostel.com']));
    expect(log.mock.calls.map((x) => x[0])).toEqual(['websearch MAS tavily 200 8']);
    const row = store.get('WEB#MAS|LIST');
    expect(row).toMatchObject({ source: 'tavily' });
    expect(row.results).toHaveLength(4);
    expect(row.ttl * 1000 - before).toBeGreaterThan(11.9 * 3_600_000);
    expect(row.ttl * 1000 - before).toBeLessThan(12.1 * 3_600_000);
    expect(store.get(`WEBSEARCH|D#${day()}`).n).toBe(1);
    expect(store.get(`WEBSEARCH|M#${day().slice(0, 7)}`).n).toBe(1);
    // cache hit: no second search
    await prefetchWeb(MAS);
    expect(searches()).toHaveLength(1);
    const s = await stayFor('MAS', NIGHT);
    expect(s.web).toEqual({ results: row.results, pending: false, source: 'tavily', checkedAt: row.checkedAt });
    // an expired answer is not used (DynamoDB deletes late)
    store.set('WEB#MAS|LIST', { ...row, ttl: Math.floor(Date.now() / 1000) - 1 });
    expect(await webCached('MAS')).toBeUndefined();
  });

  it('Tavily: fewer than 3 cards from booking sites -> one open search, merged, no duplicates', async () => {
    process.env.SEARCH_API_KEY = KEY;
    const oyo = tavilyChennai.results.find((r) => r.url.includes('oyorooms'))!;
    mockFetch((_u, body) => reply(body.include_domains ? { results: [oyo] } : tavilyChennai));
    const r = await searchRooms(MAS);
    expect(searches().map((x) => !!x.body.include_domains)).toEqual([true, false]);
    expect(r.source).toBe('tavily');
    expect(r.results.map((x) => x.domain)).toEqual(['oyorooms.com', 'momondo.in', 'thetophotels.com', 'google.com.ng']);
    expect(log.mock.calls.map((x) => x[0])).toEqual(['websearch MAS tavily 200 1', 'websearch MAS tavily 200 8']);
  });

  it('daily cap (30) and monthly cap (900): no call, empty answer with source "none"', async () => {
    process.env.SEARCH_API_KEY = KEY;
    mockFetch(() => reply(tavilyChennai));
    store.set(`WEBSEARCH|D#${day()}`, { pk: 'WEBSEARCH', sk: `D#${day()}`, n: 30 });
    expect(await searchRooms(MAS)).toEqual({ results: [], source: 'none', status: 'cap' });
    await prefetchWeb(MAS);
    expect(searches()).toEqual([]);
    expect(store.get('WEB#MAS|LIST')).toMatchObject({ results: [], source: 'none' });
    expect((await stayFor('MAS', NIGHT)).web).toEqual({ results: [], pending: false, source: 'none' });
    expect(log.mock.calls.map((x) => x[0])).toEqual(['websearch MAS tavily cap 0', 'websearch MAS tavily cap 0']);

    store.clear();
    store.set(`WEBSEARCH|M#${day().slice(0, 7)}`, { pk: 'WEBSEARCH', sk: `M#${day().slice(0, 7)}`, n: 900 });
    expect((await searchRooms(MDU)).source).toBe('none');
    expect(searches()).toEqual([]);
  });

  it('no key: no fetch, source "none", nothing queued for the web', async () => {
    expect(await searchRooms(MAS)).toEqual({ results: [], source: 'none', status: 'nokey' });
    const s = await stayFor('MAS', NIGHT);
    expect(s.web).toEqual({ results: [], pending: false, source: 'none' });
    expect(store.get('HOTELQ|MAS')?.web).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('provider error, bad JSON, network error or timeout: empty answer, no crash, retried later', async () => {
    process.env.SEARCH_API_KEY = KEY;
    mockFetch(() => reply({ detail: 'error' }, 500));
    expect(await searchRooms(MAS)).toEqual({ results: [], source: 'none', status: 'fail' });
    mockFetch(() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad'); } }));
    expect((await searchRooms(MAS)).results).toEqual([]);
    mockFetch(() => { throw new TypeError('fetch failed'); });
    expect((await searchRooms(MAS)).results).toEqual([]);
    globalThis.fetch = ((_: string, init: any) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as any;
    const t0 = Date.now();
    expect((await searchRooms(MAS, Date.now() + 700)).results).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(log.mock.calls.map((x) => x[0])).toEqual(['websearch MAS tavily 500 0', 'websearch MAS tavily 200/nojson 0', 'websearch MAS tavily error 0', 'websearch MAS tavily timeout 0']);
    mockFetch(() => reply({}, 503));
    const before = Date.now();
    await prefetchWeb(MAS);
    const row = store.get('WEB#MAS|LIST');
    expect(row).toMatchObject({ results: [], source: 'none' });
    expect(row.ttl * 1000 - before).toBeLessThan(31 * 60_000); // failures are retried after 30 minutes
  });

  it('background only: a request never searches; it queues the station and says pending; the hotels function searches', async () => {
    process.env.SEARCH_API_KEY = KEY;
    mockFetch((url) => (url === TAVILY_URL ? reply(tavilyChennai) : { ok: true, status: 200, text: async () => JSON.stringify({ features: [] }) }));
    const first = await stayFor('MAS', NIGHT);
    expect(seen).toEqual([]);
    expect(first.web).toEqual({ results: [], pending: true, source: 'none' });
    expect(store.get('HOTELQ|MAS')).toMatchObject({ web: true });
    await fetchQueuedHotels(Date.now() + 30_000);
    expect(searches()).toHaveLength(1);
    expect(seen.filter((s) => s.url.startsWith(PHOTON))).toHaveLength(1); // the OpenStreetMap lookup after the web search
    const next = await stayFor('MAS', NIGHT);
    expect(next.web).toMatchObject({ pending: false, source: 'tavily' });
    expect(next.web.results.map((x) => x.domain)).toEqual(['momondo.in', 'oyorooms.com', 'thetophotels.com', 'google.com.ng']);
    expect(searches()).toHaveLength(1);
    expect(store.has('HOTELQ|MAS')).toBe(false);
  });

  it('API and tick functions without the key (WEB_SEARCH_ON=1): queue only; flags already queued are kept', async () => {
    process.env.WEB_SEARCH_ON = '1';
    process.env.GOOGLE_PLACES_ON = '1';
    try {
      await queueHotels('MDU', { google: true });
      await queueHotels('MDU', { web: true });
      expect(store.get('HOTELQ|MDU')).toMatchObject({ google: true, web: true });
      expect((await stayFor('MDU', NIGHT)).web).toEqual({ results: [], pending: true, source: 'none' });
      expect(seen).toEqual([]);
    } finally { delete process.env.GOOGLE_PLACES_ON; }
  });

  it('Serper (SEARCH_PROVIDER=serper, synthetic answer): one open search, X-API-KEY header, same card shape', async () => {
    process.env.SEARCH_API_KEY = KEY;
    process.env.SEARCH_PROVIDER = 'serper';
    mockFetch(() => reply(serperMadurai));
    await prefetchWeb(MDU);
    expect(searches()).toHaveLength(1);
    const c = seen[0];
    expect(c.url).toBe(SERPER_URL);
    expect(c.headers['X-API-KEY']).toBe(KEY);
    expect(c.headers.authorization).toBeUndefined();
    expect(c.body).toEqual({ q: 'hotels near MADURAI Junction railway station', gl: 'in', hl: 'en', num: 10 });
    const row = store.get('WEB#MDU|LIST');
    expect(row.source).toBe('serper');
    expect(row.results.map((x: any) => [x.title, x.price?.amount])).toEqual([
      ['Test Lodge Madurai Junction', 1150],
      ['Hotels near Madurai Junction Railway Station', 2499],
      ['Test Inn West Veli Street', undefined], // "Save ₹500" is a discount, "€ 25" another currency
      ['Test Residency Madurai - Hotel near the station', undefined], // "US$ 30"
    ]);
    expect(row.results.some((x: any) => x.domain.includes('youtube'))).toBe(false);
    expect(log.mock.calls.map((x) => x[0])).toEqual(['websearch MDU serper 200 5']);
  });
});
