// SPDX-License-Identifier: AGPL-3.0-only
//
// #488: metrics ships three views of one data set -- Seismograph
// (default), Register, Table -- chosen in the page header and persisted
// as a per-user preference, with the cursor's minute surviving every
// switch (docs/design/screens/metrics/DESIGN.md).
//
// Three claims here cannot be proved anywhere but a real browser:
//
//  - The drawn views measure their own box and size their SVG in real
//    CSS pixels. jsdom reports every box as zero, so a unit test renders
//    a drum at its fallback width and would pass while the real page
//    drew nothing.
//  - "Persisted and applied before first paint" is a claim about a
//    reload: the preference has to be in localStorage *and* read
//    synchronously at module load. A store test proves the write; only a
//    reload proves the read beats the paint.
//  - "The cursor's selected minute survives every view switch" is a
//    claim across three components mounting and unmounting, which is
//    exactly the wiring a mocked store hides.
//
// Note on waiting: page.isVisible() returns immediately, so a check
// written with it races the render and passes or fails on timing. Every
// wait below goes through a locator's waitFor().
//
// And a second trap this scenario walked straight into on its first run:
// **an SVG <line> is never "visible" to Playwright.** Visibility is
// decided on getBoundingClientRect(), which for SVG returns the geometry
// box, not the stroked one -- so a vertical line has width 0, an empty
// box, and resolves hidden however plainly the operator can see it. The
// amber brink edge fails the same test, and it is on screen in every
// screenshot of this page. So the cursor is waited for by its band (a
// real 8px-wide rect at the same x) and then asserted on its geometry
// and its stroke, which is what "the cursor is drawn here" actually
// means. Do not "fix" a hidden line by widening the timeout: it will
// never become visible.

import { session, feedSyslog, feedPortScan, waitForFlag, check, responsive, done, goTo, waitForStreamRows, apiUrl, leg } from './live-browser.mjs'

// Enough traffic for several minutes of the hour to carry a rate, and a
// scan so at least one flag type has an episode to draw a tick for.
const { page, consoleErrors } = await session()

feedSyslog(240, 'metrics-views')
feedPortScan(20, '203.0.113.44')
await waitForStreamRows(page, 100)
await waitForFlag(page, '203.0.113.44')

// #700 moved the view switcher off Metrics.svelte's own `.views` and onto the scene bar (SceneBar.svelte:62-72):
// `.switch[role="group"][aria-label="Metrics view"]`, holding `button.sw[aria-pressed]` rows. The switch also
// dropped title case for its labels -- METRICS_VIEWS in lib/metrics.svelte.ts:33-37 renders 'seismograph',
// 'register', 'table', lowercase throughout.
const VIEW_SWITCH = '.switch[aria-label="Metrics view"]'
const VIEW_BUTTON = (name) => `${VIEW_SWITCH} button.sw:text-is("${name}")`
// #1749: under Glass the seismograph is the theme's own layer (themes/glass/GlassSeismograph.svelte, round 76):
// smoothed lines in one `.seis` pane, a scrub line for the cursor and a capsule reading its minute; its header holds
// no figures. The drum-specific claims below branch on SEIS_LAYER; the shared ones
// (real-pixel sizing, the cursor surviving a switch, the minute it reads) hold for both.
// #1764: the leg's pack draws the seismograph (its `metrics.seismograph` layer)
const SEIS_LAYER = leg?.traits.layers?.includes('metrics.seismograph') ?? false
const SEISMOGRAPH = SEIS_LAYER ? '.seis svg' : '.drum svg'
// The drawn cursor on the seismograph: the drum's line.cursor (waited on by its band), Glass's chosen scrub line.
const SEIS_CURSOR = SEIS_LAYER ? 'line.scrub.chosen' : 'line.cursor'
// The minute the seismograph's cursor reads: the drum's cursor label, Glass's capsule (HH:MM, "the brink · " first
// when the cursor is the newest minute).
const seisMinute = async (page) => {
  const raw = (await page.locator(SEIS_LAYER ? `${SEISMOGRAPH} text.call-a` : `${SEISMOGRAPH} text.cursor-label`).textContent()).trim()
  return raw.replace(/^the brink · /, '')
}
const waitForSeisCursor = (page, timeout) =>
  SEIS_LAYER
    ? page.waitForFunction((sel) => document.querySelector(sel) !== null, `${SEISMOGRAPH} ${SEIS_CURSOR}`, { timeout })
    : page.locator(cursorBand(SEISMOGRAPH)).waitFor({ state: 'visible', timeout })
