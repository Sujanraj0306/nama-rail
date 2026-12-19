/**
 * A PNR the server could not check yet (POST /trips said pnr-pending or pnr-not-found): kept on this phone only
 * (sessionStorage, never logged or shown in full) so the Train no. tab can send it with the train; the server keeps it
 * on the leg and checks it again from the tick.
 */
const KEY = 'nama:pendingPnr';
const KEEP_MS = 24 * 3_600_000;
export const maskPnr = (p: string) => '••••' + p.slice(-2);

type Box = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const box = (): Box | undefined => { try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage; } catch { return undefined; } };

/** The PNR in what the user typed or pasted that the server's masked one ('••••29') names; the only one when unmasked. */
export function pnrForMask(text: string, masked?: string): string | undefined {
  const all = [...new Set(String(text ?? '').match(/(?<!\d)\d{10}(?!\d)/g) ?? [])];
  const tail = masked && /\d{2}$/.exec(masked)?.[0];
  const hit = tail ? all.filter((p) => p.endsWith(tail)) : all;
  return hit.length === 1 ? hit[0] : undefined;
}
/** The full PNR the server sends back for a picture or PDF (params.keep: the phone never typed it). */
export const pnrFromError = (params?: Record<string, string>) => (params && /^\d{10}$/.test(params.keep ?? '') ? params.keep : undefined);
export function keepPnr(pnr: string, now = Date.now(), s = box()) {
  if (/^\d{10}$/.test(pnr)) s?.setItem(KEY, JSON.stringify({ pnr, at: now }));
}
/** The kept PNR, for a day at most. */
export function keptPnr(now = Date.now(), s = box()): string | undefined {
  try {
    const v = JSON.parse(s?.getItem(KEY) ?? 'null');
    return v && /^\d{10}$/.test(v.pnr) && now - v.at < KEEP_MS ? v.pnr : undefined;
  } catch { return undefined; }
}
export const clearPnr = (s = box()) => s?.removeItem(KEY);
/** The error codes that offer "Add the train by number". */
export const offersTrainNo = (code: string | undefined) => code === 'pnr-pending' || code === 'pnr-not-found';
