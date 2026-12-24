<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // Settings as the shelf (#633, rounds 23-25, owner-approved): the
  // page reports live truth and is not a form until you touch it.
  // Seven groups -- your deck (the cards in the order you keep them,
  // drag to reorder, sign-in lands on the first), ingest (the one-way
  // pathway), keys (which machines may speak), detection (what fired
  // this hour, and the bench behind tune), memory (what the buffer
  // holds, hour by hour), account, people (who may look in). The
  // watcher bench (EngineRoomWatchers) unfolds from detection's tune
  // row.
  //
  // This replaces #490's five-station signal path wholesale; the
  // stations' facts survive inside the groups (the store -> memory, the
  // watchers/flags desk -> detection), and the room's honesty rule is
  // unchanged: the page never pretends a knob the server does not hold.
  //
  // Round 32 (#767) mounts keys and people directly in the card, in its
  // own row grammar -- the two doors EngineRoomDoors.svelte used to draw
  // below the shelf behind USERS_DOOR_ENABLED/TOKENS_DOOR_ENABLED
  // (round 30/#700/#691 had unmounted both). That component and its
  // flags are retired outright (no shim -- see docs/development.md's "removals
  // are wholesale"); usersState/tokensState and their create/remove/
  // revoke calls are the same ones it used.
  //
  // Both groups are gated on isAdmin, not just the verbs: GET
  // /api/tokens and GET /api/auth/users are both admin-only today
  // (internal/api/tokens.go's handleTokensList, #657; internal/api/
  // auth.go's handleAuthListUsers), so a `user` or `viewer` session
  // cannot even read either list. Round 32's own drawing (settings-
  // doors.html) and its issue body (#767) describe keys as visible to
  // "anyone signed in", verbs admin-only -- that reading is not
  // reachable without reopening the read #657 deliberately closed, which
  // is a security-gate call this build does not make unilaterally. Kept
  // on the closer, backend-consistent reading (both groups admin-only,
  // like people already is) and flagged in the PR rather than guessed
  // past.
  import FailureLine from './FailureLine.svelte'
  import { couldNot } from '../lib/plainWords'
  import { copyToClipboard } from '../lib/clipboard'
  import { onMount, tick } from 'svelte'
  import { appState } from '../lib/state.svelte'
  import { authState } from '../lib/auth.svelte'
  import { flagsState } from '../lib/flags.svelte'
  import { FLAG_TYPE_ORDER, FLAG_WORDING, labelFor } from '../lib/metricsSeries'
  import { watchlistState } from '../lib/watchlist.svelte'
  import { detectorSettingsState } from '../lib/detectorSettings.svelte'
  import { deckCards } from '../lib/deckCards'
  import { deckOrderState } from '../lib/deckOrder.svelte'
  import { versionState } from '../lib/version.svelte'
  import { geoipState, GEOIP_DOCS_URL } from '../lib/geoip.svelte'
  import { persistenceState } from '../lib/persistence.svelte'
  import { configProblemsState } from '../lib/configProblems.svelte'
  import { familyOf } from '../lib/flagPalette'
  import {
    fetchSetupStatus,
    fetchDevices,
    fetchSetupCommands,
    fetchHistorySettings,
    fetchRouterBackups,
    fetchDroplist,
    fetchGeoSettings,
  } from '../lib/api'
  import { duplicateDrift, duplicateDriftMessage, duplicateCleanupCommand } from '../lib/ingestDuplicates'
  import ConfigUpgrade from './ConfigUpgrade.svelte'
  import ConfigCard from './ConfigCard.svelte'
  import HomeNetworks from './HomeNetworks.svelte'
  import { TRACK_X0, TRACK_X1, bufferRow, clockTime, formatSize, type Proposal } from '../lib/memory'
  import { restartRow, stateRow, type DiskPhase } from '../lib/history'
  import MemoryControl from './MemoryControl.svelte'
  import { cityViewState } from '../lib/cityView.svelte'
  import DiskControl from './DiskControl.svelte'
  import RouterBackups from './RouterBackups.svelte'
  import Droplist from './Droplist.svelte'
  import GeoSources from './GeoSources.svelte'
  import { usersState } from '../lib/users.svelte'
  import { heldParts, isAfter, lockOf, lockParts, signsInWith, type HoldParts } from '../lib/holds'
  import ResetCodeOverlay from './ResetCodeOverlay.svelte'
  import { tokensState } from '../lib/tokens.svelte'
  import { wizardState } from '../lib/wizard.svelte'
  import {
    formatEps,
    formatHM,
    formatRelative,
    parseGoDurationSeconds,
    formatDaysSince,
    wholeDaysSince,
  } from '../lib/format'
  import { listenPort } from '../lib/format'
  import { toIngestLossInputs } from '../lib/ingestLossBanners'
  import type {
    SetupStatus,
    FlagType,
    Device,
    HistorySettings,
    RouterBackupsResponse,
    RouterBackupSwitchState,
    BackupTransport,
    DroplistResponse,
    PasswordResetCode,
    AllowedSignIn,
    GeoSettings,
  } from '../lib/types'
  import ThemeSettings from './ThemeSettings.svelte'
  import { themeLoader } from '../themes/loader.svelte'
  // #1727 item 5, #1764: with the applied theme's `surfaces: 'separate'`,
  // Theme and Ingest are stacked in a narrow left column at the top of the
  // page, the theme's own settings a pane of their own on the right (round
  // 76's Settings scene); without it they stand among the stacked sections.
  const paneColumns = $derived(themeLoader.parts?.surfaces === 'separate')
  // #1744 (#1704): the theme section is drawn once, in its place among the
  // stacked sections, and under Glass the same element is moved into the left
  // column (and back), so the focused radio is never destroyed. A move that
  // blurs (no moveBefore) gets focus put back on the same node.
  let themeEl = $state<HTMLElement | undefined>()
  let themeHome = $state<HTMLElement | undefined>()
  let sideCol = $state<HTMLElement | undefined>()
  function relocate(parent: HTMLElement, before: Node | null): void {
    const el = themeEl
    if (!el || el.parentNode === parent) return
    const had = document.activeElement
    const keep = had && el.contains(had) ? (had as HTMLElement) : null
    const mv = (parent as unknown as { moveBefore?: (n: Node, r: Node | null) => void }).moveBefore
    if (mv) mv.call(parent, el, before)
    else parent.insertBefore(el, before)
    if (keep && document.activeElement !== keep) keep.focus()
  }
  // back home before Glass's column is torn down with the section inside it
  $effect.pre(() => {
    if (!paneColumns && themeHome) relocate(themeHome, null)
  })
  $effect(() => {
    if (paneColumns && sideCol) relocate(sideCol, sideCol.firstChild)
  })
  import EngineRoomWatchers from './EngineRoomWatchers.svelte'

  const isAdmin = $derived(authState.state === 'authenticated' && authState.role === 'admin')
  // The watchers station's own tier (#653): running the detector bench
  // is a normal operational action, open to user and admin alike --
  // unlike keys and people (tokens, users), which stay admin-only.
  const canEdit = $derived(authState.state === 'authenticated' && authState.canEdit)

  let status = $state<SetupStatus | null>(null)
  let benchOpen = $state(false)

  onMount(() => {
    fetchSetupStatus()
      .then((s) => (status = s))
      .catch(() => {
        // The ingest facts that come from config.yaml simply show
        // nothing until this resolves rather than a page-wide error.
      })
    detectorSettingsState.refresh().catch(() => {})
    versionState.ensureLoaded().catch(() => {})
    geoipState.refresh().catch(() => {})
    // 403s for a non-admin (see persistenceState's own doc comment) --
    // the disk group's `state` row is simply left out for that caller,
    // same swallow-and-degrade shape as fetchSetupStatus above.
    persistenceState.ensureLoaded().catch(() => {})
    // keys and people: never fetched below admin -- both GET /api/tokens
    // and GET /api/auth/users 403 for anyone else (see the module doc
    // comment above), so fetching either as a lesser role would only
    // leave the group rendering an error it has no way to act on.
    let usersTimer: ReturnType<typeof setInterval> | undefined
    if (isAdmin) {
      usersState.refresh().catch(() => {})
      // Somebody held at the door shows up without a reload (#1446).
      usersTimer = setInterval(() => { if (!authState.sessionEnded) usersState.refresh().catch(() => {}) }, 60_000)
      tokensState.refresh().catch(() => {})
    }
    // The disk group (#910) reads its own endpoint: the switch, the
    // window and what is held. Refreshed slowly, since the held window
    // moves by the day; a change made here refreshes it at once. A 403
    // (not an admin) leaves the group absent -- the drawing is an admin
    // surface; any other failure draws round 43's unanswered state
    // rather than a switch nothing stands behind (see refreshHistory).
    // A tick that lands during the sign-out exit animation (#1610) would
    // hit an ended session and log a 401, so the timers skip it.
    refreshHistory()
    const historyTimer = setInterval(() => { if (!authState.sessionEnded) refreshHistory() }, 60_000)
    // The router-backups group (#394, round 44) is admin-only end to
    // end -- GET /api/router-backups 403s anyone else (see
    // handleRouterBackupsList) -- so, like keys/people above, it is
    // simply never fetched below admin rather than shown an error it
    // has no way to act on.
    let routerBackupsTimer: ReturnType<typeof setInterval> | undefined
    if (isAdmin) {
      refreshRouterBackups()
      routerBackupsTimer = setInterval(() => { if (!authState.sessionEnded) refreshRouterBackups() }, 60_000)
    }
    // The drop list group (#1225, #461) is admin-only end to end, same
    // reason as router backups just above -- GET /api/droplist 403s
    // anyone else.
    let droplistTimer: ReturnType<typeof setInterval> | undefined
    if (isAdmin) {
      refreshDroplist()
      droplistTimer = setInterval(() => { if (!authState.sessionEnded) refreshDroplist() }, 60_000)
    }
    // The country and network owner group (#1352) is admin-only end to
    // end too -- GET /api/settings/geo 403s anyone else. Polled so a
    // download that finishes while the page is open shows its new
    // "last fetched" without a reload.
    let geoTimer: ReturnType<typeof setInterval> | undefined
    if (isAdmin) {
      refreshGeo()
      geoTimer = setInterval(() => { if (!authState.sessionEnded) refreshGeo() }, 60_000)
    }
    fetchDevices()
      .then((all) => {
        // Same de-dup/order rule the former tokens door applied -- an
        // id-less or duplicated device would crash the keyed {#each}
        // the mint form's device picker uses.
        const byID = new Map<string, Device>()
        for (const d of all) {
          if (d.id && !byID.has(d.id)) byID.set(d.id, d)
        }
        knownDevices = [...byID.values()].sort(
          (a, b) => Number(b.configured) - Number(a.configured) || a.id.localeCompare(b.id),
        )
      })
      .catch(() => {
        knownDevices = []
      })
    return () => {
      clearInterval(historyTimer)
      if (usersTimer) clearInterval(usersTimer)
      if (historyRetry) clearTimeout(historyRetry)
      if (routerBackupsTimer) clearInterval(routerBackupsTimer)
      if (droplistTimer) clearInterval(droplistTimer)
      if (geoTimer) clearInterval(geoTimer)
    }
  })

  // --- disk: the on-disk history's switch (#910, round 42) --------------
  let history = $state<HistorySettings | null>(null)
  let diskPhase = $state<DiskPhase>('rest')
  // Round 43's `dfail`: the GET failed for a reason other than role --
  // an older server, a 5xx, no network. The group stays, says so and
  // offers to ask again, rather than vanishing (round 42's gap 9).
  let historyUnanswered = $state(false)
  let historyRetry: ReturnType<typeof setTimeout> | null = null

  // --- router backups (#394, round 44) -----------------------------------
  let routerBackups = $state<RouterBackupsResponse | null>(null)
  // Round 44's `bfail`: the GET did not answer for a reason other than
  // role -- the disk group's `dfail` idiom, drawn directly by this
  // block since there is no settings object to render a control from.
  let routerBackupsUnanswered = $state(false)

  // When the request behind the data in hand was issued -- not when it
  // came back. RouterBackups holds its own optimistic writes until a
  // refresh that started *after* the write returns, which is the only
  // thing that proves the answer includes it; a poll already in flight
  // when the write landed resolves afterwards with data from before it.
  // Comparing the two rows instead cannot work: a row carries a
  // missed-backup count and a timing estimate that move on their own,
  // so it may never equal what was written.
  let routerBackupsFetchedAt = $state(0)

  // #1275: two polls of the same endpoint can be in flight at once (the
  // 60s tick, an `ask again`, a refresh a write asked for), and nothing
  // makes them answer in the order they were sent. A poll issued at T1
  // that answers after one issued at T3 carries data from before T3 --
  // applying it puts the older rows back and walks the fetched-at stamp
  // backwards, which in turn makes RouterBackups.svelte drop the
  // optimistic row the operator just kept, so a keep that worked reads
  // as one that did not.
  //
  // So every poll below remembers when it was issued and stands down if
  // a newer one has already been answered -- the same freshness test
  // RouterBackups.svelte applies to its own overrides. Its failure path
  // stands down too: an older poll failing says nothing about data a
  // newer one has already brought back.
  function overtaken(startedAt: number, answeredAt: number): boolean {
    return startedAt < answeredAt
  }

  function refreshRouterBackups() {
    const startedAt = Date.now()
    fetchRouterBackups()
      .then((r) => {
        if (overtaken(startedAt, routerBackupsFetchedAt)) return
        routerBackups = r
        routerBackupsFetchedAt = startedAt
        routerBackupsUnanswered = false
      })
      .catch(() => {
        if (overtaken(startedAt, routerBackupsFetchedAt)) return
        routerBackupsUnanswered = true
      })
  }

  // openLostRouter is round 44's "is it gone?" link: opens the setup
  // wizard straight on step 6 in its lost-router shape (round 45),
  // reached only from here (owner decision, issue note 10572).
  function openLostRouter(device: string) {
    wizardState.openLostRouter(device)
  }

  // --- drop list (#1225, #461) --------------------------------------------
  let droplist = $state<DroplistResponse | null>(null)
  // The disk group's own `dfail` idiom, same reason router backups above
  // draws it directly: the GET did not answer for a reason other than
  // role, and there is no settings object yet to render a control from.
  let droplistUnanswered = $state(false)
  // Same stamp, same reason as routerBackupsFetchedAt above (#1275).
  // Nothing renders from it, so a plain `let` rather than $state: it is
  // only ever written and read inside the poll callbacks below.
  // Droplist.svelte keeps no optimistic copy of its own -- it awaits
  // onrefresh after every add, remove and mint and draws whatever comes
  // back -- so an overtaking poll simply puts the entry the operator
  // just added back out of the list.
  let droplistFetchedAt = 0

  function refreshDroplist(): Promise<void> {
    const startedAt = Date.now()
    // wizardState.address (#1213) is the operator's own saved answer to
    // "what address can your router reach mikroview on?", not this
    // tab's own window.location.host -- the setup card's four printed
    // router commands come straight from this response, so they must
    // be baked against the same address Droplist.svelte's own mintKey
    // reads (#1260) and copyRouterLines above reads for the push script.
    return fetchDroplist(wizardState.address)
      .then((r) => {
        if (overtaken(startedAt, droplistFetchedAt)) return
        droplist = r
        droplistFetchedAt = startedAt
        droplistUnanswered = false
      })
      .catch(() => {
        if (overtaken(startedAt, droplistFetchedAt)) return
        droplistUnanswered = true
      })
  }

  // --- country and network owner (#1352) ----------------------------------
  let geoSettings = $state<GeoSettings | null>(null)
  // The drop list's own `dfail` idiom: the GET did not answer for a
  // reason other than role, and there is nothing yet to draw from.
  let geoUnanswered = $state(false)
  // Same stamp, same reason as droplistFetchedAt above (#1275): a key
  // the operator just set is written straight into geoSettings by
  // geoChanged, so an overtaking poll would take it back off screen.
  let geoFetchedAt = 0

  function refreshGeo() {
    const startedAt = Date.now()
    fetchGeoSettings()
      .then((g) => {
        if (overtaken(startedAt, geoFetchedAt)) return
        geoSettings = g
        geoFetchedAt = startedAt
        geoUnanswered = false
        geoipState.setSource(g.source)
      })
      .catch((err: unknown) => {
        if ((err as { status?: number } | null)?.status === 403) return
        if (overtaken(startedAt, geoFetchedAt)) return
        geoUnanswered = true
      })
  }

  // A key set or removed answers with the whole new state, the source in
  // use included -- handed on to geoipState so the fall's DB-IP credit
  // follows at once rather than at the next page load.
  function geoChanged(next: GeoSettings) {
    geoSettings = next
    geoFetchedAt = Date.now()
    geoUnanswered = false
    geoipState.setSource(next.source)
  }

  // Same stamp again (#1275). The disk group is raced by its own tick,
  // its `ask again`, and historyChanged's 6s follow-up -- and the
  // switch the operator just flipped is written straight into `history`
  // by historyChanged, so an overtaking poll flips it back on screen.
  let historyFetchedAt = 0

  function refreshHistory() {
    const startedAt = Date.now()
    fetchHistorySettings()
      .then((h) => {
        if (overtaken(startedAt, historyFetchedAt)) return
        history = h
        historyFetchedAt = startedAt
        historyUnanswered = false
      })
      .catch((err: unknown) => {
        // ApiError carries the status; read it by shape so a test's
        // mocked api module needs no class of its own.
        if ((err as { status?: number } | null)?.status === 403) return
        if (overtaken(startedAt, historyFetchedAt)) return
        historyUnanswered = true
      })
  }

  // A change the server accepted comes back with what is held *now*,
  // which right after `turn on` on a quiet instance can still be nothing:
  // the first day's file appears at the next flush once events arrive.
  // So ask once more shortly after, rather than leaving `nothing` on
  // the row for up to a minute (round 42's gap 8).
  function historyChanged(next: HistorySettings) {
    history = next
    // The server just answered with this, so it is as fresh as anything
    // a poll could bring back -- stamping it here is what stops a poll
    // issued before the change from putting the old switch back (#1275).
    historyFetchedAt = Date.now()
    if (historyRetry) clearTimeout(historyRetry)
    historyRetry = setTimeout(refreshHistory, 6_000)
    // Turning history off or on, or deleting its files, adds or clears
    // the banner's "files still on disk" entry (#1354): ask again now
    // rather than leaving it until a reload.
    configProblemsState.refresh()
  }

  // routerBackupSwitchChanged folds the drop box's own switch (#1361)
  // straight into this tab's copy of the group -- the same "show the
  // write's own answer, don't wait for the next poll" rule
  // historyChanged keeps above -- and asks for the admin banner again,
  // since opening or closing adds or clears the live
  // router-backup-switch-changed entry the same way history's own
  // change does.
  function routerBackupSwitchChanged(next: RouterBackupSwitchState) {
    if (!routerBackups) return
    routerBackups = { ...routerBackups, port: next.open ? next.port : undefined }
    routerBackupsFetchedAt = Date.now()
    configProblemsState.refresh()
  }

  // routerBackupTransportChanged folds the "deliver by" save (#1494) in
  // and stamps it like routerBackupSwitchChanged, so a poll issued before
  // the save and answered after it is overtaken, not re-applied.
  function routerBackupTransportChanged(transport: BackupTransport) {
    if (!routerBackups) return
    routerBackups = { ...routerBackups, transport }
    routerBackupsFetchedAt = Date.now()
  }

  // The `state` row (round 43): the state store, beside the key.
  const stateStoreRow = $derived(stateRow(persistenceState.info))

  const epsText = $derived(appState.stats ? formatEps(appState.stats.eventsPerSecond) : null)

  // --- account: sessions (#677) ----------------------------------------
  // "this device" is a plain fact, not a fabricated device name: nothing
  // in internal/auth tracks a hostname or user-agent per session (see
  // auth.Session -- just ID/UserID/IssuedAt/ExpiresAt), so the row states
  // only what's real -- that this is one signed-in session among however
  // many -- rather than inventing a label like the mockup's "alex-desktop".
  let soSaving = $state(false)
  let soError = $state<string | null>(null)
  let soDone = $state(false)

  // #1202 U9: gauntlet re-checks the caller's own password (a rate
  // limited re-check) when the account has a local one. The row opens a
  // prompt for it, the same shape as the People ones below; an SSO-only
  // account has none to give and is not asked. The password is held only
  // while the prompt is open: emptied the moment it is read for the call,
  // and on every close.
  let soAsking = $state(false)
  let soPassword = $state('')
  let soField = $state<HTMLInputElement | undefined>(undefined)

  function openSignOutPrompt() {
    if (soSaving) return
    if (!authState.hasLocalPassword) {
      void doSignOutEverywhere()
      return
    }
    // One password prompt at a time: this replaces a People one.
    closeAdminPrompt()
    soAsking = true
    soPassword = ''
    soError = null
    soDone = false
  }

  function closeSignOutPrompt() {
    soAsking = false
    soPassword = ''
    soError = null
  }

  async function doSignOutEverywhere() {
    soError = null
    soDone = false
    let password: string | undefined
    if (authState.hasLocalPassword) {
      if (!soPassword) {
        soError = 'Enter your password to go on.'
        soField?.focus()
        return
      }
      // Read once and emptied at once: nothing below keeps it.
      password = soPassword
      soPassword = ''
    }
    soSaving = true
    let err: string | null
    try {
      err = await authState.signOutEverywhere(password)
    } catch (e) {
      // A thrown 401 is the session being gone (read as a shape, not
      // instanceof: ApiError is api.ts's, and the screen's tests stub that
      // module without it); anything else is a failure to show.
      const thrown = e as { status?: unknown; message?: unknown }
      err = typeof thrown?.message === 'string' && thrown.message ? thrown.message : 'could not sign out everywhere'
      if (thrown?.status === 401) authState.handleUnauthorized()
    }
    soSaving = false
    if (err) {
      soError = couldNot('sign out', 'everywhere', err)
      if (soAsking) {
        // The field was disabled while the call ran, which drops focus;
        // put the person back in it once it is enabled again.
        await tick()
        soField?.focus()
      }
      return
    }
    soAsking = false
    soDone = true
  }

  // --- your deck -----------------------------------------------------------
  const cards = $derived(deckOrderState.apply(deckCards(authState.isAdmin, authState.canEdit)))

  let dragKey = $state<string | null>(null)

  function onDrop(targetKey: string) {
    if (dragKey && dragKey !== targetKey) deckOrderState.move(dragKey, targetKey)
    dragKey = null
  }

  // Keyboard route to the same reorder: a card's handle moves it one
  // place left or right, mirroring what a drag does.
  function onCardKey(e: KeyboardEvent, key: string) {
    const order = cards.map((c) => c.key)
    const i = order.indexOf(key)
    if (e.key === 'ArrowLeft' && i > 0) {
      e.preventDefault()
      deckOrderState.move(key, order[i - 1])
    } else if (e.key === 'ArrowRight' && i < order.length - 1) {
      e.preventDefault()
      deckOrderState.move(order[i + 1], key)
    }
  }

  // --- detection -----------------------------------------------------------
  // Short chip names, mockup-cased: the `chip` field of lib/metricsSeries.ts's
  // FLAG_WORDING, the one wording record (#1519).
  const CHIP_LABELS: Record<FlagType, string> = Object.fromEntries(
    FLAG_TYPE_ORDER.map((t) => [t, FLAG_WORDING[t].chip]),
  ) as Record<FlagType, string>

  // Newly-raised episodes this hour, by type -- flagsState.timeSeries is
  // exactly that window (see fetchFlags' comment). Only types that fired
  // wear a chip; the rest fold into one quiet count.
  const fired = $derived.by(() => {
    const counts = new Map<FlagType, number>()
    for (const b of flagsState.timeSeries) {
      for (const [t, n] of Object.entries(b.byType)) {
        if (n) counts.set(t as FlagType, (counts.get(t as FlagType) ?? 0) + n)
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  })
  const quietTypes = $derived(Math.max(0, Object.keys(CHIP_LABELS).length - fired.length))

  const watchersRunning = $derived(detectorSettingsState.list.filter((d) => d.enabled).length)
  const watchersTotal = $derived(detectorSettingsState.list.length)

  // --- detection: port-scan window (#677) -----------------------------
  // The detector's own numeric tuning -- threshold/window -- read and
  // written through the exact same GET/PUT /api/definitions the bench
  // above uses for enabled/scope (see detectorSettingsState.updateParams).
  // Deliberately not a second source of truth: this is
  // detectorSettingsState.list's port_scan entry, same list the bench
  // renders from. Distinct from that entry's *scope* (which restricts
  // which hosts/ports it watches) -- this is the count/window it fires
  // at, carried through Definition.params.
  const portScan = $derived(detectorSettingsState.list.find((d) => d.name === 'port_scan'))
  const portScanSummary = $derived.by(() => {
    const p = portScan?.params
    if (!p || typeof p.threshold !== 'number' || typeof p.window !== 'string') return null
    return `${p.threshold} ports / ${Math.round(parseGoDurationSeconds(p.window))} s`
  })

  let psEditing = $state(false)
  let psThreshold = $state(1)
  let psWindowSeconds = $state(1)
  // The stored wire value and the seconds first shown, so a window the
  // operator did not change goes back exactly as stored (#1517).
  let psWindowWire = ''
  let psWindowShown = 1
  let psSaving = $state(false)
  let psError = $state<string | null>(null)

  function openPortScanEdit() {
    const p = portScan?.params
    if (!p || typeof p.threshold !== 'number' || typeof p.window !== 'string') return
    psThreshold = p.threshold
    psWindowWire = p.window
    psWindowShown = parseGoDurationSeconds(p.window)
    psWindowSeconds = psWindowShown
    psError = null
    psEditing = true
  }

  async function savePortScanWindow() {
    psSaving = true
    const err = await detectorSettingsState.updateParams('port_scan', {
      threshold: psThreshold,
      window: psWindowSeconds === psWindowShown ? psWindowWire : `${Number(psWindowSeconds)}s`,
    })
    psSaving = false
    psError = err ? couldNot('save', 'the port-scan window', err) : null
    if (!err) psEditing = false
  }

  // --- memory --------------------------------------------------------------
  // The buffer's own time series, folded into at most 24 ribbon slices,
  // each shaded by how much of the buffer that stretch holds.
  const memSlices = $derived.by(() => {
    const series = appState.stats?.timeSeries ?? []
    if (series.length === 0) return []
    const SLICES = Math.min(24, series.length)
    const per = Math.ceil(series.length / SLICES)
    const sums: number[] = []
    for (let i = 0; i < series.length; i += per) {
      let v = 0
      for (const b of series.slice(i, i + per)) {
        v += Object.values(b.byAction).reduce((a, n) => a + (n ?? 0), 0)
      }
      sums.push(v)
    }
    const max = Math.max(...sums, 1)
    return sums.map((v) => v / max)
  })

  // The bar's left end is how far back the buffer actually reaches --
  // stats.oldestHeld, the store's own oldest surviving event (#703) --
  // not the start of the one-hour time series the shading is drawn
  // from. Those two are the same only while the buffer holds less than
  // an hour; past that, the series start is always 59 minutes ago and
  // labelling it "the oldest event still held" told an operator with
  // nine hours of buffer that they had one. The shrink preview below
  // measures its cut along this axis, so it has to be the real one.
  const oldestHeldAt = $derived.by(() => {
    const iso = appState.stats?.oldestHeld
    if (!iso) return null
    const t = Date.parse(iso)
    return Number.isFinite(t) ? t : null
  })
  const oldestHeld = $derived(oldestHeldAt === null ? null : clockTime(oldestHeldAt))

  const retentionHours = $derived(
    appState.stats ? Math.max(1, Math.round(appState.stats.windowSeconds / 3600)) : null,
  )

  // --- memory: the buffer's size is a control (#796, round 39) ---------
  //
  // The track itself lives in MemoryControl.svelte, shared with the
  // setup wizard so the two copies of a control that spends the host's
  // memory cannot drift apart. What stays here is the half only this
  // page has: the hours bar, and the cut a shrink would make in it.
  const mem = $derived(appState.stats?.memory ?? null)
  let memoryProposal = $state<Proposal | null>(null)

  // The row reads the proposal while one is open and what is running
  // otherwise -- round 39's own `data-m` variants of this line, which
  // restate what the figure under the handle would buy. The ceiling
  // shown is the proposed one while a drag is in progress, but held
  // (#842) always reads the live count: dragging the slider changes what
  // the buffer is allowed to hold, not how much it holds right now.
  const memoryRow = $derived.by(() => {
    const stats = appState.stats
    if (!mem || !stats) return null
    return bufferRow(
      memoryProposal?.proposed ?? mem.maxMemory,
      mem.bytesPerEvent,
      stats.eventsPerSecond,
      stats.count,
    )
  })

  // Where the shrink's cut falls on the hours bar, in the bar's own
  // coordinates, or null when nothing would fall away. Placed along the
  // real reach (oldestHeldAt -> now), which is the axis the bar's own
  // end labels already claim.
  const memoryCut = $derived.by(() => {
    const cutAt = memoryProposal?.newOldest
    if (cutAt == null || oldestHeldAt === null) return null
    const span = appState.now - oldestHeldAt
    if (!(span > 0)) return null
    const fraction = Math.min(1, Math.max(0, (cutAt - oldestHeldAt) / span))
    return { x: TRACK_X0 + (TRACK_X1 - TRACK_X0) * fraction, at: clockTime(cutAt) }
  })

  // --- ingest --------------------------------------------------------------
  const routers = $derived.by(() => {
    const list = [...appState.devices].sort(
      (a, b) => new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime(),
    )
    return list.slice(0, 2)
  })

  // #995: the same counters ConnectionBanner.svelte turns into banners,
  // read here so the readout stays quiet (plain muted ink) while
  // healthy and only takes on the ratified severity colour once a
  // counter is actually above zero -- "the counters idling in the
  // Settings readout" the owner ratified as the family's healthy state.
  const ingestLoss = $derived(
    toIngestLossInputs(
      appState.stats?.syslog ?? {
        rejected: 0,
        rejectedConfigured: 0,
        rejectedConfiguredHosts: [],
        dropped: 0,
        oversized: 0,
        oversizedHost: '',
      },
      appState.wsDropped,
    ),
  )

  // #1205: sustained oversized runs from a *declared* router almost
  // always mean its logging action still lacks
  // remote-log-format=syslog -- every wizard before 2026-09-12 omitted
  // it. The detection itself is server-side (internal/syslog's
  // oversizedIsSetupDrift): this just reads the one flag it sets.
  const oversizedSetupDriftHost = $derived.by(() => {
    const oversized = appState.stats?.syslog?.loss?.oversized
    return oversized?.setupDrift ? oversized.host : undefined
  })
  // #1234: the same shape as the line above, for the other router-side
  // fault an upgraded install carries -- the wizard's logging block
  // pasted more than once, so every line arrives two or three times
  // over. Detection is server-side too (internal/syslog/duplicate.go);
  // the wording lives in lib/ingestDuplicates.
  const ingestDuplicates = $derived(duplicateDrift(appState.stats?.syslog))

  const ROUTEROS_SETUP_DOCS_URL =
    'https://github.com/tomlawesome/mikroview/blob/main/docs/routeros-setup.md'

  function quietFor(lastSeen: string): string | null {
    const days = wholeDaysSince(lastSeen, Date.now())
    return days >= 1 ? `quiet ${days} d — quiet is a fact, not a fault` : null
  }

  // --- keys (#767, round 32) -------------------------------------------
  // "Which machines may speak", moved from the retired EngineRoomDoors
  // door into the ingest group's own row grammar -- the reveal, the
  // mint form and revoke's arm-then-confirm all follow
  // docs/design/concepts/round-32/settings-doors.html's #keys verbatim.
  let knownDevices = $state<Device[]>([])
  let showMintKey = $state(false)
  let newKeyName = $state('')
  let newKeyKind = $state<'api' | 'ingest'>('api')
  let newKeyDevice = $state('')
  // #1202: a token outlives the session that minted it, so every mint
  // re-asks for the admin's own password.
  let newKeyPassword = $state('')
  let keyError = $state<string | null>(null)
  let minting = $state(false)
  let keyCopied = $state(false)
  let routerCopied = $state(false)
  let armedRevoke = $state<string | null>(null)

  function selectKeyKind(kind: 'api' | 'ingest') {
    newKeyKind = kind
    if (kind === 'ingest' && !newKeyDevice) newKeyDevice = knownDevices[0]?.id ?? ''
  }

  function openMintKey() {
    showMintKey = true
    keyError = null
  }

  function cancelMintKey() {
    showMintKey = false
    newKeyName = ''
    newKeyKind = 'api'
    newKeyDevice = ''
    newKeyPassword = ''
    keyError = null
  }

  async function submitMintKey() {
    keyError = null
    if (newKeyKind === 'ingest' && !newKeyDevice) {
      keyError = 'An ingest token needs a device — pick the router it speaks for.'
      return
    }
    if (!newKeyPassword) {
      keyError = 'Enter your password to mint a key.'
      return
    }
    minting = true
    keyCopied = false
    routerCopied = false
    const err = await tokensState.create(
      newKeyName.trim(),
      newKeyKind,
      newKeyKind === 'ingest' ? newKeyDevice : undefined,
      newKeyPassword,
    )
    minting = false
    if (err) {
      newKeyPassword = ''
      keyError = couldNot('mint', 'this key', err)
      return
    }
    cancelMintKey()
  }

  async function copyKeyValue(value: string) {
    // The value stays selectable in the reveal regardless.
    if (await copyToClipboard(value)) keyCopied = true
  }

  // copyRouterLines hands back the same push script the setup wizard
  // would -- POST /api/setup/commands' steps.push.commands (#436 moved
  // the RouterOS syntax itself server-side), keyed to wizardState.address
  // (#1213 -- the operator's own answer to "what address can your router
  // reach mikroview on?", not this tab's own URL) and status.pushKinds --
  // with the freshly-minted key already embedded, so rotating an ingest
  // key never sends the operator back through setup for a line-by-line
  // diff.
  async function copyRouterLines(value: string) {
    if (!status) return
    const result = await fetchSetupCommands({
      address: wizardState.address,
      syslogPort: status.instance.syslogPort,
      token: value,
      kinds: status.pushKinds,
    })
    if (typeof result === 'string') {
      // The keys panel's own error slot (v0.6.0 audit Lows, R9): this
      // button lives in that panel, and a refused fetch here used to
      // leave the operator clicking "copy for RouterOS" with nothing on
      // screen saying why nothing was copied.
      keyError = couldNot('copy', 'the router commands', result)
      return
    }
    // Nothing else to fall back to -- the value itself stays copyable.
    if (await copyToClipboard(result.steps.push.commands)) routerCopied = true
  }

  function onRevokeClick(e: MouseEvent, id: string) {
    e.stopPropagation()
    if (armedRevoke === id) {
      armedRevoke = null
      revokeKey(id)
      return
    }
    // One armed verb at a time, as in the mockup: arming this disarms
    // whatever else was armed, key or person.
    disarmAll()
    closeAdminPrompt()
    armedRevoke = id
  }

  async function revokeKey(id: string) {
    const err = await tokensState.revoke(id)
    if (err) keyError = couldNot('revoke', 'this key', err)
  }

  // --- people (#767, round 32) -------------------------------------------
  // "Who may look in", moved from the retired EngineRoomDoors door into
  // the account group's own row grammar. Admin-only end to end -- GET
  // /api/auth/users is gated, so the group is absent, not empty, for
  // anyone else.
  let showAddPerson = $state(false)
  let newPersonName = $state('')
  let newPersonPass = $state('')
  let newPersonRole = $state<'user' | 'viewer'>('user')
  let personError = $state<string | null>(null)
  let addingPerson = $state(false)
  // #1202 U8: gauntlet re-checks the calling admin's own password (a rate
  // limited re-check) on the actions on another account -- remove,
  // reset password, clear authenticator app, clear passkeys, allow next
  // sign-in -- and MikroView does for unlock (#1445). Each opens
  // one prompt under the person's row (one at a time) asking for it, the
  // same shape as the mint-a-key form. The password is held only while the
  // prompt is open: emptied the moment it is read for the call, and on
  // every close.
  type AdminAction = { kind: 'remove' | 'reset' | 'factor' | 'passkeys' | 'unlock' | 'allow'; id: string }
  let adminAction = $state<AdminAction | null>(null)
  let adminPassword = $state('')
  let adminError = $state<string | null>(null)
  let adminBusy = $state(false)
  const adminVerb: Record<AdminAction['kind'], [string, string]> = {
    remove: ['remove', 'this person'],
    reset: ['reset', 'their password'],
    factor: ['clear', 'their authenticator app'],
    passkeys: ['clear', 'their passkeys'],
    unlock: ['unlock', 'this account'],
    allow: ['allow', 'their next sign-in'],
  }
  // #1445, #1446: what an unlock or an allowance just did, said under the
  // row until another prompt opens; an allowance also until it runs out.
  type PersonDone = { id: string; did: 'unlocked' | 'allowed'; text: string; until?: string }
  let personDone = $state<PersonDone | null>(null)

  function unlockedLine(id: string): PersonDone | null {
    const user = usersState.list.find((u) => u.id === id)
    if (!user) return null
    const has = signsInWith(user)
    return {
      id,
      did: 'unlocked',
      text: user.heldSignIn
        ? 'the held sign-in still has to be allowed'
        : `${user.username} can sign in now${has ? `, with the ${has} they already have` : ''}`,
    }
  }

  const allowedLine = (id: string, { username, allowedUntil }: AllowedSignIn): PersonDone => ({
    id,
    did: 'allowed',
    text: `${username}'s next sign-in goes through from any browser or place until ${formatHM(allowedUntil)}, once; they sign in again themselves. After that, a new browser or country is held again.`,
    until: allowedUntil,
  })
  let adminField = $state<HTMLInputElement | undefined>(undefined)
  // The issued code, held only for as long as the dialog showing it is
  // open. Cleared on close: this is the one place it exists in clear,
  // and it has no second use.
  let issuedReset = $state<PasswordResetCode | null>(null)

  // Your own row leads the list, then everyone else's, matching the
  // drawing's "your account, then everyone else's" -- the server has no
  // opinion on the order.
  const people = $derived.by(() => {
    const mine = usersState.list.filter((u) => u.username === authState.username)
    const rest = usersState.list.filter((u) => u.username !== authState.username)
    return [...mine, ...rest]
  })

  function openAddPerson() {
    showAddPerson = true
    personError = null
  }

  function cancelAddPerson() {
    showAddPerson = false
    newPersonName = ''
    newPersonPass = ''
    newPersonRole = 'user'
    personError = null
  }

  async function submitAddPerson() {
    personError = null
    addingPerson = true
    const err = await usersState.create(newPersonName.trim(), newPersonPass, newPersonRole)
    addingPerson = false
    if (err) {
      personError = couldNot('add', 'this person', err)
      return
    }
    cancelAddPerson()
  }

  function openAdminPrompt(e: MouseEvent, kind: AdminAction['kind'], id: string) {
    e.stopPropagation()
    if (adminBusy) return
    // One verb at a time, as in the mockup: this disarms an armed revoke
    // and replaces any other prompt, which forgets its password.
    disarmAll()
    closeSignOutPrompt()
    personDone = null
    adminAction = { kind, id }
    adminPassword = ''
    adminError = null
  }

  // #1202 U15: opening the prompt puts the cursor in its field. An effect,
  // not code after the click, because the field exists only once the
  // prompt has rendered; it runs again only when the prompt moves to
  // another row (a new field).
  $effect(() => {
    if (adminAction && adminField) adminField.focus()
  })

  function closeAdminPrompt() {
    adminAction = null
    personDone = null
    adminPassword = ''
    adminError = null
  }

  async function submitAdminAction() {
    const action = adminAction
    if (!action || adminBusy) return
    adminError = null
    if (!adminPassword) {
      adminError = 'Enter your password to go on.'
      adminField?.focus()
      return
    }
    // Read once and emptied at once: nothing below keeps it.
    const password = adminPassword
    adminPassword = ''
    personError = null
    adminBusy = true
    // The state methods that refresh the list on success can themselves
    // throw (a dropped connection, say) after the server has already done
    // the work -- hence the catch, and the finally that keeps the prompt
    // from being stuck busy. A thrown 401 is the session being gone.
    let refusal: string | null = null
    let done: PersonDone | null = null
    try {
      if (action.kind === 'unlock') {
        refusal = await usersState.unlock(action.id, password)
        if (!refusal) done = unlockedLine(action.id)
      } else if (action.kind === 'allow') {
        const result = await usersState.allowNextSignIn(action.id, password)
        if (typeof result === 'string') refusal = result
        else done = allowedLine(action.id, result)
      } else if (action.kind === 'remove') {
        refusal = await usersState.remove(action.id, password)
      } else if (action.kind === 'reset') {
        const result = await usersState.resetPassword(action.id, password)
        if (typeof result === 'string') refusal = result
        else issuedReset = result
      } else if (action.kind === 'factor') {
        refusal = await usersState.clearFactor(action.id, password)
      } else {
        refusal = await usersState.clearPasskeys(action.id, password)
      }
    } catch (err) {
      // (Read as a shape, not instanceof: ApiError is api.ts's, and the
      // screen's tests stub that module without it.)
      const thrown = err as { status?: unknown; message?: unknown }
      if (thrown?.status === 401) {
        refusal = typeof thrown.message === 'string' && thrown.message ? thrown.message : 'your session has expired — sign in again'
        authState.handleUnauthorized()
      } else {
        // Done server-side; only the list refresh failed.
        const did = { unlock: 'Unlocked it', allow: 'Allowed it', factor: 'Turned it off', passkeys: 'Removed them', remove: 'Removed them' }
        personError =
          action.kind === 'reset'
            ? 'Reset it, but could not refresh the list. Reload, then reset again for a new code.'
            : `${did[action.kind]}, but could not refresh the list. Reload to see the change.`
        closeAdminPrompt()
        return
      }
    } finally {
      adminBusy = false
    }
    if (refusal) {
      // #1202 U12: a delete the server did carry out (usersState.remove
      // refreshed the list, so the row is gone) but whose tokens could not
      // be revoked. The prompt lived under that row, so the words go where
      // the page says what happened to people, and the prompt closes.
      if (action.kind === 'remove' && !usersState.list.some((u) => u.id === action.id)) {
        personError = refusal
        closeAdminPrompt()
        return
      }
      adminError = couldNot(adminVerb[action.kind][0], adminVerb[action.kind][1], refusal)
      adminField?.focus()
      return
    }
    closeAdminPrompt()
    personDone = done
  }

  // Round 28's arm-then-confirm gesture (Docket.svelte's clear-all
  // bubble is the other example): a click anywhere that isn't the armed
  // button itself disarms it, so an armed revoke can't be triggered by a
  // stray click elsewhere on the page. (The people verbs no longer arm:
  // they open the password prompt above, which a stray click leaves be.)
  function disarmAll() {
    armedRevoke = null
  }
</script>

<svelte:window onclick={disarmAll} />

{#snippet ingestSection()}
      <div class="stsection wide" id="engineroom-ingest">
        <h3>ingest</h3>
        <div class="wleft">
          <!-- 560 wide, not 520: the two door labels start at x=396 and the
               longest of them ("10 events/s arriving now" at 9.5px mono) runs
               past 520, so it was clipped mid-word (#1142). -->
          <svg
            class="stpath"
            viewBox="0 0 560 92"
            role="img"
            aria-label="Routers push their logs one way into MikroView's listening port; nothing travels back"
          >
            {#if routers[0]}
              <circle cx="52" cy="30" r="10" fill="none" stroke="var(--accent)" stroke-width="1.4" />
              <circle cx="52" cy="30" r="2" fill="var(--accent)" />
              <text x="52" y="54" text-anchor="middle" class="sp-n">{routers[0].name}</text>
              <path d="M66 30 C 180 30, 260 38, 340 42" fill="none" stroke="var(--border)" stroke-width="1.4" />
            {/if}
            {#if routers[1]}
              <circle cx="52" cy="74" r="6" fill="none" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.7" />
              <text x="66" y="78" class="sp-n" opacity="0.7">
                {routers[1].name}{quietFor(routers[1].lastSeen) ? ` · ${quietFor(routers[1].lastSeen)}` : ''}
              </text>
              <path
                d="M60 70 C 180 64, 260 54, 340 48"
                fill="none"
                stroke="var(--border)"
                stroke-width="1.2"
                opacity="0.6"
              />
            {/if}
            <path d="M334 37 L 345 44 L 333 50" fill="none" stroke="var(--fg-dim)" stroke-width="1.3" />
            {#if routers[0] && appState.stats && appState.stats.eventsPerSecond > 0}
              <!-- The arriving pulse travels the live router's line only
                   (rounds 25: honesty in motion) -- a quiet router gets
                   none. Hidden entirely under prefers-reduced-motion. -->
              <circle class="sp-pulse" r="2.4" fill="var(--accent)" />
            {/if}
            <circle cx="372" cy="45" r="15" fill="none" stroke="var(--accent)" stroke-width="1.5" />
            <circle cx="372" cy="45" r="4" fill="var(--accept)" />
            {#if status}
              <text x="396" y="41" class="sp-k">
                {listenPort(status.instance.syslogPort)}{status.instance.tlsEnabled ? ' · TLS' : ''} · listening
              </text>
            {/if}
            {#if epsText}
              <text x="396" y="57" class="sp-n">{epsText} events/s arriving now</text>
            {/if}
          </svg>
          <p class="oghint">the logs travel one way — MikroView never connects to your router</p>
        </div>
        <div class="wrows">
          {#if status}
            <div class="orow">
              <span>syslog listener</span>
              <span class="ov">
                {listenPort(status.instance.syslogPort)}{status.instance.tlsEnabled ? ' · TLS' : ''} ·
                <span class="yaml">set in config.yaml; the page shows what is, the file decides</span>
              </span>
            </div>
          {/if}
          <div class="orow">
            <span>who may speak</span>
            <span class="ov">holders of an ingest token — the keys group below</span>
          </div>
          {#if geoipState.enabled === false}
            <!-- #1198: matches the country filter's own disabled row --
                 same fact, same wording, so a reader who has seen one
                 recognises the other. Only shown when off: a database
                 that is working needs no line here. -->
            <div class="orow">
              <span>geoip</span>
              <span class="ov"
                >no GeoIP database — <a href={GEOIP_DOCS_URL} target="_blank" rel="noopener noreferrer">see docs ▸</a
                ></span
              >
            </div>
          {/if}
          {#if appState.stats?.syslog}
            {@const syslog = appState.stats.syslog}
            <div class="orow">
              <span>syslog slots</span>
              <span class="ov">{syslog.inUse} of {syslog.capacity} in use</span>
            </div>
            <div class="orow sub">
              <span>lost after receipt</span>
              <span class="ov" class:ink-critical={ingestLoss.dropped > 0}>
                {ingestLoss.dropped.toLocaleString()} since restart
              </span>
            </div>
            <div class="orow sub">
              <span>declared routers refused</span>
              <span class="ov" class:ink-warn={ingestLoss.rejectedConfigured > 0}>
                {ingestLoss.rejectedConfigured.toLocaleString()}{ingestLoss.rejectedConfiguredHosts[0]
                  ? ` · ${ingestLoss.rejectedConfiguredHosts[0]}`
                  : ''}
              </span>
            </div>
            <div class="orow sub">
              <span>undeclared refused</span>
              <span class="ov" class:ink-caution={ingestLoss.rejectedUndeclared > 0}>
                {ingestLoss.rejectedUndeclared.toLocaleString()}
              </span>
            </div>
            <div class="orow sub">
              <span>oversized truncated</span>
              <span class="ov" class:ink-caution={ingestLoss.oversized > 0}>
                {ingestLoss.oversized.toLocaleString()}{ingestLoss.oversizedHost
                  ? ` · from ${ingestLoss.oversizedHost}`
                  : ''}
              </span>
            </div>
            {#if oversizedSetupDriftHost}
              <div class="orow sub">
                <span>router setup out of date</span>
                <span class="ov ink-caution">
                  {oversizedSetupDriftHost} is likely missing <code>remote-log-format=syslog</code> — see
                  <a href={ROUTEROS_SETUP_DOCS_URL} target="_blank" rel="noopener noreferrer">RouterOS setup</a>
                </span>
              </div>
            {/if}
            {#if ingestDuplicates}
              <div class="orow sub">
                <span>duplicate logging rules</span>
                <span class="ov ink-caution">
                  {duplicateDriftMessage(ingestDuplicates)} — run
                  <code>{duplicateCleanupCommand}</code> on it, then paste the wizard's step 1 block again
                </span>
              </div>
            {/if}
            <div class="orow sub">
              <span>not shown in this tab</span>
              <span class="ov" class:ink-info={ingestLoss.wsDropped > 0}>
                {ingestLoss.wsDropped.toLocaleString()}
              </span>
            </div>
          {/if}
          {#if appState.stats?.engine}
            {@const engine = appState.stats.engine}
            <!-- #1109: checking reads events straight out of the buffer
                 in order, so being behind is late, not lost -- the first
                 row says which of the two it is in those words, and the
                 second appears only when something really was missed.
                 Outside the syslog block above because these are facts
                 about checking, not about the listener. -->
            <div class="orow sub">
              <span>Checking:</span>
              <span class="ov">
                {engine.behind === 0
                  ? 'caught up'
                  : `${engine.behind.toLocaleString()} ${engine.behind === 1 ? 'event' : 'events'} behind (${Math.round(engine.behindSeconds)} s)`}
              </span>
            </div>
            {#if engine.outrun > 0}
              <div class="orow sub">
                <span>Outrun:</span>
                <span class="ov ink-warn">{engine.outrun.toLocaleString()}</span>
              </div>
            {/if}
          {/if}
        </div>
      </div>
{/snippet}

{#snippet themeSection(choiceOnly = false)}
      <div class="stsection" id="engineroom-theme" bind:this={themeEl}>
        <h3>theme</h3>
        <ThemeSettings card={!choiceOnly} />
      </div>
{/snippet}

<div class="page scrollbar">
  <!-- No page heading (#697/#700), which took the READ-ONLY chip off
       this page with it: the chip lived in the header, and round 30
       drew no replacement anywhere. That left #548's grammar --
       read-only declared once, in words, never by disabling every
       control -- with nowhere to be said, recorded here as a gap.
       Rounds 37-38 close it (#804): the sentence is now on the account
       chip, "anna (viewer) · read-only" (AccountMenu.svelte), which is
       the one place every screen already says who you are, so it is
       said once for the whole app rather than once per page. Nothing is
       owed here. keys and people stay gated on isAdmin either way. -->

  <div class="setlay">
    <!-- #1727 round 2: under Glass the deck is a section pane like the
         others (.stsection), its title styled as theirs -->
    <div class="og deckcol" class:stsection={paneColumns}>
      <h3>your deck</h3>
      <div class="stshelf">
        {#each cards as card, i (card.key)}
          <span
            class="stcard"
            class:first={i === 0}
            class:dragging={dragKey === card.key}
            draggable="true"
            role="button"
            tabindex="0"
            aria-label="{card.name}, position {i + 1} of {cards.length} — arrow keys reorder"
            ondragstart={() => (dragKey = card.key)}
            ondragend={() => (dragKey = null)}
            ondragover={(e) => e.preventDefault()}
            ondrop={() => onDrop(card.key)}
            onkeydown={(e) => onCardKey(e, card.key)}
          >
            <i aria-hidden="true">⠿</i>
            {#if card.key === 'fall'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <line x1="16" y1="6" x2="16" y2="22" stroke="var(--fall-accept)" stroke-width="2" opacity="0.55" />
                <line x1="30" y1="12" x2="30" y2="24" stroke="var(--fall-drop)" stroke-width="2" opacity="0.4" />
                <line x1="44" y1="4" x2="44" y2="16" stroke="var(--fall-accept)" stroke-width="2" opacity="0.3" />
                <line x1="58" y1="10" x2="58" y2="28" stroke="var(--fall-accept)" stroke-width="2" opacity="0.5" />
                <line x1="8" y1="34" x2="68" y2="34" stroke="var(--now)" stroke-width="1.4" opacity="0.6" />
              </svg>
            {:else if card.key === 'topography'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <circle cx="38" cy="10" r="5" fill="none" stroke="var(--accent)" stroke-width="1.3" />
                <circle cx="38" cy="10" r="1.4" fill="var(--accent)" />
                <path d="M35 14 C 26 22, 20 24, 16 30" fill="none" stroke="var(--lane-lan)" stroke-width="1.3" />
                <path d="M38 15 V 30" fill="none" stroke="var(--lane-srv)" stroke-width="1.3" />
                <path d="M41 14 C 50 22, 56 24, 60 30" fill="none" stroke="var(--lane-iot)" stroke-width="1.3" />
                <circle cx="16" cy="32" r="2.6" fill="var(--lane-lan)" />
                <circle cx="38" cy="32" r="2.6" fill="var(--lane-srv)" />
                <circle cx="60" cy="32" r="2.6" fill="var(--lane-iot)" />
              </svg>
            {:else if card.key === 'metrics'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <polyline
                  points="6,26 16,22 24,28 32,12 40,24 48,18 56,27 70,20"
                  fill="none"
                  stroke="var(--accent)"
                  stroke-width="1.4"
                  opacity="0.8"
                />
                <line x1="6" y1="33" x2="70" y2="33" stroke="var(--border)" stroke-width="1" />
              </svg>
            {:else if card.key === 'live'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <line x1="8" y1="9" x2="68" y2="9" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.7" />
                <line x1="8" y1="17" x2="56" y2="17" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.5" />
                <line x1="8" y1="25" x2="64" y2="25" stroke="var(--alarm)" stroke-width="1.2" opacity="0.6" />
                <line x1="8" y1="33" x2="50" y2="33" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.4" />
              </svg>
            {:else if card.key === 'docket'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <rect x="8" y="6" width="3" height="8" fill="var(--flag-hostile)" />
                <line x1="16" y1="10" x2="66" y2="10" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.6" />
                <rect x="8" y="18" width="3" height="8" fill="var(--flag-scan)" />
                <line x1="16" y1="22" x2="58" y2="22" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.5" />
                <rect x="8" y="30" width="3" height="8" fill="var(--marked)" />
                <line x1="16" y1="34" x2="62" y2="34" stroke="var(--fg-dim)" stroke-width="1.2" opacity="0.5" />
              </svg>
            {:else if card.key === 'entities'}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <circle cx="14" cy="10" r="3.4" fill="none" stroke="var(--accent)" stroke-width="1.2" />
                <circle cx="14" cy="10" r="1" fill="var(--accent)" />
                <line x1="24" y1="10" x2="66" y2="10" stroke="var(--border)" stroke-width="1" />
                <circle cx="14" cy="22" r="2.4" fill="var(--lane-lan)" />
                <line x1="24" y1="22" x2="58" y2="22" stroke="var(--border)" stroke-width="1" />
                <circle cx="14" cy="33" r="2.4" fill="var(--lane-iot)" />
                <line x1="24" y1="33" x2="62" y2="33" stroke="var(--border)" stroke-width="1" />
              </svg>
            {:else}
              <svg viewBox="0 0 76 40" aria-hidden="true">
                <line x1="10" y1="10" x2="66" y2="10" stroke="var(--border)" stroke-width="1.2" />
                <circle cx="46" cy="10" r="3" fill="var(--accent)" />
                <line x1="10" y1="21" x2="66" y2="21" stroke="var(--border)" stroke-width="1.2" />
                <circle cx="24" cy="21" r="3" fill="var(--fg-dim)" />
                <line x1="10" y1="32" x2="66" y2="32" stroke="var(--border)" stroke-width="1.2" />
                <circle cx="56" cy="32" r="3" fill="var(--fg-dim)" />
              </svg>
            {/if}
            <span class="nm">{card.name}</span>
            {#if card.key === 'fall' && epsText}
              <span class="lv">{epsText} events/s now</span>
            {:else if card.key === 'docket'}
              <!-- #1156: the same two counts the scene bar is already
                   carrying two inches above this card, so the flag
                   count is the bar's alone now -- printing "⚑ 67" here
                   as well said the same thing twice on one screen. The
                   watch count is the bar's own reading too:
                   `heldCount`, watchers enabled and not ring-broken,
                   partitioned against `brokenCount` beside it. It used
                   to be `entries.length`, which counted the broken and
                   the switched-off ones as well and so read one or two
                   higher than the eye in the bar. -->
              <span class="lv">
                {#if isAdmin && (watchlistState.heldCount > 0 || watchlistState.brokenCount > 0)}
                  <b class="wct">◉ {watchlistState.heldCount}</b>
                  {#if watchlistState.brokenCount > 0}<b class="ct">○{watchlistState.brokenCount}</b>{/if}
                {/if}
              </span>
            {/if}
            {#if i === 0}<b class="lands">SIGN-IN LANDS HERE</b>{/if}
          </span>
        {/each}
      </div>
    </div>

    <div class="og stgrid">
      {#if paneColumns}
        <div class="gset">
          <div class="gcol" bind:this={sideCol}>
            {@render ingestSection()}
          </div>
          <ThemeSettings choice={false} />
        </div>
      {/if}
      <!-- id: where the ingest-loss banners' `details` link lands
           (#1001). The name is registered in lib/sectionLink.ts's
           SECTION_TARGETS as 'engineroom/ingest'; change one and the
           other stops working. -->
      {#if !paneColumns}{@render ingestSection()}{/if}

      <!-- #1218: the settings this version understands that the running
           config.yaml does not set, as YAML ready to paste. Mounted
           straight after ingest rather than further down because an
           operator who has just upgraded is the reader it exists for,
           and admin-only because it names configuration. It renders its
           own reassuring line when there is nothing new, so the group
           itself is always here and Settings' order never depends on
           what the config happens to be missing. -->
      {#if isAdmin}
        <div class="stsection" id="engineroom-new-settings">
          <h3>new settings</h3>
          <ConfigUpgrade />
        </div>
      {/if}

      <!-- #1347: the running config file and the door into the config
           editor, beside the settings it names. Admin-only, like the
           group above: every route behind it is. -->
      {#if isAdmin}
        <div class="stsection wide" id="engineroom-config">
          <h3>config</h3>
          <ConfigCard />
        </div>
      {/if}

      <!-- #1486, settings round 11 (BD): which networks count as inside.
           Not admin-gated: every read behind it is viewer-level. Only its
           line about editing the file follows isAdmin. -->
      <div class="stsection wide" id="engineroom-networks">
        <h3>inside and outside</h3>
        <HomeNetworks {isAdmin} />
      </div>

      {#if isAdmin}
        <div class="stsection" id="keys">
          <h3>keys</h3>
          <p class="oghint">
            which machines may speak — an ingest token lets one router push its state; a read-only key lets a reader
            ask
          </p>

          {#if tokensState.justCreated}
            {@const jc = tokensState.justCreated}
            <div class="reveal">
              <div class="rk">
                <span class="pn">{jc.name}</span>
                <span class="pr" class:ingest={jc.kind === 'ingest'}>
                  {jc.kind === 'ingest' ? `ingest · speaks for ${jc.device}` : 'read-only'}
                </span>
                <code>{jc.value}</code>
                <button type="button" class="olink" onclick={() => copyKeyValue(jc.value ?? '')}>
                  {keyCopied ? 'copied' : 'copy'}
                </button>
                <button type="button" class="olink quiet" onclick={() => tokensState.clearJustCreated()}>
                  done
                </button>
              </div>
              <div class="rnote">shown once — MikroView keeps only its fingerprint, so copy it now</div>
              {#if jc.kind === 'ingest'}
                <div class="rnote">
                  the router lines, with this key already in them:
                  <button type="button" class="olink" onclick={() => copyRouterLines(jc.value ?? '')}>
                    {routerCopied ? 'copied for RouterOS' : 'copy for RouterOS'}
                  </button>
                </div>
              {/if}
            </div>
          {/if}

          {#each tokensState.list.filter((t) => t.id !== tokensState.justCreated?.id) as tok (tok.id)}
            <div class="prow">
              <span class="pn">{tok.name}</span>
              <span class="pr" class:ingest={tok.kind === 'ingest'}>
                {tok.kind === 'ingest' ? `ingest · speaks for ${tok.device}` : 'read-only'}
              </span>
              <!-- #1194: the mint time, so two keys the wizard left with
                   the same name and the same "never spoke — yet" can be
                   told apart and the older one revoked with confidence.
                   Relative, the voice this row already speaks in, with
                   the exact stamp on hover for two minted in the same
                   minute. -->
              <span class="pf">
                <span title={new Date(tok.createdAt).toLocaleString()}
                  >minted {formatRelative(tok.createdAt, appState.now)}</span
                >
                ·
                {tok.lastUsedAt ? `spoke ${formatRelative(tok.lastUsedAt, appState.now)}` : 'never spoke — yet'}
                <!-- #1202: gauntlet gives a read-only key a one-year life;
                     an ingest token never expires, so it carries no date.
                     A date already past reads "expired": the key no longer
                     works, and revoke tidies it away. -->
                {#if tok.expiresAt}
                  ·
                  <span title={new Date(tok.expiresAt).toLocaleString()}
                    >{new Date(tok.expiresAt).getTime() <= appState.now ? 'expired' : 'expires'} {new Date(tok.expiresAt).toLocaleDateString()}</span
                  >
                {/if}
              </span>
              <button
                type="button"
                class="olink quiet revoke"
                class:armed={armedRevoke === tok.id}
                onclick={(e) => onRevokeClick(e, tok.id)}
              >
                {armedRevoke === tok.id ? 'confirm — it stops speaking now' : 'revoke'}
              </button>
            </div>
          {/each}

          {#if keyError}<FailureLine text={keyError} />{/if}

          {#if showMintKey}
            <div class="pform wf">
              <input
                type="text"
                placeholder="name it — birdcage, grafana, the-laptop"
                aria-label="key name"
                bind:value={newKeyName}
              />
              <span class="seg" role="group" aria-label="Key kind">
                <button type="button" class:on={newKeyKind === 'api'} onclick={() => selectKeyKind('api')}>
                  read-only
                </button>
                <button type="button" class:on={newKeyKind === 'ingest'} onclick={() => selectKeyKind('ingest')}>
                  ingest
                </button>
              </span>
              {#if newKeyKind === 'ingest'}
                <span class="lab">for</span>
                {#if knownDevices.length > 0}
                  <span class="seg" role="group" aria-label="which router">
                    {#each knownDevices as d (d.id)}
                      <button
                        type="button"
                        data-device-id={d.id}
                        class:on={newKeyDevice === d.id}
                        onclick={() => (newKeyDevice = d.id)}
                      >
                        {d.name && d.name !== d.id ? d.name : d.id}
                      </button>
                    {/each}
                  </span>
                {:else}
                  <span class="lab">no devices known yet — one appears here once it sends syslog</span>
                {/if}
              {/if}
              <input
                type="password"
                placeholder="your password"
                aria-label="your password"
                autocomplete="current-password"
                bind:value={newKeyPassword}
              />
              <span class="acts dwr-acts">
                <button type="button" class="quiet" onclick={cancelMintKey}>cancel</button>
                <button type="button" disabled={minting} onclick={submitMintKey}>
                  {minting ? 'minting…' : 'mint it'}
                </button>
              </span>
            </div>
          {:else}
            <div class="ogfoot"><button type="button" class="olink" onclick={openMintKey}>+ mint a key</button></div>
          {/if}
        </div>
      {/if}

      <div class="stsection wide">
        <h3>detection</h3>
        <div class="wleft">
          <div class="stflags">
            {#each fired as [type, n] (type)}
              <span class="stf" style="color: {familyOf(type).ink}">
                {familyOf(type).mark} {CHIP_LABELS[type] ?? labelFor(type)} · {n}
              </span>
            {/each}
            {#if quietTypes > 0}
              <span class="stf dim">
                {fired.length > 0 ? `+ ${quietTypes} more · quiet this hour` : 'all quiet this hour'}
              </span>
            {/if}
          </div>
        </div>
        <div class="wrows">
          <div class="orow">
            <span>detectors</span>
            <span class="ov">
              {watchersRunning} of {watchersTotal} on ·
              <button class="olink" onclick={() => (benchOpen = !benchOpen)}>
                {benchOpen ? 'close the bench' : 'tune…'}
              </button>
            </span>
          </div>
          {#if benchOpen}
            <div class="bench">
              <EngineRoomWatchers {canEdit} />
            </div>
          {/if}
          {#if portScan}
            <div class="orow">
              <span>port-scan window</span>
              <span class="ov">
                {#if psEditing}
                  <span class="pswform">
                    <input
                      type="number"
                      min="1"
                      step="1"
                      class="psn"
                      aria-label="distinct ports"
                      disabled={psSaving}
                      bind:value={psThreshold}
                    /> ports /
                    <input
                      type="number"
                      min="1"
                      step="any"
                      class="psn"
                      aria-label="window in seconds"
                      disabled={psSaving}
                      bind:value={psWindowSeconds}
                    /> s
                    <button class="olink" disabled={psSaving} onclick={savePortScanWindow}>
                      {psSaving ? 'saving…' : 'save'}
                    </button>
                    <button class="olink" disabled={psSaving} onclick={() => (psEditing = false)}>cancel</button>
                  </span>
                {:else if canEdit && portScanSummary}
                  <button class="pswknob" onclick={openPortScanEdit}>{portScanSummary}</button>
                {:else}
                  {portScanSummary ?? '—'}
                {/if}
              </span>
            </div>
            {#if psError}
              <FailureLine text={psError} />
            {/if}
          {/if}
        </div>
      </div>

      <!-- Round 39's memory group (#796): the hours bar is what is held,
           the track under it is what is allowed, and dragging the track
           only proposes -- see docs/design/concepts/round-39/the-whole.html,
           `#set`, and its README's `#set.mgrow`/`#set.mshrink` states,
           which are the mgrow/mshrink classes on this section. -->
      <div
        id="memg"
        class="stsection wide"
        class:mgrow={memoryProposal?.kind === 'grow'}
        class:mshrink={memoryProposal?.kind === 'shrink'}
      >
        <h3>memory</h3>
        <div class="wleft">
          {#if memSlices.length > 0}
            <svg
              class="stmem"
              viewBox="0 0 520 58"
              role="img"
              aria-label="The event buffer, hour by hour; darker stretches held more, the oldest falls away as the newest arrives"
            >
              <rect x="8" y="20" width="500" height="10" rx="5" fill="var(--bg-hover)" />
              {#each memSlices as v, i (i)}
                <rect
                  x={8 + (500 / memSlices.length) * i}
                  y="20"
                  width={500 / memSlices.length}
                  height="10"
                  fill="var(--accent)"
                  opacity={0.05 + 0.25 * v}
                />
              {/each}
              <rect x="504" y="15" width="3" height="20" rx="1.5" fill="var(--now)" />
              <!-- The shrink's own half of the consequence: the stretch
                   that would let go is dimmed on the bar itself and the
                   new oldest time is marked, so the loss is shown where
                   it would happen rather than only described. Drawn only
                   when something really would fall away -- see
                   describeProposal, which returns no cut for a buffer
                   that is nowhere near full. -->
              {#if memoryCut}
                <g class="mcut">
                  <rect x="8" y="20" width={Math.max(0, memoryCut.x - 8)} height="10" rx="5" fill="var(--bg)" opacity="0.75" />
                  <line x1={memoryCut.x} y1="15" x2={memoryCut.x} y2="35" stroke="var(--fg-muted)" stroke-width="1.2" />
                  <text
                    x={memoryCut.x > 300 ? memoryCut.x - 4 : memoryCut.x + 4}
                    y="50"
                    text-anchor={memoryCut.x > 300 ? 'end' : 'start'}
                    class="sp-n">{memoryCut.at} — the oldest that {formatSize(
                      memoryProposal?.proposed ?? 0,
                    )} would keep</text
                  >
                </g>
              {:else if oldestHeld}
                <text x="8" y="50" class="sp-n">{oldestHeld} — the oldest event still held</text>
              {/if}
              <text x="508" y="50" text-anchor="end" class="sp-k">now</text>
            </svg>
          {/if}
          <p class="oghint">the oldest falls away as the newest arrives; darker stretches held more</p>

          {#if mem && appState.stats}
            <!-- The second track: what is allowed, 32 MiB to what this
                 host can spare, on a doubling scale. Shared with the
                 setup wizard (MemoryControl.svelte), which offers the
                 same control and the same sentence once. -->
            <MemoryControl
              {mem}
              stats={appState.stats}
              canEdit={isAdmin}
              bind:proposal={memoryProposal}
              onapplied={() => appState.refreshDevicesAndStats().catch(() => {})}
            />
          {/if}
        </div>
        <div class="wrows">
          {#if appState.stats && memoryRow}
            <div class="orow">
              <span>event buffer</span>
              <span class="ov">{memoryRow}</span>
            </div>
          {:else if appState.stats}
            <div class="orow">
              <span>event buffer</span>
              <span class="ov">
                {appState.stats.count.toLocaleString()} of {appState.stats.capacity.toLocaleString()} events
                {#if retentionHours !== null}
                  · ~{retentionHours} h window
                {/if}
              </span>
            </div>
          {/if}
          <div class="orow">
            <span>what reads it</span>
            <span class="ov">every scene below reads from here; nothing anywhere probes</span>
          </div>
          <!-- Round 43's `on restart` row (#921): the buffer alone, and
               what outlives it, read per the disk group's state -- see
               restartRow. Dim only when the disk's state is unknown,
               since then the row claims the least. (#677's "persistence
               — JSON store · 14 d" was the ratified copy before an
               event store existed; the state-store half of that row now
               lives in the disk group beside the key.) -->
          <div class="orow">
            <span>on restart</span>
            <span class="ov" class:dim={history === null}>{restartRow(history)}</span>
          </div>
        </div>
      </div>

      <!-- Round 42's disk group (#910): the days held on disk, the days
           allowed, the cap as a figure and off as a link -- see
           docs/design/concepts/round-42/disk.html, `#diskg`, whose
           `data-d` states are the classes on this section. -->
      {#if history}
        <div
          id="diskg"
          class="stsection wide"
          class:dshrink={diskPhase === 'dshrink'}
          class:dgrow={diskPhase === 'dgrow'}
          class:dcap={diskPhase === 'dcap'}
          class:dcapped={diskPhase === 'dcapped'}
          class:dstopped={diskPhase === 'dstopped'}
          class:dnokey={diskPhase === 'dnokey'}
        >
          <h3>disk</h3>
          <DiskControl
            settings={history}
            stats={appState.stats}
            canEdit={isAdmin}
            stateStore={stateStoreRow}
            bind:phase={diskPhase}
            onchanged={historyChanged}
          />
        </div>
      {:else if historyUnanswered}
        <!-- Round 43's unanswered state (`dfail`): one row, no control,
             and a link that asks again. -->
        <div id="diskg" class="stsection wide dfail">
          <h3>disk</h3>
          <div class="wrows">
            <div class="orow">
              <span>on disk</span>
              <span class="ov">unknown — the server did not answer · <button class="olink" onclick={refreshHistory}>ask again</button></span>
            </div>
          </div>
        </div>
      {/if}

      <!-- #1352's "country and network owner" group, beside the disk
           group (the Fable call on #1352): which source the flags come
           from, and the keys that switch it. Admin-only -- never fetched
           below admin (see onMount). It has no diagram, so it stacks
           like router backups before its first pair (`dnodiagram`). -->
      {#if isAdmin}
        {#if geoSettings}
          <div id="engineroom-geo" class="stsection wide dnodiagram">
            <h3>country and network owner</h3>
            <GeoSources settings={geoSettings} onchanged={geoChanged} />
          </div>
        {:else if geoUnanswered}
          <div id="engineroom-geo" class="stsection wide dfail">
            <h3>country and network owner</h3>
            <div class="wrows">
              <div class="orow">
                <span>source</span>
                <span class="ov">
                  unknown — the server did not answer ·
                  <button class="olink" onclick={refreshGeo}>ask again</button>
                </span>
              </div>
            </div>
          </div>
        {/if}
      {/if}

      <!-- Round 44's "router backups" group (#394), after disk (with
           #1352's country group beside disk in between): memory, disk,
           router backups -- the three things mikroview holds, in the
           order they outlive a restart. Admin-only, like
           `key`/`state` above -- never fetched below admin (see
           onMount), so absent rather than shown a 403 it cannot act on. -->
      {#if isAdmin}
        {#if routerBackups}
          <!-- The generation strips are the left column's diagram, and
               there are none until backups are on and a router has
               pushed a pair. Without one the rows sat alone in column
               two, starting 600px in with the whole left half blank
               (#1153) -- so with nothing to draw the group stacks, the
               same answer the disk group's own no-diagram states give
               (`dnokey`/`dfail`). -->
          <div
            id="bakg"
            class="stsection wide"
            class:dnodiagram={!routerBackups.enabled || routerBackups.routers.length === 0}
          >
            <h3>router backups</h3>
            <RouterBackups
              resp={routerBackups}
              fetchedAt={routerBackupsFetchedAt}
              onopenlost={openLostRouter}
              onswitchchanged={routerBackupSwitchChanged}
              ontransportchanged={routerBackupTransportChanged}
            />
          </div>
        {:else if routerBackupsUnanswered}
          <!-- The disk group's own `dfail` idiom: one row, no control,
               and a link that asks again. -->
          <div id="bakg" class="stsection wide dfail">
            <h3>router backups</h3>
            <div class="wrows">
              <div class="orow">
                <span>kept</span>
                <span class="ov">
                  unknown — the server did not answer ·
                  <button class="olink" onclick={refreshRouterBackups}>ask again</button>
                </span>
              </div>
            </div>
          </div>
        {/if}
      {/if}

      <!-- The drop list group (#1225, #461), straight after router
           backups: the third thing mikroview hands the router rather
           than keeps for itself. Admin-only, same reason as backups
           above. -->
      {#if isAdmin}
        {#if droplist}
          <div id="engineroom-droplist" class="stsection wide">
            <h3>drop list</h3>
            <Droplist resp={droplist} onrefresh={refreshDroplist} />
          </div>
        {:else if droplistUnanswered}
          <div id="engineroom-droplist" class="stsection wide dfail">
            <h3>drop list</h3>
            <div class="wrows">
              <div class="orow">
                <span>entries</span>
                <span class="ov">
                  unknown — the server did not answer ·
                  <button class="olink" onclick={refreshDroplist}>ask again</button>
                </span>
              </div>
            </div>
          </div>
        {/if}
      {/if}

      <div class="themehome" bind:this={themeHome}>{@render themeSection(paneColumns)}</div>

      <div class="stsection">
        <h3>account</h3>
        <div class="orow">
          <span>signed in</span>
          <span class="ov">{authState.username} ({authState.role})</span>
        </div>
        <div class="orow">
          <span>password</span>
          <span class="ov"><button class="olink" onclick={() => (authState.showChangePassword = true)}>change…</button></span>
        </div>
        <!-- #677: "alex-desktop" in the ratified copy was a mockup
             placeholder -- internal/auth's Session carries no device
             name or user-agent (just ID/UserID/IssuedAt/ExpiresAt), so
             "this device" states what's real (one session among
             however many) without inventing a label. -->
        <div class="orow">
          <span>sessions</span>
          <span class="ov">
            this device{authState.signedInSince ? `, signed in ${formatDaysSince(authState.signedInSince)}` : ''} ·
            <button class="olink" disabled={soSaving} onclick={openSignOutPrompt}>
              {soSaving ? 'signing out…' : 'sign out everywhere'}
            </button>
          </span>
        </div>
        <!-- #1202 U9: the caller's own password, asked for under the row.
             The error slot is always present while the prompt is, so a
             screen reader hears it when text arrives; focus goes back to
             the field after a refusal. -->
        {#if soAsking}
          <div class="pform wf">
            <input
              type="password"
              placeholder="your password"
              aria-label="your password"
              autocomplete="current-password"
              bind:this={soField}
              bind:value={soPassword}
              disabled={soSaving}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  doSignOutEverywhere()
                }
              }}
            />
            <span class="acts dwr-acts">
              <button type="button" class="quiet" disabled={soSaving} onclick={closeSignOutPrompt}>cancel</button>
              <button type="button" disabled={soSaving} onclick={doSignOutEverywhere}>
                {soSaving ? 'working…' : 'confirm — ends every other session'}
              </button>
            </span>
            {#if soError}<FailureLine text={soError} />{/if}
          </div>
        {:else if soError}
          <FailureLine text={soError} />
        {/if}
        {#if soDone}
          <p class="oghint">done — every other session has been ended</p>
        {/if}
        <div class="orow">
          <span>city view <b class="alpha">alpha</b></span>
          <span class="ov">
            {cityViewState.enabled ? 'on' : 'off'} ·
            <button
              class="olink"
              aria-label={cityViewState.enabled ? 'turn off the city view (alpha)' : 'turn on the city view (alpha)'}
              onclick={() => cityViewState.toggle()}
            >
              {cityViewState.enabled ? 'turn off' : 'turn on'}
            </button>
          </span>
        </div>
        <p class="oghint">
          a 3D city of your network in Topography — unfinished, so parts are rough or missing. on adds four stops to its
          slider: city, borough, district, street
        </p>
        <div class="orow">
          <span>version</span>
          <span class="ov dim">{versionState.version || '—'} · AGPL-3.0</span>
        </div>
      </div>

      {#if isAdmin}
        <div class="stsection" id="people">
          <h3>people</h3>
          <p class="oghint">who may look in, and what each may do — the admin is made at the console, never here</p>

          {#snippet hold(line: HoldParts | null)}
            {#if line}
              <p class="phold"><span>{line.before}<span class="t">{line.time}</span>{line.after}{#if line.dim}{' · '}<span class="dim">{line.dim}</span>{/if}</span></p>
            {/if}
          {/snippet}

          {#each people as user (user.id)}
            {@const lock = lockOf(user, appState.now)}
            <div class="prow">
              <span class="pn">{user.username}</span>
              {#if user.role === 'admin'}<span class="pr admin">admin</span>{/if}
              <!-- #1171: the user tier was the only one with no pill, so
                   a row for it said nothing about what the account may
                   do. The words are the let-someone-in form's own. -->
              {#if user.role === 'user'}<span class="pr">can change things</span>{/if}
              {#if user.role === 'viewer'}<span class="pr look">can only look</span>{/if}
              {#if user.sso}<span class="pr">sso</span>{/if}
              <!-- #1249: shown only when true, same convention as the sso
                   pill just above -- an SSO account never carries this
                   (it is never offered a factor), so there is no case
                   where the two pills disagree about the same row. -->
              {#if user.hasTOTP}<span class="pr">authenticator app</span>{/if}
              <!-- #1250: same convention as the two pills above -- shown
                   only when nonzero, and never for an SSO account (the
                   server never lets one register a passkey either). -->
              {#if user.passkeyCount}<span class="pr">passkeys · {user.passkeyCount}</span>{/if}
              <!-- #1202: an admin held at the passkey door (the admin
                   passkey rule), same shown-only-when-true convention. -->
              {#if user.heldForPasskey}<span class="pr">needs a passkey</span>{/if}
              <!-- #1445, #1446: shown only while they hold, by this page's
                   own clock between reads of the list. -->
              {#if lock}<span class="pr hold">{lock === 'disabled' ? 'sign-in disabled' : 'locked'}</span>{/if}
              {#if user.heldSignIn}<span class="pr hold">sign-in held</span>{/if}
              {#if isAfter(user.allowedUntil, appState.now)}
                <span class="pr allowed">allowed until {formatHM(user.allowedUntil)}</span>
              {/if}
              <span class="pf">
                {user.username === authState.username ? 'this is you · ' : ''}{user.lastLogin
                  ? `signed in ${formatRelative(user.lastLogin, appState.now)}`
                  : 'never signed in — yet'}
              </span>
              {#if user.username !== authState.username}
                <!-- #1445, #1446: what lets them back in, first among the
                     verbs and on another admin's row too. Never on your
                     own: you are in. -->
                {#if lock}
                  <button
                    type="button"
                    class="olink lift"
                    class:armed={adminAction?.kind === 'unlock' && adminAction.id === user.id}
                    aria-label="unlock {user.username}"
                    disabled={adminBusy}
                    onclick={(e) => openAdminPrompt(e, 'unlock', user.id)}
                  >
                    unlock
                  </button>
                {/if}
                {#if user.heldSignIn}
                  <button
                    type="button"
                    class="olink lift"
                    class:armed={adminAction?.kind === 'allow' && adminAction.id === user.id}
                    aria-label="allow {user.username}'s next sign-in"
                    disabled={adminBusy}
                    onclick={(e) => openAdminPrompt(e, 'allow', user.id)}
                  >
                    allow next sign-in
                  </button>
                {/if}
              {/if}
              {#if user.role === 'admin'}
                <span class="olink quiet dim" title="transfer the admin role from the command line first">
                  console-only
                </span>
              {:else}
                <!-- Absent, not disabled, for an SSO account: its
                     provider owns the password and the server refuses
                     (409), so offering the verb would only promise
                     something that cannot happen. #548's grammar. -->
                {#if user.hasLocalPassword}
                  <button
                    type="button"
                    class="olink quiet"
                    class:armed={adminAction?.kind === 'reset' && adminAction.id === user.id}
                    disabled={adminBusy}
                    onclick={(e) => openAdminPrompt(e, 'reset', user.id)}
                  >
                    reset password
                  </button>
                {/if}
                <!-- #1249: the admin's own end of a lost-phone report --
                     only offered when there is a factor to clear, and
                     never on this account's own row (see the
                     role === 'admin' branch above, which this account's
                     row always takes). Like every verb on this row it
                     asks for the admin's own password first (#1202 U8). -->
                {#if user.hasTOTP}
                  <button
                    type="button"
                    class="olink quiet"
                    class:armed={adminAction?.kind === 'factor' && adminAction.id === user.id}
                    disabled={adminBusy}
                    onclick={(e) => openAdminPrompt(e, 'factor', user.id)}
                  >
                    clear authenticator app
                  </button>
                {/if}
                <!-- #1250's own lost-device path, mirroring the
                     authenticator app clear button just above --
                     offered only when there is something to clear, never
                     on this account's own row. -->
                {#if user.passkeyCount}
                  <button
                    type="button"
                    class="olink quiet"
                    class:armed={adminAction?.kind === 'passkeys' && adminAction.id === user.id}
                    disabled={adminBusy}
                    onclick={(e) => openAdminPrompt(e, 'passkeys', user.id)}
                  >
                    clear passkeys
                  </button>
                {/if}
                <button
                  type="button"
                  class="olink quiet remove"
                  class:armed={adminAction?.kind === 'remove' && adminAction.id === user.id}
                  disabled={adminBusy}
                  onclick={(e) => openAdminPrompt(e, 'remove', user.id)}
                >
                  remove
                </button>
              {/if}
            </div>
            {@render hold(lockParts(user, appState.now))}
            {@render hold(heldParts(user, appState.now))}
            <!-- #1202 U8: the calling admin's own password, asked for under
                 the row the verb was chosen on. The error slot is always
                 present while the prompt is, so a screen reader hears it
                 when text arrives; focus goes back to the field after a
                 refusal so the next try is a keystroke away. -->
            {#if adminAction?.id === user.id}
              <div class="pform wf">
                <input
                  type="password"
                  placeholder="your password"
                  aria-label="your password"
                  autocomplete="current-password"
                  bind:this={adminField}
                  bind:value={adminPassword}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      submitAdminAction()
                    }
                  }}
                />
                <span class="acts dwr-acts">
                  <button type="button" class="quiet" disabled={adminBusy} onclick={closeAdminPrompt}>cancel</button>
                  <button type="button" disabled={adminBusy} onclick={submitAdminAction}>
                    {#if adminBusy}
                      working…
                    {:else if adminAction.kind === 'unlock'}
                      {#if user.heldSignIn}
                        confirm — ends the lockout; the held sign-in is allowed separately
                      {:else if user.hasTOTP && !user.passkeyCount}
                        confirm — {user.username} can sign in now; their password and app stay as they are
                      {:else}
                        confirm — {user.username} can sign in now; how they sign in stays as it is
                      {/if}
                    {:else if adminAction.kind === 'allow'}
                      confirm — their next sign-in gets through, once, within ten minutes
                    {:else if adminAction.kind === 'remove'}
                      confirm — signs them out, revokes their keys
                    {:else if adminAction.kind === 'reset'}
                      confirm — their password stops working now
                    {:else if adminAction.kind === 'factor'}
                      {#if user.passkeyCount}
                        confirm — turns their authenticator app off
                      {:else}
                        confirm — turns their authenticator app off; their recovery codes go too
                      {/if}
                    {:else if user.hasTOTP}
                      confirm — removes their passkeys
                    {:else}
                      confirm — removes their passkeys; their recovery codes go too
                    {/if}
                  </button>
                </span>
                <div class="pwerr">{#if adminError}<FailureLine text={adminError} />{/if}</div>
              </div>
            {/if}
            {#if personDone?.id === user.id && (!personDone.until || isAfter(personDone.until, appState.now))}
              <p class="oghint done" role="status"><b>{personDone.did}</b> — {personDone.text}</p>
            {/if}
          {/each}

          {#if personError}<FailureLine text={personError} />{/if}

          {#if showAddPerson}
            <div class="pform wf">
              <input type="text" placeholder="their name" aria-label="username" autocomplete="off" bind:value={newPersonName} />
              <input
                type="password"
                placeholder="a first password — they change it"
                aria-label="password"
                autocomplete="new-password"
                bind:value={newPersonPass}
              />
              <span class="seg" role="group" aria-label="What they may do">
                <button type="button" class:on={newPersonRole === 'user'} onclick={() => (newPersonRole = 'user')}>
                  can change things
                </button>
                <button type="button" class:on={newPersonRole === 'viewer'} onclick={() => (newPersonRole = 'viewer')}>
                  can only look
                </button>
              </span>
              <span class="acts dwr-acts">
                <button type="button" class="quiet" onclick={cancelAddPerson}>cancel</button>
                <button type="button" disabled={addingPerson} onclick={submitAddPerson}>
                  {addingPerson ? 'saving…' : 'let them in'}
                </button>
              </span>
            </div>
          {:else}
            <div class="ogfoot">
              <button type="button" class="olink" onclick={openAddPerson}>+ let someone in</button>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

{#if issuedReset}
  <ResetCodeOverlay reset={issuedReset} onclose={() => (issuedReset = null)} />
{/if}

<style>
  .page {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-14) var(--space-16) var(--space-24);
    display: flex;
    flex-direction: column;
    gap: var(--space-14);
  }

  .og {
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-10);
    padding: var(--space-12) var(--space-14);
  }

  .og h3 {
    margin: 0 0 var(--space-6);
    font-size: var(--text-100);
    font-weight: 650;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-dim);
  }

  .oghint {
    margin: var(--space-2) 0 var(--space-8);
    font-size: var(--text-115);
    font-style: italic;
    color: var(--fg-dim);
  }

  /* The settings card is one .og panel, same treatment as the deck
     band above it -- not four separately-bordered cards. ingest,
     detection, memory and account are .stsection children of it; a
     divider between them (not inside them -- see .orow below, #735)
     is what makes "same top edge, same border/radius/padding/
     background" actually hold, and stops either box drawing more than
     it holds (owner: the boxes didn't line up). */
  /* The theme section sits inside .themehome, an anchor kept so Glass can
     move the section into the left column and back without destroying the
     focused radio (#1744). .themehome is display:contents, so it draws
     nothing -- but display:contents does not make its child a sibling of
     what follows for a `+` selector, which is a DOM relationship. So the
     plain rule below skipped both of the theme section's edges: no divider
     above it, and none above the section after it, leaving theme and
     account run together as one box (v0.9.0 audit finding 3). The two extra
     selectors put those edges back. They are written so Glass stays right
     too: once the section is relocated into the side column it is no longer
     a child of .themehome, so it takes no stacked divider there, and
     .themehome is left empty between the two sections it used to separate,
     where `.themehome + .stsection` is still the correct divider. */
  .stsection + .stsection,
  .stsection + .themehome > .stsection,
  .themehome + .stsection {
    margin-top: var(--space-14);
    padding-top: var(--space-14);
    border-top: var(--stroke-1) solid var(--border);
  }

  /* ingest, detection and memory each split into a fixed 560px left
     column (the diagram and its caption) and a right column of rows,
     side by side (owner, 2026-08-31) -- see the round's own #set
     .og.wide rule. account has no diagram, so it stays a plain
     .stsection of stacked rows. */
  .stsection.wide {
    display: grid;
    grid-template-columns: 560px 1fr;
    column-gap: 40px;
    align-items: start;
  }

  .stsection.wide > h3 {
    grid-column: 1 / -1;
  }

  .stsection.wide > .wleft {
    grid-column: 1;
    min-width: 0;
  }

  .stsection.wide > .wrows {
    grid-column: 2;
    min-width: 0;
  }

  .stsection.wide .wleft .oghint {
    margin-bottom: 0;
  }

  /* No key mounted: the disk group is two statements and no diagram, so
     it stacks like account rather than holding an empty left column
     (round 42's `#set.dnokey #diskg { display: block }`). `dnodiagram`
     is the same answer for router backups before any pair has arrived
     (#1153). */
  .stsection.wide.dnokey,
  .stsection.wide.dnodiagram,
  .stsection.wide.dfail {
    display: block;
  }

  @media (max-width: 1100px) {
    .stsection.wide {
      grid-template-columns: 1fr;
    }

    .stsection.wide > .wleft,
    .stsection.wide > .wrows {
      grid-column: 1;
    }
  }

  /* Round 30 (#735): the deck goes back to a full-width horizontal band
     across the top, the settings card below it (owner, 2026-08-31) --
     this partially reverses the narrow-left-column layout #725 landed;
     #725's own substance (one settings panel, not four) is untouched. */
  .setlay {
    display: flex;
    flex-direction: column;
    gap: var(--space-22);
  }

  .themehome {
    display: contents;
  }

  .stgrid {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  /* --- your deck: the shelf ---------------------------------------------- */
  .deckcol .stshelf {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    gap: var(--space-6);
  }

  .stcard {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    width: 108px;
    padding: var(--space-8) var(--space-10);
    background: var(--bg);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-8);
    cursor: grab;
    user-select: none;
  }

  .stcard.dragging {
    opacity: 0.4;
  }

  .stcard.first {
    border-color: var(--accent);
  }

  .stcard i {
    position: absolute;
    top: 6px;
    right: 8px;
    font-style: normal;
    font-size: var(--text-100);
    color: var(--fg-dim);
  }

  .stcard svg {
    width: 76px;
    height: 40px;
  }

  /* Round 30's shelf writes a card's name in the mono face, uppercase
     and widely tracked -- `THE FALL`, `THE DOCKET` (the-whole.html
     `.stcard .nm`). The name itself stays sentence case in the markup so
     the drag handle's aria-label reads as a name; only the drawing is
     uppercased. #735 turned the shelf on its side; it did not change how
     a card is lettered. */
  .stcard .nm {
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-14);
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .stcard .lv {
    font-family: var(--font-mono);
    font-size: var(--text-95);
    color: var(--fg-dim);
    min-height: 12px;
    display: flex;
    gap: var(--space-6);
  }

  .stcard .lv .ct {
    color: var(--alarm);
  }

  .stcard .lv .wct {
    color: var(--marked);
  }

  .stcard .lands {
    font-size: 8px;
    font-weight: 700;
    letter-spacing: var(--tracking-10);
    color: var(--accent);
  }

  /* --- the shared row grammar -------------------------------------------- */
  /* Round 30 (#735): the row hairline made a settings page read as a
     ruled ledger (owner, 2026-08-31) -- rows separate on space and the
     label/value alignment alone now. Group headings keep their own
     divider (see .stsection + .stsection above); rows do not. */
  .orow {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-14);
    padding: var(--space-7) 0;
    font-size: var(--text-120);
  }

  .orow + .orow {
    margin-top: var(--space-3);
  }

  .orow > span:first-child {
    color: var(--fg-dim);
    flex: none;
  }

  .orow .ov {
    color: var(--fg-muted);
    text-align: right;
  }

  /* An unfinished feature's mark (#1623): .stcard .lands' type, not its
     accent, which is for things you can press. */
  .orow .alpha {
    margin-left: var(--space-6);
    font-size: 8px;
    font-weight: 700;
    letter-spacing: var(--tracking-10);
    text-transform: uppercase;
    color: var(--fg-muted);
  }

  .orow .ov.dim {
    color: var(--fg-dim);
  }

  /* #1205's setup-drift line links out to the docs -- inherit the
     row's ink (caution, here) rather than the browser's default blue,
     underlined so it still reads as a link. */
  .orow .ov a {
    color: inherit;
    text-decoration: underline;
  }

  /* #995: the ingest-loss counters' sub-rows under "syslog slots" --
     indented like a breakdown of the row above, muted (the default .ov
     colour) while zero, and coloured to the ratified severity scale
     only once a counter actually fires. Same tokens
     ConnectionBanner.svelte's banners use, so the readout and the
     banner always agree on what a given counter means. */
  .orow.sub {
    padding-left: var(--space-14);
  }

  .orow .ov.ink-critical {
    color: var(--alarm);
    font-weight: 600;
  }

  .orow .ov.ink-warn {
    color: var(--warn);
    font-weight: 600;
  }

  .orow .ov.ink-caution {
    color: var(--caution);
    font-weight: 600;
  }

  .orow .ov.ink-info {
    color: var(--log);
  }

  .yaml {
    font-style: italic;
    color: var(--fg-dim);
  }

  .olink {
    background: none;
    border: none;
    padding: 0;
    font-size: inherit;
    color: var(--accent);
    cursor: pointer;
    text-decoration: underline;
    text-decoration-color: transparent;
  }

  .olink:hover {
    text-decoration-color: currentColor;
  }

  /* --- ingest ------------------------------------------------------------- */
  .stpath {
    width: 100%;
    height: auto;
    display: block;
  }

  .sp-n {
    font-family: var(--font-mono);
    font-size: var(--text-95);
    fill: var(--fg-dim);
  }

  .sp-k {
    font-family: var(--font-mono);
    font-size: var(--text-100);
    fill: var(--fg-muted);
  }

  .sp-pulse {
    offset-path: path('M66 30 C 180 30, 260 38, 340 42');
    animation: travel 3.2s var(--ease-linear) infinite;
  }

  @keyframes travel {
    from {
      offset-distance: 0%;
      opacity: 0;
    }
    12% {
      opacity: 1;
    }
    88% {
      opacity: 1;
    }
    to {
      offset-distance: 100%;
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .sp-pulse {
      display: none;
    }
  }

  /* --- detection ----------------------------------------------------------- */
  .stflags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6) var(--space-12);
    margin-bottom: var(--space-8);
  }

  .stf {
    font-family: var(--font-mono);
    font-size: var(--text-105);
    font-weight: 600;
    white-space: nowrap;
  }

  .stf.dim {
    color: var(--fg-dim);
    font-weight: 400;
  }

  .bench {
    margin-top: var(--space-8);
    padding-top: var(--space-8);
    border-top: var(--stroke-1) solid var(--border);
  }

  /* The port-scan window's own dashed-underline handle -- same "a
     control is a fact wearing a handle" convention as
     EngineRoomWatchers' .scope-knob, so the value itself is what you
     click rather than a separate "edit" word next to it. */
  .pswknob {
    color: var(--fg);
    font-weight: 600;
    border: none;
    border-bottom: var(--stroke-1) dashed var(--accent);
    background: transparent;
    padding: 0;
    font: inherit;
  }

  .pswknob:hover {
    color: var(--accent);
  }

  .pswform {
    display: inline-flex;
    align-items: center;
    gap: var(--space-5);
    flex-wrap: wrap;
  }

  .psn {
    width: 3.4em;
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    color: var(--fg);
    border-radius: var(--radius-5);
    padding: var(--space-3) var(--space-5);
    font-size: var(--text-120);
    font-family: var(--font-mono);
  }

  /* --- memory -------------------------------------------------------------- */
  .stmem {
    width: 100%;
    height: auto;
    display: block;
  }

  /* --- keys, people (#767, round 32): the two doors' own row grammar ------
     Ported from docs/design/concepts/round-32/settings-doors.html's #keys/
     #people -- name · chips · fact · quiet verb, a form row where the next
     row would go, and the once-only reveal. Mockup tokens translate onto
     this file's own custom properties the same way the rest of the card
     already does (--hair/--hair-2 -> --border, --ink/-2/-3 -> --fg/-muted/
     -dim, --raised -> --bg, --ok -> --accept, --sans dropped since the
     inherited default already is one). */
  .prow {
    display: flex;
    align-items: center;
    gap: var(--space-10);
    padding: var(--space-8) 0;
    border-top: var(--stroke-1) solid var(--border);
    font-size: var(--text-125);
    color: var(--fg-muted);
  }

  .stsection .prow:first-of-type {
    border-top: 0;
  }

  .prow .pn,
  .reveal .pn {
    color: var(--fg);
    font-weight: 600;
    min-width: 92px;
  }

  .pr {
    font-family: var(--font-mono);
    font-size: var(--text-95);
    font-weight: 600;
    letter-spacing: var(--tracking-05);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    padding: var(--space-2) var(--space-9);
    color: var(--fg-dim);
    white-space: nowrap;
  }

  .pr.admin {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  }

  .pr.look {
    color: var(--now);
    border-color: color-mix(in srgb, var(--now) 45%, transparent);
  }

  .pr.ingest {
    color: var(--accept);
    border-color: color-mix(in srgb, var(--accept) 40%, transparent);
  }

  /* An account that cannot sign in (docs/design, account-holds round 1).
     The pill is in the account's own ink -- not --alarm, which the chrome
     keeps for the flag badge, and not a verdict colour. The time is in
     the room's time ink, and the verb that lifts the hold is the row's
     one accent link. */
  .pr.hold {
    color: var(--fg);
    border-color: var(--hair-2);
  }

  .pr.allowed {
    color: var(--accept);
    border-color: color-mix(in srgb, var(--accept) 45%, transparent);
  }

  .phold {
    display: flex;
    gap: var(--space-10);
    align-items: baseline;
    margin: -3px 0 var(--space-6) 102px;
    font-size: var(--text-120);
    color: var(--fg-muted);
    line-height: 1.45;
  }

  .phold .t {
    color: var(--now);
    font-variant-numeric: tabular-nums;
  }

  .phold .dim {
    color: var(--fg-dim);
  }

  .prow .olink.lift {
    color: var(--accent);
  }

  .oghint.done {
    color: var(--fg-muted);
    font-style: normal;
  }

  .oghint.done b {
    color: var(--accept);
    font-weight: 600;
  }

  .prow .pf {
    margin-left: auto;
    color: var(--fg-dim);
    text-align: right;
    font-size: var(--text-110);
  }

  .prow .olink,
  .reveal .olink,
  .ogfoot .olink {
    font-size: var(--text-125);
  }

  .olink.quiet {
    color: var(--fg-dim);
  }

  .olink.quiet:hover {
    color: var(--fg-muted);
  }

  .olink.quiet.dim {
    cursor: default;
  }

  .prow .remove.armed,
  .prow .revoke.armed {
    color: var(--alarm);
  }

  .ogfoot {
    margin-top: var(--space-4);
    padding: var(--space-9) 0 var(--space-2);
    border-top: var(--stroke-1) solid var(--border);
  }

  .pform {
    display: flex;
    align-items: center;
    gap: var(--space-14);
    padding: var(--space-9) 0;
    border-top: var(--stroke-1) solid var(--border);
    flex-wrap: wrap;
  }

  /* #1147: fixed at 220px these clipped their own placeholders mid-word
     ("name it — birdcage, grafana, th") on a row with hundreds of pixels
     going spare. They take a share of what the row has left instead,
     never narrower than the 220px they were. */
  .pform input {
    flex: 1 1 220px;
    min-width: 220px;
    max-width: 420px;
  }

  /* The prompt's error line takes the whole row under the field. While
     empty it leaves the layout but not the accessibility tree (no
     display: none), so the live region exists before the error does. */
  .pform .pwerr {
    flex: 1 0 100%;
    margin: 0;
  }

  .pform .pwerr:empty {
    position: absolute;
  }

  .pform .acts {
    margin-left: auto;
    display: flex;
    gap: var(--space-8);
    align-items: center;
  }

  /* The form is round 31's -- dashed-underline inputs, segmented choices,
     pill actions -- so it reads the same wherever it is met. */
  .wf input {
    background: transparent;
    border: 0;
    border-bottom: var(--stroke-1) dashed var(--border);
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    padding: var(--space-3) 0;
    outline: none;
  }

  .wf input:focus {
    border-bottom-color: var(--accent);
  }

  .wf input::placeholder {
    color: var(--fg-dim);
    opacity: 0.7;
  }

  .wf .seg {
    display: inline-flex;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    overflow: hidden;
    flex: none;
  }

  .wf .seg button {
    font-family: var(--font-mono);
    font-size: var(--text-105);
    font-weight: 600;
    color: var(--fg-dim);
    padding: var(--space-2) var(--space-12);
    background: none;
    border: none;
    cursor: pointer;
  }

  .wf .seg button.on {
    color: var(--fg);
    background: var(--bg-hover);
  }

  .dwr-acts button {
    font-size: var(--text-110);
    font-weight: 600;
    color: var(--accent);
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-pill);
    padding: var(--space-4) var(--space-16);
    cursor: pointer;
  }

  .dwr-acts button:hover {
    border-color: var(--accent);
  }

  .dwr-acts button.quiet {
    color: var(--fg-dim);
  }

  /* A freshly minted key: the one moment the secret exists on screen. */
  .reveal {
    border: var(--stroke-1) solid color-mix(in srgb, var(--accent) 45%, transparent);
    background: color-mix(in srgb, var(--accent) 6%, transparent);
    border-radius: var(--radius-8);
    padding: var(--space-9) var(--space-14) var(--space-8);
    margin: var(--space-6) 0 var(--space-4);
  }

  .reveal .rk {
    display: flex;
    align-items: center;
    gap: var(--space-10);
    font-size: var(--text-125);
    color: var(--fg-muted);
    flex-wrap: wrap;
  }

  .reveal code {
    font-family: var(--font-mono);
    font-size: var(--text-120);
    color: var(--fg);
    background: var(--bg);
    border-radius: var(--radius-5);
    padding: var(--space-3) var(--space-9);
    user-select: all;
    letter-spacing: var(--tracking-02);
    word-break: break-all;
  }

  .reveal .olink {
    margin-left: auto;
  }

  .reveal .olink + .olink {
    margin-left: 0;
  }

  .rnote {
    font-size: var(--text-110);
    color: var(--fg-dim);
    margin-top: var(--space-6);
  }

  .pform .lab {
    font-size: var(--text-110);
    color: var(--fg-dim);
  }
</style>
