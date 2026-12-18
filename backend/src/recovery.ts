import { ConnectionResult, defaultTransfer, Trip } from '@nama/engine';
import { availability, fare, istYmd, station, stationAsync, TrainOption, trainsBetweenResult, TripLeg, within } from './rail';
import { summarise } from './llm';
import { get, put } from './db';

const M = 60_000, DAY = 86_400_000;
export interface Hotel { name: string; lat: number; lon: number; distM: number; walkMin: number; kind: string; bookingUrl: string; mmtUrl: string }
export interface Recovery {
  at: string; atName: string; sample: boolean;
  onward: TrainOption[]; back: TrainOption[];
  /** when the train list was fetched; note says when nothing is available or the source is down (noteCode: the same, for the app's language) */
  checkedAt: number; note?: string; noteCode?: 'liveDown' | 'noDirect' | 'partly';
  todayRule: string; tatkal: string;
  stay: { retiringRoomUrl: string; hotels: Hotel[]; hotelsPending: boolean; night: number; note: string };
  /** trainNo: the train the refund is for (the steps name it; the app words them in Hindi from it) */
  refund: { deadline?: number; linkedNeeded: boolean; steps: string[]; url: string; trainNo?: string };
  summary?: string;
}

export function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371000, r = Math.PI / 180;
  const s = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export type RawHotel = { name: string; lat: number; lon: number; kind: string; distM: number; walkMin: number };

/**
 * Hotels within 1.2 km of a station from OpenStreetMap. The lookup can take 30 s, longer than an API request may run,
 * so requests only read the cache and queue the station; the hotels function (handlers/hotels.ts) does the fetching.
 */
export async function hotelsCached(code: string, night: number): Promise<Hotel[] | undefined> {
  const ck = await get<{ hotels: RawHotel[] }>(`HOTELS#${code}`, 'LIST');
  const s = await stationAsync(code);
  if (!ck || !s) return s ? undefined : [];
  const ci = istYmd(night), co = istYmd(night + DAY);
  return ck.hotels.map((h) => {
    const qn = encodeURIComponent(`${h.name}, ${s.name}`);
    return { ...h, bookingUrl: `https://www.booking.com/searchresults.html?ss=${qn}&checkin=${ci}&checkout=${co}&group_adults=1`, mmtUrl: `https://www.makemytrip.com/hotels/hotel-listing/?checkin=${ci.replace(/-/g, '').slice(4)}${ci.slice(0, 4)}&checkout=${co.replace(/-/g, '').slice(4)}${co.slice(0, 4)}&searchText=${qn}` };
  });
}

/** Ask the hotels function to look up hotels for this station, unless we already have them. */
export async function queueHotels(code: string) {
  if (!(await stationAsync(code)) || (await get(`HOTELS#${code}`, 'LIST'))) return;
  await put({ pk: 'HOTELQ', sk: code, ttl: Math.floor(Date.now() / 1000) + 86400 });
}

/** Demo only, labelled: the demo trains do not exist, so neither do their onward trains. */
function sampleTrains(from: string, to: string, after: number): TrainOption[] {
  const mk = (h: number, dur: number, n: string, f: Record<string, number>): TrainOption => ({ trainNo: 'SAMPLE', trainName: n, from, to, dep: after + h * 60 * M, arr: after + (h + dur) * 60 * M, durationMin: dur * 60, runsOnDate: true, classes: Object.keys(f), fares: f, seats: { SL: 'Available', '3A': 'Few left' } });
  return [mk(1.5, 9.5, 'Sample Express', { SL: 395, '3A': 1065, '2A': 1520 }), mk(4, 11, 'Sample Mail (via Muzaffarpur)', { SL: 360, '3A': 990 }), mk(7.5, 13, 'Sample Passenger Express', { SL: 340, '3A': 940 })];
}

/** Fares and seats for the first `top` options, in the ticket's class when known (else SL and 3A). Budget: top few only. */
async function withPrices(opts: TrainOption[], classes: string[], top: number): Promise<TrainOption[]> {
  await Promise.all(opts.slice(0, top).map(async (o) => {
    const date = istYmd(o.dep); // the date the train leaves o.from; only options that run that day get here
    const want = classes.filter((k) => o.classes.includes(k));
    if (!want.length && o.classes.length) want.push(o.classes.includes('SL') ? 'SL' : o.classes[0]);
    for (const k of want) {
      const a = await availability(o.trainNo, o.from, o.to, date, k);
      const f = a.fare ?? (await fare(o.trainNo, o.from, o.to, date, k));
      if (f) (o.fares ??= {})[k] = f;
      if (a.seats) (o.seats ??= {})[k] = a.seats;
    }
  }));
  return opts;
}

