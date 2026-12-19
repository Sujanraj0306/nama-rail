/**
 * Twilio: a second WhatsApp transport beside Meta's (whatsapp.ts), for per-trip "WhatsApp updates" in limited testing.
 *   Send: Messages API (POST /2010-04-01/Accounts/<sid>/Messages.json, form-encoded, basic auth) from TWILIO_WA_FROM.
 *   Receive: POST /api/twilio/whatsapp (api.ts), signed with X-Twilio-Signature (twilioSignature below); answered with
 *     empty TwiML, replies go out through the Messages API.
 * Rules: free-form text only within 24 h of the number's last message to us (WhatsApp's customer-service window, also on
 * the sandbox); outside it only an approved Content template (TWILIO_WA_CONTENT_SID) or nothing. At most
 * TWILIO_WA_DAILY_CAP (60) messages an IST day in total. Logs hold the message SID and masked numbers only; never the
 * auth token, a full number or the text.
 * Rows: TWAPHONE#<digits> / META { lastInbound, stopped? }   TRIP#<token> / TWA#<digits> { phone, on }
 *       TWAMENU#<digits> / META { opts }  (the last numbered menu, to read a reply "2")   TWACAP / D#<IST day> { n }
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { scrub } from '@nama/engine';
import { del, get, incr, put, query } from './db';
import { maskPhone } from './privacy';
import { waProvider, waTrialNumber } from './flags';

const H = 3_600_000, M = 60_000, IST = 5.5 * H;
/** WhatsApp's free-form window after the user's last message (a small margin kept). */
export const TWA_WINDOW_MS = 24 * H - 5 * M;
export const twaDailyCap = () => Number(process.env.TWILIO_WA_DAILY_CAP) || 60;
/** The sandbox join words for the trip screen: TWILIO_WA_JOIN, else the trial sandbox's. */
export const twaJoin = () => process.env.TWILIO_WA_JOIN || 'join twilio-trial';
/** The sender as E.164 ('+17372508034'), without the whatsapp: prefix. */
export const twaFrom = () => (process.env.TWILIO_WA_FROM || 'whatsapp:+17372508034').replace(/^whatsapp:/, '');

export interface TwilioSend { ok: boolean; sid?: string; status?: number; code?: number }
export interface TwilioClient { messages(params: Record<string, string>): Promise<TwilioSend> }

/**
 * One POST to Twilio's REST API (form-encoded, basic auth with TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN), shared by the
 * WhatsApp messages here and the reminder calls (callreminder.ts). Null when the secrets are not set. Never logs the
 * token or the request.
 */
export async function twilioPost(resource: 'Messages' | 'Calls', params: Record<string, string>): Promise<{ ok: boolean; status: number; json: any } | null> {
  const sid = process.env.TWILIO_ACCOUNT_SID ?? '', token = process.env.TWILIO_AUTH_TOKEN ?? '';
  if (!sid || !token) return null;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/${resource}.json`, {
    method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(8000),
  });
  return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
}

/** The real client: Twilio's Messages API. */
const restClient: TwilioClient = {
  async messages(params) {
    const r = await twilioPost('Messages', params).catch(() => null);
    const j = r?.json;
    return { ok: !!r?.ok, sid: typeof j?.sid === 'string' ? j.sid : undefined, status: r?.status, code: typeof j?.code === 'number' ? j.code : undefined };
  },
};
let client: TwilioClient = restClient;
/** Tests: a fake client (no real sends); null puts the REST client back. */
export const setTwilioClient = (c: TwilioClient | null) => { client = c ?? restClient; };

// ---- webhook signature ----
/** Twilio's X-Twilio-Signature: HMAC-SHA1 (auth token) over the full URL + each POST param name and value, sorted by name. */
export function twilioSignature(url: string, params: Record<string, string>, token: string): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return createHmac('sha1', token).update(data, 'utf8').digest('base64');
}
/** True when `sig` matches for one of the candidate URLs (the configured app URL, the request's own host). */
export function validTwilioSignature(urls: string[], params: Record<string, string>, sig: string | undefined, token: string): boolean {
  if (!sig || !token) return false;
  const got = Buffer.from(sig);
  return urls.some((u) => { const want = Buffer.from(twilioSignature(u, params, token)); return want.length === got.length && timingSafeEqual(want, got); });
}

// ---- state ----
interface PhoneState { lastInbound?: number; stopped?: boolean }
const STOP = /^\s*(stop|unsubscribe|stop alerts|stopall|cancel|end|quit)\s*[.!]*\s*$/i;
const START = /^\s*(start|resume|start alerts|unstop)\s*[.!]*\s*$/i;
const istDay = (t: number) => new Date(t + IST).toISOString().slice(0, 10);

/** A message came in from this number: the 24 h window opens; STOP / START switch its updates off / on. */
export async function recordInbound(d: string, text: string, now = Date.now()): Promise<void> {
  const s = (await get<PhoneState>(`TWAPHONE#${d}`, 'META')) ?? {};
  const stopped = STOP.test(text) ? true : START.test(text) ? false : s.stopped;
  await put({ pk: `TWAPHONE#${d}`, sk: 'META', lastInbound: now, ...(stopped ? { stopped: true } : {}), ttl: Math.floor(now / 1000) + 60 * 86400 });
}
export const phoneState = async (d: string) => (await get<PhoneState>(`TWAPHONE#${d}`, 'META')) ?? {};
export const inWindow = (s: PhoneState, now = Date.now()) => !!s.lastInbound && now - s.lastInbound < TWA_WINDOW_MS;

