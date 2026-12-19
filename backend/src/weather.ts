/**
 * Weather watch along the route (Group 5). Open-Meteo forecasts (free, no key; data CC BY 4.0, credited in the app) at a
 * handful of stations along each train, at the hour the train is due there (timetable + current delay).
 *
 * - Fetched ONLY in the tick (handlers/tick.ts), never inside a user request: the first check within 24 h of the first
 *   departure, again within the hour before it, then every hour while the trip runs. Each (place, hour) reading is cached
 *   for 1 hour (`WXC#<lat>,<lon>` / `H#<hour>`), and Open-Meteo locations are capped per IST day (WEATHER_DAILY_CAP).
 * - It never changes the arithmetic risk level: it is a separate "Weather watch" line, worded as a risk, never as a delay.
 * - Push and WhatsApp get one alert per change of the forecast level (the last level sent is kept on the trip).
 * - The demo trip shows a labelled sample (fog near Kanpur, as in the recorded night) and never calls Open-Meteo.
 */
import { distKm, Leg, Observation, prettyStation } from '@nama/engine';
import { get, incr, put, query } from './db';
import { demoDelay } from './demo';
import { station } from './rail';
import { notifyWeather } from './notify';
import { hazardItems, hillPoints, rainHit, rainStats, sectionsOnLeg } from './hazards';
import { officialStep, type OfficialItem } from './official';
import type { TripMeta } from './trips';

const M = 60_000, H = 3_600_000, DAY = 86_400_000, IST = 330 * M;

export type WxLevel = 'none' | 'watch' | 'warning';
/** landslide / flood: heavy rain over the 48 h before the train is due (hazards.ts) */
export type WxKind = 'fog' | 'rain' | 'storm' | 'heat' | 'snow' | 'landslide' | 'flood';
/** One hour of forecast at one place (Open-Meteo hourly variables; null when the model has no value). */
export interface WxReading {
  visibility?: number | null; precipitation?: number | null; weatherCode?: number | null; temperature?: number | null; snowfall?: number | null; elevation?: number | null;
  /** rain (mm) in the 48 h up to this hour, its wettest 24 h, and the part already fallen (hazards.ts); null when unknown */
  rain48?: number | null; rain24max?: number | null; rainPast?: number | null;
}
export interface WxHit { kind: WxKind; level: 'watch' | 'warning'; value?: number }
export interface WxItem { legId: string; kind: WxKind; level: 'watch' | 'warning'; code: string; place: string; at: number; text: string; textHi: string }
/** Stored on the trip (TripMeta.weather). */
export interface WeatherState {
  level: WxLevel; items: WxItem[];
  /** last good check, and last try (a failed try is retried after RETRY_MS) */
  checkedAt?: number; triedAt?: number; failed?: boolean;
  /** the trains the check was for: when they change (split, merge, added train) the items are dropped and checked again */
  legs?: string;
  /** last level sent by push/WhatsApp, and how many level changes were sent (claim key, never twice) */
  sentLevel?: WxLevel; seq?: number;
  /** the places (`<legId>|<code>`) behind the level last sent: a lower level is news only while one is still ahead */
  sentPlaces?: string[];
  /** a lower forecast level seen at this check, waiting for the next check to confirm it (no flip-flop alerts) */
  downAt?: number;
  /** official warnings (NDMA SACHET) matched to the route: shown as given, never part of the level (official.ts) */
  official?: OfficialItem[]; officialAt?: number;
  /** the current weather along the route at the last good check (buildSummary), for the trip screen and the trip cards */
  summary?: WxSummary;
}
/** What the sky looks like at one place (from the WMO weather code, visibility and temperature). */
export type SkyKind = 'clear' | 'cloudy' | 'rain' | 'fog' | 'storm' | 'heat' | 'snow';
/** The weather along the route in one line (English and Hindi), with a per-place list. `affects`: it could slow the train
 *  (worded as a risk, never a promised delay; never part of the level). */
export interface WxSummary { line: string; lineHi: string; kind: SkyKind; tempC?: number; affects: boolean; places: { name: string; kind: SkyKind; tempC?: number }[]; sample?: true }
/** GET /trips/:token `weather` (docs/BUILD-CONTRACT.md). */
export interface WeatherView {
  level: WxLevel;
  items: { legId: string; kind: WxKind; level: 'watch' | 'warning'; place: string; at: number; text: string; textHi: string }[];
  checkedAt: number; credit: string; sample?: true;
  /** official warnings on the route, verbatim with their source (NDMA SACHET); never part of `level` */
  official?: { event: string; text: string; lang: string; source: string; sourceUrl: string; place: string; until: number; severity?: string }[];
  summary?: WxSummary;
}

export const WX_CREDIT = 'Weather data by Open-Meteo.com';

/** Every threshold in one place. Rain in mm per hour, visibility in metres, snowfall in cm per hour. */
export const WX = {
  fogM: 1000, denseFogM: 200,
  /** WMO weather codes 45/48 are fog: used when the model gives no visibility */
  fogCodes: [45, 48],
  heavyRainMm: 7.6, veryHeavyRainMm: 25,
  /** 95 thunderstorm; 96/99 thunderstorm with hail */
  stormCodes: [95, 96, 99], hailCodes: [96, 99],
  heatC: 45, severeHeatC: 47,
  /** snow counts only at hill stations (the forecast's elevation) */
  hillM: 1500, heavySnowCm: 2,
  /** "this train has often run late": only with this many runs and this average delay */
  lateRuns: 3, lateAvgMin: 15,
  /** sampling: a station about every this many km, at most this many per train */
  everyKm: 120, maxPerLeg: 8,
  /** points due more than this far ahead are not asked (forecast range) */
  horizonMs: 6 * DAY,
} as const;

