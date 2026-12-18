/**
 * Claude is used for two small jobs only: reading pasted tickets, and a two-sentence plan B summary.
 * The risk level itself never comes from the model. Small model, few tokens, cached per connection state.
 */
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { ConnectionResult, istTime } from '@nama/engine';

const PROVIDER = process.env.LLM_PROVIDER ?? 'anthropic'; // 'anthropic' | 'bedrock' | 'off'
const MODEL = process.env.LLM_MODEL ?? 'claude-haiku-4-5';
// A cross-region inference profile only works from its own geography: 'us.' from US regions, 'apac.' from Mumbai or
// Sydney. Without BEDROCK_MODEL (template parameter BedrockModel) the prefix follows the function's region.
const REGION = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? '';
const BEDROCK_MODEL = process.env.BEDROCK_MODEL || `${REGION.startsWith('us-') ? 'us' : REGION.startsWith('eu-') ? 'eu' : 'apac'}.anthropic.claude-haiku-4-5-20251001-v1:0`;
/** Every model call ends within this (an API request has 29 s in all). */
const LLM_TIMEOUT_MS = 12_000;
const cache = new Map<string, string>();

type Block = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

export async function ask(system: string, user: string | Block[], maxTokens = 200): Promise<string | null> {
  if (PROVIDER === 'off') return null;
  const body = { max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] };
  try {
    if (PROVIDER === 'bedrock') {
      const c = new BedrockRuntimeClient({});
      const r = await c.send(new InvokeModelCommand({ modelId: BEDROCK_MODEL, contentType: 'application/json', body: JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', ...body }) }), { abortSignal: AbortSignal.timeout(LLM_TIMEOUT_MS) });
      const j = JSON.parse(new TextDecoder().decode(r.body));
      return j.content?.[0]?.text ?? null;
    }
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) return null;
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, ...body }), signal: AbortSignal.timeout(LLM_TIMEOUT_MS) });
    if (!r.ok) { console.warn('llm', r.status); return null; }
    const j: any = await r.json();
    return j.content?.[0]?.text ?? null;
  } catch (e) { console.warn('llm fail', String(e)); return null; }
}

export async function summarise(c: ConnectionResult, rec: { onward: { trainName: string; dep: number }[]; stay: { hotels: unknown[] } }): Promise<string | undefined> {
  const k = `${c.at}|${c.level}|${Math.round(c.marginMin / 10)}|${rec.onward[0]?.dep}`;
  if (cache.has(k)) return cache.get(k);
  const facts = `Level: ${c.level}. Change at ${c.at}. ${c.reason} Margin ${c.marginMin} min. Best onward: ${rec.onward[0] ? `${rec.onward[0].trainName} at ${istTime(rec.onward[0].dep)}` : 'none found'}. Hotels nearby: ${rec.stay.hotels.length}.`;
  const out = await ask('You help a stranded Indian rail passenger. Using only the facts given, write two short plain sentences: what is happening and the single best next step. No greetings, no emoji, no numbers that are not in the facts.', facts, 120);
  if (out) cache.set(k, out.trim());
  return out?.trim() ?? undefined;
}

/** Pull PNRs from messy text when the regex finds none (e.g. OCR from a screenshot description). */
export async function pnrsFromText(text: string): Promise<string[]> {
  const out = await ask('Extract every 10-digit Indian Railways PNR number from the text. Reply with the numbers separated by commas, or NONE.', text.slice(0, 2000), 60);
  return (out?.match(/\b\d{10}\b/g) ?? []).slice(0, 8);
}

export const llmEnabled = () => PROVIDER !== 'off' && (PROVIDER === 'bedrock' || !!process.env.ANTHROPIC_API_KEY);
const IMAGE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * Read PNRs from a ticket screenshot (data URL). Returns null when the AI helper is off or the call failed,
 * [] when the picture has no PNR. Throws on a bad or too large image.
 */
export async function pnrsFromImage(dataUrl: string): Promise<string[] | null> {
  if (dataUrl.length > (MAX_IMAGE_BYTES * 4) / 3 + 200) throw new Error('too-large');
  const m = IMAGE.exec(dataUrl);
  if (!m) throw new Error('bad-image');
  const data = m[2].replace(/\s/g, '');
  if (Math.floor((data.length * 3) / 4) > MAX_IMAGE_BYTES) throw new Error('too-large');
  if (!llmEnabled()) return null;
  const out = await ask('You read Indian Railways ticket screenshots. Reply with every 10-digit PNR number you can see, separated by commas, or NONE. Nothing else.',
    [{ type: 'image', source: { type: 'base64', media_type: m[1], data } }, { type: 'text', text: 'PNR numbers in this ticket?' }], 60);
  if (out === null) return null;
  return [...new Set(out.match(/\b\d{10}\b/g) ?? [])].slice(0, 8);
}
