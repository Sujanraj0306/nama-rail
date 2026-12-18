/** WhatsApp Cloud API (Meta). Replies only inside the 24-hour window the passenger opens. */
import { maskPhone } from './privacy';
const TOKEN = process.env.WA_TOKEN ?? '', PHONE_ID = process.env.WA_PHONE_ID ?? '';
const GRAPH = process.env.WA_API_BASE ?? 'https://graph.facebook.com/v25.0';

async function post(body: any): Promise<boolean> {
  // never the full number or the message (it can hold a sign-in code): last 4 digits and the type only
  if (!TOKEN || !PHONE_ID) { console.log('wa disabled', maskPhone(body?.to), body?.type); return false; }
  const r = await fetch(`${GRAPH}/${PHONE_ID}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', ...body }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) console.warn('wa send', r?.status, await r?.text().catch(() => ''));
  return !!r?.ok;
}

export const sendText = (to: string, text: string, buttons: string[] = []) =>
  buttons.length
    ? post({ to, type: 'interactive', interactive: { type: 'button', body: { text: text.slice(0, 1000) }, action: { buttons: buttons.slice(0, 3).map((b, i) => ({ type: 'reply', reply: { id: `b${i}`, title: b.slice(0, 20) } })) } } })
    : post({ to, type: 'text', text: { body: text, preview_url: true } });

export const sendTemplate = (to: string, name: string, params: string[]) =>
  post({ to, type: 'template', template: { name, language: { code: 'en' }, components: [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: p.slice(0, 200) })) }] } });

/** Extract (from, text) from a Cloud API webhook payload. */
export function parseIncoming(body: any): { from: string; text: string }[] {
  const out: { from: string; text: string }[] = [];
  for (const e of body?.entry ?? []) for (const ch of e.changes ?? []) for (const m of ch.value?.messages ?? []) {
    const text = m.text?.body ?? m.interactive?.button_reply?.title ?? m.button?.text ?? '';
    if (m.from) out.push({ from: m.from, text });
  }
  return out;
}
