/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: any };
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));
// Map tiles, styles and fonts: keep the ones already seen so the route map works offline.
registerRoute(({ url }) => url.hostname.endsWith('openfreemap.org'), new CacheFirst({ cacheName: 'tiles', plugins: [new ExpirationPlugin({ maxEntries: 1500, maxAgeSeconds: 30 * 86400 })] }));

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
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
