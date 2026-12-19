// Proactive WhatsApp alerts (notify.ts): who gets them, free text inside the 24-hour window, the template after it, never twice.
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const posts: any[] = [];
globalThis.fetch = (async (url: string, init: any) => {
  if (!String(url).startsWith('https://graph.test/')) throw new Error('offline in tests');
  posts.push(JSON.parse(init.body));
  return { ok: true, status: 200, text: async () => '{}' };
}) as any;

import { store } from './testing/memdb';
const { handler } = await import('./handlers/api');
const { notify } = await import('./notify');
const { upsertUser } = await import('./accounts');
import type { Alert } from '@nama/engine';

const M = 60_000, H = 3_600_000;
const PHONE = '+919876543210', FROM = '919876543210';
const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
  const r: any = await handler({ requestContext: { http: { method } }, headers, rawPath: '/api' + path, body: body === undefined ? undefined : JSON.stringify(body), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body };
};
async function signIn(phone = PHONE) {
  const s = await call('POST', '/auth/start', { phone });
  await call('POST', '/whatsapp', { entry: [{ changes: [{ value: { messages: [{ from: phone.slice(1), text: { body: s.body.waText } }] } }] }] });
  const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
  return { authorization: `Bearer ${v.body.idToken}` };
}
const level = (from: Alert['from'], to: Alert['to']): Alert => ({ key: 'L1>L2', at: 'LKO', from, to, kind: 'worse', reason: 'Train DEMO1 is 40 min late.', time: Date.now() });
const arrival = (etaAt = Date.now() + 20 * M): Alert => ({ key: 'arrive:DEMO1>LKO:20', at: 'LKO', from: 'green', to: 'green', kind: 'arrival', reason: 'Lucknow in about 20 min.', time: Date.now(), arrival: { code: 'LKO', name: 'Lucknow', minutes: 20, threshold: 20, etaAt, final: false } });
const sentTo = (n: number) => posts.slice(n);

describe('WhatsApp alerts', () => {
  beforeEach(() => { store.clear(); posts.length = 0; delete process.env.WA_TEMPLATE; });

  it('the owner gets alerts only while opted in; free text inside 24 h of their last message', async () => {
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    expect(await notify(token, level('green', 'amber'))).not.toContain('whatsapp'); // waOptIn starts off
    await upsertUser(PHONE, { waOptIn: true });
    const n = posts.length;
    expect(await notify(token, level('green', 'amber'))).toEqual(['whatsapp']);
    expect(sentTo(n)).toEqual([{ messaging_product: 'whatsapp', to: FROM, type: 'text', text: { body: `Demo trip (sample data)\n🟡 Tight · LKO\nTrain DEMO1 is 40 min late.\nhttps://app.test/t/${token}`, preview_url: true } }]);
  });

  it('an account made by email sign-in (number never proven on WhatsApp) gets no WhatsApp, and cannot opt in through /me/prefs', async () => {
    const st = await call('POST', '/auth/start', { phone: PHONE, email: 'a@b.in' });
    const { devLast } = await import('./devmail');
    const code = /\d{6}/.exec(devLast('a@b.in')!.text)![0];
    const v = await call('POST', '/auth/verify', { loginId: st.body.loginId, code });
    const a = { authorization: `Bearer ${v.body.idToken}` };
    expect((await call('POST', '/me/prefs', { waOptIn: true }, a)).body.waOptIn).toBe(false);
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true }); // even if it were on
    expect(await notify(token, level('green', 'amber'))).not.toContain('whatsapp');
  });

  it('the same alert is sent once (tick and page read at the same moment); a new change of level is sent', async () => {
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true });
    expect(await notify(token, level('green', 'amber'))).toEqual(['whatsapp']);
    expect(await notify(token, level('green', 'amber'))).toEqual([]);
    expect(await notify(token, level('amber', 'orange'))).toEqual(['whatsapp']);
    expect(await notify(token, level('orange', 'amber'))).toEqual(['whatsapp']);
    expect(await notify(token, level('amber', 'orange'))).toEqual(['whatsapp']); // worse again after it eased: a real new alert
    expect(await notify(token, arrival())).toEqual(['whatsapp']);
    expect(await notify(token, arrival())).toEqual([]);
    expect(await notify(token, arrival(Date.now() + 60 * M))).toEqual(['whatsapp']); // the station re-armed: ETA moved out and back
  });

  it('outside 24 h: the approved template if WA_TEMPLATE is set, else skipped with a masked log line', async () => {
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true, waLastInbound: Date.now() - 25 * H });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const n = posts.length;
    expect(await notify(token, arrival())).toEqual([]);
    expect(posts.length).toBe(n);
    expect(log.mock.calls.map((c) => c.join(' '))).toContain('wa alert skipped ••••••3210 outside the 24 h window and no WA_TEMPLATE');
    log.mockRestore();
    process.env.WA_TEMPLATE = 'trip_alert';
    expect(await notify(token, arrival())).toEqual(['whatsapp']);
    expect(posts[n].template.name).toBe('trip_alert');
    expect(posts[n].template.components[0].parameters.map((p: any) => p.text)).toEqual(['🚉 Lucknow · 20 min (demo)', 'Lucknow in about 20 min. Get ready to get down.', `https://app.test/t/${token}`]);
  });

  it('a trip claimed into the account follows its opt-in; a number that sent the trip code gets alerts until STOP', async () => {
    const a = await signIn();
    await upsertUser(PHONE, { waOptIn: true });
    const anon = (await call('POST', '/trips', { demo: true })).body; // made before signing in, no owner
    expect((await call('POST', '/me/claim', { tokens: [anon.token] }, a)).body.claimed).toBe(1);
    expect(store.has(`TRIP#${anon.token}|WA#${FROM}`)).toBe(true);
    expect(await notify(anon.token, level('green', 'orange'))).toEqual(['whatsapp']);
    // no account: a trip code sent from the phone (PHONE# link + WA# row); STOP sets optOut on the link
    const other = '919123456789';
    store.set(`TRIP#${anon.token}|WA#${other}`, { pk: `TRIP#${anon.token}`, sk: `WA#${other}`, phone: other });
    store.set(`PHONE#${other}|META`, { pk: `PHONE#${other}`, sk: 'META', token: anon.token, waLastInbound: Date.now() });
    const n = posts.length;
    expect(await notify(anon.token, level('orange', 'red'))).toEqual(['whatsapp', 'whatsapp']);
    expect(sentTo(n).map((p) => p.to).sort()).toEqual([other, FROM].sort());
    store.get(`PHONE#${other}|META`).optOut = true;
    expect(await notify(anon.token, level('red', 'orange'))).toEqual(['whatsapp']);
    for (const p of posts) expect(JSON.stringify({ ...p, to: undefined })).not.toMatch(/\b\d{10}\b/); // no PNR in any alert
  });
});

