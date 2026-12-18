/**
 * "Your station is coming" banner on the Live screen: which station to show, and whether this station and threshold
 * already buzzed on this phone. Same thresholds as the server's alerts (20 and 10 minutes).
 */
import { ARRIVAL_THRESHOLDS, type ArrivalView } from '@nama/engine';

export const BANNER_WITHIN_MIN = Math.max(...ARRIVAL_THRESHOLDS); // 20

/** The nearest station where the passenger gets down that is at most 20 minutes away, if any. */
export function dueStation(arrivals: ArrivalView[] | undefined, within = BANNER_WITHIN_MIN): ArrivalView | undefined {
  return (arrivals ?? [])
    .filter((a) => Number.isFinite(a.minutesAway) && a.minutesAway >= 0 && a.minutesAway <= within)
    .sort((a, b) => a.minutesAway - b.minutesAway)[0];
}

/** The smallest threshold already reached: 20 → 20, 14 → 20, 9 → 10. */
export const thresholdFor = (minutesAway: number) => [...ARRIVAL_THRESHOLDS].sort((a, b) => a - b).find((t) => minutesAway <= t) ?? BANNER_WITHIN_MIN;

/**
 * Should the phone buzz now? Once per station and threshold. Seeing a station first at 8 minutes marks 20 as done too,
 * so a later refresh never buzzes "20 min" after "10 min". Returns the marks to keep.
 */
export function buzzStep(fired: string[], a: ArrivalView): { buzz: boolean; fired: string[] } {
  const t = thresholdFor(a.minutesAway);
  const key = `${a.code}:${t}`;
  if (fired.includes(key)) return { buzz: false, fired };
  const add = ARRIVAL_THRESHOLDS.filter((x) => x >= t).map((x) => `${a.code}:${x}`);
  return { buzz: true, fired: [...new Set([...fired, ...add])] };
}

const KEY = (token: string) => `nama:arrive:${token}`;
export function loadFired(token: string): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEY(token)) ?? '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}
export function saveFired(token: string, fired: string[]) {
  try { localStorage.setItem(KEY(token), JSON.stringify(fired.slice(-40))); } catch { /* storage full: worst case it buzzes again */ }
}

/** Short vibration and a soft two-note chime. Browsers allow both only after the user has touched the page; failures are silent. */
export function buzz() {
  try { navigator.vibrate?.([180, 90, 180]); } catch { /* not supported */ }
  try {
    const AC: typeof AudioContext | undefined = (window as any).AudioContext ?? (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const t0 = ctx.currentTime + 0.02;
    [[880, 0], [660, 0.22]].forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.55);
    });
    setTimeout(() => ctx.close().catch(() => {}), 1200);
  } catch { /* no audio */ }
}
