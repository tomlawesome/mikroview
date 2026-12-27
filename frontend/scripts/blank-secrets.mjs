// SPDX-License-Identifier: AGPL-3.0-only
//
// The one way a capture script takes a picture (#1725). Screenshots are
// committed and mirrored publicly, so captureBlanked() replaces every
// secret on the page with solid blocks first, and writes no file if one is
// still there. The page is checked again after the picture is taken,
// because a poll can re-render the token between the two.
//
// Secrets are found by their shape (SHAPES) and by the element that shows
// them (ELEMENTS). Each value found is then looked for everywhere else on
// the page, whatever stands around it. A new kind of secret on a screen
// needs a line in one of the two lists.
import fs from 'node:fs'
import path from 'node:path'

const MASK = '█'

// [name, pattern]. Group 1 is the secret; what is before it stays readable.
// The code shapes are gauntlet's (setupcode.go, recoverycodes.go), over its
// alphabet without 0, O, 1 and I; the recovery shape needs a digit, so a
// rule label in capitals (ALERT-GUEST) is not taken for one.
const SHAPES = [
  ['bearer token', String.raw`Bearer\s+([^\s"'\\<>,;()${MASK}]+)`],
  ['push token', '(gnt_[A-Za-z0-9_-]+)'],
  // The same, broken by white space: 32 hex digits after the prefix.
  ['push token', '(gnt_(?:\\s*[0-9a-f]){32})'],
  ['enrol token', 'mikroview-enrol\\s+([a-z0-9]{20})'],
  ['backup password', String.raw`password=\\?["']([^"'\\${MASK}]+)`],
  ['setup code', '\\b([A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){3})\\b'],
  ['recovery code', '\\b((?=[A-Z-]*[2-9])[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5})\\b'],
]

// [name, selector]. Everything the element says is the secret.
const ELEMENTS = [
  ['recovery code', '[data-testid="recovery-codes"] .rc'],
  ['authenticator secret', '[data-testid="totp-secret"]'],
]