describe('weather watch alerts (weather.ts calls notifyWeather once per change of forecast level)', () => {
  beforeEach(() => { store.clear(); posts.length = 0; delete process.env.WA_TEMPLATE; });
  const item = { text: 'Dense fog forecast near Kanpur Central around 4 AM.', textHi: 'Kanpur Central के पास सुबह 4 बजे के आसपास घने कोहरे का अनुमान।' };

  it('one line and the link on WhatsApp, worded as a risk; the same change is never sent twice to a number', async () => {
    const { notifyWeather } = await import('./notify');
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true });
    const n = posts.length;
    expect(await notifyWeather(token, { seq: 1, from: 'none', level: 'warning', item })).toEqual(['whatsapp']);
    expect(sentTo(n)).toEqual([{ messaging_product: 'whatsapp', to: FROM, type: 'text', text: { body: `Demo trip (sample data)\nWeather warning: Dense fog forecast near Kanpur Central around 4 AM. A risk, not a certain delay.\nhttps://app.test/t/${token}`, preview_url: true } }]);
    expect(await notifyWeather(token, { seq: 1, from: 'none', level: 'warning', item })).toEqual([]);
    expect(await notifyWeather(token, { seq: 2, from: 'warning', level: 'none' })).toEqual(['whatsapp']);
    expect(posts[posts.length - 1].text.body).toContain('Weather watch cleared: The forecast along your route no longer shows fog');
    // a level alert for the same trip is not held back by a weather message (separate keys)
    expect(await notify(token, level('green', 'amber'))).toEqual(['whatsapp']);
    for (const p of posts) expect(JSON.stringify({ ...p, to: undefined })).not.toMatch(/\b\d{10}\b/);
  });

  it('the landslide / flood watch is push only: no WhatsApp', async () => {
    const { notifyWeather } = await import('./notify');
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true });
    const n = posts.length;
    for (const kind of ['landslide', 'flood']) expect(await notifyWeather(token, { seq: 1, from: 'none', level: 'watch', item: { ...item, kind } })).toEqual([]);
    expect(posts.length).toBe(n);
    expect(await notifyWeather(token, { seq: 1, from: 'none', level: 'watch', item: { ...item, kind: 'fog' } })).toEqual(['whatsapp']);
  });

  it('Hindi for a Hindi trip; the template outside the 24 h window', async () => {
    const { notifyWeather, weatherLines } = await import('./notify');
    expect(weatherLines({ seq: 1, from: 'none', level: 'watch', item }, 'hi')).toEqual({ title: 'मौसम पर नज़र', body: `${item.textHi} यह एक जोखिम है, पक्की देरी नहीं।` });
    const a = await signIn();
    const token = (await call('POST', '/trips', { demo: true }, a)).body.token;
    await upsertUser(PHONE, { waOptIn: true, waLastInbound: Date.now() - 25 * H });
    process.env.WA_TEMPLATE = 'trip_alert';
    const n = posts.length;
    expect(await notifyWeather(token, { seq: 1, from: 'none', level: 'watch', item }, 'hi')).toEqual(['whatsapp']);
    expect(posts[n].template.components[0].parameters.map((p: any) => p.text)).toEqual(['मौसम पर नज़र (demo)', `${item.textHi} यह एक जोखिम है, पक्की देरी नहीं।`, `https://app.test/t/${token}`]);
  });
});
