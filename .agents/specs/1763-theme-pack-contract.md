# #1763: the theme-pack contract (ai/glass ADR-0008 step M2)
What M3's builders build to. Read at feat/1761-switch ff9abce9e with the M1 inventory (`1762-glass-inventory.md`). Nothing here was built or run.
Patterns: **plug-in with host-provided extension points**, **dependency inversion** (the pack imports nothing of the app), **slot with a default**
(the existing `layers`), **strategy** (host-row layout, dock controller), **observer** (pack lifecycle), **branch by abstraction** (M3 before the
lift), **lint baseline** (the guard's design-history list).

(noted 2026-12-22) M3 and M4 have shipped, so this file is history of what the builders built to, not a description of today's tree. The in-tree `themes/glass/` folder that sections 1, 3, 7, 8, 9, 10 and 11 name is gone: the pack is the published package, reached through `frontend/themePacks.ts` and `frontend/src/themes/packs.ts`. Only section 12 ruling 5a is marked as amended at M4. Section 5 point 4 ("the audit records stay on the feature branch only") no longer holds: the records are in `.agents/reviews/`.

Rules for every hook: it is read from the *applied* theme's parts (`themeLoader.parts`), except the descriptor's fields, which must be right before
the chunk lands; it names a behaviour, never a theme; `testTheme` exercises it in mikroview's own tests. A class that only names an element for a
stylesheet, and that no Atlas II rule selects, is emitted under every theme (kept markup, no branch); a class Atlas II styles is switched by an
option.
## 1. The pack and `virtual:theme-packs`
`frontend/src/themes/pack.ts` (new) declares the types; the pack's own copies are structurally equal.
```ts
export interface ThemePack {
  id: string; name: string; themeColor: string // id: /^[a-z][a-z0-9-]{0,31}$/; one that clashes with a built-in theme is dropped
  // The next two are read from the *chosen* theme at first paint, so they sit here and not in the chunk.
  chipCase?: 'sentence'      // status words without capitals: the fall's chips, and ActionBadge's word in lower case
  startAltitude?: 'services' // Topography's level when nothing is saved (lib/altitudeStop)
  install(host: MikroviewHost): PackRuntime | void   // once, at start-up, whichever theme is applied
  load(): Promise<{ default: ThemeParts }>           // the lazy chunk; the pack loads its own doors first
}
export interface PackRuntime {      // observer: every member optional
  onThemeApplied?(id: string): void // after each switch of the document, the fall back to the default included
  onSignOut?(): void                // forget local copies
  onSearch?(search: string): void   // once, from App's start, with location.search
}
```
- **Settings component: `ThemeParts.settings?: Component`**, not a field of the pack. The card shows only while the theme is applied, when its parts
  are loaded by definition, so it rides the loader's stage-then-switch and ThemeSettings needs no second loading state. The pack's heading, controls
  and dock-key switch are inside it.
- `virtual:theme-packs` exports `packs: readonly ThemePack[]`, declared in `vite-env.d.ts` (no package named). `frontend/themePacks.ts` (was
  `glassPlugin.ts`): the guarded import of the pack's `./vite`, whose plug-in answers the id with `packs = [pack]`; the stand-in answers `packs = []`.
  `GLASS_REQUIRED`, `precacheIgnore`, `cacheOnUse` and missing-versus-broken are unchanged. During M3 the plug-in resolves it to
  `themes/glass/pack.ts` (new, the descriptor) when the engine is installed.
- `themes/index.ts`: `THEMES = [...built-in, ...packs]`, a pack's `load` used as it is; the `glass` entry is gone.
- `themes/packs.ts` (new): `installPacks()` calls each `install(buildHost(pack.id))` and keeps the runtimes; `packHooks.applied(id) / signOut() /
  search(s)` fan out. `lib/theme.svelte.ts` calls `applied` in `commit` and `showAtlas`, `signOut` in `clearTheme`; `App.svelte` calls `search`. A
  runtime that throws is caught and logged.
- Drift: `themes/packDrift.ts`, type-only, left out of the no-pack tsconfig, assigns the installed pack to `ThemePack` and `MikroviewHost` to its
  `install` parameter. It is the one source file that names the package.
- **Tokens (#1782).** The first rule of `frontend/src/app.css`,
  `[data-theme="atlas"], [data-theme="water"], [data-void]`, is Atlas II's token block and
  holds nothing else. It does not match `:root`, so a pack inherits no token from it. The
  custom properties that rule declares are the **required tokens**; the list is read from
  the file and is not copied anywhere in the app. A pack declares every one of them, each
  with a value, in a rule whose selector is exactly `[data-theme="<its id>"]`, at the top
  level of a stylesheet file it ships: not inside `@media`, `@supports` or `@layer`, and
  not in a component's style block. A rule that adds a condition on the same element
  (`[data-theme="<id>"][data-side="light"]`) restates only what it changes: both rules
  apply to `<html>`, and a `var()` in the first is worked out against that element's final
  values. A rule lower in the page that redeclares a required token redeclares, in the
  same rule, every required token built from it; `[data-void]` does so by restating the
  whole block. A required token's value may point, without a fallback, only at properties
  the same block declares or at the scales in `app.css`'s `:root` rule. Shared by every
  theme and not asked of a pack: those scales, and the seven ordinary declarations in
  `:root, [data-void]`. Checked from one source: `frontend/themeTokens.ts` reads `app.css`
  and the installed pack's stylesheets, in the tests and at the start of every build,
  which fails; a pack checks itself before a release against a generated copy of the
  list. The app's check decides.
- One Svelte runtime: the pack ships source (`.svelte`, `.svelte.ts`) with `svelte` as a peer dependency, so a `$state` read across the boundary
  (`dock.paneOpen`) is reactive.
## 2. `MikroviewHost`
Everything the in-tree Glass folder imports from the app today, and nothing else. Typed by `Pick<typeof import(...)>` so the app's own signatures are
the contract (`FallModel` is `typeof import("../lib/fallModel.svelte")`, and so on). Built by `buildHost(packId)` in `themes/host.ts` (new) as a
frozen object literal; `main.ts`, the composition root, calls `installPacks()` before `mount(App)`.
```ts
export interface MikroviewHost {
  version: 1
  fall: Pick<FallModel, 'SPANS' | 'UNMATCHED_KEY' | 'bandHeadSummary' | 'carrierSummary' | 'lineKeyFor' | 'portLabel'
    | 'quieterSummary' | 'ribbonKey' | 'windowCoverStart' | 'windowLinesByRibbon'>
  metrics: Pick<MetricsSeries, 'beforeCounting' | 'perMinuteTotals' | 'peakOf'> & Pick<Provenance, 'countingNote'>
  format: Pick<Format, 'formatEps' | 'formatHM'>
  /** The pack's own record, the preferences key equal to its id; it can read and write no other key. */
  record: { register(fn: (value: unknown) => void): void; set(value: unknown): void; readonly hasRecord: boolean }
  components: { SceneBar: Component<{ scene?: View | null; heading?: Snippet }> }
  goToSection(name: string): Promise<boolean>
  addresses: { background: string }   // the account picture; '/api/me/background' after M4's rename
}
```
- Not in it: `themeLoader`, `applyTheme`, `api`, `BottomBar`, `ThemeHost` (only `controlsKit.ts`, a test kit, uses them; the pack's tests get a
  stand-in host at G4), the dock (it moves), every store. Types (`BandView`, `ClientEvent`, layer props) are the pack's copies; `packDrift.ts` holds them equal.
- `themes/host.test.ts`: the key list is pinned (a new member is a contract change, a skin minor), `record` reaches only its own key, and each
  installed pack's `checkHost(host)` passes.
## 3. Hooks per site
New `ThemeParts` members: `settings`, `dock` (a controller, replacing `{ name, pane }`), `surfaces?: 'separate'`, `sceneHeading?: 'row'`,
`topography?: TopographyOptions`. New layer ids: `dock.tucked`, `bar.mark`, `device.rate`, eight `topography.*`. `testTheme` grows a file per area and
`TestMark.svelte`, which renders `<g|span data-test-layer={id}>` with its props and counts mounts. **`surfaces: 'separate'`**: each card, table or
column is a surface of its own (`panel`) on a bare stage, not inside one shared panel (`opanel`). One option for Entities, Fleet, LogEveryRule and
EngineRoom: no theme has asked for them apart, and four options would be four ways to half-apply a look.
### Topography (18 inventory entries -> 3 options, 8 layers)
```ts
interface TopographyOptions {
  pane?: { zonesInset: { top: number; right: number; bottom: number; left: number }; zonesGap: number } // one pane behind the router; px
  openScaleMin?: number // phone width only: opens at this scale (screen px per map unit), centred on the router, if the whole map would be smaller
  hostRow?(dots: HostRowDot[], box: { x0: number; x1: number; more: number }): HostPlace[] // strategy; absent: the app's row of dots
  leader?: false                                                                           // the host's card has no leader line
}
interface HostRowDot { key: string; ip: string; label: string; named: boolean; flag: string | null }
interface HostPlace { cx: number; cy: number; end: number; mark?: unknown } // `mark` goes back to topography.host
```

| Inventory lines | Becomes |
|---|---|
| 551-558 | `const glass` goes: `themeLoader.parts?.topography` and `themeLoader.layer(id)` |
| 655-674, 4982, 7894-7909 | `pane`: `.topo-under` (`.topo-pane` off a city stop) wraps the fit chip and altitude bar; the app measures it, sets `--pane-top` and clips the map to it. `WAIST_RIM_Y` stays; `ZONES_PANE_GAP` is `pane.zonesGap` |
| 3252-3276, 3362 | `pane.zonesInset`: at zones the plan is fitted into the pane less the inset (`fitIntoBox`) and pushed-apart cards are clamped inside it |
| 3417, 6886, zones key in 7894 | under `pane`: one key for dark cards (`.zones-key`, its empty swatch element, the app's words) and each dark card's `<title>` |
| 6919, 7378, 7391 | fit chip inside the pane under `pane`; `leader: false`; class `host-card` on every theme |
| 4602 | `gap` and `tunnel` are always computed (two strings a door): props of `topography.door` |
| 5513-5526 | layer `topography.defs` `{}`: inside `<defs>`; the pack prefixes its ids |
| 5536, 5557 | layer `topography.rib` `{ d, of: 'trunk' \| 'tunnel' }`: drawn under each rib |
| 5609-5623 | layer `topography.boundary` `{ key, mid: {x, y}, label: { words, pair } \| null }`: one per dark boundary when no filter is on; `label` on the one that carries the words |
| 5642-5653 | layer `topography.lane` `{ zone, d, ink, events }`: one per lane, before the ghost's rib; `laneLinkWidth` moves |
| 5841-5849 | layer `topography.door` `{ accepts, gap, tunnel }`: between the guide and the posts |
| 6075, 6142, 6284-6287, 6896-6899 | layer `topography.card` `{ of: 'internet' \| 'tunnel' \| 'zone' \| 'plan', x, y, w, h, ink?, dark? }`: over a card's plate, under its content (the label slips, the slab tint, the dark hatch) |
| 6193-6214 | layer `topography.router` `{ others: { id, name, full }[], more }`: in the waist's group, after its plate |
| 6312, 6349-6359 | `hostRow` places each dot (`cx`, `cy`; `end` places the `+N`); layer `topography.host` `{ dot, place }` draws inside the host's button, before its dot. `beadRow`, `BEAD_*`, `beadEnd` move; the app builds `flag` (today's `pennantLabel`) |

Layer components declare `<svelte:options namespace="svg" />`, add nothing focusable and no words of their own. **testTheme:**
`Topography.packHooks.svelte.test.ts`, its fixture a dark boundary, a tunnel, a second router, an open and a shut door, a named flagged host and a
dark zone: each of the eight layers mounts with the props above; a `hostRow` returning fixed places moves the dots there; `pane` yields
`.topo-under`, `--pane-top`, a plan inside the inset and the key; `leader: false` drops the leader. With no parts, none of these elements exists.
### Deck and BottomBar (one slot: the dock controller)
```ts
interface DockController {
  place: { name: string; pane: string; icon: RailIconName } // the extra last place; `pane` is an id the overlay mounts
  attach(nav: HTMLElement, blob: HTMLElement): () => void   // makes `nav` the dock; returns how to let go
  fit(): void                                               // after the current place or the layout changes
  readonly paneOpen: boolean                                // reactive
  togglePane(): void
}
```
- `lib/dock.svelte.ts`, `DockKeySwitch.svelte` and `dock.css` are the pack's; `ThemeParts.dock` is its `dock` object with `place`. Deck and BottomBar
  import no dock module. Hover intent, tuck, pin, the D key and focus after a page change are the controller's.
- Kept under `parts.dock` (structure the controller needs): the blob element, `data-dock-blob`, `data-dock-count`, `data-dock-badge`, the place
  button (`aria-controls`, `aria-expanded`), `data-dock-loz`. Where the dock is stays the app's layout: rail above 700 px, bottom bar under; at the
  top with `scenes: 'one'`, then `dock-sep` and `data-dock-status`.
- The top dock's three-line mark is a drawing: layer `dock.tucked` `{}`; absent, the blob shows the current place's icon as the other two blobs do.
- **testTheme:** a controller of spies, in Deck and in BottomBar: `attach` gets the nav and blob once, its release runs on unmount and when the dock
  changes side at 700 px; `fit` runs on a change of place; the place button toggles and `aria-expanded` follows `paneOpen`; `dock.tucked` mounts in
  the top dock only. The hide and pin cases of `Deck.dockHide` move with the controller.
### Entities (6)
- 480-482: `const glass` goes: `surfaces === 'separate'`.
- 776-778: layer `device.rate` `{ rate: number | null }` (events a second; null when not live) at a router card's edge. `RateStrip` and `rateLevel`
  move.
- 835-846, 900-1002: under `surfaces`, `ostage` in place of `opanel` and `panel` on every card kind (router, unregistered, unattributed, berth);
  `ecards` on every theme.
- 1021, 1046-1047: under `surfaces`, `seg` on the which-names switch and the table in one `table-wrap`.
- **testTheme:** with `surfaces`, no `.opanel`, every card kind has `.panel`, the switch `.seg`, the table one `.table-wrap`; `device.rate` mounts once
  a router card with its rate, null for one not live. Without: today's DOM.
### LogEveryRule (5), all under `surfaces: 'separate'`
- 168-169: `const glass` goes.
- 578-586: the page is two surfaces side by side (`lcols`): the export on the left (`lpane`, its `h2`), what comes back on the right, with the
  "Nothing yet" note while there is no result.
- 362, 398: the rules in one list wrapper (`lrows`); `lpick` on the pick field on every theme.
- 483-486: Analyse is `act`, not `primary`.
- 503, 526: the result heading is an `h3.ldark` with an empty `i.hatch`; the render controls are one row (`lrender`) with Copy inside the commands'
  well.
- **testTheme:** with `surfaces`, two `.lpane` in `.lcols`; analysing a fixture export puts the rules in the right pane under the `h3`; Analyse has
  `.act`; the note shows before a result. Without: one card, the `h4`, `.primary`.
### The other shared components and the six other sites
- **Fleet (3):** `surfaces` gives `ostage` and `panel`; `fgrid` on every theme. With a `device.rate` layer a live card shows the rate figure (the
  app's words) and the layer at its edge. testTheme: both, and neither without.
- **EngineRoom (3):** `surfaces` gives the side column (Theme and Ingest stacked, moved with `relocate`), the pack's settings as a surface beside it,
  and `stsection` on the deck section. `glassCol` is renamed; `gset`, `gcol` stay. testTheme: the Theme group is the same node before and after the
  option turns on, focus kept.
- **ThemeSettings (1):** `{#if parts.settings}` renders it in `.gcard`; no heading, switch or word of the app's. testTheme: a test settings component
  mounts with the theme applied and is gone on the switch back.
- **SceneBar (3):** `sceneHeading: 'row'` gives every scene its heading row (`titled`), separate from `scenes: 'one'`; layer `bar.mark` `{}` before
  the wordmark. testTheme: the row names a scene that brings no `heading`; the mark mounts once.
- **ActionBadge (1):** lower case when the chosen theme's `chipCase` is `'sentence'`. testTheme: a registry entry with it.
- **`lib/theme.svelte.ts`, `App.svelte`:** `packHooks` (section 1). testTheme: a test pack whose `install` returns spies: `onThemeApplied` on a
  switch, on a failed chunk's fall back; `onSignOut` on `clearTheme`; `onSearch` once.
- **`lib/altitudeStop.svelte.ts`:** the chosen theme's `startAltitude`. testTheme: a registry entry with it.
- **`boot.js`, `boot.css`, `run-scenarios.sh`:** section 4.
## 4. Boot and the live leg
- `boot.js`, after setting `data-theme`: `var b = window.themeBoot; if (b && Object.prototype.hasOwnProperty.call(b, id) && typeof b[id] ===
  'function') b[id]()`. The own-property test matters: `constructor` is a valid id. The pack's plug-in adds a classic same-origin script ahead of
  `boot.js` that registers `themeBoot.<id>`; the local-storage key it reads is the pack's.
- `boot.css`: the second rule becomes `html[data-theme] { background: var(--boot-ground, #06080e) }`.
- testTheme (the app half of `glassBoot.test`): `boot.js` run with `themeBoot = { test: spy }` calls it once for a stored `test`; no `themeBoot`, or a
  stored `constructor`, sets the attribute and throws nothing.
- **Live leg.** A pack's `package.json` carries `"mikroview": { "id", "live": "live/" }`; `live/legs.json` holds `{ default, variants: { <name>:
  { label, suite: 'all' | 'theme' } }, traits }`. `frontend/scripts/theme-pack-live.mjs` (new) finds installed packs and prints ids, variants, scripts.
- `run-scenarios.sh`: `MV_THEME_LEG` must be an installed pack's id and `MV_THEME_VARIANT` (was `MV_GLASS_SHADE`) one of its variants, else exit 2
  as today. `suite: 'theme'` runs `live-theme-*` and the pack's scripts only. The pack's `live/live-*.mjs` join the list; the leg line prints `label`.
- `live-browser.mjs` `session()` applies the leg's id, then calls the pack's `live/setup.mjs` `setup({ variant, setSettings, uploadBackground })`.
  The pack's scripts reach the app's helpers only through `MV_LIVE_KIT`, the path of `frontend/scripts/live-kit.mjs` (new; export list pinned by a guard).
- The 30 app scripts with a Glass branch read `leg.traits` (`scenes`, `dock`, `lineDetail`, `chipCase`, `startAltitude`, `surfaces`, `layers[]`) and
  branch on the trait. A claim about a drawing a layer replaced is skipped when `layers` holds its id; the pack's own script makes that claim.
- In M3 the leg data and the 19 `live-glass-*.mjs` (with `glass-layers.mjs`) sit at `themes/glass/live/`.
## 5. Inventory points
1. **`--glass` becomes `--bg-veil`** (with `--bg`, `--bg-elevated`, `--bg-hover`): Atlas II's translucent ground over the map. Not "pane": that word
   is the pack's and now names options here. Same value, no baseline moves. `app.css:20`, City, Entities, Fleet, Topography;
   no file under `docs/design` changes. `--glass-2` is Glass's own token (its blocks at `app.css:428-599`): not renamed, it moves at the lift.
2. **`break-glass` stays as written.** It is the industry's term and readers search for it. The guard's pattern excepts the word itself (`glass` not
   preceded by `break-`); no file is allowlisted for it, so SECURITY.md and the configuration guide stay guarded for everything else.
3. **Existing mock-ups are excluded by list, not by folder.** `frontend/guards/fixtures/design-history.txt` names the `docs/design` files on `dev` at
   M4 that match; the guard skips exactly those and fails on a listed file that has gone. A new mock-up is guarded, so no drawing of a pack's look can
   enter through `docs/design`.
4. Finding 6: M4 adds the licence-list entry. Finding 8: the audit records stay on the feature branch only.
## 6. M3 build order
Each chunk: hook tests on `testTheme` first, by another agent from this file, then the build. **Done-check for every chunk:** the no-pack leg (type
check, build, unit) and the pack leg green; the live pass on Atlas II and the theme leg green; the pixel gate green with no baseline moved; `rg -i
glass` over the chunk's shared files finds only comments chunk 5 rewords. 2, 3 and 4 touch different files and may run side by side. Chunk 5 also:
the guard's report is empty outside the MOVES and RENAME lists; that commit is the named one G3 lifts from.

| # | Chunk | Shared files | After |
|---|---|---|---|
| 1 | The seam: every type in sections 1 to 3, placed as section 7 says (so 2 to 4 do not collide in `parts.ts`), `themePacks.ts`, `virtual:theme-packs`, registry, `host.ts`, `packs.ts`, `packDrift.ts`, `main.ts`, boot hook, `chipCase`, `startAltitude`, `settings`; the Glass folder imports the app only through the host (section 7, rule 5); `--bg-veil` | index, theme.svelte, App, ThemeSettings, ActionBadge, altitudeStop, boot.js, boot.css, vite and vitest configs | - |
| 2 | The dock: controller slot, `dock.tucked`; `dock.svelte.ts` and `DockKeySwitch` into the Glass folder; `Deck.dockHide` and `ThemeHost.fab` split | Deck, BottomBar | 1 |
| 3 | Surfaces and small slots: `surfaces`, `device.rate`, `sceneHeading`, `bar.mark`; `RateStrip`, `rateLevel` move | Entities, Fleet, LogEveryRule, EngineRoom, SceneBar | 1 |
| 4 | Topography: three options, eight layers, the Glass drawing into layer components | Topography | 1 |
| 5 | Tests and live: the remaining SPLIT files, `live-kit.mjs`, `legs.json`, `run-scenarios.sh`, CI job and variable names, comments reworded; the no-Glass guard in report mode, failing only outside the MOVES and RENAME lists | scripts, guards, CI | 2, 3, 4 |
## 7. Chunk 1 rulings (gaps the test writer found)
1. **Ids.** A pack whose id is not id-shaped, clashes with a built-in theme, or repeats an earlier pack's is dropped, with one `console.error`.
2. **`themePacks.ts` exports** `packVite` (was `glassVite`: `{ default, precacheIgnore, cacheOnUse }`), `packsAvailable` (was `glassAvailable`) and
   `themeFilesRule`. The stand-in's `default()` returns one plug-in with plain-function `resolveId` and `load`, answering `virtual:theme-packs` and,
   until M4, `virtual:glass`. With a pack, `default()` may return a list.
3. **In M3 the guarded import is `./src/themes/glass/vite.ts`** (new: the skin's future `./vite` door, lifted at G3). It composes the engine's
   plug-in, answers `virtual:theme-packs` from `./pack.ts`, and adds `themes/glass/themeBoot.js`, a classic script between the engine's boot script
   and `boot.js` that registers `themeBoot.glass`. M4 changes that one specifier to the package's. Missing-versus-broken still turns on the
   engine's folder.
4. **Where types live.** `ThemeParts`, `LayerId` and `LayerProps` stay in `parts.ts` and gain the new members and ids. `pack.ts` declares
   `ThemePack`, `PackRuntime`, `MikroviewHost`, `DockController`, `TopographyOptions`, `HostRowDot`, `HostPlace`; `parts.ts` imports them by type.
5. **The import rule.** A file under `themes/glass` that is not a test (`*.test.ts`) or a test kit (`*Kit.ts`) has no relative *value* import
   that leaves the folder, except `../pack`. Type-only imports may leave it. A target under `frontend/guards/glass*` is not the app (it moves
   too): `elementRules1730.ts` is exempt. `pack.ts`'s `install` keeps the host in `themes/glass/host.ts`; the folder's files read it there. Chunk 1
   clears the nine app imports (adapter 2, GlassRig 1, GlassSeismograph 3, seismographGeometry 1, GlassFallHead 2). The three dock imports
   (`adapter` and `GlassDockPane` to `lib/dock.svelte`, `GlassDockPane` to `DockKeySwitch`) are chunk 2's, when those files move in.
6. **`boot.js`** drops the `glassBoot` call and every mention of the theme in chunk 1; rule 3's script takes its place.
7. **Existing tests** (the writer changes them, not the builder). `themes/index.test.ts`: updated to the built-in entries only (Atlas II ready
   with no `load`, Water not ready and not offered), its Glass claims removed. `themes/glassReady.test.ts`: deleted (`index.packs.test`,
   `packs.virtual.test`). `guards/glassPlugin.test.ts`: deleted; its nested-import and whole-package cases join `themePacksPlugin.test.ts`.
   `guards/glassBoot.test.ts`: its app cases deleted (`themeBootHook.test`, which gains "storage that throws on the theme"); its Glass cases
   become `themes/glass/themeBoot.test.ts`, run through `themeBoot.glass`.
## 8. Chunk 2 rulings (the dock)
1. **The blob exists whenever the dock is on** (`parts.dock` and above 700 px), not only under `scenes: 'one'`: inside the nav at the top dock,
   a sibling after the rail otherwise. `attach` runs in both; it is released and run again when the blob element changes between the two
   forms. Only `dock.tucked` is tied to the top dock.
2. **Release.** Deck releases when the window crosses 700 px (and on unmount). BottomBar is mounted only at 700 px and under, so its release
   is its unmount; section 3's "changes side" is tested on Deck alone.
3. **`place.icon` replaces the hard-coded `drop`** in Deck and BottomBar.
4. **Locations:** `themes/glass/dock.svelte.ts`, `themes/glass/DockKeySwitch.svelte`, `themes/glass/dock.css`. No file of the app outside
   `themes/glass` imports any of the three by value. Chunk 2 empties `DOCK_ALLOWED` in `themePackSeam.test.ts` and drops its stale-entry case.
5. **Existing tests** (import paths may change; assertions do not). `Deck.dockHide.svelte.test.ts`: moves whole to
   `themes/glass/dockHide.svelte.test.ts` (hide, pin, keys and touch are the controller's; the slot wiring is the new controller tests').
   `ThemeHost.fab.svelte.test.ts`: moves whole to `themes/glass/dockPlace.svelte.test.ts`; its "no place without a dock" claim is the new
   tests'. `Deck.dock.svelte.test.ts`: stays as it is (the rail's own markup; chunk 5 rewords its comment). `structure1747.svelte.test.ts`:
   stays in the Glass folder, its import becomes `./dock.svelte`. `guards/glassDesktopDock.test.ts`, `guards/glassPage.test.ts`: stay until the
   lift; only a path they read changes if it names `lib/dock.svelte.ts`.
6. For G4: the two moved tests render the app's own Deck and BottomBar, which a stand-in host does not have. Whether they run in the skin or
   in mikroview's pack leg is settled there, not in M3.

## 9. Chunk 3 rulings (surfaces and small slots)
1. **`device.rate` is its own slot**, independent of `surfaces`: Fleet's rate figure and the layer show whenever the applied theme supplies the
   layer, with or without `surfaces`.
2. **Entities mounts one `device.rate` per router card, registered and unregistered alike** (today's strip is on both). `rate` is the events a
   second for a live card and null for any other; an unregistered card is never live, so it gets null. Unattributed and berth cards get none.
   Fleet: one per card, the same rule; the figure only on a live card.
3. **Destinations:** `themes/glass/RateStrip.svelte` and `themes/glass/rateLevel.ts`; a wrapper in the Glass folder is the `device.rate`
   layer and turns `rate` into the strip's level. `ratePerSecond` stays in `lib/fleet.ts`: the app computes the rate, the pack draws it.
4. **The chunk done-check reads code, not comments:** comments are stripped before `rg -i glass`; chunk 5 rewords them. The `--glass` token in
   CSS was chunk 1's rename, so none is left for chunk 3.

## 10. Chunk 4 rulings (Topography)
1. **`ink` is a string: the CSS colour the app already gives that lane**, passed as it is (today `LANE_INKS[i % LANE_INKS.length]`, a
   `var(--lane-*)`). `topography.lane`: always set, equal to the stroke of that lane's own rib. `topography.card`: set for `of: 'zone'` and
   `'plan'` (equal to the lane's rib stroke and the plate's stroke), absent for `'internet'` and `'tunnel'`. A test compares it with those attributes.
2. **The `+N` sits at exactly the last place's `end` + 4** (today's `beadEnd(lastBead) + 4`); the 4 is the app's. Not a range.
3. **The key's swatch is `i.zones-key-swatch`**, `aria-hidden`, empty, the first child of `.zones-key`. The class is checked by name: the
   pack's stylesheet selects it, so it is part of the surface.
4. **Door order is document order inside the door's group:** `.door-guide` (when the door has one), then the `topography.door` layer, then
   the `.door-post` paths. One layer per door.
5. **`pane` gains `clipRadius?: number`** (px; absent, square): today's zones clip ends `round 24px`, a drawn value that is the pack's.
6. **The two pane tests are sound and hold together.** Neither number is in this contract; both follow today's code. `--pane-top` at zones is
   `controls + ZONES_PANE_GAP` (`Topography.svelte:660`, `:693`), so a gap 28 larger puts it exactly 28 lower with the controls' measured
   bottom unchanged. The plan is fitted by `fitIntoBox` into the pane less the insets (`:3253`, `:3265-3280`), a card's home is the fitted
   camera's (`:3358`) and `clampCards` holds it inside the inset box (`:3363`), so a larger inset on all four sides gives a smaller scale.
   The spread is only *guaranteed* smaller when the larger inset leaves a box narrower than the first spread (push-apart can widen
   overlapping cards up to the box): pick the wide inset so, or assert that every card lies inside the inset box. The gap moves the pane's
   top and the inset the plan inside it; each test holds the other value fixed. Both need the map svg and `.topo` to measure non-zero.
## 11. Chunk 5 rulings (tests, live, CI, the guard)
**Names**
1. **CI jobs:** `gate:scenarios:pack` and `gate:scenarios:pack:variants` (was
   `glass-terrazzo`). CI names no theme and no variant: the jobs set `MV_THEME_LEG: pack`, which means the one installed pack (exit 2 with none
   or several); the first leaves the variant unset (the pack's `default`); the second runs once for each variant whose `suite` is `theme`.
   Both run Chromium only. This ruling originally also had `gate:scenarios:pack:firefox` and `gate:scenarios:pack:webkit` and ran the variants
   under all three engines; the owner dropped Firefox and WebKit from CI on 2026-12-18 ("NO FIREFOX AND WEBKIT CHECKS"). A theme defect only
   Firefox or WebKit shows is therefore no longer caught by CI; `MV_BROWSER` still picks an engine for a run by hand.
2. **`MV_THEME_VARIANT`** (was `MV_GLASS_SHADE`) and the flag **`--theme-variant <name>`** (was `--glass-shade`). Unset is the pack's `default`.
3. **`run-scenarios.sh` exports `MV_LIVE_KIT`**, always, as the absolute path of `frontend/scripts/live-kit.mjs`; it starts every script, so
   the pack's get it from their environment. `live-browser.mjs` does not set it.
4. **`live-kit.mjs` re-exports exactly** `REQUESTED_WITH`, `URL_BASE`, `api`, `check`, `completeSecondFactor`, `done`, `feedInternalRecon`,
   `feedPortScan`, `feedRaw`, `feedSyslog`, `goTo`, `leg`, `openAccountMenu`, `push`, `session`, `tokenMint`, `unfoldStreamFilter`,
   `waitForSettle`, `waitForStreamRows`: what the Glass live scripts import today. `leg` (was `themeLeg`) is `{ id, variant, traits }`, null on
   the plain pass. `dockOut` is not in it: it waits on the pack's dock and moves to the pack's `live/`. A name the moved scripts turn out to
   need is added by the test writer, in the pin.
5. **`theme-pack-live.mjs`** prints plain lines for the shell: `ids` (one a line); `resolve <leg>` (the id; `pack` gives the single installed
   one; exit 2 and a message naming `MV_THEME_LEG` otherwise); `variants <id>` (`name<TAB>suite<TAB>label`, the default first); `scripts <id>`
   and `setup <id>` (absolute paths). No JSON output.
6. **`legs.json` carries the id:** `{ id, default, variants, traits }`. The pack's `package.json` block is then `"mikroview": { "live": "live/" }`.
   Packs are found through the optional dependencies with that block and, until M4, at `frontend/src/themes/*/live/legs.json`: the path
   `src/themes/glass/live/legs.json` is right. Glass's variants: `scales` (`all`, label `shade=10 ground=scales`, the default) and `terrazzo`
   (`theme`, label `shade=90 ground=terrazzo`). They are named in the pack only.

**The guard**
(noted 2026-12-22) Rules 8 to 10 below describe the guard as planned. The shipped guard (`frontend/guards/noThemeNames1765.test.ts`) allowlists `CHANGELOG.md` and `docs/decisions/themes.md` for good (ALLOWED_DOCS) and `scripts/quarantine.txt` (ALLOWED_SKIP_LIST), so a theme name added to those files passes unnoticed. There is no `until-m4.txt`; the guard fails if it exists, and `frontend/guards/fixtures/` holds only `design-history.txt` and `scope-policy.txt`.
7. Right as guessed: `break-glass` excepted; comments stripped by file type; a mock-up skipped only when `design-history.txt` names it.
8. **Two more words are excepted, anywhere:** `GLASS_REQUIRED` (ADR-0002 fixed it) and a package under the scope (`@glass/<name>`,
   `@glass:registry`). That is "the package name" of the ADR's allowlist, by word and not by file. **No file is allowlisted for good:**
   `package.json` and the lock pass by the word; `themePacks.ts` goes on the list of rule 10.
9. **Exempt from the inventory: whole-file MOVES entries only**, and `src/themes/glass/`. A ranged MOVES entry does not exempt its file. RENAME
   exempts nothing: #1765 has landed, and what is left in those files is chunk 5's to reword (`configuration.md`, `postgres-backend.md`,
   comments in Entities, Fleet, Topography).
10. **`frontend/guards/fixtures/until-m4.txt`** (new): files that must name the in-tree folder or its doors until the switch, one a line with
    its reason; the guard skips them and fails on an entry that has gone or no longer matches. M4 deletes the list. On it: `themePacks.ts`,
    `vite-env.d.ts` (`virtual:glass`), the four tsconfig files and `vitest.config.ts` (paths under `themes/glass`), `guards/themeClasses.ts`,
    `guards/themePackSeam.test.ts`, `guards/dockSlot1764.test.ts`, `guards/themeLegs.test.ts`, `guards/glassSeam.test.ts`, `README.md` (its link
    to the theme's page), and the documents whose Glass parts leave at M4: `CHANGELOG.md`, `docs/flakes.md`, `docs/decisions/themes.md`,
    `.claude/skills/live-check/SKILL.md`. Nothing else goes on it without a ruling here.
11. **`design-history.txt` is written in chunk 5**, not M4: the `docs/design` files on `gitlab/dev` that match (the 126). A matching file under
    `docs/design` that is not on `dev` is a pack's drawing and moves; none is expected.

**The 197 files, so the done-check can be met** (it now reads: the report is empty outside whole-file MOVES, `until-m4.txt` and the design history)
12. 126 mock-ups: rule 11. About 12: rule 10. The package-name hits in CI, scripts and the lock check: rule 8.
13. **The app's SPLIT tests** (Deck.themeChoice, EngineRoom.theme, Fall.lines, LiveTable.rowskip1722, SceneBar.glass, the three ThemeSettings
    tests, TraceCrumb.retrace1754, streamLineDetail13c, streamShowOnFall, altitudeStop1748, fallRig.contract, index.test, loader.svelte.test,
    themeClasses.test): the half that runs real Glass moves to `src/themes/glass/`; the half that stays uses `testTheme` or a made-up pack id.
14. **The chunk 1 to 4 tests that say the word** (the `*.surfaces`, `SceneBar.slots`, `ThemePackSettings`, `Topography.packHooks`, `theme.packs`,
    `themePacks.traits`, `index.packs`, `packs`, `packs.virtual`, `bgVeil`, `themeBootHook`, `sharedSurfacesNoTheme`, `themePacksPlugin`,
    `TestGlassControls.svelte`): reworded by a test writer. A made-up id in fixtures, the file renamed `TestPackControls.svelte`, and every case
    of the form "does not mention glass" deleted, because the guard now makes that claim for every file. `packs.virtual` asserts one pack
    with the installed package and none without, naming neither.
15. **The 17 live scripts and `live-browser.mjs`:** branch on `leg.traits` (section 4). `check-glass-lock.mjs` and its test become
    `check-pack-lock.*`. The two `noglass` tsconfig files become `nopack`. `.gitlab-ci.yml`, the gate scripts, `precheck.*`,
    `run-scenarios.sh`, `quality-strategy.md`: renamed and reworded per rules 1 and 2.
16. **Found by rule 9: the two token blocks still in `app.css`** (`[data-theme="glass"]`, lines 437 and 525) move to `themes/glass/tokens.css`,
    imported by the folder's `pack.ts`, so they stay in the main bundle and the first paint is unchanged. `main.ts` imports `app.css` before
    the packs, which keeps the blocks after `:root` (equal specificity, so order decides). Done-check: the pixel gate, no baseline moved. (#1782: `:root` has
    left that block, so order no longer decides between it and a pack's; section 1, Tokens.)
17. **M4's, not chunk 5's:** everything on `until-m4.txt`, deleting the in-tree folder, the README's one note, the licence-list entry.

**11a. Rulings during the build**
1. **Records are never reworded.** `docs/decisions/postgres-backend.md` goes on `design-history.txt` (history that stays as
   written), with a `#` comment saying so; the record is not edited. The same holds for any other `docs/decisions` file the
   guard reports.
2. **`scripts/theme-leg-names.test.sh` goes on `until-m4.txt`.** It checks the old names are gone; at M4 that check retires
   with the list.
3. **`frontend/src/themes/packDrift.ts` goes on `until-m4.txt`.** No path alias.
4. **The guard skips its own two lists** (`guards/fixtures/until-m4.txt`, `design-history.txt`): the paths they must list contain the word.
5. **`guards/fixtures/scope-policy.txt`** (new): `supply-chain/licence-policy.yml` and `tools/licenses/licence-policy.test.mjs` name the `@glass` scope for good (owner decision 69a); the guard reads the list and skips it like the other two.
6. **`scripts/gate-remote.test.sh` goes on `until-m4.txt`.** It names the installed package the remote gate packs and ships;
   at M4 that package changes.

## 12. The lift (ai/glass #20, G3)
Source facts at 08d2b8c82: 147 files, 66 tests; 26 tests import nothing of the app (13 of those render with
`@testing-library/svelte`), 40 render the app (`lib/`, `components/`, `ThemeHost`, the loader). Pattern: a lift stays
"headers and paths only", so anything the pack lacks is added in mikroview first and the lift names the later commit.
1. **Destination map.** The whole folder lands flat at `skins/mikroview/src/glass/`, tests beside sources, so no import
   inside the folder is rewritten. `live/` lands at `skins/mikroview/live/`. The folder's own `package.json` is not lifted;
   its `mikroview.live` key goes into the skin's `package.json`.
2. **Doors are the skin's own files** (on `lift.json`'s `own`), each a re-export: `src/index.ts` is
   `export { default } from './glass/pack'` and keeps `id`; `src/vite/index.ts` re-exports the default, `precacheIgnore`
   and `cacheOnUse` of `../glass/vite`. Lifted `index.ts` stays the lazy parts chunk at `src/glass/index.ts`. No clash.
3. **Mikroview follow-up before the lift (M3, not G3):**
   a. `themes/glass/contract.ts`, types only: the pack's own copies of everything the 22 files take from `../parts`,
      `../pack`, `../../lib/types` and `../../lib/fallModel.svelte`. The 22 files and `packRetry1764.test.ts` import it.
      `themes/packDrift.ts` gains a both-ways assignability check of each copy against the app's type.
   b. `themes/glass/virtual-glass.d.ts` declares `virtual:glass` for the pack (today only `src/vite-env.d.ts` does).
   c. `vite.ts` finds the descriptor as `./pack.ts` or, when that is absent, `./pack.js`, so one file serves source and build.
   d. Guard helpers that app-free pack files import (`glassCss1727`, `glassDist`, the part of `themeClasses` they use)
      move into the folder; the guards import them from there.
   The lift then names the commit that has these. `lift.json` gets no `standin` rewrite and no type shims.
4. **Package shape: the engine's.** Build `svelte-package -i src -o dist`; check `svelte-check`; `.` exports `types`,
   `svelte`, `default`; `./vite` and `./testing` as now; `peerDependencies` `svelte ^5.56`; `sideEffects: ["**/*.css"]`;
   `files` adds `live` and leaves out `dist/**/*.test.*` and the test kits. The skin's vitest config loads the engine's
   Vite plug-in for `virtual:glass`. Every tool is already a root dev dependency of the workspace: nothing new.
5. **Tests.** All 66 are lifted, so the compare covers them. The app-free ones run in the skin. The app ones are
   named in the skin's `tests/app-tests.txt` and left out of the skin's run; they are tests of mikroview with the pack
   in it. **Owner:** `@testing-library/svelte` as a skin dev dependency, at mikroview's locked version. `@testing-library/dom`
   is not needed in the skin.
   **5a. Where the app tests run (amended at M4).** The package does not ship tests and will not: they import the pack's
   inner files and mikroview's `../../lib`, which no package door or installed path gives. They stay in ai/glass, names
   unchanged, and `tests/app-tests.txt` stays the one list. Mikroview's pack leg runs them from the skin's source
   (pattern: integration tests run from the provider's source at the released tag, against the consumer):
   - `scripts/skin-app-tests.sh` fetches ai/glass at tag `mikroview-v<the locked @glass/mikroview version>` (in G6, at
     the commit ai/glass passes instead) and copies `skins/mikroview/src/glass/` to `frontend/src/themes/pack-source/`. A copy,
     not a link, so `../../lib` resolves as written. The path is git-ignored; the word guard reads tracked files only.
   - With `MV_PACK_SOURCE` set to that folder, `frontend/themePacks.ts` takes the pack's Vite door from its `vite.ts`
     instead of the package's, so the run has one copy of the pack, not two. Only this script sets it.
   - The script runs every section of the list except section 3, whose tests need `@testing-library/svelte` as a skin
     dependency (the owner question in ruling 5, still open); the sections run and the section skipped are both printed.
     It fails if a listed file is missing, or if the number run differs from the number listed in the sections it runs.
     It removes the folder afterwards.
   - It is a blocking job wherever the pack leg runs. No tag for the locked version, or no access, fails it.
   What it does not cover, and what does: the packed file itself is covered by the build and the live leg, which use
   the installed package. M4 deletes the in-tree folder in the same change that adds this job, once it is green; it does
   not wait for G6. No 0.1.1 is needed. **Owner:** mikroview's pipeline needs read access to the ai/glass repository
   (a project setting; agents do not change it).
6. **Guards.** A `guards/glass*` test moves in G3 only if it reads nothing of mikroview outside the pack folder; the
   builder lists which. The rest follow ruling 5 and section 11 ruling 17.
7. **Stay out of G3:** `CHANGELOG.md`, `docs/flakes.md`, `docs/decisions/themes.md`, `.claude/skills/live-check/SKILL.md`,
   `README.md`. Their Glass sections leave at M4 (section 11 ruling 17), written fresh in Glass, not lifted.
8. **#20 overstates.** There are no Glass pixel references and no Glass design rounds at this commit (#1762 finding 4);
   "the token blocks" is `tokens.css`, "the dock" is the dock files in the folder. #20's body should say so.
Nothing here changes what users see.
