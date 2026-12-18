import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { AdminCreateUserCommand, AdminGetUserCommand, AdminInitiateAuthCommand, AdminRespondToAuthChallengeCommand, AdminSetUserPasswordCommand, InitiateAuthCommand, RevokeTokenCommand } from '@aws-sdk/client-cognito-identity-provider';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { ddb, del, get, put, query } from './db';
import { cognito, deleteUser, getUser, linkTrips, myTrips, poolId, setPrefs, upsertUser } from './accounts';
import { nonceKey } from './handlers/authTriggers';
import { maskPhone, normalisePhone } from './privacy';
import { UserError } from './trips';
import { sendTemplate, sendText } from './whatsapp';

/**
 * Phone sign-in. The phone number (E.164) is the identity; WhatsApp proves the user owns it:
 *  1. POST /auth/start { phone } -> a pending login and the text "LOGIN 482913" for the user to send from that number
 *     (the app opens wa.me with it). If an approved template is set (WA_OTP_TEMPLATE), a separate code is also sent TO
 *     the phone and can be typed in the app instead.
 *  2. The WhatsApp webhook (signed by Meta, see verifyWebhookSignature) calls handleLoginMessage, which marks the login done.
 *  3. POST /auth/verify { loginId, code? } -> tokens. Cognito issues them in production (custom auth with a one-time nonce
 *     that handlers/authTriggers.ts checks); with no COGNITO_POOL_ID the backend signs its own HMAC tokens of the same shape.
 * Codes are stored only as HMACs and live 5 minutes. Rows:
 *   AUTH#<phone> / LOGIN#<key>   pending login { waHash, otpHash?, exp, verified, waAt? }   (key = sha256(loginId))
 *   LOGIN#<key> / META           { phone, exp } so verify can find the login from loginId alone
 *   AUTH#<phone> / START#<ms>…   one per start, for the 3-per-10-minutes limit
 *   AUTH#<phone> / FAILS, LOCK   code attempts in a 15-minute window, and the lock
 *   AUTHRT#<hash> / META         local-mode refresh token { phone, exp }, indexed under USER#<phone> / RT#<hash>
 *   AUTHREVOKED#<origin_jti>     signed-out sessions; their id tokens stop working at once
 */

const MIN = 60_000;
const CODE_TTL = 5 * MIN, START_WINDOW = 10 * MIN, MAX_STARTS = 3, MAX_FAILS = 4, LOCK_MS = 15 * MIN;
const ID_TTL_S = 3600, REFRESH_TTL = 30 * 24 * 60 * MIN, NONCE_TTL = MIN;
const LOCAL_ISS = 'nama-rail-local', LOCAL_AUD = 'nama-rail';
const TABLE = process.env.TABLE ?? 'nama-rail';

const local = () => !!process.env.LOCAL_DB;
const clientId = () => process.env.COGNITO_CLIENT_ID ?? '';
const sec = (ms: number) => Math.floor(ms / 1000);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const b64 = (s: string) => Buffer.from(s).toString('base64url');