/** Tick windows: first check within 24 h of the first departure, again within 1 h, every hour while running. */
export const FIRST_CHECK_MS = 24 * H, LAST_CHECK_MS = H, RUNNING_EVERY_MS = H, RETRY_MS = 10 * M, CACHE_MS = H;
const dailyCap = () => Number(process.env.WEATHER_DAILY_CAP) || 2000;
const BATCH = 40, TIMEOUT_MS = 6_000;
/** the hourly range starts this far before the first hour asked: rain over the last 48 h (hazards.ts) */
export const RAIN_BACK_MS = 48 * H;
const rank = (l: WxLevel) => (l === 'warning' ? 2 : l === 'watch' ? 1 : 0);
export const maxLevel = (xs: { level: WxLevel }[]): WxLevel => xs.reduce<WxLevel>((a, x) => (rank(x.level) > rank(a) ? x.level : a), 'none');

/** Which hazards one hour of forecast shows (each kind at most once, with its level). */
export function classify(r: WxReading | null | undefined): WxHit[] {
  if (!r) return [];
  const out: WxHit[] = [];
  const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const vis = num(r.visibility), rain = num(r.precipitation), code = num(r.weatherCode), temp = num(r.temperature), snow = num(r.snowfall), elev = num(r.elevation);
  if (vis !== undefined) { if (vis < WX.denseFogM) out.push({ kind: 'fog', level: 'warning', value: vis }); else if (vis < WX.fogM) out.push({ kind: 'fog', level: 'watch', value: vis }); }
  else if (code !== undefined && (WX.fogCodes as readonly number[]).includes(code)) out.push({ kind: 'fog', level: 'watch' });
  if (rain !== undefined) { if (rain >= WX.veryHeavyRainMm) out.push({ kind: 'rain', level: 'warning', value: rain }); else if (rain >= WX.heavyRainMm) out.push({ kind: 'rain', level: 'watch', value: rain }); }
  if (code !== undefined && (WX.stormCodes as readonly number[]).includes(code)) out.push({ kind: 'storm', level: (WX.hailCodes as readonly number[]).includes(code) ? 'warning' : 'watch' });
  if (temp !== undefined) { if (temp >= WX.severeHeatC) out.push({ kind: 'heat', level: 'warning', value: temp }); else if (temp >= WX.heatC) out.push({ kind: 'heat', level: 'watch', value: temp }); }
  if (snow !== undefined && snow > 0 && elev !== undefined && elev >= WX.hillM) out.push({ kind: 'snow', level: snow >= WX.heavySnowCm ? 'warning' : 'watch', value: snow });
  return out;
}

/** A place along the route and when the train is due there. */
export interface WxPoint { legId: string; trainNo: string; code: string; name: string; lat: number; lon: number; due: number; /** a hill section's id (hazards.ts) */ section?: string }
type Coords = (code: string) => { lat: number; lon: number; name: string } | undefined;
const okCoord = (lat: unknown, lon: unknown) => typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0);

/**
 * A handful of stations along each train: where the passenger gets on, a stop about every 120 km, and where they get
 * off (the change station). Each is due at its timetable time plus the train's current delay (never earlier than the
 * timetable). Places the train has already passed (more than 30 min ago) and trains already left are skipped.
 * A leg without a stop list uses its two stations.
 */
export function samplePoints(legs: (Leg & { arrivedAt?: number })[], delays: Record<string, number>, now: number, coords: Coords = station): WxPoint[] {
  const out: WxPoint[] = [];
  for (const l of legs) {
    if (l.arrivedAt) continue;
    const delay = Math.max(0, delays[l.trainNo] ?? 0) * M;
    let stops = (l.stops ?? []).filter((s) => okCoord(s.lat, s.lon) && (s.arr ?? s.dep) !== undefined);
    if (stops.length < 2) {
      const a = coords(l.from), b = coords(l.to);
      stops = [a && okCoord(a.lat, a.lon) ? { code: l.from, name: a.name, lat: a.lat, lon: a.lon, dep: l.schedDep } : null, b && okCoord(b.lat, b.lon) ? { code: l.to, name: b.name, lat: b.lat, lon: b.lon, arr: l.schedArr } : null].filter((s): s is NonNullable<typeof s> => !!s);
    }
    if (!stops.length) continue;
    // every ~120 km by distance along the stops, plus the first and the last
    const pick: number[] = [0];
    let since = 0;
    for (let i = 1; i < stops.length; i++) {
      since += distKm(stops[i - 1].lat, stops[i - 1].lon, stops[i].lat, stops[i].lon);
      if (i === stops.length - 1 || since >= WX.everyKm) { pick.push(i); since = 0; }
    }
    // too many: keep the first and last and spread the rest evenly
    let idx = pick;
    if (idx.length > WX.maxPerLeg) {
      const inner = idx.slice(1, -1), keep = WX.maxPerLeg - 2;
      idx = [idx[0], ...Array.from({ length: keep }, (_, k) => inner[Math.round(((k + 0.5) * inner.length) / keep - 0.5)]), idx[idx.length - 1]];
    }
    const hill = sectionsOnLeg(l);
    for (const [n, i] of idx.entries()) {
      const s = stops[i];
      const t = n === 0 ? (s.dep ?? s.arr)! : (s.arr ?? s.dep)!;
      const due = t + delay;
      if (!Number.isFinite(due) || due < now - 30 * M || due > now + WX.horizonMs) continue; // unknown times: skipped
      const section = hill.find((h) => h.codes.includes(s.code))?.section.id;
      out.push({ legId: l.id, trainNo: l.trainNo, code: s.code, name: prettyStation(s.name || s.code), lat: s.lat, lon: s.lon, due, ...(section ? { section } : {}) });
    }
  }
  // hill and ghat sections on the route (hazards.ts): their stations too, once each
  const have = new Set(out.map((p) => `${p.legId}|${p.code}`));
  for (const p of hillPoints(legs, delays, now, coords, WX.horizonMs)) if (!have.has(`${p.legId}|${p.code}`)) { have.add(`${p.legId}|${p.code}`); out.push(p); }
  return out;
}

