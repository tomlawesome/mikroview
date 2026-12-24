// SPDX-License-Identifier: AGPL-3.0-only
//
// The way out (#1573): the faulty tiles, ported as drawn from the ratified
// mock-up, docs/design/screens/sign-in-motion/round-8/way-in.js
// (`exitStage`, `faultyOut(then, false)`, `lanes` and their helpers).
// Round 7's whole-screen jumps and dip (`whole` true) are not ratified and
// are left out: nothing happens to the whole screen at once. Every fault is
// one cell, one clump, one strip or one lane.
//
// One canvas over the app, one frame loop that only draws, and a timer of
// EXIT_MS that ends it: a hidden tab gets no frames, and the reload that
// follows must still happen. The sign is the sign-in screen's wordmark box,
// unlit, at the place the box will have once the page has reloaded
// (lib/doorPlace.ts); its letters strike on and keep failing, and it goes
// out just before the dark.
//
// Styles go through the CSSOM or classes only (the CSP refuses style
// attributes); the rules are in app.css.

import { doorBoxCentre, doorMeasure } from './doorPlace'
import { clamp, loop, open, pick, readInks, rnd, type Inks } from './neonFx'
import { dueStep, reducedMotion, rgb, schedule, type Letter } from './wizardJourney'
import { cssToken, voidSurface } from './cssToken'

/** From the click to the dark. */
export const EXIT_MS = 4000
/** Reduced motion: the app fades to the dark ground. */
const FADE_MS = 200

const EXIT = { DIE_ON: 3850, DIE: 150, END: EXIT_MS }
const TB = { SIGN: 1450, WAVE: 1500, OFF: 2150 } // the sign strikes on, its ring sets out, the cells start going
const TAU = Math.PI * 2
const WHITE = [255, 255, 255]
const GREY = [85, 98, 138] // a lane with no ink (not watched) is the dim grey

type RGB = number[]

