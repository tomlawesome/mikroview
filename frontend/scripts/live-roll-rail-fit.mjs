// SPDX-License-Identifier: AGPL-3.0-only
//
// #1425: the deck's name rail (Deck.svelte `nav.roll-rail`) was taller than
// a short window, so the first and last names were cut off. Ratified build
// ("Tighten, then roll", docs/design/screens/navigation/round-6/README.md):
// the gaps and letter spacing shrink continuously with the deck's height;
// below the point where even the tightest rail does not fit, the rail
// scrolls itself (never the app), showing the current name in full.
//
// Layout is the whole question, so only a real browser answers it. The
// connection banner is put up the way live-connection-states.mjs does it
// (a routed WebSocket that is closed and refused), because the banner is
// what takes the deck below its 720 px worst case.
//
// Cases (numbers match the issue's specification):
//  1. the rail's box stays inside .deck-shell at every window height
//  2. 1280x720 + banner, "Log every rule" current (its name is drawn
//     larger): every name fully in view and the rail does not scroll
//  3. a tall window: 18 px gaps and 0.18em letter spacing, as before
//  4. 1280x560 + banner: the rail scrolls itself, the current name is fully
//     in view, and the document's scroll position does not move
//  5. Tab to each name in that short window: the name is fully in view and
//     neither the document nor the deck scrolls (#1423)
//  6. gap and letter spacing shrink continuously (no jump) as the height falls

import { leg, session, feedSyslog, check, responsive, done } from './live-browser.mjs'

const { page, consoleErrors } = await session({ landing: 'fall', mocksApi: true, viewport: { width: 1280, height: 1400 } })
feedSyslog(40, 'roll-rail-fit')

let blocked = false
let current = null
await page.routeWebSocket('**/api/ws', (ws) => {
  if (blocked) {
    ws.close()
    return
  }
  current = ws
  const server = ws.connectToServer()
  ws.onMessage((m) => server.send(m))
  server.onMessage((m) => ws.send(m))
  ws.onClose(() => server.close())
  server.onClose(() => ws.close())
})
// The page's WebSocket was opened before the route was installed in a few
// engines; reload so every later connection goes through it.
await page.reload()
await page.waitForSelector('.roll-rail .rail-name', { timeout: 15000 })

// Past the 0.35s name transition, then until the deck and the rail have
// both stopped moving: a roll eases for a third of a second on an idle
// machine and far longer on a loaded runner, and a position read
// mid-roll is not the resting one. Two reads 200 ms apart that agree
// mean at rest.
const settle = async () => {
  await page.waitForTimeout(600)
  await page.waitForFunction(
    () =>
      new Promise((resolve) => {
        const read = () => [document.querySelector('.deck')?.scrollTop, document.querySelector('.roll-rail')?.scrollTop]
        const [deck, rail] = read()
        setTimeout(() => {
          const [deck2, rail2] = read()
          resolve(deck === deck2 && rail === rail2)
        }, 200)
      }),
    null,
    { timeout: 15000 },
  )
}

/** One read of everything the cases need, in a single evaluate. */
const measure = () =>
  page.evaluate(() => {
    const nav = document.querySelector('.roll-rail')
    // #1747: Glass's rail is a fixed top-right dock (nav.top-dock), a 40px row at the window's top: it lies over the page, not
    // inside .deck-shell (which starts below the banner), so what it must stay inside is the window.
    const shell = nav.classList.contains('top-dock') ? { top: 0, bottom: innerHeight } : document.querySelector('.deck-shell').getBoundingClientRect()
    const nb = nav.getBoundingClientRect()
    const cs = getComputedStyle(nav)
    const names = [...nav.querySelectorAll('.rail-name')].map((el) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return {
        text: el.textContent.trim(),
        top: r.top,
        bottom: r.bottom,
        on: el.classList.contains('on'),
        fontSize: parseFloat(s.fontSize),
        // computed letter-spacing 0 reads "normal": that is 0em, not NaN
        // a name set at no size (Glass's idle names, #1747) has no spacing to measure: 0
        spacingEm: parseFloat(s.fontSize) ? (parseFloat(s.letterSpacing) || 0) / parseFloat(s.fontSize) : 0,
      }
    })
    return {
      shell: { top: shell.top, bottom: shell.bottom },
      nav: { top: nb.top, bottom: nb.bottom, clientH: nav.clientHeight, scrollH: nav.scrollHeight, scrollTop: nav.scrollTop },
      gap: parseFloat(cs.rowGap),
      names,
      docScroll: document.scrollingElement.scrollTop,
      deckScroll: document.querySelector('.deck').scrollTop,
    }
  })

// A name is fully in view when its box lies inside both the rail's own box
// (a name scrolled out of the rail's overflow is clipped) and the deck
// shell (a rail that overruns the shell is clipped by it); for the top dock,
// the window (see measure).
const inView = (m, n) =>
  n.top >= Math.max(m.nav.top, m.shell.top) - 0.5 && n.bottom <= Math.min(m.nav.bottom, m.shell.bottom) + 0.5
