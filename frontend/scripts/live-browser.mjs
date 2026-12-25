// SPDX-License-Identifier: AGPL-3.0-only
//
// Drives a real mikroview in a real browser. Companion to live-env.sh.
//
// Import the helpers from a per-change scenario script rather than
// editing this file: the point is that each PR gets its own short
// scenario, not that this grows into a second test suite.
//
//   import { session, feedSyslog, check, done } from './live-browser.mjs'
//   const { page } = await session()
//   ...
//   done()

import { chromium, firefox, webkit } from 'playwright'
import { execFileSync } from 'child_process'
import http from 'node:http'
import https from 'node:https'
import { setGlobalDispatcher, Agent } from 'undici'
import fs from 'node:fs'
import { createHmac } from 'node:crypto'
import { fileURLToPath } from 'url'
import path from 'path'
import { resolveLeg, setupPath } from './theme-pack-live.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

// Exported so a scenario reads the instance address from one place.
export const URL_BASE = process.env.MV_URL
const USER = process.env.MV_USER
const PASS = process.env.MV_PASS

// Exported for #1291: minting an enrolment token asks the admin to
// re-enter their password at that moment, so a scenario driving the
// real ledger has to type it into the wizard as an operator would.
export const adminPassword = PASS

/**
 * tokenMint shapes the body of POST /api/tokens for the gauntlet-era
 * contract (#1202): token creation re-checks the admin's own password,
 * so every body carries it, and an ingest token says `expiresAt:
 * "never"` (a router's pushes should not stop on a calendar date).
 * An API token sends no expiry, so the server's one-year default
 * applies. Wrap the body of every direct mint in this rather than
 * writing the two fields out by hand.
 */
export function tokenMint(body) {
  return {
    ...body,
    password: PASS,
    ...(body.kind === 'ingest' && body.expiresAt === undefined ? { expiresAt: 'never' } : {}),
  }
}
/**
 * removePerson removes a person from Settings -> people the way an
 * operator does since #1202 U8: the first click on "remove" opens a
 * password prompt under the row (it does not arm the button), the
 * admin's own password goes in, and the confirm button then acts. Waits
 * for the row to leave the page. The caller is already on Settings.
 */
export async function removePerson(page, name) {
  const people = '#people'
  await page.locator(`${people} .prow:has-text("${name}") .remove`).click()
  const prompt = page.locator(`${people} input[aria-label="your password"]`)
  await prompt.waitFor({ state: 'visible', timeout: 5000 })
  await prompt.fill(PASS)
  await page
    .locator(`${people} button:has-text("confirm — signs them out, revokes their keys")`)
    .click()
  await page.waitForSelector(`${people} .prow:has-text("${name}")`, { state: 'detached' })
}

/**
 * mintBlocklistKey answers the blocklist builder's key prompt (#1202):
 * opening the builder no longer mints an ingest key on its own. Until
 * one exists the block comes without its push part and the builder shows
 * "The push needs a key", asking for the admin's password. Types it,
 * presses "Mint key", and waits for the prompt to go (it leaves once the
 * key exists and the block is drawn again with the push). Works for the
 * page and the wizard's tail stage alike: both render the same body.
 */
export async function mintBlocklistKey(page) {
  const field = page.locator('#bl-key-password')
  await field.waitFor({ state: 'visible', timeout: 10000 })
  await field.fill(PASS)
  await page.locator('button.keymint').click()
  await field.waitFor({ state: 'detached', timeout: 10000 })
}

if (!URL_BASE) {
  console.error('MV_URL unset -- run: eval "$(scripts/live-env.sh up)"')
  process.exit(2)
}

/**
 * MV_BROWSER picks the engine every scenario runs under: chromium (the
 * default, and the only engine the gate has ever driven), firefox, or
 * webkit.
 *
 * It exists because "every scenario is Chromium" was itself the gate's
 * biggest blind spot. #659 was a static style="..." attribute that
 * Chromium tolerates and this app's CSP-conscious Firefox refuses --
 * and it shipped green through live-check, vitest and every screenshot,
 * because nothing in the gate had ever asked a second engine. Scenarios
 * do not read this directly; resolving it once here, and handing every
 * browser launch (this file's own session() and the handful of
 * scenarios that open a second browser for a second signed-in tab)
 * through launchBrowser() below, is what makes "run the suite under
 * Firefox" mean the whole suite rather than most of it.
 *
 * An unrecognised value exits rather than falling back to chromium.
 * Silently substituting the default would produce a run that reports
 * PASS believing it exercised Firefox when it never left Chromium --
 * which is a worse outcome than the run simply refusing to start, since
 * a green result then gets cited as coverage that was never taken.
 */
const ENGINES = { chromium, firefox, webkit }
const BROWSER_NAME = process.env.MV_BROWSER || 'chromium'
if (!(BROWSER_NAME in ENGINES)) {
  console.error(
    `MV_BROWSER=${JSON.stringify(process.env.MV_BROWSER)} is not a recognised engine -- ` +
      `choose one of: ${Object.keys(ENGINES).join(', ')}`,
  )
  process.exit(2)
}

/**
 * launchBrowser is chromium.launch() (or firefox's, or webkit's)
 * with one difference: a missing browser binary says so in the one
 * sentence that matters -- which engine, and the exact command that
 * fixes it -- instead of Playwright's own multi-line "Looks like
 * Playwright was just installed or updated" block, which names a path
 * under ~/.cache and never says `npx playwright install <engine>`.
 *
 * Only that specific failure is rewritten. Anything else (a real crash,
 * missing system libraries, ...) is rethrown as Playwright reported it,
 * because guessing a friendlier message for a failure this function
 * does not understand risks hiding what actually went wrong.
 *
 * After a successful launch, prints one line naming the engine as the
 * launched browser itself reports it (browserType().name() and
 * version()) alongside the MV_BROWSER setting that chose it (#1306) --
 * not the setting alone, since a shard that launched the wrong engine
 * would otherwise look identical to a real one in the log. A mismatch
 * between the two is a broken run, not a note: it throws rather than
 * printing and carrying on.
 */
export async function launchBrowser() {
  try {
    // Chromium only, and not optional there: session()'s newPage sets
    // the per-context ignoreHTTPSErrors, which covers navigation and
    // page.request against the self-signed certificate the container
    // image serves HTTPS with -- but a service worker's own script
    // fetch is checked earlier, at the network stack Chromium launches
    // with, which that per-context override never reaches (the same
    // "Chromium refuses to register one over a certificate outside its
    // trust store regardless" isUntrustedCertServiceWorkerError already
    // documents). Without this flag, registration fails with a
    // SecurityError before it ever reaches 'activated', which is why
    // live-sw-navigation's `navigator.serviceWorker.ready` hung until
    // its own timeout in the container gate: not a slow activation to
    // wait longer for, but one that Chromium had already refused.
    // Verified this is Chromium-specific, not a gap in every engine:
    // Firefox activates the same worker over the same certificate with
    // no equivalent flag at all.
    // --disable-dev-shm-usage is the standard container flag, and it is here
    // because the gate was crashing without it. Chromium puts a renderer's
    // shared memory in /dev/shm, which is 64 MB inside a container unless the
    // host enlarges it, and a renderer that runs out of room there dies with
    // "Target crashed" -- no assertion fails, the tab simply goes. Two of the
    // theme leg's heavier scenarios died that way in pipelines 7736, 7760 and
    // 7761, mid-scroll and mid-overlay-walk, while lighter ones on the same
    // page passed seconds earlier. The flag moves that memory to /tmp, which
    // is ordinary disk and not capped at 64 MB. Chromium only: the other two
    // engines have no equivalent and do not use /dev/shm this way.
    const args =
      BROWSER_NAME === 'chromium'
        ? ['--ignore-certificate-errors', '--disable-dev-shm-usage']
        : []
    const launched = await ENGINES[BROWSER_NAME].launch({ args })
    const reportedName = launched.browserType().name()
    if (reportedName !== BROWSER_NAME) {
      await launched.close()
      throw new Error(
        `launched browser reports engine ${JSON.stringify(reportedName)}, but MV_BROWSER=${JSON.stringify(BROWSER_NAME)} -- ` +
          `a run under one engine that actually launched another proves nothing`,
      )
    }
    console.log(`engine: ${reportedName} ${launched.version()} (MV_BROWSER=${BROWSER_NAME})`)
    return launched
  } catch (e) {
    const message = String(e?.message ?? e)
    if (/Executable doesn't exist/.test(message)) {
      console.error(`${BROWSER_NAME}'s browser binary is not installed -- run: npx playwright install ${BROWSER_NAME}`)
      process.exit(2)
    }
    throw e
  }
}

let failed = 0
let browser

