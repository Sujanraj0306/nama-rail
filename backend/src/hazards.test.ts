// Group 5b: landslide / flood watch (hazards.ts), official warnings (official.ts, NDMA SACHET, a saved real answer), and
// train facts from the live status (rail.ts trainFactOf, facts.ts): config lookup, the 48 h rain threshold, the words in
// English and Hindi, one push per change, and the view.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./db', () => import('./testing/memdb'));
const pushes: any[] = [];
vi.mock('web-push', () => ({
  default: {
    setVapidDetails: () => {}, generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    sendNotification: async (_sub: any, payload: string) => { pushes.push(JSON.parse(payload)); },
  },
}));
process.env.LLM_PROVIDER = 'off';
process.env.APP_URL = 'https://app.test';
delete process.env.WEATHER;
delete process.env.OFFICIAL;

import { store } from './testing/memdb';
import type { Leg, Stop } from '@nama/engine';
const { sectionsOnLeg, sectionsOnRoute, rainStats, rainHit, hazardText, RAIN, SECTIONS } = await import('./hazards');
const W = await import('./weather');
const O = await import('./official');
const { trainFactOf } = await import('./rail');
const { factText, factView, sendFacts, factAlertDue } = await import('./facts');

const M = 60_000, H = 3_600_000;
const SACHET = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/sachet/alerts-2026-12-19.json'), 'utf8'));
const POLY_HW = readFileSync(join(import.meta.dirname, 'fixtures/sachet/polygon-1797640696657009.thinned.xml'), 'utf8');
const TRACK = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/railkit/track-v2-12554.json'), 'utf8'));

// ---- fake network: Open-Meteo (rain by place) and SACHET ----
const calls: string[] = [];
/** mm per hour at a place and time (epoch ms) */
let rainAt = (_lat: number, _lon: number, _t: number) => 0;
let sachetDown = false;
globalThis.fetch = (async (url: string, init?: any) => {
  const u = String(url);
  calls.push(u);
  if (u.startsWith('https://api.open-meteo.com/')) {
    const q = new URL(u).searchParams;
    const lats = q.get('latitude')!.split(',').map(Number), lons = q.get('longitude')!.split(',').map(Number);
    const from = Date.parse(q.get('start_hour') + ':00+05:30'), to = Date.parse(q.get('end_hour') + ':00+05:30');
    const times: number[] = []; for (let t = from; t <= to; t += H) times.push(t / 1000);
    const locs = lats.map((lat, i) => ({ latitude: lat, longitude: lons[i], elevation: 600, hourly: { time: times, visibility: times.map(() => 9000), precipitation: times.map((s) => rainAt(lat, lons[i], s * 1000)), weather_code: times.map(() => 61), temperature_2m: times.map(() => 22), snowfall: times.map(() => 0) } }));
    return { ok: true, status: 200, json: async () => (locs.length === 1 ? locs[0] : locs) };
  }
  if (u === O.SACHET_LIST) {
    if (sachetDown) return { ok: false, status: 403, json: async () => null, text: async () => 'Forbidden' };
    expect(init?.method).toBe('POST');
    return { ok: true, status: 200, json: async () => SACHET };
  }
  if (u.startsWith('https://sachet.ndma.gov.in/cap_public_website/FetchPolygonXMLFile')) {
    return u.endsWith('1797640696657009') ? { ok: true, status: 200, text: async () => POLY_HW } : { ok: false, status: 404, text: async () => '' };
  }
  throw new Error('offline in tests: ' + u);
}) as any;

beforeEach(() => { store.clear(); calls.length = 0; pushes.length = 0; rainAt = () => 0; sachetDown = false; });
afterEach(() => { vi.useRealTimers(); });

