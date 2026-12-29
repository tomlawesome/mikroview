// SPDX-License-Identifier: AGPL-3.0-only
//
// #699, the topography's layout against the ratified round-30 drawing.
// Every check here is a geometry measurement of the real, built map at
// three viewport widths -- not a class-name check, because every fault
// this covers was invisible from the markup and only showed up as boxes
// overlapping boxes in a browser.
//
// Five lanes, deliberately: the old laneX() spread N lanes between two
// fixed x values, so four cards fitted and five overlapped by 8.25 map
// units. Long host names, deliberately too: the reproduction on #699 saw
// hosts render as bare IPs, which understated how far the row overran.

import { leg, session, check, done, feedRaw, feedPortScan, waitForFlag, tokenMint, api, push, URL_BASE, waitForSettle, REQUESTED_WITH, dockOut, clickPlace } from './live-browser.mjs'

const { page, consoleErrors } = await session()

let DEVICE
for (let i = 0; i < 40 && !DEVICE; i++) {
  await new Promise((r) => setTimeout(r, 250))
  const res = await page.request.get(`${URL_BASE}/api/devices`)
  if (res.ok()) DEVICE = (await res.json()).devices?.[0]?.id
}
check(!!DEVICE, `the instance reports the device events arrive from (${DEVICE})`)

const tokenRes = await page.request.post(`${URL_BASE}/api/tokens`, {
  headers: { 'Content-Type': 'application/json', ...REQUESTED_WITH },
  data: tokenMint({ name: 'live-topo-layout', kind: 'ingest', device: DEVICE }),
})
const token = (await tokenRes.json()).value

const LANES = [
  { iface: 'bridge-lan', cidr: '10.0.10.1/24', comment: 'LAN' },
  { iface: 'bridge-srv', cidr: '10.0.40.1/24', comment: 'Servers' },
  { iface: 'bridge-iot', cidr: '10.0.20.1/24', comment: 'IoT' },
  { iface: 'bridge-guest', cidr: '10.0.30.1/24', comment: 'Guest' },
  { iface: 'bridge-lab', cidr: '10.0.50.1/24', comment: 'Lab' },
]

check(
  (await push(token, {
    kind: 'ip-address',
    page: 1,
    pages: 1,
    routerosVersion: '7.23.3 (stable)',
    records: LANES.map((l) => ({
      address: l.cidr,
      network: l.cidr.replace(/\.1\/24$/, '.0'),
      interface: l.iface,
      comment: l.comment,
    })),
  })) === 200,
  'five lane ranges are pushed',
)

// Real host names, the length a real deployment carries -- the DHCP
// lease table is where the map reads them from.
const HOSTS = {
  'bridge-lan': ['alex-desktop-workstation', 'anna-macbook-pro-16', 'living-room-appletv'],
  'bridge-srv': ['nas-primary-storage', 'pihole-resolver-01', 'unifi-controller'],
  'bridge-iot': ['cam-porch-doorbell', 'hue-bridge-upstairs', 'thermostat-hallway'],
  'bridge-guest': ['guest-e8b2-laptop', 'guest-phone-visitor'],
  'bridge-lab': ['lab-proxmox-node-01', 'lab-testbench-pi4'],
}

const leases = []
LANES.forEach((l, li) => {
  HOSTS[l.iface].forEach((name, hi) => {
    leases.push({
      address: l.cidr.replace(/\.1\/24$/, `.${20 + hi}`),
      mac: `aa:bb:cc:0${li}:0${hi}:01`,
      hostname: name,
    })
  })
})
check((await push(token, { kind: 'dhcp-lease', page: 1, pages: 1, records: leases })) === 200, 'the lease table names the hosts')