/** check records a failure without aborting, so one run reports everything. */
export function check(ok, message) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${message}`)
  if (!ok) failed++
}

/** reportCrashedTab says whether an error, or one it was caused by, means the browser tab died. */
export function reportCrashedTab(error) {
  const seen = new Set()
  for (let e = error; e && !seen.has(e); e = e.cause) {
    seen.add(e)
    if (/(target|page) crashed/i.test(String(e.message ?? ''))) return true
  }
  return false
}

// A dead tab is not a failed check, so a script that ends on one says so and
// exits 3 (ai/glass#33). The monitor event only looks: any other error goes on
// to Node's own handling, stack trace and exit code 1.
process.on('uncaughtExceptionMonitor', (error) => {
  if (!reportCrashedTab(error)) return
  const why = failed ? `${failed} ${failed === 1 ? 'check' : 'checks'} had already failed` : 'this is not a failed check'
  console.log(`RESULT: FAIL (the browser tab crashed; ${why})`)
  process.exit(3)
})

/**
 * ENV_SCRIPT is the harness driving the instance under test.
 *
 * live-env.sh (a locally built binary) is the default and stays the
 * everyday path. MV_ENV_SCRIPT points the same scenarios at
 * live-container.sh instead, which runs the image as it ships, under the
 * hardening it ships with, optionally against Postgres (#273 slice 1).
 *
 * Selecting the environment here rather than in each scenario is the
 * whole point: a scenario that has to know which environment it is in
 * would drift between the two, and the value of running them against the
 * container is that they are *the same scenarios*.
 */
const ENV_SCRIPT = path.join(REPO, process.env.MV_ENV_SCRIPT || 'scripts/live-env.sh')

// Node's own fetch has to accept the self-signed certificate too.
//
// Scenarios reach the API two ways: through Playwright's page.request
// (which inherits the browser context's ignoreHTTPSErrors) and through
// bare fetch (which does not, and failed with
// UNABLE_TO_VERIFY_LEAF_SIGNATURE against the container). Setting the
// dispatcher once here covers every scenario rather than making five of
// them each remember; doing it per scenario is how one gets missed.
//
// Deliberately not NODE_TLS_REJECT_UNAUTHORIZED=0, which would disable
// verification for the whole process including anything else it talks
// to. This is scoped to fetch, in a harness, against a certificate the
// server under test generated for itself moments earlier. Under
// live-env.sh (plain HTTP on loopback) it changes nothing.
setGlobalDispatcher(new Agent({ connect: { rejectUnauthorized: false } }))

let sessionOpened = false

/** feedSyslog pushes synthetic events into the running instance. */
export function feedSyslog(n, label = 'live-test-rule') {
  execFileSync(ENV_SCRIPT, ['syslog', String(n), label], {
    stdio: 'ignore',
    cwd: REPO,
  })
}

/**
 * upgradeServer rebuilds and restarts the running instance in place --
 * same data, same config, same admin session -- with a new VERSION
 * baked into both the Go binary and the frontend bundle it stamps
 * (live-env.sh's `upgrade`). #1363's own case: an already-open tab
 * whose server changed out from under it, which a fresh `up` cannot
 * exercise since nothing has a tab open on it yet.
 */
export function upgradeServer() {
  execFileSync(ENV_SCRIPT, ['upgrade'], {
    stdio: 'ignore',
    cwd: REPO,
    timeout: 120_000,
  })
}

/**
 * feedRaw delivers one exact syslog line, for a scenario needing a
 * specific event shape rather than feedSyslog's bulk pattern.
 *
 * Go through this rather than opening a socket in the scenario: syslog
 * TLS is the only listener since #189 removed the plaintext ones, so a
 * hand-rolled UDP send delivers nothing at all -- silently, since there
 * is no longer anything bound to refuse it.
 *
 * feedRawFrom is the same with a source address: which address the
 * lines appear to arrive from (127.0.0.0/8), and so which device they
 * land under. The harness declares one router on 127.0.0.1, so anything
 * else auto-discovers as a router config.yaml has not declared. #600
 * needs one of those -- a device whose name nothing but the app decides
 * -- and it is the only way to get one without declaring a second
 * device for every scenario.
 */
export function feedRaw(...lines) {
  // Any number of lines go over one connection: live-env.sh's `raw`
  // opens a TLS session per call, so a scenario feeding two hundred
  // lines one call at a time paid two hundred handshakes and process
  // starts for them (#1061).
  execFileSync(ENV_SCRIPT, ['raw', ...lines], {
    stdio: 'ignore',
    cwd: REPO,
  })
}

/** eventsTotal reads the instance's lifetime event count (/api/stats). */
export async function eventsTotal(page) {
  const stats = await page.request.get(`${URL_BASE}/api/stats`).then((r) => r.json())
  return Number(stats.total ?? 0)
}

/**
 * waitForEventsTotal polls until the instance has counted at least `n`
 * events in its lifetime -- the wait a fixed sleep after a feed was
 * standing in for (#1061). Throws naming the count reached, so a line
 * the parser refused shows up as a short count rather than as whatever
 * the next check happened to say.
 */
export async function waitForEventsTotal(page, n, { timeoutMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let seen = -1
  while (Date.now() < deadline) {
    seen = await eventsTotal(page)
    if (seen >= n) return seen
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`waited ${timeoutMs}ms for ${n} events; the instance has counted ${seen}`)
}

/**
 * feedAndSettle feeds the lines and returns once the instance has counted
 * every one of them. Use it where a scenario fed and then slept.
 */
export async function feedAndSettle(page, ...lines) {
  const before = await eventsTotal(page)
  feedRaw(...lines)
  return waitForEventsTotal(page, before + lines.length)
}

export function feedRawFrom(sourceIp, ...lines) {
  execFileSync(ENV_SCRIPT, ['rawfrom', sourceIp, ...lines], {
    stdio: 'ignore',
    cwd: REPO,
  })
}

/**
 * feedPortScan delivers n distinct destination ports from one source
 * inside the port-scan window, so a real port_scan flag is *raised* by
 * the detector rather than synthesized by the test.
 *
 * Lives here rather than being copied per scenario: six scenarios had
 * their own identical version, each with the harness path hardcoded, so
 * pointing them at a different environment meant editing six files and
 * missing one was silent.
 */
export function feedPortScan(n, sourceIp) {
  const args = ['portscan', String(n)]
  if (sourceIp) args.push(sourceIp)
  execFileSync(ENV_SCRIPT, args, { stdio: 'ignore', cwd: REPO })
}

/**
 * feedInternalRecon delivers n distinct internal destinations from one
 * LAN source, each reached on `port`, so a real internal_recon flag is
 * raised carrying evidence pairs (#641) -- the shape an expected verdict
 * permits and a "watch for this" draft is built from.
 *
 * Same reasoning as feedPortScan above for living here rather than in
 * the one scenario that needs it today.
 */
export function feedInternalRecon(n, sourceIp, port) {
  const args = ['recon', String(n)]
  if (sourceIp) args.push(sourceIp)
  if (port) args.push(String(port))
  execFileSync(ENV_SCRIPT, args, { stdio: 'ignore', cwd: REPO })
}

/**
 * isUntrustedCertServiceWorkerError filters out the one console error a
 * browser always produces against a self-signed certificate it has not
 * been told to trust.
 *
 * ignoreHTTPSErrors suppresses the interstitial for navigation and
 * fetches, but service-worker registration is deliberately stricter:
 * Chromium refuses to register one over a certificate outside its trust
 * store regardless, so mikroview's PWA registration fails with
 * `SecurityError: Failed to register a ServiceWorker ... An SSL
 * certificate error occurred when fetching the script.`
 *
 * That is browser policy, not a mikroview defect, and it is narrowly
 * matched here (both the SSL and service-worker halves must be present)
 * so a genuine service-worker error is still reported.
 *
 * It has an operator-facing consequence, which is documented in
 * docs/configuration.md rather than only filtered away here: with
 * mikroview's generated certificate, the install-as-an-app and offline
 * behaviour do not work until the CA it serves at /ca.crt is trusted by
 * the browser. Everything else works with the usual click-through.
 */
// Two messages, not one: the SecurityError from the registration call,
// and a bare resource-load error for the script fetch that does not
// mention the service worker at all. Both are matched, and both are
// specific to a *script* fetch failing certificate validation, so an
// ordinary failed request still surfaces.
function isUntrustedCertServiceWorkerError(text) {
  if (!/SSL certificate error/i.test(text)) return false
  return /ServiceWorker/i.test(text) || /fetching the script/i.test(text)
}

/**
 * isNavigationCancelledFetch filters the one message an engine other
 * than Chromium prints when a navigation cuts off a fetch still in
 * flight -- the app's own mount-time requests, cancelled by the reload
 * session() does after resetting the instance, or by a scenario's own
 * reload.
 *
 * Chromium drops a cancelled fetch silently. Firefox rejects it with a
 * bare `AbortError: The operation was aborted. ` that reaches
 * `pageerror` as an unhandled rejection, and WebKit logs `Fetch API
 * cannot load <url> due to access control checks.` to the console. The
 * harness reload confirmed both: the messages land within 200ms of
 * page.reload() and name the requests App.svelte starts on mount.
 * Nothing the app does can avoid them and no user sees a consequence,
 * so they are filtered here, narrowly: the Firefox text exactly, and
 * the WebKit one only for the app's own host, since a genuine
 * cross-origin refusal is still worth reporting.
 */
function isNavigationCancelledFetch(text) {
  if (text === 'AbortError: The operation was aborted. ') return true
  // WebKit prints the URL with a space after the scheme ("http: /127...")
  // so the host is matched rather than the whole address.
  return (
    text.startsWith('Fetch API cannot load ') &&
    text.endsWith(' due to access control checks.') &&
    text.includes(new URL(URL_BASE).host)
  )
}

/**
 * isScreenshotStyleRefusal filters the one message WebKit prints when
 * Playwright takes a screenshot: to hide the text caret it appends a
 * <style> element to the page, and mikroview's `default-src 'self'`
 * policy refuses it with "Refused to apply a stylesheet because its
 * hash, its nonce, or 'unsafe-inline' appears in neither the style-src
 * directive nor the default-src directive of the Content Security
 * Policy." The message arrived on exactly the page.screenshot() calls
 * and on no other step. Chromium and Firefox hide the caret another
 * way. Filtered on WebKit only, so an inline style the app itself
 * injected would still be reported by the other two engines.
 */
function isScreenshotStyleRefusal(text) {
  return BROWSER_NAME === 'webkit' && text.startsWith('Refused to apply a stylesheet because its hash, its nonce, or ')
}

/**
 * isResizeObserverLoopNotice filters "ResizeObserver loop completed with
 * undelivered notifications." The browser prints it when a resize
 * callback itself changes a size it is observing, so the remaining
 * notifications are held to the next frame -- the spec says to report
 * it, not to throw, and nothing is lost. WebKit surfaces it as a page
 * error where the other two do not; it arrived in the first WebKit run
 * on two layout-heavy scenarios (live-fall-composition,
 * live-topography-layout) and on no functional step.
 */
function isResizeObserverLoopNotice(text) {
  return text.includes('ResizeObserver loop completed with undelivered notifications')
}

/**
 * dismissSetupWizard guards against the setup wizard auto-launching over
 * a fresh instance and blocking every other scenario's first click.
 *
 * It used to close the modal (#487) with Escape -- SetupWizard.svelte
 * owned that key while open. The full-screen wizard that replaced it
 * (#1381, Wizard.svelte) has no ✕ and does not bind Escape: DESIGN.md
 * ("Superseded: the wizard as a modal") retired "explicit close only"
 * along with the modal itself, because the new wizard is a claim ledger
 * meant to be walked to Finish, not dismissed, and nothing in it reaches
 * Finish before the router has actually answered (wizardRun.ts's
 * footSpec offers Finish only at the 'done' stage). There is now nothing
 * for this helper to click.
 *
 * That is fine in practice: wizardState.maybeAutoLaunch only fires with
 * zero devices, and scripts/live-env.sh's loopback config always
 * declares one (`live-router`) before the harness serves its first
 * request, so every ordinary scenario's first sign-in already has a
 * device on record and the wizard never opens. So this stays a guard,
 * not a workaround -- it fails loudly rather than trying to paper over
 * an un-dismissable-by-design screen with a stale keypress. A scenario
 * that genuinely wants the wizard (Run setup…, Add a router) opens it on
 * purpose and does not call this first.
 */
export async function dismissSetupWizard(page) {
  // The answer is `{ devices: [...] }`, not a bare array: reading it as
  // one made the guard never fire, so every scenario paid the full
  // ten-second wait for a wizard that could not open (#1060).
  const body = await page.request.get(`${URL_BASE}/api/devices`).then((r) => r.json())
  const devices = Array.isArray(body) ? body : body?.devices
  if (Array.isArray(devices) && devices.length > 0) return
  const wizard = page.locator('.page.wiz')
  await wizard.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
  if (await wizard.count()) {
    throw new Error(
      'the setup wizard auto-launched with no devices declared, and the full-screen wizard has no way to dismiss it ' +
        '(DESIGN.md, "Superseded: the wizard as a modal") -- declare a device (scripts/live-env.sh\'s DEVICES_BLOCK) ' +
        'rather than trying to close it here',
    )
  }
}

/**
 * SCENES maps the deck's visible names to their view keys (Deck.svelte's
 * own table). Anything not in here is an operate page or account action,
 * reached through the account chip's menu instead.
 */
// Each entry names the card the rail rolls to (Deck.svelte's data-card
// key). The docket is one card whose tabs are the flags/watchlist/audit
// views (#633), so those labels roll its card and then click the tab.
//
// Entities and Settings are here because #647 made them the deck's last
// two cards. They used to be account-menu rows, and this table is what
// tells goTo which way to reach a label -- so a destination that moves
// into the deck without moving into this table is not a slow test, it
// is a scenario that dies at the menu with no RESULT line at all.
//
// `tab` is matched with text-is against the tab's own label, so it is
// the string Docket.svelte renders: 'audit log', not 'audit'.
const SCENES = {
  'The fall': { rail: 'The fall', card: 'fall' },
  Topography: { rail: 'Topography', card: 'topography' },
  Metrics: { rail: 'Metrics', card: 'metrics' },
  Stream: { rail: 'Stream', card: 'live' },
  'The docket': { rail: 'The docket', card: 'docket' },
  Flags: { rail: 'The docket', card: 'docket', tab: 'flags' },
  Watchlist: { rail: 'The docket', card: 'docket', tab: 'watchlist' },
  'Audit log': { rail: 'The docket', card: 'docket', tab: 'audit log' },
  Entities: { rail: 'Entities', card: 'entities' },
  Settings: { rail: 'Settings', card: 'engineroom' },
  // #657: a viewer's deck carries Fleet in place of Entities/Settings
  // (deckCards.ts's `fleet` key) -- the same standalone page the
  // phone-width bottom bar has always reached, now also on the roll rail.
  Fleet: { rail: 'Fleet', card: 'fleet' },
  // #1134: Log every rule joined the deck for the edit tier, so it is
  // reached the same way every other page is.
  'Log every rule': { rail: 'Log every rule', card: 'log-every-rule' },
}

/**
 * STATUS scopes the status cluster (connection indicator, alarm cluster,
 * account chip) to where it lives: the top dock's [data-dock-status] under a
 * theme with a top dock (#1747), else the centred card (its scene bar, Atlas II,
 * and the dock-less narrow layout). Use as `${STATUS} .account button.chip`;
 * pair with .first() where a locator must resolve to one element.
 */
export const STATUS = ':is([data-dock-status], .card[aria-hidden="false"])'

/**
 * openAccountMenu opens the scene bar's account chip menu -- where the
 * operate pages and account actions live since #616's deck retired the
 * atlas overlay.
 *
 * Scoped to the card that is actually centred: the deck mounts the
 * active card *and its neighbours*, each carrying its own scene bar, so
 * a bare `.chip` selector can resolve to an off-viewport neighbour --
 * and clicking that would scroll the deck to it. Outside the deck (the
 * operate pages) there is exactly one scene bar and no cards at all.
 */
export async function openAccountMenu(page) {
  if ((await page.locator('.account .menu').count()) > 0) return
  const inDeck = (await page.locator('.deck').count()) > 0
  // Under a theme with a top dock the chip lives in the dock (#1747), which
  // is tucked until brought out; dockOut does nothing where there is no dock.
  if (inDeck) await dockOut(page)
  const chip = inDeck ? page.locator(`${STATUS} .account button.chip`).first() : page.locator('.account button.chip')
  await chip.click()
  await page.waitForSelector('.account .menu', { timeout: 5000 })
}

/**
 * unfoldStreamFilter opens the strip that holds the stream's filter
 * fields (input.rule and its neighbours).
 *
 * Round 30 (#697) changed how that happens. The box itself --
 * `.filterline .fbox` -- is always on screen and is the disclosure:
 * clicking anywhere inside it opens the strip. The standalone
 * "Filters ▸" trigger this used to click belonged to round 8's folded
 * box (#644) and is retired, not merely hidden: FilterBar.svelte gates
 * it on FILTERS_TRIGGER_ENABLED, which is `false`, so
 * `button.fold-trigger` renders nowhere and the old click was a silent
 * no-op -- the count guard swallowed it, the strip never opened, and
 * every scenario then timed out waiting for input.rule (#667).
 *
 * Idempotent, via the box's own `open` class rather than the trigger's
 * absence: clicking an already-open box would not close it, but nor is
 * there any reason to. The mobile drawer has its own trigger and no
 * .filterline, hence the count guard rather than a bare click.
 */
export async function unfoldStreamFilter(page) {
  const box = page.locator('.filterline .fbox')
  if (!(await box.count())) return
  if (await box.evaluate((el) => el.classList.contains('open'))) return
  // Click the always-present hint input, not the box's own bounding-box
  // centre. `.fbox` is a flex-wrap row (FilterBar.svelte) whose content
  // shifts with the active filter chips, and FilterPresetsMenu's `.saved`
  // root -- pinned to the box's right end -- calls stopPropagation() on
  // every click inside it, so reaching for a saved filter doesn't also
  // unfold the strip (same reasoning as each chip's own `.chip-x`). Once
  // enough chips are active the row can wrap or shift far enough that a
  // plain box.click() lands in that dead zone: the click is swallowed,
  // the box never opens, and whatever comes next times out waiting for
  // input.rule -- live-waterfall's third boundary/carrier handoff (three
  // chips: interface, chain, port) is exactly the shape that moves the
  // centre point onto `.saved`. `.fbtype` (flex:1, min-width 60px) is the
  // one part of the box that never stops that propagation -- the
  // "genuine control" FilterBar.svelte's own comment names it as.
  await box.locator('input.fbtype').click()
  // #1246: that click also opens the token bar's field menu, which hangs
  // over the strip and the first rows of the table until focus leaves
  // the box or something outside it is clicked -- exactly as it does for
  // an operator. A scenario that unfolds the strip wants the strip, not
  // the menu, so hand focus on to the strip's own rule field: a click
  // inside the bar keeps the strip open (FilterBar's onWindowClick) and
  // closes the menu (its onBoxFocusOut). Without this, the next click on
  // a row hits a menu item instead (live-stream-table, 2026-09-16).
  const rule = page.locator('input.rule')
  await rule.waitFor({ state: 'visible', timeout: 15000 })
  await rule.click()
}

/**
 * The theme's own dock (ThemeParts.dock, drawn by themes/ThemeDock.svelte), found by what it carries for every place of
 * the app: `[data-dock-place="<id>"]`, with the place's name in `[data-tip]`. At any width it is one `nav`: above 700 px
 * a place per deck card (id = the card's key), at 700 px and under one per group of the bottom bar (id = the group's
 * name). The theme's own extra places carry no `data-dock-place`, so a list of the places is the app's places alone.
 * Where no theme supplies a dock, the app draws its own rail (`nav.roll-rail`, `button.rail-name`) and bottom bar
 * (`nav.bottom-bar`, `button.group-btn`); every helper below works for both.
 */
export const PLACE = '[data-dock-place]'
const DOCK_NAV = `nav:has(${PLACE})`

/** Waits for the app's navigation: its own rail or bottom bar, or the theme's dock that stands in for them. */
export async function navReady(page, { timeout = 20000 } = {}) {
  await page.waitForSelector(`nav.roll-rail, nav.bottom-bar, ${PLACE}`, { state: 'attached', timeout })
}

/** True while a theme's dock stands in for the app's own rail and bottom bar. */
export async function hasDock(page) {
  return (await page.locator(PLACE).count()) > 0
}

// Run in the page. The dock is away (tucked to its blob) while the blob is what the pointer can reach: drawn, opaque
// and not click-through. Out, the blob is not drawn (above 700 px) or is clear and click-through (at the foot).
const blobShown = () => {
  const b = document.querySelector('[data-dock-blob]')
  if (!b) return false
  const c = getComputedStyle(b)
  return c.display !== 'none' && c.visibility !== 'hidden' && c.pointerEvents !== 'none' && Number(c.opacity) > 0.5
}
const blobGone = () => {
  const b = document.querySelector('[data-dock-blob]')
  if (!b) return true
  const c = getComputedStyle(b)
  return c.display === 'none' || c.visibility === 'hidden' || c.pointerEvents === 'none' || Number(c.opacity) <= 0.5
}

/**
 * Waits until it is known whether a theme supplies a dock (see the notes inside), then says. The app draws its own
 * rail until the theme's parts have loaded, so a read taken at once can take a dock still loading for none.
 */
export async function dockSettled(page) {
  // Straight after a reload the app may not have mounted: wait for its
  // navigation, then, under a theme, for the dock to be set up, so an
  // unmounted dock is never taken for no dock at all. The app draws its own
  // rail until the theme's parts have loaded, so the rail alone proves nothing.
  await navReady(page)
  // A theme, meaning a theme that is not the default: since #1780 step 6a the
  // attribute is always there, so its presence no longer tells the two apart.
  // Atlas has no dock of its own, so waiting 2 s for a dock that never
  // arrives would cost that on every call under the default. A null reads as
  // the default too, so the one window where boot.js has not run yet costs no
  // more than it did before 6a.
  if (
    await page.evaluate(() => {
      const id = document.documentElement.getAttribute('data-theme')
      return id !== null && id !== 'atlas'
    })
  ) {
    await page.waitForSelector(PLACE, { state: 'attached', timeout: 2000 }).catch(() => {})
  }
  return hasDock(page)
}

/**
 * dockOut brings a theme's dock out and holds it there, as a person does
 * before using it (#1740). Call it before every click on the roll rail or
 * the bottom bar. Where no theme supplies a dock (Atlas II: no
 * [data-dock-place] anywhere) it does nothing.
 *
 * Under a theme's dock the dock goes away a moment after the page loads and
 * after the pointer leaves it; away it is clipped to the blob and takes no
 * pointer, so a click on a place lands on the deck card under it and
 * Playwright waits out its whole timeout -- the pack leg's 53 scenarios that
 * died in goTo (#1692). A person rests the pointer on the blob, which brings
 * it out; then the dock grows from the blob (the theme's stylesheet, a clip-path
 * move), and until that move ends a place outside the growing clip is not
 * under the pointer yet. So: rest on the blob until it is gone (the dock is
 * out), wait for the dock's own transitions to end, then rest the pointer on
 * the dock, which holds it out until the pointer leaves.
 */
export async function dockOut(page) {
  // Straight after a reload the app may not have mounted: wait for its
  // navigation, then, under a theme, for the dock to be set up, so an
  // unmounted dock is never taken for no dock at all. The app draws its own
  // rail until the theme's parts have loaded, so the rail alone proves nothing.
  if (!(await dockSettled(page))) return
  const dock = DOCK_NAV
  for (let attempt = 1; ; attempt++) {
    if (await page.evaluate(blobShown)) {
      // The blob shows only while the dock is away (and the dock opens on a
      // pointer anywhere on it), so rest on it as a user does, with no force:
      // if the dock has come out meanwhile the hover just fails and the blob
      // is read again.
      await page.hover('[data-dock-blob]', { timeout: 2000 }).catch(() => {})
      await page.waitForFunction(blobGone, null, { timeout: 3000 }).catch(() => {})
    }
    if (await page.evaluate(blobGone)) {
      await page.waitForFunction(
        (s) => {
          const el = document.querySelector(s)
          return !!el && el.getAnimations().every((a) => a.playState !== 'running')
        },
        dock,
        { timeout: 5000 },
      )
      // Hovering checks, as a click does, that the dock is what is under the
      // pointer. If something else is over the dock's middle, the dock is
      // still out: the caller's own click judges whether its place is reachable.
      const held = await page.locator(dock).hover({ timeout: 3000 }).then(() => true, () => false)
      if ((await page.evaluate(blobGone)) && (held || attempt === 3)) return
    }
    if (attempt === 3) throw new Error(`dockOut: the dock (${dock}) did not come out in 3 tries; blob shown: ${await page.evaluate(blobShown)}`)
    // Off the blob, so the next rest on it is a new arrival.
    await page.mouse.move(0, 0)
  }
}

/**
 * dockAway is what a person does after using the dock: move the pointer to
 * whatever they click next. The open dock is held out while the pointer is on
 * it and, as the top dock, lies over a banner's controls (reload, `details`)
 * until it tucks. So move the pointer off the dock, to the bottom-left
 * corner, which holds no control under the top dock. With `wait` (the
 * default), also wait for the dock to tuck (its blob shows); goTo passes
 * wait:false, as it only needs the pointer off. Where no theme supplies a
 * dock (Atlas II) it does nothing.
 */
export async function dockAway(page, { wait = true } = {}) {
  if (!(await hasDock(page))) return
  const h = await page.evaluate(() => window.innerHeight)
  await page.mouse.move(4, h - 4)
  if (wait) {
    await page.waitForFunction(blobShown, null, { timeout: 8000 })
  }
}

/**
 * dockTucked says whether the theme's dock is away: true while it is tucked to its blob. False where the dock is out,
 * and where no theme supplies one (the app's own rail and bar do not tuck).
 */
export async function dockTucked(page) {
  return (await hasDock(page)) && (await page.evaluate(blobShown))
}

/**
 * The opacity of the app's navigation (the deck's roll rail, or the theme's dock that stands in for it) as a string,
 * or 'missing'. The setup journey holds it at 0 until its last beat.
 */
export async function navOpacity(page) {
  return page.evaluate((sel) => {
    const nav = document.querySelector(sel)?.closest('nav') ?? document.querySelector('.deck-shell .roll-rail')
    return nav ? getComputedStyle(nav).opacity : 'missing'
  }, PLACE)
}

/**
 * The deck's places by name, as they stand in the page: the roll rail's names, or under a theme's dock its places
 * (above 700 px a card each; at 700 px and under a bottom-bar group each). Waits up to `timeout` for the navigation to
 * be drawn first. In the order drawn.
 */
export async function placeNames(page, { timeout = 15000 } = {}) {
  await page.waitForSelector(`.roll-rail .rail-name, ${PLACE}`, { state: 'attached', timeout })
  return page.evaluate((sel) => {
    const dock = [...document.querySelectorAll(sel)]
    if (dock.length) return dock.map((e) => e.getAttribute('data-tip') ?? '')
    return [...document.querySelectorAll('.roll-rail .rail-name')].map((e) => e.textContent.trim())
  }, PLACE)
}

/**
 * The names of the places marked as the page's own: aria-current="page" on the dock's places or the roll rail's names
 * (and the bottom bar's one-page groups). One at a time, as the deck is on one card.
 */
export async function currentPlaces(page) {
  return page.evaluate((sel) => {
    const dock = [...document.querySelectorAll(sel)]
    if (dock.length) return dock.filter((e) => e.getAttribute('aria-current') === 'page').map((e) => e.getAttribute('data-tip') ?? '')
    return [...document.querySelectorAll('.roll-rail .rail-name[aria-current="page"], .bottom-bar .group-btn[aria-current="page"] .label')].map((e) => e.textContent.trim())
  }, PLACE)
}

/** Waits until the deck's place named `name` is the page's own (see currentPlaces). */
export async function waitForPlace(page, name, { timeout = 5000 } = {}) {
  await page.waitForFunction(
    ([sel, want]) => {
      const dock = [...document.querySelectorAll(sel)]
      const own = dock.length
        ? dock.find((e) => e.getAttribute('aria-current') === 'page')?.getAttribute('data-tip')
        : document.querySelector('.roll-rail .rail-name[aria-current="page"], .bottom-bar .group-btn[aria-current="page"] .label')?.textContent.trim()
      return own === want
    },
    [PLACE, name],
    { timeout },
  )
}

/** Every place of the deck as a locator: the dock's, or the roll rail's names. */
export function allPlaces(page) {
  return page.locator(PLACE).or(page.locator('.roll-rail .rail-name'))
}

/**
 * The name of the place the page is on, or null. The dock marks it with its lozenge (`[data-dock-loz]`, whose
 * `data-at` is the place's position); the app's own rail with aria-current on a name, and its bottom bar on a
 * one-page group.
 */
export async function currentPlace(page) {
  return page.evaluate((sel) => {
    const dock = [...document.querySelectorAll(sel)]
    if (dock.length) {
      const at = document.querySelector('[data-dock-loz]')?.getAttribute('data-at')
      return at === null || at === undefined ? null : (dock[Number(at)]?.getAttribute('data-tip') ?? null)
    }
    const own = document.querySelector(
      '.roll-rail .rail-name[aria-current="page"], .bottom-bar .group-btn[aria-current="page"] .label, .bottom-bar .group-btn.current .label',
    )
    return own ? own.textContent.trim() : null
  }, PLACE)
}

/**
 * The locator of one place of the deck by its name: under a theme's dock the place whose `[data-tip]` is `name`, else
 * the roll rail's name button. Not the bottom bar: see groupButton.
 */
export function placeButton(page, name) {
  return page.locator(`${PLACE}[data-tip="${name}"]`).or(page.locator(`.roll-rail button.rail-name:text-is("${name}")`))
}

/**
 * The last place but one, for the Tab key to reach the last from: of the roll rail's names the one before the last, or
 * of a theme's dock the last place of the app, which its own extra place follows.
 */
export async function lastButOnePlace(page) {
  if (await hasDock(page)) return page.locator(PLACE).last()
  const names = page.locator('.roll-rail .rail-name')
  return names.nth((await names.count()) - 2)
}

/**
 * clickPlace presses a place of the deck by its name, as goTo does. Call dockOut first, as before any click on the dock.
 */
export async function clickPlace(page, name, options) {
  await placeButton(page, name).click(options)
}

/**
 * The bottom bar's group button at 700 px and under, by the group's name: `nav.bottom-bar .group-btn`, or under a
 * theme's dock its place. A group with a count or a broken watch speaks "<name> -- ..." as its accessible name; the
 * name itself is what it is found by.
 */
export function groupButton(page, name) {
  return page
    .locator(`${PLACE}[data-tip="${name}"]`)
    .or(page.locator('.bottom-bar .group-btn', { has: page.locator(`.label:text-is("${name}")`) }))
}

/** The bottom bar's groups that wear the broken-watch ring (the dock's places too): their names, in order. */
export async function brokenGroups(page) {
  return page.evaluate((sel) => {
    const dock = [...document.querySelectorAll(sel)]
    if (dock.length) return dock.filter((e) => e.querySelector('.icon-slot.broken')).map((e) => e.getAttribute('data-tip') ?? '')
    return [...document.querySelectorAll('.bottom-bar .group-btn')].filter((e) => e.querySelector('.icon-slot.broken')).map((e) => e.querySelector('.label').textContent.trim())
  }, PLACE)
}

/**
 * The open-flag count on a bottom-bar group (a dock place's `[data-dock-badge]`): waits until one is drawn, then gives
 * its text and the group's spoken name. The count is aria-hidden; the name says it in words.
 */
export async function groupBadge(page, { timeout = 15000 } = {}) {
  const badge = `${PLACE} [data-dock-badge], .bottom-bar .group-btn .count`
  await page.waitForFunction((sel) => (document.querySelector(sel)?.textContent ?? '').trim().length > 0, badge, { timeout })
  return page.evaluate((sel) => {
    const b = document.querySelector(sel)
    return { text: b.textContent.trim(), spoken: b.closest('button').getAttribute('aria-label') }
  }, badge)
}

/** The names of the bottom bar's groups, in order (the dock's places at 700 px and under). */
export async function groupNames(page, { timeout = 5000 } = {}) {
  await page.waitForSelector(`.bottom-bar, ${PLACE}`, { state: 'attached', timeout })
  return page.evaluate((sel) => {
    const dock = [...document.querySelectorAll(sel)]
    if (dock.length) return dock.map((e) => e.getAttribute('data-tip') ?? '')
    return [...document.querySelectorAll('.bottom-bar .group-btn .label')].map((e) => e.textContent.trim())
  }, PLACE)
}

/**
 * goTo navigates by visible label exactly as an operator does. Deck
 * scenes go via the roll rail's name buttons (or the theme's dock); everything still living
 * in the account chip's menu ("Run setup…", ...) via its menu row of
 * the same text. SCENES above is the list of the former, and is the
 * only thing that decides which route a label takes.
 *
 * After #647 that split moved: Settings, Entities and Audit log are
 * deck destinations now, and the menu keeps only theme, Run setup…,
 * change password, SSO linking, sign out and About.
 *
 * For a scene, waits until the card has actually rolled to centre --
 * appState.view flips on click, but the smooth scroll runs ~700ms and a
 * scenario reading geometry mid-roll would see a card in flight.
 */
export async function goTo(page, label, { unfold = true } = {}) {
  const scene = SCENES[label]
  if (scene) {
    await dockOut(page)
    await clickPlace(page, scene.rail)
    await dockAway(page, { wait: false })
    await page.waitForFunction(
      (c) => {
        const deck = document.querySelector('.deck')
        const el = deck?.querySelector(`.card[data-card="${c}"]`)
        if (!el) return false
        // Bounding rects, not offsetTop vs scrollTop: offsetTop is
        // measured from the offset parent, so anything above the deck
        // (the connection banner, say) shifts it and the two never agree.
        return Math.abs(el.getBoundingClientRect().top - deck.getBoundingClientRect().top) < 2
      },
      scene.card,
      { timeout: 10000 },
    ).catch(async (err) => {
      // #1011: seven scenarios died here in one run and every one of
      // them reported only "Timeout 10000ms exceeded", which cannot tell
      // the two possible causes apart -- the rail click never changed
      // the view, or the view changed and the roll never settled. Both
      // look identical in the log, and the scenario dies before printing
      // anything of its own, so the failing set names scenarios rather
      // than the one helper they share. Report the page's actual state
      // and then rethrow: behaviour on success is unchanged.
      // page.evaluate has no timeout of its own, so on a page that has
      // stopped answering it would hang and turn this 10s failure into a
      // stuck run. Race it.
      const seen = await Promise.race([
        // unref so a resolved evaluate does not leave a live timer
        // holding the process open for another five seconds.
        new Promise((r) => setTimeout(() => r({ evaluateTimedOut: true }), 5000).unref()),
        page
        .evaluate((c) => {
          const deck = document.querySelector('.deck')
          const el = deck?.querySelector(`.card[data-card="${c}"]`)
          return {
            deckPresent: !!deck,
            cardPresent: !!el,
            cards: [...(deck?.querySelectorAll('.card') ?? [])].map((n) => n.dataset.card),
            offsetFromDeckTop:
              el && deck ? el.getBoundingClientRect().top - deck.getBoundingClientRect().top : null,
          }
        }, scene.card)
        .catch((e) => ({ evaluateFailed: String(e) })),
      ])
      console.log(`  goTo("${label}") timed out waiting for card "${scene.card}": ${JSON.stringify(seen)}`)
      throw err
    })
    if (scene.tab) {
      // Round 30 (#697/#700) moved the docket's tabs into SceneBar's own
      // switcher (.switch[role="tablist"] .sw). They are still
      // `role="tab"` buttons (SceneBar.svelte:77-99), but the label now
      // sits straight in the button: the inner `.tlabel` span this used
      // to match through is gone. Ten scenarios died here, every one of
      // them before its own first assertion (#692, #667).
      await page.click(`.card[data-card="${scene.card}"] [role="tab"]:text-is("${scene.tab}")`)
    }
    // Settings loads the first time it is opened (#1414), so the card can
    // be centred with only its placeholder in it. The ingest section is
    // drawn as soon as the page itself is.
    if (scene.card === 'engineroom') await page.waitForSelector('#engineroom-ingest', { state: 'attached' })
    // Every arrival at the stream, not just the first. FilterBar's
    // `expanded` is component-local $state(false), so the card comes back
    // folded each time the deck rolls away and back -- it does not
    // remember how the last visit left it. #662 unfolded once in
    // session(), which left live-connection-states and live-waterfall
    // timing out on `input.rule` after navigating away and returning
    // (#667).
    if (scene.card === 'live' && unfold) await unfoldStreamFilter(page)
  } else {
    await openAccountMenu(page)
    // Say which label is missing, and what the menu does hold, rather
    // than letting page.click wait its full 30s and throw a bare
    // TimeoutError. That timeout kills the scenario before it prints a
    // RESULT line, so the run records a silent death and the log never
    // says why -- four scenarios were lost that way when #647 moved
    // Settings and Entities out of this menu and into the deck (#667).
    const row = page.locator(`.account .menu button.row:text-is("${label}")`)
    if ((await row.count()) === 0) {
      const rows = await page.locator('.account .menu button.row').allTextContents()
      throw new Error(
        `goTo(${JSON.stringify(label)}): no such account-menu row, and it is not a deck scene either. ` +
          `The menu holds: ${rows.map((r) => JSON.stringify(r.trim())).join(', ') || '(none)'}. ` +
          `If this destination moved into the deck, add it to SCENES in live-browser.mjs.`,
      )
    }
    await row.click()
    await page.waitForSelector('.account .menu', { state: 'detached', timeout: 5000 })
  }
}

/**
 * resetInstance puts the shared instance back to having seen nothing:
 * events, flags, matches, pushed router tables, definitions,
 * suggestions and every account's preferences record (#1283 -- the
 * fresh browser context used to give each scenario fresh preferences
 * for free) all go; accounts, sessions, devices, ingest tokens,
 * settings and the setup ledger stay (#1064, POST /api/test/reset).
 *
 * Scenarios in a shard share one instance and run in filename order, so
 * without this each one inherits whatever its siblings left -- and pays
 * for it in neutraliser rules, scenario-private interface names and
 * enough traffic to out-rank somebody else's leftovers. Pipelines 819 and
 * 820 were both that failure.
 *
 * The route exists only where the process was started with
 * MV_TEST_HOOKS=1 -- live-env.sh and live-container.sh both do. A 404 is
 * not a weaker guarantee to carry on under: it means the target is not a
 * test instance, and these scenarios sign in with fixed harness
 * credentials and some of them create accounts, mint tokens and push
 * data, so this refuses rather than risk doing that to a real mikroview.
 *
 * Returns whether a reset happened, so the caller knows to reload.
 */
async function resetInstance(page) {
  const res = await page.request.fetch(`${URL_BASE}/api/test/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
  })
  if (res.status() === 404) {
    throw new Error(
      'POST /api/test/reset answered 404 -- this is not a test instance (it was not started with MV_TEST_HOOKS=1). ' +
        'The live scenarios create accounts and tokens and push data; refusing to run them against it.',
    )
  }
  if (res.status() !== 200) {
    throw new Error(`POST /api/test/reset answered ${res.status()} -- the instance was not reset, so this run would be judging residue`)
  }
  return true
}