const REGISTER = '.register .paper svg'
const TABLE = '.table-view table'
// The cursor's band is the part with a real box; the line beside it is
// what carries the geometry. See the note above for why the line itself
// can never be waited on.
const cursorBand = (root) => `${root} rect.cursor-band`

/**
 * Reads the drawn cursor: is it there, is it a real line across the
 * paper, and is it wearing the time colour rather than a series ink.
 */
async function cursorLine(page, root, line = 'line.cursor') {
  const loc = page.locator(`${root} ${line}`)
  if ((await loc.count()) === 0) return null
  return loc.evaluate((el) => {
    const resolveToken = (name) => {
      const probe = document.createElement('span')
      probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name)
      document.body.appendChild(probe)
      const resolved = getComputedStyle(probe).color
      probe.remove()
      return resolved
    }
    const x1 = Number(el.getAttribute('x1'))
    const x2 = Number(el.getAttribute('x2'))
    const y1 = Number(el.getAttribute('y1'))
    const y2 = Number(el.getAttribute('y2'))
    return {
      vertical: x1 === x2,
      horizontal: y1 === y2,
      length: Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)),
      stroke: getComputedStyle(el).stroke,
      // The stroked box, unlike the geometry box, is not empty -- this is
      // the number that proves the line occupies real pixels.
      painted: el.getBoundingClientRect().height + el.getBoundingClientRect().width,
      // --now resolves to a hex in the token, to rgb() in a computed
      // stroke, so the two are compared after a round trip through a
      // throwaway element rather than as strings.
      timeColour: getComputedStyle(el).stroke === resolveToken('--now'),
    }
  })
}

// Mirrors lib/format.ts's formatHM exactly, so a minute label read from
// GET /api/stats/tops (a bare ISO string) can be matched against the
// same HH:MM the table itself prints -- Node and the browser share one
// OS clock/timezone in this harness, which is what makes the two agree.
function hmLabel(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
}

/**
 * tableAgreesWithTops polls GET /api/stats/tops and the rendered table
 * together until every row's top-port/top-talker cell matches a fresh
 * answer, or the deadline passes.
 *
 * Polled rather than checked once: Metrics.svelte's own tops poll
 * (TOPS_POLL_MS) runs on a 5s cadence independent of this fetch, so a
 * single fresh read can legitimately be a few seconds ahead of what the
 * page has painted. That is a timing gap, not a defect, and the two
 * should converge well inside the deadline.
 */
async function tableAgreesWithTops(page, deadlineMs) {
  const deadline = Date.now() + deadlineMs
  let detail = 'never sampled'
  while (Date.now() < deadline) {
    const res = await page.request.get(apiUrl(page, '/api/stats/tops'))
    if (res.ok()) {
      const body = await res.json()
      const byLabel = new Map((body.tops ?? []).map((t) => [hmLabel(t.time), t]))
      const rows = await page.$$eval('.table-view tbody tr', (trs) =>
        trs.map((tr) => ({
          minute: tr.querySelector('th button.minute')?.textContent.trim(),
          port: tr.querySelectorAll('td.top')[0]?.textContent.trim(),
          talker: tr.querySelectorAll('td.top')[1]?.textContent.trim(),
        })),
      )
      const mismatches = []
      for (const row of rows) {
        const t = byLabel.get(row.minute)
        const wantPort = t && t.complete && t.port ? t.port : '—'
        const wantTalker = t && t.complete && t.talker ? t.talker : '—'
        if (row.port !== wantPort || row.talker !== wantTalker) mismatches.push({ ...row, wantPort, wantTalker })
      }
      if (rows.length > 0 && mismatches.length === 0) return { ok: true, rows: rows.length }
      detail = JSON.stringify(mismatches.slice(0, 3))
    }
    await page.waitForTimeout(500)
  }
  return { ok: false, detail }
}

await goTo(page, 'Metrics')

// --- The default view, actually drawn -----------------------------------
await page.locator(SEISMOGRAPH).waitFor({ state: 'visible', timeout: 10000 })
// safe: waitFor above throws on timeout
check(true, 'Metrics opens on the seismograph and draws it')