export function safeEqual(a: string | Buffer, b: string | Buffer): boolean {
  const x = Buffer.isBuffer(a) ? a : Buffer.from(a), y = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---- server secret (HMAC key for codes and local tokens): env AUTH_SECRET, else made once and kept in the table ----
let secretP: Promise<Buffer> | null = null;
const serverSecret = () => (secretP ??= loadSecret().catch((e) => { secretP = null; throw e; }));
async function loadSecret(): Promise<Buffer> {
  if (process.env.AUTH_SECRET) return Buffer.from(process.env.AUTH_SECRET);
  const Key = { pk: 'CONFIG', sk: 'AUTH' };
  if (local()) {
    let r = await get<{ value: string }>(Key.pk, Key.sk);
    if (!r) { r = { value: randomBytes(32).toString('base64url') }; await put({ ...Key, ...r }); }
    return Buffer.from(r.value, 'base64url');
  }
  // Two cold starts may race: the first write wins and both read it back with a strongly consistent read.
  const read = async () => (await ddb.send(new GetCommand({ TableName: TABLE, Key, ConsistentRead: true }))).Item?.value as string | undefined;
  let v = await read();
  if (!v) {
    try { await ddb.send(new PutCommand({ TableName: TABLE, Item: { ...Key, value: randomBytes(32).toString('base64url') }, ConditionExpression: 'attribute_not_exists(pk)' })); }
    catch (e: any) { if (e?.name !== 'ConditionalCheckFailedException') throw e; }
    v = await read();
  }
  if (!v) throw new Error('auth: no server secret');
  return Buffer.from(v, 'base64url');
}
const mac = async (label: string, ...parts: string[]) => createHmac('sha256', await serverSecret()).update([label, ...parts].join('|')).digest('base64url');

// ---- limits ----
async function assertNotLocked(phone: string) {
  const l = await get<{ until: number }>(`AUTH#${phone}`, 'LOCK');
  const left = (l?.until ?? 0) - Date.now();
  if (left > 0) throw new UserError(`Too many wrong codes. Try again in ${Math.ceil(left / MIN)} minutes.`, 429);
}
const clearFails = (phone: string) => del(`AUTH#${phone}`, 'FAILS');
let localQueue: Promise<unknown> = Promise.resolve();
/**
 * Count a code attempt BEFORE comparing, atomically, so parallel guesses cannot all be checked before the lock lands.
 * The count runs in a 15-minute window from the first attempt; it is not cleared by the lock (in-flight guesses keep
 * counting up) and the window is over by the time the lock ends. A right code clears it.
 */
async function countAttempt(phone: string): Promise<number> {
  const Key = { pk: `AUTH#${phone}`, sk: 'FAILS' }, now = Date.now(), cut = now - LOCK_MS, ttl = sec(now + 2 * LOCK_MS);
  if (local()) { // one process: queue the read-then-write steps
    const step = localQueue.then(async () => {
      const r = await get<{ n: number; since: number }>(Key.pk, Key.sk);
      const fresh = !r || r.since <= cut;
      const row = { ...Key, n: fresh ? 1 : r!.n + 1, since: fresh ? now : r!.since, ttl };
      await put(row);
      return row.n;
    });
    localQueue = step.catch(() => {});
    return step;
  }
  const names = { '#n': 'n', '#s': 'since', '#t': 'ttl' };
  for (let i = 0; i < 3; i++) {
    try {
      const r = await ddb.send(new UpdateCommand({ TableName: TABLE, Key, UpdateExpression: 'ADD #n :one SET #t = :t', ConditionExpression: '#s > :cut', ExpressionAttributeNames: names, ExpressionAttributeValues: { ':one': 1, ':t': ttl, ':cut': cut }, ReturnValues: 'UPDATED_NEW' }));
      return Number(r.Attributes?.n);
    } catch (e: any) { if (e?.name !== 'ConditionalCheckFailedException') throw e; }
    try { // no window yet, or it ended: start a new one
      await ddb.send(new UpdateCommand({ TableName: TABLE, Key, UpdateExpression: 'SET #n = :one, #s = :now, #t = :t', ConditionExpression: 'attribute_not_exists(#s) OR #s <= :cut', ExpressionAttributeNames: names, ExpressionAttributeValues: { ':one': 1, ':now': now, ':t': ttl, ':cut': cut } }));
      return 1;
    } catch (e: any) { if (e?.name !== 'ConditionalCheckFailedException') throw e; }
  }
  throw new Error('auth: attempt counter busy');
}
async function lockOut(phone: string): Promise<never> {
  const now = Date.now();
  await put({ pk: `AUTH#${phone}`, sk: 'LOCK', until: now + LOCK_MS, ttl: sec(now + LOCK_MS) + 60 });
  console.log('auth locked', maskPhone(phone));
  throw new UserError('Too many wrong codes. Try again in 15 minutes.', 429);
}

// ---- login ----
interface LoginRow { pk: string; sk: string; key: string; phone: string; waHash: string; otpHash?: string; exp: number; verified: boolean; waAt?: number; ttl: number }

export async function startLogin(input: { phone?: unknown }) {
  const phone = normalisePhone(input?.phone);
  if (!phone) throw new UserError('Enter your mobile number, like 98765 43210 or +91 98765 43210.');
  await assertNotLocked(phone);
  const now = Date.now();
  const recent = (await query<{ at: number }>(`AUTH#${phone}`, 'START#')).filter((r) => r.at > now - START_WINDOW);
  if (recent.length >= MAX_STARTS) throw new UserError('Too many sign-in attempts for this number. Try again in 10 minutes.', 429);
  await put({ pk: `AUTH#${phone}`, sk: `START#${String(now).padStart(15, '0')}#${randomBytes(3).toString('hex')}`, at: now, ttl: sec(now + START_WINDOW) + 60 });

  const loginId = randomBytes(18).toString('base64url'), key = sha(loginId), code = sixDigits(), exp = now + CODE_TTL;
  // The code in waText goes back to this client, so it only proves anything when it arrives FROM the phone on WhatsApp.
  // A code the user may type in the app must reach the phone without passing through here: a separate one, by template.
  let otpHash: string | undefined, codeSent = false;
  const tpl = process.env.WA_OTP_TEMPLATE;
  if (tpl && process.env.WA_TOKEN) {
    const otp = sixDigits();
    // authentication templates carry the code twice: in the body and in the copy-code button (whatsapp unit)
    codeSent = await sendTemplate(phone.slice(1), tpl, [otp], { lang: process.env.WA_OTP_LANG ?? 'en_US', copyCode: otp }).catch(() => false);
    if (codeSent) otpHash = await mac('otp', phone, otp);
  }
  const row: LoginRow = { pk: `AUTH#${phone}`, sk: `LOGIN#${key}`, key, phone, waHash: await mac('wa', phone, code), otpHash, exp, verified: false, ttl: sec(exp) + 60 };
  await put(row);
  await put({ pk: `LOGIN#${key}`, sk: 'META', phone, exp, ttl: sec(exp) + 60 });
  const waText = `LOGIN ${code}`;
  const num = (process.env.WA_NUMBER ?? '').replace(/\D/g, '');
  return { loginId, waLink: `https://wa.me/${num}?text=${encodeURIComponent(waText)}`, waText, codeSent };
}

const expired = () => new UserError('This sign-in has expired. Start again.', 410);

/** 200 with tokens, 202 while waiting for the WhatsApp message, 4xx otherwise. */
export async function verifyLogin(input: { loginId?: unknown; code?: unknown }): Promise<{ status: 200 | 202; body: unknown }> {
  if (typeof input?.loginId !== 'string' || !input.loginId) throw new UserError('Missing loginId');
  const key = sha(input.loginId), now = Date.now();
  const ptr = await get<{ phone: string; exp: number }>(`LOGIN#${key}`, 'META');
  if (!ptr || ptr.exp <= now) throw expired();
  const phone = ptr.phone;
  const l = await get<LoginRow>(`AUTH#${phone}`, `LOGIN#${key}`);
  if (!l || l.exp <= now) throw expired();
  await assertNotLocked(phone);
  if (!l.verified) {
    const code = input.code == null ? '' : String(input.code).replace(/\s/g, '');
    if (!code) return { status: 202, body: { pending: true } };
    if (!l.otpHash) throw new UserError('Send the LOGIN message on WhatsApp to finish signing in.');
    const tries = await countAttempt(phone);
    if (tries > MAX_FAILS) await lockOut(phone);
    if (!/^\d{6}$/.test(code) || !safeEqual(l.otpHash, await mac('otp', phone, code))) {
      if (tries >= MAX_FAILS) await lockOut(phone); // the 4th wrong code
      const left = MAX_FAILS - tries;
      throw new UserError(`Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.`, 400);
    }
  }
  await del(`LOGIN#${key}`, 'META');
  await del(`AUTH#${phone}`, `LOGIN#${key}`);
  await clearFails(phone);
  await upsertUser(phone, l.waAt ? { waLastInbound: l.waAt } : {});
  const tokens = poolId() ? await cognitoTokens(phone) : await localTokens(phone);
  console.log('auth signed in', maskPhone(phone));
  return { status: 200, body: { ...tokens, phoneMasked: maskPhone(phone) } };
}

// ---- WhatsApp ----
/** Meta signs every webhook call: X-Hub-Signature-256 = "sha256=" + hex HMAC-SHA256(raw body, app secret). */
export function verifyWebhookSignature(raw: string | Buffer, header: string | undefined, secret = process.env.WA_APP_SECRET ?? ''): boolean {
  if (!secret) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(header ?? '').trim());
  if (!m) return false;
  const want = createHmac('sha256', secret).update(raw).digest();
  return safeEqual(Buffer.from(m[1], 'hex'), want);
}
/** The exact bytes Meta signed. */
export const rawBody = (e: { body?: string; isBase64Encoded?: boolean }) => (e.body ? Buffer.from(e.body, e.isBase64Encoded ? 'base64' : 'utf8') : Buffer.alloc(0));

