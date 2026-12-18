/**
 * "Your station is coming": alerts about 20 and 10 minutes before each station where the passenger
 * gets down, sent through notify() as kind 'arrival'. The fired marks live on the trip (`t.arrival`),
 * so a station never alerts twice. Demo trips use demo time and demo observations (via evaluate);
 * real trips use the stored live observations.
 */
import { Alert, arrivalAlert, arrivalStep, emptyArrivalState, nextArrivalDue, planArrivals } from '@nama/engine';
import { put } from './db';
import { notify } from './notify';
import { station } from './rail';
import { evaluate, type TripMeta } from './trips';

type Ev = Pick<Awaited<ReturnType<typeof evaluate>>, 'now' | 'obs' | 'result'>;
const M = 60_000;
/** Between the 5-minute feed checks, a real trip is checked every minute once a station is this close. */
const DUE_WITHIN_MIN = 22;

/** One check: the arrival alerts due now. Updates the fired marks and the next due ETA on the trip. */
export function stepArrivals(t: TripMeta, ev: Ev): Alert[] {
  const { targets, etas } = planArrivals({ id: t.token, legs: t.legs }, ev.obs, ev.now, ev.result.connections, (c) => station(c)?.name);
  const r = arrivalStep(t.arrival ?? emptyArrivalState(), targets, etas, ev.now);
  t.arrival = { ...r.state, next: nextArrivalDue(r.state, targets, etas, ev.now) };
  return r.alerts.map((a) => {
    const c = ev.result.connections.find((x) => t.legs[x.index]?.id === a.legId && !x.dependsOnPlanB);
    return arrivalAlert(a, c?.level ?? 'green', t.lang);
  });
}

/** Check, record on the trip and notify. Returns the number of messages sent. */
export async function sendArrivals(t: TripMeta, ev: Ev): Promise<{ alerts: number; sent: number }> {
  const alerts = stepArrivals(t, ev);
  let sent = 0;
  for (const al of alerts) { t.alerts.push(al); sent += (await notify(t.token, al, t.lang)).length; }
  return { alerts: alerts.length, sent };
}

/** Real trips between the 5-minute feed checks: only when a station is due soon, no feed call. */
export async function arrivalsOnly(t: TripMeta, realNow = Date.now()): Promise<number> {
  if (t.demo || t.arrival?.next === undefined || t.arrival.next - realNow > DUE_WITHIN_MIN * M) return 0;
  const r = await sendArrivals(t, await evaluate(t, realNow));
  if (r.alerts) { t.alerts = t.alerts.slice(-30); await put(t as any); }
  return r.sent;
}
