/**
 * WhatsApp bot: the second front door. The WhatsApp number is the identity (accounts.ts); a trip code (NR-XXXX) still
 * links a number to one trip without an account.
 *
 * Order for each message: sign-in code (auth.ts) → STOP / START → trip code → unknown number (log-in link) → tapped
 * buttons and list rows → a PNR we were waiting for → greeting (or the number's first message) → a free-text question.
 * The model (llm.ask) only sorts a question into an intent and a trip; every answer comes from the engine, the trip view
 * or the recovery data, in one or two lines plus a link to the right screen. Every outgoing text goes through scrub():
 * no PNRs, coach/berth or passenger names.
 *
 * Rows: WACONV#<hash> / META  conversation state { await?: 'pnr', focus?: token } for 30 minutes
 *       WAMSG#<hash> / META   message ids already handled (Meta retries a webhook that answers slowly)
 *       PHONE#<digits> / META a trip code's link { token, waLastInbound?, optOut? } (numbers without an account)
 * Numbers are hashed in these keys so nothing outlives an account deletion with the number in it.
 */
import { createHash } from 'node:crypto';
import { ConnectionResult, extractPnrs, istTime, latest, Level, levelName, Observation, projectDelay, scrub, Stop } from '@nama/engine';
import { get, incr, put } from './db';
import { getUser, linkTrip, myTrips, tripSummary, upsertUser, type User } from './accounts';
import { handleLoginMessage } from './auth';
import { ask } from './llm';
import { getAppUrl } from './notify';
import { maskPhone, normalisePhone } from './privacy';
import { station, TripLeg, within } from './rail';
import { buildRecovery, hotelsCached, queueHotels } from './recovery';
import { createTrip, evaluate, familyToken, load, TripMeta, tripNow, trackingStarted, UserError, view } from './trips';
import { Incoming, sendButtons, sendList, sendText, viaTwilioNow } from './whatsapp';

const M = 60_000, H = 3_600_000, IST = 5.5 * H;
const CONV_MS = 30 * M;

export const MENU = [{ id: 'menu:track', title: 'Track my trip' }, { id: 'menu:add', title: 'Add a PNR' }, { id: 'menu:help', title: 'Other questions' }];
export const INTENTS = ['status', 'where', 'late', 'connection', 'eta_station', 'next_trains', 'hotels', 'refund', 'family_link', 'stop', 'start', 'help'] as const;
export type Intent = (typeof INTENTS)[number];

