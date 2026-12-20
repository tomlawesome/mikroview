// SPDX-License-Identifier: AGPL-3.0-only
//
// Sign-in motion (#1573) against a real running mikroview. What a unit
// test cannot see, and what the issue's "done when" asks of the running
// app:
//
//  (a) cold load: the first painted frame is dark, not white, even while
//      the app's own stylesheet is still on its way;
//  (b) wrong password: the error line sits centred under the fields and
//      the wordmark box does not move;
//  (c) sign-in on an account whose wizard is not due plays the journey
//      (body.journey) and never shows an empty password form on the way
//      to the app;
//  (d) sign-out: the exit canvas is up at once, the sign-in screen is not
//      there before 3.9 s and is there by 5.5 s;
//  (e) reduced motion: no canvas, the sign-in screen back within 1.5 s.
//
// The harness instance already has its setup recorded (session() below
// dismisses the wizard), so the account signing in here is one whose
// wizard is not due. Everything here signs in and out of the same
// admin account; nothing is left behind.

import { session, check, done, completeSecondFactor, openAccountMenu, URL_BASE } from './live-browser.mjs'

const USER = process.env.MV_USER
const PASS = process.env.MV_PASS

const { page, consoleErrors } = await session()
const browser = page.context().browser()

async function freshPage({ reducedMotion = 'no-preference', blockWorker = true } = {}) {
  const ctx = await browser.newContext({
    ignoreHTTPSErrors: true,
    reducedMotion,
    ...(blockWorker ? { serviceWorkers: 'block' } : {}),
  })
  return ctx.newPage()
}

async function enterCredentials(p, password = PASS) {
  await p.fill('input[autocomplete="username"]', USER)
  await p.fill('input[autocomplete="current-password"]', password)
}

async function signIn(p) {
  await p.goto(URL_BASE, { waitUntil: 'networkidle' })
  await enterCredentials(p)
  await p.click('button[type="submit"]')
  await completeSecondFactor(p)
  await p.waitForSelector('#main-content', { timeout: 20000 })
  // The journey, when it plays, runs for about five seconds over the
  // loading app; wait until it has landed.
  await p.waitForFunction(() => !document.body.classList.contains('journey'), null, { timeout: 20000 })
}

// --- (a) Cold load: the first frame is dark ------------------------------

