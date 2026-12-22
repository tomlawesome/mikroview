// SPDX-License-Identifier: AGPL-3.0-only
//
// One-off dev tool, not a live-check scenario -- deliberately named
// outside the `live-*.mjs` glob so scripts/run-scenarios.sh (and
// `make live-check`) never picks it up: it produces images, not
// pass/fail checks, and doesn't fit the check()/done() contract the
// other scripts share. Same shape as capture-live-view-screenshots.mjs
// and capture-engine-room-screenshots.mjs, which it borrows its login
// mechanics from.
//
// Replaces capture-live-view-screenshots.mjs, whose landing-page
// assumption (a bare login lands on the stream, so waiting for '.row'
// after signing in was enough) stopped holding once #616 made the fall
// the landing view. This script drives the roll rail explicitly, so it
// captures whichever view it actually names rather than relying on
// where sign-in happens to land.
//
// Produces three shots for the README and the GitHub Pages site, against
// a seeded demo (docs/demos.md, "Seed it: a demo on bare syslog is not a
// demo" -- run scripts/seed-demo.py push/entities/accounts and capture
// while `feed` is still running, or the header rate reads 0.0/s and the
// stream rows all carry one stale timestamp instead of a live spread):
//
//  - docs/screenshots/fall-dark.png: the landing view.
//  - docs/screenshots/topography-dark.png: the Topography rail view at
//    the city stop. The city is an opt-in (#1623), so the script turns it
//    on for this shot only.
//  - docs/screenshots/topography-map-dark.png: the same view at the
//    slider's `clients` stop -- the 2D map. The Pages site and README
//    show this one, not the city (owner, 2026-09-15, #1130).
//  - docs/screenshots/stream-dark.png: the Stream rail view.
//
// 1600x900: at 1440 wide the fall's band headers overlap each other.
//
// No light-mode shot -- colorway.svelte.ts: the light/system themes
// were removed wholesale in #708, so a "light" capture would just be a
// second copy of the same dark UI.
//
// Usage:
//   eval "$(scripts/live-env.sh up)"   # MV_DEMO_DEVICES=1 MV_DEMO_BUILD=1, and
//                                      # exports MV_SYSLOG_TLS_PORT -- feed's
//                                      # --syslog-port default reads that, not
//                                      # the old plaintext MV_SYSLOG_PORT (#1272)
//   scripts/seed-demo.py push / entities / accounts, then feed &
//     # `feed` now exits loudly (non-zero, "connection refused" x N on
//     # stderr) if every router's connection keeps getting refused --
//     # check it is still running before capturing, or the shots come
//     # out of an empty instance and look plausible anyway
//   cd frontend && node scripts/capture-release-screenshots.mjs   # while feed is still running
//   scripts/live-env.sh down   (from the repo root)

import { chromium } from 'playwright'
import { fileURLToPath } from 'url'
import path from 'path'
import { api, completeSecondFactor, turnOnCityView } from './live-browser.mjs'
import { captureBlanked } from './blank-secrets.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const URL_BASE = process.env.MV_URL
const USER = process.env.MV_USER
const PASS = process.env.MV_PASS
if (!URL_BASE || !USER || !PASS) {
  console.error('MV_URL/MV_USER/MV_PASS unset -- run: . "$MV_DIR/capture.env" (scripts/demo-up.sh writes it)')
  process.exit(2)
}

// OUT_DIR=<dir> writes the images there instead.
const outDir = process.env.OUT_DIR || path.join(REPO, 'docs', 'screenshots')

async function signedInPage(browser, beforeLoad) {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    colorScheme: 'dark',
    ignoreHTTPSErrors: true,
  })
  if (beforeLoad) await beforeLoad(context)
  const page = await context.newPage()
  await page.goto(URL_BASE, { waitUntil: 'networkidle' })
  await page.fill('input[autocomplete="username"]', USER)
  await page.fill('input[autocomplete="current-password"]', PASS)
  await page.click('button[type="submit"]')
  // Every local account needs a second factor since #1253 (#1429).
  await completeSecondFactor(page)
  await page.waitForSelector('#main-content', { timeout: 15000 })
  await waitForArrivalOver(page)
  return { context, page }
}

// Sign-in plays the arrival (rain, logo, the columns striking on) as
// classes on <body> -- journey, way-in, ak-* -- and clears them all when
// it is over (lib/reloadFx.ts, lib/wizardJourney.ts). Waiting for them to
// go, not a fixed delay, is what separates the fall from its arrival.
async function waitForArrivalOver(page) {
  await page.waitForFunction(
    () => !/\b(journey|way-in|reload|reload-dark|reload-fade|ak-[a-z]+)\b/.test(document.body.className),
    null,
    { timeout: 20000 },
  )
  // The class clears a beat before the journey's own state does (the
  // wizard's rail stays off screen until it ends): its canvas is the
  // marker that the journey has really finished.
  await page.locator('canvas.journey-fx').waitFor({ state: 'detached', timeout: 20000 })
}

const browser = await chromium.launch()

// The fall -- landing view.
{
  const { context, page } = await signedInPage(browser)
  // The fall itself: its rule tables and window have answered
  // (Fall.svelte's data-ready) and the columns carry live marks.
  await page.waitForSelector('.fall[data-ready] g.band .mark', { timeout: 20000 })
  await captureBlanked(page, { path: path.join(outDir, 'fall-dark.png') })
  console.log('captured fall-dark.png')
  await context.close()
}

// Topography, the city.
{
  const { context, page } = await signedInPage(browser)
  await turnOnCityView(page)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('#main-content', { timeout: 15000 })
  await page.click('.roll-rail button.rail-name:text-is("Topography")')
  await page.waitForTimeout(2000)
  await captureBlanked(page, { path: path.join(outDir, 'topography-dark.png') })
  console.log('captured topography-dark.png')
  const off = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { cityView: false } })
  if (off.status !== 204) throw new Error(`turning the city view off answered ${off.status}`)
  await context.close()
}

// Topography, the 2D map: the altitude slider's stop is a server-side
// preference (altitudeStop, #1283; lib/altitudeStop.svelte.ts), read at
// start-up, so save it over the API and reload rather than driving the
// slider. Left at "clients" it is the account's stop for later runs too;
// the default is "city", so put that back afterwards.
{
  const { context, page } = await signedInPage(browser)
  const set = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { altitudeStop: 'clients' } })
  if (set.status !== 204) throw new Error(`saving the altitude stop answered ${set.status}: ${set.text}`)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('#main-content', { timeout: 15000 })
  await waitForArrivalOver(page)
  await page.click('.roll-rail button.rail-name:text-is("Topography")')
  await page.waitForTimeout(2500)
  await captureBlanked(page, { path: path.join(outDir, 'topography-map-dark.png') })
  console.log('captured topography-map-dark.png')
  const back = await api(page.request, 'PATCH', '/api/me/preferences', { version: 1, prefs: { altitudeStop: 'city' } })
  if (back.status !== 204) throw new Error(`restoring the altitude stop answered ${back.status}`)
  await context.close()
}

// Stream.
{
  const { context, page } = await signedInPage(browser)
  await page.click('.roll-rail button.rail-name:text-is("Stream")')
  await page.waitForTimeout(2000)
  await captureBlanked(page, { path: path.join(outDir, 'stream-dark.png') })
  console.log('captured stream-dark.png')
  await context.close()
}

await browser.close()
