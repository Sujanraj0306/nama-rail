// WhatsApp updates through Twilio (twilio.ts): webhook signature, per-trip switch, trial number, cap, 24 h window,
// STOP / START, no PNR. A fake Twilio client records what would be sent; nothing reaches Twilio.
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.LOCAL_DB = '1';
process.env.APP_URL = 'https://app.test';
process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';
delete process.env.COGNITO_POOL_ID;
delete process.env.WA_APP_SECRET;
delete process.env.TWILIO_WA_CONTENT_SID;
process.env.LLM_PROVIDER = 'off';
vi.mock('./db', () => import('./testing/memdb'));
globalThis.fetch = (async () => { throw new Error('offline in tests'); }) as any;
import { store } from './testing/memdb';

const { handler } = await import('./handlers/api');
const tw = await import('./twilio');
const { resetFlags } = await import('./flags');
const { put } = await import('./db');

const TRIAL = '919876543210', OTHER = '919123456789';
let sent: Record<string, string>[] = [];
const fake = { messages: async (p: Record<string, string>) => { sent.push(p); return { ok: true, sid: 'SM' + sent.length }; } };

const call = async (method: string, path: string, body?: any, headers: Record<string, string> = {}, raw?: string) => {
  const r: any = await handler({ requestContext: { http: { method, sourceIp: '203.0.113.9' } }, headers, rawPath: '/api' + path, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), queryStringParameters: {} } as any);
  return { status: r.statusCode as number, body: r.body?.startsWith('{') ? JSON.parse(r.body) : r.body, headers: r.headers };
};
const URL = 'https://app.test/api/twilio/whatsapp';
let seq = 0;
async function inbound(from: string, text: string, sig?: string | null) {
  const params: Record<string, string> = { From: `whatsapp:+${from}`, To: 'whatsapp:+17372508034', Body: text, MessageSid: `SMin${++seq}` };
  const raw = new URLSearchParams(params).toString();
  const s = sig === undefined ? tw.twilioSignature(URL, params, 'test-auth-token') : sig;
  return call('POST', '/twilio/whatsapp', undefined, { 'content-type': 'application/x-www-form-urlencoded', ...(s === null ? {} : { 'x-twilio-signature': s }) }, raw);
}
const waMsg = (from: string, text: string) => ({ entry: [{ changes: [{ value: { messages: [{ from, text: { body: text } }] } }] }] });
async function signIn(phone10: string) {
  const s = await call('POST', '/auth/start', { phone: phone10 });
  await call('POST', '/whatsapp', waMsg('91' + phone10, s.body.waText));
  const v = await call('POST', '/auth/verify', { loginId: s.body.loginId });
  expect(v.status).toBe(200);
  return { authorization: `Bearer ${v.body.idToken}` };
}

beforeEach(async () => {
  store.clear(); sent = []; resetFlags();
  tw.setTwilioClient(fake);
  delete process.env.TWILIO_WA_CONTENT_SID; delete process.env.TWILIO_WA_DAILY_CAP;
  await put({ pk: 'CONFIG', sk: 'FLAGS', waProvider: 'twilio', waTrialNumber: '+' + TRIAL });
  await put({ pk: 'TRIP#tok1', sk: 'META', token: 'tok1' });
});

describe('Twilio webhook signature', () => {
  it('valid: empty TwiML; invalid and missing: 401', async () => {
    const ok = await inbound(TRIAL, 'hi');
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('text/xml');
    expect(ok.body).toContain('<Response/>');
    expect((await inbound(TRIAL, 'hi', 'bm90LXRoZS1yaWdodC1vbmU=')).status).toBe(401);
    expect((await inbound(TRIAL, 'hi', null)).status).toBe(401);
  });
  it('matches the documented algorithm (URL + sorted name/value pairs, HMAC-SHA1, base64)', () => {
    const { createHmac } = require('node:crypto');
    const want = createHmac('sha1', 'tok').update('https://x.test/a' + 'Aone' + 'Btwo').digest('base64');
    expect(tw.twilioSignature('https://x.test/a', { B: 'two', A: 'one' }, 'tok')).toBe(want);
  });
});

describe('Twilio bot replies', () => {
  it('replies to the trial number through the Messages API with numbered menus; a number picks a line', async () => {
    await signIn('9876543210');
    await inbound(TRIAL, 'hi');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toMatchObject({ To: `whatsapp:+${TRIAL}`, From: 'whatsapp:+17372508034' });
    expect(sent[0].Body).toMatch(/Reply with a number:\n1\. /);
    sent = [];
    await inbound(TRIAL, '3'); // "Other questions"
    expect(sent[0].Body).toMatch(/Ask me about your trip/);
  });
  it('another number is ignored; provider off ignores everyone', async () => {
    await inbound(OTHER, 'hi');
    expect(sent).toHaveLength(0);
    await put({ pk: 'CONFIG', sk: 'FLAGS', waProvider: 'off', waTrialNumber: '+' + TRIAL }); resetFlags();
    await inbound(TRIAL, 'hi');
    expect(sent).toHaveLength(0);
  });
});

