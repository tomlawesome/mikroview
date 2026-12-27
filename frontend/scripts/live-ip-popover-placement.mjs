// SPDX-License-Identifier: AGPL-3.0-only
//
// #1600: the (i) info box next to an address must stay on screen and
// attached to its (i). It used to be position: fixed at the click-time
// point, clamped only to innerHeight - 60, with no max-height: on a row
// near the bottom its lower rows were cut off, and scrolling the list
// left it stuck on screen, detached from its row.
//
// What this proves, in a real browser at a short viewport:
//   1. opened on a row near the bottom, the box lies wholly inside the
//      viewport, and its last row is visible or reachable by scrolling
//      inside the box;
//   2. scrolling the list moves the box with its (i): top 6px (+-2) below
//      the (i)'s bottom, or bottom 6px (+-2) above the (i)'s top if flipped;
//   3. scrolling the (i) out of view closes the box;
//   4. Escape still closes it.

import { session, feedSyslog, check, done, waitForStreamRows } from './live-browser.mjs'

const VIEWPORT = { width: 1366, height: 600 }
const BOX = '[role="dialog"][aria-label^="IP investigation"]'
const TRIGGER = '.grid .row button[aria-label^="Investigate "]'
const TOL = 2
// The box sits GAP px off its (i) (IpLookupPopover.svelte's GAP); "attached"
// means that gap holds, within TOL, wherever the (i) moves (#1611).
const GAP = 6

const { page } = await session({ viewport: VIEWPORT })
feedSyslog(120, 'live-ip-popover-placement')
await waitForStreamRows(page, 60)

// Which list element scrolls is read, not assumed.
const scrollerSel = '.grid-body'
const scrollable = await page.$eval(scrollerSel, (el) => el.scrollHeight - el.clientHeight)
check(scrollable > 200, `the list scrolls at ${VIEWPORT.height}px high (${scrollable}px to spare)`)

// The trigger whose bottom is lowest while still fully on screen.
async function lowestVisibleTrigger() {
  // Returns the element itself, not an index: more stream rows arriving
  // would make the nth row a different one (Firefox, #1735).
  const handle = await page.evaluateHandle(
    ([sel, h]) => {
      let best = null
      let bestBottom = -1
      for (const e of document.querySelectorAll(sel)) {
        const r = e.getBoundingClientRect()
        if (r.top >= 0 && r.bottom <= h - 4 && r.bottom > bestBottom) {
          best = e
          bestBottom = r.bottom
        }
      }
      return best
    },
    [TRIGGER, VIEWPORT.height],
  )
  return handle.asElement()
}
async function waitSettled() {
  await page.locator(BOX).waitFor({ state: 'visible', timeout: 5000 })
  await page
    .waitForFunction(
      (sel) => {
        const el = document.querySelector(sel)
        return !!el && !/Looking up/.test(el.textContent ?? '')
      },
      BOX,
      { timeout: 10000 },
    )
    .catch(() => {})
}

const boxRect = () => page.$eval(BOX, (el) => {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
})

const trigger = await lowestVisibleTrigger()
check(trigger !== null, 'a row with an (i) sits near the bottom of the short viewport')
const triggerRect = () => trigger.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom }
})
const nearBottom = await triggerRect()
check(
  nearBottom.bottom > VIEWPORT.height * 0.6,
  `the chosen (i) is in the lower part of the screen (bottom ${Math.round(nearBottom.bottom)} of ${VIEWPORT.height})`,
)

await trigger.click()
await waitSettled()

// --- 1. Wholly on screen, last row reachable ---------------------------
const r1 = await boxRect()
check(
  r1.top >= -1 && r1.bottom <= VIEWPORT.height + 1 && r1.left >= -1 && r1.right <= VIEWPORT.width + 1,
  `the box is wholly inside the viewport -- ${JSON.stringify(r1)}`,
)
const reach = await page.$eval(BOX, (el) => {
  el.scrollTop = el.scrollHeight
  const box = el.getBoundingClientRect()
  const last = [...el.children].filter((c) => c.getBoundingClientRect().height > 0).pop()
  const lr = last.getBoundingClientRect()
  return { lastBottom: lr.bottom, boxBottom: box.bottom, boxTop: box.top }
})
check(
  reach.lastBottom <= reach.boxBottom + 1,
  `the box's last row is visible, or reachable by scrolling inside the box (${JSON.stringify(reach)})`,
)
await page.$eval(BOX, (el) => { el.scrollTop = 0 })

// --- 2. It follows its (i) when the list scrolls -----------------------
async function attached() {
  const b = await boxRect()
  const t = await triggerRect()
  const below = Math.abs(b.top - t.bottom - GAP)
  const above = Math.abs(t.top - b.bottom - GAP)
  return { b, t, ok: below <= TOL || above <= TOL }
}
const flush = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

const startAt = await attached()
check(startAt.ok, `at open the box touches its (i) -- ${JSON.stringify(startAt)}`)

// The live feed holds this list at scrollTop 0 while Autoscroll is on, so a
// first step upwards is a no-op (#1611): go down first, then back up.
for (const delta of [40, -25]) {
  const before = await triggerRect()
  await page.$eval(scrollerSel, (el, d) => { el.scrollTop = Math.max(0, el.scrollTop + d) }, delta)
  await flush()
  const after = await triggerRect()
  // The list must actually have moved the (i), or this proves nothing.
  check(Math.abs(after.top - before.top) >= 5, `scrolling the list by ${delta}px moved the (i) (${before.top} -> ${after.top})`)
  if (await page.locator(BOX).count()) {
    const a = await attached()
    check(a.ok, `after scrolling ${delta}px the box is still attached to its (i) -- ${JSON.stringify(a)}`)
  } else {
    check(false, `after scrolling ${delta}px the box closed although its (i) is still in view`)
  }
}

// --- 3. Its (i) scrolled out of view: the box is gone ------------------
// Scroll and read in one synchronous step: the box closes on the scroll
// event, which releases its stream hold, and new rows then snap the list
// back to the top and put the (i) back in view (#1611). A later read, even
// one flush later, can see that.
const outOfView = await trigger.evaluate((el) => {
  // Off the page already: it has no list to scroll, and it is gone.
  if (!el.isConnected) return true
  const body = el.closest('.grid-body')
  body.scrollTop = body.scrollHeight
  if (!el.isConnected) return true
  const r = el.getBoundingClientRect()
  return r.bottom < 0 || r.top > window.innerHeight
}).catch((e) => {
  // Only the (i) leaving the page counts as "gone"; any other failure
  // (a crash, a bad selector) must fail the run, not pass this check.
  if (/detached|not attached|no node found|Target closed|Execution context was destroyed/i.test(String(e?.message ?? e))) return true
  throw e
})
await flush()
check(outOfView, 'the (i) has been scrolled out of view')
await page.locator(BOX).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
check((await page.locator(BOX).count()) === 0, 'scrolling the (i) out of view closes the box')

// --- 4. Escape still closes it ----------------------------------------
await page.$eval(scrollerSel, (el) => { el.scrollTop = 0 })
await flush()
await page.locator(TRIGGER).first().click()
await page.locator(BOX).waitFor({ state: 'visible', timeout: 5000 })
await page.keyboard.press('Escape')
await page.locator(BOX).waitFor({ state: 'detached', timeout: 5000 }).catch(() => {})
check((await page.locator(BOX).count()) === 0, 'Escape closes the box')

done()
