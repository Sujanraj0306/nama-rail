/**
 * Per-client limits for routes anyone can call (sign-in, search, new trips). Each check is one atomic counter write
 * (db.incr with `below`), so parallel requests never get past it. Addresses are hashed in the keys.
 */
import { createHash } from 'node:crypto';
import { incr } from './db';

type Ev = { headers?: Record<string, string | undefined> | null; requestContext?: { http?: { sourceIp?: string } } };

/**
 * The caller's address: behind CloudFront (BEHIND_CDN) the viewer address CloudFront sets, else API Gateway's source IP.
 * Local servers pass none, so local runs and e2e are never limited.
 */
export function clientIp(e: Ev): string | undefined {
  const viewer = process.env.BEHIND_CDN ? Object.entries(e?.headers ?? {}).find(([k]) => k.toLowerCase() === 'cloudfront-viewer-address')?.[1] : undefined;
  return viewer?.replace(/:\d+$/, '') || e?.requestContext?.http?.sourceIp || undefined;
}

const hashed = (ip: string) => `IP#${createHash('sha256').update(ip).digest('hex').slice(0, 24)}`;
const slot = (kind: string, windowMs: number, now: number) => `${kind}#${Math.floor(now / windowMs)}`;
const expiry = (windowMs: number, now: number) => Math.floor(now / 1000) + Math.ceil((2 * windowMs) / 1000);

/** One more request of `kind` from this address in the current window; false once `max` were made. No address: true. */
export async function allows(ip: string | undefined, kind: string, max: number, windowMs: number): Promise<boolean> {
  if (!ip) return true;
  const now = Date.now();
  return (await incr(hashed(ip), slot(kind, windowMs, now), { below: max, ttl: expiry(windowMs, now) })) !== null;
}

/**
 * Limits counted in units spent rather than requests (RailKit calls a search made): `hasBudget` checks that this
 * address has spent less than `max` in the current window (adds nothing), `spend` adds what a request used.
 */
export async function hasBudget(ip: string | undefined, kind: string, max: number, windowMs: number): Promise<boolean> {
  if (!ip) return true;
  const now = Date.now();
  return (await incr(hashed(ip), slot(kind, windowMs, now), { by: 0, below: max, ttl: expiry(windowMs, now) })) !== null;
}
export async function spend(ip: string | undefined, kind: string, n: number, windowMs: number): Promise<void> {
  if (!ip || !(n > 0)) return;
  const now = Date.now();
  await incr(hashed(ip), slot(kind, windowMs, now), { by: n, ttl: expiry(windowMs, now) });
}
