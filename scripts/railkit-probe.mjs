// One call per RailKit SDK function we use; prints the raw responses (trimmed) so parsers can be written against them.
// Runs in GitHub Actions with the RAPIDAPI_KEY secret. Uses about 8 of the monthly calls.
import * as rk from 'railkit';
rk.configure(process.env.RAPIDAPI_KEY ?? '');
const ist = (days) => new Date(Date.now() + 19800000 + days * 86400000).toISOString().slice(0, 10).split('-').reverse().join('-');
const today = ist(0), later = ist(2);
const calls = [
  ['between MDU MAS', () => rk.searchTrainBetweenStations('MDU', 'MAS', ist(3))],
  ['between MAS SBC', () => rk.searchTrainBetweenStations('MAS', 'SBC', ist(3))],
  ['between CSMT MAO', () => rk.searchTrainBetweenStations('CSMT', 'MAO', ist(3))],
  ['between GHY HWH', () => rk.searchTrainBetweenStations('GHY', 'HWH', ist(3))],
  ['between ADI JP', () => rk.searchTrainBetweenStations('ADI', 'JP', ist(3))],
  ['between BPL NGP', () => rk.searchTrainBetweenStations('BPL', 'NGP', ist(3))],
  ['between MDU SBC', () => rk.searchTrainBetweenStations('MDU', 'SBC', ist(3))],
  ['info 12636', () => rk.getTrainInfo('12636')],
  ['stationByCode SMVB', () => rk.stationByCode('SMVB')],
  ['stationsByName Bengaluru', () => rk.stationsByName('Bengaluru')],
];
for (const [name, fn] of calls) {
  const t = Date.now();
  let out;
  try { out = await fn(); } catch (e) { out = { thrown: String(e?.message ?? e) }; }
  let s = JSON.stringify(out);
  // keep enough for fixtures; arrays trimmed to a few items
  const trim = (v) => Array.isArray(v) ? v.slice(0, 40).map(trim) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x)])) : v;
  s = JSON.stringify(trim(out));
  console.log(`\n=== ${name} (${Date.now() - t} ms)\n${s.slice(0, 60000)}`);
}
