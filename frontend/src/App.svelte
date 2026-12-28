<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  import { appState } from './lib/state.svelte'
  import { subscribe as subscribeVisibility } from './lib/visibility'
  import { liveSocket } from './lib/ws'
  import { flagsState } from './lib/flags.svelte'
  import { detectorSettingsState } from './lib/detectorSettings.svelte'
  import { watchlistState } from './lib/watchlist.svelte'
  import { authState, wireForcedAuthGate } from './lib/auth.svelte'
  import { buildQuery, ApiError } from './lib/api'
  import { isCancelledFetch } from './lib/cancelled'
  import { filtersFromSearchParams } from './lib/types'
  import SceneBar from './components/SceneBar.svelte'
  import Deck from './components/Deck.svelte'
  import BottomBar from './components/BottomBar.svelte'
  import { viewportState } from './lib/viewport.svelte'
  import ConnectionBanner from './components/ConnectionBanner.svelte'
  import IngestLossDrawer from './components/IngestLossDrawer.svelte'
  import ConfigProblemBanner from './components/ConfigProblemBanner.svelte'
  // The freshness banner (#1363): directly above the upgrade notice in
  // the same stack, for every role -- see the component.
  import FreshnessBanner from './components/FreshnessBanner.svelte'
  import { freshnessState } from './lib/freshness.svelte'
  // The upgrade notice (#1240): directly under the config-problem banner
  // in the same stack, and admin-only like it -- see the component.
  import UpgradeNotice from './components/UpgradeNotice.svelte'
  import Fleet from './components/Fleet.svelte'
  import IpLookupPopover from './components/IpLookupPopover.svelte'
  import PortLookupPopover from './components/PortLookupPopover.svelte'
  import RouterLookupPopover from './components/RouterLookupPopover.svelte'
  import NameEditorPopover from './components/NameEditorPopover.svelte'
  import ThemeDock from './themes/ThemeDock.svelte'
  import ThemeHost from './themes/ThemeHost.svelte'
  import { packHooks } from './themes/packs'
  // The device dossier card (#410), one instance for the whole app --
  // every surface that opens one calls lib/dossier.svelte.ts.
  import HostDossier from './components/HostDossier.svelte'
  import WanDoors from './components/WanDoors.svelte'
  import AuthSetup from './components/AuthSetup.svelte'
  import AuthLogin from './components/AuthLogin.svelte'
  import AuthEnrolFactor from './components/AuthEnrolFactor.svelte'
  import SSOLinkOverlay from './components/SSOLinkOverlay.svelte'
  // The deck tour (#646's beat 6, kept by #1386): offered once over the
  // fall after the wizard's Finish, and in the account menu any time.
  // Choreography over the shell below, not a page of its own.
  import { tourState } from './lib/tour.svelte'
  import TourOffer from './components/TourOffer.svelte'
  import JourneyTour from './components/JourneyTour.svelte'
  // Mounted here, not in the account menu that triggers it: the menu is
  // scoped to whichever scene's own bar renders it, and this overlay
  // outlives any one of them.
  import ChangePasswordOverlay from './components/ChangePasswordOverlay.svelte'
  // The setup wizard is a full screen over the shell, not a page
  // (#1381, after #487's modal) -- so it is mounted here with the other
  // overlays rather than reached through appState.view. Its "Run
  // setup…" row lives in the account menu (desktop) and the bottom bar
  // (mobile), both of which call wizardState.launch() directly.
  import Wizard from './components/wizard/Wizard.svelte'
  import { blocklistState } from './lib/blocklist.svelte'
  import { wizardState } from './lib/wizard.svelte'
  // The wizard's way in and way out (#1386): the canvas and the riding
  // wordmark, mounted beside the wizard. While a sign-in's journey is
  // deciding or playing, the door itself is held over the shell below.
  import WizardJourney from './components/wizard/WizardJourney.svelte'
  import { wizardJourney } from './lib/wizardJourney.svelte'
  import { beginReload, type ReloadFx } from './lib/reloadFx'
  // The config editor (#1347) is a full-screen document over the shell,
  // mounted here like the wizard and opened from Settings' Config card
  // through configEditorState. In setup-only mode (a refused config) it
  // is the whole app: serverModeState holds the shell back.
  import ConfigEditor from './components/ConfigEditor.svelte'
  import { configEditorState } from './lib/configEditor.svelte'
  import { serverModeState } from './lib/serverMode.svelte'
  // #439's "copied" confirmation -- see lib/toast.svelte.ts for why this
  // is new rather than reusing something that already existed.
  import Toast from './components/Toast.svelte'

  // The blocklist builder's page (#1360) loads on first open.
  type BuilderModule = typeof import('./components/blocklist/lazy')
  let builderModule = $state<BuilderModule | undefined>(undefined)
  let builderFailed = $state(false)
  $effect(() => {
    // Closing the builder forgets a failure, so opening it again tries afresh.
    if (!blocklistState.open) {
      builderFailed = false
      return
    }
    if (builderModule || builderFailed) return
    import('./components/blocklist/lazy').then(
      (m) => (builderModule = m),
      () => (builderFailed = true),
    )
  })

  // The deck's scenes (#633). Entities and Settings joined the deck in
  // #647 (round 23), folding Fleet's own table into Entities' leading
  // section. #657 then ruled Entities and Settings out of a viewer's
  // navigation and Fleet back in as its own card (deckCards.ts), so
  // 'fleet' is a deck view too now -- reachable from the deck's roll
  // rail for a viewer, same as every other card, rather than only from
  // the phone-width bottom bar.
  //
  // #1134 brought 'tune-logging' (Log every rule) in for the same
  // reason. It rendered here, outside the deck, on the reading that it
  // was a workflow stepped into and left -- which left it the one page
  // in the app with no navigation on it at all. The owner's ruling is
  // the same shell as every other page, so it is a deck card now
  // (deckCards.ts's `log-every-rule`) and this branch is gone. Its
  // view key keeps the endpoints' own spelling; #1134 renamed the page,
  // not the two /api/tune-logging routes.
  const DECK_VIEWS = new Set([
    'fall',
    'topography',
    'metrics',
    'live',
    'flags',
    'watchlist',
    'audit',
    'entities',
    'engineroom',
    'fleet',
    'tune-logging',
  ])
  const inDeck = $derived(DECK_VIEWS.has(appState.view))

  // The sign-in screen (#1573): one AuthLogin across its steps and on
  // into the way in, held over the loading shell (journey.css's
  // .door-hold) until the journey's swap or the crossfade takes it down.
  // Rendered in one place, above the state switch, so the screen the
  // account signed in on is the one held: a second copy in the shell's
  // branch remounted with its entrance replaying and a fresh password
  // form on it.
  const atDoor = $derived(
    authState.state === 'unauthenticated' ||
      authState.state === 'must-change-password' ||
      authState.state === 'pending-factor' ||
      authState.state === 'pending-prove',
  )
  const atEnrol = $derived(
    authState.state === 'must-enrol-factor' || authState.state === 'must-enrol-passkey',
  )
  // Which door the sign-in left from, so the one held is that one: set
  // while at either door and left alone once authenticated.
  let doorFrom = $state<'login' | 'enrol'>('login')
  $effect.pre(() => {
    if (atDoor) doorFrom = 'login'
    else if (atEnrol) doorFrom = 'enrol'
  })
  const doorHeld = $derived(
    wizardJourney.holdDoor &&
      authState.state === 'authenticated' &&
      serverModeState.loaded &&
      !serverModeState.setupOnly,
  )

  // A reload while signed in (#1573, contract part 4): decided once, the
  // first time the session check has landed and healthz is known. A
  // restored session is 'authenticated' with no way in armed; a sign-in
  // takes the door (wizardJourney.signingIn) before its state flips, and
  // starts from 'unauthenticated' besides, so it is never decided here.
  // Only the ordinary app shell: setup-only, enrolment and the other
  // states never begin it, and the wizard opening over it ends it.
  // Dark with only the bar's wordmark until appState.initialLoadDone,
  // which loadInitial() sets on failure too (its `finally`) -- a request
  // that never answers would hold it, as it holds the shell's own
  // "still loading" state.
  let reloadFx = $state.raw<ReloadFx | undefined>(undefined)
  let reloadDecided = false
  $effect.pre(() => {
    if (reloadDecided || authState.state === 'loading' || !serverModeState.loaded) return
    reloadDecided = true
    if (
      authState.state === 'authenticated' &&
      !serverModeState.setupOnly &&
      !wizardJourney.holdDoor &&
      !wizardJourney.pending &&
      !wizardJourney.active &&
      !appState.initialLoadDone
    ) {
      reloadFx = beginReload()
    }
  })
  $effect(() => {
    if (!reloadFx) return
    if (authState.state !== 'authenticated' || wizardState.open || wizardJourney.active) {
      reloadFx.cancel()
      reloadFx = undefined
    } else if (appState.initialLoadDone) {
      // Keep the handle: the arrival's timers run on for ~1 s, and the
      // unmount below must still be able to cancel them (a clear that
      // fires after the document is gone throws).
      reloadFx.dataIn()
    }
  })
  $effect(() => () => reloadFx?.cancel())

  // Any polling call that fails with a 401 (an expired or reset-
  // invalidated session -- see internal/api's sessionUser) bounces to
  // the login view instead of failing silently forever.
  //
  // #1089: everything else used to be swallowed silently, so a backend
  // outage or 500 left stale numbers on screen with no indication. Every
  // non-initial poll now passes a `source` naming what it was refreshing
  // ("stats", "flags" or "watchlist"), which becomes appState.refreshError
  // -- cleared back to null by the next successful refresh of any kind
  // (see pollStats/pollFlags/pollWatchlist below). loadInitial()'s own
  // failure is left alone here: it already has its own on-screen signal
  // (appState.fetchFailed), so it calls handleApiError with no source.
  function handleApiError(err: unknown, source?: string) {
    if (err instanceof ApiError && err.status === 401) {
      authState.handleUnauthorized()
      return
    }
    // #1298: a poll the browser cut off because this page is leaving is
    // not a stale-numbers banner, it is a page that is about to be gone.
    // Only a cancellation is dropped here -- a real failure while the
    // page is live still raises refreshError exactly as it always has.
    if (isCancelledFetch(err)) return
    if (!source) return
    const message = err instanceof Error ? err.message : String(err)
    appState.refreshError = `${source}: ${message}`
  }

  const STATS_REFRESH_MS = 5000
  // #546's broken ring rides the coverage answer in GET /api/definitions,
  // which is computed per request (definitionsCoverage in
  // internal/api/definitions.go) rather than cached -- not free to poll at
  // STATS_REFRESH_MS's cadence. What it is actually watching for is a
  // pushed filter table changing, and docs/routeros-setup.md's documented
  // push scheduler runs at interval=20m, so the answer this polls for
  // cannot move faster than that in a standard deployment. 60s keeps the
  // ring effectively live from the operator's point of view (still ~20x
  // faster than the fastest the answer can actually change) at a twelfth
  // of the request rate a shared STATS_REFRESH_MS interval would cost.
  const WATCHLIST_COVERAGE_REFRESH_MS = 60000
  const FILTER_DEBOUNCE_MS = 300
  // Drives the age-based display cutoff in appState.filteredEvents. Needs
  // its own fast interval, separate from STATS_REFRESH_MS: the shortest
  // display-duration option is 5s (see retention.svelte.ts), and pruning
  // only every 5s would make that setting nearly useless -- entries would
  // sit stale for up to a full extra cycle before disappearing.
  const TICK_MS = 250

  let firstFilterRun = true

  // Runs once at startup, before the effects below, so a bookmarked or
  // shared filtered link loads pre-filtered from the very first fetch.
  const initialParams = new URLSearchParams(location.search)
  if ([...initialParams.keys()].length > 0) {
    appState.filters = filtersFromSearchParams(initialParams)
  }
  // Also runs once at startup, independent of the filter params above --
  // strips and surfaces a failed OIDC callback's ?ssoError= (see
  // internal/api/oidc.go's redirectWithSSOError).
  // #1764: the theme packs hear the address's search once (Glass's ?text=0..100, #1701: its Text for this page)
  packHooks.search(location.search)
  authState.consumeSSOErrorFromURL()
  authState.consumeProveFromURL()
  authState.consumeSSOLinkedFromURL()
  // #1362: registers the handler that routes a mid-app 403 (a session
  // that lost its second factor, or was forced to change its password)
  // to the matching door instead of letting it surface as a plain
  // error -- see wireForcedAuthGate's own doc comment for why this
  // lives here rather than at auth.svelte.ts's module load.
  wireForcedAuthGate()

  // Runs once on mount, unconditionally -- everything else in this file
  // waits on its result (authState.state) before doing anything that
  // needs a session.
  //
  // #1347: GET /api/healthz first, for setup-only mode. It needs no
  // session and answers in one same-origin round-trip, and the session
  // check waits on it so that nothing keyed on 'authenticated' (the
  // preferences load in authState.apply, the polls below) can start
  // before it is known whether every one of those routes would 503.
  // load() never rejects.
  $effect(() => {
    serverModeState.load().then(() => authState.check())
  })

  // #1363: independent of sign-in state -- even the login screen is "an
  // open page" that should notice a server upgrade. start() runs the
  // 60-second poll; the visibility subscription reuses the same signal
  // the stats/watchlist polling effect below reacts to, so a tab that
  // was backgrounded through the upgrade checks the moment it is looked
  // at again rather than waiting out the rest of its minute.
  $effect(() => {
    freshnessState.start()
    const stopWatchingFreshnessVisibility = subscribeVisibility((hidden) => {
      if (!hidden) void freshnessState.checkNow()
    })
    return () => {
      stopWatchingFreshnessVisibility()
      freshnessState.stop()
    }
  })

  // #1799: the detection names every flag is read by, loaded once a session
  // is authenticated whatever the role, without any card being opened, and
  // forgotten on sign-out so the next person is never handed these.
  $effect(() => {
    if (authState.state !== 'authenticated') {
      detectorSettingsState.forgetNames()
      return
    }
    if (!serverModeState.loaded || serverModeState.setupOnly) return
    void detectorSettingsState.loadNames()
  })

  $effect(() => {
    // Reading authState.state here is what makes this effect re-run the
    // moment it flips to or from 'authenticated' (login, logout, or a
    // 401 bouncing back to the login view) -- same fine-grained
    // reactivity the filter-sync effect below relies on.
    if (authState.state !== 'authenticated') return
    // #1610: the sign-out request has ended the session; the exit still
    // plays, but nothing more is polled (cleanup below stops it all).
    if (authState.sessionEnded) return
    // #1347: in setup-only mode every one of these routes answers 503
    // until the config is fixed and MikroView restarted, so none of them
    // start -- no polls, no socket, no stale-numbers banner. Reading
    // `loaded` here re-runs this effect once healthz has answered.
    if (!serverModeState.loaded || serverModeState.setupOnly) return

    appState.loadInitial().catch(handleApiError)
    liveSocket.connect()

    // #1089: each poll clears appState.refreshError on success (whichever
    // kind refreshed -- the banner only ever claims "the last background
    // refresh failed", not which one) and tags its own failure with what
    // it was fetching so handleApiError's message says what went stale.
    function pollStats() {
      return appState
        .refreshDevicesAndStats()
        .then(() => {
          appState.refreshError = null
        })
        .catch((err) => handleApiError(err, 'stats'))
    }

    function pollFlags() {
      return flagsState
        .refresh()
        .then(() => {
          appState.refreshError = null
          // #1799: a flag from a detection the register lacks asks for the
          // definitions again, once per id; failures stay silent.
          void detectorSettingsState.ensureNamesFor(flagsState.list.map((f) => f.type))
        })
        .catch((err) => handleApiError(err, 'flags'))
    }

    function pollWatchlist() {
      return watchlistState
        .refresh()
        .then(() => {
          appState.refreshError = null
        })
        .catch((err) => handleApiError(err, 'watchlist'))
    }

    pollFlags()
    // #546's broken ring needs a live coverage answer even when Watchlist
    // itself is never opened -- the rail is chrome, not a page, so it
    // cannot wait on that page's own onMount. Gated to canEdit because the
    // Watchlist row this feeds is visible to that tier (navGroups.ts's
    // `edit: true` on the row), not admin-only, and GET /api/definitions
    // (which the ring's coverage rides on) is accessViewer -- readable by
    // canEdit and below (#653; internal/api/authz_matrix_test.go). The
    // immediate call here is what makes the ring correct on first paint;
    // WATCHLIST_COVERAGE_REFRESH_MS above is what keeps it correct after.
    if (authState.canEdit) pollWatchlist()

    function refreshStats() {
      pollStats()
      pollFlags()
    }

    function refreshWatchlist() {
      pollWatchlist()
    }

    let statsInterval: ReturnType<typeof setInterval> | undefined
    // Its own slower interval rather than riding statsInterval -- see
    // WATCHLIST_COVERAGE_REFRESH_MS's own comment for why the two cadences
    // are deliberately different rather than an oversight.
    let watchlistInterval: ReturnType<typeof setInterval> | undefined
    let tickInterval: ReturnType<typeof setInterval> | undefined

    function startIntervals() {
      statsInterval = setInterval(refreshStats, STATS_REFRESH_MS)
      watchlistInterval = authState.canEdit
        ? setInterval(refreshWatchlist, WATCHLIST_COVERAGE_REFRESH_MS)
        : undefined
      tickInterval = setInterval(() => appState.tick(), TICK_MS)
    }

    function stopIntervals() {
      clearInterval(statsInterval)
      clearInterval(watchlistInterval)
      clearInterval(tickInterval)
    }

    startIntervals()

    // #1088: a backgrounded tab gains nothing from polling at full rate.
    // Pause statsInterval/watchlistInterval/tickInterval while hidden, and
    // on return do one immediate refresh (not just a resumed interval) so
    // the numbers aren't stale for up to a further full interval on top of
    // however long the tab was hidden.
    const stopWatchingVisibility = subscribeVisibility((hidden) => {
      if (hidden) {
        stopIntervals()
        return
      }
      refreshStats()
      if (authState.canEdit) refreshWatchlist()
      startIntervals()
    })

    // The interval above is the backstop, not the mechanism. Coverage is
    // an answer about pushed router tables and the definitions read
    // against them, so it changes at exactly two moments the server
    // already knows about -- a router pushing a table, and a definition
    // being written -- and the socket is already open. Without this, an
    // operator who switched logging on for a rule and watched it push
    // sat looking at a ring still claiming nothing could feed the watch,
    // for up to a minute, with no way to tell a slow poll from a change
    // that had not registered.
    //
    // Same canEdit gate and the same refresh call as the interval, so a
    // notice can never fetch something the poll would not have.
    const stopListeningForChanges = authState.canEdit
      ? liveSocket.onChange((change) => {
          if (change === 'router-state' || change === 'definitions') {
            pollWatchlist()
          }
        })
      : undefined

    return () => {
      stopWatchingVisibility()
      stopListeningForChanges?.()
      liveSocket.disconnect()
      stopIntervals()
    }
  })

  // Reading both fields is what makes this re-run when either changes;
  // syncRuleMatches debounces, so a keystroke does not classify the
  // buffer four times while "drop" is being typed.
  $effect(() => {
    void appState.filters.rule
    void appState.filters.ruleRegex
    appState.syncRuleMatches()
  })

  $effect(() => {
    if (authState.state !== 'authenticated') return
    // Logout ends the server session before the local one is dropped
    // (the exit animation sits between); a refetch in that window 401s (#1610).
    if (authState.sessionEnded) return
    if (!serverModeState.loaded || serverModeState.setupOnly) return

    // Reading every field off appState.filters here is what makes this
    // effect re-run on any filter change (Svelte 5's fine-grained
    // reactivity tracks each property access as its own dependency).
    const snapshot = { ...appState.filters }

    // Keep the URL in sync so the current filtered view is always a
    // shareable/bookmarkable link -- replaceState (not pushState) so
    // typing in a filter field doesn't spam browser history.
    const qs = buildQuery(snapshot)
    history.replaceState(null, '', location.pathname + qs)

    if (firstFilterRun) {
      // Skip the network refetch on mount -- loadInitial() above already
      // covers the (possibly URL-filtered) initial fetch.
      firstFilterRun = false
      return
    }
    const timer = setTimeout(() => {
      if (authState.sessionEnded) return
      appState.refetchWithFilters().catch(handleApiError)
    }, FILTER_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  })
</script>

{#if atDoor || (doorHeld && doorFrom === 'login')}
  <!-- At rest the wrapper is display: contents, so the screen lays out
       in #app exactly as when it stood alone. Held, it is fixed over the
       shell and inert: a picture of the step just completed, not a form
       to send again. -->
  <div class={doorHeld ? 'door-hold' : 'door-rest'} inert={doorHeld}>
    <AuthLogin />
  </div>
{/if}
{#if atEnrol || (doorHeld && doorFrom === 'enrol')}
  <!-- The forced authenticator setup (#1202, #1336, #1573): one instance,
       rendered here like AuthLogin, so when its setup arms the way in the
       same screen is held, never remounted. -->
  <div class={doorHeld ? 'door-hold' : 'door-rest'} inert={doorHeld}>
    <AuthEnrolFactor />
  </div>
{/if}
{#if authState.state === 'loading'}
  <!-- Deliberately blank rather than a spinner -- this resolves within
       one fetch round-trip on the same origin, not worth the flash. -->
{:else if authState.state === 'setup-required'}
  <AuthSetup />
{:else if atDoor}
  <!-- The door, above. 'must-change-password' draws the same door with
       one field swapped (#1251), and 'pending-factor' the same again with
       a code box (#1249) -- both are sessions that can reach one route
       and nothing else, so every scene below would be a wall of 403s. -->
{:else if authState.state === 'must-enrol-factor' || authState.state === 'must-enrol-passkey'}
  <!-- #1202: 'must-enrol-passkey' is the same door for an admin, with
       passkey-only wording (AuthEnrolFactor reads authState.state). -->
  <!-- #1336: the forced-enrolment door (round 61's ratified "two
       keys") -- the same kind of one-route session as the two above
       (only the four enrolment routes answer), but its own component
       rather than another AuthLogin field swap: the ratified design is
       the door opened out into a short staged walk, not a field
       change. Rendered above the switch (#1573), so it can be held. -->
{:else if !serverModeState.loaded}
  <!-- Blank for the one healthz round-trip, like 'loading' above: the
       shell must not mount before it is known whether the server is in
       setup-only mode (#1347). -->
{:else if serverModeState.setupOnly}
  <!-- #1347: the config was refused, so the server serves sign-in and
       the config editor and nothing else. No deck, no navigation. -->
  <ConfigEditor setupOnly />
  <Toast />
{:else}
  <!-- The door is held over the shell for the way in (#1386, #1573) by
       the block above the switch: the real AuthScreen, so the journey's
       box leaves the real wordmark. It comes down at the swap. -->
  <!-- First in tab order: rendered ahead of BottomBar and every scene's
       own bar, so a keyboard user reaches it before any navigation
       chrome rather than having to tab past it. -->
  <a class="skip-link" href="#main-content">Skip to content</a>
  <!-- Pages are the site (owner, 2026-08-29): no persistent chrome.
       The toolbar and the desktop nav rail are retired wholesale; each
       scene carries its own bar. Navigation is the deck (#633, #647):
       the scenes are full-viewport snap cards with the roll rail as the
       jump control -- Entities and Settings among them since round 23,
       so Fleet (folded into Entities' own card) is the one page left
       outside it, reached only from the phone-width bottom bar. The
       BottomBar itself stays until the deck learns a small-screen
       shape. -->
  {#if viewportState.isMobile}
    <BottomBar />
  {/if}
  <ThemeDock />
  <div class="shell" class:with-bottom-bar={viewportState.isMobile}>
    <!-- ConnectionBanner's connecting/disconnected line tops the content
         column and pushes content rather than overlaying it, per the
         ratified record. IngestLossDrawer sits directly under it and
         does the same (#1015): it is where the ingest-loss banners
         always were, and what it adds is folding away to a 3px line
         rather than holding that space open for good. It overlaid the
         column in a first cut, which covered each scene's own bar --
         see the drawer's own header comment. -->
    <div class="content">
      <ConnectionBanner />
      <IngestLossDrawer />
      <ConfigProblemBanner />
      <FreshnessBanner />
      <UpgradeNotice />
      <main id="main-content" class:bare={inDeck}>
        {#if inDeck}
          <Deck />
        {:else}
          <SceneBar />
          <Fleet />
        {/if}
      </main>
    </div>
  </div>
  <ThemeHost />
  <IpLookupPopover />
  <PortLookupPopover />
  <RouterLookupPopover />
  <NameEditorPopover />
  <HostDossier />
  <WanDoors />
  <SSOLinkOverlay />
  <ChangePasswordOverlay />
  <Wizard />
  <!-- The blocklist builder (#1360), its own chunk, fetched the first
       time it is opened: most sessions never do. -->
  {#if builderModule}
    {@const Builder = builderModule.Builder}
    <Builder />
  {:else if builderFailed && blocklistState.open}
    <div class="chunk-failed" role="alert">
      <p>Could not load the blocklist builder.</p>
      <button type="button" onclick={() => (builderFailed = false)}>Try again</button>
      <button type="button" onclick={() => (blocklistState.open = false)}>Close</button>
    </div>
  {/if}
  <WizardJourney />
  {#if configEditorState.visible}
    <ConfigEditor />
  {/if}
  <!-- The tour's offer floats over the live fall; the tour rings the
       deck's own cards -- both stay mounted alongside the shell above
       rather than replacing it, since the whole point is that it plays
       out over the real, filling app. The offer steps aside while the
       wizard is open over it and is back once that Finish lands. -->
  {#if tourState.offering && !wizardState.open}
    <TourOffer />
  {/if}
  {#if tourState.active}
    <JourneyTour />
  {/if}
  <Toast />
{/if}

<style>
  .chunk-failed {
    position: fixed;
    inset: auto 16px 16px auto;
    z-index: 100;
    padding: var(--space-10) var(--space-14);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-6);
    color: var(--fg);
    font-size: var(--text-130);
  }

  .chunk-failed p {
    margin: 0 0 var(--space-8);
    color: var(--reject);
  }

  .door-rest {
    display: contents;
  }

  .skip-link {
    position: absolute;
    left: -9999px;
    top: 0;
    z-index: 100;
    padding: var(--space-8) var(--space-12);
    background: var(--bg-elevated);
    color: var(--fg);
    border: var(--stroke-1) solid var(--accent);
    border-radius: var(--radius-4);
  }

  .skip-link:focus {
    left: 8px;
    top: 8px;
  }

  .shell {
    flex: 1;
    display: flex;
    min-height: 0;
  }

  /* Reserves room for BottomBar.svelte's fixed-position bar so it never
     covers the last row of content -- 52px matches .group-btn's
     min-height there. */
  .shell.with-bottom-bar {
    padding-bottom: calc(52px + env(safe-area-inset-bottom));
  }

  .content {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  main {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
    padding: var(--space-10) var(--space-14) var(--space-14);
    min-height: 0;
  }

  /* The fall bleeds to the edges: no gutter, no card -- its canvas is
     the page ground. */
  main.bare {
    padding: 0;
    gap: 0;
  }
</style>
