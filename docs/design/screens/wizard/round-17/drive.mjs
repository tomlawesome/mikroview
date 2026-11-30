// Capture round 17: every scene of both directions, as still scenes
// (?scene=…), then live runs to prove the acts work.
// Run from frontend/:  node ../docs/design/screens/wizard/round-17/drive.mjs
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(process.cwd(), 'package.json'))
const { chromium } = require('playwright')
let executablePath; try { chromium.executablePath() } catch { executablePath = '/opt/pw-browsers/chromium' }
const browser = await chromium.launch(executablePath ? { executablePath } : {})
const errors = []
const PASTE = ['paste-before', 'paste-copied', 'timer-early', 'timer-mid', 'timer-late', 'timer-past', 'timer-shown', 'enrol-landed', 'paste-arrived']
const SHOTS = [
  ['au-dial', ['drop-closed', 'drop-unfolded', 'drop-opened', 'reenrol', ...PASTE, 'stand']],
  ['av-bar', PASTE],
]
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
let cur = ''
page.on('pageerror', e => errors.push(`${cur} pageerror: ${e.message}`))
page.on('console', m => { if (m.type() === 'error') errors.push(`${cur} console: ${m.text()}`) })
page.on('dialog', x => x.accept())
let n = 0
const noScroll = async () => { if (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 1)) errors.push(`${cur}: the page scrolls`) }
for (const [d, scenes] of SHOTS) for (const s of scenes) {
  cur = `${d} ${s}`
  await page.goto('file://' + path.join(here, d + '.html') + '?scene=' + s); await page.waitForTimeout(700)
  await noScroll()
  await page.screenshot({ path: path.join(here, 'shots', `${d}-${s}.png`) }); n++
}
// a laptop's height: the timer and the block's line must fit without the page scrolling
await page.setViewportSize({ width: 1366, height: 768 })
for (const d of ['au-dial', 'av-bar']) for (const s of ['paste-copied', 'timer-past']) {
  cur = `${d} ${s} 1366x768`
  await page.goto('file://' + path.join(here, d + '.html') + '?scene=' + s); await page.waitForTimeout(700)
  await page.addStyleTag({ content: '.proto-bar { display: none }' })
  await noScroll()
  await page.screenshot({ path: path.join(here, 'shots', `${d}-${s}-1366x768.png`) }); n++
}
await page.setViewportSize({ width: 1600, height: 1000 })
// live: step 1 to arrival, the timer running on the way
for (const d of ['au-dial', 'av-bar']) {
  cur = `${d} live`
  await page.goto('file://' + path.join(here, d + '.html')); await page.waitForTimeout(500)
  await page.fill('[data-field=name]', 'rb5009'); await page.fill('[data-field=addr]', '198.51.100.1')
  await page.click('[data-act=set][data-q=push][data-v=yes]'); await page.click('[data-act=set][data-q=backup][data-v=yes]')
  await page.click('[data-act=db-unfold]'); await page.fill('[data-field=dbpass]', 'correct horse'); await page.press('[data-field=dbpass]', 'Enter'); await page.waitForTimeout(100)
  if (!(await page.textContent('#body')).includes('The drop box is open on port 2222')) errors.push(`${cur}: the drop box did not open`)
  await page.click('[data-act=router-next]'); await page.waitForTimeout(100)
  await page.fill('[data-field=pass]', 'correct horse'); await page.press('[data-field=pass]', 'Enter'); await page.waitForTimeout(200)
  const order = await page.evaluate(() => { const t = document.querySelector('#body .track'), p = document.querySelector('#body pre.script'); return t && p ? !!(t.compareDocumentPosition(p) & 4) : null })
  if (order !== true) errors.push(`${cur}: the track is not above the block before Copy`)
  if (!(await page.textContent('#body pre.script')).trim().startsWith('{')) errors.push(`${cur}: the block is not wrapped`)
  await page.click('[data-act=r17-copy]'); await page.waitForTimeout(300)
  for (const want of ['terminal', 'Copy again']) if (!(await page.textContent('#body')).includes(want)) errors.push(`${cur}: after Copy, "${want}" is not on screen`)
  if (!(await page.$('#foot button:has-text("Back")'))) errors.push(`${cur}: after Copy there is no Back`)
  await page.waitForTimeout(1500)
  if (!(await page.$('#body .tm.run'))) errors.push(`${cur}: no timer running after the certificate`)
  if (!(await page.$('[data-act=r17-show]'))) errors.push(`${cur}: after the first arrival the block cannot be shown again`)
  await page.waitForTimeout(3500)
  if (!(await page.$('#body .tm.landed'))) errors.push(`${cur}: the timer did not stop when the enrol line landed`)
  await page.waitForTimeout(3000)
  if (!(await page.textContent('#body')).includes('rb5009 is sending')) errors.push(`${cur}: never arrived`)
  if (!(await page.$('.wclose'))) errors.push(`${cur}: no Close in the bar`)
  cur = `${d} live, late`
  await page.goto('file://' + path.join(here, d + '.html') + '?scene=paste-before&late'); await page.waitForTimeout(400)
  await page.evaluate(() => document.documentElement.classList.remove('still'))
  await page.click('[data-act=r17-copy]'); await page.waitForTimeout(17500)
  if (!(await page.$('#body .tm.over'))) errors.push(`${cur}: past the figure the timer did not say so`)
  if (!(await page.textContent('#body')).includes('What to check')) errors.push(`${cur}: past the figure there are no checks`)
}
await browser.close()
console.log(n + ' shots'); console.log(errors.length ? errors.join('\n') : 'no errors')
process.exit(errors.length ? 1 : 0)
