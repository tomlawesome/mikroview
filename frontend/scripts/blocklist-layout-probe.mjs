// SPDX-License-Identifier: AGPL-3.0-only
//
// #1793: the blocklist builder's two-column body in narrow windows, measured
// in a real browser (layout does not exist in jsdom). Shared by
// live-blocklist-tail.mjs (the wizard's stage) and live-blocklist-builder.mjs
// (the page), which render the same body. Deliberately not named live-*.mjs:
// scripts/run-scenarios.sh globs that pattern and would run this as a scenario.
//
// Call it with at least two lists on and no key minted, so the key prompt
// ("The push needs a key") is on screen. It restores the viewport it found.

import { check } from './live-browser.mjs'

const WIDTHS = [
  // [width, height, left column wants, right column wants]; null = not pinned
  [1024, 700, null, null],
  [1200, 700, 486, 380],
  [1300, 700, 586, 380],
  [1440, 900, 620, 486],
]

const near = (a, b) => Math.abs(a - b) <= 1

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

// Everything measured, in one round trip, in CSS pixels.
async function measure(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }
    }
    const body = document.querySelector('.page.wiz .body.wide')
    const left = body?.querySelector('.col.left')
    const right = body?.querySelector('.col.right')
    const sizes = (el) => (el ? { sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY } : null)
    const cards = [...(left?.querySelectorAll('section.lcard') ?? [])]
    const rows = [...(right?.querySelectorAll('.ledger > .row') ?? [])]
    const foot = document.querySelector('.page.wiz .foot')
    const copy = foot?.querySelector('button.primary')
    const out = {
      vw: window.innerWidth,
      vh: window.innerHeight,
      docSw: document.documentElement.scrollWidth,
      docCw: document.documentElement.clientWidth,
      body: sizes(body),
      left: { ...box(left), ...sizes(left) },
      right: { ...box(right), ...sizes(right) },
      block: box(right?.querySelector('pre.script')),
      pass: box(right?.querySelector('#bl-key-password')),
      copyBtn: box(right?.querySelector('.copyrow button')),
      lastCard: box(cards[cards.length - 1]),
      lastRow: box(rows[rows.length - 1]),
      foot: box(foot),
      footCopy: copy ? { ...box(copy), disabled: copy.disabled } : null,
      scrolled: null,
    }
    if (body) {
      body.scrollTop = body.scrollHeight
      out.scrolled = {
        top: body.scrollTop,
        lastRow: box(rows[rows.length - 1]),
        foot: box(foot),
        footCopy: copy ? box(copy) : null,
      }
      body.scrollTop = 0
    }
    return out
  })
}

function commonChecks(m, w, h) {
  const at = `at ${w}`
  const r = m.right
  check(r.width >= 380 - 1, `right column ${Math.round(r.width)} px, wants at least 380 ${at}`)
  check(
    near(m.block.width, r.width),
    `the block ${Math.round(m.block.width)} px, wants the right column's ${Math.round(r.width)} ${at}`,
  )
  check(near(m.pass.width, 220), `password field ${Math.round(m.pass.width)} px, wants 220 ${at}`)
  check(
    m.pass.left >= r.left - 1 && m.pass.right <= r.right + 1,
    `password field spans ${Math.round(m.pass.left)}-${Math.round(m.pass.right)}, wants inside the right column ${Math.round(r.left)}-${Math.round(r.right)} ${at}`,
  )
  const over = [
    ['body', m.body.sw, m.body.cw],
    ['left column', m.left.sw, m.left.cw],
    ['right column', m.right.sw, m.right.cw],
    ['document', m.docSw, m.docCw],
  ].filter(([, sw, cw]) => sw > cw)
  check(over.length === 0, `nothing scrolls sideways ${at}; over: ${over.map(([n, sw, cw]) => `${n} ${sw} > ${cw}`).join(', ') || 'none'}`)
  const insideWindow = (b) => b && b.left >= 0 && b.right <= w && b.top >= 0 && b.bottom <= h
  const c = m.footCopy
  check(!!c && !c.disabled && insideWindow(c), `foot Copy at ${c ? `${Math.round(c.left)},${Math.round(c.top)}-${Math.round(c.right)},${Math.round(c.bottom)}` : 'missing'}, ${c?.disabled ? 'disabled' : 'enabled'}, wants inside ${w}x${h} unscrolled ${at}`)
  const s = m.scrolled?.footCopy
  check(insideWindow(s), `foot Copy at ${s ? `${Math.round(s.left)},${Math.round(s.top)}-${Math.round(s.right)},${Math.round(s.bottom)}` : 'missing'}, wants inside ${w}x${h} with the body scrolled to the end ${at}`)
}

