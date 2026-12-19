/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: any };
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
// the first visit is served by this worker too (map tiles saved for offline, the app shell after a reload offline)
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// a new version takes over at once instead of waiting for every open tab to close (pages then reload onto it)
self.addEventListener('install', () => { self.skipWaiting(); });
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));

// Map tiles, styles and fonts: keep the ones already seen so the route map works offline, and the tiles saved along a
// trip's route ('route-tiles', filled by the app while online, see tiles.ts).
const ROUTE_TILES = 'route-tiles';
const ROUTE_TILES_MAX = 1600; // about four trips
const seenTiles = new CacheFirst({ cacheName: 'tiles', plugins: [new ExpirationPlugin({ maxEntries: 1500, maxAgeSeconds: 30 * 86400 })] });
registerRoute(({ url }) => url.hostname.endsWith('openfreemap.org'), async (o) => {
  const saved = await caches.open(ROUTE_TILES).then((c) => c.match(o.request, { ignoreVary: true })).catch(() => undefined);
  return saved ?? seenTiles.handle({ request: o.request, event: o.event as ExtendableEvent });
});

/**
 * Fetch the route's tiles (4 at a time, OpenFreeMap only) into 'route-tiles', stopping once `maxBytes` were downloaded
 * (30 MB at most); answer { ok, failed, bytes } on the port.
 */
async function saveTiles(urls: unknown, port?: MessagePort, maxBytes?: unknown) {
  const list = (Array.isArray(urls) ? urls : []).filter((u): u is string => typeof u === 'string' && /^https:\/\/[a-z0-9.-]*openfreemap\.org\//.test(u)).slice(0, 500);
  const budget = Math.min(30 * 1024 * 1024, typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : 30 * 1024 * 1024);
  const cache = await caches.open(ROUTE_TILES);
  let ok = 0, failed = 0, i = 0, bytes = 0;
  const worker = async () => {
    while (i < list.length && bytes < budget) {
      const u = list[i++];
      try {
        if (await cache.match(u, { ignoreVary: true })) { ok++; continue; }
        const r = await fetch(u, { mode: 'cors', credentials: 'omit' });
        if (!r.ok) { failed++; continue; }
        const body = await r.clone().arrayBuffer();
        bytes += body.byteLength;
        await cache.put(u, r); ok++;
      } catch { failed++; }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const keys = await cache.keys(); // oldest first: keep the cache bounded
  for (const k of keys.slice(0, Math.max(0, keys.length - ROUTE_TILES_MAX))) await cache.delete(k);
  port?.postMessage({ ok, failed, bytes });
}

self.addEventListener('push', (e) => {
  const d = (() => { try { return e.data?.json(); } catch { return { title: 'Nama Rail', body: e.data?.text() }; } })();
  e.waitUntil(self.registration.showNotification(d.title ?? 'Nama Rail', { body: d.body, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'nama-' + (d.url ?? ''), data: { url: d.url ?? '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url ?? '/';
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) if ('focus' in c) { await (c as WindowClient).navigate(url); return (c as WindowClient).focus(); }
    return self.clients.openWindow(url);
  })());
});
self.addEventListener('message', (e) => {
  // workbox-window (registerSW autoUpdate) sends { type: 'SKIP_WAITING' }; the plain string is kept for older pages
  if (e.data === 'SKIP_WAITING' || e.data?.type === 'SKIP_WAITING') self.skipWaiting();
  else if (e.data?.type === 'nama-prefetch-tiles') e.waitUntil(saveTiles(e.data.urls, e.ports?.[0], e.data.maxBytes));
});
