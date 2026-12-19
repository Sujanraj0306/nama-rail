// Weather watch (weather.ts): thresholds, sampling along a leg, the Open-Meteo parse (real answer), the 1-hour cache and
// daily cap, the tick's timing windows, one alert per change of forecast level, the history line, and the demo sample.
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

import { store } from './testing/memdb';
import type { Leg, Stop } from '@nama/engine';
const W = await import('./weather');
const { classify, samplePoints, parseForecast, readings, weatherDue, weatherAlertDue, weatherStep, weatherView, demoWeather, buildItems, hourText, itemText, latestDelays, placeKey, nearestHour, forecastUrl, WX_CREDIT } = W;
const { handler: tick } = await import('./handlers/tick');
const { emptyState } = await import('@nama/engine');
const { demoTrip } = await import('./demo');

const M = 60_000, H = 3_600_000;
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/openmeteo/forecast-cnb-aljn-shimla.json'), 'utf8'));

/** A fake Open-Meteo: every place in the URL gets hourly rows over start_hour..end_hour; `vis(lat, lon)` sets visibility. */
const calls: string[] = [];
let vis = (_lat: number, _lon: number) => 9000;
let failNext = false;
function fakeOpenMeteo(url: string) {
  const u = new URL(url);
  const lats = u.searchParams.get('latitude')!.split(',').map(Number), lons = u.searchParams.get('longitude')!.split(',').map(Number);
  const from = Date.parse(u.searchParams.get('start_hour') + ':00+05:30'), to = Date.parse(u.searchParams.get('end_hour') + ':00+05:30');
  const times: number[] = []; for (let t = from; t <= to; t += H) times.push(t / 1000);
  const locs = lats.map((lat, i) => ({ latitude: lat, longitude: lons[i], elevation: 120, hourly: { time: times, visibility: times.map(() => vis(lat, lons[i])), precipitation: times.map(() => 0), weather_code: times.map(() => 0), temperature_2m: times.map(() => 12), snowfall: times.map(() => 0) } }));
  return locs.length === 1 ? locs[0] : locs;
}
globalThis.fetch = (async (url: string) => {
  if (!String(url).startsWith('https://api.open-meteo.com/')) throw new Error('offline in tests');
  calls.push(String(url));
  if (failNext) { failNext = false; return { ok: false, status: 502, json: async () => ({ error: true, reason: 'down' }) }; }
  return { ok: true, status: 200, json: async () => fakeOpenMeteo(String(url)) };
}) as any;

/** Stops on a straight line north from Kanpur, 40 km apart, one an hour (0.36 degree of latitude is about 40 km). */
function line(n: number, t0: number, km = 40): Stop[] {
  return Array.from({ length: n }, (_, i) => ({ code: `S${i}`, name: `STATION ${i}`, lat: 26.45 + (i * km) / 111, lon: 80.35, arr: i ? t0 + i * H : undefined, dep: i === 0 ? t0 : i < n - 1 ? t0 + i * H + 2 * M : undefined }));
}
const leg = (id: string, trainNo: string, stops: Stop[], extra: Partial<Leg> = {}): Leg => ({ id, trainNo, from: stops[0].code, to: stops[stops.length - 1].code, schedDep: stops[0].dep!, schedArr: stops[stops.length - 1].arr!, stops, ...extra });

beforeEach(() => { store.clear(); calls.length = 0; pushes.length = 0; vis = () => 9000; failNext = false; delete process.env.WEATHER_DAILY_CAP; });
afterEach(() => { vi.useRealTimers(); });