const buttons = await page.$$eval(`${VIEW_SWITCH} button.sw`, (els) => els.map((e) => e.textContent.trim()))
check(
  JSON.stringify(buttons) === JSON.stringify(['seismograph', 'register', 'table']),
  `all three views are offered on the scene bar -- got ${JSON.stringify(buttons)}`,
)

const pressed = await page.$eval(`${VIEW_SWITCH} button.sw[aria-pressed="true"]`, (e) => e.textContent.trim())
check(pressed === 'seismograph', `the seismograph is the default -- got "${pressed}"`)

// The SVG is sized from the measured box, not stretched from a viewBox:
// a width attribute that matches the element's own client width is what
// makes one unit one CSS pixel, which the record's sharpness clause
// depends on.
const sizing = await page.$eval(SEISMOGRAPH, (svg) => ({
  attr: Number(svg.getAttribute('width')),
  box: Math.round(svg.getBoundingClientRect().width),
  viewBox: svg.getAttribute('viewBox'),
}))
check(sizing.attr > 400, `the drum is sized in real pixels -- width attribute ${sizing.attr}`)
check(
  Math.abs(sizing.attr - sizing.box) <= 2,
  `one SVG unit is one CSS pixel -- width attribute ${sizing.attr} vs box ${sizing.box}`,
)
check(
  (sizing.viewBox ?? '').startsWith(`0 0 ${sizing.attr} `),
  `the viewBox matches the pixel size rather than stretching it -- got "${sizing.viewBox}"`,
)

// Two chart inks only: no per-series hue cycling survived the rewrite.
//
// The drum draws its data as mirrored strokes, not filled shapes
// (MetricsSeismograph.svelte:177-178 -- `<line class="stroke outer">` and
// `.inner`), so the ink to count is their stroke: --chart-traffic and
// --chart-refused, the two the CSS sets at lines 233-240. The previous
// query asked for `fill` on `path`, and the component has never rendered
// a path -- it collected nothing and reported an empty list as a failure.
// The amber time marks (midline, brink, cursor) are deliberately out of
// scope: amber is time, not a series ink.
const inks = await page.$$eval(SEIS_LAYER ? '.seis svg path.trace' : '.drum svg line.stroke', (els) =>
  [...new Set(els.map((e) => getComputedStyle(e).stroke))].sort(),
)
check(inks.length > 0 && inks.length <= 2, `two chart inks only -- got ${JSON.stringify(inks)}`)

// --- The drum: one outer+inner stroke pair per minute it counted --------
//
// MetricsSeismograph's own MIN_HALF floor means a minute it draws leaves
// a mark even when it was silent -- so the stroke count is checked
// against the server rather than a guessed number: the suite's shared
// instance has arbitrary history by the time this scenario runs.
//
// It is not the whole axis, though. #1192's ruling: a minute that ended
// before this process began counting is blank paper, not a stub stroke,
// because a floor stroke there reads as "nothing happened" when it means
// "nobody was watching" -- the rule #1169 already applied to the table's
// dashes. So the pairs to expect are the counted minutes: those at or
// after `liveSince`, which lib/metricsSeries.ts's beforeCounting decides
// the same way, to the minute.
const statsForAxis = await (await page.request.get(apiUrl(page, '/api/stats'))).json()
const axis = statsForAxis.timeSeries ?? []
const axisLen = axis.length
check(axisLen > 0, `the server reports a non-empty axis -- ${axisLen} minutes`)

const minuteKey = (iso) => Math.floor(new Date(iso).getTime() / 60000)
// No liveSince (an older server, a fixture) claims no minute predates
// anything, which is beforeCounting's own answer there -- so every
// minute is drawn.
const since = statsForAxis.liveSince ? minuteKey(statsForAxis.liveSince) : null
const countedLen = since === null ? axisLen : axis.filter((b) => minuteKey(b.time) >= since).length