/**
 * A desktop window, wider than every width-dependent rule the app has:
 * the docket's 1300px narrow breakpoint (lib/viewport.svelte.ts) and the
 * stream table's starting-columns one (lib/columns.svelte.ts), which
 * #1117 moved from 1500 to 1600 -- and it is a max-width query, so 1600
 * itself is the narrow side now. 1920x1080 is the common desktop the
 * fifteen columns were re-measured against, and sits clear of both.
 *
 * Playwright's own default is 1280x720, which is below both, so a
 * scenario about a *desktop* surface has to say so rather than inherit a
 * width that now means "narrow". Pass it to session() as `viewport`; a
 * scenario testing the narrow side sets its own instead.
 */
export const DESKTOP_VIEWPORT = { width: 1920, height: 1080 }

// ---- The second step at sign-in (#1253) ----------------------------------
//
// Every local account must now hold a second factor, so the right
// password on its own no longer signs anybody in: the door asks for a
// code instead. scripts/live-env.sh enrols an authenticator-app factor
// for the admin when it stands the instance up, and exports the secret
// as MV_TOTP_SECRET precisely so this can finish the job.
//
// Kept here, in session()'s own sign-in, rather than pushed into every
// scenario: none of them are about the login door, and the two that are
// (live-passkeys.mjs and the authenticator scenarios) drive it
// themselves from a signed-out page.