const clipped = (m) => m.names.filter((n) => !inView(m, n)).map((n) => n.text)

const rollTo = async (name) => {
  // evaluate-click: a name scrolled out of a short rail cannot be
  // clicked by the pointer without Playwright scrolling the page for us.
  await page.evaluate((t) => {
    ;[...document.querySelectorAll('.roll-rail .rail-name')].find((e) => e.textContent.trim() === t).click()
  }, name)
  await page.waitForFunction(
    (t) => document.querySelector('.roll-rail .rail-name[aria-current="page"]')?.textContent.trim() === t,
    name,
    { timeout: 10000 },
  )
  await settle()
}

// --- 3. A tall window looks as it does today -------------------------------
await page.setViewportSize({ width: 1280, height: 1400 })
await settle()
let m = await measure()
// Glass draws the rail as a horizontal dock (src/themes/glass/floating.css): a
// flat gap (none, since #1747 the places sit in one row with their own margins)
// and no letter-spacing, whatever the height, so the Atlas II values (18px,
// 0.18em) become Glass's own.
// #1747, #1764: a theme with one scene at a time draws the rail as its fixed top dock
const topDock = leg?.traits.scenes === 'one'
const wantGap = topDock ? 0 : 18
const wantSpacing = topDock ? 0 : 0.18
check(m.gap === wantGap, `tall window: rail gaps are ${wantGap}px -- got ${m.gap}`)
const idle = m.names.filter((n) => !n.on)
check(
  idle.length > 0 && idle.every((n) => Math.abs(n.spacingEm - wantSpacing) < 0.005),
  `tall window: letter spacing is ${wantSpacing}em -- got ${JSON.stringify(idle.map((n) => n.spacingEm.toFixed(3)))}`,
)
check(clipped(m).length === 0, `tall window: every name in view -- clipped ${JSON.stringify(clipped(m))}`)

// --- Put the banner up ------------------------------------------------------
blocked = true
current?.close()
await page.waitForSelector('.banner-closed', { timeout: 15000 })

// --- 1. The rail's box never leaves the deck shell --------------------------
// Cases 1 and 6 sample the whole range; the current name is the last card
// (the larger-drawn worst case) for every sample.
await page.setViewportSize({ width: 1280, height: 1400 })
await rollTo('Log every rule')
const samples = []
const overruns = []
for (let h = 1400; h >= 400; h -= 20) {
  await page.setViewportSize({ width: 1280, height: h })
  await page.waitForTimeout(120)
  const s = await measure()
  samples.push({ h, gap: s.gap, spacing: s.names.find((n) => !n.on)?.spacingEm ?? 0 })
  if (s.nav.top < s.shell.top - 0.5 || s.nav.bottom > s.shell.bottom + 0.5) {
    overruns.push(`${h}px: rail [${s.nav.top.toFixed(1)}, ${s.nav.bottom.toFixed(1)}] vs shell [${s.shell.top.toFixed(1)}, ${s.shell.bottom.toFixed(1)}]`)
  }
}
check(
  overruns.length === 0,
  `the rail's box stays inside the deck shell at all ${samples.length} sampled heights with the banner up -- overruns at ${JSON.stringify(overruns)}`,
)

// --- 2. 1280x720 + banner: every name in view, nothing to scroll -----------
await page.setViewportSize({ width: 1280, height: 720 })
await settle()
m = await measure()
check(m.names.find((n) => n.on)?.text === 'Log every rule', 'the current card is Log every rule')
check(
  m.nav.top >= m.shell.top - 0.5 && m.nav.bottom <= m.shell.bottom + 0.5,
  `720+banner: the rail sits inside the deck shell -- rail [${m.nav.top.toFixed(1)}, ${m.nav.bottom.toFixed(1)}], shell [${m.shell.top.toFixed(1)}, ${m.shell.bottom.toFixed(1)}]`,
)
check(clipped(m).length === 0, `720+banner: every name fully in view -- clipped ${JSON.stringify(clipped(m))}`)
check(m.nav.scrollH <= m.nav.clientH + 1, `720+banner: the rail does not need to scroll -- scrollHeight ${m.nav.scrollH}, clientHeight ${m.nav.clientH}`)

