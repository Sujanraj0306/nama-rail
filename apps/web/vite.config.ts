import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
export default defineConfig({
  plugins: [react(), VitePWA({
    strategies: 'injectManifest', srcDir: 'src', filename: 'sw.ts', registerType: 'autoUpdate',
    manifest: { name: 'Nama Rail', short_name: 'Nama Rail', description: 'Your whole train journey, looked after', theme_color: '#FFFFFF', background_color: '#FFFFFF', display: 'standalone', start_url: '/', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] },
    injectManifest: { globPatterns: ['**/*.{js,css,html,png,svg,json}'], maximumFileSizeToCacheInBytes: 4_000_000 },
  })],
  server: { proxy: { '/api': process.env.API_URL ?? 'http://localhost:3001' } },
});
