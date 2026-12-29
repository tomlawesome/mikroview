// SPDX-License-Identifier: AGPL-3.0-only
//
// #1811: the flags tables name their roles outright. Laid out as blocks (as a
// phone-width style does), a browser drops a table's implicit roles from the
// accessibility tree; the explicit ones stay. Here a style in the page turns
// every part of the table into a block, and the tree must still show the
// headings, the rows and the cells, with the drawer's row among them.

import { session, check, done, feedPortScan, waitForFlag, openFlags, DESKTOP_VIEWPORT } from './live-browser.mjs'

const SOURCE_IP = '198.51.100.231'
const { page, consoleErrors } = await session({ viewport: DESKTOP_VIEWPORT })

feedPortScan(40, SOURCE_IP)
const raised = await waitForFlag(page, SOURCE_IP)
check(raised.ok, raised.message)

if (raised.ok) {
  await openFlags(page)
  const table = page.locator('table.ftable').first()
  await table.locator('tr.frow').first().waitFor({ timeout: 15000 })
  await table.locator('tr.frow button.openc').first().click()
  await table.locator('tr.drawer').waitFor({ timeout: 5000 })

  const tree = async () => ({
    table: await page.getByRole('table').count(),
    heads: await table.getByRole('columnheader').count(),
    rows: await table.getByRole('row').count(),
    cells: await table.getByRole('cell').count(),
    groups: await table.getByRole('rowgroup').count(),
  })
  const domParts = () =>
    table.evaluate((t) => ({
      heads: t.querySelectorAll('th').length,
      rows: t.querySelectorAll('tr').length,
      cells: t.querySelectorAll('td').length,
    }))

  const dom = await domParts()
  const before = await tree()
  check(before.table >= 1 && before.heads === dom.heads, `laid out as a table: ${dom.heads} headings in the tree (got ${before.heads})`)
  check(before.rows === dom.rows && before.cells === dom.cells, `and ${dom.rows} rows, ${dom.cells} cells (got ${before.rows}, ${before.cells})`)

  // #1719: in a window between a phone and the desktop, the table is as wide as its pane and no wider: nothing
  // pushes it sideways, and no cell's text runs past its cell. At 760 it was 767 wide in a 702 pane.
  // 900 and 1280 are the widths that already fit; they pin that the narrow rule leaves them alone.
  await table.locator('tr.frow button.openc').first().click() // close the drawer: the rows alone
  await table.locator('tr.drawer').waitFor({ state: 'detached', timeout: 5000 })
  for (const width of [700, 740, 760, 800, 860, 900, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(300)
    const fit = await table.evaluate((t) => {
      const pane = t.closest('.flags') ?? t.parentElement
      const cut = [...t.querySelectorAll('th, td')]
        // a heading kept only for screen readers is clipped away whole on purpose: none of it is there to be cut
        .filter((c) => getComputedStyle(c).clipPath !== 'inset(50%)')
        .filter((c) => c.scrollWidth > c.clientWidth + 1)
        .map((c) => `${c.className || c.tagName}: ${c.scrollWidth} in ${c.clientWidth}`)
      return { table: Math.round(t.getBoundingClientRect().width), pane: pane.clientWidth, paneScroll: pane.scrollWidth, cut }
    })
    check(
      fit.table <= fit.pane && fit.paneScroll <= fit.pane,
      `at ${width}px the flags table fits its pane: table ${fit.table}, pane ${fit.pane}, pane scrolls to ${fit.paneScroll}`,
    )
    check(fit.cut.length === 0, `at ${width}px no cell's text is cut off -- got ${JSON.stringify(fit.cut)}`)
  }
  await page.setViewportSize(DESKTOP_VIEWPORT)
  await table.locator('tr.frow button.openc').first().click()
  await table.locator('tr.drawer').waitFor({ timeout: 5000 })

  // through the style object model: the page's content policy refuses a style tag
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('.ftable, .ftable thead, .ftable tbody, .ftable tr, .ftable th, .ftable td { display: block !important; }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
  })
  check((await table.locator('tr.frow').first().evaluate((e) => getComputedStyle(e).display)) === 'block', 'the rows are laid out as blocks')

  const after = await tree()
  check(after.table >= 1, 'as blocks, the accessibility tree still has the table')
  check(after.heads === dom.heads && after.heads > 0, `still ${dom.heads} column headings (got ${after.heads})`)
  check(after.rows === dom.rows, `still ${dom.rows} rows, the drawer\'s among them (got ${after.rows})`)
  check(after.cells === dom.cells && after.cells > 0, `still ${dom.cells} cells (got ${after.cells})`)
  check(after.groups > 0, `still the row groups (got ${after.groups})`)
  check(
    (await table.getByRole('cell').filter({ hasText: SOURCE_IP }).count()) > 0,
    'the flag\'s source is still found as a cell by its text',
  )
}

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
