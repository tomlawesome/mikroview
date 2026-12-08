// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445 and #1446 against the real server: a person whose sign-in is held
// because the browser is new to their account, let in by the admin; and a
// person locked out by wrong guesses, unlocked by the admin. Both lifts ask
// for the admin's password, and both people then sign in with what they
// already had.
//
// The wrong guesses come from a loopback address of their own: five failures
// lock the address as well as the account, and 127.0.0.1 is the one every
// other scenario signs in from.

import http from 'node:http'
import https from 'node:https'
import {
  session,
  check,
  done,
  api,
  goTo,
  enrolFactorAndSignIn,
  freshTotpCode,
  removePerson,
  adminPassword,
  URL_BASE,
} from './live-browser.mjs'

const PEOPLE = '#people'
const GUESSER = '127.0.0.31'
const HELD = { name: 'live-holds-held', password: 'live-holds-held-password' }
const LOCKED = { name: 'live-holds-locked', password: 'live-holds-locked-password' }

const { page } = await session()
const browser = page.context().browser()

// A run that died halfway leaves its people behind.
const before = await api(page.request, 'GET', '/api/auth/users')
for (const u of before.body ?? []) {
  if (u.username !== HELD.name && u.username !== LOCKED.name) continue
  await api(page.request, 'DELETE', `/api/auth/users/${u.id}`, { password: adminPassword })
}
for (const p of [HELD, LOCKED]) {
  const made = await api(page.request, 'POST', '/api/auth/users', { username: p.name, password: p.password, role: 'user' })
  check(made.status === 201, `"${p.name}" is created (${made.status})`)
}

async function newBrowser() {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true })
  const p = await ctx.newPage()
  await p.goto(URL_BASE, { waitUntil: 'networkidle' })
  return p
}

async function enterPassword(p, { name, password }) {
  await p.fill('input[autocomplete="username"]', name)
  await p.fill('input[autocomplete="current-password"]', password)
  await p.click('button[type="submit"]')
}

async function enterCode(p, secret) {
  const box = 'input[autocomplete="one-time-code"]'
  await p.waitForSelector(box, { timeout: 15000 })
  await p.fill(box, await freshTotpCode(secret))
  await p.click('button[type="submit"]')
}

const appears = (locator, timeout = 15000) =>
  locator.waitFor({ state: 'visible', timeout }).then(
    () => true,
    () => false,
  )
const row = (name) => page.locator(`${PEOPLE} .prow`, { hasText: name })
const text = async (locator) => ((await locator.textContent()) ?? '').replace(/\s+/g, ' ').trim()

// Opens Settings on a fresh read of the list.
async function openPeople() {
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForSelector('#main-content', { timeout: 15000 })
  await goTo(page, 'Settings')
  await page.waitForSelector(`${PEOPLE} .prow`)
}

// Presses a verb on a person's row and answers the password prompt, first
// wrongly: nothing may be lifted on a wrong password.
async function lift(label, confirm) {
  await page.locator(`${PEOPLE} button[aria-label="${label}"]`).click()
  const password = page.locator(`${PEOPLE} input[aria-label="your password"]`)
  await password.fill('not-the-admin-password')
  await page.locator(`${PEOPLE} button`, { hasText: confirm }).click()
  check(
    await appears(page.locator(`${PEOPLE} .pwerr > *`).first()),
    `${label}: a wrong password is refused`,
  )
  check(await page.locator(`${PEOPLE} button[aria-label="${label}"]`).isVisible(), `${label}: and the hold stays`)
  await password.fill(adminPassword)
  await page.locator(`${PEOPLE} button`, { hasText: confirm }).click()
  const line = page.locator(`${PEOPLE} .oghint.done`)
  check(await appears(line), `${label}: the line saying it is done shows`)
  return (await line.count()) ? text(line) : ''
}

// --- A new browser is held ------------------------------------------------

const home = await newBrowser()
await enterPassword(home, HELD)
const secret = await enrolFactorAndSignIn(home, HELD.password)
// safe: enrolFactorAndSignIn throws on failure
check(true, 'the first sign-in of a new account is not held')

const away = await newBrowser()
await enterPassword(away, HELD)
await enterCode(away, secret)
check(await appears(away.locator('p.held')), 'the same account from a second browser is held at the door')
check(
  (await away.locator('input[autocomplete="current-password"]').inputValue()) === '',
  'the held door comes back with an empty password field',
)
const heldSession = await api(away.request, 'GET', '/api/definitions')
check(heldSession.status === 401, `the held browser has no session (${heldSession.status})`)

// --- The admin allows it --------------------------------------------------

await openPeople()
check(await appears(row(HELD.name).locator('.pr.hold', { hasText: 'sign-in held' })), 'the row says "sign-in held"')
const allowed = await lift(`allow ${HELD.name}'s next sign-in`, 'confirm — their next sign-in gets through')
check(
  allowed.startsWith(`allowed — ${HELD.name}'s next sign-in goes through`),
  `the line says what was allowed -- got ${JSON.stringify(allowed)}`,
)
check(await appears(row(HELD.name).locator('.pr.allowed')), 'the row says until when')

await enterPassword(away, HELD)
await enterCode(away, secret)
check(await appears(away.locator('#main-content'), 20000), 'the held browser signs in, once allowed')

// The allowance was for one sign-in.
const third = await newBrowser()
await enterPassword(third, HELD)
await enterCode(third, secret)
check(await appears(third.locator('p.held')), 'the allowance is spent: a third browser is held again')

// --- Wrong guesses lock an account, and the admin unlocks it --------------

function guess() {
  const url = new URL(`${URL_BASE}/api/auth/login`)
  const mod = url.protocol === 'https:' ? https : http
  const body = JSON.stringify({ username: LOCKED.name, password: 'a-wrong-guess' })
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        localAddress: GUESSER,
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'X-Requested-With': 'mikroview',
        },
      },
      (res) => {
        res.resume()
        resolve(res.statusCode)
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

const answers = []
for (let i = 0; i < 6; i++) answers.push(await guess())
check(answers.at(-1) === 429, `six wrong guesses lock the account -- got ${answers.join(', ')}`)

await openPeople()
check(await appears(row(LOCKED.name).locator('.pr.hold', { hasText: 'locked' })), 'the row says "locked"')

const shut = await newBrowser()
await enterPassword(shut, LOCKED)
check(await appears(shut.locator('.error')), 'the right password is refused while the account is locked')

const unlocked = await lift(`unlock ${LOCKED.name}`, `confirm — ${LOCKED.name} can sign in now`)
check(
  unlocked.startsWith(`unlocked — ${LOCKED.name} can sign in now`),
  `the line says who can sign in -- got ${JSON.stringify(unlocked)}`,
)
check((await row(LOCKED.name).locator('.pr.hold').count()) === 0, 'the row no longer says "locked"')

await enterPassword(shut, LOCKED)
// An account with no second factor lands on the door that sets one up.
await enrolFactorAndSignIn(shut, LOCKED.password)
// safe: enrolFactorAndSignIn throws on failure
check(true, 'the unlocked person signs in with the password they already had')

// --- Clean up -------------------------------------------------------------

for (const p of [HELD, LOCKED]) await removePerson(page, p.name)
for (const p of [home, away, third, shut]) await p.context().close()
done()