const outCubic = (p: number) => 1 - Math.pow(1 - p, 3)
const tubeOff = (u: number) => (u < 0.2 ? 1 : u < 0.35 ? 0.15 : u < 0.55 ? 0.8 : u < 0.7 ? 0.1 : u < 0.85 ? 0.5 : 0)
const tubeOn = (u: number) => (u < 0 ? 0 : u < 0.18 ? (0.85 * u) / 0.18 : u < 0.26 ? 0.12 : u < 0.4 ? 1 : u < 0.52 ? 0.45 : 1) // the door's box-strike
const triple = (c: string): RGB => (c[0] === '#' ? rgb(c) : (c.match(/\d+(\.\d+)?/g) || [85, 98, 138]).slice(0, 3).map(Number))
const paintOf = (c: RGB, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`
const blend = (a: RGB, b: RGB, p: number) => a.map((v, i) => v + (b[i] - v) * p)
const hash = (n: number) => {
  const s = Math.sin(n * 12.9898) * 43758.5453
  return s - Math.floor(s)
} // the same number every time for the same n
const buzzAt = (t: number, seed: number, ms = 30) => (hash(Math.floor(t / ms) + seed * 91.7) > 0.42 ? 1 : 0.06) // a tube that cannot hold
const brown = (u: number) => (u < 0 || u >= 1 ? 1 : u < 0.2 ? 0.1 : u < 0.4 ? 0.8 : u < 0.6 ? 0.08 : u < 0.8 ? 0.5 : 1) // the power dips and comes back
const stutterOn = (a: number) => (a < 50 ? 1 : a < 85 ? 0.1 : a < 155 ? 1 : a < 185 ? 0.1 : 1)

/* ---- the tube letters, as the mock-up's ---- */

const lit = (L: HTMLElement, ink: string) => {
  L.style.color = ink
  L.style.textShadow = `0 0 5px ${ink}, 0 0 14px ${ink}`
}
const unlit = (L: HTMLElement) => {
  L.style.color = 'var(--wordmark-unlit)'
  L.style.textShadow = 'none'
}
const plain = (L: HTMLElement) => {
  L.style.color = ''
  L.style.textShadow = ''
}
function runLetters(letters: Letter[], t: number) {
  for (const L of letters) {
    if (!L._seq) continue
    const step = dueStep(L, t)
    if (step) {
      if (step.st === 'lit') lit(L, step.ink)
      else if (step.st === 'dark') unlit(L)
      else plain(L)
    }
    if (!L._seq.length) L._seq = null
  }
}

/* ---- the sign: a copy of the sign-in screen's wordmark box ---- */
type Sign = {
  el: HTMLElement
  w: number
  h: number
  wmW: number
  letters: Letter[]
  put: (cx: number, cy: number, s: number) => { cx: number; cy: number; hw: number; hh: number }
}
function makeSign(): Sign {
  const el = (tag: string, cls: string, text?: string) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text) e.textContent = text
    return e
  }
  const e = el('div', 'signout-sign')
  e.setAttribute('aria-hidden', 'true')
  // the void's tokens whatever theme the root carries (#645, #1662)
  e.setAttribute('data-void', '')
  const wm = el('span', 'wm')
  const em = el('em', '')
  'MIKRO'.split('').forEach((c) => wm.append(el('span', 'l', c)))
  'VIEW'.split('').forEach((c) => em.append(el('span', 'l', c)))
  wm.append(em)
  e.append(wm)
  document.body.appendChild(e)
  const w = e.offsetWidth
  const h = e.offsetHeight
  const wmW = wm.offsetWidth
  const put = (cx: number, cy: number, s: number) => {
    e.style.transform = `translate(${cx - w / 2}px, ${cy - h / 2}px) scale(${s})`
    return { cx, cy, hw: (w * s) / 2, hh: (h * s) / 2 }
  }
  return { el: e, w, h, wmW, letters: [...e.querySelectorAll<HTMLElement>('.l')] as Letter[], put }
}

/* ---- the lanes: the fall's columns stretched to the edges of the
   screen, each in its lane ink. The app's columns are the fall's bands
   (Fall.svelte, `.rig g.band`): the edges are the band head's hit box,
   the ink is the band head's lane underline (its fill is the lane's hex,
   or `var(--o-ink3)`, the dim grey, for a lane with no ink). ---- */
type Band = { to: number; ink: RGB; i: number }
function columns(): { r: DOMRect; ink: RGB }[] {
  return [...document.querySelectorAll<SVGGElement>('.fall .rig g.band')].map((g) => {
    const head = g.querySelector('.band-head .head-hit') ?? g
    const fill = g.querySelector('.band-head rect:not(.head-hit)')?.getAttribute('fill') ?? ''
    return { r: head.getBoundingClientRect(), ink: fill[0] === '#' ? triple(fill) : GREY }
  })
}
function lanes(CW: number, sz: number, I: Inks) {
  const heads = columns()
    .filter((c) => c.r.width > 0)
    .sort((a, b) => a.r.left - b.r.left)
  const spare = [I.lan, I.srv, I.iot, I.guest].map(triple)
  let bands: Band[] = heads.map((c, i) => ({ to: i < heads.length - 1 ? (c.r.right + heads[i + 1].r.left) / 2 : CW, ink: c.ink, i }))
  if (bands.length < 2 || CW < 700) {
    // no columns to follow (a phone, or another screen): even lanes
    const n = Math.max(2, Math.round(CW / (sz * 3)))
    bands = Array.from({ length: n }, (_, i) => ({ to: (CW * (i + 1)) / n, ink: spare[i % 4], i }))
  }
  bands.forEach((b, i) => {
    b.i = i
  })
  return { bands, laneOf: (mx: number) => bands.find((b) => mx < b.to) || bands[bands.length - 1] }
}

/* a small picture drawn once and stamped many times (a glow is too dear to draw 600 times a frame) */
type Stamp = HTMLCanvasElement
function stamp(w: number, h: number, draw: (g: CanvasRenderingContext2D, d: number) => void): Stamp {
  const d = Math.min(2, window.devicePixelRatio || 1)
  const c = document.createElement('canvas')
  c.width = Math.ceil(w * d)
  c.height = Math.ceil(h * d)
  const g = c.getContext('2d')
  if (g) {
    g.setTransform(d, 0, 0, d, 0, 0)
    draw(g, d) // d goes to draw because a canvas shadow is not scaled with the drawing: a glow has to be scaled by hand
  }
  return c
}
const rounded = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  g.beginPath()
  g.moveTo(x + r, y)
  g.arcTo(x + w, y, x + w, y + h, r)
  g.arcTo(x + w, y + h, x, y + h, r)
  g.arcTo(x, y + h, x, y, r)
  g.arcTo(x, y, x + w, y, r)
  g.closePath()
}

type Stage = {
  cx: CanvasRenderingContext2D
  CW: number
  CH: number
  x: number
  y: number
  sign: Sign
  onAt: number
  strike: (t: number) => void
}

type Cell = {
  x: number
  y: number
  w: number
  h: number
  mx: number
  my: number
  r0: number
  r1: number
  d2: number
  lane: number
  on: number
  off: number
  offMs: number
  ink: RGB
  gap: boolean
  flip: number
  upright: boolean
  how: string
  sb: number
  die: string
  weak: boolean
  buzzer: boolean
  tone: number
  ph: number
  seed: number
  faults: { t0: number; dur: number; kind: string }[]
}

/* where Sign out was clicked: under the account menu's chip, as the
   mock-up takes it (`#acct`, the bottom edge plus 30 px). Signed out
   from anywhere else, the button that had the click. */
function origin(CW: number, CH: number): { ox: number; oy: number } {
  const ac = document.querySelector('.account > button[aria-haspopup="menu"]')
  if (ac) {
    const r = ac.getBoundingClientRect()
    if (r.width > 0) return { ox: r.left + r.width / 2, oy: r.bottom + 30 }
  }
  const at = document.activeElement
  if (at && at !== document.body) {
    const r = at.getBoundingClientRect()
    if (r.width > 0) return { ox: r.left + r.width / 2, oy: r.top + r.height / 2 }
  }
  return { ox: CW / 2, oy: CH / 2 }
}

/* the faulty tiles, with `whole` false: the mock-up's faultyOut. Returns
   the frame's draw(t). */
function faulty(S: Stage, I: Inks, ground: string): (t: number) => void {
  const { cx, CW, CH } = S
  const cl = clamp
  const sz = CW >= 900 ? 40 : 30
  const cols = Math.ceil(CW / sz)
  const rows = Math.ceil(CH / sz)
  const x00 = (CW - cols * sz) / 2
  const { bands, laneOf } = lanes(CW, sz, I)
  const red = triple(I.drop)
  const amber = triple(I.now)
  const ghosts = [triple(I.log), triple(I.alarm)]
  const bursts = Array.from({ length: Math.max(3, Math.round((cols * rows) / 110)) }, () => ({ c: rnd(0, cols), r: rnd(0, rows), R: rnd(1.1, 2.2) })) // where something was refused
  const { ox, oy } = origin(CW, CH)
  const reach1 = Math.hypot(Math.max(ox, CW - ox), Math.max(oy, CH - oy))
  const reach2 = Math.hypot(Math.max(S.x, CW - S.x), Math.max(S.y, CH - S.y))
  const used = new Uint8Array(cols * rows)
  const free = (c: number, r: number) => c < cols && r < rows && !used[r * cols + c]
  const clumps = new Map<string, { on: number; off: number }>()
  const clumpOf = (c: number, r: number) => {
    // neighbours go together, out of step with the next clump
    const key = ((c / 4) | 0) + ',' + ((r / 3) | 0)
    if (!clumps.has(key)) clumps.set(key, { on: rnd(-200, 240), off: rnd(-220, 220) })
    return clumps.get(key)!
  }
  const ts: Cell[] = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (used[r * cols + c]) continue
      const p = Math.random()
      let w = 1
      let h = 1
      if (p < 0.07 && free(c + 1, r) && free(c, r + 1) && free(c + 1, r + 1)) w = h = 2
      else if (p < 0.2 && free(c + 1, r)) w = 2
      else if (p < 0.3 && free(c, r + 1)) h = 2
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) used[(r + j) * cols + c + i] = 1
      const x = x00 + c * sz
      const y = r * sz
      const mx = x + (w * sz) / 2
      const my = y + (h * sz) / 2
      const d1 = Math.hypot(mx - ox, my - oy)
      const d2 = Math.hypot(mx - S.x, my - S.y)
      const clump = clumpOf(c, r)
      const lane = laneOf(mx)
      const q = Math.random()
      const q2 = Math.random()
      const offMs = rnd(150, 420)
      const refused = bursts.some((b) => Math.hypot(c + w / 2 - b.c, r + h / 2 - b.r) < b.R) && Math.random() < 0.8
      let on = 20 + (d1 / reach1) * 900 + clump.on + rnd(0, 120)
      if (q < 0.06) on = rnd(20, 500)
      else if (q < 0.12) on += rnd(250, 500) // a few jump the queue, a few are slow
      on = cl(on, 20, 1480)
      let off = TB.OFF + (1 - d2 / reach2) * 1350 + clump.off + rnd(0, 100)
      if (q2 < 0.08) off = rnd(1750, 2300)
      else if (q2 < 0.15) off = rnd(3350, 3700) // a few give up early, a few hang on alone
      off = cl(off, 1700, 3780 - offMs)
      const k: Cell = {
        x,
        y,
        w: w * sz,
        h: h * sz,
        mx,
        my,
        r0: r,
        r1: r + h - 1,
        d2: d2 + rnd(-40, 40),
        lane: lane.i,
        on,
        off,
        offMs,
        ink: refused ? red : Math.random() < 0.04 ? pick(bands).ink : lane.ink, // a stray in the wrong lane's ink now and then
        gap: w * h === 1 && Math.random() < 0.06, // a cell that never lights
        flip: rnd(120, 380),
        upright: Math.random() < 0.3, // how fast it turns over, and which way
        how: pick(['clean', 'clean', 'clean', 'buzz', 'buzz', 'stutter']),
        sb: rnd(250, 600),
        die: pick(['tube', 'tube', 'tube', 'buzz', 'buzz', 'pop']),
        weak: Math.random() < 0.08,
        buzzer: Math.random() < 0.04,
        tone: Math.random(),
        ph: rnd(0, TAU),
        seed: rnd(0, 1000),
        faults: [],
      }
      for (let i = pick([0, 0, 1, 1, 2, 3]); i > 0; i--) {
        const t0 = rnd(on + 500, off - 100)
        if (t0 > on + 450) k.faults.push({ t0, dur: rnd(70, 380), kind: pick(['drop', 'drop', 'buzz', 'buzz', 'dim']) })
      }
      ts.push(k)
    }
  const dips = Array.from({ length: bands.length > 3 ? 4 : 2 }, () => ({ lane: (Math.random() * bands.length) | 0, t0: rnd(700, 2600) })) // a whole lane loses its power for a moment
  const tears = Array.from({ length: 10 }, () => {
    // a strip of the screen jumps sideways for a few frames
    const all = Math.random() < 0.55
    const x0 = all ? -1 : rnd(0, CW * 0.6)
    return {
      t0: rnd(350, 3450),
      dur: rnd(70, 160),
      r0: (Math.random() * rows) | 0,
      n: 1 + ((Math.random() * 3) | 0),
      dx: rnd(14, 70) * (Math.random() < 0.5 ? -1 : 1),
      x0,
      x1: all ? CW + 1 : x0 + rnd(CW * 0.2, CW * 0.5),
    }
  })
  const G = 12
  const made = new Map<string, { tube: Stamp; hot: Stamp }>()
  const stamps = (ink: RGB, w: number, h: number) => {
    const key = ink.join() + ',' + w + ',' + h
    const had = made.get(key)
    if (had) return had
    const tube = stamp(w + 2 * G, h + 2 * G, (g, d) => {
      // the outline, glowing, with a breath of its ink inside
      g.shadowColor = paintOf(ink)
      g.shadowBlur = 9 * d
      g.lineWidth = 1.5
      g.strokeStyle = paintOf(blend(ink, WHITE, 0.3))
      rounded(g, G + 4, G + 4, w - 8, h - 8, 3)
      g.stroke()
      g.stroke()
      g.shadowBlur = 0
      g.fillStyle = paintOf(ink, 0.1)
      g.fill()
    })
    const hot = stamp(w + 2 * G, h + 2 * G, (g, d) => {
      // the same cell full of light
      g.shadowColor = paintOf(ink)
      g.shadowBlur = 11 * d
      g.fillStyle = paintOf(blend(ink, WHITE, 0.25), 0.85)
      rounded(g, G + 4, G + 4, w - 8, h - 8, 3)
      g.fill()
    })
    const pair = { tube, hot }
    made.set(key, pair)
    return pair
  }
  const put = (img: Stamp, k: Cell, dx: number, wide: number, tall: number, a: number) => {
    if (a <= 0.01) return
    const w = (k.w + 2 * G) * wide
    const h = (k.h + 2 * G) * tall
    cx.globalAlpha = Math.min(1, a)
    cx.drawImage(img, k.mx + dx - w / 2, k.my - h / 2, w, h)
  }
  let nextFault = TB.SIGN + 600
  return (t: number) => {
    if (t >= TB.SIGN) S.strike(t)
    if (S.onAt < Infinity && t > nextFault && t < EXIT.DIE_ON - 450) {
      // the sign is not sound either
      schedule(pick(S.sign.letters), I.now, pick(['buzz', 'dropout', 'stutter']), t)
      nextFault = t + rnd(160, 480)
    }
    const torn = tears.filter((e) => t >= e.t0 && t < e.t0 + e.dur)
    const power = bands.map((_, i) => dips.reduce((v, e) => (e.lane === i ? v * brown((t - e.t0) / 340) : v), 1))
    cx.globalAlpha = 1
    cx.fillStyle = ground
    for (const k of ts) {
      // first the dark each cell turns over to
      const pOn = cl((t - k.on) / k.flip, 0, 1)
      if (pOn <= 0) continue
      const g = outCubic(pOn)
      const ww = k.upright ? k.w : k.w * g
      const hh = k.upright ? k.h * g : k.h
      cx.fillRect(k.x + (k.w - ww) / 2 - 0.5, k.y + (k.h - hh) / 2 - 0.5, ww + 1, hh + 1)
    }
    for (const k of ts) {
      // then what is lit on it
      const age = t - k.on
      if (age <= 0 || k.gap) continue
      const u = (t - k.off) / k.offMs
      if (u > 2.2) continue
      let light: number
      let hot = 0
      if (u >= 1) light = 0.1 * (1 - (u - 1) / 1.2) * cl((EXIT.DIE_ON - t) / 120, 0, 1) // an afterglow, gone before only the sign is lit
      else if (u >= 0) {
        // dying, its own way
        light = k.die === 'tube' ? tubeOff(u) : k.die === 'buzz' ? buzzAt(t, k.seed, 24) * (1 - u * 0.5) : u < 0.35 ? 1 : 0
        if (k.die === 'pop' && u < 0.35) hot = 0.9
      } else {
        light = k.how === 'clean' ? tubeOn(age / 420) : k.how === 'buzz' ? (age < k.sb ? buzzAt(t, k.seed) * 0.9 : 1) : stutterOn(age)
        hot = Math.max(0, 1 - age / 520) * 0.8 * light // full of light as it strikes
        if (k.buzzer) light *= buzzAt(t, k.seed, 36)
        for (const f of k.faults) if (t >= f.t0 && t < f.t0 + f.dur) light *= f.kind === 'drop' ? 0.04 : f.kind === 'dim' ? 0.35 : buzzAt(t, k.seed + 7, 26)
        light *= power[k.lane]
        const dip = brown((t - TB.WAVE - k.d2 / 1.15 - 30) / 240) // the sign takes the power: the dip runs out behind its ring, a cell at a time
        light *= dip
        hot *= dip
        if (k.tone > 0.9) hot += 0.2 * light // a few stay part lit
      }
      const steady = (k.weak ? 0.4 : 1) * (0.62 + 0.38 * k.tone) + 0.07 * Math.sin(t * 0.004 + k.ph)
      const g = outCubic(cl(age / k.flip, 0, 1))
      const wide = k.upright ? 1 : g
      const tall = k.upright ? g : 1
      let dx = 0
      for (const e of torn) if (k.r1 >= e.r0 && k.r0 < e.r0 + e.n && k.mx > e.x0 && k.mx < e.x1) dx += e.dx
      cx.globalCompositeOperation = 'lighter'
      if (dx && light > 0.05) {
        // torn: two ghosts either side, and it runs hot
        put(stamps(ghosts[0], k.w, k.h).tube, k, dx - 7, wide, tall, 0.45 * light)
        put(stamps(ghosts[1], k.w, k.h).tube, k, dx + 7, wide, tall, 0.45 * light)
        hot = Math.max(hot, 0.45 * light)
      }
      const st = stamps(k.ink, k.w, k.h)
      put(st.tube, k, dx, wide, tall, light * steady)
      put(st.hot, k, dx, wide, tall, hot)
      const ring = t > TB.WAVE && u < 1 ? Math.max(0, 1 - Math.abs(k.d2 - (t - TB.WAVE) * 1.15) / 90) : 0 // one ragged ring of amber light out from the sign
      if (ring > 0.02) {
        cx.globalCompositeOperation = 'source-over'
        put(stamps(amber, k.w, k.h).hot, k, dx, wide, tall, ring * 0.8)
      }
    }
    cx.globalCompositeOperation = 'source-over'
    cx.globalAlpha = 1
  }
}

