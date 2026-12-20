// SPDX-License-Identifier: AGPL-3.0-only
//
// #445: the NAT popup's two modes, driven end to end in a real browser
// against a NAT table genuinely pushed through POST /api/ingest/routeros
// with a real ingest token.
//
// The feature exists to keep two claims apart, and this scenario exists
// because that separation is not visible from either side of the wire.
// The parser's tests can show an event carries a log-prefix; the
// partition's unit tests can show which rules a set of facts rules out.
// Neither can show what the operator is told -- that a *logged*
// translation names its rule and says "logged", that an *unlogged* one
// says "not logged" and offers subtraction instead, and that neither
// rendering ever leaks into the other. A popup that quietly showed the
// could-have list under the logged heading would pass every test in the
// repo and be the exact dishonesty this issue was opened about.
//
// Also covered: hold-while-open (#413's decision, shared here), because
// an anchored popover whose row slides out from under it while you read
// it is only observable by watching it happen.
//
// #644's squared columns moved the *untagged* translation's entry point:
// the NAT cell is gone from the rows, so its trigger now lives in the
// detail sheet each row opens (EventDetailSheet's natlookup) -- same
// store, same two modes, same wording, rendered by the same
// RouterNatLookup the popover embeds. A tagged event keeps its trigger
// in the rule cell, and with it the anchored popover.
//
// Every line and address below is synthetic, using documentation address
// space (RFC 5737 / RFC 1918). Nothing here comes from a real deployment.

import { session, check, done, feedRaw, feedSyslog, unfoldStreamFilter, tokenMint, push, URL_BASE, REQUESTED_WITH } from './live-browser.mjs'

// Every address below is unique to this scenario, checked against the
// other live-*.mjs files rather than picked for looking plausible. They
// all run against one shared instance, so an address two scenarios both
// use is a coupling: this one first used 198.51.100.9, which is the
// port-scan target live-routeros-ingest.mjs waits for a flag on, so a
// failure there could no longer be told apart from the known #450 flag
// race. Keep them unique, and keep the translated addresses outside
// 203.0.113.0-249, which is the synthetic feeder's own source range.
//
// UNLOGGED_SRC also has to be distinctive enough to filter the live view
// down to this scenario's own row on an instance other scenarios have
// already pushed hundreds of events through.
const UNLOGGED_SRC = '192.0.2.145'
const LOGGED_SLUG = 'mv445-nat'
const HOLD_SLUG = 'mv445-hold'

const SOURCE_BOX = 'input[aria-label="Source — name, IP or CIDR"]'
// The row's detail: Atlas II's modal sheet, or, under a theme that asks
// for it (Glass), the side panel beside the table (#1697 13c,
// LineDetail.svelte's `aside`). Both carry the same NAT rows and lookup.
const DETAIL = ':is(.sheet[role="dialog"], aside.line-detail)'
const SHEET_NAT_TRIGGER = `${DETAIL} .natlookup`
const LOGGED_TRIGGER = `button[aria-label="Look up the NAT rule logged as ${LOGGED_SLUG}"]`

const { page, consoleErrors } = await session()

// Which device the events arrive from is discovered, never assumed --
// see live-before-router-lookup.mjs for the incident that lesson came from.
//
// Its id and its configured display name are not the same string here
// (live-env.sh's own devices block: id "live-router", name "Live
// Router"). Everything this popup shows the operator uses the display
// name: both header titles (natTitle) and the two "no table pushed" /
// "table is empty" states in the shared body (RouterNatLookup.svelte).
// #1195 is why -- the popover's header took routerLookupState.device,
// the raw id it was opened with, and the sheet's took the friendly
// name, so one router read two ways; the body printed the id on both
// surfaces. The id is still what the lookup fetches by, and still what
// /api/devices reports, so DEVICE is captured too.
feedSyslog(2, 'mv445-device-probe')
let DEVICE
let DEVICE_NAME
for (let i = 0; i < 40 && !DEVICE; i++) {
  await new Promise((r) => setTimeout(r, 250))
  const res = await page.request.get(`${URL_BASE}/api/devices`)
  if (res.ok()) {
    const d = (await res.json()).devices?.[0]
    DEVICE = d?.id
    DEVICE_NAME = d?.name
  }
}
check(!!DEVICE, `the instance reports the device events arrive from (${DEVICE})`)

const tokenRes = await page.request.post(`${URL_BASE}/api/tokens`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: tokenMint({ name: 'live-nat-popup', kind: 'ingest', device: DEVICE }),
})
check(tokenRes.status() === 201, `an ingest token is issued (${tokenRes.status()})`)
const token = (await tokenRes.json()).value

