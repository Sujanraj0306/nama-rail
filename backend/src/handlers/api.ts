import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { maskPnr, statusLine } from '@nama/engine';
import { get, put, query, ttl } from '../db';
import { getAppUrl, learnAppUrl, notify, vapid } from '../notify';
import { buildRecovery, hotelsCached, queueHotels } from '../recovery';
import { addLegs, createTrip, evaluate, load, mergeTrips, removeLeg, splitTrip, startTracking, TripMeta, UserError, view } from '../trips';
import { search, searchStationsAll } from '../search';
import { parseIncoming, sendText } from '../whatsapp';
import { DEMO_SPEED } from '../demo';
import { webFile } from '../web';
import { authRoutes, handleLoginMessage, meRoutes, rawBody, userFromRequest, verifyWebhookSignature } from '../auth';
import { linkTrips } from '../accounts';
import { stepArrivals } from '../arrivals';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Without CloudFront the web app ships inside this function and API Gateway sends every non-/api path here.
const WEB = process.env.WEB_DIR ?? join(process.env.LAMBDA_TASK_ROOT ?? process.cwd(), 'web');

const json = (status: number, body: unknown): APIGatewayProxyResultV2 => ({ statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) });

async function liveView(t: TripMeta) {
  const ev = await evaluate(t);
  // Demo trips advance on every read so judges see alerts at demo speed.
  const arrivals = t.demo ? stepArrivals(t, ev) : []; // "your station is coming"
  if (t.demo && (ev.alerts.length || arrivals.length)) {
    if (ev.alerts.length) t.state = ev.state;
    for (const a of [...ev.alerts, ...arrivals]) { t.alerts.push(a); await notify(t.token, a, t.lang); }
    await put(t as any);
  }
  return view(t, ev);
}

function record(trainNo: string, rows: { delayMin: number }[]) {
  let delays = rows.map((r) => r.delayMin);
  let sample = false;
  if (!delays.length && trainNo === 'DEMO1') { delays = [95, 160, 40, 0, 120, 185, 75, 140, 5, 110, 170, 60, 130, 0, 150, 100, 90, 145, 15, 125]; sample = true; }
  if (!delays.length) return { trainNo, runs: 0 };
  const sorted = [...delays].sort((a, b) => a - b);
  return { trainNo, runs: delays.length, typicalDelayMin: sorted[Math.floor(sorted.length / 2)], onTime: delays.filter((d) => d <= 15).length, last: delays.slice(-14), sample };
}

async function whatsapp(body: any) {
  const APP_URL = await getAppUrl();
  for (const m of parseIncoming(body)) {
    if (await handleLoginMessage(m.from, m.text)) continue; // "LOGIN 482913": phone sign-in
    const text = m.text.trim();
    const code = text.match(/NR-[A-Z0-9]{4}/i)?.[0]?.toUpperCase();
    if (code) {
      const c = await get<{ token: string }>(`CODE#${code}`, 'META');
      if (c) { await put({ pk: `PHONE#${m.from}`, sk: 'META', token: c.token, ttl: ttl(30) }); await put({ pk: `TRIP#${c.token}`, sk: `WA#${m.from}`, phone: m.from, ttl: ttl(30) }); }
    }
    const link = await get<{ token: string }>(`PHONE#${m.from}`, 'META');
    if (/^stop$/i.test(text)) { await sendText(m.from, 'Alerts stopped. Send your trip code again to restart.'); continue; }
    if (!link) { await sendText(m.from, `Welcome to Nama Rail. Open the app and tap “WhatsApp”, or send your trip code (like NR-AB12). Add a trip at ${APP_URL}`); continue; }
    const t = await load(link.token);
    if (!t) { await sendText(m.from, `That trip has ended. Add a new one at ${APP_URL}`); continue; }
    const v = await liveView(t);
    const c = v.connections.find((x: any) => !x.dependsOnPlanB && x.level !== 'green') ?? v.connections[0];
    const page = /option|plan|room|hotel|stay/i.test(text) ? `/t/${t.token}/recovery` : `/t/${t.token}`;
    const msg = c ? statusLine({ level: c.level, at: c.at, reason: c.reason, decideBy: c.decideBy, link: APP_URL + page, lang: t.lang })
      : `🟢 ${v.legs[0]?.trainName ?? 'Your train'}: ${v.legs[0]?.delayMin ? v.legs[0].delayMin + ' min late' : 'on time'}.\n${APP_URL}${page}`;
    await sendText(m.from, msg, ['Status', 'My options', 'Rooms near station']);
  }
}

