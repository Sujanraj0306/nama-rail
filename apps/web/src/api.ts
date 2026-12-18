import { get as idbGet, set as idbSet } from 'idb-keyval';
import type { ArrivalView, ConnectionResult, Level } from '@nama/engine';
import { authHeader, refreshSession } from './session';

export interface LegView {
  id: string; pnr?: string; trainNo: string; trainName?: string; from: string; to: string; fromName?: string; toName?: string;
  schedDep: number; schedArr: number; stops?: { code: string; name: string; lat: number; lon: number; arr?: number; dep?: number }[];
  delayMin?: number; source?: string; dataAt?: number; cancelled?: boolean;
}
export interface TripView { token: string; code: string; demo: boolean; speed: number; now: number; lang: 'en' | 'hi'; level: Level; legs: LegView[]; connections: ConnectionResult[]; alerts: { to: Level; at: string; reason: string; time: number; kind: string; key?: string; arrival?: { code: string; name: string; minutes: number; threshold: number; etaAt: number; final: boolean } }[];
  /** stations ahead where the passenger gets down ("your station is coming") */
  arrivals?: ArrivalView[] }

async function req<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
  const auth = await authHeader(); // signed in (optional): trips created now are linked to the account
  const r = await fetch('/api' + path, { method, headers: { 'x-app-origin': location.origin, ...auth, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401 && auth.authorization && !retried && (await refreshSession())) return req<T>(method, path, body, true);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Request failed (${r.status})`);
  return j as T;
}

export const api = {
  config: () => req<{ vapidPublic: string; whatsapp: string }>('GET', '/config'),
  create: (b: { text?: string; demo?: boolean; lang?: string }) => req<{ token: string; code: string; warnings: string[] }>('POST', '/trips', b),
  addLegs: (token: string, text: string) => req<{ warnings: string[] }>('POST', `/trips/${token}/legs`, { text }),
  removeLeg: (token: string, id: string) => req('DELETE', `/trips/${token}/legs/${id}`),
  trip: async (token: string): Promise<{ view: TripView; offline: boolean; savedAt?: number }> => {
    try {
      const view = await req<TripView>('GET', `/trips/${token}`);
      await idbSet(`trip:${token}`, { view, savedAt: Date.now() });
      return { view, offline: false };
    } catch (e) {
      const cached = await idbGet<{ view: TripView; savedAt: number }>(`trip:${token}`);
      if (cached && !navigator.onLine) return { view: cached.view, offline: true, savedAt: cached.savedAt };
      if (cached && e instanceof TypeError) return { view: cached.view, offline: true, savedAt: cached.savedAt };
      throw e;
    }
  },
  recovery: (token: string, i?: number) => req<any>('GET', `/trips/${token}/recovery${i !== undefined ? `?i=${i}` : ''}`),
  hotels: (code: string, night: number) => req<{ hotels: any[]; pending: boolean }>('GET', `/hotels/${code}?night=${night}`),
  record: (trainNo: string) => req<any>('GET', `/trains/${trainNo}/record`),
  push: (token: string, subscription: PushSubscriptionJSON) => req('POST', `/trips/${token}/push`, { subscription }),
  position: (token: string, b: { legId: string; lat: number; lon: number; device: string }) => req('POST', `/trips/${token}/position`, b),
  review: (token: string, b: { legId: string; stars: number; tags: string[] }) => req('POST', `/trips/${token}/review`, b),
};

const MY = 'nama:trips';
export const myTrips = (): { token: string; title: string; added: number }[] => JSON.parse(localStorage.getItem(MY) ?? '[]');
export const rememberTrip = (token: string, title: string) => localStorage.setItem(MY, JSON.stringify([{ token, title, added: Date.now() }, ...myTrips().filter((t) => t.token !== token)].slice(0, 20)));
export const forgetTrip = (token: string) => localStorage.setItem(MY, JSON.stringify(myTrips().filter((t) => t.token !== token)));
