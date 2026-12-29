// SPDX-License-Identifier: AGPL-3.0-only
//
// #1846: after an upgrade that changes the setup block, the line at the
// top said "paste the setup block again on each router" and its button
// led to a page with no block. The way is now: one router behind, the
// button reads `re-enrol…` and opens that router's Re-enrol… at Mint the
// ingest token; several, it reads `show routers` and Entities, where each
// card says so and has its own Re-enrol…. Either way the admin ends on a
// real block to paste. This follows both, in a real browser, against the
// real server's mint and the real ingest endpoint.
//
// What is real: the routers (declared and enrolled over syslog exactly as
// the neighbouring live-fleet-setup-standing.mjs does), the pushes that
// put each one behind or current, the mint, the block. What is answered
// here: GET /api/upgrade, because a harness started from this checkout
// has no earlier version to have upgraded from, and GET /api/devices,
// narrowed to this scenario's routers so the harness's own declared
// router (which has never reported) cannot be counted as one more.
// /api/upgrade is computed from that same narrowed list, the way the
// server computes it (internal/api/upgrade.go: behind counts every router
// not current, never-reported ones included), so it follows the pushes.
//
// The page is never reloaded: the card's line and the top line both have
// to clear on their own once a push reports the current version.

import { session, check, done, enrolDevice, goTo, pushFrom, tokenMint, api, adminPassword, DESKTOP_VIEWPORT, URL_BASE } from './live-browser.mjs'

const SYSLOG_TLS_PORT = process.env.MV_SYSLOG_TLS_PORT
check(!!SYSLOG_TLS_PORT, `MV_SYSLOG_TLS_PORT is set (${SYSLOG_TLS_PORT}) -- the logging push below is built around it`)

const ONE = { id: 'mv1846-one', addr: '127.0.0.50' }
const TWO = { id: 'mv1846-two', addr: '127.0.0.51' }
// Never pushes a logging page, so it stays "never reported": with it in
// the fleet the line offers `done` as well, which is the second button
// the 390 px check needs to see.
const THREE = { id: 'mv1846-three', addr: '127.0.0.52' }
const MINE = new Set([ONE.id, TWO.id, THREE.id])
const PREVIOUS = 'v0.0.1'

const DEVICES_URL = /\/api\/devices(\?.*)?$/
const UPGRADE_URL = /\/api\/upgrade(\?.*)?$/

const mine = (devices) => (devices ?? []).filter((d) => MINE.has(d.id))

const { page, consoleErrors } = await session({
  mocksApi: true,
  routes: [
    [
      DEVICES_URL,
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const res = await route.fetch()
        const body = await res.json()
        // Until one of this check's routers exists, leave the list as the
        // server has it: an empty list auto-launches the setup wizard
        // over the page and blocks the sign-in's first click.
        if (mine(body.devices).length > 0) body.devices = mine(body.devices)
        await route.fulfill({ response: res, body: JSON.stringify(body) })
      },
    ],
    [
      UPGRADE_URL,
      async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const real = await route.fetch()
        const upgrade = await real.json()
        const devs = mine((await (await route.fetch({ url: `${URL_BASE}/api/devices` })).json()).devices)
        upgrade.previous = PREVIOUS
        upgrade.acknowledged = false
        upgrade.routers = {
          total: devs.length,
          behind: devs.filter((d) => d.setup?.standing !== 'current').length,
          reported: devs.filter((d) => d.setup?.standing && d.setup.standing !== 'never reported').length,
          staleLogging: 0,
        }
        await route.fulfill({ response: real, body: JSON.stringify(upgrade) })
      },
    ],
  ],
})

const push = (addr, token, payload) => pushFrom(URL_BASE, addr, token, payload)

async function issueIngestToken(device) {
  const res = await api(page.request, 'POST', '/api/tokens', tokenMint({ name: `${device}-ingest`, kind: 'ingest', device }))
  check(res.status === 201, `an ingest token is issued for ${device} (${res.status})`)
  return res.body?.value
}

function loggingPayload(wizardVersion) {
  return {
    kind: 'logging',
    page: 1,
    pages: 1,
    routerosVersion: '7.16.1',
    wizardVersion,
    records: [
      {
        type: 'action',
        name: 'mikroview',
        target: 'remote',
        remote: '192.0.2.5',
        remotePort: String(SYSLOG_TLS_PORT),
        remoteProtocol: 'tls',
        remoteLogFormat: 'syslog',
        checkCertificate: 'yes',
      },
      { type: 'rule', topics: 'firewall,info', action: 'mikroview', disabled: 'no' },
    ],
  }
}