describe('thresholds', () => {
  it('fog by visibility (< 1000 m watch, < 200 m warning), or by WMO fog codes when there is no visibility', () => {
    expect(classify({ visibility: 1500 })).toEqual([]);
    expect(classify({ visibility: 999 })).toEqual([{ kind: 'fog', level: 'watch', value: 999 }]);
    expect(classify({ visibility: 150 })).toEqual([{ kind: 'fog', level: 'warning', value: 150 }]);
    expect(classify({ visibility: null, weatherCode: 45 })).toEqual([{ kind: 'fog', level: 'watch' }]);
    expect(classify({ visibility: 5000, weatherCode: 48 })).toEqual([]); // the visibility is the better measure
  });
  it('heavy rain from 7.6 mm/h, thunderstorm codes 95-99 (hail is a warning), extreme heat from 45 C', () => {
    expect(classify({ precipitation: 7.5 })).toEqual([]);
    expect(classify({ precipitation: 7.6 })).toEqual([{ kind: 'rain', level: 'watch', value: 7.6 }]);
    expect(classify({ precipitation: 30 })[0]).toMatchObject({ kind: 'rain', level: 'warning' });
    expect(classify({ weatherCode: 95 })).toEqual([{ kind: 'storm', level: 'watch' }]);
    expect(classify({ weatherCode: 99 })).toEqual([{ kind: 'storm', level: 'warning' }]);
    expect(classify({ weatherCode: 3 })).toEqual([]);
    expect(classify({ temperature: 44.9 })).toEqual([]);
    expect(classify({ temperature: 45 })).toEqual([{ kind: 'heat', level: 'watch', value: 45 }]);
    expect(classify({ temperature: 47.2 })[0]).toMatchObject({ kind: 'heat', level: 'warning' });
  });
  it('snow only at hill stations (forecast elevation 1500 m and up)', () => {
    expect(classify({ snowfall: 0.4, elevation: 300 })).toEqual([]);
    expect(classify({ snowfall: 0.4, elevation: 2100 })).toEqual([{ kind: 'snow', level: 'watch', value: 0.4 }]);
    expect(classify({ snowfall: 2.5, elevation: 2100 })[0]).toMatchObject({ kind: 'snow', level: 'warning' });
    expect(classify({ snowfall: 0, elevation: 2100 })).toEqual([]);
  });
  it('several hazards at once; nothing for an empty reading', () => {
    expect(classify({ visibility: 100, weatherCode: 95, precipitation: 10 }).map((h) => h.kind).sort()).toEqual(['fog', 'rain', 'storm']);
    expect(classify(null)).toEqual([]);
    expect(classify({})).toEqual([]);
  });
});

describe('sampling along a leg', () => {
  const t0 = Date.UTC(2026, 11, 20, 18, 0);
  it('the boarding station, a stop about every 120 km, and the last stop; due = timetable + current delay', () => {
    const l = leg('L1', '12345', line(10, t0)); // 9 hops of 40 km
    const pts = samplePoints([l], { '12345': 25 }, t0 - H);
    expect(pts.map((p) => p.code)).toEqual(['S0', 'S3', 'S6', 'S9']);
    expect(pts[0].due).toBe(t0 + 25 * M); // departure + 25 min late
    expect(pts[1].due).toBe(t0 + 3 * H + 25 * M); // arrival at S3 + 25 min
    expect(pts[0].name).toBe('Station 0');
    expect(latestDelays([{ trainNo: '12345', at: 1, delayMin: 10, source: 'feed' }, { trainNo: '12345', at: 2, delayMin: 25, source: 'feed' }])).toEqual({ '12345': 25 });
  });
  it('skips places passed more than 30 min ago and trains already left; an early train counts as on time', () => {
    const l = leg('L1', '12345', line(10, t0));
    expect(samplePoints([l], { '12345': -10 }, t0 + 4 * H).map((p) => p.code)).toEqual(['S6', 'S9']);
    expect(samplePoints([{ ...l, arrivedAt: t0 + 9 * H }], {}, t0)).toEqual([]);
  });
  it('a long train gets at most 8 places, the first and last kept', () => {
    const pts = samplePoints([leg('L1', '1', line(40, t0, 130))], {}, t0 - H);
    expect(pts).toHaveLength(8);
    expect(pts[0].code).toBe('S0');
    expect(pts[7].code).toBe('S39');
  });
  it('a leg without a stop list uses its two stations; the change station is in both legs', () => {
    const a = leg('L1', '1', line(4, t0));
    const b: Leg = { id: 'L2', trainNo: '2', from: 'CNB', to: 'LKO', schedDep: t0 + 5 * H, schedArr: t0 + 7 * H };
    const pts = samplePoints([a, b], {}, t0 - H);
    expect(pts.map((p) => `${p.legId}:${p.code}`)).toEqual(['L1:S0', 'L1:S3', 'L2:CNB', 'L2:LKO']);
    expect(pts[2]).toMatchObject({ name: 'Kanpur Central', due: t0 + 5 * H });
  });
});

