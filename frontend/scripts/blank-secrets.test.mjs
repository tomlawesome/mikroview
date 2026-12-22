// SPDX-License-Identifier: AGPL-3.0-only
// #1725: no capture script may write a picture with a readable token in it.
// Every value here is made up, and the token-shaped ones are assembled from
// a repeated word so no secret scan takes them for a real one.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blankSecrets, captureBlanked, findUnblanked } from './blank-secrets.mjs'

const TOKEN = `gnt_${'fake'.repeat(16)}`
const OTHER = `gnt_${'mock'.repeat(16)}`
const ENROL = 'fake0'.repeat(4)

let dir
let page
beforeEach(() => {
  document.body.innerHTML = ''
  dir = mkdtempSync(join(tmpdir(), 'blank-shots-'))
  page = {
    frames: () => [{ evaluate: async (fn, arg) => fn(arg) }],
    screenshot: vi.fn(async () => Buffer.from('picture')),
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const text = () => document.body.textContent

describe('findUnblanked', () => {
  it('fails a page that still shows a Bearer token', async () => {
    document.body.innerHTML = `<pre>Authorization: Bearer ${TOKEN}\\")</pre>`
    expect(await findUnblanked(page)).toContain('bearer token')
  })

  it('fails a Bearer token of a shape it has never seen', async () => {
    document.body.innerHTML = '<pre>Authorization: Bearer some-new-shape</pre>'
    expect(await findUnblanked(page)).toContain('bearer token')
  })

  it('passes a page with nothing secret, the words "Bearer" and "mikroview-enrol" included', async () => {
    document.body.innerHTML =
      '<p>regex~"mikroview-enrol"]</p><p>Look for <b>mikroview-enrol</b>. The router sends a Bearer.</p>'
    expect(await findUnblanked(page)).toEqual([])
  })
})

describe('blankSecrets', () => {
  it('blanks the enrol token and every Bearer token, and leaves the rest of the block', async () => {
    document.body.innerHTML = `<pre>a Bearer ${TOKEN}\\") b
Bearer ${TOKEN}") c Bearer ${OTHER} d
/log info "mikroview-enrol ${ENROL}"</pre>`
    const { counts } = await blankSecrets(page)
    expect(text()).not.toMatch(/gnt_|fake|mock/)
    expect(text()).toMatch(/^a Bearer █+\\"\) b\nBearer █+"\) c Bearer █+ d\n\/log info "mikroview-enrol █{20}"$/)
    expect(counts['bearer token']).toBe(3)
    expect(counts['enrol token']).toBe(1)
    expect(await findUnblanked(page)).toEqual([])
  })

  it('blanks a token split across elements', async () => {
    document.body.innerHTML = `<p><b>Bear</b><i>er </i><span>${TOKEN.slice(0, 9)}</span><span>${TOKEN.slice(9)}</span> end</p>`
    await blankSecrets(page)
    expect(text()).toMatch(/^Bearer █+ end$/)
  })

  it('blanks a push token broken by white space', async () => {
    document.body.innerHTML = `<p><i>gnt_${'fa'.repeat(8)}</i> <i>${'ce'.repeat(8)}</i> end</p>`
    await blankSecrets(page)
    expect(text()).toMatch(/^█+ █+ end$/)
  })

  it('blanks a repeat of the token that stands alone or is broken by white space', async () => {
    const known = 'madeupvalue12345'
    document.body.innerHTML = `<p>Bearer ${known}</p> <p>${known}</p> <p><i>${known.slice(0, 5)}</i>
      <i>${known.slice(5)}</i></p>`
    await blankSecrets(page)
    expect(text().replace(/\s/g, '')).toMatch(/^Bearer█+$/)
  })

  it('blanks attributes, input values and text areas', async () => {
    document.body.innerHTML = `<a title="Bearer ${TOKEN}">x</a><input placeholder="${OTHER}"><textarea></textarea>`
    document.querySelector('input').value = `Bearer ${TOKEN}`
    document.querySelector('textarea').value = `mikroview-enrol ${ENROL}`
    await blankSecrets(page)
    expect(document.querySelector('a').title).toMatch(/^Bearer █+$/)
    expect(document.querySelector('input').placeholder).toMatch(/^█+$/)
    expect(document.querySelector('input').value).toMatch(/^Bearer █+$/)
    expect(document.querySelector('textarea').value).toMatch(/^mikroview-enrol █{20}$/)
    expect(await findUnblanked(page)).toEqual([])
  })

  it('reaches inside an open shadow root', async () => {
    document.body.innerHTML = '<div></div>'
    const root = document.querySelector('div').attachShadow({ mode: 'open' })
    root.innerHTML = `<p>Bearer ${TOKEN}</p>`
    expect(await findUnblanked(page)).toContain('bearer token')
    await blankSecrets(page)
    expect(root.textContent).toMatch(/^Bearer █+$/)
  })

  it('blanks a backup password, a setup code, recovery codes and the authenticator secret', async () => {
    document.body.innerHTML = `<pre>user=x password="fake-backup" src</pre><p>setup code FAKE-FAKE-FAKE-FAKE (valid</p>
      <div data-testid="recovery-codes"><span class="rc">FAKEA-FAKEB</span><span class="rc">FAKEC-FAKED</span></div>
      <div data-testid="totp-secret"><span>FAKE</span><span>FAKF</span></div>`
    const { counts } = await blankSecrets(page)
    expect(text()).not.toMatch(/FAK|fake/)
    expect(text()).toContain('user=x password="')
    expect(text()).toContain('█████-█████')
    expect(counts['recovery code']).toBe(2)
    expect(await findUnblanked(page)).toEqual([])
  })

  it('makes an authenticator QR code unreadable and keeps its corners', async () => {
    const rects = Array.from({ length: 29 * 29 }, (_, i) => i)
      .filter((i) => i % 3 === 0)
      .map((i) => `<rect x="${(i % 29) + 4}" y="${Math.floor(i / 29) + 4}" width="1" height="1"/>`)
    document.body.innerHTML = `<svg class="qrsvg" viewBox="0 0 37 37"><rect width="37" height="37"/>${rects.join('')}</svg>`
    const at = () => [...document.querySelectorAll('rect[width="1"]')].map((r) => `${r.getAttribute('x')},${r.getAttribute('y')}`)
    const before = at()
    expect(await findUnblanked(page)).toContain('authenticator QR code')
    await blankSecrets(page)
    const after = at()
    expect(after[0]).toBe(before[0])
    expect(after.filter((p, i) => p !== before[i]).length).toBeGreaterThan(before.length / 2)
    expect(await findUnblanked(page)).toEqual([])
  })
})

describe('captureBlanked', () => {
  it('blanks first, then writes the picture', async () => {
    document.body.innerHTML = `<pre>Bearer ${TOKEN}</pre>`
    page.screenshot.mockImplementation(async (options) => {
      expect(text()).not.toContain('gnt_')
      expect(options).toEqual({ clip: { x: 1 } })
      return Buffer.from('picture')
    })
    const path = join(dir, 'a.png')
    await captureBlanked(page, { path, clip: { x: 1 } }, { expect: ['bearer token'] })
    expect(readFileSync(path, 'utf8')).toBe('picture')
  })

  it('writes nothing when the page puts the token back, and never names the token', async () => {
    document.body.innerHTML = `<pre>Bearer ${TOKEN}</pre>`
    page.screenshot.mockImplementation(async () => {
      document.querySelector('pre').textContent = `Bearer ${TOKEN}`
      return Buffer.from('picture')
    })
    const path = join(dir, 'b.png')
    const err = await captureBlanked(page, { path }).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(/refusing to write b\.png: .*bearer token/)
    expect(err.message).not.toContain('fake')
    expect(existsSync(path)).toBe(false)
  })

  it('writes nothing when a secret the picture should carry was not found', async () => {
    document.body.innerHTML = '<pre>the block changed shape</pre>'
    const path = join(dir, 'c.png')
    await expect(captureBlanked(page, { path }, { expect: ['enrol token'] })).rejects.toThrow(/no enrol token/)
    expect(page.screenshot).not.toHaveBeenCalled()
    expect(existsSync(path)).toBe(false)
  })
})

// Every capture script goes through the helper, a new one included, so no
// shot can skip it. The two city ones draw a fixture and have no server.
const FIXTURE_ONLY = ['capture-city-devices.mjs', 'capture-city-preview.mjs']
const signedIn = readdirSync(import.meta.dirname).filter(
  (f) => /^capture-.*\.mjs$/.test(f) && !f.endsWith('.test.mjs') && !FIXTURE_ONLY.includes(f),
)
describe('the capture scripts', () => {
  it('are found', () => expect(signedIn.length).toBeGreaterThanOrEqual(5))
  it.each(signedIn)('%s takes no picture past the helper', (name) => {
    const src = readFileSync(join(import.meta.dirname, name), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    expect(src.includes('captureBlanked('), 'uses captureBlanked').toBe(true)
    expect(src.includes('.screenshot('), 'takes a picture directly').toBe(false)
  })
})
