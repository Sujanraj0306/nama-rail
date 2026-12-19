import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A PNR that cannot be checked (new booking, RailKit down, definite not-found) never dead-ends the passenger.
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn(), trainsBetween: vi.fn(async () => []) }));
process.env.LLM_PROVIDER = 'anthropic';
const fetchMock = vi.fn(async (..._a: any[]): Promise<any> => { throw new Error('offline in tests'); });
globalThis.fetch = fetchMock as any;

const rail = await import('./rail');
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { load, retryPendingPnrs, pendingPnrDue, pnrRetryGap, FROM_TICKET_NOTE, PNR_PENDING_TEXT, PNR_NOT_FOUND_TEXT, PNR_RETRY_EVERY, PNR_MAX_TRIES, PNR_UNCHECKED_NOTE } = await import('./trips');
const { useTimetable } = await import('./timetable');
const { addDays, istDate } = await import('./search');
const { istToEpoch } = rail;
const schedule = vi.mocked(rail.schedule), pnrStatus = vi.mocked(rail.pnrStatus), liveFeed = vi.mocked(rail.liveFeed);

const call = async (method: string, path: string, body?: any) => {
  const r: any = await handler({ requestContext: { http: { method } }, rawPath: '/api' + path, body: body ? JSON.stringify(body) : undefined, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
const D = istDate(Date.now() + 3 * 86_400_000);
const dmy = (ymd: string) => `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}-${ymd.slice(2, 4)}`;
const PNR = '4512345629'; // made up
const SMS = `PNR:${PNR},TRN:12676,DOJ:${dmy(D)},2S,CBE-ED,DP:15:15,Boarding at CBE only.\nRAVI K,D3 45,Fare:105`;
const notFound = async (_p: string, o?: { onFail?: (f: any) => void }) => { o?.onFail?.({ ok: false, why: 'not-found', reason: 'api', error: 'Flushed Pnr Or Pnr Not Yet Generated' }); return null; };
const kovai = (p: string) => ({ pnr: p, trainNo: '12676', trainName: 'KOVAI SF EXP', from: 'CBE', to: 'ED', date: D, schedDep: istToEpoch(D, '15:15'), schedArr: istToEpoch(D, '16:40'), cls: '2S', status: 'CNF' });

beforeEach(() => {
  store.clear(); vi.useRealTimers();
  schedule.mockReset().mockImplementation(async () => null);
  pnrStatus.mockReset().mockImplementation(async () => null); // unavailable (as with no RailKit key)
  liveFeed.mockReset().mockImplementation(async () => ({ obs: null, failed: false }));
  fetchMock.mockReset().mockImplementation(async () => { throw new Error('offline in tests'); });
  delete process.env.ANTHROPIC_API_KEY;
  // the 2016 timetable: CBE 14:20, ED 15:45 (the real train now leaves CBE 15:15 and reaches ED 16:40)
  useTimetable({ trains: { '12676': ['Kovai Express', '2S CC', [['CBE', -1, 860], ['TUP', 893, 895], ['ED', 945, 947], ['MAS', 1290, -1]]] } });
});
afterEach(() => useTimetable(undefined));

describe('PNR lookup fails, the ticket text has the train', () => {
  it('booking SMS: the trip is built from the text, labelled, the PNR kept for later and never shown', async () => {
    const c = await call('POST', '/trips', { text: SMS });
    expect(c.status).toBe(201);
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs[0]).toMatchObject({ trainNo: '12676', from: 'CBE', to: 'ED', pnrPending: true, fromTicket: true, scheduleSource: 'timetable2016' });
    // the 2016 times moved to the ticket's departure: 15:15 from CBE, so ED at 16:40
    expect(v.legs[0].schedDep).toBe(istToEpoch(D, '15:15'));
    expect(v.legs[0].schedArr).toBe(istToEpoch(D, '16:40'));
    expect(v.dataNotes[0]).toBe('fromTicket');
    expect(v.dataNote.startsWith(FROM_TICKET_NOTE.slice(0, -1))).toBe(true);
    expect(JSON.stringify(v)).not.toContain(PNR);
    const leg = (await load(c.body.token))!.legs[0];
    expect(leg).toMatchObject({ pendingPnr: PNR, fromTicket: true, cls: '2S' });
    expect(leg.pnr).toBeUndefined();
  });
  it('a definite not-found with the ticket text still builds the trip', async () => {
    pnrStatus.mockImplementation(notFound as any);
    const c = await call('POST', '/trips', { text: SMS });
    expect(c.status).toBe(201);
  });
  it('the e-ticket text (columns, codes in brackets, departure and arrival) builds the trip with its own times', async () => {
    useTimetable({ trains: {} });
    const dd = new Date(D + 'T00:00:00Z').toUTCString().split(' '); // 'Tue, 22 Dec 2026 ...'
    const day = `${dd[1]}-${dd[2]}-${dd[3]}`;
    const text = ['Booked From          Boarding At          To', 'COIMBATORE JN (CBE)  COIMBATORE JN (CBE)  ERODE JN (ED)',
      `Start Date* ${day}   Departure* 15:15 ${day}   Arrival* 16:40 ${day}`, 'PNR          Train No./Name          Class', `${PNR}   12676/KOVAI SF EXP   SECOND SITTING (2S)`].join('\n');
    const c = await call('POST', '/trips', { text });
    expect(c.status).toBe(201);
    const leg = (await load(c.body.token))!.legs[0];
    expect(leg).toMatchObject({ trainNo: '12676', trainName: 'KOVAI SF EXP', from: 'CBE', to: 'ED', schedDep: istToEpoch(D, '15:15'), schedArr: istToEpoch(D, '16:40'), pendingPnr: PNR, fromTicket: true });
  });
});

describe('a stray 10-digit number in the ticket text', () => {
  it('a mobile number next to the e-ticket\'s PNR is never looked up, so it cannot fail the paste', async () => {
    useTimetable({ trains: {} });
    const dd = new Date(D + 'T00:00:00Z').toUTCString().split(' ');
    const day = `${dd[1]}-${dd[2]}-${dd[3]}`;
    const text = ['Booked From          Boarding At          To', 'COIMBATORE JN (CBE)  COIMBATORE JN (CBE)  ERODE JN (ED)',
      `Start Date* ${day}   Departure* 15:15 ${day}   Arrival* 16:40 ${day}`, 'PNR          Train No./Name          Class', `${PNR}   12676/KOVAI SF EXP   SECOND SITTING (2S)`,
      'Agent Mobile 9876543210'].join('\n');
    const asked: string[] = [];
    pnrStatus.mockImplementation((async (p: string, o?: any) => { asked.push(p); return notFound(p, o); }) as any);
    const c = await call('POST', '/trips', { text });
    expect(c.status).toBe(201);
    expect(asked).toEqual([PNR]);
  });
});

describe('PNR lookup fails, only a PNR', () => {
  it('unavailable: 502 pnr-pending with the owner\'s words, the PNR masked, no demo suggestion', async () => {
    const r = await call('POST', '/trips', { text: PNR });
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: PNR_PENDING_TEXT, code: 'pnr-pending', params: { pnr: '••••29' } });
    expect(JSON.stringify(r.body)).not.toMatch(/demo|try again in a minute/i);
  });
  it('definite not-found: 404 pnr-not-found, "PNR not found"', async () => {
    pnrStatus.mockImplementation(notFound as any);
    const r = await call('POST', '/trips', { pnrs: [PNR] });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ error: PNR_NOT_FOUND_TEXT, code: 'pnr-not-found', params: { pnr: '••••29' } });
    expect(r.body.error).toMatch(/^PNR not found\./);
    expect(r.body.error).not.toMatch(/demo|minute\b/i);
  });
  it('a looked-up PNR still makes a trip as before (confirmed, no note)', async () => {
    pnrStatus.mockImplementation(async (p: string) => kovai(p) as any);
    const c = await call('POST', '/trips', { text: SMS });
    const v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs[0]).toMatchObject({ pnr: '••••29', trainNo: '12676' });
    expect(v.legs[0].pnrPending).toBeUndefined();
    expect(v.dataNotes ?? []).not.toContain('fromTicket');
  });
});

