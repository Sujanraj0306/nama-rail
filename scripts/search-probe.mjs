// One Tavily search for hotels near a station; prints the raw answer (no key) so the hotel cards can be built against it.
const key = process.env.SEARCH_API_KEY ?? '';
if (!key) { console.log('SEARCH_API_KEY not set'); process.exit(0); }
const r = await fetch('https://api.tavily.com/search', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
  body: JSON.stringify({ query: 'rooms near Chennai Central railway station price per night', max_results: 8, search_depth: 'basic', include_favicon: true, country: 'india' }),
  signal: AbortSignal.timeout(20000),
});
const t = await r.text();
console.log(`=== tavily ${r.status}`);
console.log(t.slice(0, 20000));
