// WhatsApp bot through the real webhook route with fake Cloud API payloads. Every message the bot sends is captured at
// the Graph API (fetch) and checked: no PNR, coach/berth or passenger name, ever.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
delete process.env.WA_TEMPLATE;
process.env.LLM_PROVIDER = 'off';
process.env.APP_URL = 'https://app.test';
process.env.WA_TOKEN = 'test-token';
process.env.WA_PHONE_ID = '123';
process.env.WA_API_BASE = 'https://graph.test';
vi.mock('./db', () => import('./testing/memdb'));
vi.mock('./rail', async (orig) => ({ ...(await orig<typeof import('./rail')>()), schedule: vi.fn(), pnrStatus: vi.fn(), liveFeed: vi.fn() }));
vi.mock('./llm', async (orig) => ({ ...(await orig<typeof import('./llm')>()), ask: vi.fn(async () => null) }));

type Post = { to: string; type: string; body: any };
const posts: Post[] = [];
globalThis.fetch = (async (url: string, init: any) => {
  if (!String(url).startsWith('https://graph.test/')) throw new Error('offline in tests');
  const b = JSON.parse(init.body);
  posts.push({ to: b.to, type: b.type, body: b });
  return { ok: true, status: 200, text: async () => '{}' };
}) as any;

import { store } from './testing/memdb';
const rail = await import('./rail');
const llm = await import('./llm');
const { handler } = await import('./handlers/api');
const { load, createTrip } = await import('./trips');
const { notify } = await import('./notify');
const { getUser, linkTrips, upsertUser } = await import('./accounts');
const { addDays, istDate } = await import('./search');
const { dayLabel, keywordIntent } = await import('./bot');
const { istTime } = await import('@nama/engine');

const M = 60_000, H = 3_600_000, DAY = 86_400_000;
const FROM = '919876543210', PHONE = '+919876543210';
const PNR = '2412345691';
const SMS = `PNR:${PNR},TRN:12554,DOJ:24-12-26,SL,NDLS-LJN,Dep:19:50,RAMESH KUMAR,S4 32,Fare:450`;

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
type In = string | { buttonId: string; title: string } | { listId: string; title: string };
const payload = (from: string, m: In, id?: string) => {
  const msg: any = { from, ...(id ? { id } : {}) };
  if (typeof m === 'string') Object.assign(msg, { type: 'text', text: { body: m } });
  else if ('buttonId' in m) Object.assign(msg, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: m.buttonId, title: m.title } } });
  else Object.assign(msg, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: m.listId, title: m.title } } });
  return { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { messaging_product: 'whatsapp', messages: [msg] } }] }] };
};
/** Send one message; returns what the bot sent back. */
async function wa(m: In, from = FROM, id?: string): Promise<Post[]> {
  const n = posts.length;
  expect((await call('POST', '/whatsapp', payload(from, m, id))).status).toBe(200);
  return posts.slice(n);
}
const textOf = (p: Post) => p.body.text?.body ?? p.body.interactive?.body?.text ?? '';
const buttons = (p: Post) => p.body.interactive?.action?.buttons?.map((b: any) => b.reply.title);
const MENU = ['Track my trip', 'Add a PNR', 'Other questions'];

async function signIn(from = FROM) {
  const s = await call('POST', '/auth/start', { phone: '+' + from });
  await wa(s.body.waText, from);
  const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
  expect(v.status).toBe(200);
  return { authorization: `Bearer ${v.body.idToken}` };
}

