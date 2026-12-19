import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { Alert, arrivalLine, scrub, statusLine } from '@nama/engine';
import { del, incr, query } from './db';
import { getUser } from './accounts';
import { maskPhone } from './privacy';
import { twilioTripAlert } from './twilio';

import { get, put } from './db';
let keys: { publicKey: string; privateKey: string } | null = null;
/** Web push keys: from env if set, else generated once and kept in the table. */
export async function vapid() {
  if (keys) return keys;
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) keys = { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE };
  else {
    const k = await get<any>('CONFIG', 'VAPID');
    keys = k ? { publicKey: k.publicKey, privateKey: k.privateKey } : webpush.generateVAPIDKeys();
    if (!k) await put({ pk: 'CONFIG', sk: 'VAPID', ...keys });
  }
  webpush.setVapidDetails('mailto:alerts@namarail.app', keys.publicKey, keys.privateKey);
  return keys;
}
let appUrl = process.env.APP_URL ?? '';
/**
 * Public URL of the app, used in every WhatsApp and alert link: APP_URL, else the CONFIG/APP_URL row that the tick
 * writes from its own APP_URL (the API function cannot get it from the template). Never taken from a request header:
 * a request could otherwise point every link, with its trip token, at another host.
 */
export async function getAppUrl(): Promise<string> {
  if (appUrl) return appUrl;
  const c = await get<any>('CONFIG', 'APP_URL');
  if (c?.url) appUrl = c.url;
  return appUrl || 'https://namarail.app';
}

/**
 * Send an alert once: the tick and a page read (demo) can evaluate the same stored trip at the same moment and raise the
 * same alert. Call it after pushing the alert onto t.alerts. The alert is claimed by its transition and how many alerts
 * with its key the trip has (itself included): the first to claim sends, the other skips. If a save is lost and the
 * alert comes up again, it has the same count and is not sent twice; the same change happening again later is new.
 */
export async function notifyOnce(t: { token: string; alerts: Alert[]; lang: 'en' | 'hi' }, a: Alert): Promise<string[]> {
  const n = t.alerts.filter((x) => x.key === a.key).length;
  const claim = await incr(`SENT#${t.token}`, `${a.key}#${a.kind}#${a.from}>${a.to}#${n}`, { below: 1, ttl: Math.floor(Date.now() / 1000) + 3 * 86400 });
  return claim === null ? [] : notify(t.token, a, t.lang);
}

export async function notify(token: string, alert: Alert, lang: 'en' | 'hi' = 'en') {
  const link = `${await getAppUrl()}/t/${token}`;
  const text = alert.arrival ? arrivalLine({ ...alert.arrival, link, lang }) : statusLine({ level: alert.to, at: alert.at, reason: alert.reason, decideBy: alert.decideBy, link, lang });
  // arrival alerts get their own notification tag (sw.ts tags by url) so they never replace a level alert
  const url = alert.arrival ? `/t/${token}?arrive=${alert.arrival.code}` : `/t/${token}`;
  const [title, body] = [text.split('\n')[0], text.split('\n')[1]];
  const results: string[] = [];
  await vapid();
  {
    const subs = await pushSubs(token);
    for (const s of subs) {
      try { await webpush.sendNotification(s.sub, JSON.stringify({ title, body, url, level: alert.to }), { TTL: 3600, urgency: 'high' }); results.push('push'); }
      catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await del(s.pk, s.sk); }
    }
  }
  // a WhatsApp failure must not stop the caller saving the trip (the push would go again next minute)
  results.push(...(await whatsappAlert(token, alert, text, title, body ?? '', link).catch((e) => { console.error('wa alert', (e as Error)?.message); return [] as string[]; })));
  results.push(...(await twilioAlert(token, text, title, link)));
  return results;
}

/**
 * Where a trip's push alerts go: the subscriptions made on the trip page (TRIP#<token> / PUSH#…) and those of the phone
 * that made the trip (DEVICE#<id> / PUSH#…, no account needed), each endpoint once.
 */
export async function pushSubs(token: string): Promise<{ pk: string; sk: string; sub: any }[]> {
  const subs = await query<{ pk: string; sk: string; sub: any }>(`TRIP#${token}`, 'PUSH#');
  const device = (await get<{ device?: string }>(`TRIP#${token}`, 'META'))?.device;
  if (device) subs.push(...(await query<{ pk: string; sk: string; sub: any }>(`DEVICE#${device}`, 'PUSH#')));
  const seen = new Set<string>();
  return subs.filter((s) => { const e = s.sub?.endpoint; if (!e || seen.has(e)) return false; seen.add(e); return true; });
}

