// SPDX-License-Identifier: AGPL-3.0-only
//
// Settings as the shelf (#633, rounds 23-25), driven in a real browser.
// The five-station signal path (#490) is replaced wholesale: one page,
// groups reporting live truth. Round 32 (#767) mounted keys (under
// ingest) and people (under account) directly in the card, in the
// card's own row grammar, retiring the two side doors that used to
// carry them below the shelf.
//
// The room's claims survive the restyle, and none of them is visible
// from the code or from a unit test with a mocked store:
//
//  1. "Every number on the page is arrived traffic" -- a component test
//     renders whatever number it was handed, so it cannot tell a live
//     figure from a placeholder. Feeding real syslog and watching the
//     memory group's buffer count climb can.
//  2. "Tuning unfolds, it does not navigate" -- the detector bench opens
//     from detection's tune row and the page must still be Settings
//     afterwards, the bench folded in place rather than routed to.
//  3. The viewer grammar: affordances absent rather than disabled, the
//     people group absent entirely -- and, the part no DOM assertion
//     covers, a viewer's session never even *asks* for the account
//     list. GET /api/auth/users is admin-only (#657), so a viewer
//     issuing it would be a page that loads and immediately 403s.

import { session, feedSyslog, check, done, goTo, leg, eventsTotal, waitForEventsTotal, waitForStreamRows, removePerson, URL_BASE } from './live-browser.mjs'

const { page, consoleErrors } = await session()

// Its own traffic: the instance is reset before every scenario (#1064),
// so nothing a sibling fed is there to count.
// Wait for the server's own count, not just the rows: the memory group
// below reads the polled stats when Settings mounts, and the rows reach
// the page over the socket well before that count moves.
const countedBefore = await eventsTotal(page)
feedSyslog(40, 'live-engine-room')
await waitForEventsTotal(page, countedBefore + 40)
await waitForStreamRows(page, 40)

const PEOPLE = '#people'
const MACHINES = '#keys'

// goTo's own wait (SCENES in live-browser.mjs, waiting for the engineroom card to centre) is what proves arrival --
// this used to also wait for `.page-header h2`, but #700 unmounted PageHeader from EngineRoom.svelte entirely, so
// that selector no longer exists anywhere on the page (#667 group E).
await goTo(page, 'Settings')

// --- The page is the groups, with keys and people mounted in place ------

// #394 (round 44) added the router-backups group after disk, #1225 the
// drop list straight after that, #1352 the country group beside disk, and
// #1347 the config group straight after "new settings", #1486 inside and
// outside straight after config -- memory, disk,
// country and network owner, router backups, drop list is the order
// EngineRoom.svelte's own comments state, and this list is a copy of the
// DOM order, not an independent decision, so it has to keep up with what
// the page mounts.
const GROUP_ORDER = [
  'ingest',
  'new settings',
  'config',
  'inside and outside',
  'keys',
  'detection',
  'memory',
  'disk',
  'country and network owner',
  'router backups',
  'drop list',
  'theme',
  'account',
  'people',
]
// #1686 put the theme group before account. Under Glass (#1727) the deck and
// the theme choice lead the page in its own columns, so both come first.
if (leg?.traits.surfaces === 'separate') {
  GROUP_ORDER.splice(GROUP_ORDER.indexOf('theme'), 1)
  GROUP_ORDER.unshift('your deck', 'theme')
}
// Router backups, the drop list and the country group mount only once
// their own GET has answered (EngineRoom.svelte's `{#if routerBackups}`
// and its twins), so
// straight after arrival the page can honestly hold eight groups for a
// beat. Reading the order then compared a half-loaded page: WebKit on a
// loaded shard lost that race once (2026-09-20) where Chromium never had.
await page
  .waitForFunction((want) => document.querySelectorAll('.stsection h3').length >= want, GROUP_ORDER.length, { timeout: 10000 })
  .catch(() => {})
