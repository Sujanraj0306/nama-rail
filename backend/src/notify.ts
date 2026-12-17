import webpush from 'web-push';
import { Alert, statusLine } from '@nama/engine';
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
export const APP_URL = process.env.APP_URL ?? 'https://namarail.app';

export async function notify(token: string, alert: Alert, lang: 'en' | 'hi' = 'en') {
  const link = `${APP_URL}/t/${token}`;
  const text = statusLine({ level: alert.to, at: alert.at, reason: alert.reason, decideBy: alert.decideBy, link, lang });
  const [title, body] = [text.split('\n')[0], text.split('\n')[1]];
  const results: string[] = [];
  await vapid();
  {
    const subs = await query<{ pk: string; sk: string; sub: any }>(`TRIP#${token}`, 'PUSH#');
    for (const s of subs) {
      try { await webpush.sendNotification(s.sub, JSON.stringify({ title, body, url: `/t/${token}`, level: alert.to }), { TTL: 3600, urgency: 'high' }); results.push('push'); }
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
