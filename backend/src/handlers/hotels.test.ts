import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => import('../testing/memdb'));
import { store } from '../testing/memdb';
import { handler, MIRRORS } from './hotels';
import { queueHotels } from '../recovery';

const ok = (body: unknown) => ({ ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const hotel = { lat: 26.833, lon: 80.924, tags: { name: 'Hotel Test', tourism: 'hotel' } };

describe('hotels function (OpenStreetMap Overpass)', () => {
  const old = globalThis.fetch;
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { store.clear(); log = vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { globalThis.fetch = old; vi.restoreAllMocks(); });

  it('mirrors in order; an HTML error page or a JSON runtime error is not "no hotels"; one log line per attempt', async () => {
    await queueHotels('LKO');
    const urls: string[] = [];
    const answers = [ok('<html>runtime error: open64: 2 No such file</html>'), ok({ elements: [], remark: 'runtime error: Query timed out in "query" at line 1' }), ok({ elements: [hotel] })];
    globalThis.fetch = (async (url: string, init: any) => { urls.push(url); expect(decodeURIComponent(init.body)).toContain('[timeout:25]'); return answers[urls.length - 1]; }) as any;
    await handler();
    expect(urls).toEqual(MIRRORS);
    expect(MIRRORS[0]).toContain('overpass.kumi.systems');
    expect(log.mock.calls.map((c) => c[0])).toEqual(['hotels LKO overpass.kumi.systems 200/nojson 0', 'hotels LKO overpass-api.de 200/remark 0', 'hotels LKO overpass.private.coffee 200 1']);
    expect(store.get('HOTELS#LKO|LIST').hotels.map((h: any) => h.name)).toEqual(['Hotel Test']);
    expect(store.has('HOTELQ|LKO')).toBe(false);
  });

  it('all mirrors down: the station stays queued for the next run; nothing is cached', async () => {
    await queueHotels('DBG');
    globalThis.fetch = (async () => ({ ok: false, status: 504, text: async () => '' })) as any;
    await handler();
    expect(log.mock.calls.map((c) => c[0])).toEqual(MIRRORS.map((u) => `hotels DBG ${new URL(u).host} 504 0`));
    expect(store.has('HOTELQ|DBG')).toBe(true);
    expect(store.has('HOTELS#DBG|LIST')).toBe(false);
  });
});