let warned = false;
/** "LOGIN 482913" from a WhatsApp number completes that number's pending login. Returns true if the message was a login. */
export async function handleLoginMessage(from: string, text: string): Promise<boolean> {
  const m = /^\s*LOGIN\s*:?\s*(\d{6})\s*$/i.exec(String(text ?? ''));
  if (!m) return false;
  // Without the app secret the webhook cannot tell Meta from anyone else, and a fake message would sign in any number.
  if (!process.env.WA_APP_SECRET && !local()) {
    if (!warned) { warned = true; console.warn('auth: WhatsApp sign-in is off until WA_APP_SECRET is set (webhook signatures cannot be checked)'); }
    await sendText(from, 'WhatsApp sign-in is not switched on yet. Please try again later.');
    return true;
  }
  const phone = normalisePhone('+' + String(from ?? '').replace(/\D/g, ''));
  const now = Date.now();
  const hash = phone ? await mac('wa', phone, m[1]) : '';
  const rows = phone ? await query<LoginRow>(`AUTH#${phone}`, 'LOGIN#') : [];
  const hit = rows.find((r) => r.exp > now && !r.verified && safeEqual(r.waHash, hash));
  if (!hit) { await sendText(from, 'That sign-in code has expired or is not for this number. Open Nama Rail and start again.'); return true; }
  await put({ ...hit, verified: true, waAt: now });
  await sendText(from, 'You are signed in to Nama Rail. Go back to the app.');
  return true;
}

