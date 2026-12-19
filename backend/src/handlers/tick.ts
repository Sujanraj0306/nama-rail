import { ACTIVE, del, put, query } from '../db';
import { notifyOnce } from '../notify';
import { evaluate, fillHistory, fillPaths, fillReliability, pendingPnrDue, reliabilityDue, load, refreshFeed, retryPendingPnrs, refreshPositions, refreshRoads, runningRuns, saveEvaluated, trackingStarted } from '../trips';
import { duePairs } from '../road';
import { queueHotels } from '../recovery';
import { sendArrivals } from '../arrivals';
import { sendCalls } from '../callreminder';
import { weatherStep } from '../weather';
import { sendFacts } from '../facts';
import type { Observation } from '@nama/engine';
import type { TripMeta } from '../trips';

// Live-status calls stop for this run after this long; the trips left get theirs next minute (Lambda timeout 55 s).
const FEED_BUDGET_MS = 35_000;
// The whole run stops here, well inside the 55 s timeout; the trips left are evaluated next minute.
const RUN_BUDGET_MS = 45_000;
// Road times for changes between two different stations (road.ts, up to 4 s each): a few trips per run, asked after
// every trip has been evaluated and alerted, so a slow routing server never delays an alert or a live-status refresh.
export const ROAD_TRIPS_PER_RUN = 3;
export const RELIABILITY_TRIPS_PER_RUN = 1;
// PNRs not checked yet when the train was added (new bookings take a while to appear): at most this many lookups a
// run, asked after everything else with the time left.
export const PNR_RETRIES_PER_RUN = 5;
// The weather pass runs after every trip's live status and alerts; a check starts only before this (fetch timeout 6 s).
const WEATHER_BUDGET_MS = 42_000;

/** Real trips first, then demo trips (rows written before the demo flag count as real): many demo trips can never
 *  push a real trip's alert past the run's time. Otherwise the stored order is kept. */
export const tickOrder = <T extends { demo?: boolean }>(rows: T[]): T[] => [...rows].sort((a, b) => Number(!!a.demo) - Number(!!b.demo));

/**
 * Runs every minute and evaluates every active trip that is being tracked: the demo always, a real trip from its
 * trackingFrom (else 2 h before the first train). Real trips ask RailKit for live status at most every 5 minutes
 * (refreshFeed decides); demo trips never call it. Level alerts and "your station is coming" alerts (arrivals.ts) go
 * out here, so both have minute precision. Hotels are fetched by their own function (handlers/hotels.ts). The weather
 * watch (weather.ts) is checked here too, from 24 h before the first train: never for the demo, never in a request. It
 * runs in its own pass after every trip's live status and level alerts, so a slow Open-Meteo never delays those, and
 * after one failure (or the day's cap) no more weather checks are tried in this run.
 */
