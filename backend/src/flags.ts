import { get } from './db';

/**
 * Runtime switches, changeable without a new build or deploy:
 *   1. the table row CONFIG / FLAGS (edit it in the DynamoDB console), else
 *   2. env, else
 *   3. off.
 * Read at most once a minute per function instance.
 *   waEnabled: true|false (env WA_ENABLED): the app shows Meta WhatsApp (sign-in start, Save contact). The Meta bot and
 *     webhook do not read it.
 *   waProvider: 'twilio' | 'meta' | 'off' (env WA_PROVIDER): which transport sends per-trip WhatsApp updates (twilio.ts).
 *   waTrialNumber: '+9198…' (env WA_TRIAL_NUMBER): the one tester joined to the Twilio WhatsApp sandbox; only this number
 *     may turn a trip's "WhatsApp updates" on.
 */
const TTL_MS = 60_000;
export type WaProvider = 'twilio' | 'meta' | 'off';
interface Flags { waEnabled: boolean; waProvider: WaProvider; waTrialNumber: string }
let cache: { at: number; flags: Flags } | null = null;

const envOn = (v: string | undefined) => v === '1' || v?.toLowerCase() === 'true';
const provider = (v: unknown): WaProvider | undefined => (v === 'twilio' || v === 'meta' || v === 'off' ? v : undefined);
/** Digits of an E.164 number ('' when not one). */
export const digits = (v: unknown) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 8 && d.length <= 15 ? d : ''; };

async function flags(now = Date.now()): Promise<Flags> {
  if (cache && now - cache.at < TTL_MS) return cache.flags;
  let row: { waEnabled?: unknown; waProvider?: unknown; waTrialNumber?: unknown } | undefined;
  try { row = await get('CONFIG', 'FLAGS'); } catch (e) { console.warn('flags: read failed', (e as Error)?.name); }
  let wa: boolean | undefined;
  if (typeof row?.waEnabled === 'boolean') wa = row.waEnabled;
  else if (row?.waEnabled === 'true' || row?.waEnabled === 'false') wa = row.waEnabled === 'true';
  const f: Flags = {
    waEnabled: wa ?? envOn(process.env.WA_ENABLED),
    waProvider: provider(row?.waProvider) ?? provider(process.env.WA_PROVIDER) ?? 'off',
    waTrialNumber: digits(row?.waTrialNumber) || digits(process.env.WA_TRIAL_NUMBER),
  };
  cache = { at: now, flags: f };
  return f;
}

export const waEnabled = async (now = Date.now()): Promise<boolean> => (await flags(now)).waEnabled;
export const waProvider = async (now = Date.now()): Promise<WaProvider> => (await flags(now)).waProvider;
/** The trial tester's number as digits ('' when none). */
export const waTrialNumber = async (now = Date.now()): Promise<string> => (await flags(now)).waTrialNumber;

/** For tests: read the flags again on the next call. */
export const resetFlags = () => { cache = null; };
