import { AdminDeleteUserCommand, AdminUserGlobalSignOutCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { del, get, put, query } from './db';
import { station } from './rail';
import { dropOwner, load, type TripMeta } from './trips';

/**
 * Accounts, one per phone number (E.164). Rows:
 *   USER#<phone> / META          { phone, createdAt, waOptIn, onboarded, waLastInbound, emailHash?, emailMasked? }
 *                                emailHash: HMAC of the email that signs this number in (auth.ts); the address itself is
 *                                only in Cognito (it sends the codes), emailMasked ("a***@gmail.com") is for screens
 *   USER#<phone> / TRIP#<token>  { token, title, firstDep, lastArr, legs }   (trip summary for "My trips")
 *   USER#<phone> / RT#<hash>     local-mode refresh token index (see auth.ts)
 */
export interface User { phone: string; createdAt: number; waOptIn: boolean; onboarded: boolean; waLastInbound?: number; emailHash?: string; emailMasked?: string }
export interface TripLink { token: string; title: string; firstDep: number; lastArr: number; legs: number }

const pk = (phone: string) => `USER#${phone}`;

let client: CognitoIdentityProviderClient | null = null;
export const cognito = () => (client ??= new CognitoIdentityProviderClient({}));
export const poolId = () => process.env.COGNITO_POOL_ID ?? '';

const strip = <T extends object>(r: T & { pk?: string; sk?: string; ttl?: number }): T => { const { pk: _p, sk: _s, ttl: _t, ...rest } = r; return rest as T; };

export async function getUser(phone: string): Promise<User | undefined> {
  const u = await get<User & { pk: string; sk: string }>(pk(phone), 'META');
  return u ? strip(u) : undefined;
}

export async function upsertUser(phone: string, patch: Partial<Omit<User, 'phone' | 'createdAt'>> = {}): Promise<User> {
  const u = await getUser(phone);
  const next: User = { phone, createdAt: u?.createdAt ?? Date.now(), waOptIn: u?.waOptIn ?? false, onboarded: u?.onboarded ?? false, waLastInbound: u?.waLastInbound, emailHash: u?.emailHash, emailMasked: u?.emailMasked };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as any)[k] = v;
  await put({ pk: pk(phone), sk: 'META', ...next });
  return next;
}

export async function setPrefs(phone: string, p: { waOptIn?: unknown; onboarded?: unknown }): Promise<User> {
  const patch: Partial<User> = {};
  // WhatsApp alerts only to a number that proved itself on WhatsApp (an email sign-in proves only the email)
  if (p?.waOptIn === false || (p?.waOptIn === true && (await getUser(phone))?.waLastInbound)) patch.waOptIn = p.waOptIn as boolean;
  if (typeof p?.onboarded === 'boolean') patch.onboarded = p.onboarded;
  return upsertUser(phone, patch);
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(\-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
const stopName = (l: TripMeta['legs'][number], code: string) => {
  const n = station(code)?.name ?? l.stops?.find((s) => s.code === code)?.name;
  return n ? titleCase(n) : code;
};
export function tripSummary(t: TripMeta): TripLink {
  const first = t.legs[0], last = t.legs[t.legs.length - 1];
  return {
    token: t.token,
    title: first && last ? `${stopName(first, first.from)} → ${stopName(last, last.to)}` : 'Trip',
    firstDep: first?.schedDep ?? t.createdAt,
    lastArr: last?.schedArr ?? t.createdAt,
    legs: t.legs.length,
  };
}

export async function linkTrip(phone: string, t: TripMeta): Promise<TripLink> {
  const s = tripSummary(t);
  await put({ pk: pk(phone), sk: `TRIP#${t.token}`, ...s });
  // whatsapp unit: the account's number follows this trip on WhatsApp; alerts go only while waOptIn is on (notify.ts)
  const wa = phone.replace(/\D/g, '');
  await put({ pk: `TRIP#${t.token}`, sk: `WA#${wa}`, phone: wa, ttl: Math.max(Math.floor(Date.now() / 1000) + 30 * 86400, Math.floor(s.lastArr / 1000) + 2 * 86400) });
  return s;
}

export const unlinkTrip = (phone: string, token: string) => del(pk(phone), `TRIP#${token}`);

export async function tripsForPhone(phone: string): Promise<TripLink[]> {
  const rows = await query<TripLink & { pk: string; sk: string }>(pk(phone), 'TRIP#');
  return rows.map((r) => strip(r)).sort((a, b) => a.firstDep - b.firstDep);
}

/**
 * Link trips by token (trips created while signed in, or claimed from this device). Unknown tokens are skipped, and so
 * are trips that belong to another account: holding a trip's link does not make it yours.
 */
export async function linkTrips(phone: string, tokens: unknown): Promise<number> {
  const list = [...new Set((Array.isArray(tokens) ? tokens : []).filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9]{8,40}$/.test(x)))].slice(0, 20);
  let n = 0;
  for (const token of list) { const t = await load(token); if (t && (!t.owner || t.owner === phone)) { await linkTrip(phone, t); n++; } }
  return n;
}

/** "My trips": summaries refreshed from the trips (legs may have changed); links to trips that no longer exist are dropped. */
export async function myTrips(phone: string): Promise<TripLink[]> {
  const out: TripLink[] = [];
  for (const l of await tripsForPhone(phone)) {
    const t = await load(l.token);
    if (!t) { await unlinkTrip(phone, l.token); continue; }
    const s = tripSummary(t);
    if (s.title !== l.title || s.firstDep !== l.firstDep || s.lastArr !== l.lastArr || s.legs !== l.legs) await put({ pk: pk(phone), sk: `TRIP#${t.token}`, ...s });
    out.push(s);
  }
  return out.sort((a, b) => a.firstDep - b.firstDep);
}

/**
 * Delete the account: every USER# row (profile, trip links, local sessions), the Cognito user and its sessions,
 * and the WhatsApp links for that number so no more alerts go to it. Trips themselves stay (they are shared by link).
 */
export async function deleteUser(phone: string): Promise<void> {
  const rows = await query<{ pk: string; sk: string; token?: string }>(pk(phone), '');
  if (poolId()) {
    for (const Cmd of [AdminUserGlobalSignOutCommand, AdminDeleteUserCommand]) {
      try { await cognito().send(new Cmd({ UserPoolId: poolId(), Username: phone })); }
      catch (e: any) { if (e?.name !== 'UserNotFoundException') throw e; }
    }
  }
  // WhatsApp sends numbers without the +; links are kept under that form.
  const wa = phone.replace(/\D/g, '');
  const link = await get<{ token?: string }>(`PHONE#${wa}`, 'META');
  const tokens = new Set(rows.filter((r) => r.sk.startsWith('TRIP#')).map((r) => r.sk.slice(5)));
  if (link?.token) tokens.add(link.token);
  for (const t of tokens) await del(`TRIP#${t}`, `WA#${wa}`);
  // the trips stay, but no longer name this number as their owner
  for (const token of tokens) await dropOwner(token, phone);
  await del(`PHONE#${wa}`, 'META');
  // the account's index of its trips (trips.ts, for duplicates)
  for (const r of await query<{ pk: string; sk: string }>(`TRIPS#U:${phone}`)) await del(r.pk, r.sk);
  for (const r of rows) {
    if (r.sk.startsWith('RT#')) await del(`AUTHRT#${r.sk.slice(3)}`, 'META');
    await del(r.pk, r.sk);
  }
}
