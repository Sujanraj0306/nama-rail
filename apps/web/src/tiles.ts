/**
 * Map tiles along the route, saved while online so the map still shows land offline. OpenFreeMap allows caching; we
 * fetch a bounded set once per route (about 400 tiles at most) into the service worker's 'route-tiles' cache. With no
 * tiles at all the route line, station dots and the train marker still draw on a plain background (RouteMap).
 */
import type { TripView } from './api';

export const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const TILE_CAP = 400;
export interface Tile { z: number; x: number; y: number }

export const lonToX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
export function latToY(lat: number, z: number): number {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

/** Tiles at zoom z that a line through the points crosses, widened by `buffer` tiles on every side. */
export function corridor(points: { lat: number; lon: number }[], z: number, buffer: number): Tile[] {
  const n = 2 ** z, seen = new Set<string>(), out: Tile[] = [];
  const add = (x: number, y: number) => {
    for (let dx = -buffer; dx <= buffer; dx++) for (let dy = -buffer; dy <= buffer; dy++) {
      const tx = x + dx, ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= n || ty >= n) continue;
      const k = `${tx}/${ty}`;
      if (!seen.has(k)) { seen.add(k); out.push({ z, x: tx, y: ty }); }
    }
  };
  const step = 360 / n / 4; // a quarter tile: no tile on the line is skipped
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[i + 1] ?? a;
    const k = Math.max(1, Math.ceil(Math.max(Math.abs(b.lat - a.lat), Math.abs(b.lon - a.lon)) / step));
    for (let j = 0; j <= k; j++) add(lonToX(a.lon + ((b.lon - a.lon) * j) / k, z), latToY(a.lat + ((b.lat - a.lat) * j) / k, z));
  }
  return out;
}

/**
 * The tiles to save: whole zoom levels along the route from `minZoom` up while they fit under the cap (a tile of
 * margin on the low ones), then a closer look around the stations where the passenger changes or gets down.
 */
export function routeTiles(route: { lat: number; lon: number }[], keyStations: { lat: number; lon: number }[], opts: { minZoom?: number; maxZoom?: number; cap?: number } = {}): Tile[] {
  const { minZoom = 5, maxZoom = 11, cap = TILE_CAP } = opts;
  if (!route.length) return [];
  const out: Tile[] = [], seen = new Set<string>();
  const take = (ts: Tile[]) => { const fresh = ts.filter((t) => !seen.has(`${t.z}/${t.x}/${t.y}`)); if (out.length + fresh.length > cap) return false; for (const t of fresh) { seen.add(`${t.z}/${t.x}/${t.y}`); out.push(t); } return true; };
  for (let z = minZoom; z <= maxZoom; z++) if (!take(corridor(route, z, z <= 8 ? 1 : 0))) break;
  for (const z of [12, 13]) for (const s of keyStations) take(corridor([s], z, 1));
  return out;
}

/**
 * How much to save on this connection. Wi-Fi or unknown (iPhone): up to 400 tiles and 30 MB. Mobile data or a slow
 * network: 150 tiles and 8 MB (low zooms first: the whole route, less detail), so a daily data pack is not used up.
 */
export interface TileBudget { cap: number; maxBytes: number }
export function tileBudget(conn?: { type?: string; effectiveType?: string } | null): TileBudget {
  const cellular = conn?.type === 'cellular' || /^(slow-2g|2g|3g)$/.test(conn?.effectiveType ?? '');
  return cellular ? { cap: 150, maxBytes: 8 * 1024 * 1024 } : { cap: TILE_CAP, maxBytes: 30 * 1024 * 1024 };
}

/** {z}/{x}/{y} into a TileJSON tiles template */
export const tileUrl = (template: string, t: Tile) => template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));

/** Route signature: the same stops need no second download. */
export const routeSig = (v: TripView) => v.legs.map((l) => (l.stops ?? []).map((s) => s.code).join('-')).join('|');

