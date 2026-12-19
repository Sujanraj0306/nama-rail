import { CrowdPoint, Leg, Observation, RoadTime, Stop, Trip } from '@nama/engine';

export const M = 60_000;
/** 24 Dec 2026, 22:30 IST */
export const T0 = Date.UTC(2026, 11, 24, 17, 0);

export const ROUTE_A: Stop[] = [
  { code: 'NDLS', name: 'New Delhi', lat: 28.643, lon: 77.219, dep: T0 },
  { code: 'ALJN', name: 'Aligarh', lat: 27.888, lon: 78.08, arr: T0 + 120 * M, dep: T0 + 122 * M },
  { code: 'CNB', name: 'Kanpur Central', lat: 26.454, lon: 80.351, arr: T0 + 330 * M, dep: T0 + 335 * M },
  { code: 'LKO', name: 'Lucknow', lat: 26.832, lon: 80.923, arr: T0 + 450 * M },
];

export const legA = (): Leg => ({ id: 'a', trainNo: '11111', trainName: 'Sample Express', from: 'NDLS', to: 'LKO', schedDep: T0, schedArr: T0 + 450 * M, stops: ROUTE_A });
export const legB = (from = 'LKO'): Leg => ({ id: 'b', trainNo: '22222', trainName: 'Sample Mail', from, to: 'DBG', schedDep: T0 + 600 * M, schedArr: T0 + 1060 * M });
export const twoLegs = (): Trip => ({ id: 'demo', legs: [legA(), legB()] });

/** Delay of train A over time (piecewise linear), the recorded "fog night". */
export function fogDelay(min: number): number {
  if (min < 120) return 0;
  if (min < 330) return Math.round(((min - 120) / 210) * 160); // loses 160 min between Aligarh and Kanpur
  return 160 + Math.round((min - 330) * 0.1);
}

export function feed(trainNo: string, fromMin: number, toMin: number, delay: (m: number) => number, every = 15, extra: Partial<Observation> = {}): Observation[] {
  const out: Observation[] = [];
  for (let m = fromMin; m <= toMin; m += every) out.push({ trainNo, at: T0 + m * M, delayMin: delay(m), source: 'feed', ...extra });
  return out;
}

/** A GPS point on route A at scheduled-equivalent minute `schedMin`. */
export function gpsAt(schedMin: number): { lat: number; lon: number } {
  const t = T0 + schedMin * M;
  for (let i = 0; i < ROUTE_A.length - 1; i++) {
    const a = ROUTE_A[i], b = ROUTE_A[i + 1];
    const ta = a.dep ?? a.arr!, tb = b.arr ?? b.dep!;
    if (t <= tb) {
      const f = Math.max(0, Math.min(1, (t - ta) / (tb - ta)));
      return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
    }
  }
  const z = ROUTE_A[ROUTE_A.length - 1];
  return { lat: z.lat, lon: z.lon };
}

export interface Scenario {
  id: number;
  name: string;
  trip: Trip;
  feed: Observation[]; // what the railway feed reports (server side)
  /** phone-side: minutes when the phone has no network [from, to) */
  offline?: [number, number][];
  /** phone GPS fixes: minute -> point */
  gps?: { min: number; lat: number; lon: number }[];
  crowd?: CrowdPoint[];
  startMin?: number; // when the trip was added
  endMin: number;
  /** road times the server knows for changes between two different stations ('CBE>MTP'), as OSRM would give them */
  road?: Record<string, RoadTime>;
  expect: {
    alerts?: string[]; // ordered "to" levels of server alerts
    final?: string;
    finalTransfer?: number;
    uncertainAt?: number;
    dependsOnPlanB?: boolean;
    noDuplicateOnReconnect?: boolean;
    gpsRejectedAt?: number;
    crowdSharers?: number;
    decideByBeforeArr?: boolean;
    whatsapp?: boolean;
    /** "your station is coming": ordered CODE:threshold alerts from the server, checked every minute */
    arrivals?: string[];
    /** the same on the phone: feed while online, GPS ETA while offline */
    phoneArrivals?: string[];
    /** each arrival alert fires within this many minutes of (actual arrival - threshold); alerts at the start minute excepted */
    arrivalWithinMin?: number;
    /** at least one phone arrival alert came from the GPS ETA while offline */
    arrivalFromGps?: boolean;
    /** the first connection is impossible (different cities): flagged, red, plain reason, finite numbers */
    impossible?: boolean;
    /** the first connection is a change by road: where its road time came from, and text its reason must contain */
    transferSource?: 'osrm' | 'google' | 'estimate';
    transferReason?: string;
  };
}

