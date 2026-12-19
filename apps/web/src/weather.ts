// Weather watch on the trip screen: what to show (pure, tested in weather.test.ts). The card is WeatherWatch.tsx.
import type { LegView, OfficialView, WeatherView, WxKind } from './api';

export const OPEN_METEO_URL = 'https://open-meteo.com/';
export const WX_ICON: Record<WxKind, string> = { fog: 'fog', rain: 'rain', storm: 'storm', heat: 'heat', snow: 'snow', landslide: 'landslide', flood: 'flood' };

const HOUR = 3_600_000;
/**
 * The forecast to show, or null: nothing checked yet, no hazard, or an unknown shape from an older server. `now` is the
 * trip's clock (offline: the phone's estimate), so a saved view never shows a hazard more than an hour past (as the
 * server does); the level is the worst item left.
 */
export function weatherShown(w: WeatherView | undefined | null, now?: number): WeatherView | null {
  if (!w || !Array.isArray(w.items)) return null;
  const official = officialShown(w, now);
  const items = w.level === 'watch' || w.level === 'warning' ? w.items.filter((i) => i && typeof i.text === 'string' && i.text && (now === undefined || !(typeof i.at === 'number' && i.at < now - HOUR))) : [];
  if (!items.length && !official.length) return null;
  const level = items.some((i) => i.level === 'warning') ? 'warning' : items.some((i) => i.level === 'watch') ? 'watch' : 'none';
  return { ...w, items, level, official };
}

/**
 * What the Weather watch card says (WeatherWatch.tsx):
 * - 'hazard': a watch, a warning or an official warning (weatherShown);
 * - 'clear': a real trip whose route was checked with nothing found: "No weather risk on your route · checked HH:MM",
 *   until its last train is due;
 * - 'pending': a real trip not checked yet, until its last train is due; `soon`: inside the 24 h before the first train
 *   (the server's next tick checks it), else the first check is still ahead;
 * - null: nothing to show (the demo outside its sample, a finished trip, an unknown shape).
 */
export type WeatherCard = { mode: 'hazard'; w: WeatherView } | { mode: 'clear'; checkedAt: number } | { mode: 'pending'; soon: boolean };
export function weatherCard(w: WeatherView | undefined | null, now: number | undefined, trip: { demo?: boolean; firstDep?: number; lastArr?: number }): WeatherCard | null {
  const shown = weatherShown(w, now);
  if (shown) return { mode: 'hazard', w: shown };
  if (trip.demo || w?.sample) return null;
  // 'clear' and 'pending' only until the last train is due: a finished trip has no route ahead to check
  const ahead = now === undefined || trip.lastArr === undefined || now <= trip.lastArr;
  if (!ahead) return null;
  if (w && Array.isArray(w.items) && typeof w.checkedAt === 'number') return { mode: 'clear', checkedAt: w.checkedAt };
  if (w == null) return { mode: 'pending', soon: now !== undefined && trip.firstDep !== undefined && trip.firstDep - now <= 24 * HOUR };
  return null;
}

/** Official warnings still valid by the trip's clock (shown as published, with their source); [] for an older server. */
export function officialShown(w: WeatherView | undefined | null, now?: number): OfficialView[] {
  if (!w || !Array.isArray(w.official)) return [];
  return w.official.filter((o) => o && typeof o.text === 'string' && o.text && typeof o.source === 'string' && (now === undefined || !(typeof o.until === 'number' && o.until < now)));
}

/** Train facts to show first: one per leg whose live status says cancelled, diverted or rescheduled (known kinds only). */
export function trainFacts(legs: LegView[] | undefined): (NonNullable<LegView['trainFact']> & { legId: string; trainNo: string })[] {
  return (legs ?? []).filter((l) => l.trainFact && ['cancelled', 'diverted', 'rescheduled'].includes(l.trainFact.kind) && l.trainFact.text)
    .map((l) => ({ ...l.trainFact!, legId: l.id, trainNo: l.trainNo }));
}

/** An item's line in the user's language (the English line when a Hindi one is missing). */
export const wxText = (i: { text: string; textHi?: string }, lang: 'en' | 'hi') => (lang === 'hi' && i.textHi ? i.textHi : i.text);

/** The icon for the card: the first (worst) item's hazard. */
export const wxIcon = (w: WeatherView) => WX_ICON[w.items[0]?.kind] ?? 'info';
