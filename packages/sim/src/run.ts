import { aggregate, arrivalStep, delayFromGps, emptyArrivalState, emptyState, etaFromGps, evaluateTrip, Observation, planArrivals, scrub, statusLine, tick, TripResult } from '@nama/engine';
import { M, SCENARIOS, T0, Scenario } from './scenarios';

interface Outcome { id: number; name: string; pass: boolean; notes: string[]; alerts: string[] }

export function runScenario(s: Scenario): Outcome {
  const notes: string[] = [];
  const start = s.startMin ?? 0;
  // ---- server view: feed only, ticks every 5 min
  let st = emptyState();
  const alerts: string[] = [];
  let last: TripResult | undefined;
  let uncertainSeen = false;
  // the server knows road times for changes between two different stations (OSRM); else the engine estimates
  const opt = s.road ? { road: (a: string, b: string) => s.road![`${a}>${b}`] } : undefined;
  for (let m = start; m <= s.endMin; m += 5) {
    const now = T0 + m * M;
    const r = tick(s.trip, s.feed, now, st, opt);
    st = r.state; last = r.result;
    for (const a of r.alerts) alerts.push(a.to);
    if (s.expect.uncertainAt !== undefined && Math.abs(m - s.expect.uncertainAt) < 5 && r.result.connections[0]?.uncertain) uncertainSeen = true;
  }
  const e = s.expect;
  let pass = true;
  const fail = (msg: string) => { pass = false; notes.push(msg); };
  if (e.alerts && JSON.stringify(e.alerts) !== JSON.stringify(alerts)) fail(`alerts ${JSON.stringify(alerts)} != ${JSON.stringify(e.alerts)}`);
  if (e.final && last?.level !== e.final) fail(`final ${last?.level} != ${e.final}`);
  if (e.uncertainAt !== undefined && !uncertainSeen) fail('not marked uncertain while feed silent');
  if (e.finalTransfer !== undefined) {
    const c = last!.connections[0];
    const implied = Math.round((c.expectedDep - c.expectedArr) / M) - c.marginMin;
    if (implied !== e.finalTransfer) fail(`transfer ${implied} != ${e.finalTransfer}`);
  }
  if (e.dependsOnPlanB && !last!.connections.slice(2).every((c) => c.dependsOnPlanB)) fail('later connections not marked "depends on plan B"');
  if (e.impossible !== undefined) {
    const c = last!.connections[0];
    if (!!c.impossible !== e.impossible) fail(`impossible ${c.impossible} != ${e.impossible}`);
    else if (e.impossible && !/different cities/.test(c.reason)) fail(`reason "${c.reason}"`);
    else if (e.impossible) notes.push(c.reason);
    for (const k of ['marginMin', 'expectedArr', 'expectedDep'] as const) if (!Number.isFinite(c[k])) fail(`${k} not finite`);
  }
  if (e.transferSource !== undefined || e.transferReason !== undefined) {
    const c = last!.connections[0];
    if (c.transfer?.source !== e.transferSource) fail(`transfer source ${c.transfer?.source} != ${e.transferSource}`);
    if (e.transferReason && !c.reason.includes(e.transferReason)) fail(`reason "${c.reason}"`);
    else if (/different cities/.test(c.reason)) fail(`reason says different cities: "${c.reason}"`);
    else notes.push(c.reason);
  }
  if (e.decideByBeforeArr) {
    const c = last!.connections[0];
    if (c.decideBy !== undefined && c.decideBy > c.expectedArr) fail('decide-by after arrival');
  }
  // ---- phone view: feed when online, own GPS when offline
  if (s.offline || s.gps) {
    let pst = emptyState();
    const seen: string[] = [];
    const obs: Observation[] = [];
    for (let m = start; m <= s.endMin; m += 5) {
      const now = T0 + m * M;
      const off = (s.offline ?? []).some(([a, b]) => m >= a && m < b);
      if (!off) for (const o of s.feed) if (o.at <= now && o.at > now - 5 * M) obs.push(o);
      for (const g of s.gps ?? []) if (g.min === m) {
        const d = delayFromGps(s.trip.legs[0].stops!, g.lat, g.lon, now);
        if (d) obs.push({ trainNo: s.trip.legs[0].trainNo, at: now, delayMin: d.delayMin, source: 'gps', progress: d.progress });
        else if (e.gpsRejectedAt === m) notes.push(`GPS jump at ${m} min rejected`);
        else if (e.gpsRejectedAt !== undefined && m !== e.gpsRejectedAt) fail(`good GPS at ${m} rejected`);
      }
      if (e.gpsRejectedAt === m && !notes.some((n) => n.includes('rejected'))) fail('GPS jump accepted');
      const r = tick(s.trip, obs, now, pst); pst = r.state;
      for (const a of r.alerts) seen.push(`${a.key}:${a.from}>${a.to}`);
    }
    if (e.noDuplicateOnReconnect && new Set(seen).size !== seen.length) fail(`duplicate phone alerts ${seen.join(', ')}`);
    notes.push(`phone alerts: ${seen.map((x) => x.split(':')[1]).join(', ') || 'none'}`);
  }
  if (e.crowdSharers !== undefined) {
    const r = aggregate(s.trip.legs[0].stops!, s.crowd ?? [], T0 + s.endMin * M);
    if (!r || r.sharers !== e.crowdSharers) fail(`crowd sharers ${r?.sharers} != ${e.crowdSharers}`);
    else notes.push(`position from ${r.sharers} phones, rejected ${r.rejected.join(',')}`);
  }
  if (e.whatsapp) {
    const c = last!.connections[0];
    const pnr = s.trip.legs[0].pnr!;
    const msg = scrub(statusLine({ level: c.level, at: c.at, reason: c.reason + ` (PNR ${pnr}, B2 34)`, decideBy: c.decideBy, link: 'https://namarail.app/t/abc' }));
    if (msg.includes(pnr) || /B2 34/.test(msg)) fail('personal details leaked'); else notes.push(msg.split('\n')[0]);
  }
  if (e.arrivals || e.phoneArrivals) {
    const server = arrivalRun(s, false);
    const phone = e.phoneArrivals ? arrivalRun(s, true) : undefined;
    const ids = (r: ArrivalRun) => r.fired.map((f) => f.id);
    if (e.arrivals && JSON.stringify(ids(server)) !== JSON.stringify(e.arrivals)) fail(`arrivals ${JSON.stringify(ids(server))} != ${JSON.stringify(e.arrivals)}`);
    if (phone && JSON.stringify(ids(phone)) !== JSON.stringify(e.phoneArrivals)) fail(`phone arrivals ${JSON.stringify(ids(phone))} != ${JSON.stringify(e.phoneArrivals)}`);
    for (const r of [server, phone]) if (r && new Set(ids(r)).size !== r.fired.length) fail(`duplicate arrival alerts ${ids(r).join(', ')}`);
    if (e.arrivalWithinMin !== undefined) for (const f of [...server.fired, ...(phone?.fired ?? [])]) {
      const [code, th] = f.id.split(':'); const actual = server.arrivedAt[code];
      if (f.min === start) continue;
      if (actual === undefined || Math.abs(actual - f.min - Number(th)) > e.arrivalWithinMin) fail(`${f.id} at ${f.min} min, train in at ${actual}`);
    }
    if (e.arrivalFromGps && !phone?.fired.some((f) => f.offline)) fail('no arrival alert from GPS while offline');
    notes.push(`arrivals: ${server.fired.map((f) => `${f.id}@${f.min}`).join(', ') || 'none'} (in at ${Object.entries(server.arrivedAt).map(([c, m]) => `${c} ${m}`).join(', ')})`);
    if (phone) notes.push(`phone: ${phone.fired.map((f) => `${f.id}@${f.min}${f.offline ? ' gps' : ''}`).join(', ')}`);
  }
  return { id: s.id, name: s.name, pass, notes, alerts };
}