export interface TilesSaved { sig: string; at: number; ok: number; failed: number; bytes?: number }
const KEY = (token: string) => `nama:tiles:${token}`;
export function tilesSaved(token: string): TilesSaved | null { try { return JSON.parse(localStorage.getItem(KEY(token)) ?? 'null'); } catch { return null; } }

/** Should this trip's tiles be fetched now? Online, a real browser (not a test robot), not already done for this route this week. */
export function wantTiles(v: TripView, saved: TilesSaved | null, env: { online: boolean; webdriver: boolean; saveData: boolean }, realNow: number): boolean {
  if (!env.online || env.webdriver || env.saveData) return false;
  if (!v.legs.some((l) => (l.stops?.length ?? 0) >= 2)) return false;
  const last = v.legs[v.legs.length - 1];
  if (!v.demo && last && realNow > last.schedArr + 6 * 3_600_000) return false; // the trip is over
  return !(saved && saved.sig === routeSig(v) && saved.ok > 0 && realNow - saved.at < 7 * 86_400_000);
}

/** Templates of the style's tile sources, each with its zoom range (read through the service worker, like the map does). */
async function templates(): Promise<{ url: string; minzoom: number; maxzoom: number }[]> {
  const style = await (await fetch(STYLE_URL)).json();
  const out: { url: string; minzoom: number; maxzoom: number }[] = [];
  for (const s of Object.values<any>(style?.sources ?? {})) {
    if (s?.type !== 'vector' && s?.type !== 'raster') continue;
    const tj = Array.isArray(s.tiles) ? s : s.url ? await (await fetch(s.url)).json().catch(() => null) : null;
    const url = tj?.tiles?.[0];
    if (typeof url === 'string' && /^https:\/\/[a-z0-9.-]*openfreemap\.org\//.test(url)) out.push({ url, minzoom: tj.minzoom ?? s.minzoom ?? 0, maxzoom: tj.maxzoom ?? s.maxzoom ?? 14 });
  }
  return out;
}

let running = false;
/** Save the route's map tiles in the service worker's cache (once per route). Quiet on any failure: the plain map still works. */
export async function prefetchRouteTiles(v: TripView, token: string): Promise<void> {
  const nav = navigator as Navigator & { connection?: { saveData?: boolean; type?: string; effectiveType?: string } };
  if (running || !('serviceWorker' in nav) || !wantTiles(v, tilesSaved(token), { online: nav.onLine, webdriver: !!nav.webdriver, saveData: !!nav.connection?.saveData }, Date.now())) return;
  running = true;
  try {
    const reg = await nav.serviceWorker.ready;
    if (!reg.active) return;
    const route = v.legs.flatMap((l) => l.stops ?? []);
    const keys = v.legs.map((l) => l.stops?.find((s) => s.code === l.to)).filter((s): s is NonNullable<typeof s> => !!s);
    const budget = tileBudget(nav.connection);
    const tiles = routeTiles(route, keys, { cap: budget.cap });
    const urls = (await templates()).flatMap((s) => tiles.filter((t) => t.z >= s.minzoom && t.z <= s.maxzoom).map((t) => tileUrl(s.url, t))).slice(0, budget.cap + 100);
    if (!urls.length) return;
    const done = await new Promise<{ ok: number; failed: number; bytes?: number }>((resolve) => {
      const ch = new MessageChannel();
      const timer = setTimeout(() => resolve({ ok: 0, failed: urls.length }), 120_000);
      ch.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
      reg.active!.postMessage({ type: 'nama-prefetch-tiles', urls, maxBytes: budget.maxBytes }, [ch.port2]);
    });
    localStorage.setItem(KEY(token), JSON.stringify({ sig: routeSig(v), at: Date.now(), ok: done.ok, failed: done.failed, bytes: done.bytes } satisfies TilesSaved));
    window.dispatchEvent(new CustomEvent('nama:tiles-saved', { detail: token }));
  } catch { /* offline or blocked: try again next time */ } finally { running = false; }
}