/** Narrows the live view to one address and opens that row's detail
 * sheet, where the untagged lookup's trigger lives (#644). */
async function openRowSheet(query) {
  // Round 30's click-to-open drawer (#697's `.fbox`) closes on Escape
  // and on any click outside it and its strip -- both of which every
  // sheet/popover close below does -- so the Source field this fills is
  // not reliably mounted by the time a later call gets here. Reopen
  // rather than assume.
  await unfoldStreamFilter(page)
  await page.fill(SOURCE_BOX, query)
  const row = `.grid .row:has-text("${query}")`
  await page.waitForSelector(`${row} .time-btn`, { timeout: 20000 })
  await page.click(`${row} .time-btn`)
  await page.waitForSelector(SHEET_NAT_TRIGGER, { timeout: 5000 })
}

/** Opens the sheet's NAT lookup section and returns the sheet's text.
 *
 * The sheet's mode chip renders with the section itself, before the
 * lookup resolves -- unlike the popover's, which is the resolved signal
 * openPopover waits on -- so this waits for the section body to move
 * past Loading… instead.
 */
async function openSheetLookup() {
  await page.click(SHEET_NAT_TRIGGER)
  await page.waitForFunction(
    (sel) => {
      const t = document.querySelector(`${sel} .natsection`)?.textContent ?? ''
      return t !== '' && !t.includes('Loading…')
    },
    DETAIL,
    { timeout: 15000 },
  )
  return page.textContent(DETAIL)
}

async function closeSheet() {
  await page.keyboard.press('Escape')
  await page.locator(DETAIL).waitFor({ state: 'hidden', timeout: 10000 })
}

/**
 * Opens a popover from `trigger` and returns its text.
 *
 * waitForSelector, not isVisible: isVisible answers about *this instant*
 * and does not wait, so it reports false on a popover that is about to
 * render and turns a passing feature into a failing scenario.
 */
async function openPopover(trigger) {
  // #1727 round 3: under Glass the rule cell's buttons are out of the line until the row is hovered or focused
  // (themes/glass/stream.css), so the row is hovered first, as a pointer would; outside a row this is a no-op.
  const btn = page.locator(trigger).first()
  const row = btn.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " row ")][1]')
  // Rows arriving above can slide the hovered row out from under the pointer, hiding the button again, so hover and
  // click are retried together (a short try each) rather than the click waiting on a row that has moved.
  for (let attempt = 1; ; attempt++) {
    if (await row.count()) await row.hover()
    try {
      await btn.click({ timeout: 3000 })
      break
    } catch (e) {
      if (attempt >= 8) throw e
    }
  }
  // The mode chip renders only once the lookup has resolved, so waiting
  // for it is also how this waits out "Loading…" -- reading the body
  // before then would assert against a popover that has not decided what
  // it is showing yet.
  await page.locator('.popover .chip').waitFor({ state: 'visible', timeout: 15000 })
  return page.textContent('.popover')
}

async function closePopover() {
  await page.keyboard.press('Escape')
  // 'hidden' covers detached too, which is what {#if st.anchor} does.
  await page.locator('.popover').waitFor({ state: 'hidden', timeout: 10000 })
}

// --- The two NAT events -------------------------------------------------
// One tagged with mikroview's N| log-prefix convention, one not. They are
// otherwise ordinary RouterOS NAT lines, annotation and all.

const unloggedLine =
  `firewall,info srcnat: in:bridge1 out:ether1, proto UDP, ` +
  `${UNLOGGED_SRC}:51258->198.51.100.223:53, NAT (203.0.113.251:51258->198.51.100.223:53), len 73`

const loggedLine =
  `firewall,info N|${LOGGED_SLUG}| dstnat: in:ether1 out:(unknown 0), proto TCP (SYN), ` +
  `198.51.100.221:41000->203.0.113.252:8443, NAT 198.51.100.221:41000->(192.0.2.146:8443), len 60`

feedRaw(unloggedLine)
feedRaw(loggedLine)

// --- State 0: nothing pushed yet ---------------------------------------
// Asserted only when it is genuinely true. Scenarios share one instance
// and one device, so an earlier one may already have pushed a NAT table;
// asking the instance is the difference between a real check and one
// that passes or fails on alphabetical filename order.
{
  const before = await (
    await page.request.get(`${URL_BASE}/api/routeros/${encodeURIComponent(DEVICE)}/nat`)
  ).json()
  if (!before.available) {
    await openRowSheet(UNLOGGED_SRC)
    const text = await openSheetLookup()
    check(
      text.includes('No NAT table pushed'),
      'before any push, the lookup says no table has been pushed -- not an empty table',
    )
    await closeSheet()
  }
}