/** Stations used by the scenarios outside the north (coordinates from packages/engine/data/stations.json). */
const st = (code: string, name: string, lat: number, lon: number) => (arrMin?: number, depMin?: number): Stop =>
  ({ code, name, lat, lon, arr: arrMin === undefined ? undefined : T0 + arrMin * M, dep: depMin === undefined ? undefined : T0 + depMin * M });
const S = {
  MDU: st('MDU', 'Madurai Jn', 9.9199, 78.1103), DG: st('DG', 'Dindigul Jn', 10.3538, 77.9855), TPJ: st('TPJ', 'Tiruchirappalli Jn', 10.7941, 78.6854),
  VM: st('VM', 'Villupuram Jn', 11.943, 79.5001), CGL: st('CGL', 'Chengalpattu', 12.6929, 79.9815), TBM: st('TBM', 'Tambaram', 12.926, 80.1192),
  MAS: st('MAS', 'MGR Chennai Central', 13.0848, 80.2749), MS: st('MS', 'Chennai Egmore', 13.0777, 80.2602), KPD: st('KPD', 'Katpadi Jn', 12.9727, 79.1353),
  JTJ: st('JTJ', 'Jolarpettai', 12.5609, 78.5778), SBC: st('SBC', 'KSR Bengaluru', 12.9776, 77.5681), MYS: st('MYS', 'Mysuru Jn', 12.3189, 76.646),
  CSMT: st('CSMT', 'Mumbai CSMT', 18.9445, 72.8369), PNVL: st('PNVL', 'Panvel', 18.9909, 73.1218), ROHA: st('ROHA', 'Roha', 18.4465, 73.1236),
  RN: st('RN', 'Ratnagiri', 17.0028, 73.3569), KUDL: st('KUDL', 'Kudal', 16.0177, 73.6781), THVM: st('THVM', 'Thivim', 15.6296, 73.8761),
  KRMI: st('KRMI', 'Karmali', 15.4902, 73.9247), MAO: st('MAO', 'Madgaon Jn', 15.2679, 73.9707),
  GHY: st('GHY', 'Guwahati', 26.1826, 91.7519), NBQ: st('NBQ', 'New Bongaigaon', 26.4758, 90.5368), NOQ: st('NOQ', 'New Alipurduar', 26.4857, 89.5414),
  NJP: st('NJP', 'New Jalpaiguri', 26.683, 88.4434), KIR: st('KIR', 'Katihar Jn', 25.5489, 87.5664), MLDT: st('MLDT', 'Malda Town', 25.0157, 88.1303),
  BWN: st('BWN', 'Barddhaman Jn', 23.2497, 87.8703), HWH: st('HWH', 'Howrah Jn', 22.5841, 88.341),
  PLNI: st('PLNI', 'Palani', 10.4587, 77.5212), POY: st('POY', 'Pollachi Jn', 10.6531, 77.0013), PTJ: st('PTJ', 'Podanur Jn', 10.9654, 76.9901),
  CBE: st('CBE', 'Coimbatore Jn', 10.9976, 76.9663), MTP: st('MTP', 'Mettupalayam', 11.2997, 76.9345), ONR: st('ONR', 'Coonoor', 11.3437, 76.7913),
  UAM: st('UAM', 'Udagamandalam', 11.4046, 76.6947),
};
/** Coimbatore Jn -> Mettupalayam as OSRM gives it (backend/src/fixtures/osrm/cbe-mtp.json): 45.2 km, 42.5 min (51 min with providerTimeFactor). */
const OSRM_CBE_MTP: Record<string, RoadTime> = { 'CBE>MTP': { km: 45.2, min: 42.5, source: 'osrm' } };

const constant = (d: number) => () => d;

