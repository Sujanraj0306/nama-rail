// Busy stations across India from the 2016 timetable: every station where at least 60 express trains (numbers
// starting 1 or 2) stop, plus the current codes of stations renamed since. Writes packages/engine/data/junctions.json.
// The engine gives these stations a longer change time (30 min instead of 15). Run: node scripts/build-junctions.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const t = JSON.parse(readFileSync(new URL('../backend/data/timetable2016.json', import.meta.url)));
const count = new Map();
for (const [no, [, , stops]] of Object.entries(t.trains)) {
  if (!/^[12]/.test(no)) continue; // suburban, passenger and MEMU trains would make local stations look like junctions
  for (const [code] of stops) count.set(code, (count.get(code) ?? 0) + 1);
}
const busy = [...count].filter(([, n]) => n >= 60).sort((a, b) => b[1] - a[1]).map(([c]) => c);
// Renamed since 2016: the current code is a junction whenever the old one is.
const RENAMED = { ALD: 'PRYJ', MGS: 'DDU', CSTM: 'CSMT', BCT: 'MMCT', HBJ: 'RKMP', JHS: 'VGLB', FD: 'AYC' };
const out = [...new Set([...busy, ...busy.filter((c) => RENAMED[c]).map((c) => RENAMED[c]), 'LJN', 'ANVT', 'GTNR', 'SMVB'])];
writeFileSync(new URL('../packages/engine/data/junctions.json', import.meta.url), JSON.stringify({ source: 'datameet 2016 timetable (CC0): stations with 60+ express trains, plus renamed codes', codes: out }) + '\n');
console.log(`${out.length} junctions`);