// timetables relative to now, so a trip can be "on the way"
const stop = (code: string, name: string, lat: number, lon: number, arr?: number, dep?: number) => ({ code, name, lat, lon, arr, dep });
let T0 = Date.now();
const live: Record<string, () => any> = {
  // New Delhi 3 h ago -> Kanpur -> Lucknow Jn in 2 h
  '12554': () => ({ source: 'railkit', runDate: istDate(T0 - 3 * H), stops: [stop('NDLS', 'NEW DELHI', 28.64, 77.22, undefined, T0 - 3 * H), stop('CNB', 'KANPUR CENTRAL', 26.45, 80.35, T0 - 30 * M, T0 - 25 * M), stop('LJN', 'LUCKNOW JN', 26.83, 80.92, T0 + 2 * H, T0 + 2 * H + 10 * M)] }),
  // Lucknow Jn in 3 h -> Darbhanga
  '15211': () => ({ source: 'railkit', runDate: istDate(T0 + 3 * H), stops: [stop('LJN', 'LUCKNOW JN', 26.83, 80.92, undefined, T0 + 3 * H), stop('DBG', 'DARBHANGA JN', 26.16, 85.91, T0 + 12 * H, undefined)] }),
};
/** A future train on day `ymd`: leaves at 19:50 IST, arrives 8 h later. */
const later = (no: string, from: string, to: string, ymd: string) => {
  const dep = rail.istToEpoch(ymd, '19:50');
  return { source: 'railkit', runDate: ymd, stops: [stop(from, from, 28.64, 77.22, undefined, dep), stop(to, to, 26.16, 85.91, dep + 8 * H, undefined)] };
};
const D6 = istDate(Date.now() + 6 * DAY), D9 = addDays(D6, 3);
const FUTURE: Record<string, (d: string) => any> = { '12561': (d) => later('12561', 'NDLS', 'DBG', d), '12562': (d) => later('12562', 'DBG', 'NDLS', d) };

async function onTheWay(owner?: string) {
  T0 = Date.now();
  const r = await createTrip({ trains: [{ trainNo: '12554', date: istDate(T0 - 3 * H), from: 'NDLS', to: 'LJN' }, { trainNo: '15211', date: istDate(T0 + 3 * H), from: 'LJN', to: 'DBG' }], owner });
  expect(r.trips).toHaveLength(1);
  if (owner) await linkTrips(owner, [r.token]); // as POST /trips does when signed in
  return r.token;
}
const observe = async (token: string, trainNo: string, delayMin: number, at = Date.now() - 5 * M) =>
  store.set(`TRIP#${token}|OBS#${new Date(at).toISOString()}#${trainNo}`, { pk: `TRIP#${token}`, sk: `OBS#${new Date(at).toISOString()}#${trainNo}`, obs: { trainNo, at, delayMin, source: 'feed' } });