export const SCENARIOS: Scenario[] = [
  { id: 1, name: 'Both trains on time', trip: twoLegs(), feed: [...feed('11111', 0, 450, constant(0)), ...feed('22222', 400, 600, constant(0))], endMin: 450, expect: { alerts: [], final: 'green' } },
  { id: 2, name: 'Train 1 on time, loses time midway in fog', trip: twoLegs(), feed: [...feed('11111', 0, 450, fogDelay), ...feed('22222', 400, 600, constant(0))], endMin: 450, expect: { alerts: ['amber', 'orange', 'red'], final: 'red' } },
  { id: 3, name: 'Train 1 late, train 2 also late', trip: twoLegs(), feed: [...feed('11111', 0, 450, (m) => Math.min(fogDelay(m), 115)), ...feed('22222', 0, 600, (m) => (m < 330 ? 0 : 60))], endMin: 450, expect: { alerts: ['amber', 'orange', 'amber', 'green'], final: 'green' } },
  { id: 4, name: 'Delay recovers', trip: twoLegs(), feed: feed('11111', 0, 450, (m) => (m < 200 ? Math.round(m * 0.6) : Math.max(0, 120 - (m - 200)))), endMin: 450, expect: { final: 'green' } },
  { id: 5, name: 'Status feed silent for 50 minutes', trip: twoLegs(), feed: [...feed('11111', 0, 150, constant(0)), ...feed('11111', 210, 450, constant(0))], endMin: 450, expect: { uncertainAt: 200, alerts: [], final: 'green' } },
  {
    id: 6, name: 'Phone offline for 2 hours, then reconnects', trip: twoLegs(), feed: feed('11111', 0, 450, fogDelay), offline: [[180, 300]],
    gps: Array.from({ length: 9 }, (_, i) => { const min = 180 + i * 15; const g = gpsAt(min - fogDelay(min)); return { min, ...g }; }),
    endMin: 450, expect: { noDuplicateOnReconnect: true, final: 'red' },
  },
  { id: 7, name: 'GPS point jumps 40 km off route', trip: twoLegs(), feed: feed('11111', 0, 200, constant(0)), offline: [[200, 260]], gps: [{ min: 210, ...gpsAt(210) }, { min: 225, lat: gpsAt(225).lat + 0.4, lon: gpsAt(225).lon - 0.3 }], endMin: 260, expect: { gpsRejectedAt: 225 } },
  {
    id: 8, name: 'Four-train trip, second connection missed',
    trip: { id: 'four', legs: [legA(), legB(), { id: 'c', trainNo: '33333', from: 'DBG', to: 'SPJ', schedDep: T0 + 1150 * M, schedArr: T0 + 1260 * M }, { id: 'd', trainNo: '44444', from: 'SPJ', to: 'XYZ', schedDep: T0 + 1320 * M, schedArr: T0 + 1440 * M }] },
    feed: [...feed('11111', 0, 450, constant(0)), ...feed('22222', 600, 1060, (m) => (m < 700 ? 0 : 200))], endMin: 1000, expect: { dependsOnPlanB: true },
  },
  { id: 9, name: 'PNR added while already on the train', trip: twoLegs(), feed: feed('11111', 0, 450, fogDelay), startMin: 300, endMin: 450, expect: { alerts: ['red'], final: 'red' } },
  { id: 10, name: 'Train 2 leaves from another station in the same city', trip: { id: 'city', legs: [legA(), legB('LJN')] }, feed: feed('11111', 0, 450, constant(0)), endMin: 450, expect: { finalTransfer: 75 } },
  { id: 11, name: 'Train cancelled', trip: twoLegs(), feed: [...feed('11111', 0, 200, constant(0)), { trainNo: '22222', at: T0 + 210 * M, delayMin: 0, source: 'feed', cancelled: true }], endMin: 220, expect: { alerts: ['red'], final: 'red' } },
  { id: 12, name: 'Trip crosses midnight', trip: twoLegs(), feed: feed('11111', 0, 450, fogDelay), endMin: 450, expect: { decideByBeforeArr: true } },
  {
    id: 13, name: 'Shared position: three phones, one bad point', trip: twoLegs(), feed: [],
    crowd: [{ device: 'p1', ...gpsAt(200), at: T0 + 199 * M }, { device: 'p2', ...gpsAt(202), at: T0 + 199 * M }, { device: 'p3', lat: 30.5, lon: 75, at: T0 + 199 * M }],
    endMin: 200, expect: { crowdSharers: 2 },
  },
  { id: 14, name: 'WhatsApp: status reply has no personal details', trip: { id: 'wa', legs: [{ ...legA(), pnr: '2412345691' }, legB()] }, feed: feed('11111', 0, 300, fogDelay), endMin: 300, expect: { whatsapp: true } },
  // ---- "Your station is coming" (arrival alerts about 20 and 10 minutes before each get-down station)
  {
    id: 15, name: 'Arrival: on-time trip, 20 and 10 min alerts at Lucknow and Darbhanga', trip: twoLegs(),
    feed: [...feed('11111', 0, 450, constant(0), 5), ...feed('22222', 400, 1060, constant(0), 5)], endMin: 1070,
    expect: { arrivals: ['LKO:20', 'LKO:10', 'DBG:20', 'DBG:10'], arrivalWithinMin: 1, final: 'green' },
  },
  {
    id: 16, name: 'Arrival: fog delay and a jittery feed, alerts follow the new ETA once each', trip: twoLegs(),
    feed: [...feed('11111', 0, 600, jitteryFog, 5), ...feed('22222', 400, 1060, constant(0), 5)], endMin: 1070,
    expect: { arrivals: ['LKO:20', 'LKO:10', 'DBG:20', 'DBG:10'], arrivalWithinMin: 4 },
  },
  {
    id: 17, name: 'Arrival: change at Lucknow missed, Lucknow alerts at the late ETA, none for Darbhanga', trip: twoLegs(),
    feed: feed('11111', 0, 700, fogDelay, 5), endMin: 1080, expect: { arrivals: ['LKO:20', 'LKO:10'], arrivalWithinMin: 3, final: 'red' },
  },
  {
    id: 18, name: 'Arrival: phone offline near Lucknow uses its GPS for the ETA, no duplicate after reconnect', trip: twoLegs(),
    feed: feed('11111', 0, 700, fogDelay, 5), offline: [[560, 625]],
    gps: Array.from({ length: 13 }, (_, i) => { const min = 560 + i * 5; return { min, ...gpsAt(min - fogDelay(min)) }; }),
    endMin: 700, expect: { arrivals: ['LKO:20', 'LKO:10'], phoneArrivals: ['LKO:20', 'LKO:10'], arrivalWithinMin: 4, arrivalFromGps: true },
  },
  {
    id: 19, name: 'Arrival: tracking starts 7 min before Lucknow, only the 10 min alert there', trip: twoLegs(),
    feed: [...feed('11111', 0, 450, constant(0), 5), ...feed('22222', 400, 1060, constant(0), 5)], startMin: 443, endMin: 1070,
    expect: { arrivals: ['LKO:10', 'DBG:20', 'DBG:10'], arrivalWithinMin: 1 },
  },
  // ---- All India: routes outside the north (stations and coordinates from the bundled station list; sample trains)
  {
    id: 20, name: 'South: Madurai -> Chennai Central -> Bengaluru, fog after Villupuram, change at Chennai missed', trip: southTrip(),
    feed: [...feed('41001', 0, 700, southFog, 5), ...feed('41002', 560, 700, constant(0))], endMin: 700,
    expect: { alerts: ['amber', 'orange', 'red'], final: 'red', finalTransfer: 30, decideByBeforeArr: true },
  },
  {
    id: 21, name: 'West: Mumbai CSMT -> Madgaon (Konkan) on time, arrival alerts at Madgaon', trip: { id: 'konkan', legs: [konkanLeg()] },
    feed: feed('42001', 0, 700, constant(0), 5), endMin: 700,
    expect: { alerts: [], final: 'green', arrivals: ['MAO:20', 'MAO:10'], arrivalWithinMin: 1 },
  },
  {
    id: 22, name: 'North-east: Guwahati -> New Jalpaiguri -> Howrah, tight 50 min change, train 2 also late eases it', trip: northEastTrip(),
    feed: [...feed('43001', 0, 480, (m) => (m < 300 ? 0 : 10)), ...feed('43002', 360, 540, (m) => (m < 420 ? 0 : 15))], endMin: 480,
    expect: { alerts: ['amber', 'orange', 'amber'], final: 'amber', finalTransfer: 30 },
  },
  {
    id: 23, name: 'Chennai Egmore -> Chennai Central: change across town needs 75 min, train 1 runs 40 min late', trip: chennaiCrossTown(),
    feed: feed('44001', 0, 450, constant(40)), endMin: 450,
    expect: { alerts: ['amber'], final: 'amber', finalTransfer: 75 },
  },
  {
    id: 24, name: 'Tickets that do not connect: Chennai Egmore, then a train from KSR Bengaluru', trip: { id: 'apart', legs: [chennaiCrossTown().legs[0], { ...chennaiCrossTown().legs[1], from: 'SBC', to: 'MYS', stops: [S.SBC(615), S.MYS(760)] }] },
    feed: feed('44001', 0, 450, constant(0)), endMin: 450,
    expect: { alerts: ['red'], final: 'red', impossible: true },
  },
  // ---- A change between two different stations by road: Coimbatore Jn -> Mettupalayam (45 km) for the Ooty train
  {
    id: 25, name: 'Ooty: Madurai -> Coimbatore Jn 04:35, by road to Mettupalayam (51 min + 20), Nilgiri train 07:10: fits comfortably', trip: ootyTrip(365),
    feed: [...feed('45001', 0, 365, constant(0), 5), ...feed('56136', 300, 520, constant(0))], road: OSRM_CBE_MTP, endMin: 365,
    expect: { alerts: [], final: 'green', finalTransfer: 71, transferSource: 'osrm' },
  },
  {
    id: 26, name: 'Ooty: the night train leaves Madurai 45 min late, the road change gets tight', trip: ootyTrip(365),
    feed: [...feed('45001', 0, 410, constant(45), 5), ...feed('56136', 300, 520, constant(0))], road: OSRM_CBE_MTP, endMin: 400,
    expect: { alerts: ['amber'], final: 'amber', finalTransfer: 71, transferSource: 'osrm', transferReason: 'Mettupalayam is about 50 min by road from Coimbatore Jn; with getting out and in at the stations allow 1 h 11 min, and you have 1 h 50 min.' },
  },
  {
    id: 27, name: 'Ooty: arriving Coimbatore Jn 06:20 leaves 50 min, the road needs 1 h 11 min: Missed, with the reason', trip: ootyTrip(470),
    feed: feed('45001', 0, 470, constant(0), 5), road: OSRM_CBE_MTP, endMin: 470,
    expect: { alerts: ['red'], final: 'red', finalTransfer: 71, impossible: false, transferSource: 'osrm', transferReason: 'Mettupalayam is about 50 min by road from Coimbatore Jn; with getting out and in at the stations allow 1 h 11 min, and you have 50 min.' },
  },
  {
    id: 28, name: 'Ooty: road time not known yet, the estimate (44 km at 35 km/h) leaves 15 min: At risk, said to be an estimate', trip: ootyTrip(410),
    feed: feed('45001', 0, 410, constant(0), 5), endMin: 400,
    expect: { alerts: ['orange'], final: 'orange', finalTransfer: 95, transferSource: 'estimate', transferReason: 'Mettupalayam is about 1 h 15 min by road from Coimbatore Jn (estimate)' },
  },
];

