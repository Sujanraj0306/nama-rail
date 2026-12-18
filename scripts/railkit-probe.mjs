// One call per RailKit SDK function we use; prints the raw responses (trimmed) so parsers can be written against them.
// Runs in GitHub Actions with the RAPIDAPI_KEY secret. Uses about 8 of the monthly calls.
import * as rk from 'railkit';
rk.configure(process.env.RAPIDAPI_KEY ?? '');
const ist = (days) => new Date(Date.now() + 19800000 + days * 86400000).toISOString().slice(0, 10).split('-').reverse().join('-');
const today = ist(0), later = ist(2);
const calls = [
  ['searchTrainBetweenStations LKO DBG', () => rk.searchTrainBetweenStations('LKO', 'DBG', later)],
  ['getTrainInfo 12554', () => rk.getTrainInfo('12554')],
  ['trackTrain 12554 today', () => rk.trackTrain('12554', today)],
  ['fareLookup 12554 NDLS LKO SL', () => rk.fareLookup('12554', 'NDLS', 'LKO', later, 'SL', 'GN')],
  ['getAvailability 12554 NDLS LKO SL', () => rk.getAvailability('12554', 'NDLS', 'LKO', later, 'SL', 'GN')],
  ['checkPNRStatus dummy', () => rk.checkPNRStatus('1234567890')],
  ['stationsByName Lucknow', () => rk.stationsByName('Lucknow')],
];
for (const [name, fn] of calls) {
  const t = Date.now();
  let out;
  try { out = await fn(); } catch (e) { out = { thrown: String(e?.message ?? e) }; }
  let s = JSON.stringify(out);
  // keep enough for fixtures; arrays trimmed to a few items
  const trim = (v) => Array.isArray(v) ? v.slice(0, 4).map(trim) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x)])) : v;
  s = JSON.stringify(trim(out));
  console.log(`\n=== ${name} (${Date.now() - t} ms)\n${s.slice(0, 6000)}`);
}