/** Per-trip switch (default off). */
export const tripWaOn = async (token: string, d: string) => !!(await get<{ on?: boolean }>(`TRIP#${token}`, `TWA#${d}`))?.on;
export async function setTripWa(token: string, d: string, on: boolean): Promise<void> {
  if (on) await put({ pk: `TRIP#${token}`, sk: `TWA#${d}`, phone: d, on: true, at: Date.now(), ttl: Math.floor(Date.now() / 1000) + 30 * 86400 });
  else await del(`TRIP#${token}`, `TWA#${d}`);
}

// ---- send ----
/**
 * One WhatsApp message through Twilio. Inside the window: free-form text (PNR and berth scrubbed). Outside: the Content
 * template TWILIO_WA_CONTENT_SID with { 1: title, 2: link } when set, else skipped with a log line. Counted against the
 * daily cap. Returns whether Twilio accepted it.
 */
export async function twilioWa(d: string, text: string, opts: { title?: string; link?: string; now?: number } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now();
  const s = await phoneState(d);
  const contentSid = process.env.TWILIO_WA_CONTENT_SID ?? '';
  // no message seen yet (e.g. the tester joined before our webhook was set): let Twilio decide (it refuses outside its window)
  const free = inWindow(s, now) || !s.lastInbound;
  if (!free && !contentSid) { console.log('twilio wa skipped', maskPhone(d), 'outside the 24 h window and no TWILIO_WA_CONTENT_SID'); return false; }
  if ((await incr('TWACAP', `D#${istDay(now)}`, { below: twaDailyCap(), ttl: Math.floor(now / 1000) + 3 * 86400 })) === null) {
    console.log('twilio wa skipped', maskPhone(d), 'daily cap reached'); return false;
  }
  const params: Record<string, string> = { To: `whatsapp:+${d}`, From: `whatsapp:${twaFrom()}` };
  if (free) params.Body = Array.from(scrub(text)).slice(0, 1500).join('');
  else { params.ContentSid = contentSid; params.ContentVariables = JSON.stringify({ 1: scrub(opts.title ?? text.split('\n')[0]).slice(0, 200), 2: opts.link ?? '' }); }
  const r = await client.messages(params).catch(() => ({ ok: false } as TwilioSend));
  if (r.ok) console.log('twilio wa sent', r.sid ?? '-', maskPhone(d), free ? 'text' : 'template');
  else console.warn('twilio wa failed', maskPhone(d), r.status ?? '-', r.code ?? '-');
  return r.ok;
}

/** Menu replies (Twilio has no buttons): numbered lines; the options are kept so a reply "2" can be read back. */
export interface MenuOpt { id: string; title: string; list?: boolean }
export async function twilioMenu(d: string, body: string, opts: MenuOpt[]): Promise<boolean> {
  await put({ pk: `TWAMENU#${d}`, sk: 'META', opts, ttl: Math.floor(Date.now() / 1000) + 86400 });
  return twilioWa(d, `${body}\n\nReply with a number:\n${opts.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}`);
}
/** A reply that is only a number picks that line of the last menu. */
export async function readMenuReply(d: string, text: string): Promise<MenuOpt | undefined> {
  const n = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(text)?.[1];
  if (!n) return undefined;
  const m = await get<{ opts?: MenuOpt[] }>(`TWAMENU#${d}`, 'META');
  return m?.opts?.[Number(n) - 1];
}

/**
 * A trip alert to WhatsApp through Twilio: only while WA_PROVIDER is twilio, to the trial number, when its switch is on
 * for this trip and it has not sent STOP. Demo trips are labelled as sample data.
 */
export async function twilioTripAlert(token: string, m: { text: string; title: string; link: string; demo?: boolean }): Promise<string[]> {
  if ((await waProvider()) !== 'twilio') return [];
  const trial = await waTrialNumber();
  if (!trial) return [];
  const rows = await query<{ phone?: string; on?: boolean }>(`TRIP#${token}`, 'TWA#');
  const out: string[] = [];
  for (const r of rows) {
    if (!r.on || r.phone !== trial) continue;
    if ((await phoneState(trial)).stopped) { console.log('twilio wa skipped', maskPhone(trial), 'STOP'); continue; }
    const demo = m.demo ? 'Demo trip (sample data)\n' : '';
    if (await twilioWa(trial, demo + m.text, { title: m.demo ? `${m.title} (demo)` : m.title, link: m.link })) out.push('twilio');
  }
  return out;
}