/**
 * Madurai 22:30 -> Coimbatore Jn (arrives `arr` minutes later; sample night train), then the Nilgiri Mountain Railway
 * 56136 Mettupalayam 07:10 -> Udagamandalam 12:00 (its real times). The change is 45 km by road.
 */
function ootyTrip(arr: number): Trip {
  const a: Leg = { id: 'a', trainNo: '45001', trainName: 'Sample Express (Madurai -> Coimbatore)', from: 'MDU', to: 'CBE', schedDep: T0, schedArr: T0 + arr * M,
    stops: [S.MDU(undefined, 0), S.DG(75, 77), S.PLNI(150, 152), S.POY(250, 255), S.PTJ(arr - 15, arr - 13), S.CBE(arr)] };
  const b: Leg = { id: 'b', trainNo: '56136', trainName: 'Nilgiri Mountain Railway (Mettupalayam -> Ooty)', from: 'MTP', to: 'UAM', schedDep: T0 + 520 * M, schedArr: T0 + 810 * M,
    stops: [S.MTP(undefined, 520), S.ONR(700, 710), S.UAM(810)] };
  return { id: 'ooty', legs: [a, b] };
}

/** Madurai 22:45 -> Chennai Central 07:55 (2 h to change, big station: 30 min), then Chennai Central 09:55 -> KSR Bengaluru. */
function southTrip(): Trip {
  const a: Leg = { id: 'a', trainNo: '41001', trainName: 'Sample Express (Madurai -> Chennai)', from: 'MDU', to: 'MAS', schedDep: T0 + 15 * M, schedArr: T0 + 565 * M,
    stops: [S.MDU(undefined, 15), S.DG(90, 92), S.TPJ(180, 185), S.VM(345, 347), S.CGL(450, 452), S.TBM(480, 482), S.MAS(565)] };
  const b: Leg = { id: 'b', trainNo: '41002', trainName: 'Sample Shatabdi (Chennai -> Bengaluru)', from: 'MAS', to: 'SBC', schedDep: T0 + 685 * M, schedArr: T0 + 960 * M,
    stops: [S.MAS(undefined, 685), S.KPD(775, 777), S.JTJ(850, 852), S.SBC(960)] };
  return { id: 'south', legs: [a, b] };
}
/** On time to Villupuram, then fog: 150 min late by Chennai. */
function southFog(min: number): number {
  if (min < 345) return 0;
  if (min < 555) return Math.round(((min - 345) / 210) * 150);
  return 150 + Math.round((min - 555) * 0.1);
}

