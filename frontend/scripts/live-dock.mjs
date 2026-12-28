// SPDX-License-Identifier: AGPL-3.0-only
//
// The helpers that bring a theme's dock out, put the pointer away from it and press a place of the deck.
// Split from live-browser.mjs (#1837) so that `make fidelity` (tests/fidelity/screens.mjs) can use them: this
// module starts nothing at import, checks no MV_* setting and must not import live-browser.mjs, which ends the
// process when MV_URL is unset. live-browser.mjs re-exports them, so no scenario changes.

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
// Used by live-browser.mjs (dockTucked) too.
export const blobShown = () => {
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
 * The locator of one place of the deck by its name: under a theme's dock the place whose `[data-tip]` is `name`, else
 * the roll rail's name button. Not the bottom bar: see groupButton.
 */
export function placeButton(page, name) {
  return page.locator(`${PLACE}[data-tip="${name}"]`).or(page.locator(`.roll-rail button.rail-name:text-is("${name}")`))
}

/**
 * clickPlace presses a place of the deck by its name, as goTo does. Call dockOut first, as before any click on the dock.
 */
export async function clickPlace(page, name, options) {
  await placeButton(page, name).click(options)
}
