// SPDX-License-Identifier: AGPL-3.0-only
//
// #546: the broken ring. What needs a real browser rather than a unit test:
//
// - The ring has to agree with the *server's own* coverage answer, not a
//   fixture. #546's own issue history is the reason: coverage moved from
//   the watchlist endpoint to the definitions endpoint mid-project, and a
//   unit test asserting the ring follows whatever watchlistState.coverage
//   happens to hold would keep passing even if that wiring silently broke.
// - The ring is chrome, not page content -- it has to appear and clear
//   without the operator ever opening Watchlist, driven by App.svelte's
//   own poll (see its #546 comment). Both the appearing and the clearing
//   are checked from Stream, so nothing short of the real poll landing
//   can make either pass. (The #583 leg below does open Watchlist once,
//   deliberately and only after the ring has already appeared, to prove
//   the group ring's claim is resolved by the next tap.)
// - Since #683 (round 29's scene bar) the desktop chrome is each card's
//   scene bar: the broken marker is AlarmCluster.svelte's watch button
//   (`.wmk`, shared by every scene bar), whose `<b>○N</b>` renders only
//   while something is actually broken (absent, never dimmed), and it
//   has to appear on every mounted card's bar at once -- a claim about
//   the deck's real DOM, not about one component's props. (#546's
//   original `SceneBar.svelte .ring` button was deleted in round 29's
//   rebuild, 1c0f85d -- see #871.)
// - #583 put the same ring on the small-screen bottom bar, on the
//   *group*. The breakpoint is a live matchMedia listener jsdom does not
//   implement, so no unit test in this repo can tell a phone viewport
//   from a desktop one; and "the ring tightens to the icon alone rather
//   than icon + word" is a layout fact about a flex column, not a prop.
//   Driving that leg here rather than in live-nav-bottom-bar.mjs is
//   forced by ordering: it needs a pushed filter table to make coverage
//   'no-logging', and live-before-router-lookup.mjs -- which sorts before every
//   live-nav-* scenario -- asserts that no table has been pushed yet.
//
// Named and sorted alongside the other watchlist scenarios, not the nav
// ones, and deliberately: live-before-router-lookup.mjs (which sorts earlier)
// has its own "before any push, no table exists yet" check against the
// one shared device every scenario here pushes through, so nothing may
// push a filter-rule table before it runs. This scenario does not need
// to be first -- it establishes its own baseline with an explicit push
// rather than assuming a pristine one -- so it sorts after. It does keep
// live-watchlist-coverage.mjs's own downstream assumption intact: it
// ends by resetting the table to non-logging, the same "tables pushed by
// earlier scenarios have no logging rules" state that scenario documents
// needing.
//
// #971: scenarios that sort earlier in the whole suite can leave a
// watchlist entry of their own sitting around (live-topography-furniture.mjs,
// live-topography-layout.mjs, which makes two). coverage.go's "nothing
// anywhere logs" answer applies to every expectation definition
// regardless of its own scope, so a leftover entry would turn broken
// too, and the marker this scenario asserts on would end up counting
// somebody else's watches alongside the one it made -- and this
// scenario's own subject is that exact count. It used to sweep the
// strays itself and then reload to shake the stale count out of
// App.svelte's module-level watchlist store. #1064 made that
// unnecessary: session() resets the instance before it navigates
// anywhere, so the page mounts against a definitions store holding
// nothing but this binary's shipped catalogue and the count below starts
// from zero by construction rather than by cleanup.

import { leg, session, feedSyslog, check, done, goTo, tokenMint, api, push, dockOut, STATUS, unfoldStreamFilter, navReady, groupNames, groupButton, brokenGroups } from './live-browser.mjs'

const { page, consoleErrors } = await session()

feedSyslog(3, 'broken-ring-probe')

async function coverageFor(id) {
  const got = await api(page.request, 'GET', '/api/definitions')
  const d = (got.body?.definitions ?? []).find((d) => d.id === id)
  return d?.coverage
}

// #971, now #1064's job: the count below is an exact claim, so the
// instance has to hold no expectation definition but this scenario's own.
// session() reset it before the page mounted -- see the header comment --
// so this is a check that the reset actually happened rather than a
// cleanup that makes it true.
const strayList = await api(page.request, 'GET', '/api/definitions')
check(strayList.status === 200, `the definitions list is readable at the start (${strayList.status})`)
const strays = (strayList.body?.definitions ?? []).filter((d) => d.intent === 'expectation')
check(strays.length === 0, `the instance starts with no watches from earlier scenarios -- found ${strays.length}`)

