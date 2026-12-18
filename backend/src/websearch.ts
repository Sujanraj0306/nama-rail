/**
 * "Rooms near <station>" from a web search API, shown as cards on the stay screen (any station in India).
 * - Provider: Tavily (POST api.tavily.com/search, key in SEARCH_API_KEY) or Serper (SEARCH_PROVIDER=serper). We never
 *   fetch or scrape a search engine's result pages; only the providers' JSON APIs.
 * - Background only: the hotels function (handlers/hotels.ts) runs the search for queued stations; requests read the
 *   cache (WEB#<code>, 12 h) and say `pending` while a search is queued. The API function does not hold the key.
 * - Budget: SEARCH_DAILY_CAP (30) per IST day and SEARCH_MONTHLY_CAP (900) per IST month (Tavily's free plan is 1,000
 *   a month), atomic counters; past a cap the answer is empty with source 'none'.
 * - Honest data: a price is shown only when the result itself shows one in rupees (₹, Rs., INR); other currencies are
 *   ignored and nothing is ever estimated. Social media and video results are dropped; blogs only fill a short list.
 * - One log line per search: `websearch <code> <provider> <status> <n>`; never the key, never the query.
 */
import { get, incr, put } from './db';
import { StationInfo } from './rail';
import { stationQuery } from './places';

export type WebSource = 'tavily' | 'serper' | 'none';
export interface WebResult {
  title: string; url: string; domain: string; iconUrl?: string; snippet: string;
  /** only when the result shows a rupee price; text says it is as shown on the site; night: the site says it is per night */
  price?: { amount: number; text: string; night: boolean };
}
export interface StayWeb { results: WebResult[]; pending: boolean; source: WebSource; checkedAt?: number }
type Row = { results: WebResult[]; source: WebSource; checkedAt: number; ttl: number };

export const TAVILY_URL = 'https://api.tavily.com/search';
export const SERPER_URL = 'https://google.serper.dev/search';
/** Booking and hotel sites: the first search asks only these; a second, open search runs when they give fewer than 3. */
export const BOOKING_DOMAINS = ['oyorooms.com', 'makemytrip.com', 'goibibo.com', 'booking.com', 'agoda.com', 'cleartrip.com', 'fabhotels.com',
  'treebo.com', 'yatra.com', 'ixigo.com', 'easemytrip.com', 'trivago.in', 'tripadvisor.in', 'hotels.com', 'expedia.co.in', 'airbnb.co.in', 'zostel.com'];
/** Other sites that list and book hotels (ranked with the booking sites when the open search finds them). */
const MORE_BOOKING = ['momondo.in', 'momondo.com', 'kayak.co.in', 'trip.com', 'hostelworld.com', 'tripadvisor.com', 'agoda.co.in', 'booking.in'];
const SOCIAL = /(^|\.)(instagram|facebook|fb|youtube|youtu|twitter|x|pinterest|reddit|tiktok|threads|linkedin|quora|sharechat|snapchat)\.[a-z.]+$/;
const BLOG_HOST = /(^|\.)(blogspot\.[a-z.]+|wordpress\.com|medium\.com|substack\.com|tumblr\.com)$|^blogs?\./;
const BLOG_PATH = /(^|\/)(blogs?|articles?|news|stories|story|travel-guides?)(\/|$)/i;

const HOUR = 3_600_000;
const CACHE_MS = 12 * HOUR, CAP_RETRY_MS = HOUR, FAIL_RETRY_MS = 30 * 60_000;
const CALL_MS = 10_000;
const MAX_RESULTS = 8, ENOUGH = 3;

export const searchKey = () => process.env.SEARCH_API_KEY?.trim() || undefined;
export const searchProvider = (): Exclude<WebSource, 'none'> => (process.env.SEARCH_PROVIDER?.trim().toLowerCase() === 'serper' ? 'serper' : 'tavily');
/** Web results are on: the key is here (hotels function, local server), or the stack says it is set (API and tick functions). */
export const webSearchOn = () => !!searchKey() || process.env.WEB_SEARCH_ON === '1';
export const dailyCap = () => Number(process.env.SEARCH_DAILY_CAP) || 30;
export const monthlyCap = () => Number(process.env.SEARCH_MONTHLY_CAP) || 900;
const istDate = (t: number) => new Date(t + 5.5 * HOUR).toISOString().slice(0, 10);
const PK = (code: string) => `WEB#${code}`;
/** DynamoDB TTL deletes late and the local stores never do, so expiry is checked on read. */
const live = (x: Row | undefined) => (x && (x.ttl ?? 0) * 1000 > Date.now() && Array.isArray(x.results) ? x : undefined);

