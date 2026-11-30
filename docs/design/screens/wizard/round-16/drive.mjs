// Capture round 16: every scene of every direction, as still scenes
// (?scene=…), then one live run to prove the acts work.
// Run from frontend/:  node ../docs/design/screens/wizard/round-16/drive.mjs
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(process.cwd(), 'package.json'))
const { chromium } = require('playwright')
let executablePath; try { chromium.executablePath() } catch { executablePath = '/opt/pw-browsers/chromium' }
const browser = await chromium.launch(executablePath ? { executablePath } : {})
const errors = []
const DROP = ['drop-closed', 'drop-unfolded', 'drop-opened', 'reenrol']
const PASTE = ['paste-before', 'paste-copied', 'paste-long', 'paste-first', 'paste-first-long', 'paste-first-shown', 'paste-arrived']
const SHOTS = [
  ['ao-one-box', DROP], ['ap-form-row', DROP],
  ['aq-track-joins', PASTE], ['ar-instruction-at-copy', PASTE],
  ['today', ['drop-closed', 'drop-unfolded', 'drop-opened', 'paste-before', 'paste-copied', 'stand']],
  ['as-finished-green', ['stand']], ['at-lane-blue', ['stand']],
]
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
let cur = ''
page.on('pageerror', e => errors.push(`${cur} pageerror: ${e.message}`))
page.on('console', m => { if (m.type() === 'error') errors.push(`${cur} console: ${m.text()}`) })
page.on('dialog', x => x.accept())
let n = 0
for (const [d, scenes] of SHOTS) for (const s of scenes) {
  cur = `${d} ${s}`
  await page.goto('file://' + path.join(here, d + '.html') + '?scene=' + s)
  await page.waitForTimeout(700)
  // nothing may run off the body or under the footer
  const over = await page.evaluate(() => { const b = document.querySelector('#body'); return b.scrollHeight - b.clientHeight })
  if (over > 0) errors.push(`${cur}: the body scrolls by ${over}px at 1600×1000`)
  await page.screenshot({ path: path.join(here, 'shots', `${d}-${s}.png`) }); n++
}
// a laptop's height: the densest scene of each paste direction must still fit without the page scrolling
await page.setViewportSize({ width: 1366, height: 768 })
for (const d of ['aq-track-joins', 'ar-instruction-at-copy']) {
  cur = `${d} paste-copied 1366x768`
  await page.goto('file://' + path.join(here, d + '.html') + '?scene=paste-copied'); await page.waitForTimeout(700)
  await page.addStyleTag({ content: '.proto-bar { display: none }' })   // the prototype's own controls, not part of the screen
  const over = await page.evaluate(() => { const b = document.querySelector('#body'); return b.scrollHeight - b.clientHeight })
  if (over > 0) errors.push(`${cur}: the body scrolls by ${over}px`)
  await page.screenshot({ path: path.join(here, 'shots', `${d}-paste-copied-1366x768.png`) }); n++
}
await page.setViewportSize({ width: 1600, height: 1000 })
// live: the acts work, in both redrawn steps
for (const d of ['ap-form-row', 'ar-instruction-at-copy']) {
  cur = `${d} live`
  await page.goto('file://' + path.join(here, d + '.html')); await page.waitForTimeout(500)
  await page.fill('[data-field=name]', 'rb5009'); await page.fill('[data-field=addr]', '198.51.100.1')
  await page.click('[data-act=set][data-q=push][data-v=yes]'); await page.click('[data-act=set][data-q=backup][data-v=yes]')
  await page.click('[data-act=db-unfold]')
  if (!(await page.$eval('[data-act=db-open]', b => b.disabled))) errors.push(`${cur}: Open was free with no password`)
  await page.fill('[data-field=dbpass]', 'correct horse'); await page.press('[data-field=dbpass]', 'Enter'); await page.waitForTimeout(100)
  if (!(await page.textContent('#body')).includes('The drop box is open on port 2222')) errors.push(`${cur}: the drop box did not open`)
  if (!(await page.textContent('#body')).includes('Your first router')) errors.push(`${cur}: Enter in the drop box password left step 1`)
  await page.click('[data-act=router-next]'); await page.waitForTimeout(100)
  await page.fill('[data-field=pass]', 'correct horse'); await page.press('[data-field=pass]', 'Enter'); await page.waitForTimeout(200)
  await page.click('[data-act=copy]'); await page.waitForTimeout(400)
  for (const want of ['terminal', 'Copy again']) if (!(await page.textContent('#body')).includes(want)) errors.push(`${cur}: after Copy, "${want}" is not on screen`)
  if (!(await page.$('#body pre.script'))) errors.push(`${cur}: after Copy the block is gone`)
  if (!(await page.$('#foot button:has-text("Back")'))) errors.push(`${cur}: after Copy there is no Back`)
  await page.click('[data-act=r16-again]')
  await page.waitForTimeout(2800)   // the certificate, at the prototype's 4×
  if (await page.$('#foot [data-act=r16-back]')) errors.push(`${cur}: Back still offered after the router answered`)
  if (!(await page.$('[data-act=r16-show]'))) errors.push(`${cur}: after the first arrival the block cannot be shown again`)
  await page.waitForTimeout(6500)
  if (!(await page.textContent('#body')).includes('rb5009 is sending')) errors.push(`${cur}: never arrived`)
  if (!(await page.$('.wclose'))) errors.push(`${cur}: no Close in the bar`)
}
await page.close()
console.log(`${n} shots`)
console.log(errors.length ? errors.join('\n') : 'no errors')
await browser.close()
process.exit(errors.length ? 1 : 0)