/* ---- one play at a time ---- */
type Play = { done: Promise<void>; cancel(): void }
let current: Play | null = null

const BODY_CLASSES = ['signing-out', 'signing-out-fade', 'signed-out']

/**
 * playSignOut lays the faulty tiles over the app for EXIT_MS and leaves the
 * screen dark (body.signed-out: the app hidden, only the dark ground) until
 * the page reloads; then `done` resolves. cancel() takes everything down at
 * once, shows the app again and resolves `done`. A fault in the effect does
 * the same; it never throws. A later call starts clean.
 */
export function playSignOut(): Play {
  current?.cancel()
  const body = document.body
  let resolve!: () => void
  const done = new Promise<void>((r) => {
    resolve = r
  })
  let live = true // false once the exit has ended or been cancelled: the frame loop stops drawing
  let canvas: HTMLCanvasElement | null = null
  let sign: Sign | null = null
  const takeDown = () => {
    live = false
    sign?.el.remove()
    sign = null
    canvas?.remove()
    canvas = null
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const play: Play = {
    done,
    cancel() {
      clearTimeout(timer)
      takeDown()
      body.classList.remove(...BODY_CLASSES)
      if (current === play) current = null
      resolve()
    },
  }
  current = play

  // The effect is decoration: if any of it throws, now or in a later frame,
  // take it all down and let the sign-out go on (#1606).
  try {
    if (reducedMotion()) {
      // no canvas, no sign: the app fades to the dark ground (app.css)
      body.classList.add('signing-out-fade')
      timer = setTimeout(() => {
        live = false
        resolve()
      }, FADE_MS)
    } else {
      body.classList.add('signing-out')
      canvas = document.createElement('canvas')
      canvas.id = 'signout-fx'
      canvas.setAttribute('aria-hidden', 'true')
      body.appendChild(canvas)
      const fx = open(canvas)
      if (fx) {
        // exitStage: the canvas, and the sign waiting unlit at the door's place
        const I = readInks(voidSurface())
        const ground = cssToken('--bg', voidSurface())
        const s = makeSign()
        sign = s
        const c = doorBoxCentre(window.innerWidth, window.innerHeight)
        const scale = s.wmW > 0 ? doorMeasure().wmW / s.wmW : 1
        const at = s.put(c.x, c.y, scale)
        s.el.style.opacity = '0'
        s.letters.forEach(unlit)
        const S: Stage = {
          cx: fx.cx,
          CW: fx.W,
          CH: fx.H,
          x: at.cx,
          y: at.cy,
          sign: s,
          onAt: Infinity,
          strike(t) {
            if (S.onAt < Infinity) return
            S.onAt = t
            s.letters.forEach((L, i) => schedule(L, I.now, 'stutter', t, 60 + i * 40 + rnd(0, 30)))
          },
        }
        const draw = faulty(S, I, ground)
        const cx = fx.cx
        loop((t) => {
          if (!live) return false
          try {
            cx.globalCompositeOperation = 'source-over'
            cx.globalAlpha = 1
            cx.shadowBlur = 0
            cx.clearRect(0, 0, fx.W, fx.H)
            draw(t)
            s.el.style.opacity = String(tubeOn((t - S.onAt) / 420) * (t < EXIT.DIE_ON ? 1 : tubeOff((t - EXIT.DIE_ON) / EXIT.DIE)))
            runLetters(s.letters, t)
            return t < EXIT.END
          } catch {
            play.cancel()
            return false
          }
        })
      }
      // The end is a timer, not the last frame: a hidden tab gets no frames.
      timer = setTimeout(() => {
        takeDown()
        body.classList.add('signed-out')
        resolve()
      }, EXIT_MS)
    }
  } catch {
    play.cancel()
  }
  return play
}