/**
 * 'hotels near <station> railway station', with the city when the current name does not say it in any spelling
 * (places.ts stationQuery: 'hotels near Hazrat Nizamuddin railway station, Delhi'), the same text as the Maps link.
 */
export const roomsQuery = (s: { code: string; name: string }) => `hotels near ${stationQuery(s)}`;

// ---------- parsing (pure) ----------

const RUPEE = /(₹|\bRs\.?|\bINR)\s?(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?(?!\d|,\d)/gi;
/** Right after the amount: taxes, discounts, or a price per something other than a night (month, hour, person, bed). */
const NOT_A_ROOM_PRICE_AFTER = /^\s*(?:\+\s*)?(?:taxes|tax\b|fees?\b|off\b|discount|cashback|savings?\b|saved\b|extra\b)/i;
const PER_SOMETHING_ELSE = /^\s*(?:\/|per\b|a\b|an\b|each\b)\s*(?:month|mo|mth|hour|hr|hrs|person|persons|pax|head|bed|week|wk|year|yr|km|seat|ticket)\b/i;
/** Right before it: a bound ('under ₹1,000'), a saving, a tax. */
const NOT_A_ROOM_PRICE_BEFORE = /(\+|\bsave|\bsaving|\boff|\bupto|\bup to|\bdiscount of|\bcashback of|\bunder|\bbelow|\bless than|\bwithin|\bmax|\bmaximum|\btax|\btaxes|\bgst|\bbudget of)\s*[:-]?\s*$/i;
/** The sentence the amount is in is about travel, not rooms ('Flights Chennai to Bengaluru from ₹2,199'). */
const ABOUT_SOMETHING_ELSE = /\b(flights?|air ?fares?|airlines?|fares?|tickets?)\b/i;
/** Signs of a nightly room price: 'from', 'starting @', 'per night', 'onwards'. */
const ROOM_BEFORE = /(\bfrom|\bstarting(?: at| from)?|\bstarts? (?:at|from)|@|\bjust|\bonly|\bprice|\btariff|\brates?)\s*[:-]?\s*$/i;
const ROOM_AFTER = /^\s*(?:(?:\/|per\b|a\b)\s*(?:night|nt|room)\b|onwards\b)/i;
/** The site itself says the price is per night ('₹1,500 per night', '/night', 'nightly from ₹900'). */
const NIGHT_AFTER = /^\s*(?:\/|per\b|a\b|for\s+(?:a|one|1)\b)\s*(?:night|nt)\b/i;
const NIGHT_BEFORE = /\b(?:per|a|one|1)\s+night\b[^.₹]*$|\bnightly\b[^.₹]*$/i;
const MIN_PRICE = 200, MAX_PRICE = 50_000;

/**
 * A room price in rupees in the text, as the site shows it: the first one that reads as a nightly room price ('from',
 * 'starting @', 'per night', 'onwards'), else the first plain amount. Never an amount in another currency (R$, $, €),
 * a tax or discount, a bound ('under ₹1,000'), a price per month, hour, person or bed, or one in a sentence about
 * flights, fares or tickets.
 */
export function parsePrice(text: string): number | undefined {
  return priceOf(text)?.amount;
}

/** parsePrice with whether the site says the price is per night (only then the card says "/ night"). */
export function priceOf(text: string): { amount: number; night: boolean } | undefined {
  const str = String(text ?? '');
  let plain: { amount: number; night: boolean } | undefined;
  for (const m of str.matchAll(RUPEE)) {
    const at = m.index ?? 0, end = at + m[0].length;
    const before = str.slice(Math.max(0, at - 24), at), after = str.slice(end, end + 24);
    if (NOT_A_ROOM_PRICE_BEFORE.test(before) || NOT_A_ROOM_PRICE_AFTER.test(after) || PER_SOMETHING_ELSE.test(after)) continue;
    const sentence = str.slice(Math.max(0, at - 80), at).split(/[!?|;\n•·]|\.\s|\s[-–—]\s/).pop() ?? '';
    if (ABOUT_SOMETHING_ELSE.test(sentence)) continue;
    const n = Number(m[2].replace(/,/g, ''));
    if (!Number.isFinite(n) || n < MIN_PRICE || n > MAX_PRICE) continue;
    const p = { amount: n, night: NIGHT_AFTER.test(after) || NIGHT_BEFORE.test(before) };
    if (ROOM_BEFORE.test(before) || ROOM_AFTER.test(after)) return p;
    plain ??= p;
  }
  return plain;
}
export const priceText = (n: number, night = true) => `from ₹${n.toLocaleString('en-IN')}${night ? ' / night' : ''} (as shown on the site)`;

const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } };
const onDomain = (h: string, list: string[]) => list.some((d) => h === d || h.endsWith('.' + d));
/** 'in.hotels.com' -> 'hotels', 'google.com.ng' -> 'google', 'momondo.in' -> 'momondo' (drops short suffix labels). */
export function brandOf(domain: string) {
  const labels = domain.split('.');
  while (labels.length > 1 && labels[labels.length - 1].length <= 3) labels.pop();
  return labels[labels.length - 1].replace(/[^a-z0-9]/g, '');
}
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** HTML entities some providers leave in titles and snippets ('india &gt; lucknow'): decoded, &amp; last. */
const ENTITIES: [RegExp, string][] = [[/&lt;/gi, '<'], [/&gt;/gi, '>'], [/&quot;/gi, '"'], [/&#0*39;|&#x0*27;|&apos;/gi, "'"], [/&nbsp;|&#0*160;/gi, ' '], [/&amp;/gi, '&']];
export const decodeEntities = (s: string) => ENTITIES.reduce((x, [re, to]) => x.replace(re, to), s);
const text = (s: unknown) => decodeEntities(String(s ?? '')).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const cap = (s: string, n: number) => (s.length <= n ? s : s.slice(0, n).replace(/\s+\S*$/, '') + '…');

/** 'Hotel X - Booking.com' -> 'Hotel X', 'Hotels near Y | MakeMyTrip' -> 'Hotels near Y': drops a trailing site name. */
export function cleanTitle(title: string, domain: string): string {
  let t = text(title);
  const brand = brandOf(domain);
  for (let i = 0; i < 2 && brand.length >= 3; i++) {
    const m = t.match(/^(.*\S)\s+[|\-–—┆·•]\s+([^|\-–—┆·•]{1,40})$/);
    if (!m || !squash(m[2]).includes(brand)) break;
    t = m[1];
  }
  return cap(t, 110);
}

/** Prices in other currencies (R$ 132 /night, US$ 30, € 25): left out of the snippet, as the cards show rupees only. */
const FOREIGN_PRICE = /(?:R\$|US\$|A\$|C\$|\$|€|£|¥)\s?\d[\d,.]*(?:\s*\/\s*(?:night|nt))?/gi;
/**
 * Booking-page clutter a search engine copies into snippets: the site's own search box (dates of someone else's search,
 * 'Wed, 16 Dec – Thu, 17 Dec', '1 Room, 1 Guest'), 'Login / Signup', call-centre numbers, 'Near me'.
 */
const DAY = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const CLUTTER = [
  new RegExp(`\\b${DAY},?\\s+\\d{1,2}\\s+[A-Z][a-z]{2}\\s*[–—-]\\s*${DAY},?\\s+\\d{1,2}\\s+[A-Z][a-z]{2}\\b`, 'g'),
  /\b\d+\s+Rooms?,?\s+\d+\s+(?:Guests?|Adults?)\b/gi, /\bLog ?in\s*\/\s*Sign ?up\b/gi, /\bCall us to Book now\b/gi, /\bNear me\b/gi, /\bSearch\s+en\b/g,
  /(?:\+91[\s-]?)?\b0?\d{3,4}[\s-]\d{6,8}\b/g,
];
/** Search snippet as plain text: no markdown headings, footnote marks, line breaks, non-rupee prices or page clutter. */
export function cleanSnippet(s: string) {
  let t = decodeEntities(String(s ?? '')).replace(/^#+\s*/gm, '').replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]/g, '').replace(/[*_`>]+/g, ' ').replace(FOREIGN_PRICE, ' ');
  for (const re of CLUTTER) t = t.replace(re, ' ');
  return cap(text(t).replace(/^[\s,.;:|·–—-]+/, ''), 220);
}

export type RawResult = { title?: string; url?: string; content?: string; favicon?: string };
type Kind = 'booking' | 'listing' | 'blog';
function kindOf(url: string, h: string): Kind | 'social' {
  if (SOCIAL.test(h)) return 'social';
  let path = '';
  try { path = new URL(url).pathname; } catch { /* checked by the caller */ }
  if (BLOG_HOST.test(h) || BLOG_PATH.test(path)) return 'blog';
  return onDomain(h, BOOKING_DOMAINS) || onDomain(h, MORE_BOOKING) ? 'booking' : 'listing';
}

/** Pages about train, flight or bus tickets (a booking site's 'Kanpur to Lucknow trains' page) are not rooms. */
const NOT_ROOMS = /(^|\/)(indian-railways|trains?|flights?|bus(es)?)(\/|-|$)|\b(trains?|time ?table|pnr|flights?|bus tickets?)\b/i;
const ROOMS = /\b(hotels?|rooms?|stays?|lodges?|guest ?houses?|hostels?|inns?|resorts?|oyo|homestays?)\b/i;
/** Cards per site: one site cannot fill the list (7 of 8 from one site buried the walkable hotels). */
const PER_DOMAIN = 2;

/**
 * Results for the cards: booking sites first, then other hotel listings, then blogs (only while fewer than 3 listings);
 * no social media or video, no pages about train, flight or bus tickets; one card per link, at most 2 per site (more
 * only to reach 3 cards); at most 8. Keeps the provider's order inside each group.
 */
export function shapeResults(raw: RawResult[]): WebResult[] { return shape(raw, true); }

function shape(raw: RawResult[], fill: boolean): WebResult[] {
  const seen = new Set<string>();
  const groups: Record<Kind, WebResult[]> = { booking: [], listing: [], blog: [] };
  for (const r of raw) {
    const url = String(r?.url ?? '').trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    const domain = host(url);
    if (!domain) continue;
    const kind = kindOf(url, domain);
    if (kind === 'social') continue;
    const rawTitle = text(r.title), content = String(r.content ?? '');
    const title = cleanTitle(rawTitle, domain);
    if (!title) continue;
    let path = '';
    try { path = decodeURIComponent(new URL(url).pathname); } catch { /* keep '' */ }
    if (NOT_ROOMS.test(`${path} ${rawTitle}`) && !ROOMS.test(rawTitle)) continue;
    seen.add(url);
    const price = priceOf(rawTitle) ?? priceOf(content);
    const icon = typeof r.favicon === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(r.favicon) ? r.favicon : undefined;
    groups[kind].push({ title, url, domain, ...(icon ? { iconUrl: icon } : {}), snippet: cleanSnippet(content), ...(price ? { price: { amount: price.amount, text: priceText(price.amount, price.night), night: price.night } } : {}) });
  }
  const listings = [...groups.booking, ...groups.listing];
  const all = listings.length >= ENOUGH ? listings : [...listings, ...groups.blog];
  const per = new Map<string, number>(), kept: WebResult[] = [], extra: WebResult[] = [];
  for (const r of all) {
    const n = per.get(r.domain) ?? 0;
    per.set(r.domain, n + 1);
    (n < PER_DOMAIN ? kept : extra).push(r);
  }
  // a site's third card only when the list would otherwise be shorter than 3 (in the provider's order)
  if (fill && kept.length < ENOUGH) kept.push(...extra.slice(0, ENOUGH - kept.length));
  return all.filter((r) => kept.includes(r)).slice(0, MAX_RESULTS);
}

// ---------- providers ----------

type Call = { status: string; list?: RawResult[] };
async function send(url: string, headers: Record<string, string>, body: unknown, ms: number): Promise<{ status: string; json?: any }> {
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    const status = String(r.status ?? 200);
    if (!r.ok) return { status };
    try { return { status, json: await r.json() }; } catch { return { status: `${status}/nojson` }; }
  } catch (e: any) {
    return { status: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'error' };
  }
}

async function tavily(key: string, query: string, domains: string[] | undefined, ms: number): Promise<Call> {
  const body = { query, max_results: 10, search_depth: 'basic', include_favicon: true, country: 'india', ...(domains ? { include_domains: domains } : {}) };
  const r = await send(TAVILY_URL, { authorization: `Bearer ${key}` }, body, ms);
  if (!r.json) return { status: r.status };
  const list = Array.isArray(r.json?.results) ? r.json.results : [];
  return { status: r.status, list: list.map((x: any) => ({ title: x?.title, url: x?.url, content: x?.content, favicon: x?.favicon })) };
}

async function serper(key: string, query: string, _domains: string[] | undefined, ms: number): Promise<Call> {
  const r = await send(SERPER_URL, { 'X-API-KEY': key }, { q: query, gl: 'in', hl: 'en', num: 10 }, ms);
  if (!r.json) return { status: r.status };
  const list = Array.isArray(r.json?.organic) ? r.json.organic : [];
  return { status: r.status, list: list.map((x: any) => ({ title: x?.title, url: x?.link, content: x?.snippet, favicon: x?.favicon })) };
}

/** Reserve one search: today's and this month's counters (IST), atomic. False at either cap or when the counter fails. */
export async function takeSearch(now = Date.now()): Promise<boolean> {
  const d = istDate(now), sec = Math.floor(now / 1000);
  try {
    if ((await incr('WEBSEARCH', `D#${d}`, { below: dailyCap(), ttl: sec + 3 * 86400 })) === null) return false;
    return (await incr('WEBSEARCH', `M#${d.slice(0, 7)}`, { below: monthlyCap(), ttl: sec + 40 * 86400 })) !== null;
  } catch { return false; }
}

export type SearchOutcome = { results: WebResult[]; source: WebSource; status: 'ok' | 'nokey' | 'cap' | 'fail' };

/**
 * Search the web for rooms near the station: booking sites first; when they give fewer than 3 cards, one open search
 * (Tavily). Serper has no domain filter, so it is one open search. Never throws.
 */
export async function searchRooms(s: StationInfo, deadline = Date.now() + 2 * CALL_MS): Promise<SearchOutcome> {
  const key = searchKey();
  if (!key) return { results: [], source: 'none', status: 'nokey' };
  const provider = searchProvider();
  const run = provider === 'serper' ? serper : tavily;
  const query = roomsQuery(s);
  const passes: (string[] | undefined)[] = provider === 'serper' ? [undefined] : [BOOKING_DOMAINS, undefined];
  const raw: RawResult[] = [];
  let answered = false, status: SearchOutcome['status'] = 'fail';
  for (const domains of passes) {
    const left = deadline - Date.now();
    if (left < 500) break;
    if (!(await takeSearch())) { console.log(`websearch ${s.code} ${provider} cap 0`); if (!answered) status = 'cap'; break; }
    let r: Call;
    try { r = await run(key, query, domains, Math.min(CALL_MS, left)); } catch { r = { status: 'error' }; }
    console.log(`websearch ${s.code} ${provider} ${r.status} ${r.list?.length ?? 0}`);
    if (!r.list) break;
    answered = true;
    raw.push(...r.list);
    if (shape(raw, false).length >= ENOUGH) break; // 3 cards from at least 2 sites, else the open search too
  }
  return answered ? { results: shapeResults(raw), source: provider, status: 'ok' } : { results: [], source: 'none', status };
}

// ---------- cache, queue side and request side ----------

export const webCached = async (code: string) => live(await get<Row>(PK(code), 'LIST').catch(() => undefined));

/** Hotels function: search for a queued station unless a fresh answer is cached. Failures and caps are cached briefly. */
export async function prefetchWeb(s: StationInfo, deadline = Date.now() + 2 * CALL_MS): Promise<void> {
  try {
    if (await webCached(s.code)) return;
    const r = await searchRooms(s, deadline);
    const now = Date.now();
    const keep = r.status === 'ok' ? CACHE_MS : r.status === 'fail' ? FAIL_RETRY_MS : CAP_RETRY_MS;
    await put({ pk: PK(s.code), sk: 'LIST', results: r.results, source: r.source, checkedAt: now, ttl: Math.floor((now + keep) / 1000) });
  } catch { /* fail soft: the station stays without web results */ }
}

/** What the stay screen shows: the cached answer, or pending while the hotels function has the station queued. */
export function webView(row: Row | undefined, queued: boolean): StayWeb {
  if (!row) return { results: [], pending: queued, source: 'none' };
  return { results: row.results, pending: false, source: row.source, ...(row.source !== 'none' ? { checkedAt: row.checkedAt } : {}) };
}