const groupNames = await page.$$eval('.stsection h3', (els) => els.map((e) => e.textContent.trim()))
check(
  JSON.stringify(groupNames) === JSON.stringify(GROUP_ORDER),
  `the groups render in order -- ${GROUP_ORDER.join(', ')} -- got ${JSON.stringify(groupNames)}`,
)
// Every section after the first in its stack is divided from the one above
// by a visible top border (owner ratified, 2026-08-31): that line is what
// makes the stacked boxes read as one card. Asserted on what is drawn -- the
// computed top border width -- so the log names the pair that ran together
// (#1774: theme and account). A pack that declares separate surfaces draws
// each section as a pane of its own with a gap between them instead; for
// that pack a visible vertical gap counts. Touching with no line fails.
const dividers = await page.$$eval('.stsection', (els) => {
  // A divider belongs between two sections a person sees stacked in one
  // column -- not between the last section of one column and the first of
  // the next, which under Glass (#1727) is what plain document order would
  // pair up. So each section is matched with the previous section that
  // shares its stack.
  //
  // "Shares its stack" is read off what the browser computed, not off a
  // class name: a section's stack is its nearest ancestor that actually
  // generates a box, found by walking up past any `display: contents`
  // element. That is exactly why the defect existed -- the theme section's
  // anchor is display:contents, so it draws nothing and the section is in
  // the stack visually, while the DOM says otherwise.
  const stackOf = (el) => {
    let p = el.parentElement
    while (p && getComputedStyle(p).display === 'contents') p = p.parentElement
    return p
  }
  const name = (e) => e.querySelector('h3')?.textContent.trim() ?? '(unnamed)'
  const stacks = els.map(stackOf)
  return els.map((el, i) => {
    let above = null
    for (let j = i - 1; j >= 0; j--) {
      if (stacks[j] === stacks[i]) {
        above = els[j]
        break
      }
    }
    return {
      name: name(el),
      above: above ? name(above) : null,
      width: parseFloat(getComputedStyle(el).borderTopWidth) || 0,
      gap: above ? el.getBoundingClientRect().top - above.getBoundingClientRect().bottom : 0,
    }
  })
})
// Say how much was read, so a short read fails rather than quietly checking
// fewer pairs. Several sections mount only once their own GET has answered,
// and the wait above swallows its own timeout, so without this a run that
// arrived early would report every pair it saw as fine and say nothing about
// the ones it never looked at.
check(
  dividers.length === GROUP_ORDER.length,
  `all ${GROUP_ORDER.length} sections were on the page when the dividers were read -- saw ${dividers.length}`,
)
for (const s of dividers.filter((d) => d.above !== null)) {
  check(
    s.width > 0 || (leg?.traits.surfaces === 'separate' && s.gap >= 1),
    `the "${s.name}" section has a divider above it, separating it from "${s.above}" -- computed top border width is ${s.width}px` +
      (leg ? `, gap between the two boxes is ${s.gap}px` : ''),
  )
}
check(
  await page.locator(`${MACHINES} h3`).isVisible(),
  'the keys group renders for an admin',
)
check(
  await page.locator(`${PEOPLE} h3`).isVisible(),
  'the people group renders for an admin',
)

// The shelf holds the whole deck, whatever order an earlier scenario
// left it in, and exactly one card wears the sign-in mark.
const shelfNames = await page.$$eval('.stshelf .stcard .nm', (els) => els.map((e) => e.textContent.trim()))
// Eight, not five: #647 (#634 round 23) put Entities and Settings on the
// deck as its last two cards, #653 widened both to the user tier
// (deckCards.ts's `canEdit` carries them), and #1134 added Log every
// rule behind the same gate. This scenario drives the shelf as an
// admin, so eight is the whole deck.
const DECK_CARDS = [
  'The fall',
  'Topography',
  'Metrics',
  'Stream',
  'The docket',
  'Entities',
  'Settings',
  'Log every rule',
]
check(
  shelfNames.length === DECK_CARDS.length && DECK_CARDS.every((n) => shelfNames.includes(n)),
  `the shelf holds all ${DECK_CARDS.length} deck cards -- got ${JSON.stringify(shelfNames)}`,
)
check(
  (await page.$$('.stshelf .stcard.first .lands')).length === 1,
  'exactly one shelf card says sign-in lands on it, and it is the first',
)