// --- 6. Tightened, and continuously ----------------------------------------
// Glass's dock does not tighten: its gap stays 0 at every height.
check(
  topDock ? m.gap === 0 : m.gap >= 10 && m.gap < 18,
  `720+banner: gap is ${topDock ? 'the dock\'s fixed 0px' : 'tightened, between 10 and 18px'} -- got ${m.gap}`,
)
let worstGapStep = 0
let worstSpacingStep = 0
for (let i = 1; i < samples.length; i++) {
  worstGapStep = Math.max(worstGapStep, Math.abs(samples[i].gap - samples[i - 1].gap))
  worstSpacingStep = Math.max(worstSpacingStep, Math.abs(samples[i].spacing - samples[i - 1].spacing))
}
// 20px of window height per sample; a continuous rule moves the gap by no
// more than a few px over that, a step rule jumps by the whole 18 -> N.
check(worstGapStep <= 4, `gap changes continuously with height -- largest step over 20px of height is ${worstGapStep.toFixed(2)}px`)
check(worstSpacingStep <= 0.06, `letter spacing changes continuously -- largest step ${worstSpacingStep.toFixed(3)}em`)
check(
  samples.every((s, i) => i === 0 || s.gap <= samples[i - 1].gap + 0.01),
  'gap never grows as the window gets shorter',
)

// --- 4. A window too short for every name: the rail scrolls itself ----------
await page.setViewportSize({ width: 1280, height: 560 })
await settle()
await rollTo('The fall')
const docBefore = await page.evaluate(() => document.scrollingElement.scrollTop)
await rollTo('Log every rule')
m = await measure()
check(m.nav.top >= m.shell.top - 0.5 && m.nav.bottom <= m.shell.bottom + 0.5, `560+banner: the rail sits inside the deck shell -- rail [${m.nav.top.toFixed(1)}, ${m.nav.bottom.toFixed(1)}], shell [${m.shell.top.toFixed(1)}, ${m.shell.bottom.toFixed(1)}]`)
// Glass's dock is one fixed-height row that never overflows, so there is
// nothing for it to scroll: it must not need to.
check(
  topDock ? m.nav.scrollH <= m.nav.clientH + 1 : m.nav.scrollH > m.nav.clientH + 1,
  `560+banner: the rail ${topDock ? 'has nothing to scroll (the top dock is one row)' : 'scrolls itself'} -- scrollHeight ${m.nav.scrollH}, clientHeight ${m.nav.clientH}`,
)
const cur = m.names.find((n) => n.on)
check(!!cur && inView(m, cur), `560+banner: the current name (${cur?.text}) is fully in view -- name [${cur?.top.toFixed(1)}, ${cur?.bottom.toFixed(1)}], rail [${m.nav.top.toFixed(1)}, ${m.nav.bottom.toFixed(1)}]`)
check(m.docScroll === docBefore, `560+banner: rolling the rail leaves the document's scroll alone -- ${docBefore} -> ${m.docScroll}`)

await rollTo('The fall')
// The settle above can stop on a scroll that is still moving (WebKit): wait
// for the current name to be in view, then read it; the check still fails
// if it never gets there.
await page
  .waitForFunction(
    () => {
      const nav = document.querySelector('.roll-rail').getBoundingClientRect()
      const shell = document.querySelector('.deck-shell').getBoundingClientRect()
      const el = document.querySelector('.roll-rail .rail-name.on')
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.top >= Math.max(nav.top, shell.top) - 0.5 && r.bottom <= Math.min(nav.bottom, shell.bottom) + 0.5
    },
    null,
    { timeout: 5000 },
  )
  .catch(() => {})
m = await measure()
const first = m.names.find((n) => n.on)
check(!!first && inView(m, first), `560+banner: rolling back, the current name (${first?.text}) is fully in view -- name [${first?.top.toFixed(1)}, ${first?.bottom.toFixed(1)}], rail [${m.nav.top.toFixed(1)}, ${m.nav.bottom.toFixed(1)}], shell [${m.shell.top.toFixed(1)}, ${m.shell.bottom.toFixed(1)}]`)

// --- 5. Keyboard focus rolls the rail, never the app (#1423) ---------------
await page.evaluate(() => document.querySelector('.roll-rail .rail-name').focus())
await settle()
m = await measure()
const doc5 = m.docScroll
const deck5 = m.deckScroll
const count = m.names.length
for (let i = 0; i < count; i++) {
  const focused = await page.evaluate(() => {
    const el = document.activeElement
    return el?.classList.contains('rail-name') ? el.textContent.trim() : null
  })
  await settle()
  const s = await measure()
  const n = s.names.find((x) => x.text === focused)
  check(!!n && inView(s, n), `560+banner: focused "${focused}" is fully in view -- name [${n?.top.toFixed(1)}, ${n?.bottom.toFixed(1)}], rail [${s.nav.top.toFixed(1)}, ${s.nav.bottom.toFixed(1)}]`)
  check(s.docScroll === doc5, `560+banner: focusing "${focused}" leaves the document's scroll alone -- ${doc5} -> ${s.docScroll}`)
  check(s.deckScroll === deck5, `560+banner: focusing "${focused}" does not roll the deck -- ${deck5} -> ${s.deckScroll}`)
  await page.keyboard.press('Tab')
}

check(await responsive(page), 'main thread responsive')
check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