/** Row key for one push subscription: the end of its endpoint, so the same browser subscribing again replaces its row. */
export const pushKey = (endpoint: string) => `PUSH#${Buffer.from(endpoint).toString('base64url').slice(-40)}`;

/** The trip's "WhatsApp updates" through Twilio (twilio.ts: per trip, trial number, cap, 24 h window). Never throws. */
async function twilioAlert(token: string, text: string, title: string, link: string): Promise<string[]> {
  try {
    const demo = !!(await get<{ demo?: unknown }>(`TRIP#${token}`, 'META'))?.demo;
    return await twilioTripAlert(token, { text, title, link, demo });
  } catch (e) { console.error('twilio alert', (e as Error)?.message); return []; }
}

// ---- WhatsApp alerts (whatsapp unit) ----
const H = 3_600_000, M = 60_000;
/** Meta allows free-form messages for 24 h after the passenger's last message; keep a small margin. */
export const WA_WINDOW_MS = 24 * H - 10 * M;
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
/** Same alert for the same number: same transition, and for arrivals about the same ETA (a re-armed station is new). */
const sameAlert = (prev: { id?: string; etaAt?: number } | undefined, id: string, a: Alert) =>
  !!prev && prev.id === id && (!a.arrival || Math.abs((prev.etaAt ?? 0) - a.arrival.etaAt) < 10 * M);

/**
 * Level and arrival alerts on WhatsApp, to every number that follows the trip (TRIP#<token> / WA#<digits>: a trip code
 * sent from that number, or a trip linked to the account) and to the trip's owner. An account number gets them only while
 * its waOptIn is on and the number has written to us on WhatsApp (an email sign-in does not prove the number); a number
 * without an account until it sends STOP. Inside 24 h of the number's last message the alert
 * goes as free text; after that only as the approved template WA_TEMPLATE (skipped and logged when not set).
 * The tick and a page read can raise the same alert at the same moment: the last alert sent per connection and number is
 * kept (WASENT#<token>), and an identical one is not sent again.
 */
async function whatsappAlert(token: string, alert: Alert, text: string, title: string, body: string, link: string): Promise<string[]> {
  const id = `${alert.kind}|${alert.from}>${alert.to}`;
  return whatsappSend(token, { sk: alert.key, id, etaAt: alert.arrival?.etaAt, same: (prev) => sameAlert(prev, id, alert) }, text, title, body, link);
}

/**
 * One message to every number that follows the trip (see whatsappAlert): free text inside the 24 h window, else the
 * template. The last message sent per number and `sk` is kept (WASENT#<token>); `same` says when it is a repeat.
 */
async function whatsappSend(token: string, m: { sk: string; id: string; etaAt?: number; same: (prev: { id?: string; etaAt?: number } | undefined) => boolean }, text: string, title: string, body: string, link: string): Promise<string[]> {
  const trip = await get<{ owner?: string; demo?: unknown }>(`TRIP#${token}`, 'META');
  const rows = await query<{ phone: string }>(`TRIP#${token}`, 'WA#');
  const nums = new Set(rows.map((r) => String(r.phone).replace(/\D/g, '')).filter(Boolean));
  if (trip?.owner) nums.add(trip.owner.replace(/\D/g, ''));
  if (!nums.size) return [];
  const { sendTemplate, sendText } = await import('./whatsapp');
  const tpl = process.env.WA_TEMPLATE;
  const demo = trip?.demo ? 'Demo trip (sample data)\n' : '';
  const { id } = m;
  const out: string[] = [];
  for (const d of nums) {
    const user = await getUser('+' + d);
    const phoneLink = await get<{ waLastInbound?: number; optOut?: boolean }>(`PHONE#${d}`, 'META');
    if (user ? !user.waOptIn : phoneLink?.optOut) continue;
    // an account number that never wrote to us on WhatsApp is not proven (email sign-in proves only the email): no messages
    if (user && !user.waLastInbound && !phoneLink?.waLastInbound) continue;
    const key = { pk: `WASENT#${token}`, sk: `${hash(d)}#${m.sk}` };
    if (m.same(await get(key.pk, key.sk))) continue;
    const last = Math.max(user?.waLastInbound ?? 0, phoneLink?.waLastInbound ?? 0);
    let ok = false;
    if (Date.now() - last < WA_WINDOW_MS) ok = await sendText(d, scrub(demo + text));
    // outside the window (or Meta says it closed): only an approved template may open the conversation
    if (!ok && tpl) ok = await sendTemplate(d, tpl, [scrub(demo ? `${title} (demo)` : title), scrub(body), link]);
    else if (!ok && Date.now() - last >= WA_WINDOW_MS) console.log('wa alert skipped', maskPhone(d), 'outside the 24 h window and no WA_TEMPLATE');
    if (!ok) continue;
    await put({ ...key, id, etaAt: m.etaAt, at: Date.now(), ttl: Math.floor(Date.now() / 1000) + 3 * 86400 });
    out.push('whatsapp');
  }
  return out;
}