const TOTP_SECRET = process.env.MV_TOTP_SECRET

// base32Decode is RFC 4648 without padding -- node has no built-in, and
// the alternative is a dependency for fifteen lines.
function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let value = 0
  const out = []
  for (const ch of s.replace(/=+$/, '').toUpperCase()) {
    const idx = alphabet.indexOf(ch)
    if (idx === -1) throw new Error(`MV_TOTP_SECRET is not base32: unexpected ${JSON.stringify(ch)}`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((value >> bits) & 0xff)
    }
  }
  return Buffer.from(out)
}

// The same RFC 6238 computation internal/auth/totp.go does: HMAC-SHA1
// of the big-endian 30-second counter, dynamic truncation, six digits.
function totpCode(secret, counter) {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const mac = createHmac('sha1', base32Decode(secret)).update(buf).digest()
  const offset = mac[mac.length - 1] & 0x0f
  const truncated = mac.readUInt32BE(offset) & 0x7fffffff
  return String(truncated % 1000000).padStart(6, '0')
}

// freshTotpCode hands back a code for a time step this instance has not
// already spent, waiting for the next one if it has to.
//
// Submitting a code that cannot work is not free, which is what makes
// this necessary rather than tidy. VerifyTOTP's replay guard refuses any
// counter already accepted, and a refused code is a *failed* login:
// handleAuthLoginFactor reserves the same LoginLimiter buckets
// handleAuthLogin does, five attempts per five minutes per account and
// per source address, released only on success. So retrying a doomed
// code three times, twice, locks the admin out of its own harness -- and
// every scenario after it fails on a 429 that has nothing to do with
// what it was testing. That is exactly how the first full-suite run
// went: 22 scenarios failed, cascading from the first few collisions.
//
// The spent counter lives in $MV_DIR, not in this process, because each
// scenario is its own node process and the guard is server-side and
// shared. scripts/live-env.sh seeds it with the counter it spent
// confirming enrolment.
const COUNTER_FILE = process.env.MV_DIR ? path.join(process.env.MV_DIR, 'totp-last-counter') : null

