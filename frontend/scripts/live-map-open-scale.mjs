// SPDX-License-Identifier: AGPL-3.0-only
//
// #1808: the map's zoom figure is the real scale, and the fit button shows the whole map. A phone-sized page
// (390 x 844), with the default theme or the one the gate runs with. Read as the reader sees it: the figure's text against the scale the
// browser draws the map at (the svg's screen matrix), and, after the fit button, the whole frame against the
// stage's rectangle.

import { session, check, done, feedAndSettle, tokenMint, push, URL_BASE, REQUESTED_WITH, dockOut, clickPlace } from './live-browser.mjs'

const { page, consoleErrors } = await session({ cityView: true, viewport: { width: 1600, height: 900 } })

let DEVICE
for (let i = 0; i < 40 && !DEVICE; i++) {
  await new Promise((r) => setTimeout(r, 250))
  const res = await page.request.get(`${URL_BASE}/api/devices`)
  if (res.ok()) DEVICE = (await res.json()).devices?.[0]?.id
}
check(!!DEVICE, `the instance reports the device events arrive from (${DEVICE})`)

const tokenRes = await page.request.post(`${URL_BASE}/api/tokens`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: tokenMint({ name: 'live-map-open-scale', kind: 'ingest', device: DEVICE }),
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
await clickPlace(page, 'Topography')
const slider = page.locator('.card[data-card="topography"] .altitude input[type="range"]')
await slider.waitFor({ timeout: 15000 })
// Signed in and docked at desktop width (the sign-in screens assume it); then a phone.
await page.setViewportSize({ width: 390, height: 844 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await slider.focus()
await page.keyboard.press('Home')
for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowRight')
await sleep(900) // the stop change is a 620ms camera tween
await page.locator('.card[data-card="topography"] .stage > svg').waitFor({ timeout: 15000 })

const read = () =>
  page.evaluate(() => {
    const svg = document.querySelector('.card[data-card="topography"] .stage > svg')
    const [x, y, w, h] = svg.getAttribute('viewBox').split(' ').map(Number)
    const m = svg.getScreenCTM()
    const r = svg.getBoundingClientRect()
    const chip = document.querySelector('.card[data-card="topography"] .fitchip')
    const at = (px, py) => ({ x: m.a * px + m.c * py + m.e, y: m.b * px + m.d * py + m.f })
    return {
      scale: m.a,
      figure: chip?.querySelector('.z')?.textContent?.trim() ?? null,
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
      from: at(x, y),
      to: at(x + w, y + h),
    }
  })

const opened = await read()
check(
  opened.figure === `${Math.round(opened.scale * 100)}%`,
  `the figure equals the real scale on opening (${opened.figure} against ${(opened.scale * 100).toFixed(1)}%)`,
)

// Hand zoom, so the view is not the opening one, and the figure must still follow.
const mx = (opened.rect.left + opened.rect.right) / 2
const my = (opened.rect.top + opened.rect.bottom) / 2
await page.mouse.move(mx, my)
// Out, then in past the opening view: a theme may open the map near its largest scale, with little room left above it.
await page.mouse.wheel(0, 400)
await sleep(200)
const out = await read()
check(out.scale < opened.scale / 1.2, `the wheel zooms out (${opened.scale.toFixed(3)} -> ${out.scale.toFixed(3)})`)
await page.mouse.wheel(0, -800)
await sleep(200)
const zoomed = await read()
check(
  zoomed.scale > out.scale * 1.2 && zoomed.scale > opened.scale,
  `the wheel zooms in, closer than the opening view (${out.scale.toFixed(3)} -> ${zoomed.scale.toFixed(3)}, opened at ${opened.scale.toFixed(3)})`,
)
check(
  zoomed.figure === `${Math.round(zoomed.scale * 100)}%`,
  `the figure equals the real scale after zooming (${zoomed.figure} against ${(zoomed.scale * 100).toFixed(1)}%)`,
)

// Fit: the whole frame inside the stage.
await page.click('.card[data-card="topography"] .fitchip')
await sleep(600)
const fitted = await read()
const slack = 1
check(
  fitted.from.x >= fitted.rect.left - slack &&
    fitted.from.y >= fitted.rect.top - slack &&
    fitted.to.x <= fitted.rect.right + slack &&
    fitted.to.y <= fitted.rect.bottom + slack,
  `the fit button shows the whole frame inside the stage (${JSON.stringify(fitted.from)} to ${JSON.stringify(fitted.to)} in ${JSON.stringify(fitted.rect)})`,
)
check(
  fitted.figure === `${Math.round(fitted.scale * 100)}%`,
  `the figure equals the real scale at the whole map (${fitted.figure} against ${(fitted.scale * 100).toFixed(1)}%)`,
)

check(consoleErrors.length === 0, `no console errors (${consoleErrors.join(' | ')})`)
done()
