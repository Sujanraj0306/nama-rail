import { del as idbDel, get as idbGet, set as idbSet } from 'idb-keyval';
import type { ArrivalView, ConnectionResult, Level, TransferInfo } from '@nama/engine';
import { authHeader, refreshSession } from './session';
import { deviceId } from './device';
import { simAllowed } from './gps';

export type ScheduleSource = 'live' | 'railkit' | 'timetable2016' | 'demo';
export interface LegView {
  id: string; pnr?: string; trainNo: string; trainName?: string; from: string; to: string; fromName?: string; toName?: string;
  schedDep: number; schedArr: number; stops?: { code: string; name: string; lat: number; lon: number; arr?: number; dep?: number; platform?: string }[];
  /** the track: the route line through every station passed ([lat, lon], from the live status), and those stations (i: index in path) */
  path?: [number, number][]; pathStns?: { code: string; name: string; i: number; halt: boolean }[];
  delayMin?: number; source?: string; dataAt?: number; cancelled?: boolean;
  /** where the stop times came from, and when live data last answered for this train */
  scheduleSource?: ScheduleSource; checkedAt?: number;
  /** the train's average delays over its last 3 months of runs (RailKit); stations: average arrival delay at this leg's stops */
  history?: { runs: number; avgDelayMin: number; avgArrDelayMin?: number; from: string; to: string; stations?: Record<string, number> };
  /** last halt the train reached (live feed), and platforms at the passenger's stations: live, else the timetable's (live: false); never guessed */
  lastStn?: { code: string; name: string; at: number }; platformFrom?: { no: string; live: boolean }; platformTo?: { no: string; live: boolean };
  /** on-time share (arrival <= 15 min late) at `at` over the train's last completed runs (RailKit getTrainHistory); last: delays, newest first */
  reliability?: { runs: number; onTimePct: number; avgDelayMin: number; at: string; last: number[] };
  /** the live status says the train itself is cancelled, diverted or rescheduled (feedText: its own words); shown first */
  trainFact?: TrainFactView;
  /** the PNR is not confirmed yet (built from the ticket's own text or picture, or added by number with a PNR); never the PNR */
  pnrPending?: boolean; fromTicket?: boolean;
}
export interface TrainFactView { kind: 'cancelled' | 'diverted' | 'rescheduled'; text: string; textHi: string; feedText?: string; at: number; source: 'live' }
/** The running train's position from RailKit's Live Train Map (snapshot under 15 min old): a live reading, not an estimate. */
export interface PositionView { trainNo: string; legId: string; lat: number; lon: number; stnCode: string; stnName?: string; nextCode?: string; nextName?: string; nextLat?: number; nextLon?: number; at: number; sweepAt: number; source: 'live-map' }
export interface TripView { token: string; code: string; /** read-only token for the family link /f/<family> */ family?: string; demo: boolean; speed: number; now: number; lang: 'en' | 'hi'; level: Level; legs: LegView[]; connections: ConnectionResult[]; alerts: { to: Level; at: string; reason: string; time: number; kind: string; key?: string; arrival?: { code: string; name: string; minutes: number; threshold: number; etaAt: number; final: boolean } }[];
  /** stations ahead where the passenger gets down ("your station is coming") */
  arrivals?: ArrivalView[];
  /** live checks start at `from` (2 h before the first train unless the user starts them) */
  tracking?: { from: number; started: boolean };
  /** honest note when live data failed or the 2016 timetable was used; dataNotes: the same as codes (for Hindi) */
  dataNote?: string; dataNotes?: ('liveDown' | 'timetable2016' | 'fromTicket' | 'pnrPending' | 'pnrUnchecked')[];
  /** the running train's place from RailKit's Live Train Map, only when its snapshot is under 15 min old */
  position?: PositionView;
  /** weather watch along the route (Open-Meteo; the demo: a sample). Never part of `level`. */
  weather?: WeatherView;
  /** this account or phone may delete the trip (DELETE /trips/:token); else only "Remove" (off this phone and out of the account) */
  canDelete?: boolean;
  /** "Call me before my station" for this trip: only for the signed-in owner (docs/BUILD-CONTRACT.md) */
  callReminder?: CallReminder }
