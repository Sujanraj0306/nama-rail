/**
 * Sign-in session on this device. Signing in is optional: everything else works without it.
 * Tokens live in IndexedDB (idb-keyval), so they survive app restarts and reinstalling the PWA in the same browser.
 * The id token is refreshed silently when less than 5 minutes are left, and once more if the server answers 401.
 */
import { useSyncExternalStore } from 'react';
import { del as idbDel, get as idbGet, set as idbSet } from 'idb-keyval';

export interface Session { idToken: string; accessToken: string; refreshToken: string; expiresAt: number; phoneMasked: string; onboarded?: boolean; waOptIn?: boolean; emailMasked?: string }
export interface Me { phoneMasked: string; waOptIn: boolean; onboarded: boolean; emailMasked?: string }
export interface AccountTrip { token: string; title: string; firstDep: number; lastArr: number; legs: number }
/** WhatsApp: waLink + waText (send "LOGIN 482913"). Email: via 'email', the code went to emailMasked ("a***@gmail.com"). */
export interface LoginStart { loginId: string; waLink?: string; waText?: string; codeSent: boolean; via?: 'email'; emailMasked?: string }

/** The email typed on the sign-in screen, trimmed and in lower case, or null if it is not one (same rule as the server). */
export function emailFromInput(input: string): string | null {
  const s = String(input ?? '').trim().toLowerCase();
  return s.length <= 254 && /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s) && !s.includes('..') ? s : null;
}
export interface Tokens { idToken: string; accessToken: string; refreshToken: string; expiresIn: number; phoneMasked: string }

export const REFRESH_BEFORE_MS = 5 * 60_000;
export const needsRefresh = (s: Pick<Session, 'expiresAt'>, now: number) => s.expiresAt - now < REFRESH_BEFORE_MS;

/** An HTTP error with its status, so screens can tell "wrong code" (400) from "locked" (429) and "expired" (410). */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

/**
 * The number typed next to the fixed +91, as E.164, or null. Accepts 98765 43210, 098765 43210, 91 98765 43210,
 * and a full international number starting with + (or 00). Same rules as the backend's normalisePhone.
 */
export function phoneFromInput(input: string): string | null {
  let s = String(input ?? '').trim().replace(/[\s().\-\u00a0]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!/^\+?\d+$/.test(s)) return null;
  if (!s.startsWith('+')) {
    if (/^[6-9]\d{9}$/.test(s)) return '+91' + s;
    if (/^0[6-9]\d{9}$/.test(s)) return '+91' + s.slice(1);
    if (/^91[6-9]\d{9}$/.test(s)) return '+' + s;
    return null;
  }
  if (s.startsWith('+91')) return /^\+91[6-9]\d{9}$/.test(s) ? s : null;
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : null;
}

export interface Store { get(): Promise<Session | undefined>; set(s: Session): Promise<void>; clear(): Promise<void> }
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; json(): Promise<any> }>;

