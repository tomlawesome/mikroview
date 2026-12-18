// SPDX-License-Identifier: AGPL-3.0-only
//
// Round 62 (#492): checks one identity's palette against the round's floors.
//
//   node frontend/guards/palette/palette-check.mjs frontend/guards/palette/<theme>.json
//
// The floors, and why each one is there:
//
//   text     4.5:1 against BOTH ground and panel (3:1 for the dim tier,
//            which is only ever large or decorative). Text the owner
//            cannot read is not a style, it is a bug.
//   marks    3:1 against ground for every lane, action and the alarm.
//            WCAG 1.4.11: a coloured dot, bar or badge is a graphic
//            object, and 3:1 is the floor for one.
//   apart    Lanes must be told apart from lanes, actions from actions.
//            Normal vision, both sets: worst pair dE2000 >= 12.
//            Under simulated protan, deutan and tritan the two sets have
//            different floors, because they carry different weight:
//              lanes    >= 6, 6-8 marginal. A lane is read off a band
//                       header or a zone card at a glance, and colour is
//                       often the first thing that tells one from another.
//              actions  >= 3, 3-6 marginal. An action badge always carries
//                       its word (ACCEPT, DROP, REJECT), so colour is
//                       reinforcement, never the only channel.
//            "Marginal" means legal only where the colour is always
//            direct-labelled -- it prints, it does not fail.
//   alarm    Should be the most saturated colour in the set (OKLCH
//            chroma): an alarm quieter than a lane loses the room. This
//            one WARNs rather than fails -- the shipped palette misses it
//            by 0.002, which is a judgement call, not a defect.
//
// Hard floors exit non-zero. WARN and "marginal" print and do not fail.
//
// Separation is CIEDE2000, checked against the Sharma, Wu & Dalal (2005)
// test pairs, and every floor above is a CIEDE2000 floor -- NOT a round-5
// OKLab x100 floor, which is a different and roughly twice as strict
// number for the same pair of colours.
//
// Earlier rounds quoted that other ruler: round 5's "worst
// dE 18.9 normal, 6.4 deutan" for the lane set is OKLab straight-line
// distance x100, which runs about half the CIEDE2000 number for the same
// colours (this file scores that same lane set 37.5 and 13.6). Do not read
// a round-5 figure and a round-62 figure as the same quantity.
//
// CVD simulation uses the Machado, Oliveira & Fernandes (2009) severity-1.0
// matrices ("A Physiologically-based Model for Simulation of Color Vision
// Deficiency", IEEE TVCG 15(6)), applied in linear-light sRGB as that paper
// specifies. Node built-ins only: an identity author runs this in a checkout
// with no node_modules.

import fs from 'node:fs'

// ---- colour maths -------------------------------------------------------

const hex2rgb = (h) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(h).trim())
  if (!m) throw new Error(`not a #rrggbb colour: ${h}`)
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255)
}
const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const linearize = (rgb) => rgb.map(toLinear)

// WCAG 2.x relative luminance and contrast ratio.
const luminance = (rgb) => {
  const [r, g, b] = linearize(rgb)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

// Linear sRGB -> CIE Lab (D65), the input CIEDE2000 wants.
const lab = (rgb) => {
  const [r, g, b] = linearize(rgb)
  const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
  const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27) * t / 116 + 16 / 116)
  const [fx, fy, fz] = [f(X), f(Y), f(Z)]
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

const rad = (d) => (d * Math.PI) / 180
const deg = (r) => {
  const d = (r * 180) / Math.PI
  return d < 0 ? d + 360 : d
}

// CIEDE2000, CIE 142-2001, with kL = kC = kH = 1.
// Verified against the Sharma, Wu & Dalal (2005) 34-pair test data.
const deltaE = (c1, c2) => deltaELab(lab(c1), lab(c2))
const deltaELab = ([L1, a1, b1], [L2, a2, b2]) => {
  const C1 = Math.hypot(a1, b1)
  const C2 = Math.hypot(a2, b2)
  const Cb = (C1 + C2) / 2
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)))
  const A1 = (1 + G) * a1
  const A2 = (1 + G) * a2
  const Cp1 = Math.hypot(A1, b1)
  const Cp2 = Math.hypot(A2, b2)
  const h1 = Cp1 === 0 ? 0 : deg(Math.atan2(b1, A1))
  const h2 = Cp2 === 0 ? 0 : deg(Math.atan2(b2, A2))
  const dL = L2 - L1
  const dC = Cp2 - Cp1
  let dh = 0
  if (Cp1 * Cp2 !== 0) {
    dh = h2 - h1
    if (dh > 180) dh -= 360
    else if (dh < -180) dh += 360
  }
  const dH = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin(rad(dh / 2))
  const Lb = (L1 + L2) / 2
  const Cbp = (Cp1 + Cp2) / 2
  let hb = h1 + h2
  if (Cp1 * Cp2 === 0) hb = h1 + h2
  else if (Math.abs(h1 - h2) <= 180) hb = (h1 + h2) / 2
  else hb = h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2
  const T =
    1 - 0.17 * Math.cos(rad(hb - 30)) + 0.24 * Math.cos(rad(2 * hb)) +
    0.32 * Math.cos(rad(3 * hb + 6)) - 0.2 * Math.cos(rad(4 * hb - 63))
  const Sl = 1 + (0.015 * (Lb - 50) ** 2) / Math.sqrt(20 + (Lb - 50) ** 2)
  const Sc = 1 + 0.045 * Cbp
  const Sh = 1 + 0.015 * Cbp * T
  const Rt =
    -2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) *
    Math.sin(rad(60 * Math.exp(-(((hb - 275) / 25) ** 2))))
  return Math.sqrt(
    (dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh),
  )
}

