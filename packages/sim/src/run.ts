import { aggregate, delayFromGps, emptyState, Observation, scrub, statusLine, tick, TripResult } from '@nama/engine';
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
  for (let m = start; m <= s.endMin; m += 5) {
    const now = T0 + m * M;
    const r = tick(s.trip, s.feed, now, st);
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
  return { id: s.id, name: s.name, pass, notes, alerts };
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
