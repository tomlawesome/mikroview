/// <reference types="vite/client" />

// #1363: the build id baked in by vite.config.ts's `define` -- see
// lib/freshness.svelte.ts, which compares this against /api/healthz's
// answer to notice a server upgrade an already-open tab would otherwise
// never see.
declare const __MIKROVIEW_VERSION__: string

// #1764 (contract section 1): the theme packs this build has, from the pack's
// plug-in (themePacks.ts), or an empty list from the stand-in without one. The
// registry (themes/index.ts) is the one reader. No package is named here.
declare module 'virtual:theme-packs' {
  type ThemePack = import('./themes/pack').ThemePack
  export const packs: readonly ThemePack[]
}
