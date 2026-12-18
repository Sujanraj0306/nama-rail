/** In-memory stand-in for ../db in tests: vi.mock('./db', () => import('./testing/memdb')). `store` is shared. */
export const store = new Map<string, any>();
const k = (pk: string, sk: string) => pk + '|' + sk;
export const ACTIVE = 'ACTIVE';
export const ttl = (days: number) => Math.floor(Date.now() / 1000) + days * 86400;
export async function put(i: any) { store.set(k(i.pk, i.sk), structuredClone(i)); }
export async function get(pk: string, sk: string) { return structuredClone(store.get(k(pk, sk))); }
export async function del(pk: string, sk: string) { store.delete(k(pk, sk)); }
export async function query(pk: string, prefix?: string, opts: { limit?: number; desc?: boolean; since?: string } = {}) {
  let rows = [...store.values()].filter((i) => i.pk === pk && (opts.since ? i.sk >= opts.since : !prefix || i.sk.startsWith(prefix))).sort((a, b) => (a.sk < b.sk ? -1 : 1));
  if (opts.desc) rows.reverse();
  if (opts.limit) rows = rows.slice(0, opts.limit);
  return structuredClone(rows);
}
export async function incr(pk: string, sk: string, opts: { by?: number; below?: number; ttl?: number } = {}) {
  const cur = store.get(k(pk, sk));
  if (opts.below !== undefined && (cur?.n ?? 0) >= opts.below) return null;
  const n = (cur?.n ?? 0) + (opts.by ?? 1);
  store.set(k(pk, sk), { ...cur, pk, sk, n, ...(opts.ttl ? { ttl: opts.ttl } : {}) });
  return n;
}
export async function putIf(i: any, attr: string, was: number | undefined, mustExist: boolean) {
  const cur = store.get(k(i.pk, i.sk));
  if ((mustExist && !cur) || cur?.[attr] !== was) return false;
  store.set(k(i.pk, i.sk), structuredClone(i));
  return true;
}