// A rule table too: without one the coverage material stays in its
// waiting-for-data state and no boundary is ever drawn dark, so the
// labels this scenario measures for collisions would never be there to
// collide. Guest is deliberately left with no outbound log rule, so one
// lane really is dark.
// Guest alone is unlogged here #1812's check below adds rules for unused pairs, and puts this table back.
const ruleTable = (unlogged, unexercised = []) => ({
  kind: 'filter-rule',
  page: 1,
  pages: 1,
  routerosVersion: '7.23.3 (stable)',
  records: [
    ...LANES.flatMap((l, i) => [
      {
        ordinal: i * 2,
        comment: `${l.comment} out to the web`,
        chain: 'forward',
        action: 'accept',
        srcAddressList: '',
        logPrefix: unlogged.includes(l.iface) ? '' : `A|topo-layout|`,
        log: !unlogged.includes(l.iface),
        inInterface: l.iface,
        outInterface: 'ether1',
        dstPort: 443,
        protocol: 'tcp',
      },
      {
        ordinal: i * 2 + 1,
        comment: 'nothing unsolicited comes in',
        chain: 'forward',
        action: 'drop',
        srcAddressList: '',
        logPrefix: `D|topo-layout-drop|`,
        log: true,
        inInterface: 'ether1',
        outInterface: l.iface,
      },
    ]),
    // rules for pairs nothing has crossed yet: each draws a "never exercised" badge on its own line
    ...unexercised.map(([from, to], i) => ({
      ordinal: 20 + i,
      comment: `${from} to ${to}`,
      chain: 'forward',
      action: 'accept',
      srcAddressList: '',
      logPrefix: 'A|topo-layout-idle|',
      log: true,
      inInterface: from,
      outInterface: to,
      dstPort: 22,
      protocol: 'tcp',
    })),
  ],
})
check((await push(token, ruleTable(['bridge-guest']))) === 200, 'the filter-rule table is pushed')

// Traffic on every lane, both ways past the waist, so each card has a
// count and the reality overlay has pairs to draw.
for (const l of LANES) {
  const net = l.cidr.replace(/\.1\/24$/, '')
  for (let i = 0; i < 4; i++) {
    feedRaw(
      `firewall,info A|topo-layout| forward: in:${l.iface} out:ether1, connection-state:new, proto TCP (SYN), ${net}.${20 + (i % 3)}:5${100 + i}->203.0.113.9:443, len 60`,
    )
    feedRaw(
      `firewall,info D|topo-layout-drop| forward: in:ether1 out:${l.iface}, connection-state:new, proto TCP (SYN), 198.51.100.${30 + i}:44${i}->${net}.${20 + (i % 3)}:445, len 60`,
    )
  }
}

// Flags on two lanes and one from the internet side, so the aggregate
// bars -- lane and island -- have something real to carry.
feedPortScan(20, '10.0.20.20')
feedPortScan(20, '10.0.10.21')
feedPortScan(20, '203.0.113.77')

const watchLan = await api(page.request, 'POST', '/api/definitions', {
  name: 'live layout watch lan',
  intent: 'expectation',
  kind: 'declarative',
  expectation: { source: { ip: '10.0.10.20' }, ports: [22] },
})
const watchWan = await api(page.request, 'POST', '/api/definitions', {
  name: 'live layout watch wan',
  intent: 'expectation',
  kind: 'declarative',
  expectation: { source: { ip: '203.0.113.9' }, ports: [443] },
})
check(watchLan.status === 201 && watchWan.status === 201, `both watches are created (${watchLan.status}, ${watchWan.status})`)
const watchIds = [watchLan.body?.id, watchWan.body?.id]

// The aggregate bars read live async detection, not just the feed calls
// returning -- wait for each raised flag to actually reach the server
// (#354's pattern) before the loop below starts reading the map.
for (const ip of ['10.0.20.20', '10.0.10.21', '203.0.113.77']) {
  const flagWait = await waitForFlag(page, ip)
  check(flagWait.ok, flagWait.message)
}

const OUT = process.env.TOPO_SHOTS || '/tmp/topo699'
const WIDTHS = [1280, 1600, 1920]

// Geometry is read in the browser: getBoundingClientRect on the real
// laid-out SVG, which is the only thing that knows what the viewBox and
// preserveAspectRatio actually produced at this width.
const measure = () =>
  page.evaluate(() => {
    const card = document.querySelector('.card[data-card="topography"]')
    const box = (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }
    }
    const svg = card.querySelector('.stage svg')
    return {
      stage: box(svg),
      cards: [...card.querySelectorAll('.zone .isl')].map(box),
      hosts: [...card.querySelectorAll('.zone .n-hosts')].map(box),
      bars: [...card.querySelectorAll('.zone .hb')].map(box),
      badges: [...card.querySelectorAll('.edge-badge')].map(box),
      plates: [...card.querySelectorAll('.edge-plate')].map(box),
      dials: card.querySelector('.dials') ? box(card.querySelector('.dials')) : null,
      dialSvg: card.querySelector('.dial svg') ? box(card.querySelector('.dial svg')) : null,
      texts: [...card.querySelectorAll('.stage svg text')].map((t) => t.textContent.trim()),
      internetBars: [...card.querySelectorAll('.stage svg > g > g.passive .hb')].map(box),
      islands: [...card.querySelectorAll('.stage svg > g > g.passive .isl')].map(box),
      svgLabel: svg.getAttribute('aria-label'),
    }
  })