// The harness's own declared router, named rather than taken as
// "whatever sorts first": since #1281 a push is refused unless it comes
// from the device's declared or enrolled address (IsEnrolledAt), and
// live-router is the one this harness declares (at 127.0.0.1, which is
// where these pushes come from). Reading devices[0] meant a scenario
// that ran earlier and left a router behind silently retargeted this
// one at a device nothing here can push as.
const device = ((await api(page.request, 'GET', '/api/devices')).body?.devices ?? []).find((d) => d.id === 'live-router')?.id
check(!!device, `the harness's own router is in the registry (${device})`)

const tokenRes = await api(page.request, 'POST', '/api/tokens', tokenMint({ name: 'broken-ring', kind: 'ingest', device }))
check(tokenRes.status === 201, `an ingest token is issued (${tokenRes.status})`)
const token = tokenRes.body?.value

const pushRecords = (records) => push(token, { kind: 'filter-rule', page: 1, pages: 1, records })

// A port nothing else in this shared instance's other scenarios watches,
// so an unrelated rule cannot accidentally cover or scope it.
const PORT = 19222

const entry = await api(page.request, 'POST', '/api/definitions', {
  name: 'broken ring watch',
  intent: 'expectation',
  kind: 'declarative',
  expectation: { ports: [PORT] },
})
check(entry.status === 201, `an entry is created (${entry.status})`)
const id = entry.body?.id

// The active card's own scene bar -- the deck mounts the neighbouring
// cards too, each with a bar (and, while broken, a marker) of its own.
// AlarmCluster's watch button (.wmk) always renders; its <b>○N</b> is
// the part that appears only while something is broken (#871).
//
// Under a top dock (Glass, #1747) the one watch button is in the dock's
// status cluster, and there is no scene bar at desktop width.
const WMK = `${STATUS} .wmk`
const RING = `${WMK} b`
const ring = page.locator(RING)

/**
 * Polls the ring's DOM state and the server's coverage answer together
 * until they agree on whether this entry should be ringing, so
 * App.svelte's own coverage poll landing mid-check cannot make a correct
 * ring look wrong. Mirrors live-nav-badge.mjs's settledCount for the same
 * reason.
 *
 * The default timeout is well above App.svelte's
 * WATCHLIST_COVERAGE_REFRESH_MS (60s): unlike the flag count, coverage
 * only ever changes as fast as a pushed filter table can (RouterOS's
 * documented push scheduler is interval=20m), so the ring rides a much
 * slower poll than the 5s stats tick -- see that constant's own comment.
 * A short timeout here would just be testing this scenario's patience,
 * not a regression.
 */
async function settledRing(timeoutMs = 75000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const coverage = await coverageFor(id)
    const broken = (await ring.count()) > 0
    last = { coverage, broken }
    const expected = coverage === 'no-logging'
    if (broken === expected) return last
    await new Promise((r) => setTimeout(r, 250))
  }
  check(false, `the ring never agreed with the server's coverage answer -- last saw ${JSON.stringify(last)}`)
  return null
}

// --- Driven into no-logging: the ring appears and names the reason -------
// (Whether the ring correctly stays *off* for 'unknown'/'out-of-scope'/
// 'covered' is exercised at the unit level -- watchlist.svelte.test.ts and
// BottomBar.svelte.test.ts -- against synthetic coverage, which is the
// right seat for it: this scenario's own job is agreement with a real
// server, not re-proving the predicate's branches against one.)
check(
  (await pushRecords([{ ordinal: 0, chain: 'forward', action: 'drop' }])) === 200,
  'a filter table with no logging rules is accepted',
)
let settled = await settledRing()
check(settled?.coverage === 'no-logging', `the server now says no-logging (got ${settled?.coverage})`)
check(settled?.broken === true, 'the ring follows the server into no-logging')
check(
  (await ring.innerText()) === '○1',
  `the marker names exactly the one broken watch this scenario made -- got ${JSON.stringify(await ring.innerText())}`,
)

// AlarmCluster carries no aria-label of its own -- the button's
// accessible name comes from its visible "{heldCount} ○{brokenCount}"
// text -- so the plain-language reading the operator gets on hover is
// the button's `title` (#871: the old .ring's aria-label was deleted
// along with it in round 29's rebuild).
const spokenBroken = await page.locator(WMK).getAttribute('title')
check(
  /\b1 broken\b/.test(spokenBroken ?? ''),
  `the marker says what is wrong and how many, in plain operator language -- got ${JSON.stringify(spokenBroken)}`,
)
check(
  !/coverage|no-logging/i.test(spokenBroken ?? ''),
  'the label never leaks the internal coverage vocabulary the operator never chose',
)