/** A leg over real stations (codes and coordinates from the station list), one stop an hour from t0. */
function route(codes: [string, number, number][], t0: number): Stop[] {
  return codes.map(([code, lat, lon], i) => ({ code, name: code, lat, lon, arr: i ? t0 + i * H : undefined, dep: i < codes.length - 1 ? t0 + i * H + 2 * M : undefined }));
}
const leg = (id: string, trainNo: string, stops: Stop[], extra: Partial<Leg> = {}): Leg => ({ id, trainNo, from: stops[0].code, to: stops[stops.length - 1].code, schedDep: stops[0].dep!, schedArr: stops[stops.length - 1].arr!, stops, ...extra });
// Konkan: Panvel, Roha, Khed, Chiplun, Ratnagiri, Kudal, Madgaon
const KONKAN: [string, number, number][] = [['PNVL', 18.9909, 73.1218], ['ROHA', 18.4465, 73.1236], ['KHED', 17.7121, 73.4088], ['CHI', 17.5425, 73.5224], ['RN', 17.0028, 73.3569], ['KUDL', 16.0177, 73.6781], ['MAO', 15.2679, 73.9707]];
// a plains route ending at New Jalpaiguri (only one Darjeeling-line station)
const TO_NJP: [string, number, number][] = [['KIR', 25.5464, 87.5727], ['BOE', 26.1172, 87.9483], ['KNE', 26.1006, 87.9427], ['NJP', 26.683, 88.4434]];

describe('hill sections (backend/data/hill-sections.json)', () => {
  it('a section is on a leg only when the train stops at enough of its stations between boarding and getting off', () => {
    const t0 = Date.UTC(2026, 11, 20, 0, 0);
    expect(sectionsOnLeg(leg('L1', '10103', route(KONKAN, t0))).map((x) => [x.section.id, x.codes])).toEqual([['konkan', ['ROHA', 'KHED', 'CHI', 'RN', 'KUDL', 'MAO']]]);
    // a train that only ends at NJP is not on the Darjeeling hill line
    expect(sectionsOnLeg(leg('L1', '15xxx', route(TO_NJP, t0)))).toEqual([]);
    // only the passenger's part counts: boarding at Kudal, the Konkan stations behind are not ridden
    expect(sectionsOnLeg({ ...leg('L1', '10103', route(KONKAN, t0)), from: 'KUDL' }).map((x) => x.codes)).toEqual([['KUDL', 'MAO']]);
    // a leg without stops: its two stations (Kalka to Shimla)
    expect(sectionsOnLeg({ from: 'KLK', to: 'SML' }).map((x) => x.section.id)).toEqual(['kalka-shimla']);
    // Thal ghat: Igatpuri alone is enough (expresses stop only there) when the ride crosses it
    expect(sectionsOnLeg({ from: 'CSMT', to: 'NK', stops: [{ code: 'CSMT', name: '', lat: 18.94, lon: 72.83 }, { code: 'IGP', name: '', lat: 19.69, lon: 73.56 }, { code: 'NK', name: '', lat: 19.95, lon: 73.84 }] }).map((x) => x.section.id)).toEqual(['thal-ghat']);
    expect(sectionsOnRoute([{ from: 'KLK', to: 'SML' }, { from: 'KLK', to: 'SML' }]).map((s) => s.id)).toEqual(['kalka-shimla']);
    for (const s of SECTIONS) { expect(s.name).toBeTruthy(); expect(s.nameHi).toBeTruthy(); expect(s.stations.length).toBeGreaterThan(1); }
  });
  it('Darjeeling: plains trains through NJP and Siliguri are not on the hill line (13149 Kanchan Kanya, 2016 timetable)', async () => {
    const tt = JSON.parse(readFileSync(join(import.meta.dirname, '../data/timetable2016.json'), 'utf8')).trains;
    const kk = tt['13149'][2].map(([code]: [string]) => ({ code, name: code, lat: 0, lon: 0 }));
    expect(kk.map((x: any) => x.code)).toEqual(expect.arrayContaining(['NJP', 'SGUJ']));
    expect(sectionsOnLeg({ from: 'SDAH', to: 'APDJ', stops: kk })).toEqual([]);
    // no train in the 2016 timetable matches Darjeeling without a real hill station among its matched stops
    for (const [no, v] of Object.entries<any>(tt)) {
      const stops = v[2].map(([code]: [string]) => ({ code, name: code, lat: 0, lon: 0 }));
      const d = sectionsOnLeg({ from: stops[0].code, to: stops[stops.length - 1].code, stops }).find((x) => x.section.id === 'darjeeling');
      if (d) expect([no, d.codes.some((c) => ['SN', 'RTG', 'TDH', 'GBE', 'KGN', 'GHUM', 'DJ'].includes(c))]).toEqual([no, true]);
    }
    // the toy train: New Jalpaiguri to Darjeeling
    expect(sectionsOnLeg({ from: 'NJP', to: 'DJ', stops: ['NJP', 'SGUJ', 'SN', 'RTG', 'KGN', 'GHUM', 'DJ'].map((code) => ({ code, name: code, lat: 0, lon: 0 })) }).map((x) => x.section.id)).toEqual(['darjeeling']);
  });
  it('Thal ghat: Igatpuri counts in the middle of the ride or with the Kasara side on it, never Igatpuri to Nashik', () => {
    const st = (codes: string[]) => ({ from: codes[0], to: codes[codes.length - 1], stops: codes.map((code) => ({ code, name: code, lat: 0, lon: 0 })) });
    const ids = (codes: string[]) => sectionsOnLeg(st(codes)).map((x) => x.section.id);
    expect(ids(['IGP', 'NK', 'MMR'])).toEqual([]); // boards at Igatpuri, goes east
    expect(ids(['NK', 'IGP'])).toEqual([]); // gets down at Igatpuri, from the east
    expect(ids(['LTT', 'KYN', 'IGP'])).toEqual(['thal-ghat']); // climbs the ghat and gets down at Igatpuri
    expect(ids(['IGP', 'KYN', 'TNA'])).toEqual(['thal-ghat']); // boards at Igatpuri, goes down to Mumbai
    expect(ids(['BSL', 'NK', 'IGP', 'KYN'])).toEqual(['thal-ghat']);
  });
});