describe('Train no. with the PNR kept on the phone, and the tick', () => {
  const byNumber = () => call('POST', '/trips', { trains: [{ trainNo: '12676', date: D, from: 'CBE', to: 'ED', pnr: PNR }] });
  it('the PNR is kept as pending; the tick attaches it when the lookup works (class, status), and the note goes', async () => {
    const c = await byNumber();
    expect(c.status).toBe(201);
    let v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs[0].pnrPending).toBe(true);
    expect(v.dataNotes).toContain('pnrPending');
    expect(JSON.stringify(v)).not.toContain(PNR);
    // still not there: tried, and not again for 10 minutes
    await tick();
    expect(pnrStatus).toHaveBeenCalledTimes(1);
    expect(pnrStatus).toHaveBeenCalledWith(PNR, expect.objectContaining({ timeoutMs: expect.any(Number) }));
    await tick();
    expect(pnrStatus).toHaveBeenCalledTimes(1);
    const t = (await load(c.body.token))!;
    expect(pendingPnrDue(t)).toBe(false);
    expect(pendingPnrDue(t, Date.now() + PNR_RETRY_EVERY)).toBe(true);
    // ten minutes on, the booking has appeared
    pnrStatus.mockImplementation(async (p: string) => kovai(p) as any);
    vi.useFakeTimers({ now: Date.now() + PNR_RETRY_EVERY + 1000, toFake: ['Date'] });
    await tick();
    const after = (await load(c.body.token))!.legs[0];
    expect(after).toMatchObject({ pnr: PNR, cls: '2S', bookingStatus: 'CNF' });
    expect(after.pendingPnr).toBeUndefined();
    v = (await call('GET', `/trips/${c.body.token}`)).body;
    expect(v.legs[0].pnr).toBe('••••29');
    expect(v.legs[0].pnrPending).toBeUndefined();
    expect(v.dataNotes ?? []).not.toContain('pnrPending');
  });
  it('a PNR for another train is never applied: the note stays and it is not asked again', async () => {
    const c = await byNumber();
    pnrStatus.mockImplementation(async (p: string) => ({ ...kovai(p), trainNo: '12675' }) as any);
    const log = vi.spyOn(console, 'log');
    const t = (await load(c.body.token))!;
    expect(await retryPendingPnrs(t)).toBe(1);
    expect(t.legs[0]).toMatchObject({ trainNo: '12676', pendingPnr: PNR, pnrMismatch: true });
    expect(t.legs[0].pnr).toBeUndefined();
    expect(pendingPnrDue(t, Date.now() + 60 * PNR_RETRY_EVERY)).toBe(false);
    expect(log.mock.calls.flat().join(' ')).toMatch(/pnr ••••29 names train 12675/);
    expect(log.mock.calls.flat().join(' ')).not.toContain(PNR);
    log.mockRestore();
  });
  it('no retries after the journey ends, and never for the demo', async () => {
    const c = await byNumber();
    const t = (await load(c.body.token))!;
    expect(pendingPnrDue(t, t.legs[0].schedArr + 1)).toBe(false);
    const demo = await call('POST', '/trips', { demo: true });
    const d = (await load(demo.body.token))!;
    d.legs[0].pendingPnr = PNR;
    expect(await retryPendingPnrs(d)).toBe(0);
  });
});

