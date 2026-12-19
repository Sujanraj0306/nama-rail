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

export type RkFn = 'checkPNRStatus' | 'getTrainInfo' | 'trackTrainV2' | 'searchTrainBetweenStations' | 'fareLookup' | 'getAvailability' | 'stationByCode' | 'stationsByName' | 'getLiveTrainMap' | 'getTrainDelays' | 'getTrainHistory';
export type RkFail = 'budget' | 'timeout' | 'error' | 'api';
export type RkResult =
  | { ok: true; data: any; at: number; cached: boolean }
  | { ok: false; reason: RkFail; error?: string; at: number; notFound?: boolean };

const TIMEOUT_MS: Partial<Record<RkFn, number>> = { checkPNRStatus: 25_000 };
const DEFAULT_TIMEOUT_MS = 12_000;
let configuredWith = '';

/** PNR digits never go into cache keys or logs. */
const keyArgs = (fn: RkFn, args: string[]) => (fn === 'checkPNRStatus' ? args.map((a) => createHash('sha256').update(a).digest('hex').slice(0, 16)) : args);
// Definite answers ("no fare for this date", "PNR flushed") are cached briefly; auth, rate-limit and server errors are not.
/** A definite "no such thing" answer (404, or the text says not found), as against quota, rate limit or server trouble. */
export const isNotFound = (status: number | undefined, error: string) => status === 404 || (cacheableFailure(status) && /not\s*found|no\s+(data|record|history)/i.test(error));
// RailKit's "Unable to Process the request" is its upstream failing (seen for a PNR booked minutes earlier): never cached.
const transientError = (error: string) => /unable to process|try again|temporar|timed? ?out|server error|bad gateway|unavailable/i.test(error);
const cacheableFailure = (status?: number, error = '') => !transientError(error) && (status === undefined || (status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status)));
const log = (fn: RkFn, ms: number, ok: boolean, month: number, reason?: RkFail) =>
  console.log(`railkit ${fn} ${ms} ${ok ? 'ok' : 'fail'} month=${month}${reason ? ' ' + reason : ''}`);

class Timeout extends Error {}

/**
 * When RailKit says the plan's quota is used up (or the key is not subscribed), it is not called again for an hour; after
 * a plain rate limit (429), for a minute. Every function shares the pause through one row (RAILKIT / OFF), so searches
 * go straight to the cache and the 2016 timetable with their honest notes instead of repeating failed calls.
 */
const OFF_QUOTA_MS = 60 * 60_000, OFF_RATE_MS = 60_000;
let offUntil = 0; // this instance's copy of the row
export function pauseFor(status: number | undefined, error: string): { ms: number; why: 'quota' | 'rate' } | null {
  if (/quota|exceeded|not subscribed|subscription/i.test(error)) return { ms: OFF_QUOTA_MS, why: 'quota' };
  if (status === 429 || /too many requests|rate limit|\b429\b/i.test(error)) return { ms: OFF_RATE_MS, why: 'rate' };
  return null;
}
async function paused(now: number): Promise<boolean> {
  if (offUntil > now) return true;
  const row = await get<{ until?: number }>('RAILKIT', 'OFF').catch(() => undefined);
  if ((row?.until ?? 0) > now) { offUntil = row!.until!; return true; }
  return false;
}
async function pause(now: number, p: { ms: number; why: string }) {
  if (offUntil > now) return;
  offUntil = now + p.ms;
  console.log(`railkit off ${p.why} ${Math.round(p.ms / 60_000)}m`);
  await put({ pk: 'RAILKIT', sk: 'OFF', until: offUntil, why: p.why, ttl: Math.floor(offUntil / 1000) + 3600 }).catch(() => {});
}
/** For tests: forget this instance's copy of the pause. */
export const resetPause = () => { offUntil = 0; };

/** Counts the SDK calls (not cache hits) made inside one piece of work, e.g. one search (meta.railkitCalls). */
const counter = new AsyncLocalStorage<{ n: number }>();
export async function countCalls<T>(work: () => Promise<T>): Promise<{ value: T; calls: number }> {
  const box = { n: 0 };
  const value = await counter.run(box, work);
  return { value, calls: box.n };
}
/** Calls counted so far in the current piece of work (0 outside countCalls). */
export const callsSoFar = () => counter.getStore()?.n ?? 0;

/**
 * `cache: false`: no cache row (the Live Train Map is ~800 KB; the caller keeps what it needs). `ttlFor`: the cache time of
 * an answer from its (trimmed) data, e.g. a finished run 30 days, one still running a few hours. `failTtl`: how long a
 * definite not-found answer ("no run on this date") is cached; any other failure 10 min at most.
 */
export async function call(fn: RkFn, args: string[], ttlSeconds: number, opts: { trim?: (data: any) => any; timeoutMs?: number; cache?: boolean; ttlFor?: (data: any) => number; failTtl?: number } = {}): Promise<RkResult | null> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) return null;
  const pk = `RKCACHE#${fn}#${keyArgs(fn, args).join('#')}`;
  const now = Date.now();
  let month = 0;
  try {
    const hit = opts.cache === false ? undefined : await get<{ ok: boolean; data?: any; error?: string; at: number; exp: number }>(pk, 'V');
    if (hit && hit.exp > now) return hit.ok ? { ok: true, data: hit.data, at: hit.at, cached: true } : { ok: false, reason: 'api', error: hit.error, at: hit.at, notFound: isNotFound(undefined, hit.error ?? '') };

    if (await paused(now)) return { ok: false, reason: 'budget', at: now }; // quota gone or rate-limited: no call, nothing counted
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
      const keep = opts.ttlFor ? opts.ttlFor(data) : ttlSeconds;
      if (opts.cache !== false) await put({ pk, sk: 'V', ok: true, data, at: now, exp: now + keep * 1000, ttl: Math.floor(now / 1000) + keep + 3600 }).catch(() => {});
      return { ok: true, data, at: now, cached: false };
    }
    const error = String(res?.error ?? 'empty response').slice(0, 200);
    log(fn, ms, false, month, 'api');
    const p = pauseFor(res?.statusCode, error);
    if (p) await pause(now, p);
    const notFound = isNotFound(res?.statusCode, error);
    if (opts.cache !== false && cacheableFailure(res?.statusCode, error)) {
      const s = notFound && opts.failTtl ? opts.failTtl : Math.min(ttlSeconds, 600);
      await put({ pk, sk: 'V', ok: false, error, at: now, exp: now + s * 1000, ttl: Math.floor(now / 1000) + s + 3600 }).catch(() => {});
    }
    return { ok: false, reason: 'api', error, at: now, notFound };
  } catch (e) {
    const reason: RkFail = e instanceof Timeout ? 'timeout' : 'error';
    log(fn, Date.now() - now, false, month, reason);
    const p = reason === 'error' ? pauseFor((e as any)?.status ?? (e as any)?.response?.status, String((e as Error)?.message ?? '')) : null;
    if (p) await pause(now, p);
    return { ok: false, reason, at: now };
  }
}
