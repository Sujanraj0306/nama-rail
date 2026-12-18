// Build a compact old timetable from datameet/railways (CC0, 2016).
//   node scripts/build-timetable.mjs [schedules.json] [trains.json]
// With no paths it downloads both files from GitHub. Output: backend/data/timetable2016.json
//   { source, trains: { '12554': [name, classes, [[code, arrMin, depMin], ...]] } }
// arrMin/depMin are minutes after midnight of the day the train starts (day 2 = +1440), -1 = none.
// Only stops where the train halts are kept (origin, terminus, and stations with a dwell), which is
// what change suggestions and the last-resort schedule need, and keeps the file small.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAW = 'https://raw.githubusercontent.com/datameet/railways/master';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../backend/data/timetable2016.json');

async function load(path, name) {
  if (path) return JSON.parse(readFileSync(path, 'utf8'));
  console.log('downloading', name);
  const r = await fetch(`${RAW}/${name}`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}

const hm = (s) => (typeof s === 'string' && /^\d\d:\d\d/.test(s) ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) : -1);

const [schedPath, trainsPath] = process.argv.slice(2);
const rows = await load(schedPath, 'schedules.json');
const trainsGeo = await load(trainsPath, 'trains.json').catch((e) => { console.warn('trains.json unavailable, no classes:', e.message); return { features: [] }; });

const classes = new Map();
for (const f of trainsGeo.features ?? []) {
  const p = f.properties ?? {};
  const c = [p.sleeper && 'SL', p.third_ac && '3A', p.second_ac && '2A', p.first_ac && '1A', p.chair_car && 'CC', p.first_class && 'FC'].filter(Boolean).join(',');
  classes.set(String(p.number), c);
}

const byTrain = new Map();
for (const r of rows) {
  const no = String(r.train_number ?? '');
  if (!/^\d{4,5}$/.test(no) || !r.station_code) continue;
  if (!byTrain.has(no)) byTrain.set(no, { name: r.train_name ?? '', rows: [] });
  byTrain.get(no).rows.push(r);
}

const trains = {};
let kept = 0, dropped = 0, skipped = 0;
for (const [no, t] of [...byTrain].sort((a, b) => a[0].localeCompare(b[0]))) {
  // The source repeats some station rows; keep the first of each.
  const seen = new Set();
  const rs = t.rows.sort((a, b) => a.id - b.id).filter((r) => { const k = `${r.station_code}|${r.arrival}|${r.departure}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const stops = [];
  let day = 0, last = -1;
  for (const [i, r] of rs.entries()) {
    const a = hm(r.arrival), d = hm(r.departure);
    // The day column is missing on some rows: infer it from the clock going backwards.
    const first = a >= 0 ? a : d;
    if (typeof r.day === 'number' && r.day >= 1) day = Math.max(day, r.day - 1);
    else if (first >= 0 && last >= 0 && first < last) day++;
    let arr = a >= 0 ? a + day * 1440 : -1;
    if (d >= 0 && a >= 0 && d < a) day++; // departs after midnight
    let dep = d >= 0 ? d + day * 1440 : -1;
    if (i === 0) arr = -1;
    if (i === rs.length - 1) dep = -1;
    last = d >= 0 ? d : a >= 0 ? a : last;
    const halts = i === 0 || i === rs.length - 1 || (arr >= 0 && dep > arr);
    if (!halts) { dropped++; continue; }
    stops.push([String(r.station_code).toUpperCase(), arr, dep]);
    kept++;
  }
  // Drop trains whose times still go backwards: their rows are out of order and would give wrong times.
  const times = stops.flatMap(([, a, d]) => [a, d]).filter((x) => x >= 0);
  if (stops.length < 2 || times.some((x, i) => i && x < times[i - 1])) { skipped++; continue; }
  trains[no] = [t.name.trim(), classes.get(no) ?? '', stops];
}

mkdirSync(dirname(OUT), { recursive: true });
const json = JSON.stringify({ source: 'datameet/railways schedules.json (CC0), 2016', trains });
writeFileSync(OUT, json);
console.log(`trains ${Object.keys(trains).length} (${skipped} skipped: bad order), halts kept ${kept}, pass-through rows dropped ${dropped}, ${(json.length / 1e6).toFixed(2)} MB -> ${OUT}`);
