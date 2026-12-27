// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: a theme is selected by data-theme on <html>, stored as the
// account's `uiTheme` preference, and remembered in localStorage
// (`mikroview.theme`) so /boot.js can set it before the first paint.
//
// What a unit test cannot show, and this does in a real browser against a
// real server:
//
//  - "Before anything is drawn" is a claim about a reload: the attribute
//    must already be on <html> at DOMContentLoaded, while the preferences
//    request is still unanswered. The GET is held back here to prove the
//    attribute does not depend on it.
//  - The real /boot.js is served by the real server under its real
//    Content-Security-Policy (default-src 'self'), so a script the policy
//    refuses would show up as a missing attribute.
//  - Signing out reloads the page; the local copy must be gone afterwards
//    and the attribute back to the default, which is what the sign-in door
//    and the next person on this browser see. (#1780 step 6a: the default
//    is the attribute "atlas", not the absence of one.)
//
// The preferences are written through PATCH /api/me/preferences, the same
// route the app itself uses; the page is reloaded afterwards because the
// app reads preferences at start-up.

import { session, check, done, api, openAccountMenu, completeSecondFactor, adminPassword, leg } from './live-browser.mjs'

// #1692: under the Glass leg this still runs every step: it resets the
// theme itself (step 1) and puts the account back on Atlas II at the end.
if (leg) console.log(`NOTE ${leg.id} leg: this scenario resets the theme to Atlas II itself and runs every step`)

const KEY = 'mikroview.theme'
const HOLD_MS = 3000

// mocksApi keeps the service worker out, so page.route below sees the
// preferences request.
const { page, consoleErrors } = await session({ mocksApi: true })

const attr = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'))
const themeColor = () => page.evaluate(() => document.querySelector('meta[name="theme-color"]')?.getAttribute('content'))
const stored = () => page.evaluate((k) => localStorage.getItem(k), KEY)

async function savePref(uiTheme) {
  const prefs = uiTheme === undefined ? {} : { uiTheme }
  const res = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs })
  if (res.status !== 204) throw new Error(`PATCH /api/me/preferences answered ${res.status}: ${res.text}`)
}

