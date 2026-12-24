// SPDX-License-Identifier: AGPL-3.0-only
//
// #1813: pinch to zoom, with real touch. A Playwright context with a touch screen, and two fingers sent
// through the DevTools protocol (Input.dispatchTouchEvent), which reach the page as pointer events of type
// touch -- the same route a phone's take. Covers the zones map and the city: two fingers apart zoom in, two
// together zoom out, and lifting one finger neither jumps the map nor stops the other finger panning.
//
// Read as the reader sees it: the 2D map's viewBox, and in the city the screen distance between two fixed places
// (a pinch there also moves the stop, so the slider is read too).

import { session, check, done, feedAndSettle, tokenMint, push, URL_BASE, REQUESTED_WITH, dockOut } from './live-browser.mjs'

// MV_PINCH_SHOTS=<dir> saves, at a phone size, a screenshot of each map with the fingers still down.
const SHOTS = process.env.MV_PINCH_SHOTS

const { page, consoleErrors } = await session({ cityView: true, hasTouch: true, viewport: { width: 1600, height: 900 } })

let DEVICE
for (let i = 0; i < 40 && !DEVICE; i++) {
  await new Promise((r) => setTimeout(r, 250))
  const res = await page.request.get(`${URL_BASE}/api/devices`)
  if (res.ok()) DEVICE = (await res.json()).devices?.[0]?.id
}
check(!!DEVICE, `the instance reports the device events arrive from (${DEVICE})`)

const tokenRes = await page.request.post(`${URL_BASE}/api/tokens`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: tokenMint({ name: 'live-map-pinch', kind: 'ingest', device: DEVICE }),
})
const token = (await tokenRes.json()).value
check(
  (await push(token, {
    kind: 'ip-address',
    page: 1,
    pages: 1,
    routerosVersion: '7.23.3 (stable)',
    records: [{ address: '192.0.2.1/24', network: '192.0.2.0', interface: 'bridge-lan', comment: 'LAN' }],
  })) === 200,
  'one lane range is pushed',
)
await feedAndSettle(
  page,
  'firewall,info A|lane| forward: in:bridge-lan out:ether1, connection-state:new, proto TCP (SYN), 192.0.2.20:5100->198.51.100.9:443, len 60',
)

await dockOut(page)
await page.click('.rail-name >> text=Topography')
const slider = page.locator('.card[data-card="topography"] .altitude input[type="range"]')
await slider.waitFor({ timeout: 15000 })
// Signed in and docked at desktop width (the sign-in screens assume it); a phone-sized look is for the screenshots.
if (SHOTS) await page.setViewportSize({ width: 390, height: 844 })

const cdp = await page.context().newCDPSession(page)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// One finger per entry of `points`: [{ id, x, y }]. touchEnd lists the fingers that stay down.
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id })) })

/** Moves two fingers from `d0` to `d1` apart about (mx, my), in steps, as a hand would. */
async function pinchBetween(mx, my, d0, d1) {
  const at = (d) => [
    { id: 1, x: mx - d / 2, y: my },
    { id: 2, x: mx + d / 2, y: my },
  ]
  await touch('touchStart', at(d0))
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', at(d0 + ((d1 - d0) * i) / 10))
    await sleep(16)
  }
  return at(d1)
}

const zonesView = () =>
  page.evaluate(() => {
    const svg = document.querySelector('.card[data-card="topography"] .stage > svg')
    const [x, y, w, h] = svg.getAttribute('viewBox').split(' ').map(Number)
    const r = svg.getBoundingClientRect()
    return { x, y, w, h, rect: { left: r.left, top: r.top, width: r.width, height: r.height } }
  })
// The city, as a person sees it: how far apart two fixed places are on screen. A place is a building the city
// draws (data-cid), the first and the last; their centres are the same two places before and after a pinch.
const cityView = () =>
  page.evaluate(() => {
    const svg = document.querySelector('.card[data-card="topography"] .city > svg')
    const places = [...svg.querySelectorAll('[data-cid]')]
    const centre = (el) => {
      const b = el.getBoundingClientRect()
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
    }
    const a = centre(places[0])
    const z = centre(places[places.length - 1])
    const r = svg.getBoundingClientRect()
    return { a, z, gap: Math.hypot(a.x - z.x, a.y - z.y), places: places.length, rect: { left: r.left, top: r.top, width: r.width, height: r.height } }
  })
const sliderValue = async () => Number(await slider.inputValue())

async function walkTo(stop) {
  await slider.focus()
  await page.keyboard.press('Home')
  for (let i = 0; i < stop; i++) await page.keyboard.press('ArrowRight')
  await sleep(900) // the stop change is a 620ms camera tween
}

async function scenario(name, stop, read, size, follows) {
  await walkTo(stop)
  const r0 = await read()
  const mx = r0.rect.left + r0.rect.width / 2
  const my = r0.rect.top + r0.rect.height / 2

  // Pinch out: two fingers apart zoom in.
  const stopBefore = await sliderValue()
  let up = await pinchBetween(mx, my, 80, 240)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/pinch-${name}.png` })
  await touch('touchEnd', up)
  await sleep(100)
  const out = await read()
  check(size(out) > size(r0) * 1.5, `${name}: two fingers moving apart zoom in (${size(r0).toFixed(2)} -> ${size(out).toFixed(2)})`)
  if (follows) check((await sliderValue()) > stopBefore, `${name}: the slider follows the pinch in (${stopBefore} -> ${await sliderValue()})`)
  const stopOut = await sliderValue()

  // Pinch in: two fingers together zoom out.
  up = await pinchBetween(mx, my, 240, 80)
  await touch('touchEnd', up)
  await sleep(100)
  const back = await read()
  check(size(back) < size(out) / 1.5, `${name}: two fingers moving together zoom out (${size(out).toFixed(2)} -> ${size(back).toFixed(2)})`)
  if (follows) check((await sliderValue()) < stopOut, `${name}: the slider follows the pinch out (${stopOut} -> ${await sliderValue()})`)

  // Lift one finger: no jump, and the other finger goes on panning.
  const held = await pinchBetween(mx, my, 80, 200)
  await sleep(100)
  const zoomed = await read()
  await touch('touchEnd', [held[1]]) // Chromium lifts the fingers listed: finger 2 lifts, finger 1 stays down
  await sleep(100)
  const lifted = await read()
  check(
    JSON.stringify(lifted) === JSON.stringify(zoomed),
    `${name}: lifting one finger does not move the map (${JSON.stringify(zoomed)} -> ${JSON.stringify(lifted)})`,
  )
  const f = held[0]
  for (let i = 1; i <= 5; i++) {
    await touch('touchMove', [{ id: f.id, x: f.x + 12 * i, y: f.y }])
    await sleep(16)
  }
  await sleep(100)
  const panned = await read()
  check(Math.abs(size(panned) - size(zoomed)) < 0.5, `${name}: the finger left down pans, it does not zoom`)
  check(JSON.stringify(panned) !== JSON.stringify(zoomed), `${name}: the finger left down moves the map`)
  await touch('touchEnd', [f])
}

await scenario('zones', 2, zonesView, (v) => 1400 / v.w, false)
await scenario('city', 3, cityView, (v) => v.gap, true)

check(consoleErrors.length === 0, `no console errors (${consoleErrors.join(' | ')})`)
done()
