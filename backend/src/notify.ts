import webpush from 'web-push';
import { Alert, statusLine } from '@nama/engine';
import { del, query } from './db';

const PUB = process.env.VAPID_PUBLIC ?? '', PRIV = process.env.VAPID_PRIVATE ?? '';
if (PUB && PRIV) webpush.setVapidDetails('mailto:alerts@namarail.app', PUB, PRIV);
export const APP_URL = process.env.APP_URL ?? 'https://namarail.app';

export async function notify(token: string, alert: Alert, lang: 'en' | 'hi' = 'en') {
  const link = `${APP_URL}/t/${token}`;
  const text = statusLine({ level: alert.to, at: alert.at, reason: alert.reason, decideBy: alert.decideBy, link, lang });
  const [title, body] = [text.split('\n')[0], text.split('\n')[1]];
  const results: string[] = [];
  if (PUB && PRIV) {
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
