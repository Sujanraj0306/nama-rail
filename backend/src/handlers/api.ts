import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { maskPnr } from '@nama/engine';
import { get, put, query, ttl } from '../db';
import { getAppUrl, notifyOnce, pushKey, vapid } from '../notify';
import { buildRecovery, buildTrainRecovery } from '../recovery';
import { latestDelays } from '../weather';
import { stayFor } from '../stay';
import { validDevice, mutate, addLegs, createTrip, deleteTrip, mayDelete, evaluate, familyToken, familyView, load, loadFamily, mergeTrips, removeLeg, saveEvaluated, splitTrip, startTracking, tripPosition, TripMeta, UserError, view } from '../trips';
import { search, searchStationsAll } from '../search';
import { Incoming, parseIncoming, viaTwilio } from '../whatsapp';
import { readMenuReply, recordInbound, setTripWa, tripWaOn, twaFrom, twaJoin, twilioWa, validTwilioSignature } from '../twilio';
import { handleIncoming } from '../bot';
import { DEMO_SPEED } from '../demo';
import { webFile } from '../web';
import { authRoutes, meRoutes, rawBody, userFromRequest, verifyWebhookSignature } from '../auth';
import { linkTrips } from '../accounts';
import { allows, clientIp, hasBudget, spend } from '../limits';
import { stepArrivals } from '../arrivals';
import { callView, placeCall, testStation, voicePage } from '../callreminder';
import { digits, waEnabled, waProvider, waTrialNumber } from '../flags';
import { devLast, devMailOn } from '../devmail';
import { existsSync } from 'node:fs';
import { saveBug } from '../bugs';
import { join } from 'node:path';

// Without CloudFront the web app ships inside this function and API Gateway sends every non-/api path here.
const WEB = process.env.WEB_DIR ?? join(process.env.LAMBDA_TASK_ROOT ?? process.cwd(), 'web');

/** Per-address shares of what every user shares: RailKit calls by searches, live Google hotel lists. */
const RK_HOUR = 150, RK_DAY = 300, PLACES_HOUR = 5, PLACES_DAY = 20;
// Plan B screens opened per network per hour (real trips: each may search RailKit)
const RECOVERY_HOUR = 30;
/** Demo trips per address an hour (judges need a few; each one is in the tick's list for about 40 minutes). */
const DEMO_HOUR = 20;

const json = (status: number, body: unknown): APIGatewayProxyResultV2 => ({ statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });

async function liveView(t: TripMeta) {
  const ev = await evaluate(t);
  // Demo trips advance on every read so judges see alerts at demo speed.
  const arrivals = t.demo ? stepArrivals(t, ev) : []; // "your station is coming"
  if (t.demo && (ev.alerts.length || arrivals.length)) {
    if (ev.alerts.length) t.state = ev.state;
    // the tick may be evaluating this same copy right now: each alert is claimed once (notifyOnce), and the save keeps
    // whatever landed meanwhile (saveEvaluated)
    for (const a of [...ev.alerts, ...arrivals]) { t.alerts.push(a); await notifyOnce(t, a); }
    await saveEvaluated(t);
  }
  const v = view(t, ev);
  const position = await tripPosition(t); // Live Train Map, saved by the tick; absent when old or unknown
  return position ? { ...v, position } : v;
}

function record(trainNo: string, rows: { delayMin: number }[]) {
  let delays = rows.map((r) => r.delayMin);
  let sample = false;
  if (!delays.length && trainNo === 'DEMO1') { delays = [95, 160, 40, 0, 120, 185, 75, 140, 5, 110, 170, 60, 130, 0, 150, 100, 90, 145, 15, 125]; sample = true; }
  if (!delays.length) return { trainNo, runs: 0 };
  const sorted = [...delays].sort((a, b) => a - b);
  return { trainNo, runs: delays.length, typicalDelayMin: sorted[Math.floor(sorted.length / 2)], avgDelayMin: Math.round(delays.reduce((s, d) => s + d, 0) / delays.length), onTime: delays.filter((d) => d <= 15).length, last: delays.slice(-14), sample };
}

