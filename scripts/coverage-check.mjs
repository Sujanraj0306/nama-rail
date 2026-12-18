// Coverage check: 20 city pairs in every region of India through GET /api/search, printed as a markdown table.
// BASE = the app (default: the live API). Date = 3 days ahead (IST).
// RailKit budget, about 150 calls at most: fares only for the first 5 pairs (fares=0 after), one-change routes only for
// pairs with no direct train (asked again with changes=1; the direct answer is cached by then) and for 3 chosen pairs,
// and it stops once the running railkitCalls total passes 140 (RAILKIT_STOP).
// Run: BASE=http://localhost:3121 node scripts/coverage-check.mjs   (local mode has no RailKit key: 2016 timetable)
const BASE = (process.env.BASE || 'https://lu58qruhgf.execute-api.ap-southeast-2.amazonaws.com').replace(/\/$/, '');
const STOP = Number(process.env.RAILKIT_STOP || 140);
const date = new Date(Date.now() + 3 * 86_400_000 + 19_800_000).toISOString().slice(0, 10);

/** [from, to, region] */
const PAIRS = [
  ['MDU', 'MAS', 'south'], ['MAS', 'SBC', 'south'], ['MDU', 'SBC', 'south'], ['CSMT', 'MAO', 'west'], ['GHY', 'HWH', 'north-east'],
  ['ADI', 'JP', 'west'], ['BPL', 'NGP', 'central'], ['TVC', 'ERS', 'south'], ['SC', 'BZA', 'south'], ['HWH', 'PURI', 'east'],
  ['NDLS', 'JAT', 'north'], ['PNBE', 'HWH', 'east'], ['BBS', 'VSKP', 'east'], ['JP', 'JU', 'west'], ['PUNE', 'SBC', 'west-south'],
  ['NGP', 'SC', 'central'], ['LKO', 'BSB', 'north'], ['ASR', 'NDLS', 'north'], ['CLT', 'MAQ', 'south'], ['CBE', 'MAS', 'south'],
];
const CHANGES_TOO = new Set(['MDU-SBC', 'GHY-HWH', 'PUNE-SBC']);

async function search(from, to, fares, changes) {
  const q = new URLSearchParams({ from, to, date, fares: fares ? '1' : '0', changes: changes ? '1' : '0' });
  const t = Date.now();
  try {
    const r = await fetch(`${BASE}/api/search?${q}`, { signal: AbortSignal.timeout(60_000) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, j, ms: Date.now() - t } : { ok: false, error: `${r.status} ${String(j.error ?? '').slice(0, 80)}`, ms: Date.now() - t };
  } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 80), ms: Date.now() - t }; }
}

/** Options whose station names were resolved: the API falls back to the bare code when it knows no name. */
const named = (opts) => opts.filter((o) => o.fromName && o.toName && o.fromName !== o.from && o.toName !== o.to).length;

const rows = [];
let total = 0, stopped = '';
for (const [i, [from, to, region]] of PAIRS.entries()) {
  if (total > STOP) { stopped = `Stopped after ${i} pairs: ${total} RailKit calls (limit ${STOP}).`; break; }
  const fares = i < 5, key = `${from}-${to}`;
  let r = await search(from, to, fares, CHANGES_TOO.has(key));
  let calls = r.ok ? r.j.meta?.railkitCalls ?? 0 : 0;
  // no direct train that day: ask again for one-change routes (the direct search is cached now)
  if (r.ok && !CHANGES_TOO.has(key) && !(r.j.direct ?? []).some((o) => o.runsOnDate || o.runningDaysUnknown) && total + calls <= STOP) {
    const again = await search(from, to, fares, true);
    if (again.ok) { calls += again.j.meta?.railkitCalls ?? 0; r = again; }
  }
  total += calls;
  if (!r.ok) { rows.push([key, region, 'error', '', '', '', '', calls, r.error]); continue; }
  const j = r.j, direct = j.direct ?? [], routes = j.oneChange ?? [];
  const opts = [...direct, ...routes.flatMap((x) => x.legs ?? [])];
  const priced = [...direct.filter((o) => o.fare), ...routes.filter((x) => x.perPerson)].length;
  rows.push([
    key, region, j.source === 'live' ? `${direct.filter((o) => o.runsOnDate).length} running / ${direct.length}` : `${direct.length} (2016, days unknown)`,
    j.meta?.changesSearched ? `${routes.length} (via ${[...new Set(routes.map((x) => x.changeAt))].join(', ') || '-'})` : 'not asked',
    j.meta?.faresSearched ? String(priced) : 'skipped', `${named(opts)}/${opts.length}`, j.source + (j.note ? ' (note)' : ''), calls, `${r.ms} ms`,
  ]);
}

console.log(`## Coverage check ${date} against ${BASE}\n`);
console.log('| pair | region | direct trains | one-change routes | fares found | station names resolved | source | railkitCalls | time |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) console.log(`| ${r.join(' | ')} |`);
console.log(`\nRailKit calls in total: ${total}.${stopped ? ' ' + stopped : ''}`);
