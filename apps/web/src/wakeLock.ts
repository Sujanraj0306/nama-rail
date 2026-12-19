/**
 * Keep the screen on while a trip is tracked (Screen Wake Lock). The browser drops the lock when the page is hidden
 * (app closed, phone locked, another app on top); it is taken again when the page is visible. A web page cannot track
 * in the background, so the app says so on screen.
 */
import { useEffect, useRef, useState } from 'react';

interface Sentinel { release(): Promise<void>; addEventListener(type: 'release', f: () => void): void }
export interface WakeDeps {
  wakeLock?: { request(type: 'screen'): Promise<Sentinel> };
  doc: { visibilityState: string; addEventListener(t: 'visibilitychange', f: () => void): void; removeEventListener(t: 'visibilitychange', f: () => void): void };
}

export function createWakeLock(deps: WakeDeps, onChange: (active: boolean) => void) {
  let want = false, held: Sentinel | null = null, asking = false;
  async function take() {
    if (!want || held || asking || !deps.wakeLock || deps.doc.visibilityState !== 'visible') return;
    asking = true;
    try {
      const s = await deps.wakeLock.request('screen');
      if (!want) { await s.release().catch(() => {}); return; }
      held = s;
      s.addEventListener('release', () => { if (held === s) { held = null; onChange(false); } });
      onChange(true);
    } catch { onChange(false); } // battery saver, or not allowed here
    finally { asking = false; }
  }
  const onVisible = () => { if (deps.doc.visibilityState === 'visible') void take(); };
  deps.doc.addEventListener('visibilitychange', onVisible);
  return {
    supported: !!deps.wakeLock,
    set(w: boolean) {
      want = w;
      if (w) return take();
      if (held) { const s = held; held = null; s.release().catch(() => {}); onChange(false); }
    },
    dispose() { this.set(false); deps.doc.removeEventListener('visibilitychange', onVisible); },
  };
}

/** The user's choice, default on: tracking keeps the screen on unless they turned it off. */
export const WAKE_KEY = 'nama:wake';
export const wakePref = () => { try { return localStorage.getItem(WAKE_KEY) !== '0'; } catch { return true; } };
export const setWakePref = (on: boolean) => { try { localStorage.setItem(WAKE_KEY, on ? '1' : '0'); } catch { /* private mode */ } };

/** Hold the screen awake while `want` is true. */
export function useWakeLock(want: boolean): { supported: boolean; active: boolean } {
  const [active, setActive] = useState(false);
  const lock = useRef<ReturnType<typeof createWakeLock> | null>(null);
  if (!lock.current && typeof document !== 'undefined') lock.current = createWakeLock({ wakeLock: (navigator as any).wakeLock, doc: document }, setActive);
  useEffect(() => () => lock.current?.dispose(), []);
  useEffect(() => { void lock.current?.set(want); }, [want]);
  return { supported: !!lock.current?.supported, active };
}