// ---- tokens ----
const tokenKey = async () => createHmac('sha256', await serverSecret()).update('jwt-key').digest();
async function signJwt(claims: Record<string, unknown>) {
  const data = `${b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64(JSON.stringify(claims))}`;
  return `${data}.${createHmac('sha256', await tokenKey()).update(data).digest('base64url')}`;
}
async function verifyLocalJwt(token: string): Promise<Record<string, any> | null> {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  if (!safeEqual(s, createHmac('sha256', await tokenKey()).update(`${h}.${p}`).digest('base64url'))) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url').toString());
  return c.iss === LOCAL_ISS && c.aud === LOCAL_AUD && typeof c.exp === 'number' && c.exp > sec(Date.now()) ? c : null;
}
/** Local tokens: id + access live 60 minutes. origin_jti ties them to their refresh token, so signing out ends both. */
async function issueLocal(phone: string, originJti: string) {
  const iat = sec(Date.now());
  const base = { iss: LOCAL_ISS, aud: LOCAL_AUD, sub: phone, iat, exp: iat + ID_TTL_S, origin_jti: originJti };
  return {
    idToken: await signJwt({ ...base, token_use: 'id', phone_number: phone, jti: randomBytes(9).toString('base64url') }),
    accessToken: await signJwt({ ...base, token_use: 'access', jti: randomBytes(9).toString('base64url') }),
    expiresIn: ID_TTL_S,
  };
}
async function localTokens(phone: string) {
  const refreshToken = randomBytes(32).toString('base64url'), h = sha(refreshToken), exp = Date.now() + REFRESH_TTL;
  await put({ pk: `AUTHRT#${h}`, sk: 'META', phone, exp, ttl: sec(exp) });
  await put({ pk: `USER#${phone}`, sk: `RT#${h}`, exp, ttl: sec(exp) });
  return { ...(await issueLocal(phone, h)), refreshToken };
}

