/**
 * "Call me before my station": one Twilio voice call about 15 minutes before each station where the passenger gets
 * down (every change and the final stop), per trip, default off. Same targets and ETAs as the "station is coming"
 * alert (arrivals.ts / engine arrival.ts), checked by the tick every minute. Its own marks (`t.call.called`, keyed
 * `call:<train>><station>`), so it never touches the arrival alert keys and never calls twice for a station. No retries.
 * Skipped 23:00-05:00 IST unless the user ticked "also at night". Limits per IST day: 3 calls per account, TWILIO_DAILY_CAP
 * (60) in total, counted in DynamoDB. Logs only the call SID and a masked number; never the Twilio secrets.
 */
import { planArrivals, prettyStation } from '@nama/engine';
import { incr } from './db';
import { maskPhone } from './privacy';
import { twilioPost } from './twilio';
import { getAppUrl } from './notify';
import { station } from './rail';
import { load, type TripMeta } from './trips';

const MIN = 60_000;
export const CALL_BEFORE_MIN = 15;
export const CALLS_PER_USER_DAY = 3;
export const dailyCallCap = () => Number(process.env.TWILIO_DAILY_CAP) || 60;

export interface CallState {
  on: boolean;
  night?: boolean;
  lang?: 'en' | 'hi';
  /** 'unverified' (trial number not verified: switch turned off), 'cap' (day's limit), 'failed' */
  lastError?: 'unverified' | 'cap' | 'failed' | 'nophone' | 'service';
  /** call:<train>><station> -> when it was called (or skipped at night) */
  called?: Record<string, number>;
}

export class TwilioError extends Error { constructor(msg: string, public code?: number, public status?: number) { super(msg); } }
export interface TwilioClient { call(to: string, twiml: string, url?: string): Promise<{ sid: string }> }

/** Twilio's REST API with fetch (no SDK). Null when the secrets are not set. */
export function twilioFromEnv(): TwilioClient | null {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN, from = process.env.TWILIO_FROM;
  if (!sid || !token || !from) return null;
  return {
    async call(to, twiml, url) {
      // the REST call is shared with Twilio WhatsApp (twilio.ts). Trial accounts refuse the inline Twiml parameter
      // ("trial accounts have limited parameter access"; `Method` is refused too), so Twilio POSTs to `url` (/api/twilio/voice) for the message.
      const r = await twilioPost('Calls', url ? { To: to, From: from, Url: url } : { To: to, From: from, Twiml: twiml });
      const j: any = r?.json ?? {};
      if (!r?.ok) throw new TwilioError(String(j?.message ?? `Twilio ${r?.status ?? 0}`).slice(0, 200), Number(j?.code) || undefined, r?.status);
      return { sid: String(j.sid ?? '') };
    },
  };
}
let override: TwilioClient | null | undefined;
/** For tests: a fake client (undefined: back to the real one from env). */
export const setTwilio = (c: TwilioClient | null | undefined) => { override = c; };
const twilio = () => (override !== undefined ? override : twilioFromEnv());

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
export function callText(name: string, lang: 'en' | 'hi' = 'en'): string {
  return lang === 'hi'
    ? `नमस्ते, यह नामा रेल है। आपकी ट्रेन ${name} से लगभग पंद्रह मिनट दूर है। कृपया अपना सामान संभालें और उतरने के लिए तैयार हो जाएँ। आपकी यात्रा सुरक्षित हो।`
    : `Hello, this is Nama Rail. Your train is about fifteen minutes from ${name}. Please collect your luggage and get ready to get down. Have a safe journey.`;
}
/** The public URL Twilio fetches the message from (Calls API `Url`). */
export const voiceUrl = (base: string, name: string, lang: 'en' | 'hi' = 'en') =>
  `${base.replace(/\/+$/, '')}/api/twilio/voice?s=${encodeURIComponent(name.slice(0, 60))}&l=${lang}`;