// The server's clock, as this harness knows it (#1202). Under the gauntlet
// library the clock POST /api/test/clock moves (Server.now) also decides
// sign-in: the authenticator-code window, session age, lockouts. So a
// scenario that advances it makes every later code worked out from the
// local Date.now() one the server refuses, for the rest of the instance's
// life. The offset is not readable before signing in (the hook is admin
// only), so whoever moves the clock -- advanceTestClock below -- writes the
// offset it got back to $MV_DIR, which `live-env.sh up` recreates empty for
// each instance. No file (hooks off, or the clock never moved) means zero,
// which is plain Date.now().
const CLOCK_OFFSET_FILE = process.env.MV_DIR ? path.join(process.env.MV_DIR, 'test-clock-offset-ms') : null
let clockOffsetMs = 0

function readClockOffsetMs() {
  if (!CLOCK_OFFSET_FILE) return clockOffsetMs
  try {
    const n = Number.parseInt(fs.readFileSync(CLOCK_OFFSET_FILE, 'utf8').trim(), 10)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/** serverNowMs is the server's idea of now, in epoch milliseconds. */
export function serverNowMs() {
  return Date.now() + readClockOffsetMs()
}

/**
 * advanceTestClock moves the server's test clock forward by a Go duration
 * ("3m"; "0s" only reads it) through POST /api/test/clock and remembers
 * how far ahead of this machine the server now is, so freshTotpCode keeps
 * producing codes the server accepts. Returns { status, now }: now is the
 * server's time as a Date, or null when the hook refused (it is absent
 * unless the instance runs with MV_TEST_HOOKS=1) -- the offset is then
 * left as it was. `request` is an APIRequestContext that is signed in as
 * the admin, e.g. page.request.
 */
export async function advanceTestClock(request, advance) {
  const res = await request.fetch(`${URL_BASE}/api/test/clock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    data: { advance },
  })
  if (res.status() !== 200) return { status: res.status(), now: null }
  const now = new Date((await res.json()).now)
  // The reply is stamped as the request was served, a few milliseconds
  // before it is read here: the error is far below a 30-second step.
  const offset = now.getTime() - Date.now()
  clockOffsetMs = offset
  if (CLOCK_OFFSET_FILE) fs.writeFileSync(CLOCK_OFFSET_FILE, String(offset))
  return { status: 200, now }
}

// A file in $MV_DIR that several processes read and write is used under a
// mkdir lock (`<file>.lock`, #1466), the same scheme as scripts/seed-demo.py,
// so the two exclude each other. A lock older than
// 30 s by its mtime is stale and removed; the value goes in through a temp
// file and a rename, so a reader never sees half a number.
async function withLock(file, fn) {
  const lock = `${file}.lock`
  for (;;) {
    try {
      fs.mkdirSync(lock)
      break
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 30000) {
          try { fs.rmdirSync(lock) } catch { /* someone else removed it */ }
          continue
        }
      } catch {
        continue // released between mkdir and stat
      }
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  try {
    return fn()
  } finally {
    try { fs.rmdirSync(lock) } catch { /* already gone */ }
  }
}

function replaceFile(file, text) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function claimStepLocked(secret) {
  return withLock(COUNTER_FILE, () => {
    const counter = Math.floor(serverNowMs() / 1000 / 30)
    let spent = -1
    try {
      spent = Number.parseInt(fs.readFileSync(COUNTER_FILE, 'utf8').trim(), 10)
    } catch {
      spent = -1
    }
    if (Number.isFinite(spent) && counter <= spent) return null
    replaceFile(COUNTER_FILE, String(counter))
    lastMintedCounter = counter
    return totpCode(secret, counter)
  })
}

// --- The admin's known browser (#1446) ------------------------------------
//
// A sign-in from a browser the account does not remember is held. Every
// scenario opens a new browser and signs in as the one admin, so without
// this each of them would be held. They share one remembered browser
// instead: the server knows it by the gate_known_browser cookie, which
// `live-env.sh up` leaves in its curl jar, $MV_DIR/admin.cookies.
//
// Each sign-in, and each password change, replaces the cookie's value and
// forgets the old one, so the new value is written back after a sign-in
// and again in done(). scripts/seed-demo.py uses the same file and lock.
// The value lets a password and code through, so it is never printed.
const KNOWN_BROWSER = 'gate_known_browser'
const ADMIN_JAR = process.env.MV_DIR ? path.join(process.env.MV_DIR, 'admin.cookies') : null

// The contexts the admin signed in from. A made account's context is not
// one: its cookie names another account's browser.
const adminContexts = new Set()

// The jar is curl's Netscape format: seven tab-separated fields, with
// #HttpOnly_ in front of the host for an HttpOnly cookie.
function knownBrowserLine(text) {
  const lines = text.split('\n')
  const at = lines.findIndex((l) => l.split('\t')[5] === KNOWN_BROWSER)
  return { lines, at, fields: at < 0 ? null : lines[at].split('\t') }
}

/**
 * carryKnownBrowser makes a context the admin's remembered browser, for
 * the host of `url`. Call it right before the request that completes the
 * sign-in. Does nothing without a jar or a cookie in it.
 */
async function carryKnownBrowser(context, url) {
  adminContexts.add(context)
  if (!ADMIN_JAR || !fs.existsSync(ADMIN_JAR)) return
  const { fields } = await withLock(ADMIN_JAR, () => knownBrowserLine(fs.readFileSync(ADMIN_JAR, 'utf8')))
  if (!fields) return
  const { hostname } = new URL(url)
  // A browser several accounts use carries a token for each, so the ones
  // this context already has stay, after the admin's.
  const own = (await context.cookies(new URL('/api/auth', url).href)).find((c) => c.name === KNOWN_BROWSER)
  const tokens = new Set([...fields[6].trim().split('.'), ...(own ? own.value.split('.') : [])])
  await context.addCookies([
    {
      name: KNOWN_BROWSER,
      value: [...tokens].slice(0, 4).join('.'),
      domain: hostname,
      path: '/api/auth',
      expires: Number(fields[4]),
      httpOnly: true,
      secure: fields[3] === 'TRUE',
      sameSite: 'Lax',
    },
  ])
}

/**
 * keepKnownBrowser writes the newest value the admin's contexts hold back
 * to the jar. The newest is the one that expires last: the server gives
 * each the same lifetime from the moment it is set.
 */
async function keepKnownBrowser() {
  if (!ADMIN_JAR || !fs.existsSync(ADMIN_JAR)) return
  const held = []
  for (const context of adminContexts) {
    // A context the scenario has closed has no cookies to read; its
    // sign-in was already written back.
    const cookies = await context.cookies().catch(() => [])
    held.push(...cookies.filter((c) => c.name === KNOWN_BROWSER))
  }
  const newest = held.sort((a, b) => b.expires - a.expires)[0]
  if (!newest) return
  await withLock(ADMIN_JAR, () => {
    const { lines, at, fields } = knownBrowserLine(fs.readFileSync(ADMIN_JAR, 'utf8'))
    const expires = Math.floor(newest.expires)
    // Another process signed in since: its value is the live one.
    if (fields && Number(fields[4]) > expires) return
    const line = [
      fields?.[0] ?? `#HttpOnly_${newest.domain}`,
      'FALSE',
      newest.path,
      newest.secure ? 'TRUE' : 'FALSE',
      expires,
      KNOWN_BROWSER,
      newest.value,
    ].join('\t')
    if (at < 0) lines.splice(lines.at(-1) === '' ? -1 : lines.length, 0, line)
    else lines[at] = line
    replaceFile(ADMIN_JAR, lines.join('\n'))
  })
}