async function cognitoTokens(phone: string) {
  const c = cognito(), UserPoolId = poolId(), ClientId = clientId();
  let status: string | undefined;
  try { status = (await c.send(new AdminGetUserCommand({ UserPoolId, Username: phone }))).UserStatus; }
  catch (e: any) {
    if (e?.name !== 'UserNotFoundException') throw e;
    try {
      status = (await c.send(new AdminCreateUserCommand({ UserPoolId, Username: phone, MessageAction: 'SUPPRESS', UserAttributes: [{ Name: 'phone_number', Value: phone }, { Name: 'phone_number_verified', Value: 'true' }] }))).User?.UserStatus ?? 'FORCE_CHANGE_PASSWORD';
    } catch (e2: any) { if (e2?.name !== 'UsernameExistsException') throw e2; status = 'FORCE_CHANGE_PASSWORD'; }
  }
  // New users start in FORCE_CHANGE_PASSWORD, and Cognito would answer the custom challenge with NEW_PASSWORD_REQUIRED.
  // A random permanent password confirms them. It is never stored or shown, and the client allows no password sign-in.
  if (status === 'FORCE_CHANGE_PASSWORD') {
    await c.send(new AdminSetUserPasswordCommand({ UserPoolId, Username: phone, Password: `${randomBytes(24).toString('base64url')}aA1!`, Permanent: true }));
  }
  // The nonce is written before Cognito asks for it; the Verify trigger reads and deletes it in one step.
  const nonce = randomBytes(32).toString('base64url');
  await put({ pk: nonceKey(nonce), sk: 'META', phone, exp: Date.now() + NONCE_TTL, ttl: sec(Date.now() + NONCE_TTL) + 60 });
  const init = await c.send(new AdminInitiateAuthCommand({ UserPoolId, ClientId, AuthFlow: 'CUSTOM_AUTH', AuthParameters: { USERNAME: phone } }));
  if (init.ChallengeName !== 'CUSTOM_CHALLENGE' || !init.Session) throw new Error('auth: unexpected Cognito challenge');
  const r = await c.send(new AdminRespondToAuthChallengeCommand({ UserPoolId, ClientId, ChallengeName: 'CUSTOM_CHALLENGE', Session: init.Session, ChallengeResponses: { USERNAME: phone, ANSWER: nonce } }));
  const a = r.AuthenticationResult;
  if (!a?.IdToken || !a.AccessToken || !a.RefreshToken) throw new Error('auth: Cognito issued no tokens');
  return { idToken: a.IdToken, accessToken: a.AccessToken, refreshToken: a.RefreshToken, expiresIn: a.ExpiresIn ?? ID_TTL_S };
}

let verifier: { verify: (t: string) => Promise<Record<string, any>> } | null = null;
const cognitoVerifier = () => (verifier ??= CognitoJwtVerifier.create({ userPoolId: poolId(), tokenUse: 'id', clientId: clientId() }) as any);

async function idClaims(token: string): Promise<{ phone: string; originJti?: string } | null> {
  try {
    if (poolId()) {
      const c = await cognitoVerifier()!.verify(token);
      const phone = normalisePhone(String(c['cognito:username'] ?? c.phone_number ?? ''));
      return phone ? { phone, originJti: c.origin_jti } : null;
    }
    const c = await verifyLocalJwt(token);
    const phone = c?.token_use === 'id' ? normalisePhone(c.sub) : null;
    return phone ? { phone, originJti: c!.origin_jti } : null;
  } catch { return null; }
}

type Ev = { headers?: Record<string, string | undefined> | null };
const bearer = (e: Ev) => {
  const h = Object.entries(e?.headers ?? {}).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
  return /^Bearer\s+(\S+)$/i.exec(h ?? '')?.[1];
};
const revoked = async (originJti?: string) => !!originJti && !!(await get(`AUTHREVOKED#${originJti}`, 'META'));

/** The signed-in user, or null: valid id token, session not signed out, account not deleted. */
export async function userFromRequest(e: Ev): Promise<{ phone: string } | null> {
  const t = bearer(e);
  const c = t ? await idClaims(t) : null;
  if (!c || (await revoked(c.originJti)) || !(await getUser(c.phone))) return null;
  return { phone: c.phone };
}