const BAD_BODY = 'Bad request body (JSON expected).';
const header = (e: APIGatewayProxyEventV2, name: string) => Object.entries(e.headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
/** The request body as an object: none, `null` or a list read as {}; text that is not JSON is `ok: false`. */
function parseBody(e: APIGatewayProxyEventV2): { ok: boolean; body: any } {
  if (!e.body) return { ok: true, body: {} };
  try {
    const p = JSON.parse(rawBody(e).toString('utf8'));
    return { ok: true, body: p && typeof p === 'object' && !Array.isArray(p) ? p : {} };
  } catch { return { ok: false, body: {} }; }
}

let warned = false;
const warnNoSecret = () => { if (!warned) { warned = true; console.warn('whatsapp: webhook refused until WA_APP_SECRET is set (signatures cannot be checked)'); } };

/** WhatsApp webhook: each message goes to the bot (sign-in codes first, see bot.ts). */
async function whatsapp(body: any) {
  for (const m of parseIncoming(body)) await handleIncoming(m);
}

const TWIML: APIGatewayProxyResultV2 = { statusCode: 200, headers: { 'content-type': 'text/xml' }, body: '<?xml version="1.0" encoding="UTF-8"?><Response/>' };

/**
 * Twilio WhatsApp webhook (form-encoded). Only calls signed with TWILIO_AUTH_TOKEN get in (X-Twilio-Signature over the
 * public URL: the app URL, or the request's own host). Answered with empty TwiML; the bot's replies go through the
 * Messages API (twilio.ts). Only while WA_PROVIDER is twilio, and only from the trial number.
 */
async function twilioWebhook(e: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const params: Record<string, string> = Object.fromEntries(new URLSearchParams(rawBody(e).toString('utf8')));
  const token = process.env.TWILIO_AUTH_TOKEN ?? '';
  if (!token) { if (!process.env.LOCAL_DB) return json(503, { error: 'Twilio is not set up' }); }
  else {
    const qs = e.rawQueryString ? `?${e.rawQueryString}` : '';
    const urls = [`${(await getAppUrl()).replace(/\/+$/, '')}/api/twilio/whatsapp${qs}`];
    const host = header(e, 'host');
    if (host) urls.push(`https://${host}${e.rawPath}${qs}`);
    if (!validTwilioSignature(urls, params, header(e, 'x-twilio-signature'), token)) return json(401, { error: 'bad signature' });
  }
  if ((await waProvider()) !== 'twilio') return TWIML;
  const d = digits(String(params.From ?? '').replace(/^whatsapp:/, ''));
  if (!d || d !== (await waTrialNumber())) { console.log('twilio wa ignored: not the trial number'); return TWIML; }
  const text = String(params.Body ?? '').trim();
  await recordInbound(d, text);
  if (/^join\s/i.test(text)) return TWIML; // the sandbox's own join message
  const pick = await readMenuReply(d, text);
  const m: Incoming = { from: d, text: pick?.title ?? text, ...(params.MessageSid ? { id: String(params.MessageSid) } : {}) };
  if (pick?.list) m.listId = pick.id; else if (pick) m.buttonId = pick.id;
  await viaTwilio(() => handleIncoming(m));
  return TWIML;
}

/** The trip screen's "WhatsApp updates" switch: signed in, per trip, default off; only the trial number may turn it on. */
async function tripWhatsapp(method: string, token: string, body: any, e: APIGatewayProxyEventV2) {
  const u = await userFromRequest(e);
  if (!u) return json(401, { error: 'Sign in to get WhatsApp updates.' });
  if (!(await get(`TRIP#${token}`, 'META'))) return json(404, { error: 'Trip not found' });
  const d = digits(u.phone);
  const provider = await waProvider(), trial = await waTrialNumber();
  const allowed = provider === 'twilio' && !!d && d === trial;
  if (method === 'POST') {
    const on = body?.on === true;
    if (on && !allowed) return json(403, { error: 'WhatsApp updates are in limited testing.', code: 'wa-limited' });
    const was = await tripWaOn(token, d);
    await setTripWa(token, d, on);
    // one confirmation message when the switch goes on
    if (on && !was) {
      const sent = await twilioWa(d, `Nama Rail updates are on for this trip.\n${(await getAppUrl()).replace(/\/+$/, '')}/t/${token}`).catch(() => false);
      return json(200, { on: true, allowed, sent });
    }
  } else if (method !== 'GET') return json(405, { error: 'Method not allowed' });
  return json(200, { on: !!d && (await tripWaOn(token, d)), allowed });
}

export async function handler(e: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const method = e.requestContext.http.method;
  if (!e.rawPath.startsWith('/api/')) {
    if (!existsSync(WEB)) return json(404, { error: 'Not found' });
    const w = webFile(WEB, e.rawPath);
    return { statusCode: 200, headers: w.headers, body: w.body.toString('base64'), isBase64Encoded: true };
  }
  const path = e.rawPath.replace(/^\/api/, '');
  // A body that is not JSON is the caller's mistake (400), never a crash. The WhatsApp webhook checks Meta's signature
  // on the raw bytes first, so an unsigned call gets its 401 before anything is read from the body.
  const parsed = parseBody(e);
  const webhook = (path === '/whatsapp' || path === '/twilio/whatsapp' || path === '/twilio/voice') && method === 'POST';
  if (!parsed.ok && !webhook) return json(400, { error: BAD_BODY });
  const body = parsed.body;
  const seg = path.split('/').filter(Boolean);
  try {
    if (path === '/health') return json(200, { ok: true, time: Date.now() });
    // waEnabled (flags.ts: table row CONFIG/FLAGS, else env WA_ENABLED, else off): the app shows WhatsApp only when on
    if (path === '/config') return json(200, { vapidPublic: (await vapid()).publicKey, whatsapp: process.env.WA_NUMBER ?? '', waEnabled: await waEnabled(),
      waProvider: await waProvider(), twilioWa: { number: twaFrom(), join: twaJoin() } });
    if (path === '/twilio/whatsapp' && method === 'POST') return await twilioWebhook(e);
    // the call reminder's message, fetched by Twilio for the call (trial accounts cannot send it inline)
    if (path === '/twilio/voice' && (method === 'GET' || method === 'POST')) return { statusCode: 200, headers: { 'content-type': 'text/xml' }, body: voicePage(e.queryStringParameters ?? {}) };
    if (seg[0] === 'me' && seg[1] === 'trips' && seg[2] && seg[3] === 'whatsapp' && seg.length === 4) return await tripWhatsapp(method, seg[2], body, e);
    // local mode only: the sign-in email that would have been sent (e2e reads the code here); 404 anywhere else
    if (path === '/dev/last-email' && method === 'GET') {
      const m = devMailOn() ? devLast(String(e.queryStringParameters?.to ?? '')) : undefined;
      return m ? json(200, m) : json(404, { error: 'Not found' });
    }
    if (path === '/whatsapp' && method === 'GET') {
      const q = e.queryStringParameters ?? {};
      return q['hub.verify_token'] === process.env.WA_VERIFY ? { statusCode: 200, body: q['hub.challenge'] ?? '' } : json(403, { error: 'bad token' });
    }
    if (path === '/whatsapp' && method === 'POST') {
      // Only calls signed by Meta get in. Without the app secret nobody can tell Meta from anyone else (a forged message
      // could follow trips, stop alerts or spend RailKit calls), so the webhook stays shut; local runs and tests excepted.
      if (!process.env.WA_APP_SECRET) {
        if (!process.env.LOCAL_DB) { warnNoSecret(); return json(503, { error: 'WhatsApp is not set up' }); }
      } else if (!verifyWebhookSignature(rawBody(e), e.headers?.['x-hub-signature-256'])) return json(401, { error: 'bad signature' });
      if (!parsed.ok) return json(400, { error: BAD_BODY });
      await whatsapp(body); return json(200, { ok: true });
    }
    if (seg[0] === 'auth') { const r = await authRoutes(method, seg, body, e); if (r) return json(r.status, r.body); }
    if (seg[0] === 'me') { const r = await meRoutes(method, seg, body, e); if (r) return json(r.status, r.body); }

    // trips unit: search, stations, track, split, merge. Searches and new trips spend RailKit calls, which every user
    // shares: limited per client address (limits.ts; local runs have none).
    const H = 3_600_000, ip = clientIp(e);
    if (path === '/search' && method === 'GET') {
      if (!(await allows(ip, 'SEARCH', 60, H))) throw new UserError('Too many searches from this network. Try again in an hour.', 429);
      // charged by the RailKit calls a search made (an uncached search with changes can make 25): RailKit's daily cap is
      // everyone's, so one address may spend RK_HOUR an hour and RK_DAY a day (cache hits cost nothing)
      if (!(await hasBudget(ip, 'RK', RK_HOUR, H)) || !(await hasBudget(ip, 'RKD', RK_DAY, 24 * H))) throw new UserError('This network has used its share of live train searches for now. Try again in an hour.', 429);
      const r = await search(e.queryStringParameters ?? {});
      await Promise.all([spend(ip, 'RK', r.meta.railkitCalls, H), spend(ip, 'RKD', r.meta.railkitCalls, 24 * H)]);
      return json(200, r);
    }
    // Google Places is paid and capped for everyone (200 a day): each address gets a few live hotel lists, then OpenStreetMap
    const mayGoogle = async () => (await allows(ip, 'PLACES', PLACES_HOUR, H)) && (await allows(ip, 'PLACESD', PLACES_DAY, 24 * H));
    // bug reports (Account -> Report a bug, or the crash screen): 10 per network an hour
    if (path === '/bugs' && method === 'POST') {
      if (!(await allows(ip, 'BUGS', 10, H))) throw new UserError('Too many reports from this network. Try again in an hour.', 429);
      return json(200, { id: await saveBug(body) });
    }
    if (path === '/stations' && method === 'GET') {
      const q = e.queryStringParameters?.q ?? '';
      // the bundled list always answers; RailKit's station search only within the address's share
      return json(200, { stations: await searchStationsAll(q, 8, () => allows(ip, 'STATIONS', 100, H)) });
    }
    if (path === '/trips/merge' && method === 'POST') {
      const user = await userFromRequest(e);
      const r = await mergeTrips(body?.tokens, user?.phone); // trips of an account: only that account may merge them
      // the merged trip shows in "My trips" of its owner and of whoever merged; the merged-away one drops out by itself
      const owner = (await load(r.token))?.owner;
      for (const phone of new Set([owner, user?.phone].filter((x): x is string => !!x))) await linkTrips(phone, [r.token]);
      return json(200, r);
    }

    if (seg[0] === 'trips' && seg.length === 1 && method === 'POST') {
      // demo trips are free to make but each one is evaluated by the tick every minute: a share per address too
      if (body?.demo ? !(await allows(ip, 'DEMO', DEMO_HOUR, H)) : !(await allows(ip, 'TRIPS', 30, H))) {
        throw new UserError(body?.demo ? 'Too many demo trips from this network. Open one you already started, or try again in an hour.' : 'Too many new trips from this network. Try again in an hour.', 429);
      }
      // only known fields from the body: the owner comes from a valid sign-in token, never from the client
      const user = await userFromRequest(e);
      // the phone's random id (no account needed): alerts reach its push subscriptions (POST /devices/:id/push)
      const device = validDevice(header(e, 'x-device-id')) ?? validDevice(body?.device);
      const r = await createTrip({ text: body?.text, pnrs: body?.pnrs, demo: body?.demo, lang: body?.lang, trains: body?.trains, image: body?.image, owner: user?.phone, route: body?.route === true, device });
      if (user) await linkTrips(user.phone, [r.token, ...(r.trips ?? []).map((x) => x.token)]);
      return json(r.duplicate ? 200 : 201, r); // duplicate: the caller's own trip with these trains, nothing new made
    }
    // family link: read-only, without the trip token or code (those can change the trip and follow it on WhatsApp)
    if (seg[0] === 'f' && seg[1] && seg.length === 2 && method === 'GET') {
      const t = await loadFamily(seg[1]);
      if (!t) return json(404, { error: 'Trip not found' });
      return json(200, familyView(await liveView(t)));
    }
    if (seg[0] === 'trips' && seg[1]) {
      let t = await load(seg[1]);
      if (!t) return json(404, { error: 'Trip not found' });
      // changes: a trip that belongs to an account only for that account (trips.ts assertCanChange)
      const by = async () => (await userFromRequest(e))?.phone;
      const device = validDevice(header(e, 'x-device-id'));
      if (seg.length === 2 && method === 'GET') {
        if (!t.family) { await familyToken(t); t = (await load(t.token)) ?? t; } // trips made before family links existed
        // canDelete: this caller (account or phone) may delete the trip; the app shows "Delete trip" only then
        const me = await by();
        // callReminder: the call switch, shown to the trip's owner only
        return json(200, { ...(await liveView(t)), canDelete: mayDelete(t, me, device), ...(me && t.owner === me ? { callReminder: callView(t) } : {}) });
      }
      // "Call me before my station" (callreminder.ts): signed-in only; a trip with no owner becomes this account's
      if (seg[2] === 'call' && seg.length === 3 && (method === 'PUT' || method === 'POST')) {
        const me = await by();
        if (!me) throw new UserError('Please sign in.', 401);
        if (t.owner && t.owner !== me) throw new UserError('Sign in with the number this trip belongs to, to change it.', 403, 'owner-only');
        const on = body?.on === true, night = body?.night === true, lang = body?.lang === 'hi' ? 'hi' as const : body?.lang === 'en' ? 'en' as const : undefined;
        const { t: saved } = await mutate(t.token, (x) => {
          if (x.owner && x.owner !== me) throw new UserError('Sign in with the number this trip belongs to, to change it.', 403, 'owner-only');
          x.owner = me;
          x.call = { ...x.call, on, night, ...(lang ? { lang } : {}) };
          if (on) delete x.call.lastError;
        });
        await linkTrips(me, [t.token]);
        return json(200, { callReminder: callView(saved) });
      }
      if (seg[2] === 'call' && seg[3] === 'test' && seg.length === 4 && method === 'POST') {
        const me = await by();
        if (!me) throw new UserError('Please sign in.', 401);
        if (t.owner !== me) throw new UserError('Sign in with the number this trip belongs to, to change it.', 403, 'owner-only');
        if (!t.call?.on) throw new UserError('Turn the call reminder on first.');
        const name = testStation(t, await evaluate(t));
        const r = await placeCall(t, name);
        // keep what the call changed (switch off when unverified, last error) on the fresh copy
        const { t: saved } = await mutate(t.token, (x) => { x.call = { ...x.call, on: !!x.call?.on && !!t.call?.on, ...(t.call?.lastError ? { lastError: t.call.lastError } : {}) }; if (!t.call?.lastError) delete x.call.lastError; });
        return json(200, { ...(r.ok ? { ok: true } : { ok: false, error: r.error }), callReminder: callView(saved) });
      }
      // the trip and all its rows; 404 once it is gone. Account, else the phone that made it (trips.ts mayDelete)
      if (seg.length === 2 && method === 'DELETE') return json(200, await deleteTrip(t.token, await by(), device));
      if (seg[2] === 'legs' && method === 'POST') return json(200, await addLegs(t.token, body, await by()));
      if (seg[2] === 'legs' && seg[3] && method === 'DELETE') { await removeLeg(t.token, seg[3], await by()); return json(200, { ok: true }); }
      if (seg[2] === 'track' && method === 'POST') return json(200, await startTracking(t.token, await by()));
      if (seg[2] === 'split' && method === 'POST') {
        const user = await by();
        const r = await splitTrip(t.token, body?.legId, user);
        for (const phone of new Set([t.owner, user].filter((x): x is string => !!x))) await linkTrips(phone, [r.token]);
        return json(200, r);
      }
      if (seg[2] === 'recovery') {
        // live train lists cost RailKit calls inside this request (the button is on screen at every level): a share per network
        if (!t.demo && !(await allows(ip, 'RECOVERY', RECOVERY_HOUR, H))) throw new UserError('Too many requests from this network. Try again in an hour.', 429);
        const ev = await evaluate(t);
        const i = Number(e.queryStringParameters?.i ?? ev.result.connections.findIndex((c) => c.level !== 'green'));
        const c = ev.result.connections[Math.max(0, i)];
        // one train, no change: options for the train itself (other trains, a room, the refund)
        if (!c && t.legs.length === 1) {
          const l0 = t.legs[0], delay = latestDelays(ev.obs)[l0.trainNo] ?? 0;
          const last = ev.obs.filter((o) => o.trainNo === l0.trainNo).sort((a, b) => b.at - a.at)[0];
          const cancelled = !!last?.cancelled || l0.fact?.kind === 'cancelled';
          // fares and seats only when the train is in trouble (cancelled, or an hour late or more)
          return json(200, { ...(await buildTrainRecovery({ id: t.token, legs: t.legs }, delay, ev.now, { mayGoogle }, { cancelled, prices: cancelled || delay >= 60 })), now: ev.now, speed: t.demo ? DEMO_SPEED : 1 });
        }
        if (!c) return json(200, { none: true });
        // the plan B text in the language the app shows (?lang=hi), else the trip's
        const ql = e.queryStringParameters?.lang, lang = ql === 'hi' || ql === 'en' ? ql : t.lang;
        return json(200, { ...(await buildRecovery({ id: t.token, legs: t.legs }, c, !!t.demo, undefined, { mayGoogle }, lang, ev.now)), now: ev.now, speed: t.demo ? DEMO_SPEED : 1 });
      }
      if (seg[2] === 'push' && method === 'POST') {
        if (!body?.subscription?.endpoint) throw new UserError('Missing subscription');
        await put({ pk: `TRIP#${t.token}`, sk: pushKey(body.subscription.endpoint), sub: body.subscription, ttl: ttl(30) });
        return json(200, { ok: true });
      }
      if (seg[2] === 'position' && method === 'POST') {
        const l = t.legs.find((x) => x.id === body.legId) ?? t.legs[0];
        const { lat, lon, device } = body;
        if (typeof lat !== 'number' || typeof lon !== 'number' || !device) throw new UserError('Bad position');
        await put({ pk: `CROWD#${l.trainNo}#${new Date(l.schedDep).toISOString().slice(0, 10)}`, sk: `${Date.now()}#${String(device).slice(0, 12)}`, pt: { device: String(device).slice(0, 12), lat, lon, at: Date.now() }, ttl: ttl(1) });
        return json(200, { ok: true });
      }
      if (seg[2] === 'review' && method === 'POST') {
        const l = t.legs.find((x) => x.id === body.legId);
        if (!l) throw new UserError('Unknown train');
        if (Date.now() < l.schedArr && !t.demo) throw new UserError('Reviews open when the train arrives');
        const stars = Math.max(1, Math.min(5, Math.round(Number(body.stars))));
        const tags = (Array.isArray(body.tags) ? body.tags : []).slice(0, 5).map((x: string) => String(x).slice(0, 24));
        await put({ pk: `REVIEW#${l.trainNo}`, sk: `${t.token}#${l.id}`, stars, tags, at: Date.now() });
        return json(200, { ok: true });
      }
    }
    // push for a phone without an account: every trip made on this device (POST /trips with X-Device-Id) alerts here
    if (seg[0] === 'devices' && seg[2] === 'push' && seg.length === 3 && method === 'POST') {
      const id = validDevice(seg[1]);
      if (!id) throw new UserError('Bad device id');
      const sub = body?.subscription ?? body?.sub;
      if (typeof sub?.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || sub.endpoint.length > 1000) throw new UserError('Missing subscription');
      if (!(await allows(ip, 'DEVPUSH', 30, H))) throw new UserError('Too many requests from this network. Try again in an hour.', 429);
      await put({ pk: `DEVICE#${id}`, sk: pushKey(sub.endpoint), sub: { endpoint: sub.endpoint, keys: sub.keys, expirationTime: sub.expirationTime ?? null }, ttl: ttl(30) });
      return json(200, { ok: true });
    }
    if (seg[0] === 'hotels' && seg[1]) {
      const q = e.queryStringParameters ?? {};
      const code = seg[1].toUpperCase().slice(0, 8), night = Number(q.night) || Date.now();
      // any code can be asked for by anyone, so every paid or capped source has a per-address share: at most 20 new
      // stations an hour to the hotel queue, 10 RailKit lookups of unknown codes, a few live Google lists; web searches
      // are never queued here (only for a trip's own change station: recovery and the tick), only reported while queued.
      // The app's polls send google=0: Google was asked once, when the screen opened.
      return json(200, await stayFor(code, night, {
        mayQueue: () => allows(ip, 'HOTELQ', 20, H), mayLookup: () => allows(ip, 'STLOOKUP', 10, H),
        google: q.google !== '0', mayGoogle, web: false,
      })); // { hotels, pending, attribution, googleMapsUrl, bookingUrl, mmtUrl, web, lookupFailed? }
    }
    if (seg[0] === 'trains' && seg[1] && seg[2] === 'record') {
      const [rows, reviews] = await Promise.all([query<any>(`RECORD#${seg[1]}`, undefined, { desc: true, limit: 30 }), query<any>(`REVIEW#${seg[1]}`, undefined, { limit: 200 })]);
      const tagCount: Record<string, number> = {};
      for (const r of reviews) for (const tg of r.tags ?? []) tagCount[tg] = (tagCount[tg] ?? 0) + 1;
      return json(200, { ...record(seg[1], rows.reverse()), reviews: reviews.length, rating: reviews.length >= 5 ? +(reviews.reduce((s, r) => s + r.stars, 0) / reviews.length).toFixed(1) : null, tags: Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k) });
    }
    return json(404, { error: 'Not found' });
  } catch (err: any) {
    if (err instanceof UserError) return json(err.status, { error: err.message, ...(err.code ? { code: err.code } : {}), ...(err.params ? { params: err.params } : {}) });
    console.error(err);
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
}
void maskPnr;