// The time step the last code freshTotpCode handed back was minted for, so a
// refusal can say which one (never the code or the secret).
let lastMintedCounter = null

export async function freshTotpCode(secret) {
  for (;;) {
    if (COUNTER_FILE) {
      const code = await claimStepLocked(secret)
      if (code !== null) return code
    } else {
      lastMintedCounter = Math.floor(serverNowMs() / 1000 / 30)
      return totpCode(secret, lastMintedCounter)
    }
    // +1s so the server's clock has certainly crossed the boundary too.
    await new Promise((r) => setTimeout(r, 30000 - (serverNowMs() % 30000) + 1000))
  }
}

// completeFactorOverApi finishes a sign-in made with fetch rather than
// through the screen -- POST /api/auth/login answers 200 with a
// pending-factor body, not a session, for any account holding a factor,
// which since #1253 is every local account. Exported because one
// scenario (live-change-password.mjs) signs a second, genuinely
// separate client in to watch it be signed out again.
//
// Retries across time steps for the same reason completeSecondFactor
// does: one code, one sign-in, and a second attempt inside the same
// 30-second window is refused as a replay.
export async function completeFactorOverApi(context, urlBase = URL_BASE) {
  if (!TOTP_SECRET) {
    throw new Error('completeFactorOverApi needs MV_TOTP_SECRET -- run `eval "$(scripts/live-env.sh up)"`')
  }
  const code = await freshTotpCode(TOTP_SECRET)
  await carryKnownBrowser(context, urlBase)
  const res = await context.request.fetch(`${urlBase}/api/auth/login/factor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
    data: { code },
  })
  // Not retried, for the reason completeSecondFactor gives: the code was
  // already known-unspent, so a refusal is a fault worth surfacing rather
  // than an attempt worth spending.
  if (res.status() !== 200) return false
  await keepKnownBrowser()
  return true
}

// Waits for whichever of the two outcomes the password produced, so a
// server without the door costs nothing here rather than a fixed
// timeout: either the app is already up, or the code box is.
//
// Exported for #1335's pattern B: a scenario that signs the admin in
// with its own page.fill calls, in a page session() did not create (a
// second browser context, or a hand-rolled signInHere()), stops at
// exactly the step session() would otherwise finish for it. The admin
// already holds an active factor from `scripts/live-env.sh up`, so this
// is always the completing-an-existing-factor half, keyed to
// MV_TOTP_SECRET like every other call here -- never the enrolling half,
// which is enrolFactorAndSignIn below.
export async function completeSecondFactor(page) {
  const codeBox = 'input[autocomplete="one-time-code"]'
  // Which of the two outcomes the password produced is decided by which
  // wait wins, not by asking afterwards. page.isVisible() answers from
  // the DOM as it stands at that instant, and the auth screen re-renders
  // as it swaps the password step for the code step -- so a check made
  // between the wait and the render said "no code box" for a code box
  // that was about to appear, and sign-in was skipped. Intermittent, and
  // the same trap live-passkeys.mjs hit.
  const outcome = await Promise.race([
    page.waitForSelector(codeBox, { timeout: 20000 }).then(
      () => 'factor',
      () => 'gave-up',
    ),
    page.waitForSelector('#main-content', { timeout: 20000 }).then(
      () => 'signed-in',
      () => 'gave-up',
    ),
  ])
  if (outcome === 'signed-in') {
    if (adminContexts.has(page.context())) await keepKnownBrowser()
    return
  }
  if (outcome === 'gave-up') {
    // No code box, but the step may still be here leading with a
    // passkey: an account holding both factors offers whichever suits
    // the origin first, and passkeys win wherever they are usable (a
    // scenario driving MV_PUBLIC_URL, say). The switch back to the
    // authenticator app is a plain button on that screen, and this
    // harness always has the secret, never a virtual authenticator.
    const toApp = page.locator('button:has-text("Use your authenticator app instead")')
    if (!(await toApp.count())) return
    await toApp.first().click()
    if (
      !(await page
        .waitForSelector(codeBox, { timeout: 10000 })
        .then(() => true)
        .catch(() => false))
    ) {
      return
    }
  }
  if (!TOTP_SECRET) {
    throw new Error(
      'sign-in stopped at the second-factor step but MV_TOTP_SECRET is unset -- ' +
        're-run `eval "$(scripts/live-env.sh up)"`, which enrols the factor and exports it',
    )
  }

  // Retried across time steps, because one authenticator code is good
  // for exactly one sign-in. VerifyTOTP's replay guard
  // (TOTPLastCounter, internal/auth/store.go) refuses any counter it
  // has already accepted, and it advances on every success -- so a
  // second sign-in inside the same 30-second window is refused however
  // correct the code is. Two scenarios in a row do exactly that, and so
  // does the very first one after live-env.sh enrols the factor, since
  // confirming enrolment burns that window's code too.
  //
  // Nothing here can shorten the wait: the server accepts a code only
  // within one step of its own clock, so there is no "next" code to
  // reach for -- the only thing that helps is the window turning over.
  // Costs nothing when the window has already moved on, which is the
  // common case for anything but a fast scenario following another.
  const code = await freshTotpCode(TOTP_SECRET)
  // After the code, which can take 30 seconds to come: another process may
  // have signed in, and replaced the cookie, in that time.
  await carryKnownBrowser(page.context(), page.url())
  await page.fill(codeBox, code)
  await page.click('button[type="submit"]')
  const signedIn = await page
    .waitForSelector('#main-content', { timeout: 15000 })
    .then(() => true)
    .catch(() => false)
  // Deliberately not retried. freshTotpCode already guarantees an unspent
  // counter, so a refusal here needs looking at (the message below lists
  // the causes), and trying again would only spend the account's
  // five-per-five-minutes allowance on it and turn one broken scenario
  // into every later one failing on a 429.
  if (!signedIn) {
    if (await page.locator('p.held').count()) {
      throw new Error(
        'the admin sign-in was held: the gate_known_browser cookie in $MV_DIR/admin.cookies is not one ' +
          'the account remembers; re-run `eval "$(scripts/live-env.sh up)"`',
      )
    }
    const offset = readClockOffsetMs()
    throw new Error(
      'the second-factor step refused a fresh, unspent code from MV_TOTP_SECRET. Possible causes: ' +
        '(1) the exported secret and the enrolled factor have drifted apart, or the factor was cleared ' +
        '-- re-run `eval "$(scripts/live-env.sh up)"`; ' +
        '(2) the code went stale on the way: it was minted for a 30-second step that had passed ' +
        'by the time the server checked it; ' +
        "(3) the server's clock has moved from this harness's (a scenario or hook advanced it without " +
        'the offset being recorded in $MV_DIR/test-clock-offset-ms). ' +
        `The code was minted for counter ${lastMintedCounter}; this harness takes the server's clock to be ` +
        `${new Date(serverNowMs()).toISOString()} (the local clock ${offset >= 0 ? 'plus' : 'minus'} ${Math.abs(offset)} ms), ` +
        `which is counter ${Math.floor(serverNowMs() / 1000 / 30)} now.`,
    )
  }
  await keepKnownBrowser()
}

/**
 * enrolFactorAndSignIn finishes signing in an account that has just been
 * created through the people list and holds no second factor at all --
 * #1335's pattern A. Call it right after filling and submitting that
 * account's own sign-in form: an account with no factor gets a real
 * session cookie immediately (handleAuthLogin only withholds one for an
 * account that already has a factor to check), so the forced-enrolment
 * door is now the only thing standing between that page and #main-content,
 * restricting it to the four routes AuthEnrolFactor.svelte itself drives.
 *
 * Drives those same routes directly with page.request rather than
 * clicking through the screen -- the same reasoning completeFactorOverApi
 * uses for the login half. There is no MV_TOTP_SECRET for an account
 * this helper just found out exists: POST /api/auth/totp/enrol mints a
 * fresh secret server-side and hands it back, and that response is the
 * only place it exists, so it is threaded straight into freshTotpCode as
 * a plain local value rather than read from the admin's env var.
 *
 * password is the account's own sign-in password, just typed into the
 * form this helper is called right after -- #1418/#1422 gate
 * totp/enrol on it the same way handleAuthPasskeyDelete already gated
 * removal, so a session cookie alone is no longer enough to mint this
 * account's first factor.
 *
 * Not retried, for the reason freshTotpCode's own comment gives: a
 * refused code is a spent login attempt against the same five-per-five-
 * minutes budget every other sign-in shares.
 *
 * Returns the new factor's secret, for a scenario that signs the same
 * account in again (freshTotpCode).
 */