// no \b: it does not work after Devanagari letters; the whole message must be the greeting
const GREETING = /^\s*(hi+|hello+|hey+|hlo|helo|namaste|namaskar|namaskaar|नमस्ते|नमस्कार|menu|start over|good (morning|evening|afternoon|night))[\s!.,?🙏]*$/iu;
const STOP = /^\s*(stop|unsubscribe|stop alerts)\s*[.!]*\s*$/i;
const START = /^\s*(start|resume|start alerts)\s*[.!]*\s*$/i;
// new codes have 8 characters; 4-character codes from older trips still work until those trips end
const CODE = /\bNR-[A-Z0-9]{4}(?:[A-Z0-9]{4})?\b/i;
/** Wrong trip codes allowed per number per day: a code must not be guessable by trying. */
const MAX_WRONG_CODES = 5;
const HELP = 'Ask me about your trip, for example:\n• How late is my train?\n• Where is my train?\n• Will I make my connection?\n• When do I reach Lucknow?\n• Next trains · Hotels · Refund · Family link\nSend STOP to stop alerts.';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
/** Sign-in and account writes trust the number only when Meta's signature is checked (WA_APP_SECRET), or locally. */
/** The sender is proven: Meta's signed webhook, a Twilio-signed one (viaTwilio), or a local run. */
const trusted = () => !!process.env.WA_APP_SECRET || !!process.env.LOCAL_DB || viaTwilioNow();
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(\-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
const nm = (code: string, fallback?: string) => { const n = station(code)?.name ?? fallback; return n ? titleCase(n) : code; };
const EMOJI: Record<Level, string> = { green: '🟢', amber: '🟡', orange: '🟠', red: '🔴' };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Fri 25 Dec" in IST */
export const dayLabel = (t: number) => { const d = new Date(t + IST); return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
export function fmtDelay(m: number): string {
  if (m <= 0) return 'on time';
  const h = Math.floor(m / 60), r = m % 60;
  return h ? `${h} h${r ? ` ${r} min` : ''} late` : `${r} min late`;
}
function inLabel(ms: number): string {
  const m = Math.max(1, Math.round(ms / M));
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  return h < 36 ? `${h} h` : `${Math.round(h / 24)} days`;
}

interface PhoneLink { pk: string; sk: string; token: string; waLastInbound?: number; optOut?: boolean; ttl?: number }
interface Conv { await?: 'pnr'; focus?: string }
interface Ctx { m: Incoming; d: string; phone: string; user?: User; link?: PhoneLink; trips: TripMeta[]; conv?: Conv; appUrl: string; now: number }

// ---- sending: everything through scrub() ----
const say = (c: Ctx, text: string) => sendText(c.d, scrub(text));
const menu = (c: Ctx, text: string) => sendButtons(c.d, scrub(text), MENU);

// ---- state ----
const convKey = (d: string) => ({ pk: `WACONV#${hash(d)}`, sk: 'META' });
async function getConv(d: string): Promise<Conv | undefined> {
  const r = await get<Conv & { exp: number }>(convKey(d).pk, 'META');
  return r && r.exp > Date.now() ? { await: r.await, focus: r.focus } : undefined;
}
async function setConv(c: Ctx, conv: Conv) {
  const exp = Date.now() + CONV_MS;
  c.conv = conv;
  await put({ ...convKey(c.d), ...conv, exp, ttl: Math.floor(exp / 1000) + 60 });
}
/** True the first time a message id is seen. */
async function firstDelivery(id: string): Promise<boolean> {
  const k = { pk: `WAMSG#${hash(id)}`, sk: 'META' };
  if (await get(k.pk, k.sk)) return false;
  await put({ ...k, ttl: Math.floor(Date.now() / 1000) + 86400 });
  return true;
}
const followTtl = (t: TripMeta) => Math.max(Math.floor(Date.now() / 1000) + 30 * 86400, Math.floor(lastArr(t) / 1000) + 2 * 86400);

// ---- trips ----
const firstDep = (t: TripMeta) => Math.min(...t.legs.map((l) => l.schedDep));
const lastArr = (t: TripMeta) => Math.max(...t.legs.map((l) => l.schedArr));
const ended = (t: TripMeta) => !t.legs.length || tripNow(t) > lastArr(t) + 6 * H;
const started = (t: TripMeta) => tripNow(t) >= firstDep(t);

/** The number's trips that are on the way or still to come: its account's, plus the trip its trip code links. */
async function tripsFor(phone: string, link: PhoneLink | undefined): Promise<TripMeta[]> {
  const tokens = trusted() ? (await myTrips(phone)).map((x) => x.token) : [];
  if (link?.token && !tokens.includes(link.token)) tokens.push(link.token);
  const out: TripMeta[] = [];
  for (const tok of tokens) { const t = await load(tok); if (t && !ended(t)) out.push(t); }
  // on the way first, then by departure
  return out.sort((a, b) => Number(started(b)) - Number(started(a)) || firstDep(a) - firstDep(b));
}
const shortName = (code: string) => nm(code).replace(/\s+(Jn|Junction)$/i, '');
const tripTitle = (t: TripMeta) => `${shortName(t.legs[0].from)} → ${shortName(t.legs[t.legs.length - 1].to)}`;
function whenLabel(t: TripMeta): string {
  const now = tripNow(t);
  if (now >= lastArr(t)) return 'arrived';
  if (now >= firstDep(t)) return 'on the way';
  return `starts in ${inLabel(firstDep(t) - now)}`;
}

/** The trip a question is about: the one it names, else the one picked last, else the one on the way, else the next. */
function pickTrip(c: Ctx, idx?: number | null, text = ''): TripMeta | undefined {
  if (idx && c.trips[idx - 1]) return c.trips[idx - 1];
  const named = c.trips.filter((t) => tripStations(t).some((s) => stationIn(text, s.code, s.name) > 0));
  if (named.length === 1) return named[0];
  return c.trips.find((t) => t.token === c.conv?.focus) ?? c.trips[0];
}

// ---- reading a trip: everything from the engine's evaluation and the view ----
type Ev = Awaited<ReturnType<typeof evaluate>>;
type View = ReturnType<typeof view>;

/** The leg the passenger is on (or waiting for): the first one not yet reached. */
function currentLeg(t: TripMeta, ev: Ev): { leg: TripLeg; i: number; o?: Observation } {
  for (let i = 0; i < t.legs.length; i++) {
    const leg = t.legs[i], o = latest(ev.obs, leg.trainNo, ev.now);
    const arr = leg.arrivedAt ?? o?.arrivedAt ?? leg.schedArr + Math.max(0, o?.delayMin ?? 0) * M;
    if (ev.now < arr) return { leg, i, o };
  }
  const i = t.legs.length - 1;
  return { leg: t.legs[i], i, o: latest(ev.obs, t.legs[i].trainNo, ev.now) };
}

/** Where the train is, from its timetable moved by the current delay: "is between Kanpur Central and Lucknow Jn". */
export function whereText(leg: TripLeg, o: Observation | undefined, now: number): string {
  const d = Math.max(0, o?.delayMin ?? 0) * M;
  const dep = o?.departedAt ?? leg.schedDep + d;
  if (now < dep) return `has not left ${nm(leg.from)} yet (due ${istTime(dep)})`;
  if (now >= (leg.arrivedAt ?? o?.arrivedAt ?? leg.schedArr + d)) return `has reached ${nm(leg.to)}`;
  const s = leg.stops ?? [];
  for (let k = 0; k < s.length; k++) {
    const a = s[k].arr ?? s[k].dep, b = s[k].dep ?? s[k].arr;
    if (a === undefined || b === undefined) continue;
    if (now >= a + d && now <= b + d) return `is at ${nm(s[k].code, s[k].name)}`;
    const nx = s[k + 1], na = nx ? nx.arr ?? nx.dep : undefined;
    if (nx && na !== undefined && now > b + d && now < na + d) return `is between ${nm(s[k].code, s[k].name)} and ${nm(nx.code, nx.name)}`;
  }
  return `is on the way to ${nm(leg.to)}`;
}

/** The change that matters now: the first one at risk (not after an already broken one), else the next one ahead. */
function focusConnection(v: View, from = 0): ConnectionResult | undefined {
  const cs = v.connections.filter((c) => !c.dependsOnPlanB);
  return cs.find((c) => c.level !== 'green') ?? cs.find((c) => c.index >= from) ?? cs[cs.length - 1];
}
const checked = (o?: Observation) => (o ? `checked ${istTime(o.at)}` : '');
const note = (v: View) => (v.dataNote ? ` (${v.dataNote})` : '');
const noLive = (t: TripMeta, v: View) => `${t.demo ? '' : ' No live reading yet.'}${note(v)}`;

/** One or two lines: the colour of the change, decide-by time, where the train is and how late. */
function statusLines(t: TripMeta, ev: Ev, v: View): string {
  const demo = t.demo ? 'Demo trip (sample data). ' : '';
  const now = ev.now, first = t.legs[0], last = t.legs[t.legs.length - 1];
  if (!ev.obs.length && now < first.schedDep - 30 * M) {
    const tr = trackingStarted(t) ? '' : '\nTracking starts 2 h before the train.';
    return `${demo}${tripTitle(t)}, ${dayLabel(first.schedDep)}: train ${first.trainNo} leaves ${nm(first.from)} at ${istTime(first.schedDep)} (in ${inLabel(first.schedDep - now)}).${tr}`;
  }
  const cur = currentLeg(t, ev);
  if (cur.i === t.legs.length - 1 && whereText(cur.leg, cur.o, now).startsWith('has reached')) return `${demo}You have reached ${nm(last.to)}.`;
  const c = focusConnection(v, cur.i);
  const head = c
    ? `${EMOJI[c.level]} ${levelName(c.level)} · change at ${nm(c.at)}${c.decideBy ? `. Decide by ${istTime(c.decideBy)}` : ''}.`
    : `🚆 On the way to ${nm(last.to)}.`;
  const delay = cur.o ? `, ${fmtDelay(cur.o.delayMin)} (${checked(cur.o)}).` : `.${noLive(t, v)}`;
  return `${demo}${head}\nTrain ${cur.leg.trainNo} ${whereText(cur.leg, cur.o, now)}${delay}`;
}

/** A trip of another account (followed with its code) gets the read-only family link: the trip link can change it. */
const theirs = (c: Ctx, t: TripMeta) => !!t.owner && t.owner !== c.phone && !!t.family;
const tripLink = (c: Ctx, t: TripMeta) => (theirs(c, t) ? `${c.appUrl}/f/${t.family}` : `${c.appUrl}/t/${t.token}`);
const recoveryLink = (c: Ctx, t: TripMeta) => (theirs(c, t) ? tripLink(c, t) : `${c.appUrl}/t/${t.token}/recovery`);

/** Stations of a trip where a question may point: boarding, every stop, change stations, the end. */
function tripStations(t: TripMeta): { code: string; name?: string; legIdx: number; stop?: Stop; getDown: boolean }[] {
  const out: { code: string; name?: string; legIdx: number; stop?: Stop; getDown: boolean }[] = [];
  t.legs.forEach((l, i) => {
    out.push({ code: l.to, legIdx: i, stop: l.stops?.find((s) => s.code === l.to), getDown: true });
    for (const s of l.stops ?? []) if (s.code !== l.to) out.push({ code: s.code, name: s.name, legIdx: i, stop: s, getDown: false });
    if (!l.stops?.some((s) => s.code === l.from)) out.push({ code: l.from, legIdx: i, getDown: false });
  });
  return out;
}
const GENERIC = new Set(['jn', 'junction', 'cantt', 'city', 'road', 'central', 'halt', 'terminus', 'new', 'old', 'nr']);
/** How well `text` names this station: words of its name it contains (generic words do not count), or its code typed in capitals. */
export function stationIn(text: string, code: string, name?: string): number {
  if (!text) return 0;
  if (new RegExp(`\\b${code}\\b`).test(text)) return 5;
  const words = new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
  const parts = (station(code)?.name ?? name ?? '').toLowerCase().match(/[a-z]+/g) ?? [];
  const hits = parts.filter((p) => p.length >= 3 && !GENERIC.has(p) && words.has(p)).length;
  return hits ? hits + parts.filter((p) => GENERIC.has(p) && words.has(p)).length * 0.1 : 0;
}
function findStation(t: TripMeta, q: string) {
  let best: ReturnType<typeof tripStations>[number] | undefined, score = 0;
  for (const s of tripStations(t)) {
    const n = stationIn(q, s.code, s.name) + (s.getDown ? 0.05 : 0);
    if (n > score + 1e-9) { best = s; score = n; }
  }
  return score >= 1 ? best : undefined;
}

// ---- answers (from data only) ----
async function answer(c: Ctx, intent: Intent, t: TripMeta, stationQ: string): Promise<boolean> {
  const ev = await evaluate(t), v = view(t, ev), now = ev.now;
  const demo = t.demo ? 'Demo trip (sample data). ' : '';
  const cur = currentLeg(t, ev);
  const link = tripLink(c, t);
  switch (intent) {
    case 'late': {
      const next = t.legs[cur.i + 1], on = next ? latest(ev.obs, next.trainNo, now) : undefined;
      const also = on && on.delayMin > 0 ? ` Train ${next.trainNo} is ${fmtDelay(on.delayMin)} too.` : '';
      const line = cur.o ? `Train ${cur.leg.trainNo} is ${fmtDelay(cur.o.delayMin)} (${checked(cur.o)}).${also}` : `No live reading for train ${cur.leg.trainNo} yet; going by the timetable.${note(v)}`;
      return say(c, `${demo}${line}\n${link}`);
    }
    case 'where': {
      const w = whereText(cur.leg, cur.o, now);
      const line = cur.o ? `Train ${cur.leg.trainNo} ${w} (${fmtDelay(cur.o.delayMin)}, ${checked(cur.o)}).` : `By the timetable, train ${cur.leg.trainNo} ${w}.${noLive(t, v)}`;
      return say(c, `${demo}${line}\n${link}`);
    }
    case 'connection': {
      const k = focusConnection(v, cur.i);
      if (!k) return say(c, `${demo}This trip has one train, so there is no change to make. Train ${cur.leg.trainNo} is ${cur.o ? fmtDelay(cur.o.delayMin) : 'on the timetable so far'}.\n${link}`);
      const spare = k.marginMin >= 0 ? `${k.marginMin} min to spare` : `${-k.marginMin} min short`;
      const bad = k.level === 'orange' || k.level === 'red';
      return say(c, `${demo}${EMOJI[k.level]} ${levelName(k.level)} · change at ${nm(k.at)}: ${spare}. ${k.reason}${k.decideBy ? ` Decide by ${istTime(k.decideBy)}.` : ''}\n${bad ? recoveryLink(c, t) : link}`);
    }
    case 'eta_station': {
      const s = findStation(t, stationQ);
      if (!s) {
        // "when do I arrive?" names no station: the stations where the passenger gets down, from the view
        if (!namesAPlace(stationQ) && v.arrivals.length) {
          const list = v.arrivals.slice(0, 3).map((a) => `${nm(a.code, a.name)} around ${istTime(a.etaAt)}${a.minutesAway > 0 ? ` (in ${inLabel(a.minutesAway * M)})` : ''}`);
          return say(c, `${demo}${list.join('. ')}.\n${link}`);
        }
        const names = [...new Set(t.legs.flatMap((l) => [l.from, l.to]))].map((x) => nm(x)).join(', ');
        return say(c, `I could not find that station on this trip. Your stations: ${names}.\n${link}`);
      }
      const leg = t.legs[s.legIdx], o = latest(ev.obs, leg.trainNo, now);
      const sched = s.stop ? (s.getDown ? s.stop.arr ?? s.stop.dep : s.stop.dep ?? s.stop.arr) : s.getDown ? leg.schedArr : leg.schedDep;
      if (sched === undefined) return say(c, `${demo}No timetable time for ${nm(s.code, s.name)} on this trip.\n${link}`);
      const fromView = s.getDown ? v.arrivals.find((a) => a.code === s.code) : undefined;
      const delay = o ? projectDelay(ev.obs, leg.trainNo, now, sched) : 0;
      const eta = fromView?.etaAt ?? sched + delay * M;
      const verb = s.getDown || s.stop?.arr !== undefined ? 'reaches' : 'leaves';
      // the delay expected there (the engine's projection), not the delay now
      const by = Math.round((eta - sched) / M);
      const late = o ? `, ${by > 0 ? `about ${fmtDelay(by)}` : 'on time'}.` : ` by the timetable.${noLive(t, v)}`;
      const line = eta >= now - 2 * M
        ? `Train ${leg.trainNo} ${verb} ${nm(s.code, s.name)} around ${istTime(eta)}${late}`
        : `Train ${leg.trainNo} was due at ${nm(s.code, s.name)} around ${istTime(eta)}.`;
      return say(c, `${demo}${line}\n${link}`);
    }
    case 'next_trains': {
      const k = focusConnection(v, cur.i);
      if (!k) return say(c, `${demo}There is no change of trains on this trip. Train ${cur.leg.trainNo} goes all the way to ${nm(cur.leg.to)}.\n${link}`);
      const rec = await within(buildRecovery({ id: t.token, legs: t.legs }, k, !!t.demo), 15_000).catch(() => undefined);
      const o = rec?.onward[0];
      if (!rec || !o) return say(c, `${demo}${rec?.note ?? `Trains from ${nm(k.at)}: see your options.`}\n${recoveryLink(c, t)}`);
      const cls = Object.keys(o.fares ?? {})[0];
      const fare = cls ? `, ${cls} ₹${o.fares![cls]}` : '';
      const more = rec.onward.length > 1 ? ` ${rec.onward.length - 1} more on the options page.` : '';
      return say(c, `${demo}Next from ${nm(k.at)}: ${o.trainName}${o.trainNo === 'SAMPLE' ? '' : ` (${o.trainNo})`} at ${istTime(o.dep)}${fare}${rec.sample ? ' (sample)' : ''}.${more}\n${recoveryLink(c, t)}`);
    }
    case 'hotels': {
      const k = focusConnection(v, cur.i);
      const code = k?.at ?? t.legs[t.legs.length - 1].to;
      const h = await hotelsCached(code, k?.expectedArr ?? now);
      if (!h) await queueHotels(code);
      const km = h?.length ? (Math.ceil(Math.max(...h.map((x) => x.distM)) / 100) / 10).toFixed(1) : ''; // from the list itself
      const list = h ? (h.length ? `${h.length} hotel${h.length === 1 ? '' : 's'} within ${km} km` : 'no hotels listed nearby') : 'hotels nearby (the list is loading)';
      return say(c, `${demo}Stay near ${nm(code)}: the station retiring room first (needs a confirmed or RAC ticket), then ${list}.\n${k ? recoveryLink(c, t) : link}`);
    }
    case 'refund': {
      const k = focusConnection(v, cur.i);
      if (!k) return say(c, `${demo}Refunds for a late or missed train are filed as a TDR on IRCTC (My Transactions → File TDR).\n${link}`);
      const next = t.legs[k.index + 1];
      return say(c, `${demo}If you miss the change at ${nm(k.at)}, file a TDR on IRCTC for train ${next.trainNo} by ${istTime(k.expectedArr + 3 * H)} (3 h after you arrive).\n${recoveryLink(c, t)}`);
    }
    case 'family_link': // the read-only token: the trip token itself can change the trip
      return say(c, `${demo}Share this view-only link with your family: ${c.appUrl}/f/${await familyToken(t)}`);
    default:
      return say(c, `${statusLines(t, ev, v)}\n${link}`);
  }
}
/** Did the question name some place at all ("when do I reach X") rather than just ask "when do I arrive"? */
function namesAPlace(q: string): boolean {
  const m = /\b(?:reach|reaching|at|to|in|arrive at|get to)\s+([a-z][a-z ]{2,})/i.exec(q);
  return !!m && !/^(my|the|destination|station|home|there)\b/i.test(m[1].trim());
}

// ---- intent ----
const KEYWORDS: [Intent, RegExp][] = [
  ['stop', /\b(stop|unsubscribe)\b.*\balerts?\b|\bno more alerts\b/i],
  ['start', /\b(start|resume)\b.*\balerts?\b/i],
  ['family_link', /\b(family|share|wife|husband|mother|father|mom|dad|parents?)\b/i],
  ['refund', /\b(refund|tdr|money back|cancel\w*)\b/i],
  ['hotels', /\b(hotels?|rooms?|stay|lodge|retiring)\b/i],
  ['next_trains', /\b(next trains?|other trains?|another train|options?|plan b|alternatives?)\b/i],
  ['connection', /\b(connection|connecting|make it|catch|miss(ed)?|change trains?|transfer)\b/i],
  ['late', /\b(late|delay\w*|der)\b|लेट|देर/i],
  ['where', /\b(where|location|position|kahan|kaha)\b|कहाँ|कहां/i],
  ['eta_station', /\b(when|eta|reach\w*|arriv\w*|what time)\b/i],
  ['help', /\b(help|what can you)\b/i],
];
export const keywordIntent = (text: string): Intent => KEYWORDS.find(([, re]) => re.test(text))?.[0] ?? 'status';

/** The model only sorts the question: intent, which trip, which station. Off or unsure → keywords. */
export async function classify(text: string, trips: TripMeta[]): Promise<{ intent: Intent; trip?: number | null; station: string }> {
  const fallback = { intent: keywordIntent(text), trip: null, station: text };
  const list = trips.slice(0, 10).map((t, i) => `${i + 1}. ${tripTitle(t)}, ${dayLabel(firstDep(t))}`).join('\n') || '(none)';
  const out = await ask(
    `You sort WhatsApp messages from an Indian rail passenger. Reply with one JSON object and nothing else: {"intent": "...", "trip": n or null, "station": "..." or null}. intent is one of: ${INTENTS.join(', ')}. status = a general update; where = where the train is now; late = how late; connection = will they make their change of trains; eta_station = when they reach or leave a station; next_trains = other trains or plan B; hotels = a room for the night; refund = money back or TDR; family_link = share the trip with family; stop / start = stop or start alerts; help = anything else. trip = the number of the trip in the list the message is about, or null. station = the station the message asks about, or null.`,
    `Trips:\n${list}\n\nMessage: ${scrub(text).slice(0, 500)}`, 80,
  ).catch(() => null);
  if (!out) return fallback;
  try {
    const j = JSON.parse(/\{[\s\S]*\}/.exec(out)?.[0] ?? '');
    if (!INTENTS.includes(j?.intent)) return fallback;
    const trip = Number.isInteger(j.trip) && j.trip >= 1 && j.trip <= trips.length ? j.trip : null;
    const st = typeof j.station === 'string' ? j.station.slice(0, 60) : '';
    return { intent: j.intent, trip, station: st ? `${st} ${text}` : text };
  } catch { return fallback; }
}

// ---- flows ----
async function optOut(c: Ctx) {
  if (c.user) c.user = await upsertUser(c.phone, { waOptIn: false });
  if (c.link) { c.link.optOut = true; await put(c.link as any); }
  return say(c, 'Alerts stopped. You will not get trip alerts here. Send START to turn them on again.');
}
async function optIn(c: Ctx) {
  if (!c.user && !c.link && !c.trips.length) return unknownNumber(c);
  if (c.user) c.user = await upsertUser(c.phone, { waOptIn: true });
  if (c.link?.optOut) { delete c.link.optOut; await put(c.link as any); }
  return say(c, 'Alerts are on. We will message you here when a change of trains gets tight, and before your station.');
}
const unknownNumber = (c: Ctx) =>
  say(c, `Log in with this number at ${c.appUrl}/login to see your trips here. Or send the trip code from the app (like NR-ABCD).`);

/**
 * A trip code links this number to the trip (and to the account, if there is one) and turns its alerts on.
 * Wrong codes are counted per number and day; past MAX_WRONG_CODES, codes from that number are not looked up at all.
 * A trip that belongs to another account is followed (alerts) but not added to this account, and the reply carries the
 * read-only family link, not the trip link.
 */
async function linkCode(c: Ctx, code: string) {
  const day = new Date(c.now + IST).toISOString().slice(0, 10);
  const wrongKey = { pk: `WACODE#${hash(c.d)}`, sk: day };
  if (((await get<{ n?: number }>(wrongKey.pk, wrongKey.sk))?.n ?? 0) >= MAX_WRONG_CODES) {
    return say(c, `Too many wrong trip codes from this number today. Log in at ${c.appUrl}/login to see your trips.`);
  }
  const row = await get<{ token: string }>(`CODE#${code}`, 'META');
  const t = row ? await load(row.token) : undefined;
  if (!t) {
    await incr(wrongKey.pk, wrongKey.sk, { ttl: Math.floor(c.now / 1000) + 2 * 86400 });
    return say(c, `That trip code was not found. Check it in the app, or log in at ${c.appUrl}/login to see your trips.`);
  }
  const exp = followTtl(t);
  c.link = { pk: `PHONE#${c.d}`, sk: 'META', token: t.token, waLastInbound: c.now, ttl: exp };
  await put(c.link as any);
  await put({ pk: `TRIP#${t.token}`, sk: `WA#${c.d}`, phone: c.d, ttl: exp });
  const other = !!t.owner && t.owner !== c.phone;
  if (c.user && !other) { await linkTrip(c.phone, t); if (!c.user.waOptIn) c.user = await upsertUser(c.phone, { waOptIn: true }); }
  await setConv(c, { focus: t.token });
  const ev = await evaluate(t);
  const link = other ? `${c.appUrl}/f/${await familyToken(t)}` : tripLink(c, t);
  return say(c, `You will get alerts for this trip here. Send STOP to stop them.\n${statusLines(t, ev, view(t, ev))}\n${link}`);
}

async function greet(c: Ctx) {
  let body: string;
  if (c.trips.length === 1) {
    const t = c.trips[0], ev = await evaluate(t);
    body = `${statusLines(t, ev, view(t, ev))}\n${tripLink(c, t)}\n\nWhat would you like to do?`;
    await setConv(c, { focus: t.token });
  } else if (!c.trips.length) body = 'Welcome to Nama Rail. You have no upcoming trips. Add a PNR to start.';
  else body = `Welcome back. You have ${c.trips.length} upcoming trips. Tap Track my trip to pick one.`;
  if (c.user && !c.user.waOptIn) body += '\nSend START to get alerts here.';
  return menu(c, body);
}

async function trackMenu(c: Ctx) {
  if (!c.trips.length) return menu(c, 'You have no upcoming trips. Add a PNR to start.');
  if (c.trips.length === 1) return showTrip(c, c.trips[0]);
  const rows = c.trips.slice(0, 10).map((t) => ({ id: `trip:${t.token}`, title: tripTitle(t), description: `${t.demo ? 'Demo trip (sample data)' : dayLabel(firstDep(t))}, ${whenLabel(t)}` }));
  return sendList(c.d, scrub('Pick a trip to see its status.'), 'Your trips', rows.map((r) => ({ ...r, title: scrub(r.title), description: scrub(r.description) })), 'Your trips');
}
async function showTrip(c: Ctx, t: TripMeta) {
  await setConv(c, { focus: t.token });
  const ev = await evaluate(t);
  return say(c, `${statusLines(t, ev, view(t, ev))}\n${tripLink(c, t)}`);
}

/** A PNR or booking SMS in chat → trip(s) owned by this number. The PNR is never repeated back. */
async function addPnr(c: Ctx, text: string) {
  await say(c, 'Looking up your ticket. This takes a few seconds.');
  let r: Awaited<ReturnType<typeof createTrip>>;
  try { r = await createTrip({ text, owner: trusted() ? c.phone : undefined }); }
  catch (e) {
    // a PNR that cannot be checked yet: in chat the booking SMS (train, date, stations) builds the trip instead
    if (e instanceof UserError && e.code === 'pnr-pending') return say(c, `We couldn't check PNR ${e.params?.pnr ?? ''} yet (new bookings can take a while to appear). Paste the booking SMS here, or add the train by number in the app.`);
    if (e instanceof UserError && e.code === 'pnr-not-found') return say(c, `PNR ${e.params?.pnr ?? ''} not found. Check the 10 digits, or paste the booking SMS here.`);
    if (e instanceof UserError) return say(c, `${e.message}`); // still waiting for a PNR (state kept)
    throw e;
  }
  const tokens = (r.trips ?? [{ token: r.token }]).map((x) => x.token);
  const added: TripMeta[] = [];
  for (const tok of tokens) {
    const t = await load(tok);
    if (!t) continue;
    added.push(t);
    if (trusted()) await linkTrip(c.phone, t); // the number follows it (alerts while opted in)
    else await put({ pk: `TRIP#${t.token}`, sk: `WA#${c.d}`, phone: c.d, ttl: followTtl(t) }); // no account: like a trip code
  }
  // a number without an account keeps its link (last message, STOP) on PHONE#, like a trip code
  if (!c.user && added[0]) { c.link = { ...c.link, pk: `PHONE#${c.d}`, sk: 'META', token: added[0].token, waLastInbound: c.now, ttl: followTtl(added[0]) }; await put(c.link as any); }
  await setConv(c, { focus: tokens[0] }); // the wait for a PNR is over
  const lines = added.map((t) => `${tripSummary(t).title}, ${dayLabel(firstDep(t))}: ${tripLink(c, t)}`);
  const hint = c.user && !c.user.waOptIn ? '\nSend START to get alerts here.' : '';
  return say(c, `${added.length === 1 ? 'Trip added' : `${added.length} trips added`}. Tracking starts 2 h before the train.\n${lines.join('\n')}${hint}`);
}

/** Handle one incoming WhatsApp message. Never throws. */
export async function handleIncoming(m: Incoming): Promise<void> {
  const d = String(m.from ?? '').replace(/\D/g, '');
  if (!d) return;
  try {
    if (m.id && !(await firstDelivery(m.id))) return; // a retry of a message already answered
    const now = Date.now();
    const phone = normalisePhone('+' + d) ?? '+' + d;
    const user = trusted() ? await getUser(phone) : undefined;
    const link = await get<PhoneLink>(`PHONE#${d}`, 'META');
    const firstMessage = user?.waLastInbound === undefined && link?.waLastInbound === undefined;
    // the 24-hour window for free-form alerts (notify.ts)
    const c: Ctx = { m, d, phone, user: user ? await upsertUser(phone, { waLastInbound: now }) : undefined, link, trips: [], appUrl: await getAppUrl(), now };
    if (link) { link.waLastInbound = now; await put(link as any); }

    // sign-in stays email: no WhatsApp login through Twilio
    if (!viaTwilioNow() && (await handleLoginMessage(m.from, m.text))) return; // "LOGIN 482913": phone sign-in (auth.ts)
    const text = String(m.text ?? '').trim();
    if (STOP.test(text) && !m.listId) return void (await optOut(c));
    c.trips = await tripsFor(phone, link);
    if (START.test(text) && !m.listId) return void (await optIn(c));
    const code = CODE.exec(text)?.[0]?.toUpperCase();
    if (code) return void (await linkCode(c, code));
    if (!c.user && !c.link && !c.trips.length) return void (await unknownNumber(c));

    c.conv = await getConv(d);
    if (m.buttonId === 'menu:track') return void (await trackMenu(c));
    if (m.buttonId === 'menu:add') { await setConv(c, { await: 'pnr', focus: c.conv?.focus }); return void (await say(c, 'Send your 10-digit PNR, or paste the booking SMS. I will not repeat it back.')); }
    if (m.buttonId === 'menu:help') return void (await menu(c, HELP));
    if (m.listId?.startsWith('trip:')) {
      const t = c.trips.find((x) => x.token === m.listId!.slice(5));
      return void (await (t ? showTrip(c, t) : menu(c, 'That trip is no longer in your list.')));
    }
    if (c.conv?.await === 'pnr' && !GREETING.test(text)) {
      // waiting for a PNR: a PNR or SMS makes the trip; a question ends the wait; anything else asks again
      if (!text) return void (await say(c, 'Send the 10-digit PNR as text, or paste the booking SMS.'));
      if (extractPnrs(text).length || text.length > 40) return void (await addPnr(c, text));
      if (!(text.endsWith('?') || keywordIntent(text) !== 'status')) return void (await say(c, 'That does not look like a PNR. Send the 10-digit PNR, or paste the booking SMS.'));
      await setConv(c, { focus: c.conv.focus });
    }
    if (GREETING.test(text) || firstMessage) return void (await greet(c));
    if (/\bPNR\b/i.test(text) && extractPnrs(text).length) return void (await addPnr(c, text));
    if (!text) return void (await menu(c, `I can read text messages only.\n${HELP}`));

    const k = c.trips.length ? await classify(text, c.trips) : { intent: keywordIntent(text), trip: null, station: text };
    if (k.intent === 'stop') return void (await optOut(c));
    if (k.intent === 'start') return void (await optIn(c));
    if (k.intent === 'help') return void (await menu(c, HELP));
    const t = pickTrip(c, k.trip, k.station);
    if (!t) return void (await menu(c, 'You have no upcoming trips. Add a PNR to start.'));
    if (c.trips.length > 1 && c.conv?.focus !== t.token) await setConv(c, { focus: t.token });
    await answer(c, k.intent, t, k.station);
  } catch (e) {
    console.error('bot', maskPhone(d), (e as Error)?.message ?? e);
    await sendText(d, 'Sorry, something went wrong. Please try again in a minute.').catch(() => false);
  }
}
