import { get } from './db';

/**
 * Runtime switches, changeable without a new build or deploy:
 *   1. the table row CONFIG / FLAGS { waEnabled: true|false } (edit it in the DynamoDB console), else
 *   2. env WA_ENABLED ('1' or 'true'; template parameter WaEnabled), else
 *   3. off.
 * Read at most once a minute per function instance. Only the app's screens (via /api/config) and the sign-in start use
 * it: the WhatsApp bot and webhook do not (they keep working for whoever can reach them).
 */
const TTL_MS = 60_000;
let cache: { at: number; waEnabled: boolean } | null = null;

const envOn = (v: string | undefined) => v === '1' || v?.toLowerCase() === 'true';

export async function waEnabled(now = Date.now()): Promise<boolean> {
  if (cache && now - cache.at < TTL_MS) return cache.waEnabled;
  let v: boolean | undefined;
  try {
    const row = await get<{ waEnabled?: unknown }>('CONFIG', 'FLAGS');
    if (typeof row?.waEnabled === 'boolean') v = row.waEnabled;
    else if (row?.waEnabled === 'true' || row?.waEnabled === 'false') v = row.waEnabled === 'true';
  } catch (e) { console.warn('flags: read failed', (e as Error)?.name); }
  const on = v ?? envOn(process.env.WA_ENABLED);
  cache = { at: now, waEnabled: on };
  return on;
}

/** For tests: read the flag again on the next call. */
export const resetFlags = () => { cache = null; };
