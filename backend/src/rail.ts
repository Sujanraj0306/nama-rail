/**
 * Train data providers. Indian Railways has no open official API, so live data comes from a
 * third-party API (RapidAPI "IRCTC API" style), with field names normalised here.
 * Every call fails soft: a provider error means "no data", never a crash.
 */
import stations from '../../packages/engine/data/stations.json';
import { Leg, Observation, Stop } from '@nama/engine';

const ALIAS: Record<string, string> = { PRYJ: 'ALD', PRRB: 'ALD' };
export function station(code: string): { code: string; lat: number; lon: number; name: string } | undefined {
  const s = (stations as unknown as Record<string, [number, number, string]>)[code] ?? (stations as any)[ALIAS[code]];
  return s ? { code, lat: s[0], lon: s[1], name: s[2] } : undefined;
}

export interface PnrInfo { pnr: string; trainNo: string; trainName?: string; from: string; to: string; date: string; schedDep?: number; schedArr?: number; cls?: string; status?: string; chartPrepared?: boolean }
export interface TrainOption { trainNo: string; trainName: string; from: string; to: string; dep: number; arr: number; classes: string[]; fares?: Record<string, number>; seats?: Record<string, string> }

const KEY = process.env.RAPIDAPI_KEY ?? '';
const HOST = process.env.RAPIDAPI_HOST ?? 'irctc1.p.rapidapi.com';
const timeoutMs = 8000;

async function rapid(path: string, params: Record<string, string>): Promise<any | null> {
  if (!KEY) return null;
  const url = `https://${HOST}${path}?${new URLSearchParams(params)}`;
  try {
    const r = await fetch(url, { headers: { 'x-rapidapi-key': KEY, 'x-rapidapi-host': HOST }, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { console.warn('rapid', path, r.status); return null; }
    const j = await r.json();
    return j?.data ?? j;
  } catch (e) { console.warn('rapid fail', path, String(e)); return null; }
}

/** "24-12-2026" + "22:30" in IST -> epoch ms */
export function istToEpoch(date: string, time: string): number {
  const [d, m, y] = date.includes('-') && date.split('-')[0].length === 4 ? date.split('-').reverse() : date.split(/[-/]/);
  const [hh, mm] = time.split(':').map(Number);
  return Date.UTC(Number(y), Number(m) - 1, Number(d), hh, mm) - 5.5 * 3_600_000;
}

const num = (x: any) => (x === undefined || x === null || x === '' ? undefined : Number(x));
const pick = (o: any, ...ks: string[]) => { for (const k of ks) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };

export async function pnrStatus(pnr: string): Promise<PnrInfo | null> {
  const d = await rapid('/api/v3/getPNRStatus', { pnrNumber: pnr });
  if (!d) return null;
  const trainNo = String(pick(d, 'TrainNo', 'trainNumber', 'train_number') ?? '');
  if (!trainNo) return null;
  const date = String(pick(d, 'Doj', 'dateOfJourney', 'doj') ?? '');
  return {
    pnr, trainNo, trainName: pick(d, 'TrainName', 'trainName'), from: pick(d, 'BoardingPoint', 'boardingPoint', 'From', 'from'), to: pick(d, 'ReservationUpto', 'reservationUpto', 'To', 'to'),
    date, cls: pick(d, 'Class', 'journeyClass'), chartPrepared: Boolean(pick(d, 'ChartPrepared', 'chartStatus')),
    status: pick(d?.PassengerStatus?.[0] ?? d?.passengerList?.[0], 'CurrentStatus', 'currentStatusDetails'),
  };
}

/** Schedule with stop times for a given journey date. */
export async function schedule(trainNo: string, date: string): Promise<{ stops: Stop[]; source: 'live' | 'railkit' } | null> {
  const d = await rapid('/api/v1/getTrainSchedule', { trainNo });
  const route: any[] = d?.route ?? d ?? [];
  if (!Array.isArray(route) || !route.length) return null;
  const startDay = istToEpoch(date, '00:00');
  const stops: Stop[] = [];
  for (const r of route) {
    const code = pick(r, 'station_code', 'stationCode'); const s = station(code);
    if (!s) continue;
    const day = Number(pick(r, 'day', 'dayCount') ?? 1) - 1;
    const arr = pick(r, 'sta', 'arrivalTime'), dep = pick(r, 'std', 'departureTime');
    const t = (hhmm?: string) => (hhmm && /\d\d:\d\d/.test(hhmm) ? startDay + day * 86_400_000 + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))) * 60_000 : undefined);
    stops.push({ code, name: s.name, lat: s.lat, lon: s.lon, arr: t(arr), dep: t(dep) });
  }
  return stops.length >= 2 ? { stops, source: 'railkit' } : null;
}

