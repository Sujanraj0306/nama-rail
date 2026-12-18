import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, any>();
vi.mock('./db', () => ({
  ACTIVE: 'ACTIVE', ttl: () => 0,
  put: async (i: any) => { store.set(i.pk + '|' + i.sk, structuredClone(i)); },
  get: async (pk: string, sk: string) => structuredClone(store.get(pk + '|' + sk)),
  del: async (pk: string, sk: string) => { store.delete(pk + '|' + sk); },
  query: async (pk: string, prefix?: string) => [...store.values()].filter((i) => i.pk === pk && (!prefix || i.sk.startsWith(prefix))).sort((a, b) => (a.sk < b.sk ? -1 : 1)),
}));
const pushes: any[] = [];
vi.mock('web-push', () => ({
  default: {
    setVapidDetails: () => {}, generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    sendNotification: async (_sub: any, payload: string) => { pushes.push(JSON.parse(payload)); },
  },
}));
process.env.LLM_PROVIDER = 'off';
process.env.APP_URL = 'https://app.test';
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;

const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { emptyState } = await import('@nama/engine');
const call = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const M = 60_000;
const arrivalAlerts = (token: string) => (store.get(`TRIP#${token}|META`)?.alerts ?? []).filter((a: any) => a.kind === 'arrival');

