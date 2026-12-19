/**
 * Official warnings on the route (Group 5b): NDMA SACHET, India's CAP (Common Alerting Protocol) alert system, where the
 * IMD and every state disaster authority publish their warnings. Free, no key, public.
 *
 * - The list of current alerts: one POST to SACHET's public FetchAllAlertDetails (the JSON the sachet.ndma.gov.in map
 *   uses; each alert has its text, source, area name, centroid, area in km2 and validity). Fetched only in the tick, at
 *   most every 30 min for all trips (`pk: 'SACHET', sk: 'LIST'`).
 * - Matching: a station on the passenger's part of a train, due while the alert is valid, inside the alert's CAP polygon
 *   (FetchPolygonXMLFile, fetched only when a station is near the alert's area, cached until the alert expires, thinned).
 * - Shown exactly as published (never rewritten), with the source and a link to sachet.ndma.gov.in. Never part of the
 *   arithmetic level, never a push of its own.
 * IMD's own district-warning API needs a whitelisted IP (401 from here), so SACHET is the only official feed used.
 */
import { distKm, prettyStation, type Leg } from '@nama/engine';
import { get, put } from './db';
import { ridden } from './hazards';

const M = 60_000, H = 3_600_000;
export const SACHET_SITE = 'https://sachet.ndma.gov.in/';
export const SACHET_LIST = 'https://sachet.ndma.gov.in/cap_public_website/FetchAllAlertDetails';
export const sachetPolygonUrl = (id: string) => `https://sachet.ndma.gov.in/cap_public_website/FetchPolygonXMLFile?identifier=${encodeURIComponent(id)}`;
export const LIST_EVERY_MS = 30 * M;
// Polygons are kept in one DynamoDB item per alert (400 KB at most): every polygon is thinned so the alert keeps at most
// TOTAL_VERTICES points in all (a state-wide alert of 75 districts: 80 each, still a district's shape to a few km),
// each coordinate rounded to 4 decimals (11 m).
const TIMEOUT_MS = 6_000, MAX_POLY_FETCH = 4, MAX_VERTICES = 400, MIN_VERTICES = 24, TOTAL_VERTICES = 6_000;
const UA = { 'user-agent': 'NamaRail/0.1 (hackathon)' };

export interface OfficialAlert { id: string; event: string; severity?: string; text: string; lang: string; source: string; area: string; lat: number; lon: number; radiusKm: number; from?: number; until: number }
/** Stored on the trip (WeatherState.official) and shown in the weather card. */
export interface OfficialItem { id: string; legId: string; code: string; event: string; severity?: string; text: string; lang: string; source: string; sourceUrl: string; place: string; until: number }