describe('Open-Meteo answer', () => {
  it('parses a real answer for three places (Kanpur, Aligarh, Shimla) at the hours asked', () => {
    const at = 1797633000 * 1000; // 2026-12-19 04:00 IST, an hour in the saved answer
    const r = parseForecast(FIXTURE, [[at + 20 * M], [at], [at, Date.UTC(2027, 0, 5)]]);
    expect(r[0][0]).toEqual({ visibility: 5480, precipitation: 0, weatherCode: 0, temperature: 10.2, snowfall: 0, elevation: 129 });
    expect(r[1][0]?.visibility).toBe(5980);
    expect(r[2][0]?.elevation).toBe(1940); // a hill station
    expect(r[2][1]).toBeNull(); // an hour the answer does not cover
    expect(classify(r[0][0])).toEqual([]); // a clear night
    expect(parseForecast(FIXTURE[0], [[at]])[0][0]?.temperature).toBe(10.2); // one place: an object, not a list
    expect(parseForecast({ error: true, reason: 'x' }, [[at]])).toEqual([[null]]);
  });
  it('asks for many places in one request, hourly, in IST', () => {
    const u = new URL(forecastUrl([{ lat: 26.45, lon: 80.35 }, { lat: 27.88, lon: 78.07 }], Date.UTC(2026, 11, 19, 22, 30), Date.UTC(2026, 11, 20, 1, 30)));
    expect(u.origin + u.pathname).toBe('https://api.open-meteo.com/v1/forecast');
    expect(u.searchParams.get('latitude')).toBe('26.4,27.9'); // 26.45 rounds to 26.4 in floating point; the cache grid is the same
    expect(u.searchParams.get('hourly')).toBe('visibility,precipitation,weather_code,temperature_2m,snowfall');
    expect(u.searchParams.get('timezone')).toBe('Asia/Kolkata');
    expect(u.searchParams.get('start_hour')).toBe('2026-12-20T04:00');
    expect(u.searchParams.get('end_hour')).toBe('2026-12-20T07:00');
  });
});

