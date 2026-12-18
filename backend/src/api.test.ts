import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, any>();
vi.mock('./db', () => ({
  ACTIVE: 'ACTIVE', ttl: () => 0,
  put: async (i: any) => { store.set(i.pk + '|' + i.sk, structuredClone(i)); },
  get: async (pk: string, sk: string) => structuredClone(store.get(pk + '|' + sk)),
  del: async (pk: string, sk: string) => { store.delete(pk + '|' + sk); },
  query: async (pk: string, prefix?: string) => [...store.values()].filter((i) => i.pk === pk && (!prefix || i.sk.startsWith(prefix))).sort((a, b) => (a.sk < b.sk ? -1 : 1)),
  incr: async (pk: string, sk: string) => { const i = store.get(pk + '|' + sk) ?? { pk, sk, n: 0 }; i.n += 1; store.set(pk + '|' + sk, i); return i.n; },
}));
const sent: any[] = [];
vi.mock('./whatsapp', async (orig) => ({ ...(await orig<any>()), sendText: async (to: string, text: string) => { sent.push({ to, text }); return true; } }));
process.env.LLM_PROVIDER = 'off';
delete process.env.RAPIDAPI_KEY; // never call the real train API from tests
delete process.env.GOOGLE_MAPS_KEY; // nor Google Places
delete process.env.SEARCH_API_KEY; delete process.env.WEB_SEARCH_ON; // nor the web search for rooms
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;

const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { handler: hotelsFn } = await import('./handlers/hotels');
const call = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};

describe('api', () => {
  beforeEach(() => { store.clear(); sent.length = 0; vi.useRealTimers(); });
  it('demo trip: create, watch levels change at demo speed, recovery, no PNR in view', async () => {
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const c = await call('POST', '/trips', { demo: true });
    expect(c.status).toBe(201);
    const v1 = await call('GET', `/trips/${c.body.token}`);
    expect(v1.body.level).toBe('green');
    expect(v1.body.legs).toHaveLength(2);
    vi.setSystemTime(t0 + 12 * 60_000); // 12 real min = 6 trip hours at 30x
    const v2 = await call('GET', `/trips/${c.body.token}`);
    expect(['orange', 'red']).toContain(v2.body.level);
    expect(v2.body.alerts.length).toBeGreaterThan(0);
    const rec = await call('GET', `/trips/${c.body.token}/recovery`);
    expect(rec.body.onward.length).toBeGreaterThan(0);
    expect(rec.body.onward[0].fares.SL).toBeGreaterThan(0);
    expect(rec.body.refund.deadline).toBeGreaterThan(0);
    expect(JSON.stringify(v2.body)).not.toMatch(/\b\d{10}\b/);
  });
  it('real trip without train API key gives a clear error, not a crash', async () => {
    const r = await call('POST', '/trips', { text: 'PNR:2412345691 Delhi-Lucknow' });
    expect(r.status).toBe(502);
    expect(r.body.error).toMatch(/Could not look up PNR/);
    expect(r.body.error).not.toContain('2412345691');
  });
  it('no PNR in text', async () => {
    expect((await call('POST', '/trips', { text: 'hello' })).status).toBe(400);
  });
  it('whatsapp: code links the phone, status reply has a link and no personal details', async () => {
    const c = await call('POST', '/trips', { demo: true });
    const msg = (from: string, text: string) => ({ entry: [{ changes: [{ value: { messages: [{ from, text: { body: text } }] } }] }] });
    await call('POST', '/whatsapp', msg('919900000000', c.body.code));
    await call('POST', '/whatsapp', msg('919900000000', 'status?'));
    expect(sent.at(-1).text).toContain(`/t/${c.body.token}`);
    expect(sent.at(-1).text).not.toMatch(/\b\d{10}\b/);
    await call('POST', '/whatsapp', msg('911111111111', 'hi'));
    expect(sent.at(-1).text).toMatch(/trip code/);
  });
  it('track record and reviews', async () => {
    const c = await call('POST', '/trips', { demo: true });
    for (let i = 0; i < 5; i++) {
      const t = await call('POST', '/trips', { demo: true });
      expect((await call('POST', `/trips/${t.body.token}/review`, { legId: 'L1', stars: 4, tags: ['Clean'] })).status).toBe(200);
    }
    const r = await call('GET', '/trains/DEMO1/record');
    expect(r.body.runs).toBe(20);
    expect(r.body.rating).toBe(4);
    expect(r.body.tags).toContain('Clean');
    void c;
  });
  it('hotels: recovery never waits for OpenStreetMap; the hotels function fetches and the app polls', async () => {
    const c = await call('POST', '/trips', { demo: true });
    expect(store.has('HOTELQ|LKO')).toBe(true); // queued at trip creation
    const r1 = await call('GET', `/trips/${c.body.token}/recovery`);
    expect(r1.body.stay.hotelsPending).toBe(true);
    // retiring room first; links that work with no key while the hotel list is pending
    expect(Object.keys(r1.body.stay)[0]).toBe('retiringRoomUrl');
    expect(r1.body.stay).toMatchObject({ attribution: 'osm', googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=hotels+near+LUCKNOW+railway+station' });
    expect(r1.body.stay.bookingUrl).toContain('booking.com');
    expect(r1.body.stay.mmtUrl).toContain('makemytrip.com');
    expect(r1.body.stay.web).toEqual({ results: [], pending: false, source: 'none' }); // web search off without a key
    const p = (await call('GET', '/hotels/LKO')).body;
    expect(p).toMatchObject({ pending: true, attribution: 'osm', hotels: [] });
    expect(p.googleMapsUrl).toContain('hotels+near+LUCKNOW');
    expect(p.web).toEqual({ results: [], pending: false, source: 'none' });
    const calls: string[] = [];
    const old = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { calls.push(url); if (calls.length === 1) throw new Error('mirror 1 down'); return { ok: true, status: 200, text: async () => JSON.stringify({ elements: [{ lat: 26.833, lon: 80.924, tags: { name: 'Hotel Test', tourism: 'hotel' } }, { lat: 26.83, lon: 80.92, tags: { tourism: 'hotel' } }] }) }; }) as any;
    try { await tick(); expect(calls.length).toBe(0); await hotelsFn(); } finally { globalThis.fetch = old; }
    expect(calls.length).toBe(2); // second mirror used after the first failed
    expect(store.has('HOTELQ|LKO')).toBe(false);
    const h = (await call('GET', '/hotels/LKO')).body;
    expect(h.pending).toBe(false);
    expect(h.hotels.map((x: any) => x.name)).toEqual(['Hotel Test']);
    expect(h.hotels[0].bookingUrl).toContain('booking.com');
    expect(h.hotels[0]).toMatchObject({ source: 'osm', partnerId: null, commissionPct: null, bookUrl: null });
    expect(h.hotels[0].directionsUrl).toContain('travelmode=walking');
    expect((await call('GET', `/trips/${c.body.token}/recovery`)).body.stay.hotelsPending).toBe(false);
  });
  it('tick runs over active trips without throwing', async () => {
    await call('POST', '/trips', { demo: true });
    const r = await tick();
    expect(r.trips).toBe(1);
  });
});
