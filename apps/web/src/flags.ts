/**
 * Server switches from GET /api/config, read once per start (a reload picks up a change; no new build needed).
 * waEnabled: show WhatsApp (sign-in with WhatsApp, Save contact, Say hi). Off until Meta verifies the business; then the
 * app shows the "Coming soon" card instead. The last answer is kept on the phone for starts without network.
 */
import { useEffect, useState } from 'react';
import { api, type AppConfig } from './api';

const KEY = 'nama:wa';
let cfg: Promise<AppConfig> | null = null;

export function loadConfig(): Promise<AppConfig> {
  return (cfg ??= api.config().then((c) => {
    try { localStorage.setItem(KEY, c.waEnabled ? '1' : '0'); } catch { /* ignore */ }
    return c;
  }).catch((e) => { cfg = null; throw e; }));
}

/** The last known value (off when never asked). */
export const waEnabledNow = (): boolean => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

export function useWaEnabled(): boolean {
  const [on, setOn] = useState(waEnabledNow);
  useEffect(() => { let live = true; loadConfig().then((c) => { if (live) setOn(!!c.waEnabled); }).catch(() => {}); return () => { live = false; }; }, []);
  return on;
}