describe('cache and daily cap', () => {
  const now = Date.UTC(2026, 11, 20, 12, 0);
  const pts = (n: number) => samplePoints([leg('L1', '1', line(n, now + 2 * H, 130))], {}, now);
  it('a place and hour is fetched once an hour: trains on the same stretch share it', async () => {
    vis = (lat) => (lat > 27 ? 150 : 9000);
    const p = pts(3);
    const r1 = await readings(p, now);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]).searchParams.get('latitude')!.split(',')).toHaveLength(3); // one request, three places
    expect(r1!.map((r) => r?.visibility)).toEqual([9000, 150, 150]);
    expect(store.get(`WXC#${placeKey(p[1].lat, p[1].lon)}|H#${new Date(nearestHour(p[1].due)).toISOString().slice(0, 13)}`)?.r.visibility).toBe(150);
    expect(await readings(p, now + 59 * M)).toEqual(r1);
    expect(calls).toHaveLength(1);
    await readings(p, now + 61 * M);
    expect(calls).toHaveLength(2); // older than an hour: asked again
    expect(store.get('WEATHER|D#2026-12-20')?.n).toBe(6); // places counted against the day's cap
  });
  it('past the daily cap, or when Open-Meteo fails: null (the last forecast is kept)', async () => {
    process.env.WEATHER_DAILY_CAP = '2';
    expect(await readings(pts(3), now)).toBeNull();
    expect(calls).toHaveLength(0);
    process.env.WEATHER_DAILY_CAP = '100';
    failNext = true;
    expect(await readings(pts(3), now)).toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe('tick timing windows', () => {
  const dep = Date.UTC(2026, 11, 21, 0, 0);
  const legs = [leg('L1', '1', line(4, dep))];
  const after = (checkedAt: number) => ({ checkedAt, triedAt: checkedAt, legs: W.legsSig(legs) });
  it('first check within 24 h of departure, not before', () => {
    expect(weatherDue(undefined, legs, dep - 25 * H)).toBe(false);
    expect(weatherDue(undefined, legs, dep - 23 * H)).toBe(true);
    expect(weatherDue(after(dep - 23 * H), legs, dep - 5 * H)).toBe(false); // nothing between the first check and the last hour
  });
  it('again within the hour before departure, then every hour while running, and not after the trip', () => {
    expect(weatherDue(after(dep - 23 * H), legs, dep - 50 * M)).toBe(true);
    expect(weatherDue(after(dep - 50 * M), legs, dep - 10 * M)).toBe(false);
    expect(weatherDue(after(dep - 50 * M), legs, dep + 5 * M)).toBe(false); // 55 min since the last check
    expect(weatherDue(after(dep - 50 * M), legs, dep + 10 * M)).toBe(true); // an hour since
    expect(weatherDue(after(dep + 10 * M), legs, dep + 69 * M)).toBe(false);
    expect(weatherDue(after(dep + 10 * M), legs, dep + 70 * M)).toBe(true);
    expect(weatherDue(after(dep + 2 * H), legs, dep + 3 * H + 6 * H + 1)).toBe(false); // trip over
  });
  it('a failed try is retried after 10 minutes; other trains (split, merge) start again', () => {
    expect(weatherDue({ triedAt: dep - 23 * H, legs: W.legsSig(legs) }, legs, dep - 23 * H + 5 * M)).toBe(false);
    expect(weatherDue({ triedAt: dep - 23 * H, legs: W.legsSig(legs) }, legs, dep - 23 * H + 11 * M)).toBe(true);
    expect(weatherDue({ ...after(dep - 2 * H), legs: 'other' }, legs, dep - 90 * M)).toBe(true);
  });
  it('legs without known times are never checked; a failure inside never throws into the tick', async () => {
    const bad = [{ ...legs[0], schedDep: NaN, stops: undefined }];
    expect(weatherDue(undefined, bad, dep)).toBe(false);
    expect(weatherDue(undefined, [{ ...legs[0], schedDep: 0 }], dep)).toBe(false);
    expect(samplePoints([{ ...legs[0], stops: legs[0].stops!.map((s) => ({ ...s, arr: s.arr === undefined ? undefined : NaN })) }], {}, dep - H).map((p) => p.code)).toEqual(['S0']);
    // a broken stop list (not a list) throws inside the check: logged, nothing changed, nothing thrown
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t: any = { token: 'boomtrip', lang: 'en', alerts: [], legs: [{ ...legs[0], stops: {} }] };
    await expect(weatherStep(t, [], dep - H)).resolves.toEqual({ changed: false, sent: [] });
    expect(err.mock.calls[0][0]).toBe('weather');
    err.mockRestore();
  });
});

describe('alerts: once per change of forecast level', () => {
  it('the rule: a first none is no news; every change after is', () => {
    expect(weatherAlertDue(undefined, 'none')).toBe(false);
    expect(weatherAlertDue(undefined, 'watch')).toBe(true);
    expect(weatherAlertDue('watch', 'watch')).toBe(false);
    expect(weatherAlertDue('watch', 'warning')).toBe(true);
    expect(weatherAlertDue('warning', 'none')).toBe(true);
  });

  it('the tick checks a real trip 20 h ahead, stores the forecast, pushes once, and never for the same level again', async () => {
    const now0 = Date.UTC(2026, 11, 20, 8, 0);
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    const dep = now0 + 20 * H;
    const legs = [leg('L1', '12555', line(10, dep))];
    const token = 'wxtrip1234abcdef';
    store.set(`TRIP#${token}|META`, { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-WXTEST01', createdAt: now0, lang: 'en', legs, state: emptyState(), alerts: [], trackingFrom: dep - 2 * H, ver: 1 });
    store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: legs[0].schedArr + 6 * H });
    store.set(`TRIP#${token}|PUSH#a`, { pk: `TRIP#${token}`, sk: 'PUSH#a', sub: { endpoint: 'https://push.test/1' } });
    vis = (lat) => (lat > 27.3 ? 120 : 9000); // dense fog on the northern part of the line
    await tick();
    expect(calls).toHaveLength(1);
    let t = store.get(`TRIP#${token}|META`);
    expect(t.weather).toMatchObject({ level: 'warning', sentLevel: 'warning', seq: 1, checkedAt: now0 });
    expect(t.weather.items).toHaveLength(1); // one item per train and hazard: the earliest dense fog
    expect(t.weather.items[0]).toMatchObject({ legId: 'L1', kind: 'fog', level: 'warning', place: 'Station 3', code: 'S3' });
    expect(t.weather.items[0].text).toMatch(/^Dense fog forecast near Station 3 around \d{1,2} (AM|PM)\.$/);
    expect(t.state).toEqual(emptyState()); // the level arithmetic is untouched
    expect(pushes).toEqual([{ title: 'Weather warning', body: `${t.weather.items[0].text} A risk, not a certain delay.`, url: `/t/${token}?wx=1`, level: 'warning' }]);
    // next minutes: not due (first check done), nothing sent
    vi.setSystemTime(now0 + 2 * M); await tick();
    expect(calls).toHaveLength(1);
    // within the hour before departure: checked again (cached an hour ago is too old), same level: no alert
    vi.setSystemTime(dep - 40 * M); await tick();
    expect(calls).toHaveLength(2);
    expect(pushes).toHaveLength(1);
    // the fog clears: one "cleared" alert
    vis = () => 9000;
    vi.setSystemTime(dep + 30 * M); await tick();
    t = store.get(`TRIP#${token}|META`);
    expect(t.weather).toMatchObject({ level: 'none', items: [], sentLevel: 'none', seq: 2 });
    expect(pushes.map((p) => p.title)).toEqual(['Weather warning', 'Weather watch cleared']);
    // a run whose save was lost sees the same change again: the claim stops a second message
    t.weather.sentLevel = 'warning'; t.weather.seq = 1; t.weather.level = 'warning'; t.weather.items = [];
    t.weather.checkedAt = dep - 40 * M; t.weather.triedAt = dep - 40 * M;
    store.set(`TRIP#${token}|META`, t);
    vi.setSystemTime(dep + 31 * M); await tick();
    expect(pushes).toHaveLength(2);
    expect(store.get(`TRIP#${token}|META`).weather).toMatchObject({ sentLevel: 'none', seq: 2 });
  });

  it('a demo trip never calls Open-Meteo; its view carries a labelled sample', async () => {
    const now = Date.UTC(2026, 11, 20, 12, 0);
    const t: any = { token: 'demo', legs: demoTrip('demo', now - 120 * M).legs, demo: { t0: now - 120 * M, createdAt: now }, lang: 'en', alerts: [] };
    expect(await weatherStep(t, [], now)).toEqual({ changed: false, sent: [] });
    expect(calls).toHaveLength(0);
    const v = demoWeather(t.legs, t.demo.t0, now)!;
    expect(v).toMatchObject({ level: 'warning', sample: true, credit: WX_CREDIT });
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ legId: 'L1', kind: 'fog', level: 'warning', place: 'Kanpur Central' });
    expect(v.items[0].text).toMatch(/^Dense fog forecast near Kanpur Central around \d{1,2} (AM|PM)\. Trains on this stretch are often late in fog\.$/);
    expect(v.items[0].textHi).toContain('घने कोहरे');
    // gone an hour after the train is due at Kanpur (330 min + the replayed delay, 187 min by then)
    expect(demoWeather(t.legs, t.demo.t0, t.demo.t0 + 560 * M)).toBeDefined();
    expect(demoWeather(t.legs, t.demo.t0, t.demo.t0 + 600 * M)).toBeUndefined();
  });
});