export interface CallReminder { on: boolean; night: boolean; lastError?: 'unverified' | 'cap' | 'failed' | 'nophone' | 'service' }
/** GET /trips/:token `weather` (docs/BUILD-CONTRACT.md) */
export type WxKind = 'fog' | 'rain' | 'storm' | 'heat' | 'snow' | 'landslide' | 'flood';
/** an official warning on the route (NDMA SACHET), exactly as published, with its source */
export interface OfficialView { event: string; text: string; lang: string; source: string; sourceUrl: string; place: string; until: number; severity?: string }
export interface WeatherView {
  level: 'none' | 'watch' | 'warning';
  items: { legId: string; kind: WxKind; level: 'watch' | 'warning'; place: string; at: number; text: string; textHi: string }[];
  checkedAt: number; credit: string; sample?: true;
  official?: OfficialView[];
  /** the weather along the route in one line (risk wording, never a delay); trip cards read `summary?.line` */
  summary?: WeatherSummary;
}
export type SkyKind = 'clear' | 'cloudy' | 'rain' | 'fog' | 'storm' | 'heat' | 'snow';
export interface WeatherSummary { line: string; lineHi: string; kind: SkyKind; tempC?: number; affects: boolean; places: { name: string; kind: SkyKind; tempC?: number }[]; sample?: true }

/** GET /search (contract shapes) */
export interface Option {
  trainNo: string; trainName: string; from: string; to: string; fromName: string; toName: string; dep: number; arr: number; durationMin: number;
  classes: string[]; runsOnDate: boolean; runningDaysUnknown?: boolean; fare?: { cls: string; perPerson: number; total: number }; seats?: string; bookUrl: string;
}
/**
 * transferMin null or impossible: the two trains are in different cities (red, never green), with the reason.
 * transfer: a change between two different stations by road (same city or a nearby town): km, road time, approx. fares.
 */
export interface Route { legs: [Option, Option]; changeAt: string; changeName: string; changeMin: number; transferMin?: number | null; level: Level; totalFare?: number; perPerson?: number; impossible?: boolean; reason?: string; transfer?: TransferInfo }
/** what a search looked up (all optional: older servers send none) */
export interface SearchMeta {
  /** RailKit SDK calls this search made (cache hits not counted) */
  railkitCalls?: number;
  /** one-change routes were looked for (fewer than 3 direct trains that day, or changes=1) */
  changesSearched?: boolean;
  /** the change places asked about (station codes), best first */
  changePlaces?: string[];
  /** the current name of each change place, same order */
  changePlaceNames?: string[];
  /** fares and seats were looked up (not with fares=0, never on the old timetable) */
  faresSearched?: boolean;
  /** both stations are in this city: only trains between exactly these two, no one-change routes */
  sameCity?: string;
  /** the live search for direct trains failed: an empty list is not "no direct train" */
  directFailed?: boolean;
  /** then the direct trains are from the 2016 timetable */
  directSource?: 'timetable2016';
}
export interface SearchResult { checkedAt: number; source: 'live' | 'timetable'; note?: string; noteCode?: string; direct: Option[]; oneChange: Route[]; meta?: SearchMeta }
/** A station from GET /stations; city: the city it belongs to (Bengaluru for SBC), when known */
export interface Station { code: string; name: string; city?: string }

