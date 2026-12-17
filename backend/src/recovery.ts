import { ConnectionResult, Leg, Trip } from '@nama/engine';
import { fare, station, TrainOption, trainsBetween } from './rail';
import { summarise } from './llm';
import { get, put } from './db';

const M = 60_000;
export interface Hotel { name: string; lat: number; lon: number; distM: number; walkMin: number; kind: string; bookingUrl: string; mmtUrl: string }
export interface Recovery {
  at: string; atName: string; sample: boolean;
  onward: TrainOption[]; back: TrainOption[];
  todayRule: string; tatkal: string;
  stay: { retiringRoomUrl: string; hotels: Hotel[]; note: string };
  refund: { deadline?: number; linkedNeeded: boolean; steps: string[]; url: string };
  summary?: string;
}

const ymd = (t: number) => new Date(t + 5.5 * 3_600_000).toISOString().slice(0, 10);
const dmy = (t: number) => ymd(t).split('-').reverse().join('-');

function dist(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000, r = Math.PI / 180;
  const s = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Hotels within 1.2 km of a station from OpenStreetMap (free, no key). */
export async function hotelsNear(code: string, night: number): Promise<Hotel[]> {
  const s = station(code);
  if (!s) return [];
  const ck = await get<any>(`HOTELS#${code}`, ymd(night));
  if (ck?.hotels?.length) return ck.hotels;
  const q = `[out:json][timeout:8];(node(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];way(around:1200,${s.lat},${s.lon})[tourism~"hotel|guest_house|hostel"];);out center 25;`;
  try {
    const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NamaRail/0.1 (hackathon)' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    const j: any = await r.json();
    const ci = ymd(night), co = ymd(night + 86_400_000);
    const list: Hotel[] = (j.elements ?? [])
      .map((e: any) => ({ name: e.tags?.name, lat: e.lat ?? e.center?.lat, lon: e.lon ?? e.center?.lon, kind: e.tags?.tourism }))
      .filter((h: any) => h.name && h.lat)
      .map((h: any) => {
        const d = Math.round(dist(s, h));
        const qn = encodeURIComponent(`${h.name}, ${s.name}`);
        return { ...h, distM: d, walkMin: Math.max(2, Math.round(d / 75)), bookingUrl: `https://www.booking.com/searchresults.html?ss=${qn}&checkin=${ci}&checkout=${co}&group_adults=1`, mmtUrl: `https://www.makemytrip.com/hotels/hotel-listing/?checkin=${ci.replace(/-/g, '').slice(4)}${ci.slice(0, 4)}&checkout=${co.replace(/-/g, '').slice(4)}${co.slice(0, 4)}&searchText=${qn}` };
      })
      .sort((a: Hotel, b: Hotel) => a.distM - b.distM)
      .slice(0, 6);
    if (list.length) await put({ pk: `HOTELS#${code}`, sk: ymd(night), hotels: list, ttl: Math.floor(Date.now() / 1000) + 3 * 86400 });
    return list;
  } catch { return []; }
}

async function withFares(opts: TrainOption[], limit = 3): Promise<TrainOption[]> {
  const out = [...opts];
  await Promise.all(out.slice(0, limit).map(async (o) => { o.fares = await fare(o.trainNo, o.from, o.to); }));
  return out;
}

function sampleTrains(from: string, to: string, after: number): TrainOption[] {
  const mk = (h: number, dur: number, n: string, f: Record<string, number>): TrainOption => ({ trainNo: 'SAMPLE', trainName: n, from, to, dep: after + h * 60 * M, arr: after + (h + dur) * 60 * M, classes: Object.keys(f), fares: f, seats: { SL: 'Available', '3A': 'Few left' } });
  return [mk(1.5, 9.5, 'Sample Express', { SL: 395, '3A': 1065, '2A': 1520 }), mk(4, 11, 'Sample Mail (via Muzaffarpur)', { SL: 360, '3A': 990 }), mk(7.5, 13, 'Sample Passenger Express', { SL: 340, '3A': 940 })];
}

export async function buildRecovery(trip: Trip, c: ConnectionResult, sample: boolean): Promise<Recovery> {
  const a: Leg = trip.legs[c.index];
  const finalTo = trip.legs[trip.legs.length - 1].to;
  const home = trip.legs[0].from;
  const st = station(c.at);
  const day = c.expectedArr;
  let onward: TrainOption[] = [], back: TrainOption[] = [];
  if (sample) { onward = sampleTrains(c.at, finalTo, c.expectedArr); back = sampleTrains(c.at, home, c.expectedArr + 2 * 60 * M).slice(0, 2); }
  else {
    const [o, b] = await Promise.all([trainsBetween(c.at, finalTo, dmy(day)), trainsBetween(c.at, home, dmy(day))]);
    onward = await withFares(o.filter((t) => t.dep > c.expectedArr + 20 * M)); back = await withFares(b.filter((t) => t.dep > c.expectedArr + 20 * M), 2);
  }
  const hotels = await hotelsNear(c.at, day);
  const arrival = c.expectedArr;
  const rec: Recovery = {
    at: c.at, atName: st?.name ?? c.at, sample,
    onward, back,
    todayRule: 'Same-day seats are sold as Current Booking after the chart is prepared, until about 30 minutes before departure.',
    tatkal: 'Tatkal opens one day before the journey date (AC 10:00 AM, non-AC 11:00 AM). Set a reminder for tomorrow’s trains.',
    stay: { retiringRoomUrl: 'https://www.irctctourism.com/retiringroom', hotels, note: 'Retiring rooms are inside the station and need a confirmed or RAC PNR. Hotel list from OpenStreetMap; prices on the booking site.' },
    refund: { deadline: arrival + 3 * 60 * M, linkedNeeded: true, url: 'https://www.irctc.co.in/nget/txn/tdr', steps: ['Open IRCTC → My Transactions → File TDR', `Choose the ticket for train ${trip.legs[c.index + 1].trainNo}`, 'Reason: “Missing the connecting train due to late running of first train”'] },
  };
  rec.summary = await summarise(c, rec);
  void a;
  return rec;
}
