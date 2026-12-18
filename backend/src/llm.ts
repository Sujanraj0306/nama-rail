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

/** What the passenger is told the level means (the same words as the status card). */
const MEANING: Record<ConnectionResult['level'], string> = {
  green: 'On track: you will make this change',
  amber: 'Tight: you should still make this change, but the time to change is shrinking',
  orange: 'At risk: you may still make this change, but it is close; have a plan B ready now',
  red: 'Missed: this change can no longer be made',
};
type TrainRef = { trainNo: string; trainName?: string };
export interface PlanContext { from?: TrainRef; next?: TrainRef; stationName?: string; lang?: 'en' | 'hi' }
const named = (t?: TrainRef) => (t ? (t.trainName ? `${t.trainName} (${t.trainNo})` : `train ${t.trainNo}`) : 'your next train');

/**
 * The facts the plan B text may use, in words and digits, matching the status card: the level and what it means, both
 * trains by name, the expected arrival and the connecting train's departure, the minutes to change and the minutes
 * needed, the decide-by time, and only when the change is at risk or missed, the next train onward from here.
 */
export function planFacts(c: ConnectionResult, rec: { onward: { trainName: string; dep: number; arr?: number }[]; stay: { hotels: unknown[] } }, ctx: PlanContext = {}): string {
  const at = ctx.stationName ?? c.at;
  const gap = Math.round((c.expectedDep - c.expectedArr) / 60_000), need = gap - c.marginMin;
  const lines = [
    `Status: ${c.impossible ? 'Not possible: the two trains are in different cities; check the tickets' : MEANING[c.level]}.`,
    `Change at: ${at}.`,
    `Your train now: ${named(ctx.from)}, expected at ${at} at ${istTime(c.expectedArr)}${c.projectedDelayMin > 0 ? `, about ${c.projectedDelayMin} min late` : ', on time'}.`,
    `Your connecting train: ${named(ctx.next)}, leaves ${at} at ${istTime(c.expectedDep)}${c.nextDelayMin > 0 ? ` (${c.nextDelayMin} min late)` : ''}.`,
    gap >= 0 ? `Time to change: ${gap} min; about ${need} min needed.` : `You arrive ${-gap} min after the connecting train leaves.`,
  ];
  if (c.decideBy) lines.push(`Decide by: ${istTime(c.decideBy)}.`);
  if (c.level === 'orange' || c.level === 'red') {
    const o = rec.onward[0];
    lines.push(o ? `If you miss it, the next train onward from ${at}: ${o.trainName} at ${istTime(o.dep)}.` : `No other train onward from ${at} was found.`);
    lines.push(`Hotels near the station: ${rec.stay.hotels.length}.`);
  }
  return lines.join('\n');
}

const PLAN_SYSTEM = 'You help an Indian rail passenger who is changing trains. Speak to them as "you". Using only the facts given, '
  + 'write two short plain sentences: what is happening, and the single best next step. Write every number and time as digits, '
  + 'exactly as in the facts. Use the status words as given: never say the change is missed or cannot be made unless the status '
  + 'says Missed or Not possible. Call each train by the name in the facts. No greetings, no emoji, nothing that is not in the facts.';

/** Two sentences of plan B, in the app's language (lang 'hi': Hindi in Devanagari). Cached per connection state and language. */
export async function summarise(c: ConnectionResult, rec: { onward: { trainName: string; dep: number }[]; stay: { hotels: unknown[] } }, ctx: PlanContext = {}): Promise<string | undefined> {
  const lang = ctx.lang === 'hi' ? 'hi' : 'en';
  const k = `${c.at}|${c.level}|${Math.round(c.marginMin / 10)}|${ctx.next?.trainNo ?? ''}|${rec.onward[0]?.dep}|${lang}`;
  if (cache.has(k)) return cache.get(k);
  const system = PLAN_SYSTEM + (lang === 'hi' ? ' Answer in simple Hindi, in Devanagari script; keep train names, station names and digits as written.' : '');
  const out = await ask(system, planFacts(c, rec, ctx), 160);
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
