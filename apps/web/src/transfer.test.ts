import { describe, expect, it } from 'vitest';
import { transferPlan, type TransferInfo } from '@nama/engine';
import { tripsConnect } from './flow';
import { dict } from './i18n';
import { transferChip, transferText } from './transfer';

const POS: Record<string, { lat: number; lon: number }> = {
  CBE: { lat: 10.9976, lon: 76.9663 }, MTP: { lat: 11.2997, lon: 76.9345 }, MS: { lat: 13.0777, lon: 80.2602 }, MAS: { lat: 13.0848, lon: 80.2749 },
};
const NAMES: Record<string, string> = { CBE: 'COIMBATORE JN', MTP: 'Mettupalayam', MS: 'Chennai Egmore', MAS: 'MGR Chennai Central (Chennai Central)' };
const osrm = transferPlan('CBE', 'MTP', (c) => POS[c], () => ({ km: 45.2, min: 42.5, source: 'osrm' }), (c) => NAMES[c]).info!;

describe('transfer card text', () => {
  it('English: route, km and road time, allowance, approx. fares', () => {
    const x = transferText(osrm, dict('en'), 'en');
    expect(x.route).toBe('Coimbatore JN → Mettupalayam');
    expect(x.line).toBe('about 45 km · about 50 min by road');
    expect(x.estimate).toBe(false);
    expect(x.allow).toBe('We allow 1 h 11 min, with getting out and in at the stations.');
    expect(x.fares).toEqual([{ key: 'cab', label: 'Cab', text: '₹910–1,190' }, { key: 'auto', label: 'Auto', text: '₹700–1,030' }, { key: 'bus', label: 'Bus', text: '₹25–50' }]);
    expect(x.label).toBe('Change stations by road: Coimbatore JN → Mettupalayam. about 45 km · about 50 min by road. We allow 1 h 11 min, with getting out and in at the stations. Fares: Cab ₹910–1,190, Auto ₹700–1,030, Bus ₹25–50 (approx.).');
    expect(transferChip(osrm, dict('en'), 'en')).toBe('about 50 min by road');
  });
  it('Hindi', () => {
    const x = transferText(osrm, dict('hi'), 'hi');
    expect(x.line).toBe('लगभग 45 किमी · सड़क से लगभग 50 मिनट');
    expect(x.allow).toBe('एक स्टेशन से निकलने और दूसरे में पहुँचने समेत हम 1 घंटे 11 मिनट मानते हैं।');
    expect(x.fares.map((f) => f.label)).toEqual(['कैब', 'ऑटो', 'बस']);
    expect(transferChip(osrm, dict('hi'), 'hi')).toBe('सड़क से लगभग 50 मिनट');
  });
  it('an estimate says so; a change across one city keeps its cross-town time; no auto fare past 50 km', () => {
    const est = transferPlan('CBE', 'MTP', (c) => POS[c], undefined, (c) => NAMES[c]).info!;
    expect(transferText(est, dict('en'), 'en')).toMatchObject({ estimate: true, line: 'about 44 km · about 1 h 15 min by road' });
    expect(transferChip(est, dict('en'), 'en')).toBe('about 1 h 15 min by road (estimate)');
    const city = transferPlan('MS', 'MAS', (c) => POS[c], undefined, (c) => NAMES[c]).info!;
    const x = transferText(city, dict('en'), 'en');
    expect(x.route).toBe('Chennai Egmore → MGR Chennai Central');
    expect(x.allow).toBe('We allow 1 h 15 min to cross town.');
    expect(x.line).toBe('about 2.3 km by road'); // no straight-line minutes next to the 75 min allowed
    expect(transferChip(city, dict('en'), 'en')).toBe('1 h 15 min to cross town');
    expect(transferChip(city, dict('hi'), 'hi')).toBe('शहर पार करने के लिए 1 घंटे 15 मिनट');
    expect(transferText(city, dict('hi'), 'hi').line).toBe('सड़क से लगभग 2.3 किमी');
    // once the road time is known, the card and chip show it
    const known = transferPlan('MS', 'MAS', (c) => POS[c], () => ({ km: 3.4, min: 11, source: 'osrm' }), (c) => NAMES[c]).info!;
    expect(transferChip(known, dict('en'), 'en')).toBe('about 13 min by road');
    const far: TransferInfo = { ...osrm, km: 58, autoFare: undefined };
    expect(transferText(far, dict('en'), 'en').fares.map((f) => f.key)).toEqual(['cab', 'bus']);
  });
});

describe('join with the next trip: a nearby town by road', () => {
  const T0 = Date.UTC(2026, 11, 24, 17, 0), H = 3_600_000;
  const leg = (from: string, to: string, dep: number, arr: number) => ({ from, to, schedDep: dep, schedArr: arr, stops: [from, to].map((code) => ({ code, ...POS[code] })) });
  it('Coimbatore Jn, then a trip from Mettupalayam: can be joined', () => {
    expect(tripsConnect({ legs: [leg('MS', 'CBE', T0, T0 + 8 * H)] }, { legs: [leg('MTP', 'CBE', T0 + 10 * H, T0 + 11 * H)] })).toBe(true);
  });
});

describe('offline: the phone keeps the road time the server knew', () => {
  it('re-running the engine on the phone gives the same transfer, not the straight-line estimate', async () => {
    const { localEvaluate } = await import('./offline');
    const { evaluateTrip } = await import('@nama/engine');
    const T0 = Date.UTC(2026, 11, 24, 17, 0), M = 60_000;
    const st = (code: string, name: string, arr?: number, dep?: number) => ({ code, name, ...POS[code], arr, dep });
    const legs = [
      { id: 'L1', trainNo: '16609', from: 'MS', to: 'CBE', toName: 'COIMBATORE JN', schedDep: T0, schedArr: T0 + 450 * M, stops: [st('MS', 'Chennai Egmore', undefined, T0), st('CBE', 'COIMBATORE JN', T0 + 450 * M)] },
      { id: 'L2', trainNo: '56136', from: 'MTP', to: 'UAM', schedDep: T0 + 550 * M, schedArr: T0 + 840 * M, stops: [st('MTP', 'Mettupalayam', undefined, T0 + 550 * M), { code: 'UAM', name: 'Udagamandalam', lat: 11.4046, lon: 76.6947, arr: T0 + 840 * M }] },
    ];
    const road = () => ({ km: 45.2, min: 42.5, source: 'osrm' as const });
    const server = evaluateTrip({ id: 'x', legs }, [], T0 + 60 * M, { road });
    const view = { token: 'tok', code: 'NR-TEST', demo: false, speed: 1, now: T0 + 60 * M, lang: 'en' as const, level: server.level, connections: server.connections, alerts: [], legs };
    const r = localEvaluate(view, T0 + 70 * M, T0 + 60 * M, null);
    expect(r.result.connections[0].transfer).toMatchObject({ source: 'osrm', roadMin: 51, transferMin: 71 });
    expect(r.result.connections[0].marginMin).toBe(100 - 71);
  });
});
