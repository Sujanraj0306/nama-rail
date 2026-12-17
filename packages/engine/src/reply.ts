import { Level } from './types';

const EMOJI: Record<Level, string> = { green: '🟢', amber: '🟡', orange: '🟠', red: '🔴' };
const NAME: Record<Level, string> = { green: 'On track', amber: 'Tight', orange: 'At risk', red: 'Missed' };
const HI: Record<Level, string> = { green: 'समय पर', amber: 'कम समय', orange: 'खतरे में', red: 'छूट गई' };

export const levelName = (l: Level, lang: 'en' | 'hi' = 'en') => (lang === 'hi' ? HI[l] : NAME[l]);

function hhmm(t: number): string {
  // IST display regardless of server timezone
  const d = new Date(t + 5.5 * 3_600_000);
  let h = d.getUTCHours(); const m = d.getUTCMinutes();
  const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
export const istTime = hhmm;

/**
 * One-line status for WhatsApp, push or SMS. Never includes PNR, names, coach or berth.
 */
export function statusLine(p: { level: Level; at: string; reason: string; decideBy?: number; link: string; lang?: 'en' | 'hi' }): string {
  const lang = p.lang ?? 'en';
  const head = `${EMOJI[p.level]} ${levelName(p.level, lang)} · ${p.at}`;
  const by = p.decideBy ? (lang === 'hi' ? ` ${hhmm(p.decideBy)} तक फ़ैसला करें।` : ` Decide by ${hhmm(p.decideBy)}.`) : '';
  return `${head}\n${p.reason}${by}\n${p.link}`;
}

/** Remove anything that looks like a PNR or berth before text leaves the app. */
export function scrub(text: string): string {
  return text.replace(/\b\d{10}\b/g, '[PNR]').replace(/\b(?:[A-Z]{1,2}\d{1,2})[\s/-]?\d{1,2}\b/g, '[seat]');
}