if (SEIS_LAYER) {
  // Glass draws each series as one smoothed line over the whole axis, and frosts the minutes before counting began
  // (#1749 ruling (c); seismographGeometry.ts countingSpan) rather than leaving them blank: the frost is drawn
  // exactly when minutes the process cannot answer for sit before the first it can.
  const traces = await page.locator(`${SEISMOGRAPH} path.trace`).count()
  check(traces === 2, `one traffic line and one refused line -- got ${traces} traces`)
  const frost = await page.locator(`${SEISMOGRAPH} [data-part="before-counting"]`).count()
  const blanksBefore = countedLen > 0 && countedLen < axisLen
  check(
    blanksBefore ? frost === 1 : frost === 0,
    `the before-counting frost is drawn exactly when uncounted minutes precede the counted -- frost ${frost}, counted ${countedLen} of ${axisLen}`,
  )
  // Every point of both lines stays inside the plot: the monotone smoothing never dips below 0 or overshoots.
  const inside = await page.$eval(SEISMOGRAPH, (svg) => {
    const h = Number(svg.getAttribute('height'))
    return [...svg.querySelectorAll('path.trace')].every((p) => {
      const ys = (p.getAttribute('d').match(/-?\d+(\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 1)
      return ys.every((y) => y >= 0 && y <= h)
    })
  })
  check(inside, 'both lines stay inside the plot, never below 0 or past the top')
} else {
  // The page polls stats every five seconds, so its drum can be one poll
  // behind the axis just fetched -- and when a minute boundary falls in
  // that gap the server counts one minute more than the page has drawn
  // (pipeline 1146 twice: "outer 1, counted 2"). Give the page its next
  // poll before reading, rather than comparing two different moments.
  await page
    .waitForFunction(
      ([sel, want]) => document.querySelectorAll(`${sel} line.stroke.outer`).length === want,
      [SEISMOGRAPH, countedLen],
      { timeout: 10_000 },
    )
    .catch(() => {})
  const outerCount = await page.locator(`${SEISMOGRAPH} line.stroke.outer`).count()
  const innerCount = await page.locator(`${SEISMOGRAPH} line.stroke.inner`).count()
  check(
    outerCount === countedLen && innerCount === countedLen,
    `one outer+inner stroke pair per counted minute -- outer ${outerCount}, inner ${innerCount}, counted ${countedLen} of ${axisLen} on the axis`,
  )

  // The other half of that ruling: blank paper says nothing on its own, so
  // the note says why it is blank. Drawn exactly when minutes the process
  // cannot answer for sit to the left of the first one it can.
  const blanksBefore = countedLen > 0 && countedLen < axisLen
  const noteText = ((await page.locator(`${SEISMOGRAPH} text.note`).first().textContent().catch(() => null)) ?? '').trim()
  check(
    blanksBefore ? noteText.startsWith('counting since') : noteText === '',
    blanksBefore
      ? `the blank minutes carry the counting-since note -- got ${JSON.stringify(noteText)}`
      : `an hour counted throughout carries no such note -- got ${JSON.stringify(noteText)}`,
  )

  // Geometry, not visibility -- see this file's own header note on SVG
  // <line> visibility. Each minute's refused (inner) half must never reach
  // further from the midline than its own total (outer) half, and the two
  // halves of one pair must share the same x.
  const strokeGeometry = await page.$eval(SEISMOGRAPH, (svg) => {
    const read = (sel) =>
      [...svg.querySelectorAll(sel)].map((l) => ({
        x: Number(l.getAttribute('x1')),
        half: Math.abs(Number(l.getAttribute('y2')) - Number(l.getAttribute('y1'))) / 2,
      }))
    return { outers: read('line.stroke.outer'), inners: read('line.stroke.inner') }
  })
  const geometryHolds = strokeGeometry.outers.every((o, i) => {
    const inner = strokeGeometry.inners[i]
    return inner !== undefined && inner.x === o.x && inner.half <= o.half + 0.01
  })
  check(geometryHolds, "every minute's refused half never exceeds its own total half, at the same x")
}

// A direct pointer click on the paper itself selects a minute -- distinct
// from the cursor-survives-a-view-switch test below, which only ever
// selects through the table's own buttons.
const drumBox = await page.locator(SEISMOGRAPH).boundingBox()
await page
  .locator(SEISMOGRAPH)
  .click({ position: { x: Math.round(drumBox.width * 0.4), y: Math.round(drumBox.height * 0.3) } })
await waitForSeisCursor(page, 5000)
const pointerMinute = await seisMinute(page)
check(/^\d\d:\d\d$/.test(pointerMinute), `clicking the drum's paper selects a minute -- got "${pointerMinute}"`)
if (SEIS_LAYER) {
  // The themed chart's header holds no figures; the chosen minute is on its capsule, which is also where
  // pointerMinute was read, so that proves nothing. Compare with the minute the clicked x stands for, read off the
  // chart's own time axis: two labelled ticks (HH:MM at an x) give minutes per pixel. A minute either side is
  // allowed for rounding.
  const axis = await page.$$eval(`${SEISMOGRAPH} text.gt`, (els) =>
    els
      .filter((e) => /^\d\d:\d\d$/.test(e.textContent.trim()))
      .map((e) => {
        const r = e.getBoundingClientRect()
        const [h, m] = e.textContent.trim().split(':').map(Number)
        return { x: r.x + r.width / 2, min: h * 60 + m }
      }),
  )
  check(axis.length >= 2, `the chart's time axis has two labelled minutes to read the click against -- saw ${axis.length}`)
  if (axis.length >= 2) {
    const [a, b] = axis
    const perPx = (((b.min - a.min) % 1440) + 1440) % 1440 / (b.x - a.x)
    const clickX = drumBox.x + Math.round(drumBox.width * 0.4)
    const want = Math.round(a.min + (clickX - a.x) * perPx)
    const [ph, pm] = pointerMinute.split(':').map(Number)
    const off = Math.abs((((ph * 60 + pm - want) % 1440) + 2160) % 1440 - 720)
    const wantText = `${String(Math.floor((((want % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((want % 60) + 60) % 60).padStart(2, '0')}`
    check(
      off <= 1,
      `the chart's capsule reads the minute that was clicked -- clicked x stands for about ${wantText}, capsule reads "${pointerMinute}"`,
    )
  }
} else {
  // .hourline holds two .big spans (Metrics.svelte:146-167): the reading's own time
  // (formatHM(reading.time), a zero-padded HH:MM -- Metrics.svelte:148) and the rate
  // summary's events/s-now figure (formatEps(...), no colon -- Metrics.svelte:156,
  // lib/format.ts:56-65). This assertion is about the minute the drum's click landed
  // on, so it means the first one -- selected here by what it renders (a clock-shaped
  // string), not by DOM position, which is not what distinguishes the two.
  const hourlineFigures = page.locator('.metrics :is(.hourline, .drum > header) .big', { hasText: /^\d\d:\d\d/ })
  const hourlineCount = await hourlineFigures.count()
  check(
    hourlineCount >= 1,
    `the hour figures are drawn: no clock-shaped .big under .hourline or .drum > header (${hourlineCount})`,
  )
  if (hourlineCount >= 1) {
    const hourlineBig = (await hourlineFigures.first().textContent()).trim()
    check(
      hourlineBig.startsWith(pointerMinute),
      `the hourline reflects the minute clicked on the drum -- got "${hourlineBig}" for "${pointerMinute}"`,
    )
  }
}

// --- The old surfaces are gone, not hidden -------------------------------
for (const gone of ['Event volume — last hour', 'Flags raised — last hour']) {
  const found = await page.locator(`text=${gone}`).count()
  check(found === 0, `the old overlay chart "${gone}" is gone`)
}

// --- The cursor, and its survival across a view switch -------------------
await page.click(VIEW_BUTTON('table'))
await page.locator(TABLE).waitFor({ state: 'visible', timeout: 10000 })

// --- The table's top port/top talker agree with the API, never a guess ---
//
// #644 round 21: store.Store.HourTops is the one server-side answer for
// "who/what led this minute" -- the table's own columns have to print
// exactly that answer (or an honest em dash for an incomplete minute),
// not a number reconstructed from the client's own capped buffer. This
// checks agreement with a fresh fetch of the same endpoint rather than
// any hardcoded value, since the suite's shared instance has arbitrary
// history by the time this scenario runs.
const toposRes = await page.request.get(apiUrl(page, '/api/stats/tops'))
check(toposRes.ok(), `GET /api/stats/tops responds -- status ${toposRes.status()}`)
const toposBody = await toposRes.json()
const toposAxis = toposBody.tops ?? []
check(toposAxis.length > 0, `GET /api/stats/tops returns the axis -- ${toposAxis.length} minutes`)
const toposTimesMs = toposAxis.map((t) => new Date(t.time).getTime())
const oneMinuteApart = toposTimesMs.every((t, i) => i === 0 || t - toposTimesMs[i - 1] === 60_000)
check(oneMinuteApart, 'the tops axis is one-minute buckets, oldest first')

const tableTops = await tableAgreesWithTops(page, 15000)
check(
  tableTops.ok,
  tableTops.ok
    ? `the table's top port/talker cells agree with GET /api/stats/tops -- ${tableTops.rows} minutes checked`
    : `the table's top port/talker cells disagree with GET /api/stats/tops -- ${tableTops.detail}`,
)

// --- The ledger sits above the minutes, as a band (#803, rounds 36-37) ---
//
// Owner verdict on round 36: "Love the ledger but put them at the top not
// beneath." Round 37 redraws it as the head of the table view, its rule
// closing it off from the table below. This is geometry, so only a real
// browser can prove it -- jsdom computes no layout, and the DOM order was
// already ledger-first under #732's two-column grid, where the ledger
// rendered *beside* the table rather than above it. Both halves matter:
// above (not beneath, not beside) and a full-width band (not a sidebar).
await page.locator('.table-view .totals .ledger-strip').waitFor({ state: 'visible', timeout: 10000 })
const ledgerBox = await page.locator('.table-view .totals').boundingBox()
const tableBox = await page.locator(TABLE).boundingBox()
check(
  ledgerBox.y + ledgerBox.height <= tableBox.y + 1,
  `the ledger sits above the minutes -- ledger ends at ${Math.round(ledgerBox.y + ledgerBox.height)}, table starts at ${Math.round(tableBox.y)}`,
)
check(
  ledgerBox.width >= tableBox.width * 0.9,
  `the ledger is a band across the view, not a sidebar column -- ledger ${Math.round(ledgerBox.width)}px against a ${Math.round(tableBox.width)}px table`,
)

// Six ranked answers, and "bars, no boxes" -- #716's bordered card is gone.
const ledgerColumns = await page.locator('.table-view .totals .ledger-strip .column').count()
check(ledgerColumns === 6, `the ledger draws its six columns -- got ${ledgerColumns}`)
const columnBorders = await page.$$eval('.table-view .totals .ledger-strip .column', (els) =>
  els.map((e) => getComputedStyle(e).borderTopWidth),
)
check(
  columnBorders.every((w) => parseFloat(w) === 0),
  `bars, no boxes: no ledger column draws a border -- got ${JSON.stringify(columnBorders)}`,
)

const minuteButtons = page.locator('.table-view tbody th button.minute')
await minuteButtons.first().waitFor({ state: 'visible', timeout: 10000 })
// Click first, read the minute afterwards (#1045). The table is
// newest-first, so a minute turning over between a pre-click read and the
// click shifts every row down one and the click lands on a newer minute
// than the label just read -- the scenario failed, not the app. The
// selected row's own label is what the drum and hourline claims are about
// anyway: the page reading one minute the same way everywhere.
await minuteButtons.nth(1).click()

await page.locator('.table-view tbody tr.selected').waitFor({ state: 'visible', timeout: 5000 })
const chosenMinute = (await page.locator('.table-view tbody tr.selected th button.minute').textContent()).trim()
const axisMinutes = (await minuteButtons.allTextContents()).map((t) => t.trim())
check(
  axisMinutes.includes(chosenMinute),
  `the table highlights the minute clicked -- got "${chosenMinute}" against ${axisMinutes.length} minutes on the axis`,
)

await page.click(VIEW_BUTTON('seismograph'))
await waitForSeisCursor(page, 10000)
const drumCursor = await cursorLine(page, SEISMOGRAPH, SEIS_CURSOR)
check(
  drumCursor !== null && drumCursor.vertical && drumCursor.length > 100 && drumCursor.painted > 100,
  `the drum's cursor is a real vertical line down the paper -- got ${JSON.stringify(drumCursor)}`,
)
const drumMinute = await seisMinute(page)
check(drumMinute === chosenMinute, `the drum's cursor is on the same minute -- got "${drumMinute}" for "${chosenMinute}"`)

await page.click(VIEW_BUTTON('register'))
await page.locator(cursorBand(REGISTER)).waitFor({ state: 'visible', timeout: 10000 })
const registerCursor = await cursorLine(page, REGISTER)
check(
  registerCursor !== null && registerCursor.horizontal && registerCursor.length > 100 && registerCursor.painted > 100,
  `the register's cursor is a real horizontal line across the rows -- got ${JSON.stringify(registerCursor)}`,
)
// Amber is time. A cursor drawn in a series ink would be the record's
// one colour rule broken on the most prominent mark on the page.
check(registerCursor?.timeColour === true, `the cursor wears the time colour -- got ${registerCursor?.stroke}`)
// Rounds 36-37 (#803) moved these two claims off the register's aside and
// onto the hourline, which is where #s4 draws the reading -- the aside is
// gone, not hidden. The claims themselves are unchanged: the page reads the
// same minute the register's cursor is on, and it reads *every* series at
// once rather than one of them.
const hourlineMinute = (await page.locator('.metrics .hourline .big', { hasText: /^\d\d:\d\d/ }).textContent()).trim()
check(
  hourlineMinute.startsWith(chosenMinute),
  `the register reads the same minute across the page -- got "${hourlineMinute}" for "${chosenMinute}"`,
)

check(
  (await page.locator('.cross-section').count()) === 0,
  'no cross-section panel is drawn beside the register',
)

// The cursor reads the whole minute, not one series. The cursor's facts are
// `.hourline`'s own direct `.fact` children; the hour's rate facts sit inside
// `.rate`, so `> .fact` is what separates the two groups.
const cursorFacts = await page.$$eval('.metrics .hourline > .fact', (els) =>
  els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
)
check(
  cursorFacts.length === 8 && /^\d+ flag episodes?\b/.test(cursorFacts[cursorFacts.length - 1]),
  `the cursor reads every series at once -- got ${JSON.stringify(cursorFacts)}`,
)

// --- The preference is persisted, and applied before first paint ---------
// On the server since #1283 (GET /api/me/preferences, key `metrics`),
// not in localStorage -- and written on a 500ms debounce, so the record
// is polled rather than read once.
const stored = await page.evaluate(async () => {
  for (let i = 0; i < 20; i++) {
    const res = await fetch('/api/me/preferences', { cache: 'no-store' })
    const body = res.ok ? await res.json() : {}
    if (body?.prefs?.metrics === 'register') return 'register'
    await new Promise((r) => setTimeout(r, 200))
  }
  return null
})
check(stored === 'register', `the chosen view is persisted -- got ${JSON.stringify(stored)}`)

// Load-only, kept deliberately: the claim under test is that the stored
// view is read synchronously at module load, before first paint -- a
// claim about a reload, not about a live update, so there is no push path
// that could stand in for navigating away and back.
await page.reload({ waitUntil: 'networkidle' })
await goTo(page, 'Metrics')
// No click on a view button between the reload and this wait: if the
// preference were applied after first paint, the seismograph would be
// on screen here instead.
await page.locator(REGISTER).waitFor({ state: 'visible', timeout: 10000 })
const pressedAfterReload = await page.$eval(`${VIEW_SWITCH} button.sw[aria-pressed="true"]`, (e) => e.textContent.trim())
check(pressedAfterReload === 'register', `the stored view survives a reload -- got "${pressedAfterReload}"`)
check(
  (await page.locator(SEISMOGRAPH).count()) === 0,
  'the default view is not mounted first and then replaced',
)

// The cursor is deliberately *not* persisted: a minute selected an hour
// ago has aged off the axis, so a reload starts with none.
check(
  (await page.locator(`${REGISTER} line.cursor`).count()) === 0 &&
    (await page.locator(cursorBand(REGISTER)).count()) === 0,
  'the cursor starts clear after a reload rather than pointing at a stale minute',
)

// --- The keyboard contract ----------------------------------------------
const surface = page.locator('.surface[role="slider"]')
await surface.waitFor({ state: 'visible', timeout: 5000 })
await surface.focus()
await page.keyboard.press('End')
await page.locator(cursorBand(REGISTER)).waitFor({ state: 'visible', timeout: 5000 })
const atBrink = await surface.getAttribute('aria-valuetext')
check(/\d\d:\d\d — Accept /.test(atBrink ?? ''), `End reads the brink minute and its figures -- got "${atBrink}"`)

await page.keyboard.press('ArrowLeft')
const oneBack = await surface.getAttribute('aria-valuetext')
check(oneBack !== atBrink, 'an arrow moves the cursor one minute')

await page.keyboard.press('Escape')
check(
  (await page.locator(`${REGISTER} line.cursor`).count()) === 0 &&
    (await page.locator(cursorBand(REGISTER)).count()) === 0,
  'Escape clears the cursor',
)

check(await responsive(page), 'main thread responsive')
check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