export async function handler(e: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const method = e.requestContext.http.method;
  if (!e.rawPath.startsWith('/api/')) {
    if (!existsSync(WEB)) return json(404, { error: 'Not found' });
    const w = webFile(WEB, e.rawPath);
    return { statusCode: 200, headers: w.headers, body: w.body.toString('base64'), isBase64Encoded: true };
  }
  const path = e.rawPath.replace(/^\/api/, '');
  const body = e.body ? JSON.parse(e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString() : e.body) : {};
  const seg = path.split('/').filter(Boolean);
  try {
    if (path === '/health') return json(200, { ok: true, time: Date.now() });
    if (path === '/config') { await learnAppUrl(e.headers?.['x-app-origin']); } if (path === '/config') return json(200, { vapidPublic: (await vapid()).publicKey, whatsapp: process.env.WA_NUMBER ?? '' });
    if (path === '/whatsapp' && method === 'GET') {
      const q = e.queryStringParameters ?? {};
      return q['hub.verify_token'] === process.env.WA_VERIFY ? { statusCode: 200, body: q['hub.challenge'] ?? '' } : json(403, { error: 'bad token' });
    }
    if (path === '/whatsapp' && method === 'POST') {
      // With the Meta app secret set, only calls signed by Meta get in.
      if (process.env.WA_APP_SECRET && !verifyWebhookSignature(rawBody(e), e.headers?.['x-hub-signature-256'])) return json(401, { error: 'bad signature' });
      await whatsapp(body); return json(200, { ok: true });
    }
    if (seg[0] === 'auth') { const r = await authRoutes(method, seg, body, e); if (r) return json(r.status, r.body); }
    if (seg[0] === 'me') { const r = await meRoutes(method, seg, body, e); if (r) return json(r.status, r.body); }

    // trips unit: search, stations, track, split, merge
    if (path === '/search' && method === 'GET') return json(200, await search(e.queryStringParameters ?? {}));
    if (path === '/stations' && method === 'GET') return json(200, { stations: await searchStationsAll(e.queryStringParameters?.q ?? '') });
    if (path === '/trips/merge' && method === 'POST') {
      const r = await mergeTrips(body?.tokens);
      // the merged trip shows in "My trips" of its owner and of whoever merged; the merged-away one drops out by itself
      const user = await userFromRequest(e), owner = (await load(r.token))?.owner;
      for (const phone of new Set([owner, user?.phone].filter((x): x is string => !!x))) await linkTrips(phone, [r.token]);
      return json(200, r);
    }

    if (seg[0] === 'trips' && seg.length === 1 && method === 'POST') {
      // only known fields from the body: the owner comes from a valid sign-in token, never from the client
      const user = await userFromRequest(e);
      const r = await createTrip({ text: body?.text, pnrs: body?.pnrs, demo: body?.demo, lang: body?.lang, trains: body?.trains, image: body?.image, owner: user?.phone });
      if (user) await linkTrips(user.phone, [r.token, ...(r.trips ?? []).map((x) => x.token)]);
      return json(201, r);
    }
    if (seg[0] === 'trips' && seg[1]) {
      const t = await load(seg[1]);
      if (!t) return json(404, { error: 'Trip not found' });
      if (seg.length === 2 && method === 'GET') return json(200, await liveView(t));
      if (seg[2] === 'legs' && method === 'POST') return json(200, await addLegs(t.token, body));
      if (seg[2] === 'legs' && seg[3] && method === 'DELETE') { await removeLeg(t.token, seg[3]); return json(200, { ok: true }); }
      if (seg[2] === 'track' && method === 'POST') return json(200, await startTracking(t.token));
      if (seg[2] === 'split' && method === 'POST') {
        const r = await splitTrip(t.token, body?.legId);
        const user = await userFromRequest(e);
        for (const phone of new Set([t.owner, user?.phone].filter((x): x is string => !!x))) await linkTrips(phone, [r.token]);
        return json(200, r);
      }
      if (seg[2] === 'recovery') {
        const ev = await evaluate(t);
        const i = Number(e.queryStringParameters?.i ?? ev.result.connections.findIndex((c) => c.level !== 'green'));
        const c = ev.result.connections[Math.max(0, i)];
        if (!c) return json(200, { none: true });
        return json(200, { ...(await buildRecovery({ id: t.token, legs: t.legs }, c, !!t.demo)), now: ev.now, speed: t.demo ? DEMO_SPEED : 1 });
      }
      if (seg[2] === 'push' && method === 'POST') {
        if (!body?.subscription?.endpoint) throw new UserError('Missing subscription');
        await put({ pk: `TRIP#${t.token}`, sk: `PUSH#${Buffer.from(body.subscription.endpoint).toString('base64url').slice(-40)}`, sub: body.subscription, ttl: ttl(30) });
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
    if (seg[0] === 'hotels' && seg[1]) {
      const code = seg[1].toUpperCase().slice(0, 6), night = Number(e.queryStringParameters?.night) || Date.now();
      const hotels = await hotelsCached(code, night);
      if (!hotels) await queueHotels(code);
      return json(200, { hotels: hotels ?? [], pending: !hotels });
    }
    if (seg[0] === 'trains' && seg[1] && seg[2] === 'record') {
      const [rows, reviews] = await Promise.all([query<any>(`RECORD#${seg[1]}`, undefined, { desc: true, limit: 30 }), query<any>(`REVIEW#${seg[1]}`, undefined, { limit: 200 })]);
      const tagCount: Record<string, number> = {};
      for (const r of reviews) for (const tg of r.tags ?? []) tagCount[tg] = (tagCount[tg] ?? 0) + 1;
      return json(200, { ...record(seg[1], rows.reverse()), reviews: reviews.length, rating: reviews.length >= 5 ? +(reviews.reduce((s, r) => s + r.stars, 0) / reviews.length).toFixed(1) : null, tags: Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k) });
    }
    return json(404, { error: 'Not found' });
  } catch (err: any) {
    if (err instanceof UserError) return json(err.status, { error: err.message });
    console.error(err);
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
}
void maskPnr;
