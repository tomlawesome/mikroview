// SPDX-License-Identifier: AGPL-3.0-only
//
// #549's connection loss and recovery, on #616's chrome: the banner
// still tops the content column, and the live indicator now sits in
// every scene bar. What needs a real browser rather than a unit test:
//
// - "Pushes, never overlays" is a layout claim -- what could regress is
//   App.svelte's shell putting the banner back inside an absolutely
//   positioned wrapper, which only a real layout engine can catch.
// - The scene bar's indicator and the banner are driven by the same
//   appState.connState, but only a real dropped WebSocket exercises the
//   actual onclose -> 'closed' path end to end.
// - "Nav stays operable throughout" means clicking a roll-rail name
//   while genuinely disconnected still rolls the deck -- a claim about
//   the rail's onclick not being gated on connection state, which only
//   matters while a real disconnect is in effect.
//
// Loss is simulated by routing /api/ws through page.routeWebSocket
// (Playwright's own WebSocket interception) rather than
// context.setOffline: setOffline was tried first and does not reliably
// sever an already-established loopback WebSocket in Chromium. See this
// file's history for the long version.

import { session, STATUS, feedSyslog, check, responsive, goTo, done, waitForStreamRows, leg } from './live-browser.mjs'

const { page, consoleErrors } = await session({ mocksApi: true })
feedSyslog(40, 'connection-states')
await waitForStreamRows(page, 20)

// --- Wire the WS interception, transparent by default ----------------------
// `blocked` gates whether a *new* connection attempt is allowed through;
// `current` is the most recently intercepted route, so dropConnection()
// can force-close whatever is open right now.
let blocked = false
let current = null

await page.routeWebSocket('**/api/ws', (ws) => {
  if (blocked) {
    ws.close()
    return
  }
  current = ws
  const server = ws.connectToServer()
  ws.onMessage((message) => server.send(message))
  server.onMessage((message) => ws.send(message))
  ws.onClose(() => server.close())
  server.onClose(() => ws.close())
})

async function dropConnection() {
  blocked = true
  current?.close()
}

function restoreConnection() {
  blocked = false
}

// A fresh connection through the now-installed route -- reload rather
// than reconnect in place. The reload lands back on the fall (#616's
// landing), so return to Stream explicitly.
await page.reload()
await page.waitForSelector('.roll-rail .rail-name', { timeout: 10000 })
await goTo(page, 'Stream')

// The active card's own indicator -- the deck mounts the neighbouring
// cards too, each scene bar with a .conn of its own.
// Under a top dock (Glass, #1747) it is the dock's, in [data-dock-status].
const CONN = `${STATUS} .conn`
await page.waitForSelector(`${CONN}.conn-open`, { timeout: 15000 })

// --- Baseline: connected, quiet indicator, no banner ----------------------
check((await page.$('.banner-closed, .banner-connecting')) === null, 'no banner while connected')
check(
  // #683 (round 29) ratified 'LIVE' (uppercase), with a rate suffix everywhere except the Stream card's own bar --
  // SceneBar.svelte:107 passes `showRate={view !== 'live'}`, so on Stream (what goTo('Stream') above landed on)
  // ConnectionIndicator.svelte renders bare 'LIVE' with no ` · N/s` (ConnectionIndicator.svelte:19,30-32).
  // Under a top dock (#1747) the indicator is the dock's, which always carries the rate ("Live · 0.0/s").
  (await (async () => {
    const text = await page.$eval(CONN, (el) => el.textContent.trim())
    return (await page.locator('[data-dock-status]').count()) > 0 ? /^Live\s*·\s*[\d.,]+[kM]?\/s$/i.test(text) : text === 'LIVE'
  })()),
  'the scene bar says LIVE while connected',
)

// Firefox's own scroll anchoring can still be nudging #main-content's
// top for a beat after layout settles -- observed here as the *baseline*
// read (this one, before any banner exists) coming back -12 on some runs
// and 0 on others, with the later "recovered" read consistently settling
// at 0. A single instantaneous $eval can land mid-adjustment, so read
// twice a frame apart and keep going until two consecutive reads agree,
// rather than trusting whichever instant happens to be sampled.
async function settledMainTop() {
  return page.evaluate(async () => {
    const read = () => document.querySelector('#main-content').getBoundingClientRect().top
    let last = read()
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      const next = read()
      if (next === last) return next
      last = next
    }
    return last
  })
}

const mainTopConnected = await settledMainTop()

// --- Connection lost -------------------------------------------------------
await dropConnection()

const bannerHandle = await page.waitForSelector('.banner-closed', { timeout: 15000 })
// safe: waitForSelector above throws on timeout
check(true, 'the banner appears once the connection is actually lost')

// Measure from the handle waitForSelector just returned, and take the
// content top right alongside it -- both in the same step as the wait, so
// a reconnect landing later in the scenario can't unmount the banner out
// from under a separate, later $eval('.banner-closed', ...).
const bannerBox = await bannerHandle.evaluate((el) => el.getBoundingClientRect())
const mainTopDisconnected = await page.$eval('#main-content', (el) => el.getBoundingClientRect().top)

