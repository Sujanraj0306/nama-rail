/**
 * Per-client limits for routes anyone can call (sign-in, search, new trips). Each check is one atomic counter write
 * (db.incr with `below`), so parallel requests never get past it. Addresses are keyed with an HMAC under a secret salt
 * (a plain hash of an IPv4 address can be reversed by trying all 2^32), kept in the table as CONFIG / LIMITS.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { get, incr, putIf } from './db';

type Ev = { headers?: Record<string, string | undefined> | null; requestContext?: { http?: { sourceIp?: string } } };

/**
 * The caller's address: behind CloudFront (BEHIND_CDN) the viewer address CloudFront sets, else API Gateway's source IP.
 * Local servers pass none, so local runs and e2e are never limited.
 */
export function clientIp(e: Ev): string | undefined {
  const viewer = process.env.BEHIND_CDN ? Object.entries(e?.headers ?? {}).find(([k]) => k.toLowerCase() === 'cloudfront-viewer-address')?.[1] : undefined;
  return viewer?.replace(/:\d+$/, '') || e?.requestContext?.http?.sourceIp || undefined;
}

// env LIMITS_SALT, else made once and kept in the table: the first writer wins, everyone reads that one back
let saltP: Promise<string> | null = null;
const salt = () => (saltP ??= loadSalt().catch((e) => { saltP = null; throw e; }));
async function loadSalt(): Promise<string> {
  if (process.env.LIMITS_SALT) return process.env.LIMITS_SALT;
  const have = await get<{ value?: string }>('CONFIG', 'LIMITS');
  if (have?.value) return have.value;
  const value = randomBytes(32).toString('base64url');
  if (await putIf({ pk: 'CONFIG', sk: 'LIMITS', value }, 'value', undefined, false)) return value;
  const won = await get<{ value?: string }>('CONFIG', 'LIMITS');
  if (!won?.value) throw new Error('limits: no salt');
  return won.value;
}
/** For tests: load the salt again. */
export const resetSalt = () => { saltP = null; };
const hashed = async (ip: string) => `IP#${createHmac('sha256', await salt()).update(ip).digest('hex').slice(0, 24)}`;
const slot = (kind: string, windowMs: number, now: number) => `${kind}#${Math.floor(now / windowMs)}`;
const expiry = (windowMs: number, now: number) => Math.floor(now / 1000) + Math.ceil((2 * windowMs) / 1000);

/** One more request of `kind` from this address in the current window; false once `max` were made. No address: true. */
export async function allows(ip: string | undefined, kind: string, max: number, windowMs: number): Promise<boolean> {
  if (!ip) return true;
  const now = Date.now();
  return (await incr(await hashed(ip), slot(kind, windowMs, now), { below: max, ttl: expiry(windowMs, now) })) !== null;
}

/**
 * Limits counted in units spent rather than requests (RailKit calls a search made): `hasBudget` checks that this
 * address has spent less than `max` in the current window (adds nothing), `spend` adds what a request used.
 */
export async function hasBudget(ip: string | undefined, kind: string, max: number, windowMs: number): Promise<boolean> {
  if (!ip) return true;
  const now = Date.now();
  return (await incr(await hashed(ip), slot(kind, windowMs, now), { by: 0, below: max, ttl: expiry(windowMs, now) })) !== null;
}
export async function spend(ip: string | undefined, kind: string, n: number, windowMs: number): Promise<void> {
  if (!ip || !(n > 0)) return;
  const now = Date.now();
  await incr(await hashed(ip), slot(kind, windowMs, now), { by: n, ttl: expiry(windowMs, now) });
}
