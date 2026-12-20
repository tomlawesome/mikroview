// SPDX-License-Identifier: AGPL-3.0-only
//
// Named live-before-* because the name carries a precondition the glob
// runner cannot: this scenario asserts what the app says BEFORE anything
// has been pushed, and the suite shares one instance in filename order.
// Any scenario that pushes a rule or address table and runs earlier makes
// the state under test unreachable -- which is what the city scenarios
// did until this rename (#897).
//
// Issue #186 step 4's UI: the rule lookup button on event rows, backed
// by a table genuinely pushed through POST /api/ingest/routeros with a
// real ingest token -- not seeded into the store directly. Covers the
// three honest popover states in order: no table pushed yet, a pushed
// table with no matching prefix, and a shared prefix resolving to
// several rules. Also the naming half: a DNS static entry pushed by the
// "router" names that address in the event rows, since RouterOS-pushed
// names win at ingest time.

import { session, check, done, feedSyslog as syslog, tokenMint, push, URL_BASE, REQUESTED_WITH } from './live-browser.mjs'

const { page } = await session()

// The ingest token must be scoped to exactly the device the event rows
// carry, or the pushed tables attach to a different device and every
// lookup below reports "nothing pushed".
//
// Discovered, not assumed. This was hardcoded to 127.0.0.1, which is
// what the syslog feeder's source address happens to be under
// live-env.sh -- and is not what it is inside a container, where lines
// arrive from the Docker gateway. Both #186's table lookups and the
// per-device host-name scoping added in #289 key on this, so a scenario
// that guesses it wrong fails in a way that looks like a product defect.
// Asking the running instance which device it saw is correct everywhere.
syslog(2, 'device-probe')
let DEVICE
for (let i = 0; i < 40 && !DEVICE; i++) {
  await new Promise((r) => setTimeout(r, 250))
  const res = await page.request.get(`${URL_BASE}/api/devices`)
  if (res.ok()) DEVICE = (await res.json()).devices?.[0]?.id
}
check(!!DEVICE, `the instance reports the device events arrive from (${DEVICE})`)

const tokenRes = await page.request.post(`${URL_BASE}/api/tokens`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: tokenMint({ name: 'live-router-lookup', kind: 'ingest', device: DEVICE }),
})
check(tokenRes.status() === 201, `an ingest token is issued (${tokenRes.status()})`)
const token = (await tokenRes.json()).value

// The rule cell's router button, on the first row that has one. A person
// points at the row first: under Glass the cell's buttons are out of the
// line until the row is hovered or holds focus (#1727 round 3,
// themes/glass/stream.css), so a click aimed straight at one lands on the
// rule's name. Under Atlas II the hover changes nothing the click needs.
// Rows arriving above can slide the hovered row out from under the pointer, hiding the button again, so hover and
// click are retried together (a short try each), as live-nat-popup.mjs does, rather than the click waiting on a row
// that has moved.
async function clickRowButton(sel) {
  const btn = page.locator(sel).first()
  const row = btn.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " row ")][1]')
  for (let attempt = 1; ; attempt++) {
    await row.hover()
    try {
      await btn.click({ timeout: 3000 })
      return
    } catch (e) {
      if (attempt >= 8) throw e
    }
  }
}

// The popover's text once the lookup has resolved: it opens on "Loading…" and decides what it shows when the
// table arrives, so reading it before then asserts against a popover that has not answered yet.
async function popoverText() {
  await page.waitForSelector('.popover', { timeout: 5000 })
  await page.waitForFunction(() => !document.querySelector('.popover')?.textContent.includes('Loading…'), null, { timeout: 15000 })
  return page.textContent('.popover')
}

// --- State 1: events exist, nothing pushed yet ---------------------------

syslog(3, 'live-lookup-rule')

// The live view is the default view -- rows appear as the events land.
await page.waitForSelector('.cell.rule .investigate', { timeout: 15000 })

await clickRowButton('.cell.rule .investigate')
check(
  (await popoverText()).includes('No rule table pushed'),
  'before any push, the popover says no table has been pushed -- not an empty table',
)
await page.keyboard.press('Escape')
check(!(await page.isVisible('.popover')), 'Escape closes the popover')

// --- Push the tables and a DNS name through the real endpoint ------------