/** Stay the night (recovery `stay` and GET /hotels/:code). Most fields are optional: older servers send less. */
export type HotelSource = 'google' | 'osm';
export interface Hotel {
  name: string; source?: HotelSource;
  rating?: number; ratingCount?: number; priceLevel?: number; openNow?: boolean; phone?: string;
  distM?: number; walkMin?: number;
  /** OpenStreetMap items only: Google items are never drawn on our map (their terms) */
  lat?: number; lon?: number; kind?: string;
  mapsUrl?: string; directionsUrl?: string; bookingUrl?: string; mmtUrl?: string;
  /** hotel partners later; bookUrl is the affiliate link when there is one */
  partnerId?: string | null; commissionPct?: number | null; bookUrl?: string | null;
}
/** A room listing from a web search (Tavily or Serper): price only in rupees, as the site's result shows it */
export interface WebResult { title: string; url: string; domain: string; iconUrl?: string; snippet: string; price?: { amount: number; text: string; night?: boolean } }
export interface WebRooms { results: WebResult[]; pending: boolean; source: 'tavily' | 'serper' | 'none'; checkedAt?: number }
export interface Stay {
  retiringRoomUrl?: string; hotels?: Hotel[]; hotelsPending?: boolean; night?: number; note?: string;
  attribution?: HotelSource; googleMapsUrl?: string; bookingUrl?: string; mmtUrl?: string;
  web?: WebRooms;
  /** the OpenStreetMap lookup failed (not "no hotels") */
  lookupFailed?: boolean;
}
export interface HotelsResponse {
  hotels?: Hotel[]; pending?: boolean; attribution?: HotelSource; googleMapsUrl?: string; bookingUrl?: string; mmtUrl?: string; web?: WebRooms;
  lookupFailed?: boolean;
}
/** dep/arr/source: the times a search showed (the server keeps that run when the current timetable cannot be read) */
export interface TrainInput { trainNo: string; date: string; from: string; to: string; trainName?: string; cls?: string; dep?: number; arr?: number; source?: 'live' | 'timetable'; /** a PNR the server could not check yet: kept on the leg and checked again later */ pnr?: string }
/** duplicate: the account or this phone already had a trip with these trains; `token` is that trip (nothing new made) */
export interface Created { token: string; code: string; warnings: string[]; trips?: { token: string; code: string; duplicate?: true }[]; duplicate?: true }

/** An API error with its HTTP status (404: the trip is gone, e.g. merged into another). */
export class ApiError extends Error { constructor(message: string, public status: number, public code?: string, public params?: Record<string, string>) { super(message); } }