describe('words and view', () => {
  it('hour in IST, English and Hindi', () => {
    const fourAm = Date.UTC(2026, 11, 19, 22, 30); // 04:00 IST
    expect(hourText(fourAm, 'en')).toBe('4 AM');
    expect(hourText(fourAm, 'hi')).toBe('सुबह 4 बजे');
    expect(hourText(fourAm - 2 * H, 'hi')).toBe('रात 2 बजे');
    expect(hourText(fourAm + 12 * H, 'en')).toBe('4 PM');
    expect(hourText(fourAm - 4 * H, 'en')).toBe('12 AM');
  });
  it('says the train has often run late only when the record supports it (3+ runs, 15+ min average)', () => {
    const hit = { kind: 'fog' as const, level: 'warning' as const };
    const at = Date.UTC(2026, 11, 19, 22, 30);
    expect(itemText(hit, 'Kanpur Central', at).text).toBe('Dense fog forecast near Kanpur Central around 4 AM.');
    expect(itemText(hit, 'Kanpur Central', at, { avgMin: 42.4, runs: 20 }).text).toBe('Dense fog forecast near Kanpur Central around 4 AM. This train has often run late lately (42 min on average over 20 runs).');
    expect(itemText(hit, 'Kanpur Central', at, { avgMin: 10, runs: 20 }).text).not.toMatch(/late lately/);
    expect(itemText(hit, 'Kanpur Central', at, { avgMin: 90, runs: 2 }).text).not.toMatch(/late lately/);
    expect(itemText({ kind: 'heat', level: 'watch', value: 45.6 }, 'Jhansi', at).text).toBe('Extreme heat (46 °C) forecast near Jhansi around 4 AM.');
    // RailKit's per-station averages: the hazard's own station when the record has it
    const rec = { avgMin: 20, runs: 85, stations: { CNB: 64, ETW: 5 } };
    expect(itemText(hit, 'Kanpur Central', at, rec, 'CNB').text).toBe('Dense fog forecast near Kanpur Central around 4 AM. This train has often been late here lately (64 min on average over 85 runs).');
    expect(itemText(hit, 'Etawah', at, rec, 'ETW').text).toBe('Dense fog forecast near Etawah around 4 AM.'); // 5 min there: no claim
    expect(itemText(hit, 'Tundla', at, rec, 'TDL').text).toMatch(/often run late lately \(20 min on average over 85 runs\)/);
    expect(itemText(hit, 'Kanpur Central', at).textHi).toBe('Kanpur Central के पास सुबह 4 बजे के आसपास घने कोहरे का अनुमान।');
  });
  it("uses the leg's RailKit history, else the train's own record (last 30 days)", async () => {
    const now0 = Date.UTC(2026, 11, 20, 8, 0);
    const dep = now0 + 10 * H;
    vis = () => 500;
    const a: any = { token: 'h1', lang: 'en', alerts: [], legs: [{ ...leg('L1', '11111', line(2, dep)), history: { runs: 60, avgDelayMin: 38, from: 'S0', to: 'S1' } }] };
    await weatherStep(a, [], now0);
    expect(a.weather.items[0].text).toMatch(/38 min on average over 60 runs/);
    for (const [d, m] of [['2026-12-18', 30], ['2026-12-15', 50], ['2026-12-10', 40], ['2026-10-01', 900]] as const)
      store.set(`RECORD#22222|${d}#S1`, { pk: 'RECORD#22222', sk: `${d}#S1`, delayMin: m, at: 'S1' });
    const b: any = { token: 'h2', lang: 'en', alerts: [], legs: [leg('L1', '22222', line(2, dep))] };
    await weatherStep(b, [], now0);
    expect(b.weather.items[0].text).toMatch(/40 min on average over 3 runs/); // the October run is too old
    const c: any = { token: 'h3', lang: 'en', alerts: [], legs: [leg('L1', '33333', line(2, dep))] };
    await weatherStep(c, [], now0);
    expect(c.weather.items[0].text).toBe(`Fog forecast near Station 0 around ${hourText(dep, 'en')}.`); // no data: no claim
  });
  it('one item per train and hazard (the worst, then the earliest), warnings first', () => {
    const t0 = Date.UTC(2026, 11, 20, 18, 0);
    const pts = samplePoints([leg('L1', '1', line(10, t0))], {}, t0 - H);
    const items = buildItems(pts, [{ visibility: 800 }, { visibility: 150 }, { visibility: 100 }, { temperature: 46 }]);
    expect(items.map((i) => `${i.kind}:${i.level}:${i.code}`)).toEqual(['fog:warning:S3', 'heat:watch:S9']);
  });
  it('the view: nothing before the first check, places an hour past left out, nothing for other trains', () => {
    const t0 = Date.UTC(2026, 11, 20, 18, 0);
    const legs = [leg('L1', '1', line(4, t0))];
    expect(weatherView({ legs }, t0)).toBeUndefined();
    const items = buildItems(samplePoints(legs, {}, t0 - H), [{ visibility: 100 }, { temperature: 45.5 }]);
    const t = { legs, weather: { level: 'warning' as const, items, checkedAt: t0 - H, legs: W.legsSig(legs) } };
    expect(weatherView(t, t0)).toEqual({ level: 'warning', items: items.map(({ code: _c, ...i }) => i), checkedAt: t0 - H, credit: 'Weather data by Open-Meteo.com' });
    expect(weatherView(t, t0 + 2 * H + M)?.items.map((i) => `${i.kind}:${i.level}`)).toEqual(['heat:watch']); // the dense-fog place is behind
    expect(weatherView(t, t0 + 2 * H + M)?.level).toBe('watch');
    expect(weatherView({ ...t, legs: [{ ...legs[0], schedDep: t0 + M }] }, t0)).toBeUndefined();
  });
});