describe('whatsapp bot', () => {
  beforeEach(() => {
    store.clear(); posts.length = 0; process.env.LOCAL_DB = '1'; delete process.env.WA_TEMPLATE;
    vi.mocked(rail.schedule).mockReset().mockImplementation(async (no: string, d: string) => live[no]?.() ?? FUTURE[no]?.(d) ?? null);
    vi.mocked(rail.pnrStatus).mockReset().mockResolvedValue(null);
    vi.mocked(llm.ask).mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    // the rule for every test: nothing the bot sends carries a PNR, a coach/berth or a passenger name
    for (const p of posts) {
      const content = JSON.stringify({ ...p.body, to: undefined });
      expect(content).not.toMatch(/\b\d{10}\b/);
      expect(content).not.toMatch(/RAMESH|KUMAR/i);
      expect(content).not.toMatch(/\bS4[\s/-]?32\b/);
    }
  });

  it('unknown number: log-in link; a trip code still links the number and answers with the trip link', async () => {
    const [r] = await wa('hi', '911111111111');
    expect(textOf(r)).toBe('Log in with this number at https://app.test/login to see your trips here. Or send the trip code from the app (like NR-ABCD).');
    expect(r.to).toBe('911111111111');
    const c = (await call('POST', '/trips', { demo: true })).body;
    const [linked] = await wa(`Hi, my code is ${c.code}`, '911111111111');
    expect(textOf(linked)).toMatch(/^You will get alerts for this trip here\. Send STOP to stop them\.\nDemo trip \(sample data\)\. 🟢 On track · change at Lucknow\./);
    expect(textOf(linked)).toContain(`https://app.test/t/${c.token}`);
    expect(store.has(`TRIP#${c.token}|WA#911111111111`)).toBe(true);
    const [late] = await wa('how late is it?', '911111111111');
    expect(textOf(late)).toMatch(/^Demo trip \(sample data\)\. Train DEMO1 is on time \(checked .+\)\.\nhttps:\/\/app\.test\/t\//);
    const [bad] = await wa('NR-ZZZZ', '911111111111');
    expect(textOf(bad)).toMatch(/trip code was not found/);
  });

  it('LOGIN code: signs in through auth, and the bot sends nothing else', async () => {
    const s = await call('POST', '/auth/start', { phone: '98765 43210' });
    const sent = await wa(s.body.waText);
    expect(sent.map(textOf)).toEqual(['You are signed in to Nama Rail. Go back to the app.']);
    expect((await call('POST', '/auth/verify', { loginId: s.body.loginId })).status).toBe(200);
    expect((await getUser(PHONE))!.waLastInbound).toBeGreaterThan(0);
  });

  it('greeting with no trips: menu buttons, a nudge to turn alerts on', async () => {
    await signIn();
    const [r] = await wa('Hello!');
    expect(r.type).toBe('interactive');
    expect(buttons(r)).toEqual(MENU);
    expect(textOf(r)).toBe('Welcome to Nama Rail. You have no upcoming trips. Add a PNR to start.\nSend START to get alerts here.');
    const [none] = await wa({ buttonId: 'menu:track', title: 'Track my trip' });
    expect(textOf(none)).toMatch(/no upcoming trips/);
  });

  it('greeting with one trip leads with its status, then the menu (Hindi greeting too)', async () => {
    const a = await signIn();
    const c = (await call('POST', '/trips', { demo: true }, a)).body;
    const [r] = await wa('नमस्ते');
    expect(buttons(r)).toEqual(MENU);
    expect(textOf(r)).toMatch(new RegExp(`^Demo trip \\(sample data\\)\\. 🟢 On track · change at Lucknow\\.\\nTrain DEMO1 (is at Aligarh[^,]*|is between Aligarh[^,]+), on time \\(checked .+\\)\\.\\nhttps://app\\.test/t/${c.token}\\n\\nWhat would you like to do\\?\\nSend START to get alerts here\\.$`));
    // Track my trip with one trip goes straight to its status
    const [s] = await wa({ buttonId: 'menu:track', title: 'Track my trip' });
    expect(s.type).toBe('text');
    expect(textOf(s)).toContain(`https://app.test/t/${c.token}`);
  });

  it('greeting with many trips; Track my trip lists them; picking one shows its status and later questions are about it', async () => {
    const a = await signIn();
    await onTheWay(PHONE);
    const t2 = (await call('POST', '/trips', { trains: [{ trainNo: '12561', date: D6, from: 'NDLS', to: 'DBG' }] }, a)).body.token;
    const t3 = (await call('POST', '/trips', { trains: [{ trainNo: '12562', date: D9, from: 'DBG', to: 'NDLS' }] }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true });
    const [g] = await wa('hey');
    expect(textOf(g)).toBe('Welcome back. You have 3 upcoming trips. Tap Track my trip to pick one.');
    const [list] = await wa({ buttonId: 'menu:track', title: 'Track my trip' });
    expect(list.body.interactive.type).toBe('list');
    const rows = list.body.interactive.action.sections[0].rows;
    expect(rows.map((r: any) => r.title)).toEqual(['New Delhi → Darbhanga', 'New Delhi → Darbhanga', 'Darbhanga → New Delhi']);
    expect(rows[0].description).toMatch(/, on the way$/); // the trip on the way comes first
    const dep2 = rail.istToEpoch(D6, '19:50');
    expect(rows[1]).toEqual({ id: `trip:${t2}`, title: 'New Delhi → Darbhanga', description: `${dayLabel(dep2)}, starts in ${Math.round(Math.round((dep2 - Date.now()) / H) / 24)} days` });
    expect(rows[1].description).toMatch(/^\w{3} \d{1,2} \w{3}, starts in \d days$/);
    const [s] = await wa({ listId: `trip:${t3}`, title: 'Darbhanga → New Delhi' });
    expect(textOf(s)).toMatch(new RegExp(`^Darbhanga → New Delhi, ${dayLabel(rail.istToEpoch(D9, '19:50'))}: train 12562 leaves Darbhanga Jn at 7:50 PM \\(in \\d+ days\\)\\.\\nTracking starts 2 h before the train\\.\\nhttps://app\\.test/t/${t3}$`));
    const [q] = await wa('when do I leave?');
    expect(textOf(q)).toContain(`/t/${t3}`); // the trip picked last
    // a forged list reply for a trip that is not this number's is refused
    const other = (await call('POST', '/trips', { demo: true })).body.token;
    const [no] = await wa({ listId: `trip:${other}`, title: 'x' });
    expect(textOf(no)).toMatch(/no longer in your list/);
  });

  it('Add a PNR in chat: waits for the PNR or SMS, makes a trip owned by this number, never repeats the PNR', async () => {
    await signIn();
    const dep = rail.istToEpoch('2026-12-24', '19:50');
    vi.mocked(rail.pnrStatus).mockResolvedValue({ pnr: PNR, trainNo: '12554', trainName: 'Vaishali Exp', from: 'NDLS', to: 'LJN', date: '2026-12-24', schedDep: dep, cls: 'SL' });
    vi.mocked(rail.schedule).mockImplementation(async () => ({ source: 'railkit', runDate: '2026-12-24', stops: [stop('NDLS', 'NEW DELHI', 28.64, 77.22, undefined, dep), stop('LJN', 'LUCKNOW JN', 26.83, 80.92, dep + 8 * H, undefined)] }));
    const [ask] = await wa({ buttonId: 'menu:add', title: 'Add a PNR' });
    expect(textOf(ask)).toBe('Send your 10-digit PNR, or paste the booking SMS. I will not repeat it back.');
    const [again] = await wa('hello there');
    expect(textOf(again)).toMatch(/does not look like a PNR/);
    const sent = await wa(SMS);
    expect(sent.map(textOf)[0]).toBe('Looking up your ticket. This takes a few seconds.');
    const done = textOf(sent[1]);
    expect(done).toMatch(/^Trip added\. Tracking starts 2 h before the train\.\nNew Delhi → Lucknow Jn, Thu 24 Dec: https:\/\/app\.test\/t\/[A-Za-z0-9]{16}\nSend START to get alerts here\.$/);
    const token = /\/t\/([A-Za-z0-9]{16})/.exec(done)![1];
    expect((await load(token))!.owner).toBe(PHONE);
    expect(store.has(`TRIP#${token}|WA#${FROM}`)).toBe(true);
    expect(rail.pnrStatus).toHaveBeenCalledWith(PNR, expect.objectContaining({ timeoutMs: expect.any(Number) }));
    // the wait is over: the next message is a question, not a PNR
    const [after] = await wa('where is my train?');
    expect(textOf(after)).toContain(`/t/${token}`);
    // a PNR the train API cannot find: the masked error, and the bot keeps waiting
    vi.mocked(rail.pnrStatus).mockResolvedValue(null);
    await wa({ buttonId: 'menu:add', title: 'Add a PNR' });
    const failed = await wa('2412345699');
    expect(textOf(failed[1])).toMatch(/couldn't check PNR ••••99 yet .*Paste the booking SMS here/);
    expect(textOf(failed[1])).not.toMatch(/demo/i);
  });

  it('mid-journey questions are answered from the data: how late, where, the connection, when do I reach', async () => {
    await signIn();
    const token = await onTheWay(PHONE);
    await observe(token, '12554', 95);
    const [late] = await wa('how late?');
    expect(textOf(late)).toBe(`Train 12554 is 1 h 35 min late (checked ${istTime(Date.now() - 5 * M)}).\nhttps://app.test/t/${token}`);
    const [where] = await wa('Where is my train');
    expect(textOf(where)).toMatch(/^Train 12554 is between New Delhi and Kanpur Central \(1 h 35 min late, checked .+\)\.\n/);
    const [conn] = await wa('will I make my connection?');
    // arrives T0+2h+95min, the next train leaves T0+3h, 30 min to change at Lucknow Jn: 65 min short
    expect(textOf(conn)).toBe(`🔴 Missed · change at Lucknow Jn: 65 min short. Train 12554 is 1 h 35 min late. Decide by ${istTime(T0 + 2 * H + 95 * M - 60 * M)}.\nhttps://app.test/t/${token}/recovery`);
    const [eta] = await wa('when do I reach Lucknow?');
    expect(textOf(eta)).toBe(`Train 12554 reaches Lucknow Jn around ${istTime(T0 + 2 * H + 95 * M)}, about 1 h 35 min late.\nhttps://app.test/t/${token}`);
    const [status] = await wa('any update');
    expect(textOf(status)).toMatch(/^🔴 Missed · change at Lucknow Jn\. Decide by .+\.\nTrain 12554 is between New Delhi and Kanpur Central, 1 h 35 min late \(checked .+\)\.\nhttps:\/\/app\.test\/t\//);
    const [fam] = await wa('send the link to my family');
    // the read-only family token, never the trip token (which can change the trip)
    const family = (store.get(`TRIP#${token}|META`) as any).family;
    expect(family).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(family).not.toBe(token);
    expect(textOf(fam)).toBe(`Share this view-only link with your family: https://app.test/f/${family}`);
    const [tdr] = await wa('refund?');
    expect(textOf(tdr)).toBe(`If you miss the change at Lucknow Jn, file a TDR on IRCTC for train 15211 by ${istTime(T0 + 2 * H + 95 * M + 3 * H)} (3 h after you arrive).\nhttps://app.test/t/${token}/recovery`);
    const [rooms] = await wa('hotel near station');
    expect(textOf(rooms)).toMatch(/^Stay near Lucknow Jn: the station retiring room first \(needs a confirmed or RAC ticket\), then hotels nearby \(the list is loading\)\.\n.+\/recovery$/);
    expect(store.has('HOTELQ|LJN')).toBe(true);
    store.set('HOTELS#LJN|LIST', { pk: 'HOTELS#LJN', sk: 'LIST', hotels: [{ name: 'Hotel A', lat: 26.83, lon: 80.92, kind: 'hotel', distM: 400, walkMin: 5 }, { name: 'Hotel B', lat: 26.84, lon: 80.93, kind: 'hotel', distM: 1340, walkMin: 17 }] });
    const [rooms2] = await wa('any rooms?');
    expect(textOf(rooms2)).toMatch(/then 2 hotels within 1\.4 km\.\n/);
    const [next] = await wa('next trains?');
    expect(textOf(next)).toMatch(/^Live train search is not available right now\..*\n.+\/recovery$/); // no train API key in tests: honest note, never samples
    const [unknown] = await wa('when do I reach Patna?');
    expect(textOf(unknown)).toMatch(/^I could not find that station on this trip\. Your stations: New Delhi, Lucknow Jn, Darbhanga Jn\./);
  });

  it('the model only sorts the question (intent, trip, station); the answer comes from the data', async () => {
    await signIn();
    await onTheWay(PHONE);
    const future = await createTrip({ trains: [{ trainNo: '12561', date: D6, from: 'NDLS', to: 'DBG' }], owner: PHONE });
    await linkTrips(PHONE, [future.token]);
    vi.mocked(llm.ask).mockResolvedValue('{"intent": "eta_station", "trip": 2, "station": "Darbhanga"}');
    const [r] = await wa(`is ${PNR} late, kab pahunchenge Darbhanga`);
    const dep = rail.istToEpoch(D6, '19:50');
    expect(textOf(r)).toBe(`Train 12561 reaches Darbhanga Jn around ${istTime(dep + 8 * H)} by the timetable. No live reading yet.\nhttps://app.test/t/${future.token}`);
    const [sys, user] = vi.mocked(llm.ask).mock.calls[0];
    expect(sys).toMatch(/JSON/);
    expect(user).toContain('1. New Delhi → Darbhanga');
    expect(user).not.toContain(PNR); // the model never sees a PNR
    // a model answer that is not the expected JSON falls back to keywords
    vi.mocked(llm.ask).mockResolvedValue('Sure! The train is late.');
    const [fb] = await wa('how late is the train');
    expect(textOf(fb)).toBe(`No live reading for train 12561 yet; going by the timetable.\nhttps://app.test/t/${future.token}`); // still the trip asked about last
  });

  it('STOP and START change the opt-in and confirm; alerts follow it', async () => {
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    const alert = (from: any, to: any) => ({ key: 'L1>L2', at: 'LKO', from, to, kind: 'worse' as const, reason: 'Train DEMO1 is 40 min late.', time: Date.now() });
    expect(await notify(token, alert('green', 'amber'))).not.toContain('whatsapp'); // not opted in yet
    const [on] = await wa('START');
    expect(textOf(on)).toMatch(/^Alerts are on\./);
    expect((await getUser(PHONE))!.waOptIn).toBe(true);
    const n = posts.length;
    expect(await notify(token, alert('green', 'amber'))).toContain('whatsapp');
    expect(posts[n].type).toBe('text');
    expect(textOf(posts[n])).toMatch(/^Demo trip \(sample data\)\n🟡 Tight · LKO\nTrain DEMO1 is 40 min late\.\nhttps:\/\/app\.test\/t\//);
    expect(await notify(token, alert('green', 'amber'))).not.toContain('whatsapp'); // the same alert again (tick and page read at once)
    expect(await notify(token, alert('amber', 'orange'))).toContain('whatsapp');
    const [off] = await wa('stop');
    expect(textOf(off)).toBe('Alerts stopped. You will not get trip alerts here. Send START to turn them on again.');
    expect((await getUser(PHONE))!.waOptIn).toBe(false);
    expect(await notify(token, alert('orange', 'red'))).not.toContain('whatsapp');
  });

  it('a retried webhook (same message id) is answered once; images get a hint', async () => {
    await wa('hi', '911111111111', 'wamid.ABC');
    await wa('hi', '911111111111', 'wamid.ABC');
    expect(posts).toHaveLength(1);
    expect(JSON.stringify([...store.keys()])).not.toContain('911111111111'); // message ids are kept hashed
    await signIn();
    const image = async () => { const n = posts.length; await call('POST', '/whatsapp', { entry: [{ changes: [{ value: { messages: [{ from: FROM, type: 'image', image: { id: 'm1' } }] } }] }] }); return posts.slice(n); };
    const [hint] = await image();
    expect(textOf(hint)).toMatch(/^I can read text messages only\.\nAsk me about your trip/);
    await wa({ buttonId: 'menu:add', title: 'Add a PNR' });
    const [asText] = await image();
    expect(textOf(asText)).toBe('Send the 10-digit PNR as text, or paste the booking SMS.');
  });

  it('without the Meta signature check (no WA_APP_SECRET, not local) the webhook refuses every message: nothing is followed or created', async () => {
    const c = (await call('POST', '/trips', { demo: true })).body;
    delete process.env.LOCAL_DB;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const r: any = await handler({ requestContext: { http: { method: 'POST' } }, headers: {}, rawPath: '/api/whatsapp', body: JSON.stringify(payload(FROM, c.code, 'forged-1')), queryStringParameters: {} } as any);
      expect(r.statusCode).toBe(503);
      const stop: any = await handler({ requestContext: { http: { method: 'POST' } }, headers: {}, rawPath: '/api/whatsapp', body: JSON.stringify(payload(FROM, 'STOP', 'forged-2')), queryStringParameters: {} } as any);
      expect(stop.statusCode).toBe(503);
      expect(store.has(`TRIP#${c.token}|WA#${FROM}`)).toBe(false);
      expect(store.has(`PHONE#${FROM}|META`)).toBe(false);
      expect(posts).toHaveLength(0);
    } finally { warn.mockRestore(); process.env.LOCAL_DB = '1'; }
  });

  it('keyword fallback sorts common questions', () => {
    expect(['how late?', 'Where is my train', 'will I make my connection?', 'when do I reach Lucknow?', 'next trains', 'Rooms near station', 'My options', 'refund', 'share with family', 'stop alerts please', 'Status', 'ट्रेन कितनी लेट है', 'help'].map(keywordIntent))
      .toEqual(['late', 'where', 'connection', 'eta_station', 'next_trains', 'hotels', 'next_trains', 'refund', 'family_link', 'stop', 'status', 'late', 'help']);
  });
});
