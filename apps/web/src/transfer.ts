/**
 * Text for a change between two different stations by road (the transfer card between two trains, and search route
 * chips), in English and Hindi. The numbers come from the engine (transfer.ts): road km and minutes, the minutes the
 * change allows, and typical cab, auto and bus fares, always shown as approximate.
 */
import { fareText, roundRoadMin, type FareRange, type TransferInfo } from '@nama/engine';
import { short } from './flow';
import { Dict, Lang, mins } from './i18n';

export interface TransferText {
  /** 'Coimbatore JN → Mettupalayam' */
  route: string;
  /** 'about 45 km · about 50 min by road' */
  line: string;
  /** road time not from a routing service: the card says it is an estimate */
  estimate: boolean;
  /** 'We allow 1 h 11 min, with getting out and in at the stations.' */
  allow: string;
  /** cab, auto (up to 50 km), bus: '₹910–1,190' */
  fares: { key: 'cab' | 'auto' | 'bus'; label: string; text: string }[];
  /** for screen readers: the whole card in one sentence */
  label: string;
}

const km = (x: number, lang: Lang) => `${x >= 10 ? Math.round(x) : Math.round(x * 10) / 10} ${lang === 'hi' ? 'किमी' : 'km'}`;

/** Everything the transfer card says, in the app's language. */
export function transferText(tr: TransferInfo, t: Dict, lang: Lang): TransferText {
  const road = mins(roundRoadMin(tr.roadMin), lang), allowMin = mins(tr.transferMin, lang);
  const route = `${short(tr.fromName, tr.from)} → ${short(tr.toName, tr.to)}`;
  // a change inside one city keeps the city's cross-town time until the real road time is known: then no guessed road
  // minutes next to it (a straight-line guess of '4 min' would contradict the 75 min allowed)
  const city = crossTown(tr);
  const line = city ? t.trLineKm(km(tr.km, lang)) : t.trLine(km(tr.km, lang), road);
  const allow = city ? t.trAllowCity(allowMin) : t.trAllow(allowMin);
  const list: [TransferText['fares'][number]['key'], FareRange | undefined][] = [['cab', tr.cabFare], ['auto', tr.autoFare], ['bus', tr.busFare]];
  const fares = list.filter((x): x is [TransferText['fares'][number]['key'], FareRange] => !!x[1]).map(([key, f]) => ({ key, label: t.trMode[key], text: fareText(f) }));
  const estimate = tr.source === 'estimate';
  const label = `${t.trByRoad}: ${route}. ${line}${estimate ? ` (${t.trEstimate})` : ''}. ${allow} ${t.trFares}: ${fares.map((f) => `${f.label} ${f.text}`).join(', ')} (${t.trApprox}).`;
  return { route, line, estimate, allow, fares, label };
}

/** A change across one city without a known road time: the city's fixed cross-town time applies. */
const crossTown = (tr: TransferInfo) => tr.kind === 'same-city' && tr.source === 'estimate';

/** The search route chip's road part: 'about 50 min by road', or '1 h 15 min to cross town' (one city, road time unknown). */
export const transferChip = (tr: TransferInfo, t: Dict, lang: Lang) => crossTown(tr)
  ? t.trChipCity(mins(tr.transferMin, lang))
  : t.trChip(mins(roundRoadMin(tr.roadMin), lang)) + (tr.source === 'estimate' ? ` (${t.trEstimate})` : '');