export async function enrolFactorAndSignIn(page, password, urlBase = URL_BASE) {
  const call = (path, data) =>
    page.request.fetch(`${urlBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
      ...(data ? { data } : {}),
    })

  // The click that submitted the password form only starts that
  // request; calling the enrol route before the browser has actually
  // received and stored its Set-Cookie races the login itself; and
  // page.request shares the page's own cookie jar, not the login
  // fetch's promise, so nothing else here would surface that race. Wait
  // for the one screen an account with no factor can possibly land on
  // (AuthEnrolFactor.svelte's own top-level element) so the session
  // cookie is certainly already set by the time the fetch below sends it.
  await page.waitForSelector('main.door', { timeout: 15000 })

  const enrolRes = await call('/api/auth/totp/enrol', { password })
  if (enrolRes.status() !== 200) {
    throw new Error(`POST /api/auth/totp/enrol answered ${enrolRes.status()} -- cannot enrol a factor for this account`)
  }
  const { secret } = await enrolRes.json()

  const confirmRes = await call('/api/auth/totp/confirm', { code: await freshTotpCode(secret) })
  if (confirmRes.status() !== 200) {
    throw new Error(`POST /api/auth/totp/confirm answered ${confirmRes.status()} -- the fresh code was refused`)
  }
  // gauntlet holds the first factor until the person says the recovery
  // codes are saved (#1202): the confirm answer carries
  // pendingConfirmation: true, and the door stays shut until
  // POST /api/auth/recovery-codes/confirm. The codes themselves are not
  // needed here. An older backend leaves the field out and the door is
  // already open.
  if ((await confirmRes.json().catch(() => ({}))).pendingConfirmation === true) {
    const codesRes = await call('/api/auth/recovery-codes/confirm', {})
    if (codesRes.status() !== 200) {
      throw new Error(`POST /api/auth/recovery-codes/confirm answered ${codesRes.status()} -- the recovery codes were not confirmed`)
    }
  }

  // The two fetches above changed the session's own state, not anything
  // the already-rendered page knows about -- AuthEnrolFactor's own
  // enter() re-checks the session the same way after a click; a reload
  // does the same thing here without needing a signed-in instance of the
  // Svelte app to drive by hand.
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('#main-content', { timeout: 15000 })
  return secret
}

/**
 * turnOnCityView saves the signed-in account's choice to see the city
 * (#1623). The app reads preferences at start-up, so reload afterwards.
 */
export async function turnOnCityView(page) {
  const res = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { cityView: true } })
  if (res.status !== 204) throw new Error(`turning the city view on answered ${res.status}: ${res.text}`)
}

/**
 * The theme pack's leg (#1692, #1764; spec 1763 sections 4 and 11): MV_THEME_LEG
 * (an installed pack's id, or `pack` for the one installed) runs every scenario
 * with that pack's theme as the signed-in account's, at MV_THEME_VARIANT (one
 * of the pack's live/legs.json variants; unset is its default).
 * scripts/run-scenarios.sh checks the values before any scenario starts; this
 * refuses them again for a scenario run by hand. `leg` is { id, variant,
 * traits }, the traits the pack's legs.json declares; null for the normal
 * Atlas II pass. A scenario branches on a trait, never on a pack's id.
 */
const legPack = (() => {
  const value = process.env.MV_THEME_LEG || ''
  if (value === '') return null
  const pack = resolveLeg(value)
  const variant = process.env.MV_THEME_VARIANT || pack.default
  if (!(variant in pack.variants)) {
    throw new Error(`MV_THEME_VARIANT must be one of ${Object.keys(pack.variants).join(', ')} for ${pack.id}, got ${JSON.stringify(variant)}`)
  }
  return { pack, variant }
})()
export const leg = legPack && Object.freeze({ id: legPack.pack.id, variant: legPack.variant, traits: Object.freeze({ ...legPack.pack.traits }) })

/**
 * applyLeg stores the leg's theme for the signed-in account (uiTheme) and
 * sets this browser's local copy of the choice, so the next load is the pack's
 * from its first frame; then the pack's own live/setup.mjs stores its settings
 * for the variant. Reload afterwards. Called by session() alone, after the
 * instance reset (which clears every preferences record), so no scenario has to.
 */
async function applyLeg(page) {
  const res = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { uiTheme: leg.id } })
  if (res.status !== 204) throw new Error(`the ${leg.id} leg: storing the theme answered ${res.status}: ${res.text}`)
  const { setup } = await import(setupPath(legPack.pack))
  await setup({
    variant: leg.variant,
    // the pack's own record, under its id
    setSettings: async (record) => {
      const r = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { [leg.id]: record } })
      if (r.status !== 204) throw new Error(`the ${leg.id} leg: storing its settings answered ${r.status}: ${r.text}`)
    },
    // the account's own picture (bytes and their type), as the theme's upload sends it
    uploadBackground: async (bytes, type) => {
      const r = await page.request.put(`${URL_BASE}/api/me/background`, { headers: { ...REQUESTED_WITH, 'Content-Type': type }, data: bytes })
      if (r.status() !== 204 && r.status() !== 200) throw new Error(`the ${leg.id} leg: uploading the picture answered ${r.status()}`)
    },
  })
  await page.evaluate((t) => localStorage.setItem('mikroview.theme', t), leg.id)
}

/**
 * session launches a browser and signs in, returning a live page.
 *
 * Its own landing default is 'stream' (#616 retired #544's interim --
 * the fall is the real landing page now, not Stream) so that every
 * scenario written against the old landing keeps working unmodified:
 * session() signs in, then navigates to Stream itself before returning,
 * exactly where those scenarios already assume they start. Pass
 * `landing: 'fall'` (live-fall.mjs's own case) to stay on the fall
 * instead of being moved off it.
 *
 * `routes` is [pattern, handler] pairs for page.route, registered before
 * the first load: the app reads some endpoints once at sign-in and keeps
 * what it got (wizardState.refresh() for /api/setup/status is the worked
 * example), so a mock registered after session() returns is too late for
 * that read. Pair it with `mocksApi` so the service worker stays out.
 *
 * `cityView: true` turns the city view on for the account first. It is an
 * opt-in, off for a new account (#1623), and the reset below clears it, so
 * a scenario that drives a city stop has to ask for it.
 *
 * `hasTouch: true` gives the page a touch screen (#1813), for a scenario that
 * drives real touch points through CDP's Input.dispatchTouchEvent.
 */
export async function session({
  dismissSetup = true,
  landing = 'stream',
  unfoldFilter = true,
  keep = false,
  viewport = undefined,
  mocksApi = false,
  routes = [],
  cityView = false,
  hasTouch = false,
} = {}) {
  browser = await launchBrowser()
  // ignoreHTTPSErrors, because the certificate under test is one
  // mikroview generated for itself seconds ago -- self-signed, with no
  // chain to verify against.
  //
  // Needed only since the container environment arrived: live-env.sh
  // serves plain HTTP on loopback, so this never came up, and all
  // fifteen scenarios failed at page.goto with ERR_CERT_AUTHORITY_INVALID
  // the first time they were pointed at the image, which serves HTTPS as
  // it ships. Accepting the certificate is right here and is not a hole:
  // whether a *router* should trust it is a different question, and one
  // live-routeros.sh's `trust` step covers properly against real
  // RouterOS rather than by waving it through.
  // The viewport is set on the page rather than after it, because two of
  // the app's width rules are read once at module load (the stream's
  // starting column set is the worked example) -- a resize afterwards
  // would arrive too late to decide them.
  // mocksApi, for a scenario that answers an /api route itself with
  // page.route: once the app's service worker controls the page, an
  // /api request is fetched by the worker, and only Chromium lets
  // Playwright's routes see a worker's fetches -- under WebKit the mock
  // never fires and the real server answers (the wizard's own
  // source-split scenario saw the real router where it had mocked a
  // split one). Keeping
  // the worker out of that scenario's context is what makes the mock
  // hold on every engine; the app runs the same without one.
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    ...(viewport ? { viewport } : {}),
    ...(mocksApi ? { serviceWorkers: 'block' } : {}),
    // A touch screen (#1813): the context reports touch points and sends pointer events of type touch.
    ...(hasTouch ? { hasTouch: true } : {}),
  })
  const consoleErrors = []
  // completeSecondFactor's own comment ("Deliberately not retried") is
  // why nothing here needs to blanket-ignore console errors during
  // sign-in any more: freshTotpCode already guarantees the code it
  // submits is unspent, so there is no doomed-retry 401 for this window
  // to hide. A console error during sign-in now is exactly as real a
  // fault as one anywhere else, so it is recorded like any other -- the
  // four named filters below are the only exceptions, and each is a
  // specific, understood message from the browser engine itself, not
  // from the app.
  // A failed resource load logs "Failed to load resource: ... 401" with no
  // URL in its text; remember each 4xx/5xx response's method and URL so the
  // recorded error can name it. Adds the URL only, never hides an error.
  const failedUrls = new Map()
  page.on('response', (r) => {
    if (r.status() >= 400) failedUrls.set(r.url(), `${r.request().method()} ${r.status()} ${r.url()}`)
  })
  const record = (text, url) => {
    if (isUntrustedCertServiceWorkerError(text)) return
    if (isNavigationCancelledFetch(text)) return
    if (isScreenshotStyleRefusal(text)) return
    if (isResizeObserverLoopNotice(text)) return
    // The own-picture 404 allowance (#1692): a theme asks for the account's own
    // background picture and none uploaded answers 404. That URL and status only.
    if (url && /status of 404\b/.test(text) && /\/api\/me\/background(\?|$)/.test(url)) return
    consoleErrors.push(url ? `${text} [${failedUrls.get(url) ?? url}]` : text)
  }
  page.on('pageerror', (e) => record(String(e)))
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    // location().url is set for a failed resource load, empty otherwise.
    const url = /Failed to load resource/.test(m.text()) ? m.location().url : ''
    record(m.text(), url)
  })

  for (const [pattern, handler] of routes) await page.route(pattern, handler)

  // Here as well as in completeSecondFactor: an account without a
  // second factor is judged at the password.
  await carryKnownBrowser(page.context(), URL_BASE)
  await page.goto(URL_BASE, { waitUntil: 'networkidle' })
  await page.fill('input[autocomplete="username"]', USER)
  await page.fill('input[autocomplete="current-password"]', PASS)
  await page.click('button[type="submit"]')
  await completeSecondFactor(page)
  // #main-content is the one marker present on every signed-in view
  // (App.svelte wraps all of them in it) -- unlike the old `input.rule`
  // wait, it does not assume which view is the landing page.
  await page.waitForSelector('#main-content', { timeout: 15000 })

  // Signed in: the first moment an admin request can reset. Once per
  // process -- a scenario that opens a second session is opening a
  // second tab on its own instance, not starting again. keep: true opts
  // out for a scenario that deliberately wants what a sibling left
  // behind.
  //
  // The shell has already fetched the stream by now, so the page is
  // reloaded after a reset or it goes on showing what was cleared.
  const wasReset = !keep && !sessionOpened && (await resetInstance(page))
  if (cityView) await turnOnCityView(page)
  // The pack's leg, applied on every session, so a scenario that signed out
  // or reset the theme last time starts the next one on the pack's theme again.
  if (leg) await applyLeg(page)
  if (wasReset || cityView || leg) {
    await page.reload({ waitUntil: 'networkidle' })
    await page.waitForSelector('#main-content', { timeout: 15000 })
  }
  sessionOpened = true

  // Before anything else touches the page: a first-run instance layers
  // the setup modal over the shell, and every scenario but the wizard's
  // own wants it out of the way. See dismissSetupWizard.
  if (dismissSetup) await dismissSetupWizard(page)

  if (landing === 'stream') {
    await goTo(page, 'Stream', { unfold: unfoldFilter })
    // Wait for whichever shape was asked for. A scenario that opted out
    // is testing the closed box itself, so waiting for input.rule would
    // both time out and destroy the state under test.
    //
    // The closed shape is the always-present type-ahead input inside the
    // box (#697). It is not `button.fold-trigger`: that control is
    // retired, so waiting for it timed out for every scenario that
    // opted out, exactly as the open shape did for the rest (#667).
    await page.waitForSelector(unfoldFilter ? 'input.rule' : '.filterline input.fbtype', { timeout: 15000 })
  }

  return { page, consoleErrors }
}

/**
 * waitForStreamRows waits for the Stream card to have rendered at least
 * `n` event rows. Feed first, then call this: session() used to do it
 * from a `waitForEvents` option, back when scenarios fed before signing
 * in (#1065).
 *
 * Scoped to the Stream card: the deck (#616) keeps neighbouring cards
 * mounted, and their scenes render .row elements of their own, so a bare
 * .row count can be satisfied before any event has rendered.
 */
export async function waitForStreamRows(page, n, { timeoutMs = 20000 } = {}) {
  await page.waitForFunction(
    (want) => document.querySelectorAll('.card[data-card="live"] .row').length >= want,
    n,
    { timeout: timeoutMs },
  )
}

/**
 * waitForFlag waits for a flag against `target` to exist on the server,
 * and returns what it found. Call it after feeding a scan and before
 * asserting on the Flags UI (#354).
 *
 * It exists to split one ambiguous failure into two clear ones. A
 * scenario that feeds a scan and then waits on a card has two ways to
 * fail -- the flag was never raised, or it was raised and the UI did not
 * show it -- and a Playwright locator timeout cannot tell them apart. It
 * reports only that something never became visible, which is the least
 * useful half of the answer.
 *
 * It is also the race itself. The Flags list refreshes on mount and then
 * every STATS_REFRESH_MS (5s, App.svelte), so a 15s wait gets about
 * three attempts; ingest running a few seconds behind on a shared
 * instance that earlier scenarios have pushed hundreds of events through
 * is enough to miss all of them. Waiting for the server first means the
 * UI assertion starts from a state where the flag definitely exists.
 *
 * Polled through the signed-in page rather than a separate HTTP client,
 * so it uses the session cookie already established and the same
 * listener the browser is talking to.
 */
export async function waitForFlag(page, target, { timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let seen = []
  while (Date.now() < deadline) {
    seen = await page.evaluate(async () => {
      const res = await fetch('/api/flags', { cache: 'no-store' })
      if (!res.ok) return []
      const body = await res.json()
      const list = Array.isArray(body) ? body : (body.flags ?? [])
      return list.map((f) => ({ type: f.type, target: f.target, cleared: !!f.cleared }))
    })
    if (seen.some((f) => f.target === target && !f.cleared)) {
      return { ok: true, seen, message: `a flag for ${target} reached the server` }
    }
    await page.waitForTimeout(500)
  }
  // The whole flag list only on failure -- that is when it is evidence.
  // Printing it on the way past would bury every other line in the run.
  const summary = seen.length
    ? seen.map((f) => `${f.type}:${f.target}${f.cleared ? ' (cleared)' : ''}`).join(', ')
    : 'none at all'
  return {
    ok: false,
    seen,
    message: `no flag for ${target} reached the server within ${timeoutMs}ms -- server has: ${summary}`,
  }
}

/**
 * responsive asserts the main thread still answers -- a hung tab cannot
 * run an evaluate at all, so a timeout here is the failure.
 */
export async function responsive(page, forMs = 2000) {
  const deadline = Date.now() + forMs
  while (Date.now() < deadline) {
    try {
      await page.evaluate(() => document.title, { timeout: 1500 })
    } catch {
      return false
    }
    await page.waitForTimeout(200)
  }
  return true
}

/**
 * enrolDevice declares a router by name, mints its one-time token and
 * redeems it from `addr` over syslog -- the same sequence the ledger
 * walks an operator through (#1281), driven directly because most
 * scenarios need a router in place rather than a wizard to drive.
 *
 * Shared because since #1281 every scenario that pushes needs it: a
 * push is refused unless it arrives from the device's own declared or
 * enrolled address (internal/api/ingest.go, IsEnrolledAt), and only the
 * harness's own `live-router` is declared at 127.0.0.1.
 *
 * `request` is a Playwright APIRequestContext (page.request) or anything
 * with the same fetch(url, {method, headers, data}) shape: the caller
 * already has one carrying the admin session.
 */
export async function enrolDevice(request, base, id, addr, { timeoutMs = 15000 } = {}) {
  const call = async (method, path, data) => {
    const res = await request.fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mikroview' },
      data,
    })
    return { status: res.status(), body: res.status() < 400 ? await res.json().catch(() => null) : null }
  }

  const created = await call('POST', '/api/devices', { name: id })
  if (created.status !== 201) {
    check(false, `${id} is declared by name (got ${created.status})`)
    return false
  }
  // #1291: minting re-proves the admin's identity at that moment, and
  // binds the enrolment window to the one address the token may be
  // redeemed from -- which here is the address this helper is about to
  // feed the enrol line from.
  const mint = await call('POST', `/api/devices/${encodeURIComponent(id)}/enrolment`, {
    password: PASS,
    expectedAddress: addr,
  })
  if (!mint.body?.token) {
    check(false, `an enrolment token is minted for ${id} (got ${mint.status})`)
    return false
  }

  feedRawFrom(addr, `<14>Jan  1 00:00:00 ${id} mikroview-enrol ${mint.body.token}`)

  const deadline = Date.now() + timeoutMs
  let enrolled = false
  while (Date.now() < deadline && !enrolled) {
    const { body } = await call('GET', '/api/devices')
    enrolled = (body?.devices ?? []).some((d) => d.id === id && d.acceptedIp === addr)
    if (!enrolled) await new Promise((r) => setTimeout(r, 500))
  }
  check(enrolled, `${id} enrols at ${addr} over syslog before anything is pushed to it`)
  return enrolled
}

/**
 * pushFrom sends an ingest push with the request's own local address
 * bound to `localAddress`. Since #1281 the ingest handler answers 403
 * for a push from anywhere but the device's enrolled address, and
 * fetch() cannot choose one -- it leaves the address to the kernel's
 * routing. Node's own http/https client is what exposes localAddress.
 *
 * Resolves to the status code.
 */
export function pushFrom(base, localAddress, token, payload) {
  const url = new URL(`${base}/api/ingest/routeros`)
  const mod = url.protocol === 'https:' ? https : http
  const body = JSON.stringify(payload)
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        localAddress,
        rejectUnauthorized: false,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * The header the server's CSRF guard looks for on a state-changing
 * request. Spread it into a headers object: `{ ...REQUESTED_WITH }`.
 * A scenario that must prove a request is refused without it builds its
 * headers without this, on purpose.
 */
export const REQUESTED_WITH = { 'X-Requested-With': 'mikroview' }

/**
 * api calls the instance's JSON API through a Playwright
 * APIRequestContext (`page.request`) or anything with the same
 * fetch(url, {method, headers, data}) shape, as the signed-in user.
 *
 * Guarded: an empty body (a 204) or one that is not JSON gives
 * `body: null` and never throws. `text` is the raw body, for a message
 * on a failed check. The body is parsed for every status, so an error
 * response's JSON is readable too. A scenario that needs the call to
 * have succeeded asserts `status` itself.
 */
export async function api(client, method, path, body) {
  const res = await client.fetch(`${URL_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
    data: body,
  })
  const text = await res.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  return { status: res.status(), body: parsed, text }
}