describe('the 48 h rain threshold', () => {
  const now = Date.UTC(2026, 11, 20, 0, 30);
  const hours = Array.from({ length: 49 }, (_, i) => now - 48 * H + i * H);
  const stats = (mmPerHour: (t: number) => number, hour = now) => rainStats(hours, hours.map(mmPerHour), hour, now);
  it('IMD heavy rain (64.5 mm in a day) or 100 mm in 48 h is a watch; very heavy (115.6 mm in a day, 200 in 48 h) a warning', () => {
    expect(rainHit({ ...stats(() => 2) }, true)).toBeUndefined(); // 96 mm spread over 2 days, no heavy day
    expect(rainHit({ ...stats(() => 2.2) }, true)).toMatchObject({ kind: 'landslide', level: 'watch', mm: 105.6 }); // 105.6 mm in 48 h
    expect(rainHit({ ...stats((t) => (t > now - 24 * H ? 2.7 : 0)) }, false)).toMatchObject({ kind: 'flood', level: 'watch' }); // 64.8 mm in a day
    expect(rainHit({ ...stats((t) => (t > now - 24 * H ? 5 : 0)) }, true)).toMatchObject({ level: 'warning' }); // 120 mm in a day
    expect(rainHit({ ...stats(() => 4.2) }, true)).toMatchObject({ level: 'warning' }); // 201.6 mm in 48 h
    expect(rainHit({ rain48: null, rain24max: null }, true)).toBeUndefined();
    expect(rainHit(null, true)).toBeUndefined();
  });
  it('the part already fallen decides the words: "in the last 2 days" only when a heavy day has already fallen', () => {
    expect(rainHit(stats((t) => (t > now - 24 * H ? 3 : 0)), true)?.recorded).toBe(true);
    // the train is due 30 h ahead and the rain is all in the forecast
    const ahead = now + 30 * H, hs = Array.from({ length: 49 }, (_, i) => ahead - 48 * H + i * H);
    const s = rainStats(hs, hs.map((t) => (t > now ? 4 : 0)), ahead, now)!;
    expect(s).toMatchObject({ rain48: 120, rainPast: 0 });
    expect(rainHit(s, true)).toMatchObject({ level: 'watch', recorded: false }); // 96 mm in its wettest day, 120 in 48 h
  });
  it('fewer than 40 of the 48 hours known: no claim', () => {
    expect(rainStats(hours.slice(0, 30), hours.slice(0, 30).map(() => 10), now, now)).toBeUndefined();
    expect(RAIN.minHours).toBe(40);
  });
  it('the words, English and Hindi: a possibility, never a delay', () => {
    expect(hazardText({ kind: 'landslide', recorded: true }, 'Konkan (Roha–Thokur)', 'कोंकण (रोहा–ठोकुर)')).toEqual({
      text: 'Heavy rain on the Konkan (Roha–Thokur) hill section in the last 2 days. Landslides and cancellations are possible. Check before you leave.',
      textHi: 'पिछले 2 दिनों में कोंकण (रोहा–ठोकुर) पहाड़ी खंड पर भारी बारिश हुई है। भूस्खलन और ट्रेन रद्द होने की आशंका है। निकलने से पहले जाँच लें।',
    });
    expect(hazardText({ kind: 'flood', recorded: true }, 'Patna Jn', 'Patna Jn')).toEqual({
      text: 'Heavy rain near Patna Jn in the last 2 days. Flooding and delays are possible.',
      textHi: 'पिछले 2 दिनों में Patna Jn के पास भारी बारिश हुई है। बाढ़ और देरी की आशंका है।',
    });
    for (const k of ['landslide', 'flood'] as const) for (const r of [true, false]) {
      const { text } = hazardText({ kind: k, recorded: r }, 'X', 'X');
      expect(text).toMatch(/possible/);
      expect(text).not.toMatch(/will be (late|delayed)|\bdelayed\b/);
    }
  });
});

