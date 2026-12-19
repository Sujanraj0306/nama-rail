// Weather watch on the trip screen: what to show (pure, tested in weather.test.ts). The card is WeatherWatch.tsx.
import type { WeatherView, WxKind } from './api';

export const OPEN_METEO_URL = 'https://open-meteo.com/';
export const WX_ICON: Record<WxKind, string> = { fog: 'fog', rain: 'rain', storm: 'storm', heat: 'heat', snow: 'snow' };

const HOUR = 3_600_000;
/**
 * The forecast to show, or null: nothing checked yet, no hazard, or an unknown shape from an older server. `now` is the
 * trip's clock (offline: the phone's estimate), so a saved view never shows a hazard more than an hour past (as the
 * server does); the level is the worst item left.
 */
export function weatherShown(w: WeatherView | undefined | null, now?: number): WeatherView | null {
  if (!w || (w.level !== 'watch' && w.level !== 'warning') || !Array.isArray(w.items)) return null;
  const items = w.items.filter((i) => i && typeof i.text === 'string' && i.text && (now === undefined || !(typeof i.at === 'number' && i.at < now - HOUR)));
  if (!items.length) return null;
  const level = items.some((i) => i.level === 'warning') ? 'warning' : items.some((i) => i.level === 'watch') ? 'watch' : w.level;
  return { ...w, items, level };
}

/** An item's line in the user's language (the English line when a Hindi one is missing). */
export const wxText = (i: { text: string; textHi?: string }, lang: 'en' | 'hi') => (lang === 'hi' && i.textHi ? i.textHi : i.text);

/** The icon for the card: the first (worst) item's hazard. */
export const wxIcon = (w: WeatherView) => WX_ICON[w.items[0]?.kind] ?? 'info';