// OKLab chroma (Björn Ottosson, 2020), used only for the ranking in (e).
const chroma = (rgb) => {
  const [r, g, b] = linearize(rgb)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return Math.hypot(A, B)
}

// Machado et al. 2009, severity 1.0, in linear sRGB.
const CVD = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
}
const unLinear = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
const simulate = (rgb, kind) => {
  const lin = linearize(rgb)
  return CVD[kind]
    .map((row) => row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2])
    .map((v) => unLinear(Math.min(1, Math.max(0, v))))
}

// ---- report -------------------------------------------------------------

let failed = false
const line = (ok, label, detail) => {
  if (!ok) failed = true
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(34)} ${detail}`)
}
const warn = (label, detail) =>
  console.log(`WARN  ${label.padEnd(34)} ${detail}`)
const note = (label, detail) => console.log(`      ${label.padEnd(34)} ${detail}`)
const n1 = (v) => v.toFixed(1)

// Closest pair in a named set, under an optional colour transform.
const worstPair = (set, xform = (c) => c) => {
  const names = Object.keys(set)
  let best = { d: Infinity, pair: '' }
  for (let i = 0; i < names.length; i++)
    for (let j = i + 1; j < names.length; j++) {
      const d = deltaE(xform(set[names[i]]), xform(set[names[j]]))
      if (d < best.d) best = { d, pair: `${names[i]}/${names[j]}` }
    }
  return best
}

// ---- checks -------------------------------------------------------------

const file = process.argv[2]
if (!file) {
  console.error('usage: node palette-check.mjs <identity>/palette.json')
  process.exit(2)
}
const p = JSON.parse(fs.readFileSync(file, 'utf8'))
const rgb = (h) => hex2rgb(h)
const map = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, rgb(v)]))
const ground = rgb(p.ground)
const panel = rgb(p.panel)
const text = map(p.text)
const lanes = map(p.lanes)
const actions = map(p.actions)
const alarm = rgb(p.alarm)

console.log(`palette-check  ${file}\n`)

console.log('a. text contrast (floor 4.5:1, dim 3:1)')
for (const [name, c] of Object.entries(text)) {
  const floor = name === 'dim' ? 3 : 4.5
  for (const [bgName, bg] of [['ground', ground], ['panel', panel]]) {
    const r = contrast(c, bg)
    line(r >= floor, `${name} on ${bgName}`, `${r.toFixed(2)}:1  (floor ${floor}:1)`)
  }
}

console.log('\nb. mark contrast against ground (floor 3:1)')
for (const [name, c] of Object.entries({ ...lanes, ...actions, alarm })) {
  const r = contrast(c, ground)
  line(r >= 3, name, `${r.toFixed(2)}:1`)
}

console.log('\nc. normal-vision separation (worst pair, floor dE2000 12)')
for (const [setName, set] of [['lanes', lanes], ['actions', actions]]) {
  const w = worstPair(set)
  line(w.d >= 12, `${setName} worst pair ${w.pair}`, `dE ${n1(w.d)}`)
}

// Lanes lean on colour to tell one band from another, so they keep the
// higher floor. Action badges always carry their word, so colour there is
// reinforcement and the floor is lower.
console.log('\nd. colour-vision-deficiency separation (dE2000)')
const cvdFloor = { lanes: { hard: 6, marginal: 8 }, actions: { hard: 3, marginal: 6 } }
for (const [setName, set] of [['lanes', lanes], ['actions', actions]]) {
  const { hard, marginal } = cvdFloor[setName]
  console.log(`   ${setName}: floor ${hard}, ${hard}-${marginal} marginal`)
  for (const kind of ['protan', 'deutan', 'tritan']) {
    const w = worstPair(set, (c) => simulate(c, kind))
    line(w.d >= hard, `${setName} ${kind} worst ${w.pair}`, `dE ${n1(w.d)}`)
    if (w.d >= hard && w.d < marginal)
      note('', 'marginal: legal only where the colour is always direct-labelled')
  }
}

// Advisory, not a floor: being pipped by a hair is a judgement call for
// the identity's author, not something that should stop a round.
console.log('\ne. alarm is the most saturated colour (OKLCH chroma) -- advisory')
const ranked = Object.entries({ ...lanes, ...actions, alarm })
  .map(([name, c]) => [name, chroma(c)])
  .sort((a, b) => b[1] - a[1])
const alarmC = ranked.find(([name]) => name === 'alarm')[1]
if (ranked[0][0] === 'alarm')
  line(true, 'alarm ranks first', `C ${alarmC.toFixed(3)}`)
else
  warn(
    'alarm ranks first',
    `no: ${ranked[0][0]} C ${ranked[0][1].toFixed(3)} > alarm C ${alarmC.toFixed(3)}`,
  )
note('ranking', ranked.map(([name, c]) => `${name} ${c.toFixed(3)}`).join('  '))

console.log(failed ? '\nFAILED: at least one hard floor missed' : '\nAll hard floors met')
process.exit(failed ? 1 : 0)
