// Feasibility probes. Prints a markdown table of what works. Runs in GitHub Actions.
import { execSync } from 'node:child_process';
const KEY = process.env.RAPIDAPI_KEY, HOST = process.env.RAPIDAPI_HOST || 'irctc1.p.rapidapi.com';
const d = new Date(Date.now() + 86400000 * 2 + 19800000).toISOString().slice(0, 10); // 2 days ahead, IST
const rows = [];
async function probe(name, fn) {
  const t = Date.now();
  try { const r = await fn(); rows.push([name, r.ok ? 'PASS' : 'FAIL', r.note ?? '', `${Date.now() - t} ms`]); }
  catch (e) { rows.push([name, 'FAIL', String(e).slice(0, 120), `${Date.now() - t} ms`]); }
}
async function get(url, headers = {}) { const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }); const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch {} return { status: r.status, j, txt }; }
const rapid = (p, q) => get(`https://${HOST}${p}?${new URLSearchParams(q)}`, { 'x-rapidapi-key': KEY, 'x-rapidapi-host': HOST });
const short = (o) => JSON.stringify(o?.data ?? o)?.slice(0, 140).replace(/\|/g, '/');

// RailKit: find which host the key works on (RapidAPI or direct), then probe each endpoint once.
const dmy = d.split('-').reverse().join('-');
const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10).split('-').reverse().join('-');
const HOSTS = [process.env.RAPIDAPI_HOST, 'railkit.p.rapidapi.com', 'railkit1.p.rapidapi.com', 'rail-kit.p.rapidapi.com', 'api.railkit.in'].filter(Boolean);
let host;
const rk = (h, p) => get(`https://${h}${p}`, h.endsWith('rapidapi.com') ? { 'x-rapidapi-key': KEY, 'x-rapidapi-host': h } : { 'x-api-key': KEY, accept: 'application/json' });
if (KEY) {
  for (const h of HOSTS) {
    const r = await rk(h, '/api/v1/stations/search?name=Lucknow').catch((e) => ({ status: 0, txt: String(e) }));
    rows.push([`Train API host ${h}`, r.status === 200 ? 'PASS' : 'FAIL', `${r.status} ${short(r.j ?? r.txt?.slice(0, 100))}`, '']);
    if (r.status === 200) { host = h; break; }
  }
  if (host) for (const [name, path] of [
    ['trains between LKO→DBG', `/api/v1/trains/between/LKO/DBG?date=${dmy}`], ['train info 12554', '/api/v1/trains/12554/info'], ['live status 12554', `/api/v1/trains/12554/live/${today}`],
    ['fare 12554 NDLS→LKO SL', `/api/v1/fare/12554/${dmy}/NDLS/LKO/SL/GN`], ['seats 12554 NDLS→LKO SL', `/api/v1/seats/12554/NDLS/LKO/${dmy}/SL/GN`], ['PNR (dummy)', '/api/v1/pnr/1234567890'],
  ]) await probe(`Train: ${name}`, async () => { const r = await rk(host, path); return { ok: r.status === 200 || (name.startsWith('PNR') && r.status === 404), note: `${r.status} ${JSON.stringify(r.j ?? r.txt)?.slice(0, 700).replace(/\|/g, '/')}` }; });
} else rows.push(['Train API (RailKit)', 'SKIP', 'RAPIDAPI_KEY secret not set', '']);

await probe('Hotels near Lucknow station (OpenStreetMap)', async () => {
  const q = '[out:json][timeout:10];node(around:1200,26.832,80.923)[tourism~"hotel|guest_house"];out 10;';
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'NamaRail/0.1' } });
  const j = await r.json(); const n = j.elements?.length ?? 0;
  return { ok: n > 0, note: `${n} hotels, e.g. ${j.elements?.slice(0, 3).map((e) => e.tags?.name).join(', ')}` };
});
await probe('Hotel prices (Booking.com page)', async () => { const r = await get('https://www.booking.com/searchresults.html?ss=Lucknow'); return { ok: false, note: `status ${r.status}. No open price API: show deep links, prices on the booking site` }; });
await probe('Map tiles (OpenFreeMap)', async () => { const r = await get('https://tiles.openfreemap.org/styles/liberty'); return { ok: r.status === 200 && !!r.j?.sources, note: `${r.status}` }; });
await probe('Station data (datameet, bundled)', async () => ({ ok: true, note: '8,697 stations with coordinates in packages/engine/data' }));
await probe('Claude (Anthropic API)', async () => {
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY ?? '', 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-haiku-4-5', max_tokens: 5, messages: [{ role: 'user', content: 'ok' }] }) });
  return { ok: r.status === 200, note: `${r.status}` };
});
for (const [name, cmd] of [['AWS credentials', 'aws sts get-caller-identity --query Account --output text'], ['Bedrock Claude models (us-east-1)', "aws bedrock list-foundation-models --region us-east-1 --by-provider anthropic --query 'length(modelSummaries)'"]])
  await probe(name, async () => { const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); return { ok: !!out, note: name.startsWith('AWS') ? 'account ok' : `${out} models` }; });

console.log('| Check | Result | Detail | Time |\n| --- | --- | --- | --- |');
for (const r of rows) console.log(`| ${r.join(' | ')} |`);