// Fares and seats are waited for until this long after the request starts: the search may take 12 s and the
// plan-B summary 12 s more, inside API Gateway's 29 s. Late prices still land in the cache for the next poll.
const PRICES_BY_MS = 14_000;

/** Real trains from the change station: onward to the final stop and back home, today and tomorrow. Never samples. */
async function realOptions(c: ConnectionResult, legs: TripLeg[]) {
  const started = Date.now();
  const finalTo = legs[legs.length - 1].to, home = legs[0].from;
  const days = [istYmd(c.expectedArr), istYmd(c.expectedArr + DAY)];
  const search = (to: string) => (to === c.at ? Promise.resolve([]) : Promise.all(days.map((d) => trainsBetweenResult(c.at, to, d))));
  const [on, bk] = await Promise.all([search(finalTo), search(home)]);
  // 20 min to change platforms; a same-city station (e.g. GTNR for LKO) needs the cross-town allowance
  const usable = (rs: Awaited<ReturnType<typeof trainsBetweenResult>>[]) => rs.flatMap((r) => r.list)
    .filter((o) => o.runsOnDate && o.dep > c.expectedArr + (o.from === c.at ? 20 : defaultTransfer(c.at, o.from)) * M)
    .sort((a, b) => a.dep - b.dep);
  const cls = legs[c.index + 1]?.cls ?? legs[c.index]?.cls;
  const classes = cls ? [cls] : ['SL', '3A'];
  const onward = usable(on).slice(0, 6), back = usable(bk).slice(0, 4);
  await within(Promise.all([withPrices(onward, classes, 3), withPrices(back, classes, 2)]), Math.max(1_500, started + PRICES_BY_MS - Date.now()));
  const all = [...on, ...bk], ats = all.filter((r) => r.ok).map((r) => r.at!);
  const name = (code: string) => station(code)?.name ?? code;
  let note: string | undefined, noteCode: Recovery['noteCode'];
  if (all.length && !ats.length) { note = 'Live train search is not available right now. Check IRCTC or NTES before you decide.'; noteCode = 'liveDown'; }
  else if (!onward.length) { note = `No direct train found from ${name(c.at)} to ${name(finalTo)} today or tomorrow. Check IRCTC for routes with a change.`; noteCode = 'noDirect'; }
  else if (ats.length < all.length) { note = 'Some train searches failed; the list may be incomplete.'; noteCode = 'partly'; }
  return { onward, back, note, noteCode, checkedAt: ats.length ? Math.min(...ats) : Date.now() };
}

/** Plan B for one change. `deadline`: when the answer must be ready (API Gateway gives a request 29 s). */
export async function buildRecovery(trip: Trip, c: ConnectionResult, sample: boolean, deadline = Date.now() + 26_000): Promise<Recovery> {
  const legs = trip.legs as TripLeg[];
  const st = await stationAsync(c.at);
  const day = c.expectedArr;
  const live = sample
    ? { onward: sampleTrains(c.at, legs[legs.length - 1].to, c.expectedArr), back: sampleTrains(c.at, legs[0].from, c.expectedArr + 2 * 60 * M).slice(0, 2), note: undefined, checkedAt: Date.now() }
    : await realOptions(c, legs);
  const hotels = await hotelsCached(c.at, day);
  if (!hotels) await queueHotels(c.at);
  const rec: Recovery = {
    at: c.at, atName: st?.name ?? c.at, sample,
    ...live,
    todayRule: 'Same-day seats are sold as Current Booking after the chart is prepared, until about 30 minutes before departure.',
    tatkal: 'Tatkal opens one day before the journey date (AC 10:00 AM, non-AC 11:00 AM). Set a reminder for tomorrow’s trains.',
    stay: { retiringRoomUrl: 'https://www.irctctourism.com/retiringroom', hotels: hotels ?? [], hotelsPending: !hotels, night: day, note: 'Retiring rooms are inside the station and need a confirmed or RAC PNR. Hotel list from OpenStreetMap; prices on the booking site.' },
    refund: { deadline: c.expectedArr + 3 * 60 * M, linkedNeeded: true, url: 'https://www.irctc.co.in/nget/txn/tdr', trainNo: legs[c.index + 1].trainNo, steps: ['Open IRCTC → My Transactions → File TDR', `Choose the ticket for train ${legs[c.index + 1].trainNo}`, 'Reason: “Missing the connecting train due to late running of first train”'] },
  };
  // the two-sentence plan B only in the time that is left; without it the screen still has every option
  const left = deadline - Date.now();
  if (left > 3_000) rec.summary = await within(summarise(c, rec), left - 500);
  return rec;
}
