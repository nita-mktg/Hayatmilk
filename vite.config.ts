import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Les RPC Supabase sont des POST, non cachables par Workbox : le cache hors ligne de
// get_tree_window est fait côté application (cachedRpc). Le service worker précache la coquille.
// Chemin de publication : '/' par défaut ; KW_BASE=/Hayatmilk/ pour GitHub Pages.
const base = process.env.KW_BASE ?? '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['fonts/NotoSansTifinagh-Regular.woff2'],
      workbox: { importScripts: ['push-sw.js'], globPatterns: ['**/*.{js,css,html,woff2,png}'], navigateFallback: `${base}index.html` },
      manifest: {
        name: 'KelEwey',
        short_name: 'KelEwey',
        display: 'standalone',
        start_url: base,
        scope: base,
        background_color: '#ffffff',
        theme_color: '#1f6f5c',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
});