export async function handler() {
  const started = Date.now();
  // The API function can't get APP_URL from the template (dependency cycle); it reads this row instead.
  if (process.env.APP_URL) await put({ pk: 'CONFIG', sk: 'APP_URL', url: process.env.APP_URL });
  const active = tickOrder(await query<{ sk: string; end: number; demo?: boolean }>(ACTIVE));
  let sent = 0, done = 0, pnrLeft = PNR_RETRIES_PER_RUN;
  const pnrDue: string[] = []; // trips with a PNR to check again, asked last
  const reliableDue: string[] = []; // trips with a leg still waiting for its reliability, asked after the loop
  const roadDue: string[] = []; // trips with a change by road still on the estimate, asked after the loop
  const runs = new Set<string>(); // trains running on tracked trips: one Live Train Map call after the loop
  const wx: { t: TripMeta; obs: Observation[] }[] = []; // real trips for the weather pass at the end
  for (const a of active) {
    if (Date.now() - started > RUN_BUDGET_MS) { console.log(`tick out of time: ${active.length - done} trips left for the next run`); break; }
    done++;
    try {
      const t = await load(a.sk);
      if (!t) { await del(ACTIVE, a.sk); continue; }
      if (Date.now() > a.end && !t.demo) { await finish(t); continue; }
      // the train's 3-month delay record, once per leg (shown before departure too)
      const filled = Date.now() - started < FEED_BUDGET_MS && (await fillHistory(t));
      // the route line saved from an earlier live reading of the same train (DynamoDB only, no RailKit call)
      const pathed = await fillPaths(t).catch(() => false);
      // a PNR still to check (pnrRetryGap), before tracking starts too: asked after the loop, like reliability
      if (pnrDue.length < PNR_RETRIES_PER_RUN && pendingPnrDue(t)) pnrDue.push(t.token);
      // its on-time share over the last completed runs (getTrainHistory, up to 10 dates): asked after the loop, so live
      // status for tracked trips always gets the budget first
      if (reliableDue.length < RELIABILITY_TRIPS_PER_RUN && reliabilityDue(t)) reliableDue.push(t.token);
      // a change by road still on the estimate (asked at most hourly per station pair), also before tracking starts
      if (!t.demo && roadDue.length < ROAD_TRIPS_PER_RUN && duePairs(t.legs, t.roads, t.roadTried).length) roadDue.push(t.token);
      if (!trackingStarted(t)) { // before tracking starts: no live calls, no level alerts
        if (!(filled || pathed) || (await saveEvaluated(t))) { if (!t.demo) wx.push({ t, obs: [] }); }
        continue;
      }
      if (!t.demo && Date.now() - started < FEED_BUDGET_MS) await refreshFeed(t);
      sent += await sendFacts(t); // cancelled / diverted / rescheduled from the live status: one push per fact
      for (const r of runningRuns(t)) runs.add(r);
      const ev = await evaluate(t);
      t.state = ev.state;
      for (const c of ev.result.connections) if (c.level !== 'green') await queueHotels(c.at, { google: true, web: true }); // ready before the user opens recovery
      // a page read of a demo trip may raise the same alert from the same copy: notifyOnce sends it once
      for (const al of ev.alerts) { t.alerts.push(al); sent += (await notifyOnce(t, al)).length; }
      sent += (await sendArrivals(t, ev)).sent; // "your station is coming"
      try { sent += await sendCalls(t, ev); } catch (e) { console.error('tick call', t.token.slice(0, 4), (e as Error)?.message); } // "call me before my station"
      t.alerts = t.alerts.slice(-30);
      if (t.demo && ev.now > t.legs[t.legs.length - 1].schedArr + 3_600_000) { await del(ACTIVE, t.token); }
      // only the fields this run changed, and never over a split, merge or added train that landed while it waited
      if (!(await saveEvaluated(t))) console.log('tick', t.token.slice(0, 4), 'trip changed meanwhile; next run');
      else if (!t.demo) wx.push({ t, obs: ev.obs }); // delays from this run's readings
    } catch (e) { console.error('tick', a.sk, e); }
  }
  // where each running train is now (Live Train Map), at most every 5 minutes, for every tracked run at once
  const found = Date.now() - started < RUN_BUDGET_MS ? await refreshPositions(runs).catch((e) => { console.error('tick positions', e); return null; }) : null;
  if (found !== null) console.log(`tick positions ${found}/${runs.size}`);
  // weather watch (weather.ts): Open-Meteo only from here, after everything above; stops at the first failure
  for (const { t, obs } of wx) {
    if (Date.now() - started > WEATHER_BUDGET_MS) { console.log('tick weather out of time; next run'); break; }
    try {
      const w = await weatherStep(t, obs);
      sent += w.sent.length;
      if (w.changed && !(await saveEvaluated(t))) console.log('tick weather', t.token.slice(0, 4), 'trip changed meanwhile; next run');
      if (w.failed) { console.log('tick weather unavailable; no more checks this run'); break; }
    } catch (e) { console.error('tick weather', t.token.slice(0, 4), e); }
  }
  // road times last, with the time left (the new road time counts from the next run)
  for (const token of roadDue) {
    if (Date.now() - started > RUN_BUDGET_MS) break;
    try {
      const t = await load(token);
      if (t && (await refreshRoads(t))) await saveEvaluated(t);
    } catch (e) { console.error('tick roads', token.slice(0, 4), e); }
  }
  // reliability last of all (one trip per run, at most ~10 RailKit calls, cached 30 days per completed run)
  for (const token of reliableDue) {
    if (Date.now() - started > FEED_BUDGET_MS) break;
    try {
      const t = await load(token);
      if (t && (await fillReliability(t))) await saveEvaluated(t);
    } catch (e) { console.error('tick reliability', token.slice(0, 4), e); }
  }
  // PNRs not checked yet, last: each lookup gets only the time left of the run (never past RUN_BUDGET_MS)
  for (const token of pnrDue) {
    if (pnrLeft <= 0 || Date.now() - started > RUN_BUDGET_MS - 3_000) break;
    try {
      const t = await load(token);
      if (!t) continue;
      const n = await retryPendingPnrs(t, Date.now(), pnrLeft, started + RUN_BUDGET_MS);
      pnrLeft -= n;
      if (n && !(await saveEvaluated(t))) console.log('tick pnr', token.slice(0, 4), 'trip changed meanwhile; next run');
    } catch (e) { console.error('tick pnr', token.slice(0, 4), e); }
  }
  return { trips: active.length, sent };
}

/** Trip over: keep the final delay of each train for its track record. */
async function finish(t: any) {
  const obs = await query<any>(`TRIP#${t.token}`, 'OBS#');
  for (const l of t.legs) {
    const last = obs.map((o) => o.obs).filter((o: any) => o.trainNo === l.trainNo).sort((a: any, b: any) => b.at - a.at)[0];
    if (last) await put({ pk: `RECORD#${l.trainNo}`, sk: `${new Date(l.schedDep).toISOString().slice(0, 10)}#${l.to}`, delayMin: last.delayMin, at: l.to });
  }
  await del(ACTIVE, t.token);
}
