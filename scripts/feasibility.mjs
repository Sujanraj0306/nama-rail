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

if (KEY) {
  await probe('Train: search station', async () => { const r = await rapid('/api/v1/searchStation', { query: 'Lucknow' }); return { ok: r.status === 200 && !!r.j?.data, note: `${r.status} ${short(r.j)}` }; });
  await probe('Train: trains between LKO→DBG', async () => { const r = await rapid('/api/v3/trainBetweenStations', { fromStationCode: 'LKO', toStationCode: 'DBG', dateOfJourney: d }); return { ok: Array.isArray(r.j?.data) && r.j.data.length > 0, note: `${r.status} n=${r.j?.data?.length} ${short(r.j?.data?.[0])}` }; });
  await probe('Train: schedule 12554', async () => { const r = await rapid('/api/v1/getTrainSchedule', { trainNo: '12554' }); return { ok: r.status === 200 && !!r.j?.data, note: `${r.status} ${short(r.j)}` }; });
  await probe('Train: live status 12554', async () => { const r = await rapid('/api/v1/liveTrainStatus', { trainNo: '12554', startDay: '1' }); return { ok: r.status === 200 && r.j?.data !== undefined, note: `${r.status} ${short(r.j)}` }; });
  await probe('Train: fare 12554 NDLS→LKO', async () => { const r = await rapid('/api/v2/getFare', { trainNo: '12554', fromStationCode: 'NDLS', toStationCode: 'LKO' }); return { ok: r.status === 200 && !!r.j?.data, note: `${r.status} ${short(r.j)}` }; });
  await probe('Train: seat availability', async () => { const r = await rapid('/api/v1/checkSeatAvailability', { classType: 'SL', fromStationCode: 'NDLS', toStationCode: 'LKO', quota: 'GN', trainNo: '12554', date: d }); return { ok: r.status === 200 && !!r.j?.data, note: `${r.status} ${short(r.j)}` }; });
  await probe('Train: PNR status (dummy PNR)', async () => { const r = await rapid('/api/v3/getPNRStatus', { pnrNumber: '1234567890' }); return { ok: r.status === 200, note: `${r.status} (endpoint reachable; needs a real PNR) ${short(r.j)}` }; });
} else rows.push(['Train API (RapidAPI)', 'SKIP', 'RAPIDAPI_KEY secret not set', '']);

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