const MON: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** "Sat Dec 19 08:02:00 IST 2026" -> epoch ms (IST is UTC+5:30). */
export function sachetTime(s: unknown): number | undefined {
  const m = String(s ?? '').trim().match(/^[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+IST\s+(\d{4})$/);
  if (!m || MON[m[1]] === undefined) return undefined;
  return Date.UTC(+m[6], MON[m[1]], +m[2], +m[3], +m[4], +m[5]) - 330 * M;
}

/** The current alerts from FetchAllAlertDetails: valid ones with text, a centroid and an area. Forest-fire pre-warnings are left out (not about trains). */
export function parseSachetList(json: unknown, now: number): OfficialAlert[] {
  if (!Array.isArray(json)) return [];
  const out: OfficialAlert[] = [];
  for (const a of json as any[]) {
    const text = typeof a?.warning_message === 'string' ? a.warning_message.trim() : '';
    const [lon, lat] = String(a?.centroid ?? '').split(',').map(Number);
    const until = sachetTime(a?.effective_end_time), area = Number(a?.area_covered);
    if (!text || a?.identifier === undefined || !Number.isFinite(lat) || !Number.isFinite(lon) || until === undefined || until <= now) continue;
    if (/fire/i.test(String(a?.disaster_type ?? ''))) continue;
    out.push({
      id: String(a.identifier), event: String(a?.disaster_type ?? '').trim(), severity: a?.severity ? String(a.severity) : undefined, text,
      lang: String(a?.actual_lang ?? 'en'), source: String(a?.alert_source ?? 'NDMA').trim(), area: String(a?.area_description ?? '').trim(),
      lat, lon, radiusKm: Number.isFinite(area) && area > 0 ? Math.sqrt(area / Math.PI) : 50, from: sachetTime(a?.effective_start_time), until,
    });
  }
  return out;
}

/**
 * The polygons of a CAP alert (`<polygon>lat,lon lat,lon ...</polygon>`, one per district), thinned to fit
 * TOTAL_VERTICES in all (at most 400 and at least 24 points each), coordinates rounded to 4 decimals.
 */
export function parsePolygons(xml: string): [number, number][][] {
  const raw: [number, number][][] = [];
  for (const m of xml.matchAll(/<polygon>([\s\S]*?)<\/polygon>/g)) {
    const pts = m[1].trim().split(/\s+/).map((p) => p.split(',').map(Number) as [number, number]).filter((p) => p.length === 2 && p.every(Number.isFinite));
    if (pts.length >= 3) raw.push(pts);
  }
  const each = Math.min(MAX_VERTICES, Math.max(MIN_VERTICES, Math.floor(TOTAL_VERTICES / Math.max(1, raw.length))));
  const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
  return raw.map((pts) => {
    const step = Math.ceil(pts.length / each);
    return (step > 1 ? pts.filter((_, i) => i % step === 0) : pts).map(([a, b]) => [r4(a), r4(b)] as [number, number]);
  });
}

/** Ray casting: is (lat, lon) inside the polygon ([lat, lon] vertices)? */
export function inPolygon(lat: number, lon: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i], [yj, xj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The current alerts, from the 30-minute cache, else one fetch (a failure keeps the last list and waits 30 min too). */
export async function sachetAlerts(now: number): Promise<OfficialAlert[]> {
  const row = await get<{ alerts: OfficialAlert[]; at?: number; triedAt: number }>('SACHET', 'LIST');
  if (row && now - row.triedAt < LIST_EVERY_MS) return row.alerts.filter((a) => a.until > now);
  const started = Date.now();
  try {
    const r = await fetch(SACHET_LIST, { method: 'POST', headers: { ...UA, 'content-type': 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(json)) throw new Error(`status ${r.status}`);
    const alerts = parseSachetList(json, now);
    await put({ pk: 'SACHET', sk: 'LIST', alerts, at: now, triedAt: now, ttl: Math.floor(now / 1000) + 86400 });
    console.log(`sachet ${alerts.length} alerts ${Date.now() - started}ms ok`);
    return alerts;
  } catch (e) {
    console.log(`sachet ${Date.now() - started}ms fail ${(e as Error)?.message ?? ''}`.trim());
    await put({ pk: 'SACHET', sk: 'LIST', alerts: row?.alerts ?? [], at: row?.at, triedAt: now, ttl: Math.floor(now / 1000) + 86400 });
    return (row?.alerts ?? []).filter((a) => a.until > now);
  }
}

/** An alert's polygons: cached until it expires; null when they could not be fetched (that alert is not matched). */
async function polygons(a: OfficialAlert, now: number, budget: { n: number }): Promise<[number, number][][] | null> {
  const key = { pk: `SACHETPOLY#${a.id}`, sk: 'P' };
  const row = await get<{ polys: [number, number][][] | null; failedAt?: number }>(key.pk, key.sk);
  if (row?.polys) return row.polys;
  if (row && now - (row.failedAt ?? 0) < LIST_EVERY_MS) return null; // failed lately: try again in 30 min
  if (budget.n <= 0) return null;
  budget.n--;
  let polys: [number, number][][];
  try {
    const r = await fetch(sachetPolygonUrl(a.id), { headers: UA, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`status ${r.status}`);
    polys = parsePolygons(await r.text());
    if (!polys.length) throw new Error('no polygon'); // e.g. an HTML error page: a failure, not "no area"
  } catch (e) {
    console.log(`sachet polygon ${a.id} fail ${(e as Error)?.message ?? ''}`.trim());
    await put({ ...key, polys: null, failedAt: now, ttl: Math.floor(now / 1000) + 3600 }).catch(() => {});
    return null;
  }
  // too big to store even thinned (DynamoDB 400 KB): use it for this check, and fetch it again only after 30 min
  await put({ ...key, polys, ttl: Math.floor(Math.max(a.until, now) / 1000) + 3600 })
    .catch(async (e) => { console.log(`sachet polygon ${a.id} not stored ${(e as Error)?.message ?? ''}`.trim()); await put({ ...key, polys: null, failedAt: now, ttl: Math.floor(now / 1000) + 3600 }).catch(() => {}); });
  return polys;
}

/** A station on the passenger's part of a train and when the train is due there. */
export interface RouteStop { legId: string; code: string; name: string; lat: number; lon: number; due: number }
/** Every stop with coordinates on the passenger's part of each train still to come (districts are small: all stops, not a sample). */
export function routeStops(legs: (Leg & { arrivedAt?: number })[], delays: Record<string, number>, now: number): RouteStop[] {
  const out: RouteStop[] = [];
  for (const l of legs) {
    if (l.arrivedAt) continue;
    const delay = Math.max(0, delays[l.trainNo] ?? 0) * M;
    for (const s of ridden(l)) {
      const t = s.arr ?? s.dep;
      if (t === undefined || !Number.isFinite(s.lat) || !Number.isFinite(s.lon) || (s.lat === 0 && s.lon === 0)) continue;
      const due = t + delay;
      if (due < now - 30 * M || due > now + 2 * 86_400_000) continue;
      out.push({ legId: l.id, code: s.code, name: prettyStation(s.name || s.code), lat: s.lat, lon: s.lon, due });
    }
  }
  return out;
}

/**
 * Official alerts on the route: for each valid alert, the first station due while it is valid (from 2 h before it starts)
 * that lies inside its polygon. Stations far from the alert's area are never tested, and polygons are fetched only for
 * alerts near the route (at most 4 per check). At most 3 items, the soonest first.
 */
export async function matchAlerts(alerts: OfficialAlert[], stops: RouteStop[], now: number): Promise<OfficialItem[]> {
  const budget = { n: MAX_POLY_FETCH };
  const out: (OfficialItem & { due: number })[] = [];
  for (const a of alerts) {
    const near = stops.filter((s) => s.due <= a.until && s.due >= (a.from ?? now) - 2 * H && distKm(a.lat, a.lon, s.lat, s.lon) <= a.radiusKm * 2.5 + 100); // generous: an alert's districts need not touch (its centroid can lie between them)
    if (!near.length) continue;
    const polys = await polygons(a, now, budget);
    const hit = polys && near.find((s) => polys.some((p) => inPolygon(s.lat, s.lon, p)));
    if (!hit) continue;
    out.push({ id: a.id, legId: hit.legId, code: hit.code, event: a.event, severity: a.severity, text: a.text, lang: a.lang, source: a.source, sourceUrl: SACHET_SITE, place: hit.name, until: a.until, due: hit.due });
  }
  return out.sort((x, y) => x.due - y.due).slice(0, 3).map(({ due: _due, ...i }) => i);
}

/** The tick's official-warning step for one trip (never throws; `OFFICIAL=off` stops it). Undefined: nothing checked. */
export async function officialStep(legs: Leg[], delays: Record<string, number>, now: number): Promise<OfficialItem[] | undefined> {
  if (process.env.OFFICIAL === 'off') return undefined;
  try {
    const stops = routeStops(legs, delays, now);
    if (!stops.length) return [];
    return await matchAlerts(await sachetAlerts(now), stops, now);
  } catch (e) { console.error('official', (e as Error)?.message); return undefined; }
}
