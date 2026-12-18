// One call per RailKit SDK function we use; prints the raw responses (trimmed) so parsers can be written against them.
// Runs in GitHub Actions with the RAPIDAPI_KEY secret. Uses about 8 of the monthly calls.
import * as rk from 'railkit';
rk.configure(process.env.RAPIDAPI_KEY ?? '');
const ist = (days) => new Date(Date.now() + 19800000 + days * 86400000).toISOString().slice(0, 10).split('-').reverse().join('-');
const today = ist(0), later = ist(2);
const calls = [
  ['trackTrain 12554 yesterday', () => rk.trackTrain('12554', ist(-1))],
  ['trackTrainV2 12554 yesterday', () => rk.trackTrainV2('12554', ist(-1))],
  ['fareLookup 19165 LKO DBG SL', () => rk.fareLookup('19165', 'LKO', 'DBG', ist(5), 'SL', 'GN')],
  ['fareLookup 12004 NDLS LKO CC', () => rk.fareLookup('12004', 'NDLS', 'LKO', ist(4), 'CC', 'GN')],
  ['getAvailability 19165 LKO DBG SL', () => rk.getAvailability('19165', 'LKO', 'DBG', ist(5), 'SL', 'GN')],
  ['getAvailability 12004 NDLS LKO CC', () => rk.getAvailability('12004', 'NDLS', 'LKO', ist(4), 'CC', 'GN')],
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
