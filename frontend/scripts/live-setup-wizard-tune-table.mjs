// SPDX-License-Identifier: AGPL-3.0-only
//
// #1595: on the wizard's Tag firewall rules step, a long proposal must not
// collapse the rules table. jsdom cannot lay anything out, so this drives
// the real bundled UI in a real browser.
//
// Only two reads are shaped, as the sibling wizard scenarios do: the
// setup status (the live router is shown as having pushed a rule table, so
// the walk reaches the tune step), and the router's rule table (40 rules
// that log nothing, enough to overflow the wizard body). Everything else is
// the real server.
//
// Done when (#1595): with enough rules proposed to overflow the body, every
// row of the table is visible -- the table's height is not clipped -- and
// it is the body that scrolls.

import { session, check, done, goTo, feedSyslog } from './live-browser.mjs'

const URL_BASE = process.env.MV_URL
const RULES = 40

const rules = Array.from({ length: RULES }, (_, i) => ({
  ordinal: i,
  chain: i % 2 ? 'input' : 'forward',
  action: 'drop',
  comment: `tune table rule ${i}`,
  inInterface: `ether${(i % 5) + 1}`,
  srcAddressList: '',
  logPrefix: '',
  log: false,
}))
const prefixes = Object.fromEntries(rules.map((r) => [String(r.ordinal), `D|tune-table-${r.ordinal}|`]))

const { page, consoleErrors } = await session({
  dismissSetup: false,
  mocksApi: true,
  routes: [
    [
      '**/api/setup/status*',
      async (route) => {
        const res = await route.fetch()
        const body = await res.json()
        body.devices = (body.devices ?? []).map((d) => ({
          ...d,
          pushedKinds: { ...(d.pushedKinds ?? {}), 'filter-rule': '2026-09-27T14:03:31Z' },
        }))
        await route.fulfill({ response: res, body: JSON.stringify(body) })
      },
    ],
    [
      '**/api/routeros/*/rules',
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ available: true, updatedAt: '2026-09-27T14:03:31Z', rules, prefixes, renames: [] }),
        })
      },
    ],
  ],
})

// The reopened ledger lands on Paste once or later on an instance that has
// already heard from its router (live-journey.mjs's reachFinish does the same).
feedSyslog(1, 'live-wizard-tune-table')
await page.request.get(`${URL_BASE}/ca.crt`)

await goTo(page, 'Run setup…')
const wizard = page.locator('.page.wiz')
await wizard.waitFor({ state: 'visible' })
const foot = wizard.locator('.foot')
const heading = wizard.locator('.body h3')
if (!(await wizard.locator('.body .rules').count())) {
  await foot.locator('button.primary:text-is("Next")').click()
}
await wizard.locator('.body .rules label:not(.h)').first().waitFor({ state: 'visible', timeout: 15000 })

check((await wizard.locator('.body .rules label:not(.h)').count()) === RULES, `the step proposes all ${RULES} rules`)

const m = await page.evaluate(() => {
  const body = document.querySelector('.wiz .body')
  const table = document.querySelector('.wiz .body .rules')
  const kids = Array.from(table.children)
  const t = table.getBoundingClientRect()
  const last = kids[kids.length - 1].getBoundingClientRect()
  return {
    bodyClient: body.clientHeight,
    bodyScroll: body.scrollHeight,
    tableClient: table.clientHeight,
    sumRows: kids.reduce((s, k) => s + k.getBoundingClientRect().height, 0),
    lastBottom: last.bottom,
    tableBottom: t.bottom,
    minRow: Math.min(...kids.map((k) => k.getBoundingClientRect().height)),
  }
})

check(m.bodyScroll > m.bodyClient, `the proposal overflows the wizard body, so the body must scroll (${m.bodyScroll} > ${m.bodyClient})`)
check(m.minRow > 8, `no row is squeezed to a sliver (shortest ${m.minRow}px)`)
check(m.tableClient >= m.sumRows - 1, `the rules table keeps the height of all its rows (${m.tableClient}px of ${m.sumRows}px)`)
check(m.lastBottom <= m.tableBottom + 1, `the last row lies inside the table (${m.lastBottom} <= ${m.tableBottom})`)

check(consoleErrors.length === 0, `no console errors (${consoleErrors.join('; ')})`)
done()
