import { ACTIVE, del, put, query } from '../db';
import { notify } from '../notify';
import { evaluate, load, refreshFeed } from '../trips';
import { fetchQueuedHotels, queueHotels } from '../recovery';
import { arrivalsOnly, sendArrivals } from '../arrivals';

/** Runs every minute. Demo trips are evaluated every run; real trips fetch the feed every 5 minutes. */
export async function handler() {
  // The API function can't get APP_URL from the template (dependency cycle); it reads this row instead.
  const started = Date.now();
  if (process.env.APP_URL) await put({ pk: 'CONFIG', sk: 'APP_URL', url: process.env.APP_URL });
  const realMinute = new Date().getUTCMinutes();
  const active = await query<{ sk: string; end: number }>(ACTIVE);
  let sent = 0;
  for (const a of active) {
    try {
      const t = await load(a.sk);
      if (!t) { await del(ACTIVE, a.sk); continue; }
      if (!t.demo && realMinute % 5 !== 0) { sent += await arrivalsOnly(t); continue; } // arrival alerts need minute precision
      if (Date.now() > a.end && !t.demo) { await finish(t); continue; }
      await refreshFeed(t);
      const ev = await evaluate(t);
      t.state = ev.state;
      for (const c of ev.result.connections) if (c.level !== 'green') await queueHotels(c.at); // ready before the user opens recovery
      for (const al of ev.alerts) { t.alerts.push(al); sent += (await notify(t.token, al, t.lang)).length; }
      sent += (await sendArrivals(t, ev)).sent; // "your station is coming"
      t.alerts = t.alerts.slice(-30);
      if (t.demo && ev.now > t.legs[t.legs.length - 1].schedArr + 3_600_000) { await del(ACTIVE, t.token); }
      await put(t as any);
    } catch (e) { console.error('tick', a.sk, e); }
  }
  await fetchQueuedHotels(started + 20_000).catch((e) => console.error('hotels', e));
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