// One evaluate, not waitForSelector followed by a separate $eval: ws.ts's
// backoff loop keeps retrying the blocked connection, flipping connState
// to 'connecting' and straight back to 'closed' between attempts (#907).
// Two round trips can straddle that flip -- the class read as closed, the
// text read a moment later as "Connecting…" -- so class and text are read
// together, at one instant, instead.
await page.waitForFunction(
  (sel) => {
    const el = document.querySelector(sel)
    return !!el && el.classList.contains('conn-closed') && el.textContent.trim() === 'Disconnected'
  },
  CONN,
  { timeout: 15000 },
)
// safe: waitForFunction above throws on timeout
check(true, 'the scene bar indicator turns Disconnected with it')

// "Tops the content column and pushes content -- never overlays." An
// overlay would leave #main-content's top exactly where it was; pushing
// moves it down by roughly the banner's own height.
check(
  mainTopDisconnected > mainTopConnected + 10,
  `content is pushed down, not overlaid -- top went from ${mainTopConnected} to ${mainTopDisconnected}`,
)
check(
  bannerBox.bottom <= mainTopDisconnected + 1,
  `the banner sits above the content it pushed, not over it -- banner bottom ${bannerBox.bottom}, content top ${mainTopDisconnected}`,
)

// --- Nav stays operable while disconnected ---------------------------------
await goTo(page, 'Metrics')
// safe: goTo above throws if navigation fails
check(true, 'clicking a roll-rail name still rolls the deck while disconnected')
// Same backoff flip as above: wait for the settled count rather than
// sampling once, or a reconnect attempt mid-poll reads as 0 or 2.
await page.waitForFunction(
  (sel) => document.querySelectorAll(sel).length === 1,
  `${CONN}.conn-closed`,
  { timeout: 15000 },
)
// safe: waitForFunction above throws on timeout
check(true, "and the Metrics card's own bar carries the same disconnected state -- no scene is blind to it")
await goTo(page, 'Stream')
await page.waitForSelector('input.rule', { timeout: 5000 })
// safe: waitForSelector above throws on timeout
check(true, 'and switching back works too')

// The roll rail itself is still fully rendered, not degraded.
check((await page.$$('.roll-rail .rail-name')).length > 0, 'the roll rail is still fully rendered')

// #1423: the rail is taller than the deck it is centred on, so its last
// name runs a few px past #app's bottom edge -- further with the banner
// up. Tabbing onto it made the browser scroll #app (overflow: hidden is
// still scrollable from focus) to show it; WebKit then kept that offset
// after the banner cleared, leaving every scene 12 px too high. #app is
// the shell, not a scroller: focus must not move it.
// Atlas II ends the rail on "Log every rule"; Glass adds its own "Glass"
// place after it (Deck.svelte's dock-place, a rail name too), and the
// rail's last child under Glass is the lozenge, not a name -- so the
// second-to-last name is found among the names, not by :nth-last-child.
const lastRailName = leg?.traits.dock?.place ?? 'Log every rule'
const railNames = page.locator('.roll-rail .rail-name')
await railNames.nth((await railNames.count()) - 2).focus()
await page.keyboard.press('Tab')
const railFocus = await page.evaluate(() => ({
  name: document.activeElement?.textContent?.trim(),
  appScrollTop: document.querySelector('#app').scrollTop,
}))
check(
  railFocus.name === lastRailName && railFocus.appScrollTop === 0,
  `tabbing onto the last rail name does not scroll the shell -- focused "${railFocus.name}", #app.scrollTop ${railFocus.appScrollTop}`,
)

// --- Recovery ----------------------------------------------------------------
restoreConnection()
await page.waitForSelector('.banner-closed', { state: 'detached', timeout: 15000 })
// safe: waitForSelector above throws on timeout
check(true, 'the banner clears once the connection actually recovers')
await page.waitForSelector(`${CONN}.conn-open`, { timeout: 15000 })
// safe: waitForSelector above throws on timeout
check(true, 'the scene bar indicator clears with it')

// The drawer folds away over a 180ms transition (IngestLossDrawer's
// grid-template-rows), so the content is still on its way back when
// the banner's selector detaches: read the position with the same
// settledMainTop() used for the baseline above, not a bare $eval --
// otherwise this reading is what wobbles instead. The wait before it
// is still needed: settledMainTop() sees two equal frames and returns,
// and before the fold has started the value is stably *wrong*.
await page
  .waitForFunction(
    (want) => Math.abs(document.querySelector('#main-content').getBoundingClientRect().top - want) < 2,
    mainTopConnected,
    { timeout: 5000 },
  )
  .catch(() => {})
const mainTopRecovered = await settledMainTop()
check(
  Math.abs(mainTopRecovered - mainTopConnected) < 2,
  `content returns to its pre-loss position once the banner clears -- got ${mainTopRecovered}, expected ~${mainTopConnected}`,
)

check(await responsive(page), 'main thread responsive throughout')

// The WS route intercept above logs no console error of its own -- this
// is left in place (not filtered) so a genuine one still fails the run.
check(consoleErrors.length === 0, `no console errors (${consoleErrors.join('; ')})`)
done()
