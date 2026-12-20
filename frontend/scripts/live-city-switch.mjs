// SPDX-License-Identifier: AGPL-3.0-only
//
// #1623: the city view is alpha and off by default, switched on per
// person in Settings. Against a real instance, as a new account (session()
// resets every saved preference): the map's slider has three stops, ends
// on zones, mounts no city; the Settings row turns the city on without a
// reload (seven stops, the city mounts), the choice survives a reload,
// and turning it off while on a city stop returns the map to zones.

import { leg, session, goTo, check, api, waitUntil, done } from './live-browser.mjs'

const { page, consoleErrors } = await session()

const CARD = '.card[data-card="topography"]'
const SLIDER = `${CARD} .altitude input[type="range"]`
const ACCOUNT_ROW = '.stsection:has(h3:text-is("account")) .orow:has-text("city view")'
const TURN_ON = page.getByRole('button', { name: 'turn on the city view (alpha)' })
const TURN_OFF = page.getByRole('button', { name: 'turn off the city view (alpha)' })

async function openTopography() {
  await goTo(page, 'Topography')
  await page.waitForSelector(SLIDER, { timeout: 15000 })
}

async function openSettings() {
  await goTo(page, 'Settings')
  await page.waitForSelector(ACCOUNT_ROW, { timeout: 15000 })
}

async function endLabel() {
  // textContent: the stylesheet draws the label in capitals, which innerText reports.
  return page.$eval(`${CARD} .altitude`, (el) => (el.textContent ?? '').trim())
}

// Where the slider stands: Glass opens a new account at services (#1748), Atlas
// II at zones, the map's last stop with the city off. Turning the city off from
// a city stop always returns to zones, in either theme.
const NEW_ACCOUNT_STOP = leg?.traits.startAltitude === 'services' ? { value: '1', name: 'services' } : { value: '2', name: 'zones' }
const ZONES_STOP = { value: '2', name: 'zones' }

async function expectThreeStops(what, stop = ZONES_STOP) {
  const slider = page.locator(SLIDER)
  check((await slider.getAttribute('max')) === '2', `${what}: the slider has exactly three stops (max 2)`)
  check((await page.locator(`${CARD} .altitude .tick`).count()) === 3, `${what}: three ticks`)
  check((await page.locator(`${CARD} .altitude .tick.diamond`).count()) === 0, `${what}: no diamond tick`)
  check((await slider.inputValue()) === stop.value, `${what}: the slider stands on ${stop.name}`)
  check((await page.locator(`${CARD} .city`).count()) === 0, `${what}: no city is mounted`)
  const text = await endLabel()
  check(/zones\s*$/.test(text), `${what}: the right-hand end reads "zones" (${JSON.stringify(text)})`)
}

async function expectSevenStops(what) {
  check((await page.locator(SLIDER).getAttribute('max')) === '6', `${what}: seven stops (max 6)`)
}

const storedCityView = () =>
  waitUntil(async () => {
    const res = await api(page.request, 'GET', '/api/me/preferences')
    return res.status === 200 ? res.body?.prefs?.cityView === true : false
  }, 10000, 200)

// 1. A new account: three stops.
await openTopography()
await expectThreeStops('a new account', NEW_ACCOUNT_STOP)

// 2. Settings: the row, then switch on.
await openSettings()
const row = page.locator(ACCOUNT_ROW)
const rowText = (await row.textContent()) ?? ''
check(rowText.includes('city view') && rowText.includes('alpha'), `the row is labelled "city view" with the mark "alpha" (${JSON.stringify(rowText.trim())})`)
check(await page.locator(`${ACCOUNT_ROW} .alpha`).isVisible(), 'the alpha mark is shown')
check(((await row.locator('.ov').textContent()) ?? '').includes('off'), 'the row reads off')
check((await TURN_ON.count()) === 1, 'the button is named "turn on the city view (alpha)"')
await TURN_ON.click()
await TURN_OFF.waitFor({ timeout: 5000 })
check((await TURN_OFF.count()) === 1, 'the button is now named "turn off the city view (alpha)"')
check(await storedCityView(), 'the server holds prefs.cityView === true')

// 3. Back to the map, no reload: seven stops, the city mounts.
await openTopography()
await expectSevenStops('after switching on')
await page.locator(SLIDER).fill('3')
await page.waitForSelector(`${CARD} .city`, { timeout: 10000 })
check((await page.locator(`${CARD} .city`).count()) > 0, 'the slider on the city stop mounts the city')

// 4. Reload: the choice was saved.
await page.reload()
await openTopography()
await expectSevenStops('after a reload')

// 5. On a city stop, switch off: the map returns to three stops on zones.
await page.locator(SLIDER).fill('3')
await page.waitForSelector(`${CARD} .city`, { timeout: 10000 })
await openSettings()
check((await TURN_OFF.count()) === 1, 'Settings still offers "turn off the city view (alpha)" after the reload')
await TURN_OFF.click()
await TURN_ON.waitFor({ timeout: 5000 })
await openTopography()
await waitUntil(async () => (await page.locator(SLIDER).getAttribute('max')) === '2', 5000, 100)
await expectThreeStops('after switching off')

// 6.
check(consoleErrors.length === 0, `no console errors (${consoleErrors.join(' | ')})`)
done()