/** GET /api/twilio/voice?s=<station>&l=en|hi: the message as TwiML (station name cleaned and escaped; nothing else is read). */
export function voicePage(q: Record<string, string | undefined>): string {
  const name = String(q.s ?? '').replace(/[^\p{L}\p{M}\s.()'-]/gu, '').trim().slice(0, 60) || (q.l === 'hi' ? 'आपके स्टेशन' : 'your station');
  return callTwiml(name, q.l === 'hi' ? 'hi' : 'en');
}
/** Said twice, Indian English (or Hindi) voice. */
export function callTwiml(name: string, lang: 'en' | 'hi' = 'en'): string {
  const say = `<Say voice="Polly.Aditi" language="${lang === 'hi' ? 'hi-IN' : 'en-IN'}">${esc(callText(name, lang))}</Say>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}${say}<Hangup/></Response>`;
}

const istDate = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);
/** 23:00-05:00 IST. */
export const isNightIst = (t: number) => { const h = new Date(t + 5.5 * 3_600_000).getUTCHours(); return h >= 23 || h < 5; };
const unverified = (e: any) => e?.code === 21219 || e?.code === 21608 || /unverified|not verified/i.test(String(e?.message ?? ''));

export type CallResult = { ok: true; sid: string } | { ok: false; error: 'unverified' | 'cap' | 'failed' | 'off' | 'nophone' | 'service' };

/** One call to the trip's owner. Updates t.call (lastError, switch off when unverified). Never retries. */
export async function placeCall(t: TripMeta, name: string, now = Date.now()): Promise<CallResult> {
  const c = t.call;
  const client = twilio();
  if (!c?.on) return { ok: false, error: 'off' };
  if (!t.owner) { c.lastError = 'nophone'; return { ok: false, error: 'nophone' }; }
  if (!client) { c.lastError = 'service'; console.log('call skipped: Twilio not configured'); return { ok: false, error: 'service' }; }
  const d = istDate(now), exp = Math.floor(now / 1000) + 3 * 86400;
  if ((await incr('CALLS', `U#${t.owner}#${d}`, { below: CALLS_PER_USER_DAY, ttl: exp })) === null
    || (await incr('CALLS', `D#${d}`, { below: dailyCallCap(), ttl: exp })) === null) {
    c.lastError = 'cap';
    console.log('call skipped: day limit', maskPhone(t.owner));
    return { ok: false, error: 'cap' };
  }
  try {
    const lang = c.lang ?? t.lang, nice = prettyStation(name);
    const r = await client.call(t.owner, callTwiml(nice, lang), voiceUrl(await getAppUrl(), nice, lang));
    delete c.lastError;
    console.log('call placed', r.sid, maskPhone(t.owner));
    return { ok: true, sid: r.sid };
  } catch (e: any) {
    if (unverified(e)) { c.on = false; c.lastError = 'unverified'; } else c.lastError = 'service';
    console.log('call failed', e?.status ?? '', e?.code ?? '', String(e?.message ?? '').replace(/\+?\d{6,}/g, '••••').slice(0, 160), maskPhone(t.owner));
    return { ok: false, error: c.lastError };
  }
}

type Ev = { now: number; obs: any[]; result: { connections: any[] } };

/**
 * The tick: for each get-down station 0.5-15.5 min away (by the trip's clock) and not called yet, one call. A trip
 * switched on with under 15 minutes to go gets its call on the next tick. Returns the calls placed.
 */
export async function sendCalls(t: TripMeta, ev: Ev, realNow = Date.now()): Promise<number> {
  if (!t.call?.on || !t.owner) return 0;
  const { targets, etas } = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  let n = 0;
  for (let i = 0; i < targets.length; i++) {
    const eta = etas[i];
    if (eta === undefined || !Number.isFinite(eta)) continue;
    const m = (eta - ev.now) / MIN;
    if (m > CALL_BEFORE_MIN + 0.5 || m < 0.5) continue;
    const key = `call:${targets[i].key}`;
    const called = (t.call.called ??= {});
    if (called[key]) continue;
    called[key] = realNow; // marked before the call: never twice, no retries
    if (isNightIst(realNow) && !t.call.night) continue;
    // the switch as stored now (the owner may have turned it off while this tick fetched live status)
    const fresh = await load(t.token);
    if (!fresh?.call?.on || fresh.owner !== t.owner) { t.call.on = false; break; }
    if (fresh.call.called?.[key]) continue;
    // durable claim before calling: the in-memory mark can be lost if the trip changes before the tick saves it
    if ((await incr('CALLS', `S#${t.token}#${key}`, { below: 1, ttl: Math.floor(realNow / 1000) + 3 * 86400 })) === null) continue;
    if ((await placeCall(t, targets[i].name, realNow)).ok) n++;
    if (!t.call.on) break;
  }
  return n;
}

/** The station a test call names: the next one ahead, else the destination. */
export function testStation(t: TripMeta, ev: Ev): string {
  const { targets, etas } = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  const i = etas.findIndex((e) => e !== undefined && e > ev.now);
  return (targets[i] ?? targets[targets.length - 1])?.name ?? 'your station';
}

/** What the trip view shows, to the owner only. */
export const callView = (t: TripMeta) => ({ on: !!t.call?.on, night: !!t.call?.night, ...(t.call?.lastError ? { lastError: t.call.lastError } : {}) });
