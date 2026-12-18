// SPDX-License-Identifier: AGPL-3.0-only
//
// #616: the roll rail is the deck's jump control -- the scenes' names as
// sideways text on the right edge, replacing #544's left rail wholesale.
// What needs a real browser rather than a unit test:
//
// - The names are rendered from Deck.svelte's own card table, gated on
//   the real signed-in role: a viewer's deck simply has no Watchlist
//   card and no Watchlist name (#490's grammar: absent, never
//   disabled), proved end to end with a real second account rather than
//   a mocked authState.role. Since #647 (round 23) Entities and Settings
//   are cards too, and #657 gates both on canEdit rather than on either
//   one's API; #1134 then added Log every rule on the same gate. So an
//   admin's rail carries eight names, a viewer's six, with
//   the standalone Fleet card standing in for the two they do not get.
//   (Not an API gate -- #653 widened GET /api/entities to the user tier.
//   The rule is whether the page's purpose is making a change.)
// - Clicking a name has to actually roll the card to centre and move
//   the active state -- appState.view, the snap scroll, and the
//   IntersectionObserver writing the view back all have to agree, which
//   is exactly the wiring a mocked store hides.
// - The retired chrome (toolbar, left rail, atlas overlay) must be
//   genuinely gone from the rendered document, not merely unreferenced.
//
// Sorted here (after live-newest-first, before live-router-lookup)
// rather than at the old live-nav-rail slot: it pushes no filter table
// (live-router-lookup's own "nothing pushed yet" baseline runs later
// and is not disturbed) and leaves nothing behind but its syslog batch
// and a viewer account it deletes again.

import { leg, session, feedSyslog, check, responsive, done, launchBrowser, enrolFactorAndSignIn, adminPassword, URL_BASE, REQUESTED_WITH, dockOut } from './live-browser.mjs'

// landing: 'fall' -- stay on the real landing page so the landing
// assertion below actually observes it, rather than session()'s own
// default navigation to Stream hiding what the app opens on.
const { page, consoleErrors } = await session({ landing: 'fall' })

feedSyslog(120, 'roll-rail')

// --- The deck's names, in the ratified order ------------------------------
const names = await page.$$eval('.roll-rail .rail-name', (els) => els.map((e) => e.textContent.trim()))
check(
  JSON.stringify(names) ===
    JSON.stringify([
      'The fall',
      'Topography',
      'Metrics',
      'Stream',
      'The docket',
      'Entities',
      'Settings',
      // #1134 gave Log every rule a card of its own, pushed last in
      // deckCards.ts, so the rail carries eight now.
      'Log every rule',
      // Glass draws a ninth place of its own after the deck's eight: the
      // `.dock-place` "Glass" button (#1692; src/themes/glass).
      ...(leg?.traits.dock?.place ? [leg.traits.dock.place] : []),
    ]),
  `an admin's roll rail carries the eight cards in deck order (and the pack's own place under a pack leg) -- got ${JSON.stringify(names)}`,
)

// Absent, never disabled -- a disabled name would satisfy a presence
// check while breaking the grammar.
const disabled = await page.$$eval('.roll-rail .rail-name', (els) =>
  els.filter((e) => e.disabled).map((e) => e.textContent.trim()),
)
check(disabled.length === 0, `no rail name is disabled -- got ${JSON.stringify(disabled)}`)

// --- The retired chrome is really gone ------------------------------------
check(
  (await page.$$('.toolbar, .rail, .atlas, .nav-menu, .hamburger')).length === 0,
  'the toolbar, the left rail, the atlas overlay and the hamburger no longer render',
)

// --- The fall is the landing, and the active state is single --------------
const current = async () =>
  (await page.$$eval('.roll-rail .rail-name[aria-current="page"]', (els) => els.map((e) => e.textContent.trim())))[0]

check((await current()) === 'The fall', `The fall is the landing (#616) -- got ${await current()}`)
check(
  (await page.$$eval('.roll-rail .rail-name.on', (els) => els.length)) === 1,
  'exactly one rail name is active at a time',
)

// --- Clicking a name rolls its card to centre and moves the state ---------
await dockOut(page)
await page.click('.roll-rail .rail-name:text-is("Stream")')
await page.waitForFunction(
  () => document.querySelector('.roll-rail .rail-name[aria-current="page"]')?.textContent.trim() === 'Stream',
  null,
  { timeout: 5000 },
)
check((await current()) === 'Stream', 'clicking Stream moves aria-current to it')
// The card itself must have rolled to centre -- the state moving while
// the deck stays put is exactly the regression a snap-scroll rebuild
// invites.
await page.waitForFunction(
  () => {
    const deck = document.querySelector('.deck')
    const el = deck?.querySelector('.card[data-card="live"]')
    if (!el) return false
    return Math.abs(el.getBoundingClientRect().top - deck.getBoundingClientRect().top) < 2
  },
  null,
  { timeout: 10000 },
)
// safe: waitForFunction above throws on timeout
check(true, "and the Stream card is the one at the deck's scroll position")
await page.waitForFunction(() => document.querySelectorAll('.grid .row').length >= 1, null, { timeout: 20000 })
// safe: waitForFunction above throws on timeout
check(true, 'with the live table rendering real events')

