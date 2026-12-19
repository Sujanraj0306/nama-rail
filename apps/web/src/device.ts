/**
 * This phone's random id (no account needed). Sent with every API call (X-Device-Id): trips made here remember it, and
 * the phone's push subscription (POST /devices/:id/push) gets their alerts. Never shown. Same key as before
 * (`nama:device`), so ids already on phones keep working; one that does not fit the server's rule is made again.
 */
const KEY = 'nama:device';
export const DEVICE_RE = /^[A-Za-z0-9_-]{10,40}$/;

/** 22 url-safe random characters (about 128 bits). */
export function newDeviceId(rand: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from(rand(22), (b) => A[b & 63]).join('');
}

export function deviceId(store: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): string {
  try {
    const have = store?.getItem(KEY);
    if (have && DEVICE_RE.test(have)) return have;
    const id = newDeviceId();
    store?.setItem(KEY, id);
    return id;
  } catch { return newDeviceId(); } // storage blocked: a fresh id for this page
}