// Chrome, not page content: the neighbouring Metrics card's bar carries
// the same marker at the same moment, so no scene is blind to the alarm.
// Under a top dock there is one marker, in the dock, for every scene, and
// the check above already covers it: no per-card bar to ask.
if ((await page.locator('[data-dock-status]').count()) === 0) {
  check(
    (await page.locator('.card[data-card="metrics"] .scene-bar .wmk b').count()) === 1,
    "the Metrics card's bar rings too -- the alarm travels with the chrome",
  )
}

// The ring's claim is resolved by the next tap: clicking the marker's
// own button rolls the Watchlist card -- the page that carries the
// break -- to centre.
await dockOut(page)
await page.click(WMK)
await page.waitForFunction(
  () => {
    const deck = document.querySelector('.deck')
    const el = deck?.querySelector('.card[data-card="docket"]')
    if (!el) return false
    return Math.abs(el.getBoundingClientRect().top - deck.getBoundingClientRect().top) < 2
  },
  null,
  { timeout: 10000 },
)
// safe: waitForFunction above throws on timeout
check(true, 'clicking the ring rolls the docket to centre, on its watchlist tab')

// Back to Stream, so the small-screen leg and the clearing below stay
// observations of the chrome rather than of the Watchlist page itself.
await goTo(page, 'Stream')

// --- Small screens (#583): the same alarm, on the bar of groups ----------
// A phone-only operator is not a lesser operator: the ring's guarantee
// cannot be conditional on screen width. The bar shows groups rather than
// pages, so Expect wears it and makes the weaker claim -- "an answer
// behind this group cannot be trusted" -- which the record allows only
// because the next tap resolves it. That resolution is checked at the end
// of this leg.
//
// The record's second ring, on the page row inside the half-sheet, cannot
// be driven here and it is not an omission: Expect holds Watchlist alone,
// so tapping it goes straight to the page and no sheet is ever raised for
// the one group that can ring today. BottomBar.svelte.test.ts covers that
// row against a stand-in second page.
await page.setViewportSize({ width: 390, height: 844 })
await navReady(page, { timeout: 5000 })
check((await groupNames(page)).length > 0, 'at 390px the bottom bar of groups renders')

const expectGroup = groupButton(page, 'Expect')
const ringedIcon = expectGroup.locator('.icon-slot.broken')
check(
  await ringedIcon.waitFor({ timeout: 5000 }).then(
    () => true,
    () => false,
  ),
  'the Expect group wears the ring on the bar, without the operator opening anything',
)

const barRing = await ringedIcon.evaluate((el) => {
  const s = getComputedStyle(el)
  return { style: s.outlineStyle, width: s.outlineWidth, offset: s.outlineOffset }
})
check(
  barRing.style === 'solid' && barRing.width === '2px' && barRing.offset === '3px',
  `the bar's ring is the same 2px outline at 3px offset as the rail's -- got ${JSON.stringify(barRing)}`,
)

// Tightened to the icon, per the record: five groups across a phone-width
// bar leave a 2px outline at 3px offset nowhere to go around a stacked
// icon-and-word. The outline extends 5px (2px width + 3px offset) past the
// icon's own box, so this also checks it does not spill into the
// neighbouring group's button.
const boxes = await expectGroup.evaluate((el) => {
  // Plain numbers rather than the DOMRects themselves: a DOMRect's
  // properties live on its prototype, so one handed back across the
  // evaluate boundary arrives as an empty object.
  const plain = (r) => ({ left: r.left, right: r.right, width: r.width })
  return {
    btn: plain(el.getBoundingClientRect()),
    icon: plain(el.querySelector('.icon-slot').getBoundingClientRect()),
    // a theme's dock draws no `.label` of the app's: none, where the app's own bar has one
    label: el.querySelector('.label') ? plain(el.querySelector('.label').getBoundingClientRect()) : null,
  }
})
const RING_EXTENT = 5
check(
  boxes.icon.width + 2 * RING_EXTENT < boxes.btn.width,
  `the ring goes round the icon alone, not icon + label -- icon ${Math.round(boxes.icon.width)}px inside a ${Math.round(boxes.btn.width)}px button`,
)
// A theme's dock hides the bar's labels under 480 px (icons alone, each named in its aria-label), and what it draws
// as the label carries no hook of the app's, so the app cannot measure it: there the ring wraps the icon alone
// because the app draws no label of its own.
if (boxes.label === null) {
  console.log("SKIP the label-wider-than-the-ring check: the theme's dock draws no label of the app's, and what it draws carries no hook the app may name, so it cannot be measured here")
} else {
  check(
    boxes.icon.width < boxes.label.width,
    `the label is wider than what the ring wraps, so the ring is demonstrably not around both -- icon ${Math.round(boxes.icon.width)}px vs label ${Math.round(boxes.label.width)}px`,
  )
}
check(
  boxes.icon.left - RING_EXTENT >= boxes.btn.left && boxes.icon.right + RING_EXTENT <= boxes.btn.right,
  'the ring stays inside its own group button rather than crowding its neighbours',
)