for (const width of WIDTHS) {
  await page.setViewportSize({ width, height: 900 })
  // Only the first width needs the reload: that one is picking up the
  // estate, leases, rules and flags just pushed above (zonesState etc.
  // only fetch on load), and the map's own geometry is read fresh with
  // getBoundingClientRect() on every measurement, so a later width can
  // just resize the already-loaded page rather than reload it.
  if (width === WIDTHS[0]) {
    await page.reload()
    await dockOut(page)
    await clickPlace(page, 'Topography')
  }
  // #869: off the city default and onto zones before waiting on anything
  // the 2D map draws -- see the coverage scenario for the full note.
  await page.waitForSelector('.card[data-card="topography"] .altitude input[type="range"]', { timeout: 15000 })
  await page.locator('.card[data-card="topography"] .altitude input[type="range"]').fill('2')
  await page.waitForSelector('.card[data-card="topography"] .zone .isl', { timeout: 15000 })
  await waitForSettle(page, '.card[data-card="topography"] .zone .isl')
  const m = await measure()
  const at = `at ${width} wide`

  check(m.cards.length === 5, `${at}: five lane cards are drawn (${m.cards.length})`)

  // 1. no two cards overlap.
  const sorted = [...m.cards].sort((a, b) => a.x - b.x)
  let worst = Infinity
  for (let i = 1; i < sorted.length; i++) worst = Math.min(worst, sorted[i].x - sorted[i - 1].right)
  check(worst >= 0, `${at}: no two zone cards overlap (tightest gap ${worst.toFixed(1)}px)`)

  // 1b. and the row stays on the stage.
  const off = sorted.length ? Math.max(m.stage.x - sorted[0].x, sorted[sorted.length - 1].right - m.stage.right) : 0
  check(off <= 0.5, `${at}: the lane row stays inside the stage (worst overhang ${off.toFixed(1)}px)`)

  // 2 & 3. the two captions round 30 draws nowhere.
  check(!m.texts.some((t) => /pairs? not drawn/.test(t)), `${at}: no "pairs not drawn" caption on the map`)
  check(!m.texts.some((t) => /^unjudged — push the rule table/.test(t)), `${at}: no "unjudged — push the rule table" line`)
  check(typeof m.svgLabel === 'string' && m.svgLabel.startsWith('The network map'), `${at}: the map still names itself`)

  // 4. the host row is inside its own card.
  let hostOver = 0
  for (const h of m.hosts) {
    const own = m.cards.find((c) => h.x >= c.x - 2 && h.x <= c.right + 2)
    if (own) hostOver = Math.max(hostOver, h.right - own.right)
  }
  check(hostOver <= 0.5, `${at}: no host row overruns its card (worst ${hostOver.toFixed(1)}px)`)

  // 7. the aggregate bar is flush with its card.
  let barGap = 0
  for (const c of m.cards) {
    const own = m.bars.filter((b) => b.x >= c.x - 2 && b.right <= c.right + 2)
    if (own.length === 0) continue
    const l = Math.min(...own.map((b) => b.x))
    const r = Math.max(...own.map((b) => b.right))
    barGap = Math.max(barGap, Math.abs(l - c.x), Math.abs(r - c.right))
  }
  check(barGap <= 1.5, `${at}: the aggregate bar is flush with its card (worst inset ${barGap.toFixed(1)}px)`)

  // 8. every edge label sits on a plate.
  let unplated = 0
  for (const b of m.badges) {
    const on = m.plates.some((p) => p.x <= b.x + 1 && p.right >= b.right - 1 && p.y <= b.y + 1 && p.bottom >= b.bottom - 1)
    if (!on) unplated++
  }
  check(m.badges.length === 0 || unplated === 0, `${at}: every edge label sits on a plate (${m.badges.length} labels, ${unplated} bare)`)

  // An opaque plate hides whatever it lands on, so the plates have to
  // clear each other as well as the lines they annotate.
  let collided = 0
  for (let a = 0; a < m.plates.length; a++) {
    for (let b = a + 1; b < m.plates.length; b++) {
      const p1 = m.plates[a]
      const p2 = m.plates[b]
      if (p1.x < p2.right - 1 && p2.x < p1.right - 1 && p1.y < p2.bottom - 1 && p2.y < p1.bottom - 1) collided++
    }
  }
  check(collided === 0, `${at}: no two label plates overlap (${collided} pairs)`)

  // The islands paint over the edges, so a plate that lands under one
  // is a label nobody can read.
  let buried = 0
  for (const p1 of m.plates) {
    for (const isl of m.islands) {
      if (p1.x < isl.right - 1 && isl.x < p1.right - 1 && p1.y < isl.bottom - 1 && isl.y < p1.bottom - 1) buried++
    }
  }
  check(buried === 0, `${at}: no label plate is buried under an island (${buried})`)

  // 9. the dials, top-right and full size.
  const stageMid = m.stage.x + m.stage.w / 2
  check(!!m.dials && m.dials.x > stageMid, `${at}: the dials hang in the right half of the card`)
  // 68px, not the 56px #699 shipped: every round from 20 through 39's
  // the-whole.html agrees on this figure, so 56px was itself the fault
  // this scenario should have caught (#743).
  // Under the pack's leg its stylesheet draws round lens dials at 64px.
  const dialPx = leg ? 64 : 68
  check(!!m.dialSvg && Math.abs(m.dialSvg.w - dialPx) < 1, `${at}: each dial draws at ${dialPx}px (${m.dialSvg?.w.toFixed(1)})`)

  // 10. the internet island carries an aggregate bar.
  check(m.internetBars.length > 0, `${at}: the internet island carries an aggregate bar (${m.internetBars.length} halves)`)

  await page.screenshot({ path: `${OUT}/zones-${width}.png` })

  const slider = page.locator('.card[data-card="topography"] .altitude input[type="range"]')

  // 5. survey: retired (#852, #869). The old fade-to-dots view inside
  // this same 2D map is gone -- slider position 3 is now the city, an
  // entirely different component (Topography.svelte hides the whole
  // `.stage` with `hidden={cityStop !== null}` and swaps in `<City>`
  // instead of animating this map's own cards into dots). Its
  // replacement, one district per lane, is covered by
  // live-city-stops.mjs; there is nothing left here to assert against a
  // feature this map no longer has.

  // 6. clients: layers added, nothing clipped off the stage.
  await slider.fill('0')
  await waitForSettle(page, '.card[data-card="topography"] .camera')
  const clients = await page.evaluate(() => {
    const card = document.querySelector('.card[data-card="topography"]')
    const svg = card.querySelector('.stage svg')
    const sb = svg.getBoundingClientRect()
    const vis = (sel) => [...card.querySelectorAll(sel)].filter((e) => Number(getComputedStyle(e).opacity) > 0.05)
    const cli = vis('.cli .c-label')
    const svc = vis('.svc .svc-t')
    let over = 0
    for (const el of [...card.querySelectorAll('.stage svg text, .stage svg rect, .stage svg circle')]) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) continue
      if (Number(getComputedStyle(el).opacity) <= 0.05) continue
      over = Math.max(over, r.right - sb.right, sb.x - r.x, r.bottom - sb.bottom, sb.y - r.y)
    }
    return { clients: cli.length, services: svc.length, over }
  })
  check(clients.clients > 0, `${at}: the clients altitude draws a client tier (${clients.clients} names)`)
  check(clients.services > 0, `${at}: the services layer is drawn too (${clients.services} chips)`)
  check(clients.over <= 1, `${at}: nothing at the clients altitude leaves the stage (worst ${clients.over.toFixed(1)}px)`)
  await page.screenshot({ path: `${OUT}/clients-${width}.png` })

  await slider.fill('2')
  await waitForSettle(page, '.card[data-card="topography"] .camera')

  // Round 49 (#1016) deleted the lens row, and `.wlens2` with it. This
  // block used to switch to the coverage lens and repeat the same
  // overlap measurements against the labels that lens drew on its own.
  // Coverage is now always on and its material is drawn under the one
  // picture measured just above, so those labels are already in `lm`
  // -- there is no second surface left to switch to and measure.
  //
  // Kept as one measurement rather than deleted outright, because the
  // fact it defended (a plate must clear its neighbours and must not
  // bury a label under an island) still holds for the coverage plates:
  // they are simply part of the map the loop above already walks.
  const lm = await measure()
  let lc = 0
  for (let a = 0; a < lm.plates.length; a++) {
    for (let b = a + 1; b < lm.plates.length; b++) {
      const p1 = lm.plates[a]
      const p2 = lm.plates[b]
      if (p1.x < p2.right - 1 && p2.x < p1.right - 1 && p1.y < p2.bottom - 1 && p2.y < p1.bottom - 1) lc++
    }
  }
  check(lc === 0, `${at}: the coverage material's plates clear each other (${lm.plates.length} plates, ${lc} overlapping pairs)`)
  let lb = 0
  for (const p1 of lm.plates) {
    for (const isl of lm.islands) {
      if (p1.x < isl.right - 1 && isl.x < p1.right - 1 && p1.y < isl.bottom - 1 && isl.y < p1.bottom - 1) lb++
    }
  }
  check(lb === 0, `${at}: no coverage label is buried under an island (${lb})`)
  check(!lm.texts.some((t) => /pairs? not drawn/.test(t)), `${at}: the map draws no "pairs not drawn" caption`)
  if (width === 1600) await page.screenshot({ path: `${OUT}/coverage-${width}.png` })
}

