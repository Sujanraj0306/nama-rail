import type { RoadLookup, TransferInfo } from './transfer';

export type Level = 'green' | 'amber' | 'orange' | 'red';
export const LEVELS: Level[] = ['green', 'amber', 'orange', 'red'];
export const rank = (l: Level) => LEVELS.indexOf(l);
export const worst = (a: Level, b: Level): Level => (rank(a) >= rank(b) ? a : b);

export type Source = 'feed' | 'crowd' | 'gps' | 'estimate';

export interface Stop {
  code: string;
  name: string;
  lat: number;
  lon: number;
  /** scheduled arrival / departure, epoch ms (undefined at origin / terminus) */
  arr?: number;
  dep?: number;
  /** the platform the timetable gives for this stop (RailKit train info), when it gives one; never guessed */
  platform?: string;
}

export interface Leg {
  id: string;
  pnr?: string;
  trainNo: string;
  trainName?: string;
  from: string; // station code where passenger boards
  to: string; // station code where passenger alights
  schedDep: number; // epoch ms at `from`
  schedArr: number; // epoch ms at `to`
  stops?: Stop[]; // full route if known, used for GPS/offline
  cancelled?: boolean;
}

export interface Trip {
  id: string;
  legs: Leg[]; // ordered
}

/** One reading of a train's delay. */
export interface Observation {
  trainNo: string;
  at: number; // when the reading was taken (epoch ms)
  delayMin: number; // delay in minutes (>=0 late, <0 early)
  source: Source;
  cancelled?: boolean;
  /** 0..1 progress along route, if known */
  progress?: number;
  /** passenger has physically arrived at `to` (actual arrival time) */
  arrivedAt?: number;
  /** train has actually departed `from` (actual departure time) */
  departedAt?: number;
  /** last halt the train has reached (live feed) */
  lastStn?: string;
  /** platforms the live feed gives for the passenger's stations (code -> platform) */
  platforms?: Record<string, string>;
}

export interface Options {
  /** minutes needed to change trains at a station; null = the change is impossible (different cities) */
  transferMin?: (station: string, nextFrom: string) => number | null;
  /** station positions for the same-city test (default: the legs' own stop lists) */
  coords?: (code: string) => { lat: number; lon: number } | undefined;
  /** road times known for a change between two different stations (else an estimate from the straight line) */
  road?: RoadLookup;
  /** station names for reasons (default: the legs' own stop lists, then the code) */
  stationName?: (code: string) => string | undefined;
  staleAfterMin?: number; // default 45
  maxGrowthPerHour?: number; // cap on delay growth projection, default 45 min/h
}

export interface ConnectionResult {
  index: number; // connection between legs[index] and legs[index+1]
  at: string; // station code
  level: Level;
  marginMin: number;
  expectedArr: number;
  expectedDep: number;
  projectedDelayMin: number;
  nextDelayMin: number;
  uncertain: boolean;
  dataAgeMin: number;
  reason: string;
  decideBy?: number;
  dependsOnPlanB: boolean;
  /** level used for alerts (excludes the uncertainty bump) */
  alertLevel: Level;
  /** train 1 ends in a different city from where train 2 starts: this change cannot be made (level red) */
  impossible?: boolean;
  /** the change is between two different stations by road (same city or a nearby town): what the margin allowed for */
  transfer?: TransferInfo;
}