export function createSession(deps: { store: Store; fetch: Fetch; now?: () => number; origin?: () => string }) {
  const now = deps.now ?? Date.now;
  let cur: Session | null = null;
  let version = 0; // changes on every session change (for React)
  const listeners = new Set<() => void>();
  const emit = () => { version++; listeners.forEach((f) => f()); };
  const ready: Promise<void> = deps.store.get()
    .then((s) => { if (s?.refreshToken && s.idToken) { cur = s; emit(); } })
    .catch(() => {}); // no IndexedDB (private mode): simply signed out

  /** Stored first, then shown: a reload right after signing in or out must find the same state. */
  async function save(s: Session | null) {
    try { if (s) await deps.store.set(s); else await deps.store.clear(); } catch { /* storage full or blocked: works until reload */ }
    cur = s;
    emit();
  }

  async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await deps.fetch('/api' + path, {
      method,
      headers: { 'x-app-origin': deps.origin?.() ?? '', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(15_000) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, body: j ?? {} };
  }
  const fail = (r: { status: number; body: any }) => new ApiError(r.body?.error ?? `Request failed (${r.status})`, r.status, typeof r.body?.code === 'string' ? r.body.code : undefined);

  let refreshing: Promise<boolean> | null = null;
  /** New id token from the refresh token. One at a time. A 400/401 answer means the session is over (signed out elsewhere,
   *  account deleted, 30 days passed): it is cleared. A network failure keeps it for later. */
  function refresh(): Promise<boolean> {
    const s = cur;
    if (!s) return Promise.resolve(false);
    return (refreshing ??= (async () => {
      try {
        const r = await raw('POST', '/auth/refresh', { refreshToken: s.refreshToken });
        if (cur?.refreshToken !== s.refreshToken) return !!cur; // signed out or in again meanwhile
        if (r.ok && r.body.idToken) {
          await save({ ...s, idToken: r.body.idToken, accessToken: r.body.accessToken ?? s.accessToken, expiresAt: now() + Number(r.body.expiresIn ?? 3600) * 1000 });
          return true;
        }
        if (r.status === 400 || r.status === 401) await save(null);
        return false;
      } catch { return false; } finally { refreshing = null; }
    })());
  }

  /** `{ authorization: 'Bearer …' }` when signed in (refreshing first if the token is about to expire), else `{}`. */
  async function authHeader(): Promise<Record<string, string>> {
    await ready;
    if (cur && needsRefresh(cur, now())) await refresh();
    return cur && cur.expiresAt > now() ? { authorization: `Bearer ${cur.idToken}` } : {};
  }

  /** JSON request with the sign-in header; on a 401 the token is refreshed once and the request retried. */
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const h = await authHeader();
    let r = await raw(method, path, body, h);
    if (r.status === 401 && h.authorization && (await refresh())) r = await raw(method, path, body, await authHeader());
    if (!r.ok) throw fail(r);
    return r.body as T;
  }

  const patchMe = async (m: Partial<Me>) => { if (cur) await save({ ...cur, ...m }); };

  return {
    ready,
    isSignedIn: () => !!cur,
    getPhoneMasked: () => cur?.phoneMasked ?? null,
    current: () => cur,
    authHeader,
    refreshSession: refresh,
    call,
    subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
    version: () => version,

    startLogin: async (phone: string): Promise<LoginStart> => { const r = await raw('POST', '/auth/start', { phone }); if (!r.ok) throw fail(r); return r.body; },
    /** A 6-digit code to the email; the phone number stays the account. Finish with verifyLogin(loginId, code). */
    startEmailLogin: async (phone: string, email: string): Promise<LoginStart> => { const r = await raw('POST', '/auth/start', { phone, email }); if (!r.ok) throw fail(r); return r.body; },
    /** 'pending' while the WhatsApp message has not arrived (202); signed in on 200. Throws ApiError otherwise. */
    verifyLogin: async (loginId: string, code?: string): Promise<'pending' | 'done'> => {
      const r = await raw('POST', '/auth/verify', code ? { loginId, code } : { loginId });
      if (r.status === 202) return 'pending';
      if (!r.ok || !r.body.idToken) throw fail(r);
      const t = r.body as Tokens;
      await save({ idToken: t.idToken, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: now() + Number(t.expiresIn ?? 3600) * 1000, phoneMasked: t.phoneMasked });
      return 'done';
    },
    me: async (): Promise<Me> => { const m = await call<Me>('GET', '/me'); await patchMe(m); return m; },
    setPrefs: async (p: { waOptIn?: boolean; onboarded?: boolean }): Promise<Me> => { const m = await call<Me>('POST', '/me/prefs', p); await patchMe(m); return m; },
    removeTrip: (token: string) => call<{ ok: boolean }>('DELETE', `/me/trips/${encodeURIComponent(token)}`),
    claimTrips: (tokens: string[]) => call<{ claimed: number }>('POST', '/me/claim', { tokens }),
    accountTrips: async (): Promise<AccountTrip[]> => (await call<{ trips: AccountTrip[] }>('GET', '/me/trips')).trips ?? [],
    /** Ends the session here and on the server (best effort: offline, the local session is still cleared). */
    signOut: async () => {
      const s = cur;
      if (!s) return;
      await save(null);
      await raw('POST', '/auth/signout', { refreshToken: s.refreshToken }, { authorization: `Bearer ${s.idToken}` }).catch(() => {});
    },
    /** DELETE /me, then sign out on this device. */
    deleteAccount: async () => { await call('DELETE', '/me'); await save(null); },
  };
}

const KEY = 'nama:session';
const hasIdb = () => typeof indexedDB !== 'undefined';
export const session = createSession({
  store: {
    get: async () => (hasIdb() ? idbGet<Session>(KEY) : undefined),
    set: async (s) => { if (hasIdb()) await idbSet(KEY, s); },
    clear: async () => { if (hasIdb()) await idbDel(KEY); },
  },
  fetch: (url, init) => fetch(url, init),
  origin: () => (typeof location !== 'undefined' ? location.origin : ''),
});

export const isSignedIn = session.isSignedIn;
export const getPhoneMasked = session.getPhoneMasked;
export const authHeader = session.authHeader;
export const refreshSession = session.refreshSession;
export const accountTrips = session.accountTrips;
export const signOut = session.signOut;

/** Re-renders when the session changes (sign in, sign out, refresh, prefs). */
export function useSession(): Session | null {
  useSyncExternalStore(session.subscribe, session.version);
  return session.current();
}

/** Ask for storage that the browser will not evict, so the sign-in is not lost when the phone is short of space. */
export function keepStorage() { navigator.storage?.persist?.().catch(() => {}); }