const cold = await freshPage()
// Hold the app's own stylesheet back, so the only thing that can colour
// the first frame is /boot.css.
await cold.route(/\/assets\/[^/]+\.css$/, async (route) => {
  await new Promise((r) => setTimeout(r, 1500))
  await route.continue()
})
await cold.addInitScript(() => {
  window.__firstFrame = {}
  // The painted ground: the root's colour, else the body's (the canvas
  // takes the body's background when the root has none).
  const read = () => {
    const root = getComputedStyle(document.documentElement).backgroundColor
    if (!/^rgba\(.*,\s*0\)$/.test(root) && root !== 'transparent') return root
    return document.body ? getComputedStyle(document.body).backgroundColor : root
  }
  document.addEventListener('DOMContentLoaded', () => {
    window.__firstFrame.dcl = read()
  })
  requestAnimationFrame(() => {
    window.__firstFrame.raf = read()
  })
  // #1602: the app's stylesheet is render-blocking, so by DOMContentLoaded
  // and the first animation frame it has landed and colours the page on
  // its own -- those two reads stay dark without /boot.css. The read that
  // proves /boot.css paints the ground is the one taken as it loads, while
  // the app's stylesheet is still held back.
  new MutationObserver((_, obs) => {
    const link = document.querySelector('link[rel="stylesheet"][href$="/boot.css"]')
    if (!link) return
    obs.disconnect()
    // What the user sees is the first painted frame, so the read is taken
    // on the first animation frame after /boot.css loads (WebKit computes a
    // transparent ground at the load event itself).
    const atBoot = () => {
      // Whether the app's stylesheet is in is read now, as boot.css loads;
      // the colour is read on the frame that follows.
      const appCssIn = [...document.styleSheets].some((x) => /\/assets\//.test(x.href || ''))
      requestAnimationFrame(() => {
        window.__firstFrame.boot = read()
        window.__firstFrame.appCssIn = appCssIn
      })
    }
    if (link.sheet) atBoot()
    else link.addEventListener('load', atBoot)
  }).observe(document, { childList: true, subtree: true })
})
await cold.goto(URL_BASE, { waitUntil: 'domcontentloaded' })
await cold.waitForFunction(() => window.__firstFrame && window.__firstFrame.dcl && window.__firstFrame.raf && window.__firstFrame.boot)
const first = await cold.evaluate(() => window.__firstFrame)
// #1602: the colour the browser paints is the root's background, or the
// body's when the root's is transparent; with neither set it paints white.
// So a transparent colour (rgba(0, 0, 0, 0), what an unstyled root
// computes to) is not dark, and only an opaque one counts.
const isDark = (rgb) => {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(rgb || '')
  if (!m) return false
  const alpha = m[4] === undefined ? 1 : Number(m[4])
  return alpha === 1 && Math.max(Number(m[1]), Number(m[2]), Number(m[3])) < 40
}
check(
  first.boot !== undefined && first.appCssIn === false,
  `cold load: /boot.css loaded before the app's own stylesheet (app stylesheet in: ${first.appCssIn})`,
)
check(isDark(first.boot), `cold load: page background from /boot.css alone is dark -- ${first.boot}`)
// DOMContentLoaded precedes the first paint and WebKit still reads transparent
// there, so it is a diagnostic, not a check.
console.log(`INFO cold load: page background at DOMContentLoaded -- ${first.dcl}`)
check(isDark(first.raf), `cold load: page background at the first animation frame is dark -- ${first.raf}`)
await cold.context().close()

// --- (b) Wrong password: centred error, the box stays put ----------------

const wrong = await freshPage()
await wrong.goto(URL_BASE, { waitUntil: 'networkidle' })
await wrong.waitForSelector('.wm-box')
// The screen rises 8px as it arrives: measure once that is over, or a slow
// machine is measured part way up.
await wrong.locator('.wm-box').evaluate(async (el) => {
  for (let e = el; e; e = e.parentElement) await Promise.all(e.getAnimations().map((a) => a.finished))
})
const boxBefore = await wrong.locator('.wm-box').boundingBox()
await enterCredentials(wrong, 'not-the-password-' + Date.now())
await wrong.click('button[type="submit"]')
await wrong.waitForSelector('p.error', { state: 'visible', timeout: 10000 })
// Its room opens first, then the words fade in: let both finish.
await wrong.waitForTimeout(800)
const errBox = await wrong.locator('p.error').boundingBox()
const fieldBox = await wrong.locator('input[autocomplete="current-password"]').boundingBox()
const boxAfter = await wrong.locator('.wm-box').boundingBox()
const errCentre = errBox.x + errBox.width / 2
const fieldCentre = fieldBox.x + fieldBox.width / 2
check(
  Math.abs(errCentre - fieldCentre) <= 1,
  `wrong password: the error line is centred under the fields -- centre ${errCentre.toFixed(1)} vs ${fieldCentre.toFixed(1)}`,
)
check(
  Math.abs(boxAfter.x - boxBefore.x) <= 0.5 && Math.abs(boxAfter.y - boxBefore.y) <= 0.5,
  `wrong password: the wordmark box has not moved -- (${boxBefore.x},${boxBefore.y}) to (${boxAfter.x},${boxAfter.y})`,
)
await wrong.context().close()

// --- (c) Sign in, wizard not due: the journey plays, no empty form -------

const inP = await freshPage()
await inP.goto(URL_BASE, { waitUntil: 'networkidle' })
await enterCredentials(inP)
await inP.evaluate(() => {
  window.__samples = []
  window.__sampler = setInterval(() => {
    const pw = document.querySelector('input[autocomplete="current-password"]')
    const visible = !!pw && pw.getClientRects().length > 0 && getComputedStyle(pw).visibility !== 'hidden'
    window.__samples.push({
      t: performance.now(),
      journey: document.body.classList.contains('journey'),
      emptyPassword: visible && pw.value === '',
    })
  }, 100)
})
await inP.click('button[type="submit"]')
await completeSecondFactor(inP)
await inP.waitForSelector('#main-content', { timeout: 20000 })
await inP.waitForFunction(
  () => window.__samples.some((s) => s.journey) && !document.body.classList.contains('journey'),
  null,
  { timeout: 25000 },
).catch(() => {})
const samples = await inP.evaluate(() => {
  clearInterval(window.__sampler)
  return window.__samples
})
check(samples.some((s) => s.journey), 'sign-in, wizard not due: body.journey appeared')
check(
  !samples.some((s) => s.emptyPassword),
  `sign-in, wizard not due: no sample showed an empty password field (${samples.length} samples)`,
)

// --- (d) Sign out: the exit, then the dark, then the box strikes on ------

await openAccountMenu(inP)
const t0 = Date.now()
await inP.click('.account .menu button.row:text-is("Sign out")')
const exitUp = await inP
  .waitForSelector('#signout-fx', { state: 'visible', timeout: 300 })
  .then(() => true)
  .catch(() => false)
check(exitUp, 'sign out: #signout-fx is visible within 300 ms of the click')
await inP.waitForTimeout(Math.max(0, 3850 - (Date.now() - t0)))
check(
  !(await inP.locator('.wm-box').isVisible().catch(() => false)),
  'sign out: the sign-in screen box is not visible before 3.9 s',
)
const backIn = await inP
  .waitForSelector('.wm-box', { state: 'visible', timeout: Math.max(1, 5500 - (Date.now() - t0)) })
  .then(() => true)
  .catch(() => false)
check(backIn, `sign out: the sign-in screen box is visible by 5.5 s (${Date.now() - t0} ms)`)
await inP.context().close()

// --- (e) Reduced motion: a fade, no canvas, back within 1.5 s -------------

const rm = await freshPage({ reducedMotion: 'reduce' })
await signIn(rm)
await openAccountMenu(rm)
// Sign-out reloads the page, so what the observer sees is reported out to
// this script rather than kept on a window the reload throws away.
let sawCanvas = false
await rm.exposeFunction('__sawSignoutFx', () => {
  sawCanvas = true
})
await rm.evaluate(() => {
  new MutationObserver(() => {
    if (document.querySelector('#signout-fx')) window.__sawSignoutFx()
  }).observe(document.documentElement, { childList: true, subtree: true })
})
const r0 = Date.now()
await rm.click('.account .menu button.row:text-is("Sign out")')
const rmBack = await rm
  .waitForSelector('.wm-box', { state: 'visible', timeout: 1500 })
  .then(() => true)
  .catch(() => false)
check(rmBack, `reduced motion: the sign-in screen is back within 1.5 s (${Date.now() - r0} ms)`)
// #1602: the canvas is gone by the time the screen is back even when it
// played, so read what the observer saw during the sign-out, not the end
// state -- and only once the screen is back, so a stalled sign-out cannot
// pass as "no canvas".
check(
  rmBack && sawCanvas === false,
  `reduced motion: no #signout-fx canvas appeared at any point during the sign-out (seen: ${sawCanvas})`,
)
await rm.context().close()

check(consoleErrors.length === 0, `no console errors: ${consoleErrors.join(' | ')}`)
done()