/** Mumbai CSMT 23:02 -> Madgaon 09:42 along the Konkan line. */
function konkanLeg(): Leg {
  return { id: 'k', trainNo: '42001', trainName: 'Sample Konkan Express', from: 'CSMT', to: 'MAO', schedDep: T0 + 32 * M, schedArr: T0 + 672 * M,
    stops: [S.CSMT(undefined, 32), S.PNVL(95, 100), S.ROHA(185, 187), S.RN(400, 405), S.KUDL(540, 542), S.THVM(600, 602), S.KRMI(630, 632), S.MAO(672)] };
}

/** Guwahati 22:30 -> New Jalpaiguri 06:30, then New Jalpaiguri 07:20 -> Howrah: 50 min to change at a big station (30 min). */
function northEastTrip(): Trip {
  const a: Leg = { id: 'a', trainNo: '43001', trainName: 'Sample Express (Guwahati -> NJP)', from: 'GHY', to: 'NJP', schedDep: T0, schedArr: T0 + 480 * M,
    stops: [S.GHY(undefined, 0), S.NBQ(150, 155), S.NOQ(300, 305), S.NJP(480)] };
  const b: Leg = { id: 'b', trainNo: '43002', trainName: 'Sample Mail (NJP -> Howrah)', from: 'NJP', to: 'HWH', schedDep: T0 + 530 * M, schedArr: T0 + 1130 * M,
    stops: [S.NJP(undefined, 530), S.KIR(700, 710), S.MLDT(780, 790), S.BWN(1040, 1045), S.HWH(1130)] };
  return { id: 'ne', legs: [a, b] };
}

