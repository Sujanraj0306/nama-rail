import webpush from 'web-push';
import { Alert, arrivalLine, statusLine } from '@nama/engine';
import { del, query } from './db';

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
/** Public URL of the app: env, else learned from the browser on first visit and kept in the table. */
export async function getAppUrl(): Promise<string> {
  if (appUrl) return appUrl;
  const c = await get<any>('CONFIG', 'APP_URL');
  if (c?.url) appUrl = c.url;
  return appUrl || 'https://namarail.app';
}
export async function learnAppUrl(origin?: string) {
  if (appUrl || !origin || !/^https:\/\/[a-z0-9.-]+$/i.test(origin) || /localhost/.test(origin)) return;
  const c = await get<any>('CONFIG', 'APP_URL');
  if (!c?.url) await put({ pk: 'CONFIG', sk: 'APP_URL', url: origin });
  appUrl = c?.url ?? origin;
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
    const subs = await query<{ pk: string; sk: string; sub: any }>(`TRIP#${token}`, 'PUSH#');
    for (const s of subs) {
      try { await webpush.sendNotification(s.sub, JSON.stringify({ title, body, url, level: alert.to }), { TTL: 3600, urgency: 'high' }); results.push('push'); }
      catch (e: any) { if (e?.statusCode === 404 || e?.statusCode === 410) await del(s.pk, s.sk); }
    }
  }
  // WhatsApp business-initiated messages need an approved template; only send if configured.
  const phones = await query<{ phone: string }>(`TRIP#${token}`, 'WA#');
  if (process.env.WA_TEMPLATE && phones.length) {
    const { sendTemplate } = await import('./whatsapp');
    for (const p of phones) if (await sendTemplate(p.phone, process.env.WA_TEMPLATE, [title, body ?? '', link])) results.push('whatsapp');
  }
  return results;
}