describe('arrival alerts in the backend', () => {
  beforeEach(() => { store.clear(); pushes.length = 0; });
  afterEach(() => { vi.useRealTimers(); });

  it('demo trip: Lucknow 20 and 10 min alerts once each on fast reads; level alerts as before; no Darbhanga after the missed change', async () => {
    const t0 = Date.UTC(2026, 11, 24, 17, 0, 30);
    vi.useFakeTimers({ now: t0, toFake: ['Date'] });
    const c = await call('POST', '/trips', { demo: true });
    await call('POST', `/trips/${c.body.token}/push`, { subscription: { endpoint: 'https://push.test/1' } });
    const v1 = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v1.arrivals.map((a: any) => [a.code, a.name, a.final])).toEqual([['LKO', 'Lucknow', false], ['DBG', 'Darbhanga JN', true]]);
    expect(v1.arrivals[0].minutesAway).toBe(450);
    // poll every 5 real seconds (2.5 trip minutes at 30x) through the fog night and the late arrival at Lucknow
    let last: any;
    for (let s = 5; s <= 24 * 60; s += 5) { vi.setSystemTime(t0 + s * 1000); last = (await call('GET', `/trips/${c.body.token}`)).body; }
    const arr = arrivalAlerts(c.body.token);
    expect(arr.map((a: any) => `${a.at}:${a.arrival.threshold}`)).toEqual(['LKO:20', 'LKO:10']);
    expect(arr[0].reason).toMatch(/^Lucknow in about (18|19|20) min\. Get ready to get down\.$/);
    expect(arr[0].to).toBe('red'); // shown beside the (missed) change at Lucknow
    expect(last.alerts.some((a: any) => a.kind === 'arrival')).toBe(true);
    expect(last.alerts.filter((a: any) => a.kind !== 'arrival').map((a: any) => a.to)).toContain('red'); // level alerts still flow
    expect(last.arrivals).toEqual([]); // Lucknow reached; Darbhanga not reachable on this plan
    const ap = pushes.filter((p) => p.url.includes('?arrive='));
    expect(ap.map((p) => p.title)).toEqual([expect.stringMatching(/^🚉 Lucknow · (18|19|20) min$/), expect.stringMatching(/^🚉 Lucknow · \d+ min$/)]);
    expect(ap[0].url).toBe(`/t/${c.body.token}?arrive=LKO`);
    expect(pushes.filter((p) => !p.url.includes('?arrive=')).every((p) => p.url === `/t/${c.body.token}`)).toBe(true);
    // the minute tick afterwards adds nothing
    await tick();
    expect(arrivalAlerts(c.body.token)).toHaveLength(2);
  });

  it('real trip: the tick uses stored observations, checks every minute when a station is due, never repeats', async () => {
    const now0 = Date.UTC(2026, 11, 24, 17, 0, 0); // minute 0: full 5-minute check
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    const token = 'realtrip1234abcd';
    const legs = [
      { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'LKO', schedDep: now0 - 400 * M, schedArr: now0 + 9 * M },
      { id: 'L2', trainNo: '15203', from: 'LKO', to: 'DBG', schedDep: now0 + 120 * M, schedArr: now0 + 600 * M },
    ];
    store.set(`TRIP#${token}|META`, { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-TEST', createdAt: now0 - 500 * M, lang: 'en', legs, state: emptyState(), alerts: [] });
    store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: now0 + 1000 * M });
    store.set(`TRIP#${token}|PUSH#x`, { pk: `TRIP#${token}`, sk: 'PUSH#x', sub: { endpoint: 'https://push.test/2' } });
    const obsRow = (at: number, delayMin: number) => store.set(`TRIP#${token}|OBS#${new Date(at).toISOString()}#L1`, { pk: `TRIP#${token}`, sk: `OBS#${new Date(at).toISOString()}#L1`, obs: { trainNo: '12554', at, delayMin, source: 'feed' } });
    obsRow(now0 - 2 * M, 15); // 15 min late: ETA Lucknow now0 + 24 min

    const seen: string[] = [];
    for (let m = 0; m <= 40; m++) {
      vi.setSystemTime(now0 + m * M);
      await tick();
      for (const a of arrivalAlerts(token)) if (!seen.includes(a.key)) { seen.push(a.key); seen.push(`@${m}`); }
    }
    expect(seen).toEqual(['arrive:12554>LKO:20', '@4', 'arrive:12554>LKO:10', '@14']); // off the 5-minute grid: minute precision
    const t = store.get(`TRIP#${token}|META`);
    expect(arrivalAlerts(token).map((a: any) => a.reason)).toEqual(['Lucknow in about 20 min. Get ready to get down.', 'Lucknow in about 10 min. Get ready to get down.']);
    expect(t.alerts.filter((a: any) => a.kind !== 'arrival')).toEqual([]); // level alerts untouched (connection green)
    expect(pushes.map((p) => p.body)).toEqual(['Lucknow in about 20 min. Get ready to get down.', 'Lucknow in about 10 min. Get ready to get down.']);
    expect(t.arrival.fired).toEqual({ '12554>LKO': [20, 10] });
    expect(t.arrival.next).toBe(legs[1].schedArr); // Darbhanga is next

    vi.setSystemTime(now0 + 30 * M);
    const v = (await call('GET', `/trips/${token}`)).body;
    expect(v.arrivals).toEqual([{ code: 'DBG', name: 'Darbhanga JN', etaAt: legs[1].schedArr, minutesAway: 570, final: true }]);
    expect(JSON.stringify(v)).not.toMatch(/\b\d{10}\b/);
  });

  it('real trip far from any station: the off-minute ticks do nothing', async () => {
    const now0 = Date.UTC(2026, 11, 24, 17, 1, 0);
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    const token = 'realtrip5678efgh';
    const meta = { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-TST2', createdAt: now0 - 60 * M, lang: 'hi', legs: [{ id: 'L1', trainNo: '12554', from: 'NDLS', to: 'DBG', schedDep: now0 - 60 * M, schedArr: now0 + 300 * M }], state: emptyState(), alerts: [], arrival: { fired: {}, next: now0 + 300 * M } };
    store.set(`TRIP#${token}|META`, meta);
    store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: now0 + 1000 * M });
    await tick();
    expect(store.get(`TRIP#${token}|META`)).toBe(meta); // not even saved
    // close to the end the Hindi trip gets the Hindi final-destination text
    vi.setSystemTime(now0 + 289 * M);
    await tick();
    expect(arrivalAlerts(token).map((a: any) => a.reason)).toEqual(['आप लगभग 11 मिनट में Darbhanga JN पहुँचेंगे।']);
  });
});