/** The latest delay of each train, from the trip's observations. */
export function latestDelays(obs: Observation[]): Record<string, number> {
  const out: Record<string, { at: number; d: number }> = {};
  for (const o of obs) if (!out[o.trainNo] || o.at > out[o.trainNo].at) out[o.trainNo] = { at: o.at, d: o.delayMin };
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.d]));
}

/** Cache key of a place (0.1 degree, about 11 km: trains on the same stretch share it) and the hour nearest a time. */
export const placeKey = (lat: number, lon: number) => `${(Math.round(lat * 10) / 10).toFixed(1)},${(Math.round(lon * 10) / 10).toFixed(1)}`;
/** Whole hours in IST (India is UTC+5:30, so a whole UTC hour falls at hh:30 IST); Open-Meteo answers on whole IST hours. */
export const nearestHour = (t: number) => Math.round((t + IST) / H) * H - IST;
const hourKey = (h: number) => `H#${new Date(h).toISOString().slice(0, 13)}`;
/** 'YYYY-MM-DDTHH:00' in IST (Open-Meteo's start_hour/end_hour with timezone=Asia/Kolkata). */
const istHourIso = (h: number) => new Date(h + IST).toISOString().slice(0, 13) + ':00';

/**
 * Parse one Open-Meteo answer (one location: an object; several: a list in request order). For each location, the
 * reading at the hour nearest `wanted[i]` (within 90 min), else null. `timeformat=unixtime` (seconds).
 */