// ---- Weather watch alerts (weather.ts): one per change of the forecast level ----
export interface WeatherChange { seq: number; from: 'none' | 'watch' | 'warning'; level: 'none' | 'watch' | 'warning'; item?: { text: string; textHi: string; kind?: string } }

/**
 * The weather alert's words: a title and one line (a risk, never a certain delay; no PNR, no names), in the trip's
 * language. Level 'none' after a watch says the forecast cleared.
 */
export function weatherLines(c: WeatherChange, lang: 'en' | 'hi'): { title: string; body: string } {
  const hi = lang === 'hi';
  if (c.level === 'none' || !c.item) return hi
    ? { title: 'मौसम पर नज़र: अब साफ़', body: 'आपके रास्ते के मौसम पूर्वानुमान में अब कोहरा, भारी बारिश, तूफ़ान, भीषण गर्मी या बर्फ़बारी नहीं है।' }
    : { title: 'Weather watch cleared', body: 'The forecast along your route no longer shows fog, heavy rain, storms, extreme heat or snow.' };
  const title = hi ? (c.level === 'warning' ? 'मौसम चेतावनी' : 'मौसम पर नज़र') : (c.level === 'warning' ? 'Weather warning' : 'Weather watch');
  return { title, body: hi ? `${c.item.textHi} यह एक जोखिम है, पक्की देरी नहीं।` : `${c.item.text} A risk, not a certain delay.` };
}

/** Push and WhatsApp for a change of the forecast level (the caller claims it once per change: weather.ts). The
 *  landslide / flood watch (hazards.ts) rides the same level, push only (no WhatsApp when it is the item sent). */
export async function notifyWeather(token: string, c: WeatherChange, lang: 'en' | 'hi' = 'en'): Promise<string[]> {
  const link = `${await getAppUrl()}/t/${token}`;
  const { title, body } = weatherLines(c, lang);
  const results: string[] = [];
  await vapid();
  // its own notification tag (sw.ts tags by url): never replaces a level or arrival alert
  for (const s of await pushSubs(token)  /* the trip's and its phone's */) {
    try { await webpush.sendNotification(s.sub, JSON.stringify({ title, body, url: `/t/${token}?wx=1`, level: c.level }), { TTL: 3600, urgency: 'normal' }); results.push('push'); }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await del(s.pk, s.sk); }
  }
  // the landslide / flood watch (Group 5b) is push only: no WhatsApp for it
  if (c.item?.kind === 'landslide' || c.item?.kind === 'flood') return results;
  const id = `weather|${c.from}>${c.level}#${c.seq}`;
  results.push(...(await whatsappSend(token, { sk: 'WEATHER', id, same: (prev) => prev?.id === id }, `${title}: ${body}\n${link}`, title, body, link)
    .catch((e) => { console.error('wa weather', (e as Error)?.message); return [] as string[]; })));
  results.push(...(await twilioAlert(token, `${title}: ${body}\n${link}`, title, link)));
  return results;
}

// ---- Train facts (facts.ts): cancelled / diverted / rescheduled, from the live status ----
/** Push only, one per fact (the caller claims it once). Its own notification tag: never replaces a level alert. */
export async function notifyFact(token: string, legId: string, m: { title: string; body: string }): Promise<string[]> {
  const results: string[] = [];
  await vapid();
  for (const s of await query<{ pk: string; sk: string; sub: any }>(`TRIP#${token}`, 'PUSH#')) {
    try { await webpush.sendNotification(s.sub, JSON.stringify({ title: m.title, body: m.body, url: `/t/${token}?fact=${encodeURIComponent(legId)}`, level: 'red' }), { TTL: 3600, urgency: 'high' }); results.push('push'); }
    catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await del(s.pk, s.sk); }
  }
  const link = `${await getAppUrl()}/t/${token}`;
  results.push(...(await twilioAlert(token, `${m.title}: ${m.body}\n${link}`, m.title, link)));
  return results;
}