export async function refreshSession(input: { refreshToken?: unknown }) {
  const rt = typeof input?.refreshToken === 'string' ? input.refreshToken : '';
  if (!rt) throw new UserError('Missing refreshToken');
  const again = () => new UserError('Please sign in again.', 401);
  if (poolId()) {
    try {
      const a = (await cognito().send(new InitiateAuthCommand({ ClientId: clientId(), AuthFlow: 'REFRESH_TOKEN_AUTH', AuthParameters: { REFRESH_TOKEN: rt } }))).AuthenticationResult;
      if (!a?.IdToken || !a.AccessToken) throw again();
      return { idToken: a.IdToken, accessToken: a.AccessToken, expiresIn: a.ExpiresIn ?? ID_TTL_S };
    } catch (e: any) {
      if (e instanceof UserError) throw e;
      if (['NotAuthorizedException', 'UserNotFoundException'].includes(e?.name)) throw again();
      throw e;
    }
  }
  const h = sha(rt);
  const r = await get<{ phone: string; exp: number }>(`AUTHRT#${h}`, 'META');
  if (!r || r.exp <= Date.now() || (await revoked(h)) || !(await getUser(r.phone))) throw again();
  return issueLocal(r.phone, h);
}

/** Ends this session: the refresh token (body) is revoked, and the id token (header) stops working at once. */
export async function signOut(input: { refreshToken?: unknown }, e: Ev) {
  const rt = typeof input?.refreshToken === 'string' ? input.refreshToken : '';
  const t = bearer(e);
  const ids = new Set<string>();
  const c = t ? await idClaims(t) : null;
  if (c?.originJti) ids.add(c.originJti);
  if (rt && poolId()) await cognito().send(new RevokeTokenCommand({ ClientId: clientId(), Token: rt })).catch((err) => console.warn('auth revoke', err?.name));
  else if (rt) ids.add(sha(rt));
  for (const j of ids) {
    await put({ pk: `AUTHREVOKED#${j}`, sk: 'META', at: Date.now(), ttl: sec(Date.now() + 2 * 60 * MIN) }); // > id token life
    const r = await get<{ phone: string }>(`AUTHRT#${j}`, 'META');
    if (r) { await del(`AUTHRT#${j}`, 'META'); await del(`USER#${r.phone}`, `RT#${j}`); }
  }
  return { ok: true };
}

/** Pending logins go with the account. Start and wrong-code counters stay until they expire (15 minutes at most),
 *  so deleting an account cannot be used to reset the limits. */
async function dropLogins(phone: string) {
  for (const r of await query<LoginRow>(`AUTH#${phone}`, 'LOGIN#')) { await del(`LOGIN#${r.key}`, 'META'); await del(r.pk, r.sk); }
}

// ---- routes (/api/auth/*, /api/me*) ----
type Res = { status: number; body: unknown } | null;

export async function authRoutes(method: string, seg: string[], body: any, e: Ev): Promise<Res> {
  if (method !== 'POST') return null;
  switch (seg[1]) {
    case 'start': return { status: 200, body: await startLogin(body) };
    case 'verify': return verifyLogin(body);
    case 'refresh': return { status: 200, body: await refreshSession(body) };
    case 'signout': return { status: 200, body: await signOut(body, e) };
  }
  return null;
}

export async function meRoutes(method: string, seg: string[], body: any, e: Ev): Promise<Res> {
  const u = await userFromRequest(e);
  if (!u) return { status: 401, body: { error: 'Please sign in.' } };
  const me = (x: { waOptIn: boolean; onboarded: boolean }) => ({ phoneMasked: maskPhone(u.phone), waOptIn: x.waOptIn, onboarded: x.onboarded });
  const sub = seg[1] ?? '';
  if (!sub && method === 'GET') return { status: 200, body: me((await getUser(u.phone))!) };
  if (!sub && method === 'DELETE') { await deleteUser(u.phone); await dropLogins(u.phone); console.log('auth deleted', maskPhone(u.phone)); return { status: 200, body: { ok: true } }; }
  if (sub === 'trips' && method === 'GET') return { status: 200, body: { trips: await myTrips(u.phone) } };
  if (sub === 'claim' && method === 'POST') return { status: 200, body: { claimed: await linkTrips(u.phone, body?.tokens) } };
  if (sub === 'prefs' && method === 'POST') return { status: 200, body: me(await setPrefs(u.phone, body ?? {})) };
  return null;
}