export async function liveStatus(trainNo: string, startDay = 0): Promise<Observation | null> {
  const d = await rapid('/api/v1/liveTrainStatus', { trainNo, startDay: String(startDay) });
  if (!d) return null;
  const delay = num(pick(d, 'delay', 'late_minutes', 'delayInMinutes'));
  if (delay === undefined) return null;
  return { trainNo, at: Date.now(), delayMin: delay, source: 'feed', cancelled: /cancel/i.test(String(pick(d, 'status', 'train_status_message') ?? '')) };
}

export async function trainsBetween(from: string, to: string, date: string): Promise<TrainOption[]> {
  const d = await rapid('/api/v3/trainBetweenStations', { fromStationCode: from, toStationCode: to, dateOfJourney: date.split('-').reverse().join('-') });
  const list: any[] = Array.isArray(d) ? d : [];
  return list.slice(0, 8).map((t) => ({
    trainNo: String(pick(t, 'train_number', 'trainNumber')), trainName: String(pick(t, 'train_name', 'trainName') ?? ''),
    from, to, dep: istToEpoch(date, String(pick(t, 'from_std', 'departureTime') ?? '00:00')),
    arr: istToEpoch(date, String(pick(t, 'to_sta', 'arrivalTime') ?? '00:00')) + Number(pick(t, 'to_day', 'arrivalDay') ?? 0) * 86_400_000,
    classes: (pick(t, 'class_type', 'classes') ?? []) as string[],
  }));
}

export async function fare(trainNo: string, from: string, to: string, _dateYmd?: string, _cls?: string): Promise<Record<string, number> | undefined> {
  const d = await rapid('/api/v2/getFare', { trainNo, fromStationCode: from, toStationCode: to });
  const rows: any[] = d?.general ?? d ?? [];
  if (!Array.isArray(rows)) return undefined;
  const out: Record<string, number> = {};
  for (const r of rows) { const c = pick(r, 'classType', 'class'); const f = num(pick(r, 'fare', 'totalFare')); if (c && f) out[c] = f; }
  return Object.keys(out).length ? out : undefined;
}

export async function seats(trainNo: string, from: string, to: string, date: string, cls: string): Promise<string | undefined> {
  const d = await rapid('/api/v1/checkSeatAvailability', { classType: cls, fromStationCode: from, toStationCode: to, quota: 'GN', trainNo, date: date.split('-').reverse().join('-') });
  const first = Array.isArray(d) ? d[0] : d;
  return pick(first, 'current_status', 'availablity_status', 'status');
}

export function legFromPnr(p: PnrInfo, id: string, stops?: Stop[] | null): Leg {
  const iFrom = stops?.findIndex((s) => s.code === p.from) ?? -1, iTo = stops?.findIndex((s) => s.code === p.to) ?? -1;
  const dep = iFrom >= 0 ? stops![iFrom].dep : p.schedDep, arr = iTo >= 0 ? stops![iTo].arr : p.schedArr;
  return { id, pnr: p.pnr, trainNo: p.trainNo, trainName: p.trainName, from: p.from, to: p.to, schedDep: dep ?? 0, schedArr: arr ?? 0, stops: iFrom >= 0 && iTo > iFrom ? stops!.slice(iFrom, iTo + 1) : undefined };
}
