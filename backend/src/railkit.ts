/**
 * The only door to RailKit (Indian Railways data through the `railkit` npm SDK; its REST API is not on our plan).
 * call() adds a DynamoDB cache, the monthly budget, a timeout and one log line per SDK call, and never throws.
 * No RAPIDAPI_KEY (local runs, tests) means null at once, with no SDK call.
 */
import * as rk from 'railkit';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { get, put } from './db';
import { monthlyCap, takeCall } from './budget';

export type RkFn = 'checkPNRStatus' | 'getTrainInfo' | 'trackTrainV2' | 'searchTrainBetweenStations' | 'fareLookup' | 'getAvailability' | 'stationByCode' | 'stationsByName';
export type RkFail = 'budget' | 'timeout' | 'error' | 'api';
export type RkResult =
  | { ok: true; data: any; at: number; cached: boolean }
  | { ok: false; reason: RkFail; error?: string; at: number };

const TIMEOUT_MS: Partial<Record<RkFn, number>> = { checkPNRStatus: 25_000 };
const DEFAULT_TIMEOUT_MS = 12_000;
let configuredWith = '';

/** PNR digits never go into cache keys or logs. */
const keyArgs = (fn: RkFn, args: string[]) => (fn === 'checkPNRStatus' ? args.map((a) => createHash('sha256').update(a).digest('hex').slice(0, 16)) : args);
// Definite answers ("no fare for this date", "PNR flushed") are cached briefly; auth, rate-limit and server errors are not.
const cacheableFailure = (status?: number) => status === undefined || (status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status));
const log = (fn: RkFn, ms: number, ok: boolean, month: number, reason?: RkFail) =>
  console.log(`railkit ${fn} ${ms} ${ok ? 'ok' : 'fail'} month=${month}${reason ? ' ' + reason : ''}`);

class Timeout extends Error {}

/** Counts the SDK calls (not cache hits) made inside one piece of work, e.g. one search (meta.railkitCalls). */
const counter = new AsyncLocalStorage<{ n: number }>();
export async function countCalls<T>(work: () => Promise<T>): Promise<{ value: T; calls: number }> {
  const box = { n: 0 };
  const value = await counter.run(box, work);
  return { value, calls: box.n };
}
/** Calls counted so far in the current piece of work (0 outside countCalls). */
export const callsSoFar = () => counter.getStore()?.n ?? 0;

export async function call(fn: RkFn, args: string[], ttlSeconds: number, opts: { trim?: (data: any) => any; timeoutMs?: number } = {}): Promise<RkResult | null> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) return null;
  const pk = `RKCACHE#${fn}#${keyArgs(fn, args).join('#')}`;
  const now = Date.now();
  let month = 0;
  try {
    const hit = await get<{ ok: boolean; data?: any; error?: string; at: number; exp: number }>(pk, 'V');
    if (hit && hit.exp > now) return hit.ok ? { ok: true, data: hit.data, at: hit.at, cached: true } : { ok: false, reason: 'api', error: hit.error, at: hit.at };

    const taken = await takeCall(now);
    if (taken === null) { log(fn, 0, false, monthlyCap(), 'budget'); return { ok: false, reason: 'budget', at: now }; }
    month = taken;
    const box = counter.getStore();
    if (box) box.n++;

    if (configuredWith !== key) { rk.configure(key); configuredWith = key; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const res: any = await Promise.race([
      (rk as any)[fn](...args),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Timeout()), opts.timeoutMs ?? TIMEOUT_MS[fn] ?? DEFAULT_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    const ms = Date.now() - now;

    if (res?.success === true) {
      const data = opts.trim ? opts.trim(res.data) : res.data;
      log(fn, ms, true, month);
      await put({ pk, sk: 'V', ok: true, data, at: now, exp: now + ttlSeconds * 1000, ttl: Math.floor(now / 1000) + ttlSeconds + 3600 }).catch(() => {});
      return { ok: true, data, at: now, cached: false };
    }
    const error = String(res?.error ?? 'empty response').slice(0, 200);
    log(fn, ms, false, month, 'api');
    if (cacheableFailure(res?.statusCode)) {
      const s = Math.min(ttlSeconds, 600);
      await put({ pk, sk: 'V', ok: false, error, at: now, exp: now + s * 1000, ttl: Math.floor(now / 1000) + s + 3600 }).catch(() => {});
    }
    return { ok: false, reason: 'api', error, at: now };
  } catch (e) {
    const reason: RkFail = e instanceof Timeout ? 'timeout' : 'error';
    log(fn, Date.now() - now, false, month, reason);
    return { ok: false, reason, at: now };
  }
}
