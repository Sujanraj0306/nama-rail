/**
 * Train-level facts (Group 5b): the live feed says the train itself is cancelled, diverted or rescheduled (rail.ts
 * trainFactOf, from the trackTrainV2 call the tick already makes; no extra RailKit call). Facts beat forecasts: the trip
 * screen shows them first, above the weather watch, and one push goes out per fact (claimed under SENT#<token>).
 * Only from the feed's own words; never inferred from weather or delays. Never for the demo.
 */
import { incr } from './db';
import { notifyFact } from './notify';
import { station, type TrainFact, type TripLeg } from './rail';

/** GET /trips/:token legs[].trainFact */
export interface TrainFactView { kind: TrainFact['kind']; text: string; textHi: string; feedText?: string; at: number; source: 'live' }

const nameOf = (code: string) => station(code)?.name ?? code;

/** The line, in English and Hindi: what the railway's live status says, and what to check. */
export function factText(f: Pick<TrainFact, 'kind'>, l: Pick<TripLeg, 'trainNo' | 'from' | 'to'>): { title: string; titleHi: string; text: string; textHi: string } {
  const from = nameOf(l.from), to = nameOf(l.to);
  if (f.kind === 'cancelled') return { title: 'Train cancelled', titleHi: 'ट्रेन रद्द',
    text: `Train ${l.trainNo} is cancelled, says the railway's live status. Check before you leave.`,
    textHi: `रेलवे की लाइव स्थिति के अनुसार ट्रेन ${l.trainNo} रद्द है। निकलने से पहले जाँच लें।` };
  if (f.kind === 'diverted') return { title: 'Train diverted', titleHi: 'ट्रेन का रास्ता बदला',
    text: `Train ${l.trainNo} is diverted, says the railway's live status. Check that it still stops at ${from} and ${to}.`,
    textHi: `रेलवे की लाइव स्थिति के अनुसार ट्रेन ${l.trainNo} का रास्ता बदला गया है। जाँच लें कि यह ${from} और ${to} पर रुकेगी।` };
  return { title: 'Train rescheduled', titleHi: 'ट्रेन का समय बदला',
    text: `Train ${l.trainNo} is rescheduled, says the railway's live status. Check its new departure time.`,
    textHi: `रेलवे की लाइव स्थिति के अनुसार ट्रेन ${l.trainNo} का समय बदला गया है। नया छूटने का समय जाँच लें।` };
}

/** The view's legs[].trainFact (real trips only). */
export function factView(l: TripLeg): TrainFactView | undefined {
  const f = l.fact;
  if (!f) return undefined;
  const { text, textHi } = factText(f, l);
  return { kind: f.kind, text, textHi, ...(f.feedText ? { feedText: f.feedText } : {}), at: f.at, source: 'live' };
}

/** Is a push due for this leg's fact? Once per fact kind; never after the passenger left the train. */
export const factAlertDue = (l: Pick<TripLeg, 'fact' | 'factSent' | 'arrivedAt'>) => !!l.fact && l.fact.kind !== l.factSent && !l.arrivedAt;

/**
 * One push per fact (per leg and kind), claimed under SENT#<token> / FACT#<legId>#<kind> so two runs never send it
 * twice. A cancelled train on a trip with more than one train gets no fact push: every such leg is part of a change, and
 * the level alert for that change already reports the cancellation. Marks `factSent` on the leg (the caller saves the trip). Returns how many pushes went out.
 */
export async function sendFacts(t: { token: string; lang: 'en' | 'hi'; demo?: unknown; legs: TripLeg[] }): Promise<number> {
  if (t.demo) return 0;
  let sent = 0;
  for (const l of t.legs) {
    if (!factAlertDue(l)) continue;
    const f = l.fact!;
    l.factSent = f.kind;
    // a cancelled train on a trip with a change: the engine's level alert already says "Train X is cancelled." (red)
    if (f.kind === 'cancelled' && t.legs.length > 1) continue;
    const claim = await incr(`SENT#${t.token}`, `FACT#${l.id}#${f.kind}`, { below: 1, ttl: Math.floor(Date.now() / 1000) + 3 * 86400 });
    if (claim === null) continue; // another run sent it already
    const w = factText(f, l);
    sent += (await notifyFact(t.token, l.id, t.lang === 'hi' ? { title: w.titleHi, body: w.textHi } : { title: w.title, body: w.text }).catch((e) => { console.error('fact alert', (e as Error)?.message); return []; })).length;
  }
  return sent;
}
