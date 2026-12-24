import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { VitePWA } from 'vite-plugin-pwa'
// #1761, #1764: a theme pack's build rules (Glass's: module workers, the ground
// tag, the names of its files, the boot files and the dock pictures) are its
// plug-in's, loaded through the guarded import in themePacks.ts; this file
// holds none of them.
import { packDir, packVite, themeFilesRule } from './themePacks.ts'
// #1782: a pack that leaves a token undeclared fails the build; the rule is in themeTokens.ts.
import { packTokenGate } from './themeTokens.ts'
import { fileURLToPath } from 'node:url'

// https://vite.dev/config/
export default defineConfig({
  // #1363: the version this tab's bundle was built with, baked in as a
  // real constant (not read at runtime) so freshness.svelte.ts always
  // has something fixed to compare against a fresh /api/healthz answer
  // -- the first thing that answer would otherwise change is this
  // baseline too, and a tab opened after the upgrade would never see a
  // difference. Same VERSION the Dockerfile stamps into the Go binary
  // via -ldflags (main.go's `version`), so the two sides speak the same
  // string; "dev:local" matches main.go's own un-stamped default, so a
  // plain `npm run build` compares equal to a plain `go run` server.
  define: {
    __MIKROVIEW_VERSION__: JSON.stringify(process.env.VERSION ?? 'dev:local'),
  },
  plugins: [
    packVite.default(),
    packTokenGate({ appCss: fileURLToPath(new URL('./src/app.css', import.meta.url)), packDir }),
    svelte(),
    VitePWA({
      // MV_DEMO_BUILD=1 turns the service worker into one that
      // unregisters itself and drops its caches on first load (#713).
      // Set by whoever brings an instance up for a demo, not by
      // scripts/live-env.sh itself -- the live-check gate needs a real
      // worker (frontend/scripts/live-sw-navigation.mjs, #753).
      //
      // A demo instance is rebuilt many times at one origin, and a
      // browser that has seen any earlier build keeps being served that
      // build's precached shell -- so a fix present in the tree, present
      // in the bundle and served correctly is still invisible to the
      // person reviewing it. That has repeatedly been read as the work
      // having been lost. Switching the plugin off would not help: a
      // worker already registered in someone's browser keeps controlling
      // the page whether or not the new build ships one. selfDestroying
      // ships a worker whose only job is to remove its predecessor.
      //
      // A throwaway demo has no offline story worth protecting, so
      // nothing is lost by this. Real builds are unaffected.
      selfDestroying: process.env.MV_DEMO_BUILD === '1',
      // Installability only -- deliberately not caching any live data.
      // mikroview is fundamentally a live WebSocket tail; there's
      // nothing meaningful to show "offline," so the generated service
      // worker precaches just the static app shell (HTML/JS/CSS/icons)
      // and nothing from /api/* or /api/ws. Don't "helpfully" add
      // runtime caching for API responses later -- that would mean
      // showing stale, possibly-misleading security data as if it were
      // live.
      registerType: 'autoUpdate',
      // #1314: the app registers the worker itself (src/lib/serviceWorker.ts,
      // called from src/main.ts). The script this plugin injects instead
      // leaves the registration promise without a handler, and Firefox
      // rejects one still in flight when the page is navigated away --
      // printing `InvalidStateError: An attempt was made to use an object
      // that is not, or is no longer, usable` to the console, where no
      // app-side listener can reach it. Generated code cannot be given a
      // `catch`, so the registration moves into the app to get one.
      injectRegister: false,
      manifest: {
        name: 'MikroView',
        short_name: 'MikroView',
        description:
          'Real-time RouterOS firewall live view — see every connection accepted, dropped, or rejected, and by which rule.',
        start_url: '/',
        display: 'standalone',
        // The brand's signature shield-fill blue (see brand/BRANDING.md)
        // for theme_color -- background_color matches the app's own
        // default dark theme (--bg in src/app.css), since that's what
        // renders during the brief splash/load before the app's own
        // styling takes over.
        theme_color: '#2f6fe0',
        background_color: '#0b0e14',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The default precache glob already only matches the built app
        // shell (dist/**/*.{js,css,html,svg,png,ico}) -- no API routes
        // exist as static files to accidentally sweep in. Explicit here
        // so that stays true if the build output ever changes shape.
        globPatterns: ['**/*.{js,css,html,svg,png,ico}'],
        // #1663: a theme's chunk and its assets are named assets/theme-<id>-...
        // (build.rollupOptions below). They stay out of the precache, so
        // nobody downloads a theme they have not chosen, and are cached on
        // first use instead. Static files only: nothing under /api/.
        // #1680, #1761: so is every file a theme pack adds to the build (its
        // plug-in's precacheIgnore and cacheOnUse), which only that theme uses.
        globIgnores: ['**/assets/theme-*', ...packVite.precacheIgnore.map((g) => `**/${g}`)],
        runtimeCaching: [
          {
            // A RegExp, not a function: the worker gets the rule as written, and a function would lose Glass's
            // pattern (it is serialised as text, without what it closes over). Anchored: see themePacks.ts.
            urlPattern: themeFilesRule,
            handler: 'CacheFirst',
            options: { cacheName: 'theme-files', expiration: { maxEntries: 60 } },
          },
        ],
        // The comment above guarded *caching*, but navigations are a
        // separate code path: the generated worker's navigateFallback
        // answers any typed URL with the cached shell, so an operator
        // visiting /api/stats in the address bar got the frontend
        // instead of JSON -- while the UI's own fetch() calls, which are
        // not navigations, passed through fine. Server-owned paths must
        // reach the server even when typed: /api/* (curl-able JSON, per
        // docs/configuration.md's API reference) and /ca.crt (the one
        // path a router or reverse proxy fetches directly).
        navigateFallbackDenylist: [/^\/api(\/|$)/, /^\/ca\.crt$/],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        // #1663: a theme's chunk (src/themes/<id>/index.ts) and its stylesheet
        // are named theme-<id>-<hash>, which is what the service worker's
        // precache exclusion and cache rule match. Only the chunk's own entry
        // is renamed: modules the app also imports statically stay where
        // they are, so nothing moves into the theme chunk. #1761: Glass's
        // plugin wraps these two and answers for its own files first.
        chunkFileNames: (chunk) => {
          const theme = /\/src\/themes\/([^/]+)\/index\.ts$/.exec(chunk.facadeModuleId ?? '')
          if (theme) return `assets/theme-${theme[1]}-[hash].js`
          return 'assets/[name]-[hash].js'
        },
        // The stylesheet Vite writes for a chunk is an asset named after the
        // chunk's first module, not after the chunk, so it needs its own rule.
        assetFileNames: (asset) => {
          const from = asset.originalFileNames?.[0] ?? ''
          const theme = /^src\/themes\/([^/]+)\/index\.ts$/.exec(from)
          if (theme && asset.names?.[0]?.endsWith('.css')) return `assets/theme-${theme[1]}-[hash][extname]`
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
  },
  server: {
    proxy: {
      // wss/https + secure: false -- the backend serves TLS by default
      // now (see internal/config.TLS), including in local dev (`make
      // dev-backend`), with a self-signed local-CA certificate the dev
      // proxy has no reason to validate against a real trust store.
      '/api/ws': {
        target: 'wss://localhost:8080',
        ws: true,
        secure: false,
      },
      '/api': {
        target: 'https://localhost:8080',
        secure: false,
      },
    },
  },
})
