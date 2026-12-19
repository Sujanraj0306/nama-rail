// One call per RailKit SDK function we use; prints the raw responses (trimmed) so parsers can be checked against them.
// Runs in GitHub Actions with the RAPIDAPI_KEY secret (never printed). Uses about 10 of the monthly calls.
import * as rk from 'railkit';
rk.configure(process.env.RAPIDAPI_KEY ?? '');
const ist = (days) => new Date(Date.now() + 19800000 + days * 86400000).toISOString().slice(0, 10).split('-').reverse().join('-');
const dow = (days) => (new Date(Date.now() + 19800000 + days * 86400000).getUTCDay() + 6) % 7; // Mon=0, as running_days
const trim = (v, n = 40) => Array.isArray(v) ? v.slice(0, n).map((x) => trim(x, n)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, n)])) : v;
async function show(name, fn, n) {
  const t = Date.now();
  let out;
  try { out = await fn(); } catch (e) { out = { thrown: String(e?.message ?? e) }; }
  console.log(`\n=== ${name} (${Date.now() - t} ms)\n${JSON.stringify(trim(out, n)).slice(0, 60000)}`);
  return out;
}
if (process.env.ONLY === 'history') {
  for (const d of [1, 2, 3]) await show(`history 12637 ${ist(-d)}`, () => rk.getTrainHistory('12637', ist(-d)), 80);
  process.exit(0);
}
const day = 3, date = ist(day);
const between = await show(`between MAS SBC ${date}`, () => rk.searchTrainBetweenStations('MAS', 'SBC', date));
const runs = (between?.data ?? []).find((t) => String(t.running_days ?? '')[dow(day)] === '1' && /SL|3A|CC/.test(t.classes_of_travel ?? ''));
const no = runs?.train_no ?? '12007';
const cls = /SL/.test(runs?.classes_of_travel ?? '') ? 'SL' : /CC/.test(runs?.classes_of_travel ?? '') ? 'CC' : '3A';
await show(`fare ${no} ${cls}`, () => rk.fareLookup(no, runs?.from_stn_code ?? 'MAS', runs?.to_stn_code ?? 'SBC', date, cls, 'GN'));
await show(`seats ${no} ${cls}`, () => rk.getAvailability(no, runs?.from_stn_code ?? 'MAS', runs?.to_stn_code ?? 'SBC', date, cls, 'GN'));
await show('info 12637', () => rk.getTrainInfo('12637'), 80);
await show(`live 12637 ${ist(-1)}`, () => rk.trackTrainV2('12637', ist(-1)), 80);
await show('delays 12637', () => rk.getTrainDelays('12637'), 80);
const map = await show('live map (first 15 trains)', () => rk.getLiveTrainMap(), 15);
console.log(`live map: count=${map?.data?.count} mapped=${map?.data?.mappedCount} stale=${map?.data?.stale} trains=${map?.data?.trains?.length} bytes=${JSON.stringify(map ?? {}).length}`);
// A made-up PNR shows the error shape only (no real PNR is ever used here).
await show('pnr (made-up number, error shape)', () => rk.checkPNRStatus('1234567890'));