/** Madurai 22:30 -> Chennai Egmore 06:00, then Chennai Central 08:45 -> KSR Bengaluru: 165 min, 75 of them to cross town. */
function chennaiCrossTown(): Trip {
  const a: Leg = { id: 'a', trainNo: '44001', trainName: 'Sample Express (Madurai -> Chennai Egmore)', from: 'MDU', to: 'MS', schedDep: T0, schedArr: T0 + 450 * M,
    stops: [S.MDU(undefined, 0), S.TPJ(150, 155), S.VM(300, 302), S.TBM(410, 412), S.MS(450)] };
  const b: Leg = { id: 'b', trainNo: '44002', trainName: 'Sample Express (Chennai Central -> Bengaluru)', from: 'MAS', to: 'SBC', schedDep: T0 + 615 * M, schedArr: T0 + 900 * M,
    stops: [S.MAS(undefined, 615), S.KPD(705, 707), S.SBC(900)] };
  return { id: 'chennai', legs: [a, b] };
}

/** About 60 min late by Kanpur, then the feed flips between 57 and 63 every reading. */
function jitteryFog(min: number): number {
  if (min < 120) return 0;
  if (min < 300) return Math.round((min - 120) / 3);
  return 60 + ((min / 5) % 2 ? 3 : -3);
}