// Runs inside the page, so it uses nothing from this file but its argument.
// With write false it only looks. Returns how many of each secret it found
// and their values, which stay in this process and are never printed.
function scanPage({ shapes, elements, values, write, mask }) {
  const counts = {}
  const known = new Set(values)
  const add = (name) => {
    counts[name] = (counts[name] ?? 0) + 1
  }
  const bare = (s) => s.replace(/[\s\u00ad\u200b]/g, '')
  const remember = (s) => {
    if (bare(s).length >= 6 && !s.includes(mask)) known.add(bare(s))
  }

  const roots = []
  const walk = (root) => {
    roots.push(root)
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot)
  }
  walk(document)

  // Everything readable, as { text, set }: a root's text nodes read as one
  // string, so a token split across elements is whole; each attribute and
  // each typed-in value on its own.
  const surfaces = () => {
    const out = []
    for (const root of roots) {
      const nodes = []
      const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (it.nextNode()) {
        if (!it.currentNode.parentElement?.closest('script, style, noscript')) nodes.push(it.currentNode)
      }
      out.push({
        text: nodes.map((n) => n.nodeValue).join(''),
        set(text) {
          let at = 0
          for (const n of nodes) {
            const part = text.slice(at, at + n.nodeValue.length)
            at += n.nodeValue.length
            if (part !== n.nodeValue) n.nodeValue = part
          }
        },
      })
      for (const el of root.querySelectorAll('*')) {
        for (const a of el.attributes) out.push({ text: a.value, set: (text) => el.setAttribute(a.name, text) })
        if (el.matches('input, textarea') && el.value) {
          out.push({ text: el.value, set: (text) => (el.value = text) })
        }
      }
    }
    return out
  }

  // The authenticator QR code carries the secret too. Its three corner
  // squares stay, so it still reads as a QR code; every other module is
  // moved to a fixed scatter that says nothing.
  for (const root of roots) {
    for (const svg of root.querySelectorAll('svg.qrsvg')) {
      const quiet = 4
      const n = Number(svg.getAttribute('viewBox')?.split(' ')[2]) - 2 * quiet
      const corner = (x, y) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)
      let seed = 1
      const next = () => (seed = (seed * 48271) % 2147483647) % n
      let live = false
      for (const r of svg.querySelectorAll('rect[width="1"]:not([data-blanked])')) {
        if (corner(r.getAttribute('x') - quiet, r.getAttribute('y') - quiet)) continue
        live = true
        if (!write) break
        let x, y
        do {
          x = next()
          y = next()
        } while (corner(x, y))
        r.setAttribute('x', x + quiet)
        r.setAttribute('y', y + quiet)
        r.setAttribute('data-blanked', '')
      }
      if (live) add('authenticator QR code')
    }
  }

  for (const root of roots) {
    for (const [name, selector] of elements) {
      for (const el of root.querySelectorAll(selector)) {
        if (!bare(el.textContent).replaceAll(mask, '').replaceAll('-', '')) continue
        add(name)
        remember(el.textContent)
        if (!write) continue
        const it = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        while (it.nextNode()) it.currentNode.nodeValue = it.currentNode.nodeValue.replace(/[^\s-]/g, mask)
      }
    }
  }

  // Shapes first, over every surface, so each value is known before the
  // search for its repeats. `spans` are the pieces of a surface to cover.
  const all = surfaces().map((s) => ({ ...s, spans: [] }))
  for (const s of all) {
    for (const [name, source] of shapes) {
      for (const m of s.text.matchAll(new RegExp(source, 'dg'))) {
        s.spans.push(m.indices[1])
        add(name)
        remember(m[1])
      }
    }
  }
  const quote = (c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
  for (const value of known) {
    const loose = new RegExp([...value].map(quote).join('[\\s\\u00ad\\u200b]*'), 'dg')
    for (const s of all) {
      for (const m of s.text.matchAll(loose)) {
        const [from, to] = m.indices[0]
        if (s.spans.some(([a, b]) => a <= from && to <= b)) continue
        s.spans.push([from, to])
        add('repeat of a secret')
      }
    }
  }
  if (write) {
    for (const s of all) {
      if (!s.spans.length) continue
      const chars = s.text.split('')
      for (const [from, to] of s.spans) {
        for (let i = from; i < to; i++) if (!/[\s-]/.test(chars[i])) chars[i] = mask
      }
      s.set(chars.join(''))
    }
  }
  return { counts, values: [...known] }
}

async function scan(page, write, values) {
  const counts = {}
  let known = values
  for (const frame of page.frames()) {
    const r = await frame.evaluate(scanPage, { shapes: SHAPES, elements: ELEMENTS, values: known, write, mask: MASK })
    known = r.values
    for (const [name, n] of Object.entries(r.counts)) counts[name] = (counts[name] ?? 0) + n
  }
  return { counts, values: known }
}

/** Covers every secret on the page; returns how many of each, and the values. */
export function blankSecrets(page, values = []) {
  return scan(page, true, values)
}

/** Names the kinds of secret still readable; `values` are ones already seen. */
export async function findUnblanked(page, values = []) {
  return Object.keys((await scan(page, false, values)).counts)
}

/**
 * Blanks the page, takes the picture and writes it to `path`, or throws and
 * writes nothing. `expect` names the secrets this shot is known to carry:
 * not finding one means the screen changed shape, and a token this file
 * cannot recognise may be in the frame.
 */
export async function captureBlanked(page, { path: file, ...options }, { expect = [] } = {}) {
  const refuse = (why) => new Error(`refusing to write ${path.basename(file)}: ${why}`)
  const seen = {}
  let values = []
  let left = []
  // A poll may put a token back mid-shot; that is worth another try.
  for (let attempt = 0; attempt < 3; attempt++) {
    const blanked = await blankSecrets(page, values)
    values = blanked.values
    Object.assign(seen, blanked.counts)
    const missing = expect.filter((name) => !seen[name])
    if (missing.length) throw refuse(`no ${missing.join(' and no ')} on the page to blank`)
    left = await findUnblanked(page, values)
    if (left.length) continue
    const image = await page.screenshot(options)
    left = await findUnblanked(page, values)
    if (left.length) continue
    fs.writeFileSync(file, image)
    return
  }
  throw refuse(`still readable after blanking: ${left.join(', ')}`)
}