describe('ticket picture or e-ticket PDF', () => {
  const reply = (obj: unknown) => fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] }) }));
  it('PDF: sent as a document; the read details build the trip when the PNR lookup fails', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    reply({ tickets: [{ pnr: PNR, trainNo: '12676', trainName: 'KOVAI SF EXP', date: D, from: 'CBE', to: 'ED', dep: '15:15', arr: '16:40', cls: '2S' }] });
    const c = await call('POST', '/trips', { image: 'data:application/pdf;base64,JVBERi0xLjQK' });
    expect(c.status).toBe(201);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQK' } });
    const leg = (await load(c.body.token))!.legs[0];
    expect(leg).toMatchObject({ trainNo: '12676', from: 'CBE', to: 'ED', schedDep: istToEpoch(D, '15:15'), schedArr: istToEpoch(D, '16:40'), pendingPnr: PNR, fromTicket: true });
  });
  it('screenshot with the PNR only, lookup failing: the pnr-pending answer (never a guessed train)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    reply({ tickets: [{ pnr: PNR, trainNo: '12676' }] });
    const r = await call('POST', '/trips', { image: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(r.status).toBe(502);
    expect(r.body.code).toBe('pnr-pending');
    // the phone never typed it: the full PNR comes back (params.keep) so the Train no. tab can send it with the train
    expect(r.body.params).toEqual({ pnr: '••••29', keep: PNR });
  });
  it('fields of the wrong shape from the model are dropped', async () => {
    const { parseTicketJson } = await import('./llm');
    expect(parseTicketJson('{"tickets":[{"pnr":"12345","trainNo":"12676","date":"19-12-2026","from":"Coimbatore","to":"ED","dep":"3 pm","cls":"second"}]}')).toEqual([{ trainNo: '12676', to: 'ED' }]);
    expect(parseTicketJson('NONE')).toEqual([]);
  });
});

