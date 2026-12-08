// SPDX-License-Identifier: AGPL-3.0-only
//
// #1486: Settings -> "inside and outside", against the real server.
//
// The shared instance sets no networks.home (live-env.sh sets it for demos
// only, because other scenarios use 198.51.100.0/24 as outside sources), so
// what this drives is the "Nothing listed" state. The listed rows are held
// by HomeNetworks.svelte.test.ts.
//
// Two accounts below admin. A `user` can open Settings and sees the group
// without the admin line. A viewer cannot open Settings at all (#657,
// deckCards.ts), so there is no group to look at: what is checked for a
// viewer is that the page is still not offered and that the list the group
// reads answers at that tier.

import { session, check, done, goTo, launchBrowser, enrolFactorAndSignIn, removePerson } from './live-browser.mjs'

const URL_BASE = process.env.MV_URL
const GROUP = '#engineroom-networks'
const PEOPLE = '#people'

const { page, consoleErrors } = await session()

const read = async (p) => ((await p.textContent(GROUP)) ?? '').replace(/\s+/g, ' ').trim()

async function checkNothingListed(p, who) {
  await p.waitForSelector(`${GROUP} b:has-text("Nothing listed.")`)
  const t = await read(p)
  check(
    t.includes('MikroView treats private addresses (192.168.x, 10.x and the like) as your network'),
    `${who}: the group gives the reason`,
  )
  check(
    t.includes('That is right unless your own devices use public addresses'),
    `${who}: "Nothing listed." says when that is right`,
  )
  check(!/seen on/i.test(t), `${who}: no header row with nothing listed`)
  check(!t.includes('did not answer'), `${who}: the list was read`)
  return t
}

// --- admin ---------------------------------------------------------------

const home = await page.request.get(`${URL_BASE}/api/networks`).then(async (r) => (await r.json()).home ?? [])
check(home.length === 0, `the shared instance lists no home networks -- got ${JSON.stringify(home)}`)

await goTo(page, 'Settings')
const adminText = await checkNothingListed(page, 'admin')
check(
  adminText.includes('Set under networks.home in config.yaml; restart MikroView after changing it.'),
  'admin: the line about config.yaml is there',
)
const around = await page.$eval(GROUP, (el) => [el.previousElementSibling?.id, el.nextElementSibling?.id])
check(
  around[0] === 'engineroom-config' && around[1] === 'keys',
  `admin: the group sits between config and keys -- got ${JSON.stringify(around)}`,
)

// --- a user and a viewer -------------------------------------------------

const ACCOUNTS = [
  { name: 'live-user-1486', password: 'live-user-1486-password', viewer: false },
  { name: 'live-viewer-1486', password: 'live-viewer-1486-password', viewer: true },
]

for (const a of ACCOUNTS) {
  await page.click(`${PEOPLE} .ogfoot .olink`)
  await page.waitForSelector(`${PEOPLE} .pform`)
  await page.fill(`${PEOPLE} .pform input[aria-label="username"]`, a.name)
  await page.fill(`${PEOPLE} .pform input[aria-label="password"]`, a.password)
  if (a.viewer) await page.click(`${PEOPLE} .pform button:has-text("can only look")`)
  await page.click(`${PEOPLE} .pform button:has-text("let them in")`)
  await page.waitForSelector(`${PEOPLE} .prow:has-text("${a.name}")`)

  const browser = await launchBrowser()
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true })
  const p = await ctx.newPage()
  await p.goto(URL_BASE, { waitUntil: 'networkidle' })
  await p.fill('input[autocomplete="username"]', a.name)
  await p.fill('input[autocomplete="current-password"]', a.password)
  await p.click('button[type="submit"]')
  await enrolFactorAndSignIn(p, a.password)

  if (a.viewer) {
    await p.waitForSelector('.roll-rail button.rail-name')
    const names = await p.$$eval('.roll-rail button.rail-name', (els) => els.map((e) => e.textContent.trim()))
    check(!names.includes('Settings'), `viewer: Settings is not offered -- got ${JSON.stringify(names)}`)
    const res = await p.request.get(`${URL_BASE}/api/networks`)
    check(res.status() === 200, `viewer: GET /api/networks answers -- got ${res.status()}`)
  } else {
    await goTo(p, 'Settings')
    const t = await checkNothingListed(p, 'user')
    check(!t.includes('networks.home'), 'user: the line about config.yaml is absent')
  }

  await browser.close()
  await removePerson(page, a.name)
}

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
