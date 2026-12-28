// SPDX-License-Identifier: AGPL-3.0-only
//
// #1839: one campaign row made the whole flags table as wide as 1578px in a
// 1222px pane. The decision on the issue: up to 1300px a campaign works like
// every other row there (#1150) -- its verdict buttons leave the row for the
// line that opens beneath it -- and from 1301px nothing changes but that its
// evidence wraps. Checks 1 to 8 of that decision, in its order, against a
// campaign of the real detectors' flags from one LAN source.

import {
  session,
  check,
  done,
  feedPortScan,
  feedInternalRecon,
  waitForFlag,
  openFlags,
  goTo,
  launchBrowser,
  enrolFactorAndSignIn,
  adminPassword,
  URL_BASE,
  REQUESTED_WITH,
  DESKTOP_VIEWPORT,
} from './live-browser.mjs'

// A LAN source (internal_recon fires only for one), unused by any other scenario.
const SRC = '198.51.100.164'
const { page, consoleErrors } = await session({ viewport: DESKTOP_VIEWPORT })

feedPortScan(20, SRC)
feedInternalRecon(12, SRC, 445)
const raised = await waitForFlag(page, SRC)
check(raised.ok, raised.message)

async function flagsFor(ip) {
  const res = await page.request.get(`${URL_BASE}/api/flags`)
  const body = await res.json()
  return (body.flags ?? []).filter((f) => (f.target === ip || f.target.startsWith(`${ip} `)) && !f.cleared)
}
let n = 0
for (const deadline = Date.now() + 20000; Date.now() < deadline; ) {
  n = (await flagsFor(SRC)).length
  if (n >= 2) break
  await page.waitForTimeout(250)
}
check(n >= 2, `the detectors raised at least two flags on ${SRC} (got ${n})`)

const NAME = () => `Call all ${n} flags in this campaign`

// The fit of the table in its pane, and any cell whose text runs past it.
const fit = (pg) =>
  pg.locator('table.ftable').first().evaluate((t) => {
    const pane = t.closest('.flags') ?? t.parentElement
    const cut = [...t.querySelectorAll('th, td')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => `${c.className || c.tagName}: ${c.scrollWidth} in ${c.clientWidth}`)
    return { table: Math.round(t.getBoundingClientRect().width), pane: pane.clientWidth, scroll: pane.scrollWidth, cut }
  })
async function checkFit(pg, width, state) {
  await pg.waitForTimeout(250)
  const f = await fit(pg)
  check(f.table <= f.pane && f.scroll <= f.pane, `${width}px, ${state}: the table is no wider than its pane (table ${f.table}, pane ${f.pane}, scrolls to ${f.scroll})`)
  check(f.cut.length === 0, `${width}px, ${state}: no cell cuts its text off -- got ${JSON.stringify(f.cut)}`)
}
const focused = (pg) => pg.evaluate(() => `${document.activeElement?.tagName}|${document.activeElement?.className}|${document.activeElement?.textContent?.trim()}|${document.activeElement?.closest('tr')?.className}`)
const addressX = async (camp) => Math.round((await camp.locator('td.k').boundingBox()).x - (await camp.locator('td.fmark').boundingBox()).x)