// --- Claim 1: every number is arrived traffic ---------------------------
// The memory group's buffer count is the honest one to pin: it is a
// whole number the server publishes, so a placeholder or a stale render
// is visible as a number that does not move when more events land.
//
// The row's first figure is the MiB ceiling (#796, since #823) -- a
// configured budget, not traffic, so it never moves on its own. The held
// count (#842) is the live one, and it sits right before " of " ("8 412
// of ~201 000 events"), so that is what this scenario reads and waits on.

const BUFFER_ROW = '.stsection:has(h3:text-is("memory")) .orow:has-text("event buffer") .ov'

const bufferCount = () =>
  page.$eval(BUFFER_ROW, (el) => {
    const m = el.textContent.match(/([\d,\s ]+)\s+of\s/)
    return m ? Number(m[1].replace(/\D/g, '')) : null
  })

// The row reads the client's polled stats (STATS_REFRESH_MS), which can
// still be the pre-feed snapshot when Settings mounts -- so wait for the
// poll to catch up with the count the server already confirmed above,
// rather than reading the row once and pinning a stale 0 (#1065).
await page.locator(BUFFER_ROW).filter({ hasText: /[1-9][\d,\s ]*\s+of\s/ }).waitFor({ timeout: 15000 })
const before = await bufferCount()
check(before !== null && before > 0, `memory says how many events the buffer holds (got ${before})`)

feedSyslog(60, 'live-engine-room')
const climbed = await page
  .waitForFunction(
    (was) => {
      // Plain DOM traversal, not BUFFER_ROW: this runs inside the page,
      // where Playwright's :has-text/:text-is pseudo-selectors do not
      // exist. And deliberately no fallback to "the first number on the
      // page": the ingest group's events/s moves on its own, so a
      // fallback would let this check pass without ever reading the
      // buffer. Reads the held count before " of ", not the row's first
      // figure, which has been the MiB ceiling -- a static budget -- since
      // #823 (#842).
      const og = [...document.querySelectorAll('.stsection')].find(
        (g) => g.querySelector('h3')?.textContent.trim() === 'memory',
      )
      const row = og && [...og.querySelectorAll('.orow')].find((r) => r.textContent.includes('event buffer'))
      const el = row?.querySelector('.ov')
      if (!el) return false
      const m = el.textContent.match(/([\d,\s ]+)\s+of\s/)
      return m ? Number(m[1].replace(/\D/g, '')) > was : false
    },
    before,
    { timeout: 20000 },
  )
  .then(() => true, () => false)
check(climbed, `the buffer count rises as events arrive -- it is live traffic, not a placeholder (was ${before})`)

const ingestText = (await page.textContent('.stsection:has(h3:text-is("ingest"))')) ?? ''
check(
  /listening/.test(ingestText),
  'ingest names the listening port -- the pathway in is a stated fact',
)
check(
  /[\d.]+\s*events\/s arriving now/.test(ingestText),
  `ingest states a real events/s rate rather than a placeholder`,
)

// The detection group's "N of M on" has to agree with the server's own
// definitions list, whatever an earlier scenario left toggled.
//
// /api/definitions answers every definition mikroview holds, not just
// detectors -- a watchlist entry is stored as an intent=expectation
// definition (definitions_convert.go's convertNonInvertedEntry et al),
// and one can easily still be sitting there from an earlier scenario in
// this run. detectorSettingsState.refresh() (detectorSettings.svelte.ts)
// deliberately narrows to intent === 'detection' && available before
// this page ever sees the list, because those are the only rows the
// bench can toggle -- so the comparison here has to apply the same
// narrowing, or it is comparing the bench's count against a bigger,
// unrelated total.
const detectorsRow = (await page.textContent('.stsection:has(h3:text-is("detection")) .orow:has-text("detectors")'))?.trim() ?? ''
const defs = await page.request
  .get(`${URL_BASE}/api/definitions`)
  .then(async (r) => (await r.json()).definitions ?? [])
const detectors = defs.filter((d) => d.intent === 'detection' && d.available)
const running = detectors.filter((d) => d.enabled).length
check(
  detectorsRow.includes(`${running} of ${detectors.length} on`),
  `detection counts what the server actually runs (ui "${detectorsRow}", api ${running} of ${detectors.length})`,
)

// --- Claim 2: tuning unfolds in place, it does not navigate -------------