/**
 * push sends an ingest push as the router whose token this is, from
 * whatever address the kernel picks (the harness's own `live-router` is
 * declared at 127.0.0.1). Use pushFrom to bind a particular address.
 *
 * Resolves to the status code.
 */
export async function push(token, payload) {
  const res = await fetch(`${URL_BASE}/api/ingest/routeros`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return res.status
}

/** apiUrl resolves `path` against the page's own origin. */
export function apiUrl(page, path) {
  return new URL(path, page.url()).toString()
}

/** openFlags goes to the Flags page and waits for its table. */
export async function openFlags(page, timeoutMs = 10000) {
  await goTo(page, 'Flags')
  await page.waitForSelector('table.ftable', { timeout: timeoutMs })
}

/**
 * flagByTarget reads /api/flags and returns the flag raised on `target`,
 * or undefined. It throws if the response is not JSON, so a broken
 * endpoint fails the scenario instead of reading as "no such flag".
 */
export async function flagByTarget(client, target) {
  const res = await api(client, 'GET', '/api/flags')
  if (res.body === null) throw new Error(`GET /api/flags answered ${res.status} with no JSON body`)
  return (res.body.flags ?? []).find((f) => f.target === target)
}

/**
 * waitForSettle polls the element's computed transform and opacity until
 * two reads 50ms apart agree (a transition has finished), or `timeoutMs`
 * runs out. Resolves to the last reading, null if the element is absent.
 */
export async function waitForSettle(page, selector, timeoutMs = 2000) {
  const read = () =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const cs = getComputedStyle(el)
      return cs.transform + '|' + cs.opacity
    }, selector)
  let last = await read()
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await page.waitForTimeout(50)
    const cur = await read()
    if (cur === last && cur !== null) return cur
    last = cur
  }
  return last
}

/**
 * waitForArrival feeds `line` until an event for `rule` shows in
 * /api/events, re-feeding every two seconds, for up to `timeoutMs`.
 */
export async function waitForArrival(client, rule, line, timeoutMs = 25000) {
  feedRaw(line)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const { body } = await api(client, 'GET', `/api/events?rule=${rule}&limit=5`)
    if ((body?.events?.length ?? 0) > 0) return true
    await new Promise((r) => setTimeout(r, 2000))
    feedRaw(line)
  }
  return false
}

/**
 * waitUntil polls `fn` every `intervalMs` until it returns something
 * truthy, for up to `timeoutMs`. A throw counts as not yet. Resolves to
 * the last value.
 */
export async function waitUntil(fn, timeoutMs = 8000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await fn().catch(() => undefined)
    if (last) return last
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return last
}

/**
 * hoverShape moves the mouse to a point inside `locator`'s element that
 * is really the element's own (not covered by something else), because
 * hovering the bounding-box centre misses a thin SVG shape. Resolves to
 * the point, or null if the element is absent or fully covered.
 */
export async function hoverShape(page, locator) {
  const handle = await locator.elementHandle()
  if (!handle) return null
  const point = await page.evaluate((el) => {
    const r = el.getBoundingClientRect()
    if (!(r.width > 0) || !(r.height > 0)) return null
    for (let i = 1; i <= 15; i++) {
      for (let j = 1; j <= 15; j++) {
        const x = r.left + (r.width * i) / 16
        const y = r.top + (r.height * j) / 16
        const top = document.elementFromPoint(x, y)
        if (top !== null && (top === el || el.contains(top))) return { x, y }
      }
    }
    return null
  }, handle)
  await handle.dispose()
  if (!point) return null
  await page.mouse.move(point.x, point.y)
  return point
}

/**
 * grantClipboard makes `navigator.clipboard.readText()` answer in a
 * scenario, so a copy control is checked by what it put on the clipboard
 * and not only by its toast.
 *
 * Chromium grants the permission for real, so the read is the browser's
 * own clipboard. Firefox refuses `clipboard-read` as a permission name
 * outright, and WebKit gates readText on a user gesture the harness
 * cannot supply, so on those two the page's writeText is wrapped to keep
 * the last text handed to it and readText answers from that. That still
 * proves what the app handed to the clipboard API -- the thing every
 * caller is checking. The real write still runs, and a rejection still
 * reaches the app, so an engine refusing the write is not hidden.
 */
export async function grantClipboard(page) {
  if (BROWSER_NAME === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: URL_BASE })
    return
  }
  await page.evaluate(() => {
    const real = navigator.clipboard.writeText.bind(navigator.clipboard)
    let last = ''
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: (text) => {
        last = String(text)
        return real(text)
      },
    })
    Object.defineProperty(navigator.clipboard, 'readText', {
      configurable: true,
      value: async () => last,
    })
  })
}

/**
 * clickSvgText clicks a control drawn as SVG text -- the fall's quieter
 * link, the topography's `trace ▸` token and `Run setup ▸`. Playwright's
 * own click cannot land on one under WebKit: the box it computes for a
 * <text> is not where the glyphs are, so every retry ends "outside of
 * the viewport" and the scenario dies at the click. The page's own
 * geometry is right, so the element is scrolled into view and hit at
 * the centre of its getBoundingClientRect with a real mouse click.
 * Still a hit-tested click: a control the engine itself cannot reach
 * is still reported as one.
 *
 * The same click serves a host dot. Its throbbing ring (`.h-halo`,
 * `.h-nb`) animates stroke-width inside the clickable <g>, and Firefox
 * alone counts stroke in an SVG element's box, so while the ring throbs
 * Playwright never sees the dot hold still and its own click times out
 * ("element is not stable", 30 s). Whether the ring is drawn by click
 * time depends on the feed, which is why it failed one run in three.
 */
export async function clickSvgText(page, locator) {
  await locator.waitFor({ state: 'visible' })
  const [x, y] = await locator.evaluate((el) => {
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const r = el.getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })
  await page.mouse.click(x, y)
}

/**
 * done prints the verdict and ends the process. Await it when anything
 * follows the call: it first saves the admin's known-browser cookie, which
 * a password change or a passkey sign-in in the scenario has replaced.
 */
export async function done() {
  // Bounded, so a browser that no longer answers cannot hold the verdict.
  await Promise.race([
    keepKnownBrowser().catch((err) => console.log(`NOTE the known-browser cookie was not saved: ${err.message}`)),
    new Promise((r) => setTimeout(r, 5000)),
  ])
  browser?.close()
  console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS')
  process.exit(failed ? 1 : 0)
}
