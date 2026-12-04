// SPDX-License-Identifier: AGPL-3.0-only
//
// #1587: Settings > new settings (ConfigUpgrade) lists one setting a
// row in labelled columns. The "what it does" column was squeezed to
// ~50px inside a ~560px panel, so each description wrapped a word or two
// a line and its header wrapped onto three lines.
//
// Measured in a real browser, because jsdom has no layout:
//  - at 1600x900 and 1280x800 each row's description cell is at least
//    32ch wide (ch of the cell's own font), its text has at least 3
//    words a line on average, and the "what it does" header is one line;
//  - at 600px (the component's max-width:700px narrow layout) the
//    description takes the row's full width less the checkbox gutter.

import { session, check, done, goTo } from './live-browser.mjs'

const SEC = '#engineroom-new-settings'
const MIN_CH = 32
const MIN_WORDS_PER_LINE = 3

const { page } = await session()
await goTo(page, 'Settings')
await page.waitForSelector(SEC, { state: 'attached', timeout: 15000 })

async function measure() {
  await page.locator(SEC).scrollIntoViewIfNeeded()
  await page.waitForTimeout(500)
  return page.evaluate((sec) => {
    const root = document.querySelector(sec)
    const rows = [...root.querySelectorAll('.srow')].filter((r) => r.getClientRects().length)
    const cells = rows.map((row) => {
      const ds = row.querySelector('.ds')
      const cs = getComputedStyle(ds)
      const probe = document.createElement('span')
      probe.style.cssText = `position:absolute;visibility:hidden;width:1ch;font:${cs.font}`
      ds.appendChild(probe)
      const ch = probe.getBoundingClientRect().width
      probe.remove()
      const r = ds.getBoundingClientRect()
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2
      const text = (ds.textContent || '').trim()
      const words = text ? text.split(/\s+/).length : 0
      const lines = Math.max(1, Math.round(r.height / lh))
      return { width: r.width, ch, widthCh: r.width / ch, words, lines, rowWidth: row.getBoundingClientRect().width, text }
    })
    const lab = [...root.querySelectorAll('.colhead .lab')].find((l) => /what it does/i.test(l.textContent))
    let headLines = 0
    let headW = 0
    if (lab) {
      const lr = lab.getBoundingClientRect()
      const lh = parseFloat(getComputedStyle(lab).lineHeight) || parseFloat(getComputedStyle(lab).fontSize) * 1.2
      headLines = Math.max(1, Math.round(lr.height / lh))
      headW = lr.width
    }
    return { cells, headLines, headW, hasHead: !!lab, panel: root.getBoundingClientRect().width }
  }, SEC)
}

for (const vp of [
  { width: 1600, height: 900 },
  { width: 1280, height: 800 },
]) {
  await page.setViewportSize(vp)
  const m = await measure()
  const tag = `${vp.width}x${vp.height}`
  check(m.cells.length > 0, `${tag}: the new settings list shows rows (${m.cells.length})`)
  check(m.hasHead, `${tag}: the "what it does" column header is there`)
  const narrow = m.cells.filter((c) => c.widthCh < MIN_CH)
  const min = Math.min(...m.cells.map((c) => c.widthCh))
  check(
    narrow.length === 0,
    `${tag}: every description cell is at least ${MIN_CH}ch wide (narrowest ${min.toFixed(1)}ch, ${Math.round(Math.min(...m.cells.map((c) => c.width)))}px; panel ${Math.round(m.panel)}px)`,
  )
  const thin = m.cells.filter((c) => c.words >= 6 && c.words / c.lines < MIN_WORDS_PER_LINE)
  check(
    thin.length === 0,
    `${tag}: descriptions average ${MIN_WORDS_PER_LINE}+ words a line (${thin.length} rows below; first: ${thin[0] ? `${thin[0].words} words on ${thin[0].lines} lines` : 'none'})`,
  )
  check(m.headLines === 1, `${tag}: the "what it does" header sits on one line (${m.headLines} lines, ${Math.round(m.headW)}px wide)`)
}

// Narrow layout: description spans the row, less the checkbox gutter.
await page.setViewportSize({ width: 600, height: 900 })
{
  const m = await measure()
  check(m.cells.length > 0, '600px: the new settings list shows rows')
  const short = m.cells.filter((c) => c.width < c.rowWidth - 60)
  check(
    short.length === 0,
    `600px: descriptions get the full row width less the checkbox gutter (${short.length} short; first ${short[0] ? `${Math.round(short[0].width)}px of ${Math.round(short[0].rowWidth)}px` : 'none'})`,
  )
}

done()