describe('landslide / flood watch through the weather check (same Open-Meteo request)', () => {
  const now0 = Date.UTC(2026, 11, 20, 2, 30); // 08:00 IST
  const dep = now0 + 3 * H;
  const konkan = () => [leg('L1', '10103', route(KONKAN, dep))];
  it('one request starts 48 h before the first hour; heavy rain at Ratnagiri is a landslide watch for the Konkan section', async () => {
    // 3 mm an hour around Ratnagiri for the last day: 72 mm in a day (heavy), already fallen
    rainAt = (lat, _lon, t) => (Math.abs(lat - 17.0) < 0.05 && t > now0 - 24 * H && t <= now0 ? 3 : 0);
    const points = W.samplePoints(konkan(), {}, now0);
    expect(points.filter((p) => p.section === 'konkan').map((p) => p.code)).toEqual(expect.arrayContaining(['ROHA', 'RN', 'MAO']));
    const got = (await W.readings(points, now0))!;
    expect(calls).toHaveLength(1);
    const q = new URL(calls[0]).searchParams;
    expect(q.get('start_hour')).toBe(new Date(W.nearestHour(dep) - 48 * H + 330 * M).toISOString().slice(0, 13) + ':00');
    const chi = points.findIndex((p) => p.code === 'RN');
    expect(points[chi].section).toBe('konkan'); // a sampled place on the section counts as the hill section
    expect(got[chi]).toMatchObject({ rain48: 72, rain24max: 72, rainPast: 72 });
    const items = W.buildItems(points, got);
    expect(items).toEqual([expect.objectContaining({ legId: 'L1', kind: 'landslide', level: 'watch', place: 'Konkan (Roha–Thokur)', code: 'RN',
      text: 'Heavy rain on the Konkan (Roha–Thokur) hill section in the last 2 days. Landslides and cancellations are possible. Check before you leave.' })]);
    expect(W.levelPlaces(points, got, 'watch')).toEqual(['L1|RN']);
  });
  it('heavy rain off the hill sections is a flood watch; dry: nothing', async () => {
    const legs = [leg('L1', '15xxx', route(TO_NJP, dep))];
    // 3 mm/h up to now at New Jalpaiguri (the train only ends there: not the Darjeeling hill line, so a flood watch)
    rainAt = (lat, _lon, t) => (Math.abs(lat - 26.7) < 0.05 && t <= now0 ? 3 : 0);
    const points = W.samplePoints(legs, {}, now0);
    const got = (await W.readings(points, now0))!;
    const items = W.buildItems(points, got);
    expect(items.map((i) => [i.kind, i.level])).toEqual([['flood', 'watch']]);
    expect(items[0]).toMatchObject({ code: 'NJP', text: 'Heavy rain near NJP in the last 2 days. Flooding and delays are possible.' });
    rainAt = () => 0; store.clear();
    expect(W.buildItems(points, (await W.readings(points, now0 + 2 * H))!)).toEqual([]);
  });
  it('one push per change of the forecast level: the same landslide watch on the next check sends nothing; the level arithmetic is untouched', async () => {
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    rainAt = (lat, _lon, t) => (Math.abs(lat - 17.0) < 0.05 && t > now0 - 24 * H && t <= now0 ? 3 : 0);
    const token = 'hzdtrip1234abcdef';
    const t: any = { token, lang: 'hi', alerts: [], legs: konkan(), state: { a: 1 } };
    store.set(`TRIP#${token}|PUSH#a`, { pk: `TRIP#${token}`, sk: 'PUSH#a', sub: { endpoint: 'https://push.test/1' } });
    const s1 = await W.weatherStep(t, [], now0);
    expect(s1.sent).toEqual(['push']);
    expect(pushes).toEqual([{ title: 'मौसम पर नज़र', body: expect.stringContaining('कोंकण (रोहा–ठोकुर) पहाड़ी खंड पर भारी बारिश'), url: `/t/${token}?wx=1`, level: 'watch' }]);
    expect(t.weather).toMatchObject({ level: 'watch', sentLevel: 'watch', seq: 1 });
    expect(t.state).toEqual({ a: 1 });
    vi.setSystemTime(now0 + 130 * M); // within the hour before departure: checked again
    const s2 = await W.weatherStep(t, [], now0 + 130 * M);
    expect(s2.changed).toBe(true);
    expect(pushes).toHaveLength(1);
    // the view: the item in English and Hindi, a separate card
    const v = W.weatherView(t, now0 + 130 * M)!;
    expect(v.items[0]).toMatchObject({ kind: 'landslide', level: 'watch' });
    expect(v.items[0].textHi).toMatch(/भूस्खलन/);
  });
});

