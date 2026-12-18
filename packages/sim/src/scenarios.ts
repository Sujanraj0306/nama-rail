import { CrowdPoint, Leg, Observation, Stop, Trip } from '@nama/engine';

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
  };
}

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
];

/** About 60 min late by Kanpur, then the feed flips between 57 and 63 every reading. */
function jitteryFog(min: number): number {
  if (min < 120) return 0;
  if (min < 300) return Math.round((min - 120) / 3);
  return 60 + ((min / 5) % 2 ? 3 : -3);
}