function twoColumns(m, w, wantLeft, wantRight) {
  const at = `at ${w}`
  check(m.right.left > m.left.right, `two columns: right column starts ${Math.round(m.right.left)}, left ends ${Math.round(m.left.right)}, wants right past left ${at}`)
  if (wantLeft != null) check(near(m.left.width, wantLeft), `left column ${Math.round(m.left.width)} px, wants ${wantLeft} ${at}`)
  if (wantRight != null) check(near(m.right.width, wantRight), `right column ${Math.round(m.right.width)} px, wants ${wantRight} ${at}`)
  check(m.body.oy === 'hidden', `body overflow-y ${m.body.oy}, wants hidden ${at}`)
  check(m.left.oy === 'auto' && m.right.oy === 'auto', `column overflow-y ${m.left.oy} / ${m.right.oy}, wants auto / auto ${at}`)
}

function oneColumn(m, w) {
  const at = `at ${w}`
  check(m.right.top >= m.left.bottom - 1, `one column: right column top ${Math.round(m.right.top)}, left bottom ${Math.round(m.left.bottom)}, wants right below left ${at}`)
  check(near(m.left.left, m.right.left), `columns' left edges ${Math.round(m.left.left)} and ${Math.round(m.right.left)}, wants the same ${at}`)
  check(near(m.left.width, 720) && near(m.right.width, 720), `columns ${Math.round(m.left.width)} and ${Math.round(m.right.width)} px, wants 720 each ${at}`)
  check(m.body.oy === 'auto', `body overflow-y ${m.body.oy}, wants auto ${at}`)
  check(m.left.oy === 'visible' && m.right.oy === 'visible', `column overflow-y ${m.left.oy} / ${m.right.oy}, wants visible / visible ${at}`)
  check(m.left.sh <= m.left.ch && m.right.sh <= m.right.ch, `column scroll heights ${m.left.sh}/${m.left.ch} and ${m.right.sh}/${m.right.ch}, wants none over their client height ${at}`)
  check(m.body.sh > m.body.ch, `body scroll height ${m.body.sh}, client ${m.body.ch}, wants it to scroll ${at}`)
  const lr = m.scrolled?.lastRow
  const ft = m.scrolled?.foot
  check(!!lr && !!ft && lr.bottom <= ft.top, `last ledger row bottom ${lr ? Math.round(lr.bottom) : 'missing'}, foot top ${ft ? Math.round(ft.top) : 'missing'}, wants row above foot with the body at its end ${at}`)
  check(m.lastCard.bottom <= m.block.top, `last list card bottom ${Math.round(m.lastCard.bottom)}, block top ${Math.round(m.block.top)}, wants card above block ${at}`)
  check(m.block.top < m.pass.top, `block top ${Math.round(m.block.top)}, password field top ${Math.round(m.pass.top)}, wants block above field ${at}`)
  check(m.pass.top < m.copyBtn.top, `password field top ${Math.round(m.pass.top)}, Copy button top ${Math.round(m.copyBtn.top)}, wants field above button ${at}`)
  check(m.copyBtn.top < m.lastRow.top, `Copy button top ${Math.round(m.copyBtn.top)}, ledger last row top ${Math.round(m.lastRow.top)}, wants button above ledger ${at}`)
}

/**
 * Measures the open builder body at 1024, 1200, 1300 and 1440 (checks 1-10),
 * and, when `withSwitch`, at 1154 and 1153 (check 11). Restores the viewport.
 */
export async function checkBlocklistLayout(page, label, { withSwitch = false } = {}) {
  const original = page.viewportSize()
  try {
    for (const [w, h, wantLeft, wantRight] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h })
      await settle(page)
      const m = await measure(page)
      if (!m.body || !m.right.width || !m.pass || !m.block) {
        check(false, `${label}: the body, block or key field was not found at ${w}`)
        continue
      }
      console.log(`${label} ${w}: left ${Math.round(m.left.width)} right ${Math.round(m.right.width)}`)
      commonChecks(m, w, h)
      if (w === 1024) oneColumn(m, w)
      else twoColumns(m, w, wantLeft, wantRight)
    }
    if (withSwitch) {
      await page.setViewportSize({ width: 1154, height: 700 })
      await settle(page)
      const wide = await measure(page)
      check(wide.right.left > wide.left.right, `at 1154 right column starts ${Math.round(wide.right.left)}, left ends ${Math.round(wide.left.right)}, wants two columns`)
      check(near(wide.left.width, 440) && near(wide.right.width, 380), `at 1154 columns ${Math.round(wide.left.width)} and ${Math.round(wide.right.width)} px, wants 440 and 380`)
      await page.setViewportSize({ width: 1153, height: 700 })
      await settle(page)
      const narrow = await measure(page)
      check(narrow.right.top >= narrow.left.bottom - 1, `at 1153 right column top ${Math.round(narrow.right.top)}, left bottom ${Math.round(narrow.left.bottom)}, wants one column`)
    }
  } finally {
    if (original) await page.setViewportSize(original)
    await settle(page)
  }
}
