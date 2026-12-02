import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // Deux pages : la carte, et « À propos » (HTML statique, pour le référencement)
  build: {
    rollupOptions: {
      input: { main: resolve(__dirname, 'index.html'), apropos: resolve(__dirname, 'a-propos.html') },
    },
  },
  // En développement, l'API Go (server/) tourne sur le port 8080
  server: { proxy: { '/api': 'http://localhost:8080' } },
  // allowedHosts : test sur téléphone via un tunnel HTTPS (cloudflared tunnel --url http://localhost:4173)
  preview: { proxy: { '/api': 'http://localhost:8080' }, allowedHosts: ['.trycloudflare.com'] },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'logo.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'],
      manifest: {
        name: 'DFCI Carto',
        short_name: 'DFCI Carto',
        description: 'Carte et coordonnées DFCI des feux de forêt, sur fonds de carte IGN',
        lang: 'fr',
        theme_color: '#1b5e20',
        background_color: '#024802',
        display: 'standalone',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        // Garde en cache les tuiles IGN déjà VUES (balises <img> de la carte) : utile en forêt sans réseau.
        // Les téléchargements de zones (fetch, destination vide) passent à côté : ils vont dans IndexedDB,
        // et les faire transiter par ce cache (3 000 entrées, comptabilité d'expiration) les ralentissait
        // fortement tout en évinçant les tuiles vues.
        runtimeCaching: [
          {
            urlPattern: ({ url, request }) =>
              url.origin === 'https://data.geopf.fr' && url.pathname === '/wmts' && request.destination === 'image',
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'ign-tiles',
              expiration: { maxEntries: 3000, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
});