export function parseForecast(json: unknown, wanted: number[][], now?: number): (WxReading | null)[][] {
  const list = Array.isArray(json) ? json : [json];
  return wanted.map((hours, i) => {
    const loc = list[i] as any;
    const times: unknown = loc?.hourly?.time;
    if (!Array.isArray(times)) return hours.map(() => null);
    const at = (k: string, j: number) => { const v = loc.hourly?.[k]?.[j]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
    const elevation = typeof loc.elevation === 'number' && Number.isFinite(loc.elevation) ? loc.elevation : null;
    return hours.map((h) => {
      let best = -1, gap = Infinity;
      times.forEach((s, j) => { const d = Math.abs(Number(s) * 1000 - h); if (d < gap) { gap = d; best = j; } });
      if (best < 0 || gap > 90 * M) return null;
      const r: WxReading = { visibility: at('visibility', best), precipitation: at('precipitation', best), weatherCode: at('weather_code', best), temperature: at('temperature_2m', best), snowfall: at('snowfall', best), elevation };
      if (now === undefined) return r;
      // rain over the 48 h up to this hour (landslide / flood watch): the same answer, its earlier hours
      const ms = times.map((s) => Number(s) * 1000), rain = rainStats(ms, ms.map((_, j) => at('precipitation', j)), Number(times[best]) * 1000, now);
      return { ...r, rain48: rain?.rain48 ?? null, rain24max: rain?.rain24max ?? null, rainPast: rain?.rainPast ?? null };
    });
  });
}

export const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';
/** The forecast URL for places (rounded to the cache grid) over the hours from `from` to `to` (readings() starts it 48 h
 *  before the first hour asked, for the rain totals of the landslide / flood watch: still one request). */
export function forecastUrl(places: { lat: number; lon: number }[], from: number, to: number): string {
  const q = new URLSearchParams({
    latitude: places.map((p) => p.lat.toFixed(1)).join(','), longitude: places.map((p) => p.lon.toFixed(1)).join(','),
    hourly: 'visibility,precipitation,weather_code,temperature_2m,snowfall', timezone: 'Asia/Kolkata', timeformat: 'unixtime',
    start_hour: istHourIso(from), end_hour: istHourIso(to),
  });
  return `${OPEN_METEO}?${q}`;
}

/**
 * Readings for each point: from the cache when under an hour old, the rest in batched Open-Meteo requests (many places
 * per request). Null when a needed request failed or today's cap is used up (the caller keeps its last forecast).
 */
export async function readings(points: WxPoint[], now = Date.now()): Promise<(WxReading | null)[] | null> {
  const want = points.map((p) => ({ key: placeKey(p.lat, p.lon), hour: nearestHour(p.due) }));
  const out: (WxReading | null)[] = new Array(points.length).fill(null);
  const missing = new Map<string, { lat: number; lon: number; hours: Set<number>; idx: number[] }>();
  for (const [i, w] of want.entries()) {
    const row = await get<{ r: WxReading | null; fetchedAt: number }>(`WXC#${w.key}`, hourKey(w.hour));
    if (row && now - row.fetchedAt < CACHE_MS) { out[i] = row.r; continue; }
    const [lat, lon] = w.key.split(',').map(Number);
    const m = missing.get(w.key) ?? { lat, lon, hours: new Set<number>(), idx: [] };
    m.hours.add(w.hour); m.idx.push(i); missing.set(w.key, m);
  }
  const places = [...missing.values()];
  for (let b = 0; b < places.length; b += BATCH) {
    const batch = places.slice(b, b + BATCH);
    const day = await takeCalls(batch.length, now);
    if (day === null) { console.log(`weather cap ${dailyCap()} reached`); return null; }
    const hours = batch.flatMap((p) => [...p.hours]);
    const started = Date.now();
    let json: unknown;
    try {
      const r = await fetch(forecastUrl(batch, Math.min(...hours) - RAIN_BACK_MS, Math.max(...hours)), { headers: { 'user-agent': 'NamaRail/0.1 (hackathon)' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      json = await r.json().catch(() => null);
      if (!r.ok || !json || (json as any).error) throw new Error(`status ${r.status}`);
      console.log(`weather ${batch.length} places ${Date.now() - started}ms ok day=${day}`);
    } catch (e) {
      console.log(`weather ${batch.length} places ${Date.now() - started}ms fail day=${day} ${(e as Error)?.message ?? ''}`.trim());
      return null;
    }
    const parsed = parseForecast(json, batch.map((p) => [...p.hours]), now);
    for (const [k, p] of batch.entries()) {
      const hs = [...p.hours];
      for (const [j, h] of hs.entries()) {
        const r = parsed[k][j];
        await put({ pk: `WXC#${placeKey(p.lat, p.lon)}`, sk: hourKey(h), r, fetchedAt: now, ttl: Math.floor(now / 1000) + 2 * 3600 });
        for (const i of p.idx) if (want[i].hour === h) out[i] = r;
      }
    }
  }
  return out;
}

/** Count Open-Meteo locations against today's cap (IST day). The day's count, or null when the cap is reached. */
async function takeCalls(n: number, now: number): Promise<number | null> {
  const d = new Date(now + IST).toISOString().slice(0, 10);
  return incr('WEATHER', `D#${d}`, { by: n, below: dailyCap() - n + 1, ttl: Math.floor(now / 1000) + 3 * 86400 });
}

/** Clock text for the hour nearest `t`, in IST: '4 AM' / 'सुबह 4 बजे'. */
export function hourText(t: number, lang: 'en' | 'hi'): string {
  const h = Math.round(((t + IST) % DAY) / H) % 24, h12 = h % 12 || 12;
  if (lang === 'en') return `${h12} ${h < 12 ? 'AM' : 'PM'}`;
  return `${h < 4 ? 'रात' : h < 12 ? 'सुबह' : h < 16 ? 'दोपहर' : h < 20 ? 'शाम' : 'रात'} ${h12} बजे`;
}

const NAMES: Record<WxKind, { en: [string, string]; hi: [string, string] }> = {
  fog: { en: ['Fog', 'Dense fog'], hi: ['कोहरे', 'घने कोहरे'] }, // Hindi: the form before 'का अनुमान'
  rain: { en: ['Heavy rain', 'Very heavy rain'], hi: ['भारी बारिश', 'बहुत भारी बारिश'] },
  storm: { en: ['Thunderstorm', 'Thunderstorm with hail'], hi: ['आंधी-तूफ़ान', 'ओलों के साथ तूफ़ान'] },
  heat: { en: ['Extreme heat', 'Severe heat'], hi: ['भीषण गर्मी', 'बहुत भीषण गर्मी'] },
  snow: { en: ['Snow', 'Heavy snow'], hi: ['बर्फ़बारी', 'बहुत बर्फ़बारी'] },
  // worded by hazards.ts (hazardText); here only for completeness
  landslide: { en: ['Landslide risk', 'High landslide risk'], hi: ['भूस्खलन की आशंका', 'भूस्खलन की बड़ी आशंका'] },
  flood: { en: ['Flood risk', 'High flood risk'], hi: ['बाढ़ की आशंका', 'बाढ़ की बड़ी आशंका'] },
};
/**
 * How late a train has run lately, when the data is there: legs[].history (RailKit getTrainDelays, 3 months; `stations` =
 * average arrival delay at the leg's stops), else its own track record. Never invented: no data, no claim.
 */
export interface LateRecord { avgMin: number; runs: number; stations?: Record<string, number> }
export const oftenLate = (r: LateRecord | undefined): r is LateRecord => !!r && r.runs >= WX.lateRuns && r.avgMin >= WX.lateAvgMin;

/**
 * The warning line, in English and Hindi: hazard, place and time, plus how late this train has run (only when known;
 * at the hazard's station itself when the record has that station).
 */
export function itemText(hit: WxHit, place: string, at: number, late?: LateRecord, code?: string): { text: string; textHi: string } {
  const w = hit.level === 'warning' ? 1 : 0;
  const heat = hit.kind === 'heat' && hit.value !== undefined ? ` (${Math.round(hit.value)} °C)` : '';
  let text = `${NAMES[hit.kind].en[w]}${heat} forecast near ${place} around ${hourText(at, 'en')}.`;
  let textHi = `${place} के पास ${hourText(at, 'hi')} के आसपास ${NAMES[hit.kind].hi[w]}${heat} का अनुमान।`;
  const here = code !== undefined && typeof late?.stations?.[code] === 'number' ? late.stations[code] : undefined;
  const rec = late && here !== undefined ? { ...late, avgMin: here } : late;
  if (oftenLate(rec)) {
    const avg = Math.round(rec.avgMin);
    text += here !== undefined ? ` This train has often been late here lately (${avg} min on average over ${rec.runs} runs).` : ` This train has often run late lately (${avg} min on average over ${rec.runs} runs).`;
    textHi += here !== undefined ? ` यह ट्रेन हाल में यहाँ अक्सर देर से पहुँची है (${rec.runs} बार में औसतन ${avg} मिनट)।` : ` यह ट्रेन हाल में अक्सर देर से चली है (${rec.runs} बार में औसतन ${avg} मिनट)।`;
  }
  return { text, textHi };
}

/** One item per train and hazard: the worst level, then the earliest; warnings first, at most 4. */
export function buildItems(points: WxPoint[], got: (WxReading | null)[], late: Record<string, LateRecord | undefined> = {}): WxItem[] {
  const best = new Map<string, { p: WxPoint; hit: WxHit }>();
  points.forEach((p, i) => {
    for (const hit of classify(got[i])) {
      const k = `${p.legId}|${hit.kind}`, cur = best.get(k);
      if (!cur || rank(hit.level) > rank(cur.hit.level) || (hit.level === cur.hit.level && p.due < cur.p.due)) best.set(k, { p, hit });
    }
  });
  const hourly: WxItem[] = [...best.values()]
    .sort((a, b) => rank(b.hit.level) - rank(a.hit.level) || a.p.due - b.p.due)
    .slice(0, 4)
    .map(({ p, hit }) => ({ legId: p.legId, kind: hit.kind, level: hit.level, code: p.code, place: p.name, at: nearestHour(p.due), ...itemText(hit, p.name, nearestHour(p.due), late[p.trainNo], p.code) }));
  // landslide / flood watch (rain over 48 h, hazards.ts): at most 2 more, warnings first among all
  return [...hourly, ...hazardItems(points, got, nearestHour)].sort((a, b) => rank(b.level) - rank(a.level));
}

/** The sky at one reading: storm, snow (hill stations), fog, rain, heat, cloudy or clear. Null with no usable value. */
export function skyKind(r: WxReading | null | undefined): SkyKind | null {
  if (!r) return null;
  const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const code = num(r.weatherCode), vis = num(r.visibility), rain = num(r.precipitation), temp = num(r.temperature), snow = num(r.snowfall);
  if (code === undefined && temp === undefined && vis === undefined && rain === undefined) return null;
  if (code !== undefined && code >= 95) return 'storm';
  if ((snow !== undefined && snow > 0) || (code !== undefined && ((code >= 71 && code <= 77) || code === 85 || code === 86))) return 'snow';
  if ((vis !== undefined && vis < WX.fogM) || (code !== undefined && (WX.fogCodes as readonly number[]).includes(code))) return 'fog';
  if ((rain !== undefined && rain >= 0.5) || (code !== undefined && ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)))) return 'rain';
  if (temp !== undefined && temp >= WX.heatC) return 'heat';
  if (code !== undefined && code >= 2) return 'cloudy';
  return 'clear';
}
/** worst first: the kind the one line is about */
const SKY_RANK: Record<SkyKind, number> = { storm: 6, snow: 5, fog: 4, rain: 3, heat: 2, cloudy: 1, clear: 0 };
const SKY: Record<SkyKind, { en: string; hi: string; allEn: string; allHi: string }> = {
  clear: { en: 'Clear', hi: 'साफ़ मौसम', allEn: 'Clear', allHi: 'साफ़' },
  cloudy: { en: 'Cloudy', hi: 'बादल', allEn: 'Cloudy', allHi: 'बादल वाला' },
  rain: { en: 'Rain', hi: 'बारिश', allEn: 'Rain', allHi: 'बारिश वाला' },
  fog: { en: 'Fog', hi: 'कोहरा', allEn: 'Fog', allHi: 'कोहरे वाला' },
  storm: { en: 'Thunderstorm', hi: 'आंधी-तूफ़ान', allEn: 'Stormy', allHi: 'तूफ़ानी' },
  heat: { en: 'Extreme heat', hi: 'भीषण गर्मी', allEn: 'Very hot', allHi: 'बहुत गर्म' },
  snow: { en: 'Snow', hi: 'बर्फ़बारी', allEn: 'Snow', allHi: 'बर्फ़ीला' },
};

/**
 * The current weather along the route in one line, from the same readings as the Weather watch (weather_code,
 * temperature_2m, visibility and precipitation at the hour the train is due at each sampled place; no extra calls):
 * "Clear along your route, 24–29°C. Weather is unlikely to affect your timing." or "Rain near Tiruppur around 5 PM. It
 * could slow the train a little." Worded as a risk, never a promised delay; it never changes the level. Undefined when
 * no place has a reading.
 */
export function buildSummary(points: Pick<WxPoint, 'name' | 'due'>[], got: (WxReading | null)[]): WxSummary | undefined {
  const seen = new Map<string, { name: string; kind: SkyKind; tempC?: number; due: number; hit: boolean }>();
  points.forEach((p, i) => {
    const kind = skyKind(got[i]);
    if (!kind || seen.has(p.name)) return;
    const t = got[i]?.temperature;
    seen.set(p.name, { name: p.name, kind, due: p.due, hit: classify(got[i]).length > 0, ...(typeof t === 'number' && Number.isFinite(t) ? { tempC: Math.round(t) } : {}) });
  });
  const places = [...seen.values()];
  if (!places.length) return undefined;
  // the worst kind, the first place (in route order) that has it
  const worst = places.reduce((a, b) => (SKY_RANK[b.kind] > SKY_RANK[a.kind] ? b : a));
  const temps = places.map((p) => p.tempC).filter((x): x is number => x !== undefined);
  const lo = temps.length ? Math.min(...temps) : undefined, hi = temps.length ? Math.max(...temps) : undefined;
  const range = lo === undefined ? '' : lo === hi ? `, ${lo}°C` : `, ${lo}–${hi}°C`;
  const heavy = places.some((p) => p.hit);
  const kind = worst.kind;
  const affects = kind === 'storm' || kind === 'snow' || kind === 'fog' || kind === 'rain' || (kind === 'heat' && heavy);
  const W = SKY[kind];
  let line: string, lineHi: string;
  if (!affects) {
    const mostly = places.some((p) => p.kind !== kind) ? 'Mostly ' : '';
    const label = mostly ? W.allEn.toLowerCase() : W.allEn;
    line = `${mostly}${label} along your route${range}. Weather is unlikely to affect your timing.`;
    lineHi = `आपके रास्ते पर ${kind === 'clear' ? 'मौसम साफ़ है' : kind === 'cloudy' ? 'बादल हैं' : `${W.allHi} मौसम है`}${range}। मौसम से आपके समय पर असर की संभावना कम है।`;
  } else {
    const at = hourText(nearestHour(worst.due), 'en'), atHi = hourText(nearestHour(worst.due), 'hi');
    const slow = kind === 'rain' && !heavy ? 'It could slow the train a little.' : kind === 'fog' ? 'Trains often run slower in fog, so it could slow yours.' : 'It could slow the train.';
    const slowHi = kind === 'rain' && !heavy ? 'इससे ट्रेन थोड़ी धीमी हो सकती है।' : kind === 'fog' ? 'कोहरे में ट्रेनें अक्सर धीमी चलती हैं, आपकी ट्रेन भी धीमी हो सकती है।' : 'इससे ट्रेन धीमी हो सकती है।';
    const heat = kind === 'heat' && worst.tempC !== undefined ? ` (${worst.tempC}°C)` : '';
    line = `${heavy && kind === 'rain' ? 'Heavy rain' : W.en}${heat} near ${worst.name} around ${at}. ${slow}`;
    lineHi = `${worst.name} के पास ${atHi} के आसपास ${heavy && kind === 'rain' ? 'भारी बारिश' : W.hi}${heat}। ${slowHi}`;
  }
  return { line, lineHi, kind, ...(lo !== undefined ? { tempC: Math.round((lo + hi!) / 2) } : {}), affects, places: places.slice(0, 10).map(({ name, kind, tempC }) => ({ name, kind, ...(tempC !== undefined ? { tempC } : {}) })) };
}

/** A signature of the trains a check was for. */
export const legsSig = (legs: Leg[]) => legs.map((l) => `${l.trainNo}|${l.from}|${l.to}|${l.schedDep}`).join(',');

/**
 * Is a weather check due now? Never more than 24 h before the first departure or after the trip; the first check
 * within 24 h, again within the hour before departure, then every hour while running; a failed try waits 10 min.
 */
export function weatherDue(w: Pick<WeatherState, 'checkedAt' | 'triedAt' | 'legs'> | undefined, legs: Leg[], now: number): boolean {
  if (!legs.length || legs.every((l) => (l as Leg & { arrivedAt?: number }).arrivedAt)) return false; // none, or all arrived
  const first = Math.min(...legs.map((l) => l.schedDep)), last = Math.max(...legs.map((l) => l.schedArr));
  if (!Number.isFinite(first) || !Number.isFinite(last) || first <= 0) return false; // times unknown
  if (now < first - FIRST_CHECK_MS || now > last + 6 * H) return false;
  if (w?.triedAt !== undefined && now - w.triedAt < RETRY_MS && w.legs === legsSig(legs)) return false;
  const c = w?.checkedAt !== undefined && w.legs === legsSig(legs) ? w.checkedAt : -Infinity; // other trains: start again
  if (now < first - LAST_CHECK_MS) return c < first - FIRST_CHECK_MS;
  if (now < first) return c < first - LAST_CHECK_MS;
  return now - c >= RUNNING_EVERY_MS;
}

/** Push/WhatsApp only when the forecast level changed since the last one sent (a first 'none' is no news). */
export const weatherAlertDue = (sent: WxLevel | undefined, level: WxLevel) => level !== (sent ?? 'none');

const placeOf = (x: { legId: string; code: string }) => `${x.legId}|${x.code}`;
/** The places behind a level: every sampled place whose forecast reaches it (not only the one named in the item). */
export const levelPlaces = (points: WxPoint[], got: (WxReading | null)[], level: WxLevel) => level === 'none' ? [] :
  points.filter((p, i) => [...classify(got[i]), ...[rainHit(got[i], !!p.section)].filter((h) => !!h)].some((h) => rank(h!.level) >= rank(level))).map(placeOf);

/**
 * What to do with the level of a fresh check, given the last one sent:
 * - 'none': same level as sent (or a first 'none'), nothing to say;
 * - 'send': a higher level, sent at once; or a lower level seen on two checks in a row while the places behind the
 *   level sent are still ahead (the forecast there really changed);
 * - 'wait': a lower level seen once: confirmed by the next check, so a reading near a threshold never flip-flops;
 * - 'quiet': a lower level only because those places are behind the train now (or the trip is over): no forecast
 *   changed, so the level is updated with no message.
 */
export function weatherDecision(w: Pick<WeatherState, 'sentLevel' | 'sentPlaces' | 'downAt'>, level: WxLevel, points: { legId: string; code: string }[]): 'none' | 'send' | 'wait' | 'quiet' {
  if (!weatherAlertDue(w.sentLevel, level)) return 'none';
  if (rank(level) > rank(w.sentLevel ?? 'none')) return 'send';
  const ahead = new Set(points.map(placeOf));
  if (!(w.sentPlaces ?? []).some((k) => ahead.has(k))) return 'quiet';
  return w.downAt !== undefined ? 'send' : 'wait';
}

/** How late each train has run lately: legs[].history (RailKit getTrainDelays) when the leg has it, else RECORD# rows. */
async function lateRecords(legs: Leg[], now: number): Promise<Record<string, LateRecord | undefined>> {
  const out: Record<string, LateRecord | undefined> = {};
  for (const l of legs) {
    if (l.trainNo in out) continue;
    const h = (l as Leg & { history?: { runs?: number; avgDelayMin?: number; avgArrDelayMin?: number; stations?: Record<string, number> } }).history;
    const avg = h?.avgArrDelayMin ?? h?.avgDelayMin;
    if (h && typeof avg === 'number' && typeof h.runs === 'number') { out[l.trainNo] = { avgMin: avg, runs: h.runs, ...(h.stations ? { stations: h.stations } : {}) }; continue; }
    const since = new Date(now - 30 * DAY).toISOString().slice(0, 10);
    const rows = (await query<{ sk: string; delayMin: number }>(`RECORD#${l.trainNo}`, undefined, { desc: true, limit: 40 }).catch(() => []))
      .filter((r) => r.sk >= since && typeof r.delayMin === 'number');
    out[l.trainNo] = recordRuns(rows);
  }
  return out;
}

/**
 * RECORD# rows are `<date>#<to>`: passengers to different stations on one day are the same run. One run per date (its
 * largest delay, the latest point any of them saw), so the run count is never inflated.
 */
export function recordRuns(rows: { sk: string; delayMin: number }[]): LateRecord | undefined {
  const byDate = new Map<string, number>();
  for (const r of rows) { const d = r.sk.slice(0, 10); byDate.set(d, Math.max(byDate.get(d) ?? 0, Math.max(0, r.delayMin))); }
  const runs = [...byDate.values()];
  return runs.length ? { avgMin: runs.reduce((s, x) => s + x, 0) / runs.length, runs: runs.length } : undefined;
}

/**
 * The tick's weather step for one real trip: check when due (see weatherDue), keep the forecast on t.weather, and send one
 * push/WhatsApp alert when the forecast level changed. `changed`: t.weather was updated (the caller saves t).
 */
export interface WxStep { changed: boolean; sent: string[]; /** Open-Meteo failed or today's cap is used up */ failed?: true }
export async function weatherStep(t: TripMeta, obs: Observation[] = [], now = Date.now()): Promise<WxStep> {
  if (t.demo || process.env.WEATHER === 'off' || !weatherDue(t.weather, t.legs, now)) return { changed: false, sent: [] };
  // the weather must never stop the tick evaluating and saving the trip
  try { return await check(t, obs, now); } catch (e) { console.error('weather', t.token.slice(0, 4), (e as Error)?.message); return { changed: false, sent: [] }; }
}

async function check(t: TripMeta, obs: Observation[], now: number): Promise<WxStep> {
  const sig = legsSig(t.legs);
  // other trains (split, merge, added train): the old places mean nothing now, so a lower level is never news for them
  const prev: WeatherState = t.weather && t.weather.legs === sig ? t.weather : { level: 'none', items: [], sentLevel: t.weather?.sentLevel, seq: t.weather?.seq };
  t.weather = { ...prev, triedAt: now, legs: sig };
  const delays = latestDelays(obs);
  // official warnings (NDMA SACHET, official.ts): their own cache and failures; a failure keeps the last ones
  const official = await officialStep(t.legs, delays, now);
  if (official) { t.weather.official = official; t.weather.officialAt = now; }
  const points = samplePoints(t.legs, delays, now);
  const got = points.length ? await readings(points, now) : [];
  if (!got) { t.weather.failed = true; return { changed: true, sent: [], failed: true }; } // keep the last forecast; retried in 10 min
  const items = buildItems(points, got, await lateRecords(t.legs, now));
  t.weather = { ...t.weather, level: maxLevel(items), items, checkedAt: now, failed: undefined, summary: points.length ? buildSummary(points, got) : undefined };
  return { changed: true, sent: await alertOnChange(t, levelPlaces(points, got, t.weather.level), points, now) };
}

/** One alert per change of forecast level: claimed under SENT#<token> so two runs never send the same change twice. */
async function alertOnChange(t: TripMeta, places: string[], points: WxPoint[], now: number): Promise<string[]> {
  const w = t.weather!;
  const d = weatherDecision(w, w.level, points);
  if (d === 'wait') { w.downAt ??= now; return []; }
  w.downAt = undefined;
  if (d === 'none') { if (w.level !== 'none') w.sentPlaces = places; return []; } // same level: follow where it is now
  w.sentPlaces = places;
  if (d === 'quiet') { w.sentLevel = w.level; return []; }
  const seq = (w.seq ?? 0) + 1, from = w.sentLevel ?? 'none';
  const claim = await incr(`SENT#${t.token}`, `WX#${seq}#${from}>${w.level}`, { below: 1, ttl: Math.floor(Date.now() / 1000) + 3 * 86400 });
  w.sentLevel = w.level; w.seq = seq;
  if (claim === null) return []; // another run sent this change already
  return notifyWeather(t.token, { seq, from, level: w.level, item: w.items[0] }, t.lang).catch((e) => { console.error('weather alert', (e as Error)?.message); return []; });
}

/** The view's `weather` for a real trip: undefined before the first check (official warnings alone count); items more than an hour past are left out. */
export function weatherView(t: Pick<TripMeta, 'legs' | 'weather'>, now: number): WeatherView | undefined {
  const w = t.weather;
  if (!w || w.legs !== legsSig(t.legs)) return undefined;
  const checkedAt = w.checkedAt ?? (w.official?.length ? w.officialAt : undefined);
  if (checkedAt === undefined) return undefined;
  // official warnings matched while Open-Meteo was down (or the day's cap was used) still show, with no forecast items
  const items = (w.checkedAt ? w.items : []).filter((i) => i.at >= now - H).map(({ legId, kind, level, place, at, text, textHi }) => ({ legId, kind, level, place, at, text, textHi }));
  const official = (w.official ?? []).filter((o) => o.until > now).map(({ event, text, lang, source, sourceUrl, place, until, severity }) => ({ event, text, lang, source, sourceUrl, place, until, ...(severity ? { severity } : {}) }));
  if (!w.checkedAt && !official.length) return undefined;
  return { level: maxLevel(items), items, checkedAt, credit: WX_CREDIT, ...(official.length ? { official } : {}), ...(w.checkedAt && w.summary ? { summary: w.summary } : {}) };
}

/**
 * The demo trip's sample (labelled `sample: true`; Open-Meteo is never called for it): dense fog near Kanpur, as in the
 * recorded night, due at Kanpur's time plus the replayed delay; shown until an hour after the train is due there.
 */
export function demoWeather(legs: Leg[], t0: number, now: number): WeatherView | undefined {
  const leg = legs.find((l) => l.stops?.some((s) => s.code === 'CNB'));
  const cnb = leg?.stops?.find((s) => s.code === 'CNB');
  if (!leg || cnb?.arr === undefined) return undefined;
  const at = cnb.arr + demoDelay(leg.trainNo, Math.max(0, Math.round((now - t0) / M))) * M;
  const summary = demoSummary(legs, t0, now, at);
  if (now > at + H) return summary ? { level: 'none', items: [], checkedAt: now, credit: WX_CREDIT, sample: true, summary } : undefined;
  const place = prettyStation(cnb.name || 'Kanpur Central'), hour = nearestHour(at);
  const text = `Dense fog forecast near ${place} around ${hourText(hour, 'en')}. Trains on this stretch are often late in fog.`;
  const textHi = `${place} के पास ${hourText(hour, 'hi')} के आसपास घने कोहरे का अनुमान। कोहरे में इस रास्ते की ट्रेनें अक्सर देर से चलती हैं।`;
  return { level: 'warning', items: [{ legId: leg.id, kind: 'fog', level: 'warning', place, at: hour, text, textHi }], checkedAt: now, credit: WX_CREDIT, sample: true, ...(summary ? { summary } : {}) };
}

/**
 * The demo's sample weather along the route (labelled; never Open-Meteo): a cold foggy night, dense fog at Kanpur until
 * an hour after the train is due there, haze and clear sky elsewhere; built by the same summary as a real trip.
 */
function demoSummary(legs: Leg[], t0: number, now: number, cnbAt: number): WxSummary | undefined {
  // due at each place by the timetable plus the replayed delay, as the fog item above
  const min = Math.max(0, Math.round((now - t0) / M));
  const points = samplePoints(legs, Object.fromEntries(legs.map((l) => [l.trainNo, demoDelay(l.trainNo, min)])), now);
  if (!points.length) return undefined;
  const got: WxReading[] = points.map((p, i) => p.code === 'CNB' && now <= cnbAt + H
    ? { weatherCode: 45, visibility: 150, temperature: 9, precipitation: 0 }
    : { weatherCode: i % 3 === 1 ? 2 : 1, visibility: 6000, temperature: 10 + (i % 4), precipitation: 0 });
  const s = buildSummary(points, got);
  return s && { ...s, sample: true };
}
