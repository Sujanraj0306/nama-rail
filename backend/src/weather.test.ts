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
const { buildSummary, skyKind, classify, samplePoints, parseForecast, readings, weatherDue, weatherAlertDue, weatherDecision, weatherStep, weatherView, demoWeather, buildItems, hourText, itemText, latestDelays, placeKey, nearestHour, forecastUrl, recordRuns, WX_CREDIT } = W;
const { handler: tick } = await import('./handlers/tick');
const { emptyState } = await import('@nama/engine');
const { demoTrip } = await import('./demo');

const M = 60_000, H = 3_600_000;
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/openmeteo/forecast-cnb-aljn-shimla.json'), 'utf8'));

/** A fake Open-Meteo: every place in the URL gets hourly rows over start_hour..end_hour; `vis(lat, lon)` sets visibility. */
const calls: string[] = [];
let vis = (_lat: number, _lon: number) => 9000;
let failNext = false, failAll = false;
/** when set, Open-Meteo answers with this (the real saved answer) */
let answer: unknown = null;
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
  if (failNext || failAll) { failNext = false; return { ok: false, status: 502, json: async () => ({ error: true, reason: 'down' }) }; }
  return { ok: true, status: 200, json: async () => answer ?? fakeOpenMeteo(String(url)) };
}) as any;

/** Stops on a straight line north from Kanpur, 40 km apart, one an hour (0.36 degree of latitude is about 40 km). */
function line(n: number, t0: number, km = 40): Stop[] {
  return Array.from({ length: n }, (_, i) => ({ code: `S${i}`, name: `STATION ${i}`, lat: 26.45 + (i * km) / 111, lon: 80.35, arr: i ? t0 + i * H : undefined, dep: i === 0 ? t0 : i < n - 1 ? t0 + i * H + 2 * M : undefined }));
}
const leg = (id: string, trainNo: string, stops: Stop[], extra: Partial<Leg> = {}): Leg => ({ id, trainNo, from: stops[0].code, to: stops[stops.length - 1].code, schedDep: stops[0].dep!, schedArr: stops[stops.length - 1].arr!, stops, ...extra });