// --- The pushed table ---------------------------------------------------
// Seven rules, chosen so every branch of the partition is exercised by
// the one unlogged event above: two survive, and the other five are ruled
// out for five different, stated reasons. Rule 6 carries the log-prefix
// the tagged event was logged with.

check(
  (await push(token, {
    kind: 'nat-rule',
    page: 1,
    pages: 1,
    routerosVersion: '7.23.3 (stable)',
    records: [
      {
        ordinal: 0,
        comment: 'masquerade LAN out',
        chain: 'srcnat',
        action: 'masquerade',
        outInterface: 'ether1',
        srcAddress: '192.0.2.0/24',
      },
      {
        ordinal: 1,
        comment: 'web to the DMZ host',
        chain: 'dstnat',
        action: 'dst-nat',
        toAddresses: '192.0.2.10',
        toPorts: 8080,
        dstPort: 443,
        protocol: 'tcp',
        inInterface: 'ether1',
      },
      {
        ordinal: 2,
        comment: 'source-nat the tcp uplink',
        chain: 'srcnat',
        action: 'src-nat',
        protocol: 'tcp',
        toAddresses: '198.51.100.2',
      },
      {
        ordinal: 3,
        comment: 'old masquerade, kept but off',
        chain: 'srcnat',
        action: 'masquerade',
        outInterface: 'ether1',
        disabled: true,
      },
      {
        // The unknown-never-excludes case: src-address is an address-list
        // name, which mikroview holds as a separate pushed table and
        // deliberately does not join in here.
        ordinal: 4,
        comment: 'guest hosts by list',
        chain: 'srcnat',
        action: 'src-nat',
        protocol: 'udp',
        srcAddress: 'guest-hosts',
        toAddresses: '198.51.100.3',
      },
      {
        ordinal: 5,
        comment: 'wifi guests out',
        chain: 'srcnat',
        action: 'masquerade',
        outInterface: 'wlan1',
      },
      {
        ordinal: 6,
        comment: 'port forward, logged',
        chain: 'dstnat',
        action: 'dst-nat',
        logPrefix: `N|${LOGGED_SLUG}|`,
        toAddresses: '192.0.2.146',
        toPorts: 8443,
        dstPort: 8443,
        protocol: 'tcp',
        inInterface: 'ether1',
      },
    ],
  })) === 200,
  'a NAT table carrying a log-prefix is accepted through the real ingest endpoint',
)

{
  const table = await (
    await page.request.get(`${URL_BASE}/api/routeros/${encodeURIComponent(DEVICE)}/nat`)
  ).json()
  const logged = table.rules?.find((r) => r.ordinal === 6)
  check(
    logged?.logPrefix === `N|${LOGGED_SLUG}|`,
    `the NAT endpoint serves the pushed log-prefix (${logged?.logPrefix}) -- the join the logged mode resolves through`,
  )
}

// --- Mode 1: not logged, so subtraction ---------------------------------