describe('official warnings (NDMA SACHET, saved real answer of 19 Dec 2026)', () => {
  const now = Date.UTC(2026, 11, 19, 1, 0); // 06:30 IST
  it('parses the current alerts: verbatim text, source, centroid, validity; forest-fire pre-warnings left out', () => {
    expect(O.sachetTime('Sat Dec 19 09:07:00 IST 2026')).toBe(Date.UTC(2026, 11, 19, 3, 37));
    expect(O.sachetTime('nonsense')).toBeUndefined();
    const list = O.parseSachetList(SACHET, now);
    expect(SACHET).toHaveLength(14);
    expect(list).toHaveLength(11); // 3 'Pre Fire' left out
    const hw = list.find((a) => a.id === '1797640696657009')!;
    expect(hw).toMatchObject({ event: 'Dense Fog', source: 'Uttarakhand SDMA', lang: 'en', text: 'Dense Fog is possible to occur at isolated places over Haridwar, Udham Singh Nagar in next 3 hours.', lat: 29.040939980746042, lon: 79.47204412031424, until: Date.UTC(2026, 11, 19, 3, 37) });
    expect(hw.radiusKm).toBeCloseTo(Math.sqrt(6569.31 / Math.PI), 3);
    expect(O.parseSachetList(SACHET, Date.UTC(2026, 11, 25))).toEqual([]); // all expired
    expect(O.parseSachetList({ error: 1 }, now)).toEqual([]);
  });
  it('the CAP polygon: Haridwar station inside, Dehradun and Moradabad outside', () => {
    const polys = O.parsePolygons(POLY_HW);
    expect(polys).toHaveLength(2);
    const inside = (lat: number, lon: number) => polys.some((p) => O.inPolygon(lat, lon, p));
    expect(inside(29.9478, 78.1549)).toBe(true); // HW
    expect(inside(30.314, 78.0336)).toBe(false); // DDN
    expect(inside(28.8316, 78.7658)).toBe(false); // MB
  });
  it('a state-wide alert stays small enough for one DynamoDB item; a page with no polygon is a failure, not "no area"', () => {
    const ring = (k: number) => Array.from({ length: 1500 }, (_, i) => `${(20 + k * 0.1 + Math.sin(i) * 0.05).toFixed(7)},${(78 + Math.cos(i) * 0.05).toFixed(7)}`).join(' ');
    const xml = Array.from({ length: 75 }, (_, k) => `<area><polygon>${ring(k)}</polygon></area>`).join('');
    const polys = O.parsePolygons(xml);
    expect(polys).toHaveLength(75);
    expect(polys.reduce((n, p) => n + p.length, 0)).toBeLessThanOrEqual(6_000);
    expect(JSON.stringify(polys).length).toBeLessThan(150_000); // well inside 400 KB
    expect(polys[0][0][0]).toBe(Math.round(polys[0][0][0] * 1e4) / 1e4);
    expect(O.parsePolygons('<html>Service unavailable</html>')).toEqual([]);
  });
  it('matched to a station due while the alert is valid; shown with its source; the list is fetched once per 30 min', async () => {
    const stops: [string, number, number][] = [['MB', 28.8316, 78.7658], ['HW', 29.9478, 78.1549], ['DDN', 30.314, 78.0336]];
    const legs = [leg('L1', '14041', route(stops, now - 30 * M))]; // HW due at 07:00 IST, inside the 06:07-09:07 alert
    const items = await O.officialStep(legs, {}, now);
    expect(items).toEqual([{ id: '1797640696657009', legId: 'L1', code: 'HW', event: 'Dense Fog', severity: 'WATCH', text: 'Dense Fog is possible to occur at isolated places over Haridwar, Udham Singh Nagar in next 3 hours.', lang: 'en', source: 'Uttarakhand SDMA', sourceUrl: 'https://sachet.ndma.gov.in/', place: 'HW', until: Date.UTC(2026, 11, 19, 3, 37) }]);
    // polygons only for alerts near the route, at most 4 per check
    expect(calls.filter((u) => u.includes('FetchPolygonXMLFile')).length).toBeLessThanOrEqual(4);
    const n = calls.length;
    expect(await O.officialStep(legs, {}, now + 10 * M)).toHaveLength(1);
    expect(calls.filter((u) => u === O.SACHET_LIST)).toHaveLength(1); // the list is cached 30 min
    expect(calls.filter((u) => u.endsWith('1797640696657009'))).toHaveLength(1); // a polygon until its alert ends
    await O.officialStep(legs, {}, now + 12 * M);
    const m = calls.length;
    await O.officialStep(legs, {}, now + 14 * M);
    expect(calls.length).toBe(m); // every nearby polygon fetched or failed lately: no more calls
    expect(m).toBeGreaterThan(n - 1);
    // a train due at Haridwar after the alert ends: no match
    expect(await O.officialStep([leg('L1', '14041', route(stops, now + 4 * H))], {}, now)).toEqual([]);
    // SACHET unreachable (Lambda abroad may be blocked): the last list stays, nothing thrown
    sachetDown = true; store.delete('SACHET|LIST');
    expect(await O.officialStep(legs, {}, now + 40 * M)).toEqual([]);
  });
  it('in the weather view as given, never part of the level; gone once the alert ends', () => {
    const legs = [leg('L1', '14041', route([['MB', 28.8, 78.7], ['HW', 29.9, 78.1]], now))];
    const t: any = { legs, weather: { level: 'none', items: [], checkedAt: now, legs: W.legsSig(legs), official: [{ id: '1', legId: 'L1', code: 'HW', event: 'Dense Fog', text: 'Dense Fog is possible.', lang: 'en', source: 'Uttarakhand SDMA', sourceUrl: 'https://sachet.ndma.gov.in/', place: 'HW', until: now + H }] } };
    expect(W.weatherView(t, now)).toMatchObject({ level: 'none', items: [], official: [{ event: 'Dense Fog', text: 'Dense Fog is possible.', source: 'Uttarakhand SDMA', sourceUrl: 'https://sachet.ndma.gov.in/', place: 'HW' }] });
    expect(W.weatherView(t, now + 2 * H)?.official).toBeUndefined();
  });
  it('shown even when the first Open-Meteo check failed (official warnings were already matched)', () => {
    const legs = [leg('L1', '14041', route([['MB', 28.8, 78.7], ['HW', 29.9, 78.1]], now))];
    const official = [{ id: '1', legId: 'L1', code: 'HW', event: 'Dense Fog', text: 'Dense Fog is possible.', lang: 'en', source: 'Uttarakhand SDMA', sourceUrl: 'https://sachet.ndma.gov.in/', place: 'HW', until: now + H }];
    const t: any = { legs, weather: { level: 'none', items: [], triedAt: now, failed: true, legs: W.legsSig(legs), official, officialAt: now } };
    expect(W.weatherView(t, now)).toMatchObject({ level: 'none', items: [], checkedAt: now, official: [{ text: 'Dense Fog is possible.' }] });
    expect(W.weatherView(t, now + 2 * H)).toBeUndefined(); // expired, and no forecast yet
    expect(W.weatherView({ legs, weather: { ...t.weather, official: [] } } as any, now)).toBeUndefined();
  });
});

