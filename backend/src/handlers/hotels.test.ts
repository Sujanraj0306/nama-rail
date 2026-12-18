import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => import('../testing/memdb'));
import { store } from '../testing/memdb';
import { handler, MIRRORS, PHOTON } from './hotels';
import { queueHotels } from '../recovery';
import { NEARBY_URL } from '../places';

const ok = (body: unknown) => ({ ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const hotel = { lat: 26.833, lon: 80.924, tags: { name: 'Hotel Test', tourism: 'hotel' } };

const isPhoton = (url: string) => url.startsWith(PHOTON);
const photonNone = ok({ features: [] });
const feature = (name: string, lat: number, lon: number) => ({ geometry: { coordinates: [lon, lat] }, properties: { name, osm_value: 'hotel' } });

describe('hotels function (Photon first, then OpenStreetMap Overpass)', () => {
  const old = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { store.clear(); delete process.env.GOOGLE_MAPS_KEY; delete process.env.SEARCH_API_KEY; delete process.env.WEB_SEARCH_ON; log = vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { globalThis.fetch = old; delete process.env.GOOGLE_MAPS_KEY; vi.restoreAllMocks(); });

  it('mirrors in order; an HTML error page or a JSON runtime error is not "no hotels"; one log line per attempt', async () => {
    await queueHotels('LKO');
    const urls: string[] = [];
    const answers = [ok('<html>runtime error: open64: 2 No such file</html>'), ok({ elements: [], remark: 'runtime error: Query timed out in "query" at line 1' }), ok({ elements: [hotel] })];
    globalThis.fetch = (async (url: string, init: any) => { if (isPhoton(url)) return photonNone; urls.push(url); expect(decodeURIComponent(init.body)).toContain('[timeout:25]'); return answers[urls.length - 1]; }) as any;
    await handler();
    expect(urls).toEqual(MIRRORS);
    expect(MIRRORS[0]).toContain('overpass.kumi.systems');
    expect(log.mock.calls.map((c) => c[0])).toEqual(['hotels LKO photon 200 0', 'hotels LKO overpass.kumi.systems 200/nojson 0', 'hotels LKO overpass-api.de 200/remark 0', 'hotels LKO overpass.private.coffee 200 1']);
    expect(store.get('HOTELS#LKO|LIST').hotels.map((h: any) => h.name)).toEqual(['Hotel Test']);
    expect(store.has('HOTELQ|LKO')).toBe(false);
  });

  it('all mirrors down: the station stays queued for the next run; nothing is cached', async () => {
    await queueHotels('DBG');
    globalThis.fetch = (async () => ({ ok: false, status: 504, text: async () => '' })) as any;
    await handler();
    expect(log.mock.calls.map((c) => c[0])).toEqual(['hotels DBG photon 504 0', ...MIRRORS.map((u) => `hotels DBG ${new URL(u).host} 504 0`)]);
    expect(store.has('HOTELQ|DBG')).toBe(true);
    expect(store.has('HOTELS#DBG|LIST')).toBe(false);
  });

  it('Photon finds hotels: nearest first, only within 1.5 km, Overpass not called', async () => {
    await queueHotels('LKO');
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => { urls.push(url); return ok({ features: [feature('Far Hotel', 27.2, 80.9), feature('Near Hotel', 26.8312, 80.9258), feature('Mid Hotel', 26.836, 80.93), { geometry: { coordinates: [80.92, 26.83] }, properties: {} }] }); }) as any;
    await handler();
    expect(urls.length).toBe(1);
    expect(isPhoton(urls[0])).toBe(true);
    expect(store.get('HOTELS#LKO|LIST').hotels.map((h: any) => h.name)).toEqual(['Near Hotel', 'Mid Hotel']);
    expect(store.has('HOTELQ|LKO')).toBe(false);
  });

  it('Photon says none nearby and all mirrors fail (Erode, 19 Dec): a failed lookup for an hour, not "no hotels" for a day', async () => {
    await queueHotels('ED');
    globalThis.fetch = (async (url: string) => (isPhoton(url) ? photonNone : url.includes('kumi') ? ok('<html>runtime error: open64</html>') : { ok: false, status: 502, text: async () => '' })) as any;
    const t0 = Math.floor(Date.now() / 1000);
    await handler();
    const row = store.get('HOTELS#ED|LIST');
    expect(row).toMatchObject({ hotels: [], failed: true });
    expect(row.ttl - t0).toBeGreaterThanOrEqual(3599);
    expect(row.ttl - t0).toBeLessThanOrEqual(3601);
    expect(store.has('HOTELQ|ED')).toBe(false);
    // the stay screen stops waiting and says the lookup failed; after the hour the station is looked up again
    const { stayFor } = await import('../stay');
    expect(await stayFor('ED', Date.now())).toMatchObject({ hotels: [], pending: false, lookupFailed: true });
    row.ttl = t0 - 1;
    expect(await stayFor('ED', Date.now())).toMatchObject({ hotels: [], pending: true });
    expect(store.has('HOTELQ|ED')).toBe(true);
  });

  it('Photon says none nearby and a mirror answers with no hotels: a real empty answer, cached for a day', async () => {
    await queueHotels('DBG');
    globalThis.fetch = (async (url: string) => (isPhoton(url) ? photonNone : ok({ elements: [] }))) as any;
    await handler();
    expect(store.get('HOTELS#DBG|LIST').hotels).toEqual([]);
    expect(store.get('HOTELS#DBG|LIST').failed).toBeUndefined();
    expect(store.has('HOTELQ|DBG')).toBe(false);
  });

  it('a station queued under its old code (CSTM): looked up at its current position, list kept under the current code (CSMT)', async () => {
    store.set('HOTELQ|CSTM', { pk: 'HOTELQ', sk: 'CSTM' });
    const urls: string[] = [];
    globalThis.fetch = (async (url: string) => { urls.push(url); return ok({ features: [feature('Test CSMT Hotel', 18.941, 72.836)] }); }) as any;
    await handler();
    expect(urls[0]).toContain('lat=18.94');
    expect(log.mock.calls.map((c) => c[0])).toEqual(['hotels CSMT photon 200 1']);
    expect(store.get('HOTELS#CSMT|LIST').hotels.map((h: any) => h.name)).toEqual(['Test CSMT Hotel']);
    expect(store.has('HOTELS#CSTM|LIST')).toBe(false);
    expect(store.has('HOTELQ|CSTM')).toBe(false);
  });

  it('a connection turned amber, with a Google key: place IDs prefetched (IDs only), then OpenStreetMap; a cached list is not fetched again', async () => {
    process.env.GOOGLE_MAPS_KEY = 'test-key-hotelsfn';
    await queueHotels('MAS', { google: true });
    const seen: { url: string; mask?: string }[] = [];
    globalThis.fetch = (async (url: string, init: any) => {
      seen.push({ url, mask: init?.headers?.['X-Goog-FieldMask'] });
      return url === NEARBY_URL ? { ok: true, status: 200, json: async () => ({ places: [{ id: 'g1', location: { latitude: 13.086, longitude: 80.276 } }] }) } : ok({ features: [feature('Near Hotel', 13.086, 80.276)] });
    }) as any;
    await handler();
    expect(seen.map((x) => x.url.startsWith(PHOTON) ? 'photon' : x.url)).toEqual([NEARBY_URL, 'photon']);
    expect(seen[0].mask).toBe('places.id,places.location');
    expect(store.get('GPLACES#MAS|IDS')).toMatchObject({ ids: ['g1'], via: 'nearby' });
    expect(store.get('HOTELS#MAS|LIST').hotels.map((h: any) => h.name)).toEqual(['Near Hotel']);
    for (const c of log.mock.calls) expect(String(c[0])).not.toContain('test-key-hotelsfn');
    // queued again later: IDs known and the OpenStreetMap list cached, so nothing to do
    seen.length = 0;
    await queueHotels('MAS', { google: true });
    expect(store.has('HOTELQ|MAS')).toBe(false);
    store.set('HOTELQ|MAS', { pk: 'HOTELQ', sk: 'MAS' });
    await handler();
    expect(seen).toEqual([]);
    expect(store.has('HOTELQ|MAS')).toBe(false);
  });
});