async function req<T>(method: string, path: string, body?: unknown, retried = false, timeoutMs?: number): Promise<T> {
  const auth = await authHeader(); // signed in (optional): trips created now are linked to the account
  const ac = timeoutMs ? new AbortController() : undefined;
  const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : undefined;
  // x-device-id: trips made on this phone remember it, so its push subscription gets their alerts (no account needed)
  try {
    const r = await fetch('/api' + path, { method, headers: { 'x-app-origin': location.origin, 'x-device-id': deviceId(), ...auth, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: ac?.signal });
    if (r.status === 401 && auth.authorization && !retried && (await refreshSession())) return req<T>(method, path, body, true, timeoutMs);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(j.error ?? `Request failed (${r.status})`, r.status, j.code, j.params); // code: errText (i18n.ts) words it in Hindi
    return j as T;
  } finally { if (timer) clearTimeout(timer); }
}

/**
 * On a train the network rarely drops cleanly: requests hang for minutes or a gateway answers 502/504. A trip poll
 * gives up after 12 s, and then (like with no network at all) the saved copy is used and the phone estimates.
 */
export const TRIP_TIMEOUT_MS = 12_000;
/** Overlapping polls: start() numbers each one; use(n) is false for an answer older than one already used. */
export function newestOnly() {
  let started = 0, used = 0;
  return { start: () => ++started, use: (n: number) => (n < used ? false : ((used = n), true)), isNewest: (n: number) => n >= used };
}
export function unreachable(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  return e instanceof TypeError || name === 'AbortError' || name === 'TimeoutError' || (e instanceof ApiError && (e.status === 0 || e.status >= 500));
}
/** Dev only: `?simulateGps=1&blockNetwork=1` on localhost makes trip polls fail as if offline. */
const blocked = () => typeof location !== 'undefined' && simAllowed(location.hostname, location.search) && new URLSearchParams(location.search).get('blockNetwork') === '1';

/**
 * A trip view, kept on the phone for when the network goes: every stop of every leg with its position and times, the
 * last live delays, the connections and the alerts already sent (all in the view). savedAt: when it was fetched.
 */
async function cachedView(path: string, key: string): Promise<{ view: TripView; offline: boolean; savedAt: number }> {
  const saved = () => idbGet<{ view: TripView; savedAt: number }>(key).catch(() => undefined);
  if ((typeof navigator !== 'undefined' && navigator.onLine === false) || blocked()) {
    const c = await saved();
    if (c) return { view: c.view, offline: true, savedAt: c.savedAt };
  }
  try {
    const view = await req<TripView>('GET', path, undefined, false, TRIP_TIMEOUT_MS);
    const savedAt = Date.now();
    await idbSet(key, { view, savedAt }).catch(() => {}); // storage full or blocked: works while online
    return { view, offline: false, savedAt };
  } catch (e) {
    const c = await saved();
    if (c && (navigator.onLine === false || unreachable(e))) return { view: c.view, offline: true, savedAt: c.savedAt };
    throw e;
  }
}

/** GET /config. waEnabled: show WhatsApp (sign-in, Save contact, Say hi); off until Meta verifies the business. */
export interface AppConfig { vapidPublic: string; whatsapp: string; waEnabled?: boolean; waProvider?: 'twilio' | 'meta' | 'off'; twilioWa?: { number: string; join: string } }
export const api = {
  config: () => req<AppConfig>('GET', '/config'),
  /** the trip's "WhatsApp updates" switch (signed in; only the trial number may turn it on) */
  tripWhatsapp: (token: string) => req<{ on: boolean; allowed: boolean }>('GET', `/me/trips/${encodeURIComponent(token)}/whatsapp`),
  setTripWhatsapp: (token: string, on: boolean) => req<{ on: boolean; allowed: boolean }>('POST', `/me/trips/${encodeURIComponent(token)}/whatsapp`, { on }),
  /** this phone's push subscription: every trip made here sends its alerts to it, signed in or not */
  devicePush: (device: string, subscription: PushSubscriptionJSON) => req('POST', `/devices/${encodeURIComponent(device)}/push`, { subscription }),
  /** route: the trains are one searched route, kept as one trip */
  create: (b: { text?: string; demo?: boolean; lang?: string; pnrs?: string[]; trains?: TrainInput[]; image?: string; route?: boolean }) => req<Created>('POST', '/trips', b),
  addLegs: (token: string, text: string) => req<{ warnings: string[] }>('POST', `/trips/${token}/legs`, { text }),
  removeLeg: (token: string, id: string) => req('DELETE', `/trips/${token}/legs/${id}`),
  /** the whole trip, for good; unlinked: it was someone else's trip and only left this account's list */
  deleteTrip: (token: string) => req<{ deleted: boolean; unlinked?: true }>('DELETE', `/trips/${token}`),
  trip: (token: string) => cachedView(`/trips/${token}`, `trip:${token}`),
  /** the family's read-only view (no trip token, code or PNR in it) */
  family: (fam: string) => cachedView(`/f/${fam}`, `fam:${fam}`),
  /** the call reminder switch for this trip (signed in; the trip becomes this account's if it has no owner) */
  setCall: (token: string, b: { on: boolean; night: boolean; lang?: string }) => req<{ callReminder: CallReminder }>('PUT', `/trips/${token}/call`, b),
  testCall: (token: string) => req<{ ok: boolean; error?: string; callReminder: CallReminder }>('POST', `/trips/${token}/call/test`, {}),
  track: (token: string) => req<{ tracking: { from: number; started: boolean } }>('POST', `/trips/${token}/track`, {}),
  split: (token: string, legId: string) => req<{ token: string; code: string }>('POST', `/trips/${token}/split`, { legId }),
  merge: (a: string, b: string) => req<{ token: string; code: string; warnings: string[] }>('POST', '/trips/merge', { tokens: [a, b] }),
  /** changes: ask for one-change routes even when 3 or more direct trains run (the server skips them then, to save lookups) */
  search: (q: { from: string; to: string; date: string; pax: number; cls: string; changes?: boolean }) => {
    const { changes, ...rest } = q;
    return req<SearchResult>('GET', `/search?${new URLSearchParams({ ...rest, pax: String(q.pax), ...(changes ? { changes: '1' } : {}) })}`);
  },
  stations: (q: string) => req<{ stations: Station[] }>('GET', `/stations?q=${encodeURIComponent(q)}`),
  /** lang: the plan B text comes in the app's language */
  recovery: (token: string, i?: number, lang?: string) => req<any>('GET', `/trips/${token}/recovery?${new URLSearchParams({ ...(i !== undefined ? { i: String(i) } : {}), ...(lang ? { lang } : {}) })}`),
  /** `google: false` (polls): the server answers from OpenStreetMap and the cache, never a new Google call */
  hotels: (code: string, night: number, opts: { google?: boolean } = {}) => req<HotelsResponse>('GET', `/hotels/${encodeURIComponent(code)}?night=${night}${opts.google === false ? '&google=0' : ''}`),
  record: (trainNo: string) => req<any>('GET', `/trains/${trainNo}/record`),
  reportBug: (b: { what: string; steps?: string; contact?: string; image?: string; lang?: string; page: string; version: string; ua: string; error?: string }) => req<{ id: string }>('POST', '/bugs', b),
  push: (token: string, subscription: PushSubscriptionJSON) => req('POST', `/trips/${token}/push`, { subscription }),
  position: (token: string, b: { legId: string; lat: number; lon: number; device: string }) => req('POST', `/trips/${token}/position`, b),
  review: (token: string, b: { legId: string; stars: number; tags: string[] }) => req('POST', `/trips/${token}/review`, b),
};

/**
 * Trips saved on this phone (newest first). firstDep/lastArr are filled in when the trip is opened, for ordering.
 * fromAccount: copied in from the account at sign-in; they leave the phone again when the session ends.
 */
export interface MyTrip { token: string; title: string; added: number; firstDep?: number; lastArr?: number; demo?: boolean; fromAccount?: boolean }
const MY = 'nama:trips';
export const myTrips = (): MyTrip[] => { try { return JSON.parse(localStorage.getItem(MY) ?? '[]'); } catch { return []; } };
export const rememberTrip = (token: string, title: string, extra: Partial<Omit<MyTrip, 'token' | 'title' | 'added'>> = {}) => {
  const old = myTrips().find((t) => t.token === token);
  localStorage.setItem(MY, JSON.stringify([{ ...old, ...extra, token, title, added: old?.added ?? Date.now() }, ...myTrips().filter((t) => t.token !== token)].slice(0, 30)));
};
export const forgetTrip = (token: string) => localStorage.setItem(MY, JSON.stringify(myTrips().filter((t) => t.token !== token)));
/**
 * Delete a trip (or, when it is not ours to delete, take it off this account's list) and forget it on this phone with
 * its saved view. Already gone (404) counts as done. My trips reloads ('nama:trip-deleted').
 */
export async function deleteTripEverywhere(token: string) {
  try { await api.deleteTrip(token); } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
  forgetTrip(token);
  await idbDel(`trip:${token}`).catch(() => {});
  window.dispatchEvent(new CustomEvent('nama:trip-deleted', { detail: { token } }));
}
/** Signed out or account deleted: the account's trips (and their saved views) leave this phone; its own trips stay. */
export async function forgetAccountTrips() {
  const gone = myTrips().filter((t) => t.fromAccount);
  if (!gone.length) return;
  localStorage.setItem(MY, JSON.stringify(myTrips().filter((t) => !t.fromAccount)));
  await Promise.all(gone.map((t) => idbDel(`trip:${t.token}`).catch(() => {})));
}

/** Title and times of a trip view, as saved in My trips. */
export function tripSummary(v: TripView, pretty: (n: string | undefined, code: string) => string) {
  const a = v.legs[0], z = v.legs[v.legs.length - 1];
  const title = a && z ? `${v.demo ? 'Demo: ' : ''}${pretty(a.fromName, a.from)} → ${pretty(z.toName, z.to)}` : v.code;
  return { title, firstDep: a?.schedDep, lastArr: z?.schedArr, demo: v.demo };
}

/** What 'nama:ticket-added' carries: My trips reloads on every one; the WhatsApp pop-up ignores the demo. */
export interface TicketAdded { tokens: string[]; via: 'search' | 'ticket' | 'train'; demo: boolean }
/** Save every trip a create call made and tell the rest of the app (My trips and the WhatsApp pop-up listen for 'nama:ticket-added'). */
export function tripsAdded(r: Created, title: string, via: TicketAdded['via'], demo = false) {
  const all = r.trips?.length ? r.trips : [{ token: r.token, code: r.code }];
  for (const x of [...all].reverse()) rememberTrip(x.token, title, demo ? { demo } : {});
  const detail: TicketAdded = { tokens: all.map((x) => x.token), via, demo };
  window.dispatchEvent(new CustomEvent('nama:ticket-added', { detail }));
}
