import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// ═══════════════════════════════════════════════════════════════════════════════
// RINGTRACE VITE CONFIGURATION — Security + PWA Hardened
// ═══════════════════════════════════════════════════════════════════════════════

export default defineConfig({
  plugins: [
    react(),

    VitePWA({
      registerType: 'autoUpdate',

      // ── Enable service worker in DEV so PWA install can be tested ─────────
      devOptions: {
        enabled: true,
        type: 'module',
      },

      // ── Static assets to precache (baked in at build time) ────────────────
      includeAssets: ['icon-192.png', 'icon-512.png', 'robots.txt', 'hero.png'],

      // ── Workbox: offline-first caching strategy ───────────────────────────
      workbox: {
        // Precache everything the app needs to run offline
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,json}'],

        // SPA fallback — serve index.html for any unmatched navigation
        navigateFallback: '/index.html',

        // Keep cache clean on updates
        cleanupOutdatedCaches: true,

        // Take control immediately on install — no waiting for old SW to die
        clientsClaim: true,
        skipWaiting: true,

        // ── Runtime caching — assets NOT in the precache manifest ───────────
        runtimeCaching: [
          // Google Fonts CSS (the @import stylesheet)
          // Strategy: CacheFirst with a 1-year TTL.
          // First visit: fetched from network and cached.
          // All subsequent visits (including offline): served from cache.
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'rt-google-fonts-stylesheets',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
            },
          },

          // Google Fonts woff2 files (fonts.gstatic.com)
          // opaque responses (mode: no-cors) need cacheableResponse: statuses [0, 200]
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'rt-google-fonts-webfonts',
              cacheableResponse: {
                statuses: [0, 200], // 0 = opaque cross-origin response
              },
              expiration: {
                maxEntries: 30,
                maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
              },
            },
          },
        ],
      },

      // ── Web App Manifest ──────────────────────────────────────────────────
      manifest: {
        name: 'RingTrace',
        short_name: 'RingTrace',
        description: 'Offline Forensic Transaction Network Analysis. Zero data leaves your device.',
        theme_color: '#020813',
        background_color: '#020813',
        display: 'standalone',
        orientation: 'any',
        // Categories help app stores and OS launchers surface the app correctly
        categories: ['finance', 'productivity', 'utilities'],
        // lang declared for accessibility and localization readiness
        lang: 'en',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
    }),
  ],

  // ── Dev server — add security headers during development ─────────────────
  // These mirror what public/_headers does in production so behaviour is
  // consistent across environments.
  server: {
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      // Blocks access to camera, mic, geo, payment — forensic tool needs none of these
      'Permissions-Policy':
        'camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=()',
    },
  },

  // ── Production build hardening ────────────────────────────────────────────
  build: {
    // NEVER ship source maps to production — they hand attackers your full
    // unminified source, business logic, and variable names on a plate.
    sourcemap: false,

    // Split vendor, d3, and dompurify into separate chunks.
    // Benefits: (1) long-term caching — user only re-downloads what changed,
    // (2) smaller initial bundle, (3) dompurify isolated for easy audit.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/d3')) {
            return 'vendor-d3';
          }
          if (id.includes('node_modules/dompurify')) {
            return 'vendor-security';
          }
        },
      },
    },
  },
})