const spokenGroup = await expectGroup.getAttribute('aria-label')
check(
  spokenGroup === "Expect — 1 watch can't be checked: the firewall rules it needs aren't being logged",
  `the group speaks the same sentence about a bigger subject -- got ${JSON.stringify(spokenGroup)}`,
)
check(
  !/coverage|no-logging/i.test(spokenGroup ?? ''),
  'and it leaks no more internal vocabulary on the bar than it does on the rail',
)

const ringedGroups = await brokenGroups(page)
check(
  JSON.stringify(ringedGroups) === JSON.stringify(['Expect']),
  `only the group the break is behind rings -- got ${JSON.stringify(ringedGroups)}`,
)

// The deferral is honest only because the next tap resolves it. Expect
// holds one page today, so the tap lands straight on Watchlist -- the
// third and narrowest reading of the same sentence, the entry itself.
await dockOut(page)
await expectGroup.click()
check(
  await page
    .locator('.watchlist-page')
    .waitFor({ timeout: 5000 })
    .then(
      () => true,
      () => false,
    ),
  'tapping the ringed group resolves the claim: it lands on the page that carries the break',
)

// Back to Stream and back to a desk-width viewport, so the clearing below
// is still the chrome reading App.svelte's own poll rather than a page
// refetch of its own.
//
// Live is a two-page group since #616 (The fall, then Stream), so
// BottomBar's own single-page shortcut (group-btn aria-current="page")
// no longer applies to it -- tapping "Live" now raises a half-sheet,
// same as any other multi-page group, and Stream is picked from inside it.
await dockOut(page)
await groupButton(page, 'Live').click()
// The sheet (.sheet/.sheet-item) renders as a sibling of <nav
// class="bottom-bar">, not nested inside it -- see BottomBar.svelte.
await page.click('.sheet-item .label:text-is("Stream")')
// Resize back to desktop BEFORE waiting for input.rule: at mobile width
// FilterBar's inputs sit behind a closed drawer
// ({#if !viewportState.isMobile || drawerOpen}), so the selector can
// never appear until the viewport is desktop again.
await page.setViewportSize({ width: 1280, height: 720 })
// unfolds the strip if it is folded (under Glass it comes back folded) and waits for the field
await unfoldStreamFilter(page)
await ring.waitFor({ timeout: 5000 })

// --- Driven back out: covered, and the ring clears with no acknowledge ---
check(
  (await pushRecords([{ ordinal: 0, chain: 'forward', action: 'drop', log: true, dstPort: String(PORT) }])) === 200,
  'a filter table with a logging rule covering the entry is accepted',
)
settled = await settledRing()
check(settled?.coverage === 'covered', `the server now says covered (got ${settled?.coverage})`)
check(settled?.broken === false, 'the ring clears the moment coverage recovers -- a live reading, not a record')
check(
  (await ring.count()) === 0,
  'and it is gone from the bar entirely -- absent, never merely dimmed',
)

// The bar clears with it: same store, same live reading, no per-surface
// acknowledge state to go stale on a phone.
await page.setViewportSize({ width: 390, height: 844 })
await navReady(page, { timeout: 5000 })
check(
  (await brokenGroups(page)).length === 0,
  'the bar drops its ring the moment coverage recovers, just as the scene bars do',
)
// Under Glass the hidden label's name is always in aria-label, ring or not.
check(
  (await expectGroup.getAttribute('aria-label')) === (leg?.traits.dock ? 'Expect' : null),
  'and the group goes back to speaking its plain name',
)
await page.setViewportSize({ width: 1280, height: 720 })

// --- Cleanup: leave the shared instance the way live-watchlist-coverage.mjs
// expects to find it -- "tables pushed by earlier scenarios have no
// logging rules" is that scenario's own documented assumption.
check(
  (await pushRecords([{ ordinal: 0, chain: 'forward', action: 'drop' }])) === 200,
  'the table is reset to non-logging for whatever runs next',
)
await api(page.request, 'DELETE', `/api/definitions/${id}`)

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors.slice(0, 3))}`)

done()