await dockOut(page)
await page.click('.roll-rail .rail-name:text-is("Metrics")')
await page.waitForFunction(
  () => document.querySelector('.roll-rail .rail-name[aria-current="page"]')?.textContent.trim() === 'Metrics',
  null,
  { timeout: 5000 },
)
check((await current()) === 'Metrics', 'clicking Metrics moves aria-current to it')
check(
  (await page.$$eval('.roll-rail .rail-name.on', (els) => els.length)) === 1,
  'still exactly one active name after switching',
)
check(
  await page.$eval('.roll-rail .rail-name.on', (el) => el.getAttribute('aria-current') === 'page'),
  'the .on class and aria-current="page" agree on which name is active',
)

await dockOut(page)
await page.click('.roll-rail .rail-name:text-is("Stream")')
await page.waitForFunction(
  () => document.querySelector('.roll-rail .rail-name[aria-current="page"]')?.textContent.trim() === 'Stream',
  null,
  { timeout: 5000 },
)
check((await current()) === 'Stream', 'and back to Stream')

// --- The skip-link is real, and first -------------------------------------
// A brand-new page in the same signed-in context, not blur() and not
// reload(): blur() leaves Chromium's sequential focus starting point on
// the last clicked element, and reload() restores the deck's scroll
// position and anchors the starting point mid-deck with it -- both read
// exactly like a missing skip-link. Only a document with no history of
// its own starts tabbing from the top.
// A separate browser carrying the same session cookie, because
// session()'s page owns an implicit context Playwright refuses a second
// newPage() on directly -- the same constraint live-ws-revocation.mjs
// documents for its own second tab.
const skipBrowser = await launchBrowser()
const skipCtx = await skipBrowser.newContext({ ignoreHTTPSErrors: true })
await skipCtx.addCookies(await page.context().cookies())
const freshPage = await skipCtx.newPage()
await freshPage.goto(process.env.MV_URL, { waitUntil: 'networkidle' })
await freshPage.waitForSelector('.roll-rail .rail-name', { timeout: 10000 })
await freshPage.keyboard.press('Tab')
const focused = await freshPage.evaluate(() => {
  const el = document.activeElement
  return { cls: el?.className ?? '', text: el?.textContent?.trim() ?? '', visible: el?.getBoundingClientRect().left >= 0 }
})
check(focused.cls.includes('skip-link'), `first Tab lands on the skip-link -- got "${focused.text}"`)
check(focused.visible && focused.cls.includes('skip-link'), 'the skip-link becomes visible once focused')
await skipBrowser.close()

// --- A viewer's docket carries no watchlist tab ---------------------------
// The deck is not the same for every role any more. #647 put Entities
// and Settings on it, and #1134 added Log every rule last -- eight for
// an admin, as the first check in this scenario proves -- and #657 then
// ruled Entities and Settings out of a viewer's navigation entirely,
// giving a viewer the standalone Fleet card in their place
// (deckCards.ts:45-63; the same edit gate keeps Log every rule off a
// viewer's rail too). So a viewer's six are the
// five shared cards plus Fleet, not plus Settings: this expected Settings
// until the gate reached it, a pre-#657 premise the same age as #783's.
// Within the docket, watchlist and audit stay tier-gated -- absent for a
// viewer rather than disabled.
const VIEWER_USER = 'live-viewer-rail'
const VIEWER_PASS = 'live-viewer-rail-password'
const createRes = await page.request.post(`${URL_BASE}/api/auth/users`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: { username: VIEWER_USER, password: VIEWER_PASS, role: 'viewer' },
})
check(createRes.status() === 201, `a viewer account is created (${createRes.status()})`)

const browser = await launchBrowser()
const viewerCtx = await browser.newContext({ ignoreHTTPSErrors: true })
const viewerPage = await viewerCtx.newPage()
await viewerPage.goto(URL_BASE, { waitUntil: 'networkidle' })
await viewerPage.fill('input[autocomplete="username"]', VIEWER_USER)
await viewerPage.fill('input[autocomplete="current-password"]', VIEWER_PASS)
await viewerPage.click('button[type="submit"]')
// #1335: a fresh account holds no second factor at all, so the forced-
// enrolment door sits between the password step and the app itself.
await enrolFactorAndSignIn(viewerPage, VIEWER_PASS)
await viewerPage.waitForSelector('.roll-rail .rail-name', { timeout: 15000 })

const viewerNames = await viewerPage.$$eval('.roll-rail .rail-name', (els) => els.map((e) => e.textContent.trim()))
check(
  JSON.stringify(viewerNames) ===
    JSON.stringify(['The fall', 'Topography', 'Metrics', 'Stream', 'The docket', 'Fleet']),
  `a viewer's rail carries six cards -- Fleet in place of Entities and Settings (#657) -- got ${JSON.stringify(viewerNames)}`,
)
check(
  (await viewerPage.locator('.docket [role="tab"]:has-text("watchlist")').count()) === 0,
  'and the docket carries no watchlist tab for a viewer -- absent, not hidden',
)
await browser.close()

// --- Clean up: the account should not outlive the scenario ----------------
const usersRes = await page.request.get(`${URL_BASE}/api/auth/users`)
const users = usersRes.status() < 400 ? await usersRes.json() : []
const viewerAccount = (Array.isArray(users) ? users : []).find((u) => u.username === VIEWER_USER)
if (viewerAccount) {
  const del = await page.request.delete(`${URL_BASE}/api/auth/users/${encodeURIComponent(viewerAccount.id)}`, {
    headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
    // Deleting an account re-checks the calling admin's password (#1202).
    data: { password: adminPassword },
  })
  check(del.status() === 200 || del.status() === 204, `the viewer account is removed again (${del.status()})`)
}

check(await responsive(page), 'main thread responsive')
check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
