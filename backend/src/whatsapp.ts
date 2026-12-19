/** WhatsApp Cloud API (Meta). Free-form replies only inside the 24-hour window the passenger opens; templates outside it. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { maskPhone } from './privacy';
import { twilioMenu, twilioWa } from './twilio';

/**
 * Replies to a Twilio webhook go back through Twilio (twilio.ts): the bot (bot.ts) calls the same sendText / sendButtons
 * / sendList, and inside viaTwilio() they become plain text with numbered menus (Twilio has no interactive buttons).
 */
const via = new AsyncLocalStorage<'twilio'>();
export const viaTwilio = <T>(fn: () => Promise<T>): Promise<T> => via.run('twilio', fn);
export const viaTwilioNow = () => via.getStore() === 'twilio';
const twilio = viaTwilioNow;
const TOKEN = process.env.WA_TOKEN ?? '', PHONE_ID = process.env.WA_PHONE_ID ?? '';
const GRAPH = process.env.WA_API_BASE ?? 'https://graph.facebook.com/v25.0';

async function post(body: any): Promise<boolean> {
  // never the full number or the message (it can hold a sign-in code): last 4 digits and the type only
  if (!TOKEN || !PHONE_ID) { console.log('wa disabled', maskPhone(body?.to), body?.type); return false; }
  const r = await fetch(`${GRAPH}/${PHONE_ID}/messages`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', ...body }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  // Meta's error body names the problem (e.g. 131047 outside the 24 h window); it does not echo the message
  if (!r?.ok) console.warn('wa send', maskPhone(body?.to), body?.type, r?.status, (await r?.text().catch(() => ''))?.slice(0, 300));
  return !!r?.ok;
}

/** Cut to n characters (not UTF-16 units, so an emoji is never split), with an ellipsis. */
export const cut = (s: string, n: number) => { const a = Array.from(String(s ?? '')); return a.length <= n ? a.join('') : a.slice(0, n - 1).join('') + '…'; };

export interface Button { id: string; title: string }
export interface Row { id: string; title: string; description?: string }

/** Reply buttons: at most 3, titles up to 20 characters, body up to 1024. */
export const sendButtons = (to: string, body: string, buttons: Button[]) => twilio()
  ? twilioMenu(to, body, buttons.slice(0, 3).map((b) => ({ id: b.id, title: b.title })))
  : post({ to, type: 'interactive', interactive: { type: 'button', body: { text: cut(body, 1024) }, action: { buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: cut(b.id, 256), title: cut(b.title, 20) } })) } } });

/** List message: one section of at most 10 rows (title up to 24, description up to 72), a button up to 20. */
export const sendList = (to: string, body: string, buttonText: string, rows: Row[], sectionTitle = 'Choose one') => twilio()
  ? twilioMenu(to, body, rows.slice(0, 10).map((r) => ({ id: r.id, title: r.description ? `${r.title} (${r.description})` : r.title, list: true })))
  : post({
    to, type: 'interactive', interactive: {
      type: 'list', body: { text: cut(body, 1024) },
      action: { button: cut(buttonText, 20), sections: [{ title: cut(sectionTitle, 24), rows: rows.slice(0, 10).map((r) => ({ id: cut(r.id, 200), title: cut(r.title, 24), ...(r.description ? { description: cut(r.description, 72) } : {}) })) }] },
    },
  });

/** Plain text; with `buttons` (titles) it becomes reply buttons with ids b0, b1, b2 (kept for older callers). */
export const sendText = (to: string, text: string, buttons: string[] = []) =>
  buttons.length
    ? sendButtons(to, text, buttons.map((title, i) => ({ id: `b${i}`, title })))
    : twilio() ? twilioWa(to, text) : post({ to, type: 'text', text: { body: cut(text, 4096), preview_url: true } });

/**
 * Approved template. Parameters may not hold new lines, tabs or more than 4 spaces in a row (Meta rejects them).
 * `copyCode` adds the copy-code button parameter that authentication templates need.
 */
export const sendTemplate = (to: string, name: string, params: string[], opts: { lang?: string; copyCode?: string } = {}) => {
  const clean = (p: string) => cut(String(p ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim() || '-', 200);
  const components: any[] = [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: clean(p) })) }];
  if (opts.copyCode) components.push({ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: opts.copyCode }] });
  return post({ to, type: 'template', template: { name, language: { code: opts.lang ?? process.env.WA_TEMPLATE_LANG ?? 'en' }, components } });
};

/** One incoming message. `text` is the typed text, or the title of the button or list row that was tapped. */
export interface Incoming { from: string; text: string; id?: string; buttonId?: string; listId?: string }

/** Messages from a Cloud API webhook payload (delivery statuses are skipped). Text, reply buttons, list rows, template buttons. */
export function parseIncoming(body: any): Incoming[] {
  const out: Incoming[] = [];
  for (const e of body?.entry ?? []) for (const ch of e?.changes ?? []) for (const m of ch?.value?.messages ?? []) {
    if (!m?.from) continue;
    const msg: Incoming = { from: String(m.from), text: '' };
    if (m.id) msg.id = String(m.id);
    const br = m.interactive?.button_reply, lr = m.interactive?.list_reply;
    if (br) { msg.buttonId = String(br.id ?? ''); msg.text = String(br.title ?? ''); }
    else if (lr) { msg.listId = String(lr.id ?? ''); msg.text = String(lr.title ?? ''); }
    else if (m.button) { msg.buttonId = m.button.payload ? String(m.button.payload) : undefined; msg.text = String(m.button.text ?? ''); }
    else msg.text = String(m.text?.body ?? '');
    out.push(msg);
  }
  return out;
}
