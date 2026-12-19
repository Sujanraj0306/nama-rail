import { describe, expect, it } from 'vitest';
import {
  canChange, changeRelation, defaultTransfer, directionsUrl, durText, estimateRoad, evaluateTrip, fareText, groupLegs, kmText, Leg, providerRoad,
  RoadTime, roadFares, roadMinutes, roundRoadMin, Stop, tick, emptyState, TRANSFER, transferPlan, Trip,
} from './index';
import rates from '../data/transfer-rates.json';

const M = 60_000;
const T0 = Date.UTC(2026, 11, 24, 17, 0); // 24 Dec 2026, 22:30 IST
// positions from packages/engine/data/stations.json
const POS: Record<string, { lat: number; lon: number; name: string }> = {
  MDU: { lat: 9.9199, lon: 78.1103, name: 'MADURAI JN' }, DG: { lat: 10.3538, lon: 77.9855, name: 'DINDIGUL JN' },
  CBE: { lat: 10.9976, lon: 76.9663, name: 'COIMBATORE JN' }, MTP: { lat: 11.2997, lon: 76.9345, name: 'Mettupalayam' },
  ONR: { lat: 11.3437, lon: 76.7913, name: 'Coonoor' }, UAM: { lat: 11.4046, lon: 76.6947, name: 'Udagamandalam' },
  MS: { lat: 13.0777, lon: 80.2602, name: 'Chennai Egmore' }, MAS: { lat: 13.0848, lon: 80.2749, name: 'MGR Chennai Central' },
  SBC: { lat: 12.9776, lon: 77.5681, name: 'KSR Bengaluru' },
};
const coords = (c: string) => POS[c];
const nameOf = (c: string) => POS[c]?.name;
/** The real OSRM answer for Coimbatore Jn -> Mettupalayam (backend/src/fixtures/osrm/cbe-mtp.json): 45.2 km, 2552 s. */
const OSRM_CBE_MTP: RoadTime = { km: 45.2, min: 42.5, source: 'osrm' };
const road = (known: Record<string, RoadTime>) => (a: string, b: string) => known[`${a}>${b}`];
const st = (code: string, arrMin?: number, depMin?: number): Stop => ({ code, name: POS[code].name, lat: POS[code].lat, lon: POS[code].lon, arr: arrMin === undefined ? undefined : T0 + arrMin * M, dep: depMin === undefined ? undefined : T0 + depMin * M });

/** Madurai 22:30 -> Coimbatore Jn (arrives at `arr`), then the Nilgiri train 56136 Mettupalayam 07:10 -> Udagamandalam 12:00. */
function ooty(arr: number): Trip {
  const a: Leg = { id: 'a', trainNo: '45001', trainName: 'Sample Express', from: 'MDU', to: 'CBE', schedDep: T0, schedArr: T0 + arr * M, stops: [st('MDU', undefined, 0), st('DG', 75, 77), st('CBE', arr)] };
  const b: Leg = { id: 'b', trainNo: '56136', trainName: 'Nilgiri Mountain Railway', from: 'MTP', to: 'UAM', schedDep: T0 + 520 * M, schedArr: T0 + 810 * M, stops: [st('MTP', undefined, 520), st('ONR', 690, 700), st('UAM', 810)] };
  return { id: 'ooty', legs: [a, b] };
}

