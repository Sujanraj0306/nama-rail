import { changeRelation, ConnectionResult, defaultTransfer, prettyStation, Trip } from '@nama/engine';
import { availability, fare, istYmd, station, stationAsync, TrainOption, trainsBetweenResult, TripLeg, within } from './rail';
import { summarise } from './llm';
import { Hotel, HotelSource, StayOpts, stayFor } from './stay';
import type { StayWeb } from './websearch';
// Hotels moved to stay.ts; re-exported for the modules that import them from here.
export { distM, hotelsCached, queueHotels } from './stay';
export type { Hotel, RawHotel } from './stay';

const M = 60_000, DAY = 86_400_000;
export interface Recovery {
  at: string; atName: string; sample: boolean;
  onward: TrainOption[]; back: TrainOption[];
  /** when the train list was fetched; note says when nothing is available or the source is down (noteCode: the same, for the app's language) */
  checkedAt: number; note?: string; noteCode?: 'liveDown' | 'noDirect' | 'partly';
  todayRule: string; tatkal: string;
  /** retiring room first; hotels from Google Maps or OpenStreetMap (attribution); station-level map and booking links always;
   *  web: "rooms near the station" search results as cards (websearch.ts) */
  stay: { retiringRoomUrl: string; hotels: Hotel[]; hotelsPending: boolean; night: number; note: string; attribution: HotelSource; googleMapsUrl: string; bookingUrl: string; mmtUrl: string; web: StayWeb; lookupFailed?: boolean };
  /** trainNo: the train the refund is for (the steps name it; the app words them in Hindi from it) */
  refund: { deadline?: number; linkedNeeded: boolean; steps: string[]; url: string; trainNo?: string };
  summary?: string;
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

/**
 * Minutes to allow before a train from `from` when stranded at `at`, or null when it is not an option from here: 20 min
 * to change platforms; a same-city station (e.g. GTNR for LKO) needs the cross-town allowance. A train from another town
 * (the live search also lists nearby towns, e.g. Mettupalayam for Coimbatore) is not offered, even within road distance:
 * the stranded passenger is not told about a road trip here, and the trip's road time does not apply to it.
 */
export function changeGap(at: string, from: string): number | null {
  if (from === at) return 20;
  return changeRelation(at, from, station) === 'nearby' ? null : defaultTransfer(at, from, station);
}

/** Real trains from the change station: onward to the final stop and back home, today and tomorrow. Never samples. */
async function realOptions(c: ConnectionResult, legs: TripLeg[]) {
  const started = Date.now();
  const finalTo = legs[legs.length - 1].to, home = legs[0].from;
  const days = [istYmd(c.expectedArr), istYmd(c.expectedArr + DAY)];
  const search = (to: string) => (to === c.at ? Promise.resolve([]) : Promise.all(days.map((d) => trainsBetweenResult(c.at, to, d))));
  const [on, bk] = await Promise.all([search(finalTo), search(home)]);
  const gap = (o: TrainOption) => changeGap(c.at, o.from);
  const usable = (rs: Awaited<ReturnType<typeof trainsBetweenResult>>[]) => rs.flatMap((r) => r.list)
    .filter((o) => { const g = gap(o); return o.runsOnDate && g !== null && o.dep > c.expectedArr + g * M; })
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

/**
 * Plan B for one change. `deadline`: when the answer must be ready (API Gateway gives a request 29 s). `stayOpts`: the
 * caller's shares of paid sources (api.ts passes `mayGoogle`, so reopening the screen cannot spend Google's daily cap).
 */
export async function buildRecovery(trip: Trip, c: ConnectionResult, sample: boolean, deadline = Date.now() + 26_000, stayOpts: StayOpts = {}, lang: 'en' | 'hi' = 'en'): Promise<Recovery> {
  const legs = trip.legs as TripLeg[];
  const st = await stationAsync(c.at);
  const day = c.expectedArr;
  // Hotels (Google answers within 4 s, else the cached OpenStreetMap list) are looked up while the trains are searched.
  const [live, hotels] = await Promise.all([sample
    ? { onward: sampleTrains(c.at, legs[legs.length - 1].to, c.expectedArr), back: sampleTrains(c.at, legs[0].from, c.expectedArr + 2 * 60 * M).slice(0, 2), note: undefined, checkedAt: Date.now() }
    : realOptions(c, legs), stayFor(c.at, day, stayOpts)]);
  const { hotels: list, pending, attribution, lookupFailed, ...links } = hotels;
  const rec: Recovery = {
    at: c.at, atName: st?.name ?? c.at, sample,
    ...live,
    todayRule: 'Same-day seats are sold as Current Booking after the chart is prepared, until about 30 minutes before departure.',
    tatkal: 'Tatkal opens one day before the journey date (AC 10:00 AM, non-AC 11:00 AM). Set a reminder for tomorrow’s trains.',
    stay: { retiringRoomUrl: 'https://www.irctctourism.com/retiringroom', hotels: list, hotelsPending: pending, night: day, attribution, ...links, ...(lookupFailed ? { lookupFailed } : {}), note: `Retiring rooms are inside the station and need a confirmed or RAC PNR. Hotel data from ${attribution === 'google' ? 'Google Maps' : 'OpenStreetMap'}; prices on the booking site.` },
    refund: { deadline: c.expectedArr + 3 * 60 * M, linkedNeeded: true, url: 'https://www.irctc.co.in/nget/txn/tdr', trainNo: legs[c.index + 1].trainNo, steps: ['Open IRCTC → My Transactions → File TDR', `Choose the ticket for train ${legs[c.index + 1].trainNo}`, 'Reason: “Missing the connecting train due to late running of first train”'] },
  };
  // the two-sentence plan B only in the time that is left; without it the screen still has every option
  const left = deadline - Date.now();
  // the facts name both trains and the station as the status card does; the text comes in the app's language
  const plan = { from: legs[c.index], next: legs[c.index + 1], stationName: prettyStation(rec.atName), lang };
  if (left > 3_000) rec.summary = await within(summarise(c, rec, plan), left - 500);
  return rec;
}