async function standingOf(id) {
  const { body } = await api(page.request, 'GET', '/api/devices')
  return body?.devices?.find((d) => d.id === id)?.setup ?? null
}

async function waitForStanding(id, standing, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await standingOf(id)
    if (last?.standing === standing) return last
    await new Promise((r) => setTimeout(r, 500))
  }
  return last
}

const text = async (sel) => ((await page.locator(sel).first().textContent()) ?? '').replace(/\s+/g, ' ').trim()
const banner = page.locator('.banner[role="status"]')
const line = () => text('.banner[role="status"] .line')
const card = (id) => page.locator('.fcard', { hasText: id })

// --- set up: two enrolled routers; the first is pushed in ------------------------------

const oneEnrolled = await enrolDevice(page.request, URL_BASE, ONE.id, ONE.addr)
const twoEnrolled = await enrolDevice(page.request, URL_BASE, TWO.id, TWO.addr)
const oneToken = oneEnrolled ? await issueIngestToken(ONE.id) : null
const twoToken = twoEnrolled ? await issueIngestToken(TWO.id) : null

if (!oneToken || !twoToken) {
  check(false, 'skipped the walk -- a router did not enrol or got no ingest token')
} else {
  // The shipped wizard version, read back (the backend fills it for a
  // router that has not reported).
  const armed = await push(ONE.addr, oneToken, { kind: 'arp', page: 1, pages: 1, records: [{ address: '192.0.2.50', mac: 'aa:bb:cc:dd:ee:ff' }] })
  check(armed === 200, `${ONE.id} pushes router state (${armed})`)
  const currentVersion = (await standingOf(ONE.id))?.currentVersion
  check(Number.isInteger(currentVersion) && currentVersion > 1, `the shipped wizard version reads back (${currentVersion})`)

  const behindOne = () => push(ONE.addr, oneToken, loggingPayload(currentVersion - 1))
  const currentOne = () => push(ONE.addr, oneToken, loggingPayload(currentVersion))
  const behindTwo = () => push(TWO.addr, twoToken, loggingPayload(currentVersion - 1))

  // The mint, through the wizard that is open for the router.
  async function mintFromWizard(id) {
    const wizard = page.locator('.page.wiz')
    await wizard.waitFor({ state: 'visible', timeout: 15000 })
    // Re-enrol… asks for the router's push and backup first when
    // MikroView holds no evidence of either (docs/upgrades.md): answer
    // No to both and go on, as an admin who wants only the block would.
    const mintHeading = page.locator('.wiz .body h3', { hasText: `Your password, to mint ${id}’s token.` })
    const groups = page.locator('.wiz .form .seg[role="radiogroup"]')
    await Promise.race([mintHeading.waitFor({ state: 'visible', timeout: 15000 }), groups.first().waitFor({ state: 'visible', timeout: 15000 })])
    if (await groups.count()) {
      for (let i = 0; i < (await groups.count()); i++) await groups.nth(i).locator('button:text-is("No")').click()
      await page.locator('.wiz .foot button.primary:text-is("Next")').click()
    }
    await mintHeading.waitFor({ state: 'visible', timeout: 15000 })
    check((await text('.wiz .body h3')) === `Your password, to mint ${id}’s token.`, `the wizard is at Mint the ingest token, heading naming ${id}`)
    const pass = page.locator('.wiz .body input[type="password"]')
    check((await pass.count()) === 1, 'the password field is shown')
    check((await page.locator('.wiz .body pre').count()) === 0, 'no block is shown before the password is given')
    await pass.fill(adminPassword)
    const [minted] = await Promise.all([
      page.waitForResponse((r) => /\/api\/devices\/[^/]+\/enrolment$/.test(r.url()) && r.request().method() === 'POST'),
      page.locator('.wiz .foot button.primary:text-is("Mint the ingest token")').click(),
    ])
    check(minted.status() === 201, `the mint is accepted (${minted.status()})`)
    check(minted.url().includes(`/api/devices/${id}/enrolment`), `and is for ${id}`)
    const { token } = await minted.json()
    // The block, with the enrol line in it.
    await page.locator('.wiz .body pre').first().waitFor({ state: 'visible', timeout: 15000 })
    const block = (await page.locator('.wiz .body pre').allTextContents()).join('\n')
    check(block.includes(`mikroview-enrol ${token}`), 'a block is on screen and carries the enrol line for the token just minted')
    // The block is wrapped whole in { }; the enrol line is the last one inside.
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean)
    check(
      lines.at(-1) === '}' && lines.at(-2) === `/log info "mikroview-enrol ${token}"`,
      `the enrol line is the block's last command (${lines.at(-2)?.slice(0, 26)}… then ${lines.at(-1)})`,
    )
    return token
  }

  async function closeWizard() {
    await page.locator('.wiz button[aria-label="Close setup"]').click()
    await page.locator('.page.wiz').waitFor({ state: 'hidden', timeout: 10000 })
  }

  async function entitiesInView() {
    await page.waitForFunction(
      () => {
        const deck = document.querySelector('.deck')
        const el = deck?.querySelector('.card[data-card="entities"]')
        return !!el && Math.abs(el.getBoundingClientRect().top - deck.getBoundingClientRect().top) < 2
      },
      undefined,
      { timeout: 10000 },
    )
  }

  // --- path 1: one router behind -> re-enrol… -> Mint -> block -----------------------------

  check((await behindOne()) === 200, `${ONE.id} reports an older wizard version`)
  check((await waitForStanding(ONE.id, 'behind'))?.standing === 'behind', `${ONE.id} stands "behind"`)
  // The second router is current, so exactly one router is not.
  check((await push(TWO.addr, twoToken, loggingPayload(currentVersion))) === 200, `${TWO.id} reports the current wizard version`)
  check((await waitForStanding(TWO.id, 'current'))?.standing === 'current', `${TWO.id} stands "current"`)

  await page.goto(URL_BASE, { waitUntil: 'networkidle' })
  await banner.waitFor({ state: 'visible', timeout: 20000 })
  const counted = await line()
  check(
    counted === `upgraded from ${PREVIOUS} · 1 of 2 routers still on the old setup · Re-enrol… on each gives the setup block to paste again`,
    `the top line reads the counted words (${counted})`,
  )
  check(!/open setup|Run setup/.test(counted), 'and never sends anyone to open setup or Run setup')
  const link = banner.locator('.actions .link')
  check((await link.textContent())?.trim() === 're-enrol…', 'with one router behind, the button reads re-enrol…')
  check(
    (await link.getAttribute('aria-label')) === `Re-enrol ${ONE.id} — get the setup block to paste again`,
    'its spoken label names the router',
  )

  await link.click()
  const firstToken = await mintFromWizard(ONE.id)
  check(typeof firstToken === 'string' && firstToken.length > 0, 'the block for the one router is on screen')

  // Minted and not pasted: nothing changed for the router.
  const unchanged = (await api(page.request, 'GET', '/api/devices')).body?.devices?.find((d) => d.id === ONE.id)
  check(unchanged?.acceptedIp === ONE.addr, `its accepted address is untouched until the block is pasted (${unchanged?.acceptedIp})`)
  check(unchanged?.setup?.standing === 'behind', `and it still reads as before (${unchanged?.setup?.standing})`)

  await closeWizard()

  // The card says so, in words that name the button, and has that button.
  await goTo(page, 'Entities')
  const oneCard = card(ONE.id)
  await oneCard.first().waitFor({ state: 'visible', timeout: 15000 })
  const oneText = ((await oneCard.first().textContent()) ?? '').replace(/\s+/g, ' ')
  check(oneText.includes('setup behind · Re-enrol… gives the setup block to paste again'), `the card says how to get the block (${oneText.slice(0, 160)})`)
  check((await oneCard.first().getByRole('button', { name: /Re-enrol/ }).count()) >= 1, 'and carries Re-enrol… itself')

  // The paste lands: the router reports the current version. Neither line
  // is read again from a reload.
  check((await currentOne()) === 200, `${ONE.id} reports the current wizard version`)
  check((await waitForStanding(ONE.id, 'current'))?.standing === 'current', `${ONE.id} stands "current"`)
  await page.waitForFunction((id) => [...document.querySelectorAll('.fcard')].find((c) => c.textContent.includes(id))?.textContent.includes('setup behind') === false, ONE.id, { timeout: 20000 })
  // safe: waitForFunction above throws on timeout unless the card is there and the line gone
  check(true, 'the card line is gone without a reload')
  await banner.waitFor({ state: 'detached', timeout: 20000 })
  check((await banner.count()) === 0, 'and so is the top line, once no router is left behind')

  // --- path 2: several not current -> show routers -> Re-enrol… -> block ------------------
  // Two behind and a third that has never reported (and only ever will
  // through `done`).

  const threeEnrolled = await enrolDevice(page.request, URL_BASE, THREE.id, THREE.addr)
  check(threeEnrolled, `${THREE.id} enrols and sends no logging page`)
  check((await behindOne()) === 200 && (await behindTwo()) === 200, 'two routers report an older wizard version')
  check((await waitForStanding(ONE.id, 'behind'))?.standing === 'behind', `${ONE.id} stands "behind" again`)
  check((await waitForStanding(TWO.id, 'behind'))?.standing === 'behind', `${TWO.id} stands "behind"`)

  await banner.waitFor({ state: 'visible', timeout: 20000 })
  const counted2 = await line()
  check(
    counted2 === `upgraded from ${PREVIOUS} · 3 of 3 routers still on the old setup · Re-enrol… on each gives the setup block to paste again`,
    `the top line is back, unreloaded, with the count (${counted2})`,
  )
  const show = banner.locator('.actions .link')
  check((await show.textContent())?.trim() === 'show routers', 'with several not current, the button reads show routers')
  check((await banner.locator('.actions .done').count()) === 1, 'and done is offered, a router never having reported')

  await show.click()
  await entitiesInView()
  check((await page.locator('.page.wiz').count()) === 0, 'show routers does not open the wizard')
  for (const [r, fact] of [[ONE, 'setup behind'], [TWO, 'setup behind'], [THREE, 'setup never reported']]) {
    await card(r.id).first().waitFor({ state: 'visible', timeout: 15000 })
    const t = ((await card(r.id).first().textContent()) ?? '').replace(/\s+/g, ' ')
    check(t.includes(`${fact} · Re-enrol… gives the setup block to paste again`), `${r.id}'s card says how to get the block`)
    check((await card(r.id).first().getByRole('button', { name: new RegExp(`Re-enrol ${r.id}`) }).count()) === 1, `${r.id}'s card has Re-enrol…`)
  }

  // --- 390 px: nothing scrolls sideways, both buttons are inside, the card line wraps ---------

  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  const fit = await page.evaluate(() => {
    const vw = window.innerWidth
    const inside = (el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= vw && r.width > 0
    }
    const buttons = [...document.querySelectorAll('.banner[role="status"] .actions button')]
    const lines = [...document.querySelectorAll('.fcard .frow.dim')].filter((e) => /^setup (behind|never reported)/.test(e.textContent.trim()))
    return {
      vw,
      scrollW: document.documentElement.scrollWidth,
      bodyScrollW: document.body.scrollWidth,
      buttons: buttons.map((b) => ({ text: b.textContent.trim(), inside: inside(b) })),
      lines: lines.map((e) => {
        const c = e.closest('.fcard').getBoundingClientRect()
        const r = e.getBoundingClientRect()
        return { fits: r.left >= c.left - 1 && r.right <= c.right + 1, noClip: e.scrollWidth <= e.clientWidth + 1 }
      }),
    }
  })
  check(fit.scrollW <= fit.vw && fit.bodyScrollW <= fit.vw, `at 390 px the page does not scroll sideways (${fit.scrollW}/${fit.bodyScrollW} in ${fit.vw})`)
  check(fit.buttons.length === 2 && fit.buttons.every((b) => b.inside), `both top-line buttons are inside the viewport (${JSON.stringify(fit.buttons)})`)
  check(fit.lines.length === 3 && fit.lines.every((l) => l.fits && l.noClip), `each card's setup line wraps inside its card (${JSON.stringify(fit.lines)})`)
  await page.setViewportSize(DESKTOP_VIEWPORT)
  await page.waitForTimeout(500)

  // Re-enrol… on a card, then the block.
  await card(ONE.id).first().getByRole('button', { name: new RegExp(`Re-enrol ${ONE.id}`) }).click()
  const secondToken = await mintFromWizard(ONE.id)
  check(typeof secondToken === 'string' && secondToken !== firstToken, 'Re-enrol… on the card puts a block on screen')
  await closeWizard()
}

// Leave the fleet as this scenario found it.
for (const id of MINE) {
  const gone = await api(page.request, 'DELETE', `/api/devices/${encodeURIComponent(id)}`)
  check(gone.status === 204, `${id} is deleted so later scenarios see the fleet as it was (${gone.status})`)
}

check(consoleErrors.length === 0, `no console errors (${consoleErrors.join('; ')})`)
done()