describe('changes between two different stations by road', () => {
  it('rules live in one config file', () => {
    expect(TRANSFER).toMatchObject({ nearbyKm: rates.nearbyKm, stationBufferMin: rates.stationBufferMin, roadFactor: rates.roadFactor, avgSpeedKmh: rates.avgSpeedKmh });
    expect(TRANSFER.nearbyKm).toBe(60);
    expect(TRANSFER.stationBufferMin).toBe(20);
  });
  it('a nearby town (Coimbatore Jn -> Mettupalayam, 34 km in a straight line) is a change by road, not "different cities"', () => {
    expect(changeRelation('CBE', 'MTP', coords)).toBe('nearby');
    expect(canChange('CBE', 'MTP', coords)).toBe(true);
    // estimate: 33.8 km x 1.3 = 43.9 km at 35 km/h = 75 min, + 20 min for the stations
    expect(estimateRoad(33.8)).toEqual({ km: 43.9, min: 75, source: 'estimate' });
    expect(defaultTransfer('CBE', 'MTP', coords)).toBe(95);
    // the real road time when known: 51 min + 20
    expect(defaultTransfer('CBE', 'MTP', coords, road({ 'CBE>MTP': OSRM_CBE_MTP }))).toBe(71);
  });
  it('beyond the nearby limit it stays not possible', () => {
    expect(changeRelation('MDU', 'CBE', coords)).toBe('different'); // about 170 km
    expect(defaultTransfer('MDU', 'CBE', coords, road({ 'MDU>CBE': { km: 210, min: 240, source: 'osrm' } }))).toBeNull();
    expect(canChange('MS', 'SBC', coords)).toBe(false);
    expect(defaultTransfer('MS', 'SBC')).toBeNull(); // two listed cities, positions unknown
  });
  it('same city: the real road time when known, else the fixed cross-town time', () => {
    expect(defaultTransfer('MS', 'MAS', coords)).toBe(75);
    expect(defaultTransfer('MS', 'MAS', coords, road({ 'MS>MAS': { km: 2.6, min: 11, source: 'osrm' } }))).toBe(33);
    expect(defaultTransfer('CSMT', 'LTT')).toBe(120); // no positions, no road: as before
  });
  it('a road answer that is not usable, or only an estimate, is ignored', () => {
    expect(defaultTransfer('CBE', 'MTP', coords, road({ 'CBE>MTP': { km: NaN, min: 51, source: 'osrm' } }))).toBe(95);
    expect(defaultTransfer('CBE', 'MTP', coords, road({ 'CBE>MTP': { km: 45, min: 0, source: 'osrm' } }))).toBe(95);
    expect(defaultTransfer('CBE', 'MTP', coords, road({ 'CBE>MTP': { km: 45, min: 5, source: 'estimate' } }))).toBe(95);
  });
  it('transfer info: names, km, road minutes, fares and directions', () => {
    const p = transferPlan('CBE', 'MTP', coords, road({ 'CBE>MTP': OSRM_CBE_MTP }), nameOf);
    expect(p.relation).toBe('nearby');
    expect(p.info).toEqual({
      from: 'CBE', to: 'MTP', fromName: 'Coimbatore JN', toName: 'Mettupalayam', kind: 'nearby', km: 45.2, roadMin: 51, source: 'osrm',
      transferMin: 71, bufferMin: 20, cabFare: { low: 910, high: 1190 }, autoFare: { low: 700, high: 1030 }, busFare: { low: 25, high: 50 },
      directionsUrl: 'https://www.google.com/maps/dir/?api=1&origin=10.99760,76.96630&destination=11.29970,76.93450&travelmode=driving',
    });
    // same city, road unknown: the estimate is shown, the city's cross-town time is what the change allows
    const c = transferPlan('MS', 'MAS', coords, undefined, nameOf).info!;
    expect(c).toMatchObject({ kind: 'same-city', source: 'estimate', transferMin: 75, km: 2.3 });
    // same station: no road info
    expect(transferPlan('CBE', 'CBE', coords).info).toBeUndefined();
    expect(transferPlan('CBE', 'CBE', coords).min).toBe(30);
  });
});

describe('fare maths and text', () => {
  it('cab, auto and bus from distance x typical rates, rounded outwards, at least the minimum fare', () => {
    // 45.2 km: cab 100 + 18..24/km, auto 30 + 15..22/km, bus 0.6..1.0/km
    expect(roadFares(45.2)).toEqual({ cabFare: { low: 910, high: 1190 }, autoFare: { low: 700, high: 1030 }, busFare: { low: 25, high: 50 } });
    // 2 km across town: the minimum fares
    expect(roadFares(2)).toEqual({ cabFare: { low: 150, high: 150 }, autoFare: { low: 60, high: 75 }, busFare: { low: 10, high: 10 } });
    // autos rarely go beyond 50 km: no auto fare
    expect(roadFares(58).autoFare).toBeUndefined();
    expect(roadFares(NaN).cabFare).toEqual({ low: 150, high: 150 });
  });
  it('text', () => {
    expect(fareText({ low: 910, high: 1190 })).toBe('₹910–1,190');
    expect(fareText({ low: 150, high: 150 })).toBe('₹150');
    expect([4, 12, 51, 58, 71, 133].map(roundRoadMin)).toEqual([4, 12, 50, 60, 70, 135]);
    expect([0, 50, 60, 71].map(durText)).toEqual(['0 min', '50 min', '1 h', '1 h 11 min']);
    expect(kmText(45.2)).toBe('45 km');
    expect(kmText(2.34)).toBe('2.3 km');
    expect(directionsUrl({ lat: 1, lon: 2 }, { lat: 3.123456, lon: 4 })).toBe('https://www.google.com/maps/dir/?api=1&origin=1.00000,2.00000&destination=3.12346,4.00000&travelmode=driving');
  });
  it('a routing answer (metres, seconds) is kept as the provider gave it; the traffic factor is applied when a change is evaluated', () => {
    expect(providerRoad(45182.1, 2552.1, 'osrm')).toEqual(OSRM_CBE_MTP);
    expect(providerRoad(0, 100, 'osrm')).toBeUndefined();
    expect(providerRoad('x', 100, 'google')).toBeUndefined();
    expect(roadMinutes(OSRM_CBE_MTP)).toBe(51); // 42.5 x 1.2
    expect(roadMinutes({ km: 44, min: 75, source: 'estimate' })).toBe(75); // an estimate is final
  });
  it('a new providerTimeFactor applies at once to a road time already known (cached or stored on a trip)', () => {
    const was = TRANSFER.providerTimeFactor;
    try {
      TRANSFER.providerTimeFactor = 1.5;
      expect(transferPlan('CBE', 'MTP', coords, road({ 'CBE>MTP': OSRM_CBE_MTP })).info).toMatchObject({ roadMin: 64, transferMin: 84 });
    } finally { TRANSFER.providerTimeFactor = was; }
    expect(transferPlan('CBE', 'MTP', coords, road({ 'CBE>MTP': OSRM_CBE_MTP })).info).toMatchObject({ roadMin: 51, transferMin: 71 });
  });
});