await page.click('.olink:has-text("tune")')
await page.waitForSelector('.bench .row')

// .page-header h2 is gone with #700 (see above); the roll rail's own current-scene marker is what proves the page
// underneath the unfolded bench is still Settings.
check(
  (await page
    .$eval('.roll-rail button.rail-name[aria-current="page"]', (e) => e.textContent.trim())
    .catch(() => null)) === 'Settings',
  'the page is still Settings -- the bench unfolded in place, it did not navigate away',
)
check(
  (await page.$$('.bench .row')).length > 0,
  'the open bench shows the detectors',
)

await page.click('.olink:has-text("close the bench")')
await page.waitForSelector('.bench', { state: 'detached' })
// safe: waitForSelector above throws on timeout
check(true, 'closing the bench folds it away and the page is whole again')

// --- Claim 3: the viewer grammar ----------------------------------------
// #657 (predating round 32) narrowed GET /api/tokens to admin-only, the
// same footing GET /api/auth/users was already on -- issuing keys is a
// setup task, not using the product. So keys and people are both absent
// for a viewer, not a read-only rendering of either: this used to assert
// the machines door stayed viewer-readable with its verbs gone, which
// stopped being true the moment #657 landed. Round 32/#767 keeps both
// groups on that same admin-only footing (see EngineRoom.svelte's own
// doc comment on the point).

const VIEWER_USER = 'live-viewer-490'
const VIEWER_PASS = 'live-viewer-490-password'

await page.click(`${PEOPLE} .ogfoot .olink`)
await page.waitForSelector(`${PEOPLE} .pform`)
await page.fill(`${PEOPLE} .pform input[aria-label="username"]`, VIEWER_USER)
await page.fill(`${PEOPLE} .pform input[aria-label="password"]`, VIEWER_PASS)
// #653: the form defaults to a "can change things" account, so the
// read-only tier this claim is about has to be chosen explicitly --
// which also drives the selector itself, since without it the viewer
// tier has no route in from the UI at all.
await page.click(`${PEOPLE} .pform button:has-text("can only look")`)
await page.click(`${PEOPLE} .pform button:has-text("let them in")`)
await page.waitForSelector(`${PEOPLE} .prow:has-text("${VIEWER_USER}")`)
check(
  await page.isVisible(`${PEOPLE} .prow:has-text("${VIEWER_USER}") .pr:has-text("can only look")`),
  'the people group marks the new account as read-only',
)

// --- The viewer half of this scenario moved to live-viewer-surfaces.mjs --
//
// It used to sign a viewer in here and walk Settings, proving #490's
// grammar -- rows absent for a tier that cannot use them, never disabled.
// #657 then ruled Settings out of a viewer's navigation entirely, and a
// viewer has no other route in: navigation is `appState.view` mutation
// from the UI only (BottomBar.svelte:174, the roll rail), there are no URL
// routes, and a viewer's deck carries no `engineroom` card
// (deckCards.ts:45-50). Asking for it leaves Deck.svelte:48's activeIndex
// at -1 and nothing mounts, so `goTo(viewerPage, 'Settings')` waits 30s for
// a rail button that cannot exist and throws, taking the rest of this
// scenario with it.
//
// The coverage was not lost: live-viewer-surfaces.mjs already carries it,
// against the *user* tier -- who can still open the page, so who the
// grammar now has to hold for. Its own comment records the move
// ("live-engine-room.mjs used to assert this against a viewer, whose route
// into the room #657 removed"), claims 1-3 there. This block was the
// leftover, live-checking an unreachable state; #706 migrated the
// assertions and left it standing.
//
// What is deliberately *not* migrated: "a viewer never even asks for
// /api/auth/users or /api/tokens". On a page a viewer cannot open, that is
// true for free and proves nothing. The server-side gate it was standing in
// for is pinned directly -- live-viewer-surfaces.mjs claim 4 and
// internal/api/tokens_test.go.

// --- Clean up: this account should not outlive the scenario -------------
// Remove asks for the admin's password (#1202 U8): removePerson types it.

await removePerson(page, VIEWER_USER)
// safe: waitForSelector above throws on timeout
check(true, `the viewer account "${VIEWER_USER}" is removed again`)

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