describe('Add a train to a trip with a pending PNR', () => {
  it('two legs without a confirmed PNR are not taken for duplicates', async () => {
    const c = await call('POST', '/trips', { trains: [{ trainNo: '12676', date: D, from: 'CBE', to: 'TUP' }] });
    const r = await call('POST', `/trips/${c.body.token}/legs`, { text: SMS.replace('CBE-ED', 'TUP-ED').replace('Boarding at CBE', 'Boarding at TUP').replace('DP:15:15', 'DP:15:50') });
    expect(r.status).toBe(200);
    expect((await load(c.body.token))!.legs.map((l) => `${l.from}-${l.to}`)).toEqual(['CBE-TUP', 'TUP-ED']);
  });
});

describe('pending PNR retries stay inside the RailKit budget', () => {
  const byNumber = () => call('POST', '/trips', { trains: [{ trainNo: '12676', date: D, from: 'CBE', to: 'ED', pnr: PNR }] });
  it('backs off: 10 min for 2 h, then 12 h, then 30 min from 12 h before departure', async () => {
    const t = (await load((await byNumber()).body.token))!;
    const l = t.legs[0];
    const dep = l.schedDep;
    l.pendingSince = dep - 3 * 86_400_000;
    expect(pnrRetryGap(l, l.pendingSince + 60_000)).toBe(PNR_RETRY_EVERY);
    expect(pnrRetryGap(l, l.pendingSince + 3 * 3_600_000)).toBe(12 * 3_600_000);
    expect(pnrRetryGap(l, dep - 3_600_000)).toBe(30 * 60_000);
  });
  it('a definite not-found for over a day stops the retries', async () => {
    const tok = (await byNumber()).body.token;
    pnrStatus.mockImplementation(notFound as any);
    const t = (await load(tok))!;
    const t0 = Date.now();
    expect(await retryPendingPnrs(t, t0)).toBe(1);
    expect(t.legs[0]).toMatchObject({ notFoundSince: t0, pendingTries: 1 });
    expect(t.legs[0].pnrStopped).toBeUndefined();
    await retryPendingPnrs(t, t0 + 86_400_000 + 60_000);
    expect(t.legs[0].pnrStopped).toBe('not-found');
    expect(pendingPnrDue(t, t0 + 2 * 86_400_000)).toBe(false);
  });
  it('an unavailable answer in between restarts the not-found clock', async () => {
    const t = (await load((await byNumber()).body.token))!;
    pnrStatus.mockImplementation(notFound as any);
    const t0 = Date.now();
    await retryPendingPnrs(t, t0);
    pnrStatus.mockImplementation(async () => null);
    await retryPendingPnrs(t, t0 + 3_600_000);
    expect(t.legs[0].notFoundSince).toBeUndefined();
  });
  it('stops after PNR_MAX_TRIES lookups', async () => {
    const t = (await load((await byNumber()).body.token))!;
    t.legs[0].pendingTries = PNR_MAX_TRIES - 1;
    await retryPendingPnrs(t);
    expect(t.legs[0].pnrStopped).toBe('tries');
    expect(pendingPnrDue(t, Date.now() + 86_400_000)).toBe(false);
  });
  it('the RailKit pause or budget is not counted as a try, and stops the pass', async () => {
    const t = (await load((await byNumber()).body.token))!;
    t.legs.push({ ...t.legs[0], id: 'L2' });
    pnrStatus.mockImplementation((async (_p: string, o?: any) => { o?.onFail?.({ ok: false, why: 'unavailable', reason: 'budget' }); return null; }) as any);
    expect(await retryPendingPnrs(t, Date.now(), 5)).toBe(1);
    expect(pnrStatus).toHaveBeenCalledTimes(1);
    expect(t.legs[0].pendingTries).toBeUndefined();
  });
  it('no lookup starts without 3 s left, and each is cut at the time left', async () => {
    const t = (await load((await byNumber()).body.token))!;
    expect(await retryPendingPnrs(t, Date.now(), 5, Date.now() + 2_000)).toBe(0);
    expect(pnrStatus).not.toHaveBeenCalled();
    await retryPendingPnrs(t, Date.now(), 5, Date.now() + 6_000);
    expect(pnrStatus.mock.calls[0][1]!.timeoutMs).toBeLessThanOrEqual(6_000);
  });
  it('a PNR naming another train: the note says it could not be confirmed (en and code)', async () => {
    const tok = (await byNumber()).body.token;
    pnrStatus.mockImplementation(async (p: string) => ({ ...kovai(p), trainNo: '12675' }) as any);
    await tick();
    const v = (await call('GET', `/trips/${tok}`)).body;
    expect(v.dataNotes).toContain('pnrUnchecked');
    expect(v.dataNotes).not.toContain('pnrPending');
    expect(v.dataNote).toContain(PNR_UNCHECKED_NOTE.slice(0, -1));
  });
});