beforeEach(() => { store.clear(); calls.length = 0; pushes.length = 0; vis = () => 9000; failNext = false; failAll = false; answer = null; delete process.env.WEATHER_DAILY_CAP; });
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
  it('the hour nearest the due time is a whole IST hour: the reading used and the hour in the text agree', async () => {
    const four = 1797633000 * 1000; // 2026-12-19 04:00 IST
    expect(nearestHour(four)).toBe(four);
    expect(nearestHour(four + 50 * M)).toBe(four + H); // 04:50 -> 5 AM
    expect(nearestHour(four - 20 * M)).toBe(four); // 03:40 -> 4 AM
    expect(nearestHour(four + 29 * M)).toBe(four);
    // the real answer through readings(): Kanpur due 03:40 (04:00 row), Aligarh due 04:50 (05:00 row) and 04:00, Shimla 04:00
    answer = FIXTURE;
    const p = (code: string, lat: number, lon: number, due: number) => ({ legId: 'L1', trainNo: '1', code, name: code, lat, lon, due });
    const pts = [p('CNB', 26.45, 80.35, four - 20 * M), p('ALJN', 27.88, 78.07, four + 50 * M), p('ALJN', 27.88, 78.07, four), p('SML', 31.1, 77.17, four)];
    const got = (await readings(pts, four - 6 * H))!;
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]).searchParams.get('start_hour')).toBe('2026-12-17T04:00'); // 48 h before the first hour: rain totals (hazards.ts)
    expect(new URL(calls[0]).searchParams.get('end_hour')).toBe('2026-12-19T05:00');
    expect(got.map((r) => r?.temperature)).toEqual([10.2, 8.5, 8.9, 4.7]);
    expect(got[0]?.visibility).toBe(5480); // Kanpur's 04:00 row
    // the warning says the same hour as the reading it comes from
    const items = buildItems([pts[0], { ...pts[1], legId: 'L2' }], [{ visibility: 150 }, { visibility: 150 }]);
    expect(items.map((i) => [i.at, i.text])).toEqual([
      [four, 'Dense fog forecast near CNB around 4 AM.'],
      [four + H, 'Dense fog forecast near ALJN around 5 AM.'],
    ]);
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
    expect(weatherDue(after(dep + 2 * H), [{ ...legs[0], arrivedAt: dep + 3 * H } as Leg], dep + 3 * H + 30 * M)).toBe(false); // every train arrived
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
    expect(err.mock.calls.map((c) => c[0])).toContain('weather');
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
  it('a higher level at once; a lower one only on two checks in a row, and only while its places are still ahead', () => {
    const ahead = [{ legId: 'L1', code: 'CNB' }, { legId: 'L1', code: 'LKO' }];
    const w = { sentLevel: 'warning' as const, sentPlaces: ['L1|CNB'] };
    expect(weatherDecision({}, 'none', ahead)).toBe('none'); // a first check with nothing to say
    expect(weatherDecision({ sentLevel: 'watch' }, 'warning', ahead)).toBe('send');
    expect(weatherDecision(w, 'warning', ahead)).toBe('none');
    expect(weatherDecision(w, 'none', ahead)).toBe('wait'); // Kanpur still ahead: wait for the next check
    expect(weatherDecision({ ...w, downAt: 1 }, 'none', ahead)).toBe('send'); // confirmed: the forecast there changed
    expect(weatherDecision({ ...w, downAt: 1 }, 'watch', ahead)).toBe('send');
    expect(weatherDecision(w, 'none', [{ legId: 'L1', code: 'LKO' }])).toBe('quiet'); // Kanpur is behind the train
    expect(weatherDecision(w, 'none', [])).toBe('quiet'); // trip over
    expect(weatherDecision({ sentLevel: 'watch' }, 'none', ahead)).toBe('quiet'); // a state from before places were kept
  });

  it('the tick checks a real trip 20 h ahead, stores the forecast, pushes once, and never for the same level again', async () => {
    const now0 = Date.UTC(2026, 11, 20, 8, 30);
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    const dep = now0 + 20 * H;
    const legs = [leg('L1', '12555', line(10, dep))];
    const token = 'wxtrip1234abcdef';
    store.set(`TRIP#${token}|META`, { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-WXTEST01', createdAt: now0, lang: 'en', legs, state: emptyState(), alerts: [], trackingFrom: dep - 2 * H, ver: 1 });
    store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: legs[0].schedArr + 6 * H });
    store.set(`TRIP#${token}|PUSH#a`, { pk: `TRIP#${token}`, sk: 'PUSH#a', sub: { endpoint: 'https://push.test/1' } });
    vis = (lat) => (lat > 27.3 ? 120 : 9000); // dense fog on the northern part of the line
    await tick(); // dep is 10:00 IST, so Station 3 is due at 13:00 IST
    expect(calls).toHaveLength(1);
    let t = store.get(`TRIP#${token}|META`);
    expect(t.weather).toMatchObject({ level: 'warning', sentLevel: 'warning', sentPlaces: ['L1|S3', 'L1|S6', 'L1|S9'], seq: 1, checkedAt: now0 });
    expect(t.weather.items).toHaveLength(1); // one item per train and hazard: the earliest dense fog
    expect(t.weather.items[0]).toMatchObject({ legId: 'L1', kind: 'fog', level: 'warning', place: 'Station 3', code: 'S3' });
    expect(t.weather.items[0].text).toBe('Dense fog forecast near Station 3 around 1 PM.');
    expect(t.weather.items[0].at).toBe(dep + 3 * H);
    expect(t.state).toEqual(emptyState()); // the level arithmetic is untouched
    expect(pushes).toEqual([{ title: 'Weather warning', body: `${t.weather.items[0].text} A risk, not a certain delay.`, url: `/t/${token}?wx=1`, level: 'warning' }]);
    // next minutes: not due (first check done), nothing sent
    vi.setSystemTime(now0 + 2 * M); await tick();
    expect(calls).toHaveLength(1);
    // within the hour before departure: checked again (cached an hour ago is too old), same level: no alert
    vi.setSystemTime(dep - 40 * M); await tick();
    expect(calls).toHaveLength(2);
    expect(pushes).toHaveLength(1);
    // the fog clears while Station 3 is still ahead: confirmed by the next hourly check, then one "cleared" alert
    vis = () => 9000;
    vi.setSystemTime(dep + 30 * M); await tick();
    t = store.get(`TRIP#${token}|META`);
    expect(t.weather).toMatchObject({ level: 'none', items: [], sentLevel: 'warning', downAt: dep + 30 * M, seq: 1 });
    expect(pushes).toHaveLength(1);
    const pending = structuredClone(t);
    vi.setSystemTime(dep + 90 * M); await tick();
    t = store.get(`TRIP#${token}|META`);
    expect(t.weather).toMatchObject({ level: 'none', items: [], sentLevel: 'none', seq: 2 });
    expect(t.weather.downAt).toBeUndefined();
    expect(pushes.map((p) => p.title)).toEqual(['Weather warning', 'Weather watch cleared']);
    // a run whose save was lost sees the same change again: the claim stops a second message
    store.set(`TRIP#${token}|META`, { ...pending, ver: t.ver });
    vi.setSystemTime(dep + 91 * M); await tick();
    expect(pushes).toHaveLength(2);
    expect(store.get(`TRIP#${token}|META`).weather).toMatchObject({ sentLevel: 'none', seq: 2 });
  });

  it('a reading near a threshold never flip-flops: watch, none, watch is one alert', async () => {
    const now0 = Date.UTC(2026, 11, 20, 8, 30), dep = now0 + 10 * H;
    const t: any = { token: 'flip1234', lang: 'en', alerts: [], legs: [leg('L1', '1', line(4, dep))] };
    for (const [i, v] of [980, 1020, 990].entries()) {
      vis = () => v;
      await weatherStep(t, [], dep + i * H);
    }
    expect(t.weather).toMatchObject({ level: 'watch', sentLevel: 'watch', seq: 1 });
    expect(t.weather.downAt).toBeUndefined();
  });

  it('no "cleared" message when the fog place is only behind the train, or the trip is over', async () => {
    const dep = Date.UTC(2026, 11, 20, 16, 30); // 22:00 IST, arrives 01:00 IST
    const legs = [leg('L1', '12004', line(4, dep))];
    const mk = (): any => ({ token: 'quiet1234', lang: 'en', alerts: [], legs, weather: { level: 'warning', items: [], checkedAt: dep - H, triedAt: dep - H, legs: W.legsSig(legs), sentLevel: 'warning', sentPlaces: ['L1|S0'], seq: 1 } });
    // no live delay; 40 min after the scheduled arrival: nothing left ahead, no forecast fetched, no message
    const a = mk();
    expect(await weatherStep(a, [], dep + 3 * H + 40 * M)).toEqual({ changed: true, sent: [] });
    expect(a.weather).toMatchObject({ level: 'none', sentLevel: 'none', seq: 1 });
    expect(calls).toHaveLength(0);
    // mid-trip: S0 (the fog place) passed, the stations ahead are clear: quiet too
    const b = mk();
    expect(await weatherStep(b, [], dep + 2 * H)).toEqual({ changed: true, sent: [] });
    expect(b.weather).toMatchObject({ level: 'none', sentLevel: 'none', seq: 1 });
    expect(store.has(`SENT#quiet1234|WX#2#warning>none`)).toBe(false);
  });

  it('the tick checks the weather after every trip, and stops for the run when Open-Meteo is down', async () => {
    const now0 = Date.UTC(2026, 11, 20, 8, 30);
    vi.useFakeTimers({ now: now0, toFake: ['Date'] });
    for (const token of ['down1234abcdefgh', 'down5678abcdefgh']) {
      const legs = [leg('L1', '12555', line(4, now0 + 20 * H))];
      store.set(`TRIP#${token}|META`, { pk: `TRIP#${token}`, sk: 'META', token, code: 'NR-WXDOWN01', createdAt: now0, lang: 'en', legs, state: emptyState(), alerts: [], trackingFrom: now0 + 18 * H, ver: 1 });
      store.set(`ACTIVE|${token}`, { pk: 'ACTIVE', sk: token, end: legs[0].schedArr + 6 * H });
    }
    failAll = true;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await tick();
    log.mockRestore();
    expect(calls).toHaveLength(1); // the second trip waits for the next run
    expect(store.get('TRIP#down1234abcdefgh|META').weather).toMatchObject({ failed: true, triedAt: now0 });
    expect(store.get('TRIP#down5678abcdefgh|META').weather).toBeUndefined();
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
    // after that: no hazard left, only the labelled sample summary of the rest of the route
    const later = demoWeather(t.legs, t.demo.t0, t.demo.t0 + 600 * M)!;
    expect(later.items).toEqual([]);
    expect(later.summary).toMatchObject({ sample: true, affects: false });
    expect(later.summary!.line).toMatch(/along your route, \d+–\d+°C\. Weather is unlikely to affect your timing\.$/);
    expect(v.summary).toMatchObject({ sample: true, kind: 'fog', affects: true });
    expect(v.summary!.line).toMatch(/^Fog near Kanpur Central around \d{1,2} (AM|PM)\. Trains often run slower in fog/);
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
    store.set('RECORD#22222|2026-12-18#S0', { pk: 'RECORD#22222', sk: '2026-12-18#S0', delayMin: 10, at: 'S0' }); // same run, another stop
    const b: any = { token: 'h2', lang: 'en', alerts: [], legs: [leg('L1', '22222', line(2, dep))] };
    await weatherStep(b, [], now0);
    expect(b.weather.items[0].text).toMatch(/40 min on average over 3 runs/); // the October run is too old
    const c: any = { token: 'h3', lang: 'en', alerts: [], legs: [leg('L1', '33333', line(2, dep))] };
    await weatherStep(c, [], now0);
    expect(c.weather.items[0].text).toBe(`Fog forecast near Station 0 around ${hourText(dep, 'en')}.`); // no data: no claim
  });
  it('a train ridden to two stations on one day is one run, not two', () => {
    expect(recordRuns([{ sk: '2026-12-18#CNB', delayMin: 20 }, { sk: '2026-12-18#LKO', delayMin: 30 }, { sk: '2026-12-15#LKO', delayMin: 40 }])).toEqual({ avgMin: 35, runs: 2 });
    expect(recordRuns([])).toBeUndefined();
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

describe('a real trip with no hazard (12676 CBE to ED, legs from a PNR with only 2 stops)', () => {
  it('the tick pass checks it (its two stations) and the view says checked with level none: the app shows "No weather risk"', async () => {
    const dep = Date.parse('2026-12-19T15:20:00+05:30'), arr = Date.parse('2026-12-19T16:35:00+05:30');
    const legs: Leg[] = [{ id: 'L1', trainNo: '12676', from: 'CBE', to: 'ED', schedDep: dep, schedArr: arr }]; // no stops list
    const pts = samplePoints(legs, {}, dep - 2 * H);
    expect(pts.map((p) => p.code)).toEqual(['CBE', 'ED']); // the "2 places" in the live tick logs
    const t: any = { token: 'cbe12676abcdefgh', lang: 'en', alerts: [], legs };
    expect(await weatherStep(t, [], dep - 2 * H)).toEqual({ changed: true, sent: [] });
    expect(calls).toHaveLength(1);
    const v = weatherView(t, dep - 2 * H)!;
    expect(v).toMatchObject({ level: 'none', items: [], checkedAt: dep - 2 * H, credit: WX_CREDIT });
  });
});

describe('weather summary (one line along the route)', () => {
  const pt = (name: string, h: number) => ({ name, due: Date.UTC(2026, 11, 19, 11, 30) + h * H }); // 17:00 IST + h
  it('clear: the temperature range and "unlikely to affect your timing"', () => {
    const s = buildSummary([pt('Erode', 0), pt('Tiruppur', 1), pt('Coimbatore', 2)], [{ weatherCode: 0, temperature: 24.2 }, { weatherCode: 1, temperature: 27 }, { weatherCode: 0, temperature: 29.4 }])!;
    expect(s).toMatchObject({ kind: 'clear', affects: false, tempC: 27 });
    expect(s.line).toBe('Clear along your route, 24–29°C. Weather is unlikely to affect your timing.');
    expect(s.lineHi).toContain('असर की संभावना कम');
    expect(s.places.map((p) => [p.name, p.kind, p.tempC])).toEqual([['Erode', 'clear', 24], ['Tiruppur', 'clear', 27], ['Coimbatore', 'clear', 29]]);
  });
  it('mixed clear and cloudy: "Mostly cloudy"', () => {
    const s = buildSummary([pt('A', 0), pt('B', 1)], [{ weatherCode: 0, temperature: 20 }, { weatherCode: 3, temperature: 20 }])!;
    expect(s.line).toBe('Mostly cloudy along your route, 20°C. Weather is unlikely to affect your timing.');
  });
  it('light rain at one place: named with its hour, "could slow the train a little"', () => {
    const s = buildSummary([pt('Erode', 0), pt('Tiruppur', 0), pt('Coimbatore', 2)], [{ weatherCode: 1, temperature: 26 }, { weatherCode: 61, precipitation: 1.2, temperature: 25 }, { weatherCode: 2, temperature: 24 }])!;
    expect(s).toMatchObject({ kind: 'rain', affects: true });
    expect(s.line).toBe('Rain near Tiruppur around 5 PM. It could slow the train a little.');
    expect(s.lineHi).toContain('Tiruppur के पास');
  });
  it('heavy rain, fog and storm: risk wording, never a promised delay', () => {
    expect(buildSummary([pt('X', 0)], [{ weatherCode: 65, precipitation: 12, temperature: 22 }])!.line).toBe('Heavy rain near X around 5 PM. It could slow the train.');
    expect(buildSummary([pt('X', 0)], [{ weatherCode: 45, temperature: 8 }])!.kind).toBe('fog');
    expect(buildSummary([pt('X', 0)], [{ weatherCode: 95, temperature: 30 }])!.line).toBe('Thunderstorm near X around 5 PM. It could slow the train.');
    for (const s of [buildSummary([pt('X', 0)], [{ weatherCode: 95 }])!, buildSummary([pt('X', 0)], [{ visibility: 100 }])!]) expect(s.line).not.toMatch(/will be late|delayed by/i);
  });
  it('sky kinds from WMO codes; no reading: no summary', () => {
    expect(skyKind({ weatherCode: 0 })).toBe('clear');
    expect(skyKind({ weatherCode: 3 })).toBe('cloudy');
    expect(skyKind({ weatherCode: 2, visibility: 400 })).toBe('fog');
    expect(skyKind({ weatherCode: 73 })).toBe('snow');
    expect(skyKind({ weatherCode: 0, temperature: 46 })).toBe('heat');
    expect(skyKind(null)).toBeNull();
    expect(buildSummary([pt('X', 0)], [null])).toBeUndefined();
  });
  it('the view carries the summary of the last good check', () => {
    const legs = [{ id: 'L1', trainNo: '1', from: 'ED', to: 'CBE', schedDep: 1, schedArr: 2 }] as any;
    const summary = buildSummary([pt('Erode', 0)], [{ weatherCode: 0, temperature: 25 }])!;
    const v = weatherView({ legs, weather: { level: 'none', items: [], checkedAt: 5, legs: '1|ED|CBE|1', summary } }, 10)!;
    expect(v.summary).toEqual(summary);
  });
});