await openRowSheet(UNLOGGED_SRC)
{
  const text = await openSheetLookup()

  check(
    text.includes(`NAT table — ${DEVICE_NAME}`),
    'the unlogged mode is announced in the header, not left to be inferred',
  )
  check(
    (await page.textContent(`${DETAIL} .natsection .chip`)).trim() === 'not logged',
    'the mode chip reads "not logged" -- text, so it survives any colour scheme',
  )
  check(
    text.includes('This translation was not logged, so no rule can be named'),
    'the first thing in the body states what cannot be known',
  )
  check(
    text.includes('Could have performed it — 2 of 7'),
    'the could-have count is stated against the whole table, never as an answer',
  )
  check(text.includes('Ruled out by this event — 5'), 'the ruled-out half is counted too')

  for (const reason of [
    'ruled out: chain dstnat, event is srcnat',
    'ruled out: protocol tcp ≠ udp',
    'ruled out: disabled',
    'ruled out: out-interface wlan1, event out ether1',
  ]) {
    check(text.includes(reason), `every exclusion shows its work: "${reason}"`)
  }

  check(
    text.includes('src-address=guest-hosts — not evaluable here'),
    'a condition mikroview cannot evaluate keeps its rule and is displayed -- unknown never excludes',
  )
  check(
    text.includes('“Could have” is not “did”'),
    'the footnote refuses the upgrade from could-have to did',
  )
  check(
    text.includes('log=yes log-prefix=') && text.includes('never touches the router'),
    'the footnote prints the command for the operator to run, per the observe-only rule',
  )
  check(
    text.includes('Evaluated against this row’s event.'),
    'the popup names the evidence it was evaluated against',
  )
  check(
    !text.includes('NAT rule —'),
    'the logged rendering never appears in the unlogged mode',
  )

  // The ruled-out entries are de-emphasised, not removed and not hidden:
  // dimming is what lets the operator audit the partition. Asserted as
  // real visibility rather than by counting nodes, because an author
  // `display:` declaration outranks the UA stylesheet's rule for
  // `hidden`, so a "hidden" element can render and a rendered one can be
  // marked hidden.
  const out = page.locator(`${DETAIL} .entry.out`)
  check((await out.count()) === 5, `all five ruled-out rules are still rendered (${await out.count()})`)
  await out.first().waitFor({ state: 'visible', timeout: 5000 })
  // safe: waitFor above throws on timeout
  check(true, 'ruled-out entries stay visible and readable rather than being dropped')

  // The row itself carries no rule decoration: a guess must never sit on
  // the row wearing the clothes of an exact resolution.
  const ruleCell = (await page.textContent('.grid .row .cell.rule')).trim()
  check(
    ruleCell === '—',
    `an unlogged NAT row gets no inline rule decoration (rule cell reads "${ruleCell}")`,
  )
}
await closeSheet()

// --- Mode 2: logged, so the rule is named -------------------------------

// closeSheet() above pressed Escape, which also folds the drawer these
// two fields live in (see openRowSheet's own comment).
await unfoldStreamFilter(page)
await page.fill(SOURCE_BOX, '')
await page.fill('input.rule', LOGGED_SLUG)
await page.waitForSelector(LOGGED_TRIGGER, { timeout: 20000 })
{
  const text = await openPopover(LOGGED_TRIGGER)

  // #1167: the header names the router; the chip below is the one place
  // the mode is said. #1195 closed the split this used to read against:
  // the popover's title took routerLookupState.device, the raw id it was
  // opened with, where the sheet's took the friendly name, so the same
  // router read two ways. Both take routerLookupState.deviceName now, so
  // both checks assert the same string.
  check(text.includes(`NAT rule — ${DEVICE_NAME}`), 'the logged header names the router it read')
  check(
    (await page.textContent('.popover .chip')).trim() === 'logged',
    'the mode chip reads "logged"',
  )
  check(
    text.includes('#6') && text.includes('port forward, logged'),
    'the logged translation resolves to the rule its prefix names, with its RouterOS ordinal',
  )
  check(
    text.includes('go look at rule 6 in RouterOS'),
    'the footnote keeps the RouterOS numbering line',
  )
  check(
    !text.includes('Could have performed it') && !text.includes('ruled out:'),
    'the subtraction rendering never appears in the logged mode -- the two never share a rendering',
  )
}
await closePopover()

// --- Hold while open ----------------------------------------------------
// Newest-at-top pushes rows down as events arrive, so a popover anchored
// to a row it is about would slide away from under itself.

// closePopover() above pressed Escape, folding the drawer again.
await unfoldStreamFilter(page)
await page.fill('input.rule', '')
await page.fill(SOURCE_BOX, '')
// The hold belongs to the anchored popover (#413) -- the sheet is modal
// and takes no hold -- and since #644 removed the untagged row trigger,
// the tagged row's rule-cell trigger is the popover's entry point here.
feedRaw(loggedLine)
await page.waitForSelector(LOGGED_TRIGGER, { timeout: 20000 })
await openPopover(LOGGED_TRIGGER)

feedSyslog(30, HOLD_SLUG)
// Genuine negative assertion: proving the held rows never arrive while
// the popup is open has no observable end-state to wait on -- only that
// nothing showed up within a window long enough for ingest to have
// delivered them if the hold were not in effect.
await page.waitForTimeout(4000)
const heldRows = await page.locator(`.grid .row:has-text("${HOLD_SLUG}")`).count()
check(heldRows === 0, `the stream holds while the popup is open (${heldRows} new rows appeared)`)

await closePopover()
await page.locator(`.grid .row:has-text("${HOLD_SLUG}")`).first().waitFor({
  state: 'visible',
  timeout: 20000,
})
// safe: waitFor above throws on timeout
check(true, 'closing the popup releases the hold and the held events appear')

check(consoleErrors.length === 0, `no console errors (${consoleErrors.join('; ')})`)

done()
