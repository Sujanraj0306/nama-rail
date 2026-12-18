// Per-address shares of what every user shares: Google Places (paid, 200 a day), the web search (30 a day) and RailKit
// (900 a day). One address must not be able to use any of them up for everyone (review findings, 19 Dec).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
vi.mock('./search', async (orig) => ({ ...(await orig<typeof import('./search')>()), search: vi.fn() }));
import { store } from './testing/memdb';

const { handler } = await import('./handlers/api');
const searchMod = await import('./search');
const { fetchQueuedHotels } = await import('./handlers/hotels');

const KEY = 'fake-places-key-shares';
let places = 0, tavily = 0;
const place = { id: 'g1', displayName: { text: 'Test Hotel One' }, location: { latitude: 13.0828, longitude: 80.2755 }, rating: 4.1 };
const get = async (path: string, ip: string, query: Record<string, string> = {}) => {
  const r: any = await handler({ rawPath: '/api' + path, requestContext: { http: { method: 'GET', sourceIp: ip } }, headers: {}, queryStringParameters: query } as any);
  return { status: r.statusCode as number, body: JSON.parse(r.body) };
};

describe('per-address shares', () => {
  const old = globalThis.fetch;
  beforeEach(() => {
    store.clear(); places = 0; tavily = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    globalThis.fetch = (async (url: any) => {
      const u = String(url);
      if (u.includes('places.googleapis.com')) { places++; return { ok: true, status: 200, json: async () => ({ places: [place] }) }; }
      if (u.includes('tavily')) { tavily++; return { ok: true, status: 200, json: async () => ({ results: [{ title: 'Test Hotel - Booking.com', url: `https://www.booking.com/x${tavily}`, content: 'from Rs. 999 per night' }] }) }; }
      return { ok: true, status: 200, text: async () => JSON.stringify({ features: [] }), json: async () => ({}) };
    }) as any;
  });
  afterEach(() => { globalThis.fetch = old; delete process.env.GOOGLE_MAPS_KEY; delete process.env.SEARCH_API_KEY; vi.restoreAllMocks(); });

  it('Google Places: one address gets 5 live lists an hour, then OpenStreetMap; another address still gets Google', async () => {
    process.env.GOOGLE_MAPS_KEY = KEY;
    let google = 0;
    for (let i = 0; i < 250; i++) if ((await get('/hotels/MAS', '203.0.113.7')).body.attribution === 'google') google++;
    expect(google).toBe(5);
    expect(places).toBe(5);
    expect((await get('/hotels/MAS', '198.51.100.9')).body.attribution).toBe('google');
  });

  it("the app's polls (google=0) never call Google", async () => {
    process.env.GOOGLE_MAPS_KEY = KEY;
    for (let i = 0; i < 37; i++) expect((await get('/hotels/MAS', '203.0.113.8', { google: '0' })).body.attribution).toBe('osm');
    expect(places).toBe(0);
  });

  it('web search: GET /hotels never queues one (20 stations from one address cost nothing); one queued by a trip is reported while pending', async () => {
    process.env.SEARCH_API_KEY = 'fake-search-key-shares';
    const codes = ['NDLS', 'MMCT', 'HWH', 'SBC', 'MAS', 'SC', 'ADI', 'JP', 'PUNE', 'NGP', 'BPL', 'GHY', 'LKO', 'PNBE', 'CNB', 'AGC', 'BSB', 'TVC', 'ERS', 'CBE'];
    for (const c of codes) expect((await get(`/hotels/${c}`, '203.0.113.7')).body.web).toEqual({ results: [], pending: false, source: 'none' });
    await fetchQueuedHotels(Date.now() + 30_000);
    expect(tavily).toBe(0);
    // the tick (or recovery) queued MDU for a trip: the poll says pending, then shows the cards
    const { queueHotels } = await import('./stay');
    await queueHotels('MDU', { web: true });
    expect((await get('/hotels/MDU', '198.51.100.9', { google: '0' })).body.web).toMatchObject({ pending: true });
    await fetchQueuedHotels(Date.now() + 30_000);
    expect(tavily).toBeGreaterThan(0);
    const web = (await get('/hotels/MDU', '198.51.100.9', { google: '0' })).body.web;
    expect(web).toMatchObject({ pending: false, source: 'tavily' });
    expect(web.results[0].title).toBe('Test Hotel');
  });

  it('RailKit: searches are charged by the calls they made; past 150 an hour the address gets 429, others do not', async () => {
    const answer = (calls: number) => ({ checkedAt: 1, source: 'live', direct: [], oneChange: [], meta: { railkitCalls: calls, changesSearched: true, changePlaces: [], changePlaceNames: [], faresSearched: true } });
    vi.mocked(searchMod.search).mockImplementation(async () => answer(25) as any);
    const q = { from: 'MDU', to: 'SBC', date: '2026-12-25' };
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await get('/search', '203.0.113.7', q)).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 200, 429, 429]); // 6 x 25 = 150 spent
    expect((await get('/search', '198.51.100.9', q)).status).toBe(200);
    // cached searches cost nothing and are never refused for cost
    vi.mocked(searchMod.search).mockImplementation(async () => answer(0) as any);
    expect((await get('/search', '198.51.100.10', q)).status).toBe(200);
  });

  it('unknown station codes: each address may make 10 RailKit lookups an hour through /hotels', async () => {
    let lookups = 0;
    const spy = vi.spyOn(await import('./budget'), 'takeStationLookup').mockImplementation(async () => { lookups++; return false; });
    for (let i = 0; i < 30; i++) await get(`/hotels/QZ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`, '203.0.113.7');
    expect(lookups).toBe(10);
    spy.mockRestore();
  });
});