check(
  (await push(token, {
    kind: 'filter-rule',
    page: 1,
    pages: 1,
    // routerosVersion rides the envelope, not a record (#408 carrying
    // #436's derived version source), and connection-state arrives as
    // the array RouterOS actually sends.
    routerosVersion: '7.23.3 (stable)',
    records: [
      { ordinal: 2, comment: 'Drop the scanners', chain: 'input', action: 'drop', srcAddressList: 'scanners', logPrefix: 'D|live-lookup-rule|', connectionState: ['new'], inInterface: 'ether1' },
      { ordinal: 5, comment: 'Belt and braces drop', chain: 'forward', action: 'drop', srcAddressList: '', logPrefix: 'D|live-lookup-rule|' },
      { ordinal: 0, comment: 'Unrelated allow', chain: 'forward', action: 'accept', srcAddressList: 'lan', logPrefix: '', connectionState: ['established', 'related'] },
    ],
  })) === 200,
  'the filter-rule table is accepted through the real ingest endpoint',
)

// The #408 schema rework, end to end rather than in a decode test: the
// NAT table's full anatomy (#445's prerequisite) and a WireGuard peer
// whose allowed-address is the array RouterOS sends -- the exact shape a
// live deployment's push was refused for (#443).
check(
  (await push(token, {
    kind: 'nat-rule',
    page: 1,
    pages: 1,
    routerosVersion: '7.23.3 (stable)',
    records: [
      {
        ordinal: 0,
        comment: 'web to the DMZ host',
        chain: 'dstnat',
        action: 'dst-nat',
        toAddresses: '192.0.2.10',
        toPorts: 8080,
        dstPort: 443,
        protocol: 'tcp',
        inInterface: 'ether1',
        outInterface: '',
        srcAddress: '',
        dstAddress: '198.51.100.4',
        disabled: false,
        dynamic: false,
      },
      { ordinal: 1, comment: 'masquerade out', chain: 'srcnat', action: 'masquerade', outInterface: 'ether1', srcAddress: '192.0.2.0/24' },
    ],
  })) === 200,
  'a NAT table with the full rule anatomy is accepted',
)
check(
  (await push(token, {
    kind: 'wireguard-peer',
    page: 1,
    pages: 1,
    records: [
      {
        publicKey: 'c3ludGhldGljLXB1YmxpYy1rZXktb25l',
        allowedAddress: ['192.0.2.0/24', '198.51.100.0/24'],
        endpointAddress: '203.0.113.5:51820',
        comment: 'branch office',
      },
    ],
  })) === 200,
  'a wireguard-peer table with an array allowed-address is accepted (#443)',
)

{
  const natTable = await (await page.request.get(`${URL_BASE}/api/routeros/${encodeURIComponent(DEVICE)}/nat`)).json()
  const first = natTable.rules?.[0]
  check(
    first?.toAddresses === '192.0.2.10' && first?.toPorts === '8080' && first?.dstPort === '443' && first?.protocol === 'tcp',
    'the NAT table endpoint serves the pushed anatomy, single ports and all',
  )
}
check(
  (await push(token, {
    kind: 'dns-static',
    page: 1,
    pages: 1,
    records: [{ name: 'camera.lan', address: '203.0.113.2' }],
  })) === 200,
  'a DNS static entry is accepted',
)

// --- State 2: a label no pushed rule carries -----------------------------
// Distinct events whose label matches nothing in the pushed table --
// targeted via the button's own accessible title, so it can't
// accidentally hit a matching row's button.

syslog(2, 'unmatched-rule')
await page.waitForSelector('button[title="Look up rule for prefix unmatched-rule"]', { timeout: 15000 })
await clickRowButton('button[title="Look up rule for prefix unmatched-rule"]')
{
  const text = await popoverText()
  check(
    text.includes('No rule in the pushed table'),
    `a label with no matching prefix reports exactly that, with the table size, not "no data" -- got ${JSON.stringify(text.slice(0, 200))}`,
  )
}
await page.keyboard.press('Escape')

// --- State 3: fresh events whose label two pushed rules carry ------------
// Also the naming assertion: 203.0.113.2 (src of the 3rd event, i%250=2)
// was just named camera.lan by the pushed DNS entry, and names resolve at
// ingest time -- so these NEW events must show the router-pushed name.

syslog(5, 'live-lookup-rule')
await page.waitForSelector('.addr-btn:has-text("camera.lan")', { timeout: 15000 })
// safe: waitForSelector above throws on timeout
check(true, 'a router-pushed DNS name labels the address in new event rows (RouterOS wins)')

await clickRowButton('button[title="Look up rule for prefix live-lookup-rule"]')
await page.waitForSelector('.popover .entry', { timeout: 5000 })
{
  const text = await page.textContent('.popover')
  check(text.includes('#2') && text.includes('Drop the scanners'), 'the matching rule shows its RouterOS ordinal and comment')
  check(text.includes('#5') && text.includes('Belt and braces drop'), 'a shared prefix honestly shows every matching rule')
  check(!text.includes('Unrelated allow'), 'rules with other prefixes stay out of the match')
  check(text.includes('src-address-list: scanners'), 'the src-address-list detail is shown when set')
}
await page.keyboard.press('Escape')

done()