// #1812: the key that explains the dark area (a theme draws it from the topography.boundary layer) is never drawn over an
// edge badge or any other words on the map, at desktop and phone width. Measured as the page lays it out: the key's slip
// and words against every plate and every other text, strict overlap more than a pixel deep. Only a leg whose pack draws
// that layer has a key to measure; the picture of each width goes to MV_KEY_SHOTS.
const KEY_OUT = process.env.MV_KEY_SHOTS || '/tmp/mv-gate/1812'
if (leg?.traits.layers?.includes('topography.boundary')) {
  // Rules no traffic has used yet, so "never exercised" badges sit on the lines around the dark lane's key.
  check((await push(token, ruleTable(['bridge-guest'], [['bridge-lab', 'bridge-guest'], ['bridge-iot', 'bridge-guest'], ['bridge-lan', 'bridge-guest']]))) === 200, 'a rule table with unexercised rules into the dark lane is pushed')
  await page.reload()
  await dockOut(page)
  await clickPlace(page, 'Topography')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 800 : 900 })
    await page.waitForSelector('.card[data-card="topography"] .altitude input[type="range"]', { timeout: 15000 })
    await page.locator('.card[data-card="topography"] .altitude input[type="range"]').fill('1')
    await page.waitForSelector('.card[data-card="topography"] .camera', { timeout: 15000 })
    await waitForSettle(page, '.card[data-card="topography"] .camera')
    // The other stops' words stay in the page, faded out as whole groups: wait for that fade to end.
    await page.waitForFunction(() => {
      const op = (sel) => Number(getComputedStyle(document.querySelector(`.card[data-card="topography"] .camera ${sel}`)).opacity)
      return op('.svc') === 1 && op('.ground-flat') === 0 && op('.cli') === 0
    }, null, { timeout: 5000 })
    const k = await page.evaluate(() => {
      const card = document.querySelector('.card[data-card="topography"]')
      const box = (el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height }
      }
      // A faded group hides its words without changing their own opacity, so every group above a word counts too.
      const shown = (el) => {
        if (el.getBoundingClientRect().width === 0) return false
        for (let e = el; e && e !== card; e = e.parentElement) if (Number(getComputedStyle(e).opacity) <= 0.05) return false
        return true
      }
      const keyEls = [...card.querySelectorAll('.stage svg .dark-key-slip, .stage svg .dark-key-t, .stage svg .dark-key-m')].filter(shown)
      const keySet = new Set(keyEls)
      const words = [...card.querySelectorAll('.stage svg text, .stage svg .edge-plate')]
        .filter((e) => !keySet.has(e) && shown(e) && (e.tagName !== 'text' || e.textContent.trim() !== ''))
        .map((e) => ({ what: e.tagName === 'text' ? e.textContent.trim() : 'edge plate', ...box(e) }))
      return { dark: card.querySelectorAll('.cedge.dark').length, key: keyEls.map(box), words }
    })
    const at = `at ${width} wide`
    await page.screenshot({ path: `${KEY_OUT}/key-${width}.png` })
    check(k.dark > 0, `${at}: a dark boundary is on the map (${k.dark})`)
    check(k.key.length >= 3, `${at}: the key keeps its slip and both its lines (${k.key.length} parts)`)
    const hit = []
    for (const kb of k.key) {
      for (const w of k.words) {
        if (kb.x < w.right - 1 && w.x < kb.right - 1 && kb.y < w.bottom - 1 && w.y < kb.bottom - 1) hit.push(w.what)
      }
    }
    check(hit.length === 0, `${at}: the dark key covers no badge or other words (${[...new Set(hit)].slice(0, 4).join(' | ')})`)
  }
  check((await push(token, ruleTable(['bridge-guest']))) === 200, 'the one-lane-dark rule table is back')
}

// #972: leave the shared instance as found -- the two watches this
// scenario made would otherwise be inherited by any later scenario that
// counts them exactly.
for (const id of watchIds) {
  if (id) await api(page.request, 'DELETE', `/api/definitions/${id}`)
}

check(consoleErrors.length === 0, `no console errors (${consoleErrors.slice(0, 3).join(' | ')})`)
done()