describe('risk level for a change by road (Madurai -> Coimbatore Jn, then Mettupalayam -> Ooty)', () => {
  const opt = { coords, stationName: nameOf, road: road({ 'CBE>MTP': OSRM_CBE_MTP }) };
  it('fits comfortably: green, transfer info on the connection', () => {
    const c = evaluateTrip(ooty(365), [], T0 - 60 * M, opt).connections[0];
    expect(c).toMatchObject({ level: 'green', marginMin: 155 - 71 });
    expect(c.impossible).toBeUndefined();
    expect(c.transfer).toMatchObject({ from: 'CBE', to: 'MTP', source: 'osrm', transferMin: 71 });
  });
  it('tight when train 1 runs late, with the road in the reason', () => {
    const c = evaluateTrip(ooty(365), [{ trainNo: '45001', at: T0 + 200 * M, delayMin: 40, source: 'feed' }], T0 + 200 * M, opt).connections[0];
    expect(c.level).toBe('amber');
    expect(c.reason).toBe('Train 45001 is 40 min late. Mettupalayam is about 50 min by road from Coimbatore JN; with getting out and in at the stations allow 1 h 11 min, and you have 1 h 55 min.');
  });
  it('does not fit: Missed, with how long the road takes and how long there is', () => {
    const c = evaluateTrip(ooty(470), [], T0 - 60 * M, opt).connections[0];
    expect(c).toMatchObject({ level: 'red', marginMin: 50 - 71 });
    expect(c.impossible).toBeUndefined();
    expect(c.reason).toMatch(/Mettupalayam is about 50 min by road from Coimbatore JN; with getting out and in at the stations allow 1 h 11 min, and you have 50 min\.$/);
    expect(c.reason).not.toMatch(/different cities/);
  });
  it('road time unknown: the estimate, said so', () => {
    const c = evaluateTrip(ooty(410), [], T0 - 60 * M, { coords, stationName: nameOf }).connections[0];
    expect(c.marginMin).toBe(110 - 95);
    expect(c.level).toBe('orange');
    expect(c.transfer).toMatchObject({ source: 'estimate', roadMin: 75, transferMin: 95 });
    expect(c.reason).toMatch(/Mettupalayam is about 1 h 15 min by road from Coimbatore JN \(estimate\)/);
  });
  it('the legs own stop lists are enough (the phone offline): same answer', () => {
    const c = evaluateTrip(ooty(470), [], T0 - 60 * M, { road: opt.road }).connections[0];
    expect(c.level).toBe('red');
    expect(c.transfer?.transferMin).toBe(71);
  });
  it('alerts once when the change does not fit', () => {
    const r1 = tick(ooty(470), [], T0 - 60 * M, emptyState(), opt);
    expect(r1.alerts.map((a) => a.to)).toEqual(['red']);
    expect(tick(ooty(470), [], T0, r1.state, opt).alerts).toEqual([]);
  });
  it('tickets into Coimbatore and out of Mettupalayam are one trip', () => {
    const t = ooty(365);
    expect(groupLegs([t.legs[1], t.legs[0]], coords).map((g) => g.map((l) => l.id))).toEqual([['a', 'b']]);
  });
});
