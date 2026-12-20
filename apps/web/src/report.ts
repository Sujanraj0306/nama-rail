/**
 * Bug reports: the last error the app saw (kept for this session, attached to a report) and the report itself.
 * Errors from other sites' scripts (map tiles, browser extensions) are ignored: they are not ours to report.
 */
const KEY = 'nama:lastError';
export interface SeenError { message: string; stack?: string; at: number; page: string }

/** Remember an error; returns true when it is ours (same-origin script or our own code), i.e. worth offering a report. */
export function recordError(message: string, stack?: string, source?: string): boolean {
  if (!message || /ResizeObserver loop|Script error\.?$|Load failed|NetworkError|Failed to fetch|AbortError/i.test(message)) return false;
  if (source && !source.startsWith(location.origin)) return false;
  const e: SeenError = { message: message.slice(0, 400), stack: stack?.slice(0, 1500), at: Date.now(), page: location.pathname + location.search };
  try { sessionStorage.setItem(KEY, JSON.stringify(e)); } catch {}
  return true;
}
export function lastError(): SeenError | null {
  try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; }
}
export const forgetError = () => { try { sessionStorage.removeItem(KEY); } catch {} };

/** The app's build (the main script's hashed file name): enough to know which version the report came from. */
export const appVersion = () => (document.querySelector('script[type=module][src*="index-"]') as HTMLScriptElement | null)?.src.match(/index-([\w-]+)\.js/)?.[1] ?? 'dev';

/** Shown to the user before sending, and sent with the report. */
export function technicalDetails(err: SeenError | null, from: string): { page: string; version: string; ua: string; error?: string } {
  return { page: err?.page ?? from, version: appVersion(), ua: navigator.userAgent.slice(0, 300), ...(err ? { error: `${err.message}${err.stack ? '\n' + err.stack : ''}` } : {}) };
}

/** Starts listening for uncaught errors; `onOurs` is called for each one worth a report (the app shows a toast). */
export function watchErrors(onOurs: () => void) {
  addEventListener('error', (e) => { if (recordError(e.message, e.error?.stack, e.filename)) onOurs(); });
  addEventListener('unhandledrejection', (e) => {
    const r: any = e.reason;
    if (recordError(String(r?.message ?? r ?? ''), r?.stack)) onOurs();
  });
}