async function drive(pg, camp, width, narrow) {
  const rules = pg.locator('tr.crule')
  const group = pg.getByRole('group', { name: NAME() })
  const cell = camp.locator('td.vc')
  const caret = camp.locator('button.openc')

  // --- closed
  await checkFit(pg, width, 'closed')
  if (narrow) {
    // 2: the last cell holds one caret, and no verdict buttons or stamp
    check((await cell.locator('button').count()) === 1 && (await caret.count()) === 1, `${width}px: the campaign row's last cell holds one caret`)
    check((await cell.locator('.vrow, .stamp').count()) === 0, `${width}px: and no verdict buttons or stamp`)
    // 3: closed and not called, no line beneath
    check((await rules.count()) === 0, `${width}px: closed and not called, no line beneath`)
  } else {
    // 7: in the row, no group beneath
    check((await cell.locator('.vrow button').count()) === 3, `${width}px: the buttons are in the row`)
  }

  // --- opened
  const whereClosed = await addressX(camp)
  await caret.click()
  await pg.locator('tr.frow.mem').first().waitFor({ timeout: 5000 })
  await checkFit(pg, width, 'opened')
  if (width >= 900) {
    // 6: the address column stays where it was
    check((await addressX(camp)) === whereClosed, `${width}px: the address column stays in place when the campaign opens (${whereClosed}px)`)
  }
  if (narrow) {
    check((await rules.count()) === 1, `${width}px: opened, one line beneath`)
    check((await group.count()) === 1, `${width}px: with one group named "${NAME()}"`)
    check((await group.getByRole('button').count()) === 3, `${width}px: holding three buttons`)
    // 4: tab order caret -> expected -> the other two -> the first flag
    await caret.focus()
    await pg.keyboard.press('Tab')
    check(/expected/.test(await focused(pg)), `${width}px: Tab from the caret reaches "expected" (got ${await focused(pg)})`)
    await pg.keyboard.press('Tab')
    await pg.keyboard.press('Tab')
    const third = await focused(pg)
    check(/investigate/.test(third), `${width}px: then the other two buttons (got ${third})`)
    await pg.keyboard.press('Tab')
    check(/\bmem\b/.test(await focused(pg)), `${width}px: then the first flag (got ${await focused(pg)})`)

    // 5: checked calls every flag and closes it; stamp, "all N" and undo; focus on undo
    if ((await group.count()) === 0) {
      check(false, `${width}px: there is a group to call from, so "checked" can be called and undone`)
    } else {
    await group.getByRole('button', { name: /checked/ }).click()
    await pg.locator('tr.frow.mem').first().waitFor({ state: 'detached', timeout: 5000 })
    await checkFit(pg, width, 'called then closed')
    const line = rules.first()
    check((await rules.count()) === 1 && (await line.locator('.stamp').count()) === 1, `${width}px: called, the line stays with the stamp`)
    check(((await line.textContent()) ?? '').includes(`all ${n}`), `${width}px: and says "all ${n}"`)
    check((await group.count()) === 0, `${width}px: the buttons are gone`)
    check(/undo/.test(await focused(pg)), `${width}px: focus is on undo (got ${await focused(pg)})`)
    await line.getByRole('button', { name: 'undo' }).click()
    await rules.first().waitFor({ state: 'detached', timeout: 5000 })
    check((await flagsFor(SRC)).length === n, `${width}px: undo restores all ${n} flags`)
    check(/openc/.test(await focused(pg)) && /camp/.test(await focused(pg)), `${width}px: focus is back on the caret (got ${await focused(pg)})`)
    }
  } else {
    check((await group.count()) === 0, `${width}px: opened, no group beneath`)
    await caret.click()
    await pg.locator('tr.frow.mem').first().waitFor({ state: 'detached', timeout: 5000 })
    // the same, called from the row, then closed
    await cell.locator('.vrow button.checked').click()
    await pg.locator('tr.frow.camp .vdone').waitFor({ timeout: 5000 })
    await checkFit(pg, width, 'called then closed')
    await cell.locator('button:has-text("undo")').click()
    await cell.locator('.vrow').waitFor({ timeout: 5000 })
  }
  // closed again for the next width
  if ((await pg.locator('tr.frow.mem').count()) > 0) await caret.click()
}

await openFlags(page)
const camp = page.locator('tr.frow.camp', { hasText: SRC })
await camp.waitFor({ timeout: 15000 })

for (const width of [760, 900, 1000, 1280, 1299, 1300, 1301, 1600]) {
  await page.setViewportSize({ width, height: 900 })
  await page.waitForTimeout(300)
  await drive(page, camp, width, width <= 1300)
}

// 8: someone who cannot edit sees no buttons at any width
const VIEWER = 'live-viewer-campaign'
const VIEWER_PASS = 'live-viewer-campaign-password'
const made = await page.request.post(`${URL_BASE}/api/auth/users`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: { username: VIEWER, password: VIEWER_PASS, role: 'viewer' },
})
check(made.status() === 201, `a viewer account is created (${made.status()})`)
const browser = await launchBrowser()
const vpage = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage()
await vpage.goto(URL_BASE, { waitUntil: 'networkidle' })
await vpage.fill('input[autocomplete="username"]', VIEWER)
await vpage.fill('input[autocomplete="current-password"]', VIEWER_PASS)
await vpage.click('button[type="submit"]')
await enrolFactorAndSignIn(vpage, VIEWER_PASS)
await vpage.setViewportSize({ width: 760, height: 900 })
await goTo(vpage, 'Flags')
const vcamp = vpage.locator('tr.frow.camp', { hasText: SRC })
await vcamp.waitFor({ timeout: 15000 })
for (const width of [760, 900, 1300, 1301, 1600]) {
  await vpage.setViewportSize({ width, height: 900 })
  await vpage.waitForTimeout(250)
  await vcamp.locator('button.openc').click()
  await vpage.locator('tr.frow.mem').first().waitFor({ timeout: 5000 })
  const buttons = await vpage.locator('.vrow, tr.crule [role="group"], button.v').count()
  check(buttons === 0, `a viewer at ${width}px, opened: no verdict buttons anywhere (got ${buttons})`)
  await vcamp.locator('button.openc').click()
  await vpage.locator('tr.frow.mem').first().waitFor({ state: 'detached', timeout: 5000 })
}
await browser.close()

const users = await (await page.request.get(`${URL_BASE}/api/auth/users`)).json()
const account = (Array.isArray(users) ? users : []).find((u) => u.username === VIEWER)
if (account) {
  const del = await page.request.delete(`${URL_BASE}/api/auth/users/${encodeURIComponent(account.id)}`, {
    headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
    data: { password: adminPassword },
  })
  check(del.status() === 200 || del.status() === 204, `the viewer account is removed again (${del.status()})`)
}

check(consoleErrors.length === 0, `no console errors -- got ${JSON.stringify(consoleErrors)}`)
done()
