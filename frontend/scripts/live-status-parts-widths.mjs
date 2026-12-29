// SPDX-License-Identifier: AGPL-3.0-only
//
// #1810: the status parts (connection, watch mark, account button) are drawn
// once each, whole inside the window and pressable, at 701, 820 and 1024 px --
// widths on either side of a theme's `statusInHeadQuery` line, where they move
// between the page's title row and the theme's dock. Whichever place a width
// puts them, there is exactly one of each and it can be used. Driven under
// the normal pass and under a theme leg alike: it asserts the outcome, not
// the place.

import { session, check, done, openAccountMenu, waitUntil, DESKTOP_VIEWPORT } from './live-browser.mjs'

const WIDTHS = [701, 820, 1024]
const PARTS = [
  { name: 'connection', selector: '.conn', press: false },
  { name: 'watch mark', selector: '.wmk', press: true },
  { name: 'account button', selector: '.account button.chip', press: true },
]

const { page, consoleErrors } = await session({ viewport: DESKTOP_VIEWPORT })

// The ones a person can see: laid out, inside no hidden or aria-hidden ancestor.
async function drawn(selector) {
  return page.evaluate((sel) => {
    const out = []
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (el.closest('[aria-hidden="true"], [hidden], [inert]')) continue
      const s = getComputedStyle(el)
      if (s.visibility === 'hidden' || s.display === 'none') continue
      out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
    }
    return out
  }, selector)
}

for (const width of WIDTHS) {
  await page.setViewportSize({ width, height: 900 })
  await page.waitForTimeout(500)
  const inside = (b) => b.left >= 0 && b.top >= 0 && b.right <= width && b.bottom <= 900
  for (const part of PARTS) {
    // pressing the watch mark moves the page to the watchlist, and the title row with the account button slides in with
    // it: wait until the part is inside the window and has stopped, for 5 s at most, then judge it
    let last = ''
    await waitUntil(async () => {
      const now = await drawn(part.selector)
      const at = JSON.stringify(now)
      const still = at === last
      last = at
      return still && now.length === 1 && inside(now[0])
    }, 5000, 100)
    const found = await drawn(part.selector)
    check(found.length === 1, `${width} px: the ${part.name} is drawn once (got ${found.length})`)
    if (found.length !== 1) continue
    const b = found[0]
    check(inside(b), `${width} px: the ${part.name} is whole inside the window (${JSON.stringify(b)})`)
    if (!part.press) continue
    const target = page.locator(part.selector).filter({ visible: true }).first()
    await target.click({ timeout: 5000 }).catch((err) => check(false, `${width} px: the ${part.name} can be pressed -- ${err.message.split('\n')[0]}`))
  }
  // the account menu opens from the one button, and is put away again
  await openAccountMenu(page)
  check((await page.locator('.account .menu').count()) === 1, `${width} px: the account menu opened`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
}

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