describe('train facts from the live status', () => {
  const at = Date.UTC(2026, 11, 19, 3, 0);
  it('cancelled, diverted, rescheduled only from the feed words; a normal reading has none (real fixture)', () => {
    expect(trainFactOf(TRACK.data ?? TRACK, at)).toBeUndefined(); // 'At New Delhi'
    expect(trainFactOf({ status: 'cancelled', statusText: 'Train Cancelled' }, at)).toEqual({ kind: 'cancelled', at, source: 'live', feedText: 'Train Cancelled' });
    expect(trainFactOf({ status: 'running', statusText: 'Diverted via Itarsi' }, at)?.kind).toBe('diverted');
    expect(trainFactOf({ statusText: 'Rescheduled by 2:30 hrs' }, at)).toMatchObject({ kind: 'rescheduled', feedText: 'Rescheduled by 2:30 hrs' });
    expect(trainFactOf({ statusText: 'Re-scheduled' }, at)?.kind).toBe('rescheduled');
    expect(trainFactOf({ statusText: 'Partially cancelled, diverted' }, at)?.kind).toBe('cancelled'); // cancelled wins
    expect(trainFactOf(null, at)).toBeUndefined();
  });
  it('the words in English and Hindi; shown on the leg (real trips)', () => {
    const l: any = { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'BJU', schedDep: at, schedArr: at + 10 * H, fact: { kind: 'diverted', at, source: 'live', feedText: 'Diverted' } };
    expect(factText({ kind: 'cancelled' }, l)).toMatchObject({ title: 'Train cancelled', text: "Train 12554 is cancelled, says the railway's live status. Check before you leave.", textHi: 'रेलवे की लाइव स्थिति के अनुसार ट्रेन 12554 रद्द है। निकलने से पहले जाँच लें।' });
    expect(factView(l)).toMatchObject({ kind: 'diverted', feedText: 'Diverted', at, source: 'live', text: expect.stringContaining('is diverted'), textHi: expect.stringContaining('रास्ता बदला') });
    expect(factView({ ...l, fact: undefined })).toBeUndefined();
  });
  it('one push per fact, never twice (claimed), and a new kind is news again; never for the demo', async () => {
    const token = 'facttrip1234abcd';
    store.set(`TRIP#${token}|PUSH#a`, { pk: `TRIP#${token}`, sk: 'PUSH#a', sub: { endpoint: 'https://push.test/1' } });
    const l: any = { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'BJU', schedDep: at, schedArr: at + 10 * H, fact: { kind: 'rescheduled', at, source: 'live' } };
    const t: any = { token, lang: 'en', legs: [l] };
    expect(factAlertDue(l)).toBe(true);
    expect(await sendFacts(t)).toBe(1);
    expect(pushes).toEqual([{ title: 'Train rescheduled', body: "Train 12554 is rescheduled, says the railway's live status. Check its new departure time.", url: `/t/${token}?fact=L1`, level: 'red' }]);
    expect(l.factSent).toBe('rescheduled');
    expect(await sendFacts(t)).toBe(0);
    // a lost save: the same fact again is claimed already
    l.factSent = undefined;
    expect(await sendFacts(t)).toBe(0);
    l.fact = { kind: 'cancelled', at: at + H, source: 'live' };
    expect(await sendFacts(t)).toBe(1);
    expect(pushes[1].title).toBe('Train cancelled');
    expect(await sendFacts({ ...t, demo: { t0: 0 }, legs: [{ ...l, fact: { kind: 'diverted', at, source: 'live' } }] })).toBe(0);
  });
  it('a cancelled train on a trip with a change: no fact push (the red level alert already says it); diverted still pushes', async () => {
    const token = 'facttrip5678efgh';
    store.set(`TRIP#${token}|PUSH#a`, { pk: `TRIP#${token}`, sk: 'PUSH#a', sub: { endpoint: 'https://push.test/1' } });
    const l1: any = { id: 'L1', trainNo: '12554', from: 'NDLS', to: 'LJN', schedDep: at, schedArr: at + 8 * H, fact: { kind: 'cancelled', at, source: 'live' } };
    const l2: any = { id: 'L2', trainNo: '15211', from: 'LJN', to: 'DBG', schedDep: at + 9 * H, schedArr: at + 18 * H };
    const t: any = { token, lang: 'en', legs: [l1, l2] };
    expect(await sendFacts(t)).toBe(0);
    expect(pushes).toEqual([]);
    expect(l1.factSent).toBe('cancelled'); // never later either
    expect(factView(l1)?.kind).toBe('cancelled'); // still shown first on the trip screen
    l2.fact = { kind: 'diverted', at, source: 'live' };
    expect(await sendFacts(t)).toBe(1);
    expect(pushes[0].title).toBe('Train diverted');
  });
});