interface ArrivalRun { fired: { id: string; min: number; offline: boolean }[]; arrivedAt: Record<string, number> }

/** Arrival alerts checked every minute. Server: the whole feed. Phone: feed while online, GPS ETA while offline. */
function arrivalRun(s: Scenario, phone: boolean): ArrivalRun {
  let st = emptyArrivalState();
  const fired: ArrivalRun['fired'] = [];
  const arrivedAt: Record<string, number> = {};
  const obs: Observation[] = [];
  let fix: { min: number; lat: number; lon: number } | undefined;
  for (let m = s.startMin ?? 0; m <= s.endMin; m++) {
    const now = T0 + m * M;
    const off = phone && (s.offline ?? []).some(([a, b]) => m >= a && m < b);
    if (phone && !off) for (const o of s.feed) if (o.at <= now && o.at > now - M) obs.push(o);
    if (phone) fix = s.gps?.find((g) => g.min === m) ?? fix;
    const seen = phone ? obs : s.feed;
    const { targets, etas } = planArrivals(s.trip, seen, now, evaluateTrip(s.trip, seen, now).connections);
    if (off && fix && m - fix.min <= 10) targets.forEach((t, i) => {
      const g = t.leg.stops ? etaFromGps(t.leg.stops, fix!.lat, fix!.lon, undefined, T0 + fix!.min * M, t.code) : null;
      if (g) etas[i] = g.etaAt;
    });
    targets.forEach((t, i) => { if (arrivedAt[t.code] === undefined && etas[i] !== undefined && etas[i]! <= now) arrivedAt[t.code] = m; });
    const r = arrivalStep(st, targets, etas, now); st = r.state;
    for (const a of r.alerts) fired.push({ id: `${a.code}:${a.threshold}`, min: m, offline: off });
  }
  return { fired, arrivedAt };
}

const only = process.argv[2] ? Number(process.argv[2]) : undefined;
let failed = 0;
for (const s of SCENARIOS) {
  if (only && s.id !== only) continue;
  const o = runScenario(s);
  if (!o.pass) failed++;
  console.log(`${o.pass ? 'PASS' : 'FAIL'} ${String(o.id).padStart(2)} ${o.name} | alerts: ${o.alerts.join(' > ') || 'none'}${o.notes.length ? ' | ' + o.notes.join('; ') : ''}`);
}
console.log(failed ? `\n${failed} scenario(s) failed` : '\nAll scenarios passed');
process.exit(failed ? 1 : 0);