describe('per-trip switch', () => {
  it('signed in only, default off, only the trial number may turn it on', async () => {
    expect((await call('GET', '/me/trips/tok1/whatsapp')).status).toBe(401);
    const me = await signIn('9876543210'), other = await signIn('9123456789');
    expect((await call('GET', '/me/trips/tok1/whatsapp', undefined, me)).body).toEqual({ on: false, allowed: true });
    const o = await call('POST', '/me/trips/tok1/whatsapp', { on: true }, other);
    expect(o.status).toBe(403);
    expect(o.body.error).toBe('WhatsApp updates are in limited testing.');
    expect((await call('GET', '/me/trips/tok1/whatsapp', undefined, other)).body).toEqual({ on: false, allowed: false });
    sent = [];
    const on = await call('POST', '/me/trips/tok1/whatsapp', { on: true }, me);
    expect(on.body).toMatchObject({ on: true, sent: true });
    // one confirmation when it goes on (no message from the tester seen yet: Twilio decides about its window)
    expect(sent).toHaveLength(1);
    expect(sent[0].Body).toMatch(/^Nama Rail updates are on for this trip\.\n.*\/t\/tok1$/);
    expect((await call('POST', '/me/trips/tok1/whatsapp', { on: true }, me)).body.on).toBe(true);
    expect(sent).toHaveLength(1); // already on: no second message
    expect((await call('GET', '/me/trips/nope/whatsapp', undefined, me)).status).toBe(404);
    expect((await call('POST', '/me/trips/tok1/whatsapp', { on: false }, me)).body.on).toBe(false);
  });
  it('alerts go only when the switch is on', async () => {
    await tw.recordInbound(TRIAL, 'hi');
    const m = { text: 'Tight: 20 min to change at Lucknow\nhttps://app.test/t/tok1', title: 'Tight', link: 'https://app.test/t/tok1' };
    expect(await tw.twilioTripAlert('tok1', m)).toEqual([]);
    await tw.setTripWa('tok1', TRIAL, true);
    expect(await tw.twilioTripAlert('tok1', m)).toEqual(['twilio']);
    expect(sent[0].Body).toContain('Tight: 20 min');
  });
  it('the switch on for a number that is no longer the trial number sends nothing', async () => {
    await tw.recordInbound(OTHER, 'hi');
    await tw.setTripWa('tok1', OTHER, true);
    expect(await tw.twilioTripAlert('tok1', { text: 'x', title: 'x', link: '' })).toEqual([]);
  });
});

describe('limits', () => {
  it('daily cap counts every message', async () => {
    process.env.TWILIO_WA_DAILY_CAP = '3';
    await tw.recordInbound(TRIAL, 'hi');
    const r = [];
    for (let i = 0; i < 5; i++) r.push(await tw.twilioWa(TRIAL, `m${i}`));
    expect(r).toEqual([true, true, true, false, false]);
    expect(sent).toHaveLength(3);
  });
  it('24 h window: free-form inside; outside skipped, or the Content template when set', async () => {
    const now = Date.now();
    await tw.recordInbound(TRIAL, 'hi', now - 25 * 3_600_000);
    expect(await tw.twilioWa(TRIAL, 'late', { now })).toBe(false);
    expect(sent).toHaveLength(0);
    process.env.TWILIO_WA_CONTENT_SID = 'HXtest';
    expect(await tw.twilioWa(TRIAL, 'At risk\nmore', { title: 'At risk', link: 'https://app.test/t/tok1', now })).toBe(true);
    expect(sent[0].ContentSid).toBe('HXtest');
    expect(sent[0].Body).toBeUndefined();
    expect(JSON.parse(sent[0].ContentVariables)).toEqual({ 1: 'At risk', 2: 'https://app.test/t/tok1' });
    await tw.recordInbound(TRIAL, 'hi', now - 3_600_000);
    expect(await tw.twilioWa(TRIAL, 'free', { now })).toBe(true);
    expect(sent[1].Body).toBe('free');
  });
  it('STOP stops trip alerts, START resumes them', async () => {
    await tw.setTripWa('tok1', TRIAL, true);
    await inbound(TRIAL, 'STOP');
    sent = [];
    expect(await tw.twilioTripAlert('tok1', { text: 'x', title: 'x', link: '' })).toEqual([]);
    await inbound(TRIAL, 'START');
    sent = [];
    expect(await tw.twilioTripAlert('tok1', { text: 'x', title: 'x', link: '' })).toEqual(['twilio']);
  });
  it('never sends a PNR or berth; logs hold the SID and a masked number only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await tw.recordInbound(TRIAL, 'hi');
    await tw.twilioWa(TRIAL, 'PNR 1234567890 berth S4 32');
    expect(sent[0].Body).not.toMatch(/1234567890|S4 32/);
    const lines = log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(lines).toMatch(/twilio wa sent SM1 ••••••3210 text/);
    expect(lines).not.toMatch(/9876543210|test-auth-token/);
    log.mockRestore();
  });
});