const isPrefsGet = (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/me/preferences'

// The app draws #main-content before it has asked for (let alone received) the
// preferences, so a reload is finished only when the GET has been answered and
// its body has arrived. The wait is registered before the reload starts.
async function reload() {
  const answered = page.waitForResponse(isPrefsGet, { timeout: 20000 })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#main-content', { timeout: 15000 })
  const res = await answered
  await res.finished()
}

// Wait for the document and the local copy to reach [attribute, stored]; on a
// timeout carry on, so the check that follows reports what is actually there.
// The two are given separately because since #1780 step 6a they differ for the
// default: the attribute is always set, "atlas" included, while the local copy
// is removed rather than written as "atlas".
async function settleTheme(attrWant, storedWant = attrWant) {
  await page
    .waitForFunction(
      ([k, a, s]) => document.documentElement.getAttribute('data-theme') === a && localStorage.getItem(k) === s,
      [KEY, attrWant, storedWant],
      { timeout: 5000 },
    )
    .catch(() => {})
}

// Holds on the preferences GET still sleeping; they finish before the route is
// removed so none is released into a route that is gone.
const holds = new Set()
async function removeRoute() {
  await Promise.allSettled([...holds])
  await page.unroute('**/api/me/preferences').catch(() => {})
}

try {
// --- 1. No uiTheme stored: the app is exactly as it was ------------------

await page.evaluate((k) => localStorage.removeItem(k), KEY)
// The record is reset to empty: uiTheme is not a key the other scenarios use,
// but an earlier run of this one may have left it.
const reset = await api(page.request, 'GET', '/api/me/preferences')
if (reset.body?.prefs && 'uiTheme' in reset.body.prefs) {
  // A PATCH merges and cannot delete a key; atlas is the same as absent.
  await savePref('atlas')
}
await reload()
// Nothing is stored and nothing is expected to appear, so there is no state to
// wait for; a short settle after the answer gives a wrongly-applied theme time
// to show up.
await page.waitForTimeout(500)

const baseColor = await themeColor()
// #1780 step 6a: the default is named on the document rather than being the
// absence of a name, so "nothing stored" now reads as data-theme="atlas".
check((await attr()) === 'atlas', `no uiTheme stored: data-theme="atlas" -- got ${JSON.stringify(await attr())}`)
check(baseColor === '#2f6fe0', `no uiTheme stored: theme-color is today's #2f6fe0 -- got ${baseColor}`)
check((await stored()) === null, `no uiTheme stored: no ${KEY} in localStorage -- got ${JSON.stringify(await stored())}`)

// --- 2. water stored: attribute after reload, before the preferences answer

await savePref('water')

// Record the attribute at DOMContentLoaded on every document the page loads
// from here on, and hold the preferences GET back so the attribute cannot
// have come from it.
await page.addInitScript(() => {
  document.addEventListener('DOMContentLoaded', () => {
    window.__themeAtDCL = document.documentElement.getAttribute('data-theme')
  })
})
let heldGets = 0
let released = false
await page.route('**/api/me/preferences', async (route) => {
  const hold = (async () => {
    if (route.request().method() === 'GET') {
      heldGets++
      await new Promise((r) => setTimeout(r, HOLD_MS))
      released = true
    }
    // The page may have navigated away while this slept; that is not a failure.
    await route.continue().catch(() => {})
  })()
  holds.add(hold)
  await hold
  holds.delete(hold)
})

// The first reload of this stretch: the local copy was last written when the
// record had no theme, so the attribute can only be there if the app wrote it
// when it loaded preferences. Load once to let that happen, then reload to
// prove the first-paint path on its own.
await reload()
await settleTheme('water')
check((await attr()) === 'water', `uiTheme "water": data-theme="water" after a reload -- got ${JSON.stringify(await attr())}`)
check((await stored()) === 'water', `uiTheme "water": ${KEY} holds "water" -- got ${JSON.stringify(await stored())}`)

heldGets = 0
released = false
const answered = page.waitForResponse(isPrefsGet, { timeout: 20000 })
await page.reload({ waitUntil: 'commit' })
await page.waitForFunction(() => '__themeAtDCL' in window, null, { timeout: 15000 })
const atDCL = await page.evaluate(() => window.__themeAtDCL)
const releasedAtDCL = released
check(
  atDCL === 'water',
  `data-theme="water" is already present at DOMContentLoaded, with the preferences answer held ${HOLD_MS}ms -- got ${JSON.stringify(atDCL)}`,
)
check(!releasedAtDCL, `the held preferences GET had not been released when DOMContentLoaded was read -- released=${releasedAtDCL}`)
await page.waitForSelector('#main-content', { timeout: 20000 })
await (await answered).finished()
await settleTheme('water')
check(heldGets >= 1, `the preferences GET was in play (and held) on that reload -- saw ${heldGets}`)
check((await attr()) === 'water', `data-theme="water" still there once preferences have answered -- got ${JSON.stringify(await attr())}`)
check((await themeColor()) !== baseColor, `uiTheme "water": theme-color changes from the default ${baseColor} -- got ${await themeColor()}`)

await removeRoute()

// --- 3. An id the registry does not have: the default ---------------------

await savePref('teal')
await reload()
// boot.js first sets "water" from the local copy; the answer then puts the
// default back -- as the attribute "atlas" since #1780 step 6a, and as no
// local copy at all.
await settleTheme('atlas', null)
check((await attr()) === 'atlas', `uiTheme "teal" (unknown): data-theme="atlas" -- got ${JSON.stringify(await attr())}`)
check((await themeColor()) === baseColor, `uiTheme "teal": theme-color is the default -- got ${await themeColor()}`)
check((await stored()) === null, `uiTheme "teal": no ${KEY} in localStorage -- got ${JSON.stringify(await stored())}`)

// --- 4. Signing out clears the attribute and the local copy ----------------

await savePref('water')
await reload()
await settleTheme('water')
check((await attr()) === 'water', `uiTheme "water" again: attribute is set before sign-out -- got ${JSON.stringify(await attr())}`)

await openAccountMenu(page)
const reloaded = page.waitForEvent('load', { timeout: 15000 })
await page.click('.account .menu button.row:text-is("Sign out")')
await reloaded
await page.waitForSelector('.screen', { timeout: 15000 })

// The sign-in door reloads the page with nothing stored, so boot.js names the
// default there (#1780 step 6a). The door's own colours do not come from this
// attribute anyway: app.css pins them under [data-void] (#645).
check((await attr()) === 'atlas', `after sign-out: data-theme="atlas" on the sign-in door -- got ${JSON.stringify(await attr())}`)
check((await stored()) === null, `after sign-out: no ${KEY} in localStorage -- got ${JSON.stringify(await stored())}`)

} finally {
  // Put the admin account back on the default, whatever happened above (a
  // failed step leaves "water" or "teal" stored). Signing out ended the
  // session, so sign in again if the door is showing. Written to the same
  // API the steps use; "atlas" is the stored default.
  await removeRoute()
  if (await page.$('input[autocomplete="username"]')) {
    await page.fill('input[autocomplete="username"]', process.env.MV_USER)
    await page.fill('input[autocomplete="current-password"]', adminPassword)
    await page.click('button[type="submit"]')
    await completeSecondFactor(page)
    await page.waitForSelector('#main-content', { timeout: 15000 })
  }
  await savePref('atlas')
}

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
