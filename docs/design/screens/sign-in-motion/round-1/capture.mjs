// Films every scene of the round and writes one contact sheet per scene
// into shots/. Each scene is played five times slower than life (the
// pages' own k factor) and photographed at the listed moments; every
// frame is labelled with the scene time it was really taken at, in
// milliseconds after the trigger, so a sheet reads like the frame record
// on #1573. Motion shows in a row of stills, not in one, which is why a
// round about motion keeps sheets rather than single shots.
// Run from frontend/ (for its Playwright):
//   node ../docs/design/screens/sign-in-motion/round-1/capture.mjs [name-filter]
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(process.cwd(), 'package.json'))
const { chromium } = require('playwright')
const K = 5
const PAGES = { ao: 'ao-fade.html', ap: 'ap-let-go.html', aq: 'aq-wordmark.html' }
const NAMES = { ao: 'AO · Fade', ap: 'AP · Let go', aq: 'AQ · The wordmark travels' }
const SCENE = { cold: 'Cold load', wrong: 'Wrong password', code: 'Password → code', recovery: 'Recovery code instead', app: 'Code → app', out: 'Sign out' }

const T = {
  cold: [0, 300, 590, 620, 700, 760, 800, 860, 950, 1050, 1200, 1400, 1700, 2400],
  wrong: [0, 60, 150, 240, 270, 300, 340, 400, 480, 560, 700, 900],
  wrongSlow: [0, 200, 380, 450, 520, 700, 1590, 1620, 1700, 1800, 2000, 2300],
  code: [0, 150, 240, 265, 290, 320, 370, 400, 440, 480, 560, 680, 800, 1000],
  recovery: [0, 40, 80, 115, 130, 170, 220, 300, 400],
  app: [0, 150, 260, 350, 450, 600, 800, 1000, 1070, 1100, 1150, 1200, 1260, 1330, 1400, 1500, 1580, 1650, 1900, 2400],
  appSlow: [0, 420, 1000, 1590, 1700, 1900, 2300, 2700, 3090, 3150, 3250, 3400, 3700, 3900, 4190, 4250, 4350, 4500, 4800, 5100],
  out: [0, 60, 120, 140, 200, 280, 360, 440, 520, 600, 700, 800, 900, 1000, 1150, 1300, 1600],
}
// the four stills on each direction's card: the door, two moments of the
// handover, the app whole. Each direction takes a different time to finish.
const CARD = { ao: [1040, 1160, 1260, 1450], ap: [1040, 1200, 1420, 2000], aq: [1040, 1250, 1500, 2300] }
// name, direction page, scene, mode, extra flags, frame times, sheet title
const RUNS = []
const add = (name, dir, scene, mode, flags, times, title, cols = 4) => RUNS.push({ name, dir, scene, mode, flags, times, title, cols })
for (const s of ['cold', 'wrong', 'code', 'recovery', 'app', 'out']) add(`today-${s}`, 'ao', s, 'today', '', T[s], `Today · ${SCENE[s]}`)
add('today-app-slow', 'ao', 'app', 'today', '&slow', T.appSlow, 'Today · Code → app, slow server')
for (const s of ['wrong', 'code', 'recovery']) add(`all-${s}`, 'ao', s, 'proposed', '', T[s], `All three · ${SCENE[s]}`)
add('all-wrong-slow', 'ao', 'wrong', 'proposed', '&slow', T.wrongSlow, 'All three · Wrong password, slow server')
for (const d of ['ao', 'ap', 'aq']) {
  for (const s of ['cold', 'app', 'out']) add(`${d}-${s}`, d, s, 'proposed', '', T[s], `${NAMES[d]} · ${SCENE[s]}`)
  add(`${d}-card`, d, 'app', 'proposed', '', CARD[d], '', 2)
  add(`${d}-app-slow`, d, 'app', 'proposed', '&slow', T.appSlow, `${NAMES[d]} · Code → app, slow server`)
}
for (const s of ['cold', 'code', 'app', 'out']) add(`reduced-${s}`, 'ap', s, 'proposed', '&rm', T[s], `Reduced motion (all three) · ${SCENE[s]}`)

const filter = process.argv[2]
const browser = await chromium.launch().catch(() => chromium.launch({ executablePath: '/opt/pw-browsers/chromium' }))
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
const sheetPage = await ctx.newPage()
fs.mkdirSync(path.join(here, 'shots'), { recursive: true })
const problems = []

for (const run of RUNS) {
  if (filter && !run.name.includes(filter)) continue
  const page = await ctx.newPage()
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${run.name}: console ${m.type()}: ${m.text()}`) })
  page.on('pageerror', e => problems.push(`${run.name}: page error: ${e.message}`))
  const url = pathToFileURL(path.join(here, PAGES[run.dir])).href + `?scene=${run.scene}&mode=${run.mode}&k=${K}&norest${run.flags}`
  const frames = []
  try {
  await page.goto(url)
  await page.waitForFunction(() => window.__mark > 0, null, { timeout: 8000 })
  for (const t of run.times) {
    await page.waitForFunction(ms => performance.now() - window.__mark >= ms, t * K, { polling: 'raf' })
    const a = await page.evaluate(() => performance.now() - window.__mark)
    // the stage only: the prototype's own bar is not part of the design
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 1280, height: 732 } })
    const b = await page.evaluate(() => performance.now() - window.__mark)
    frames.push({ at: Math.round((a + b) / 2 / K), png: png.toString('base64') })
  }
  } catch (e) { problems.push(`${run.name}: ${e.message.split('\n')[0]}`) }
  await page.close()
  if (!frames.length) continue
  const cells = frames.map(f => `<figure><figcaption>+${f.at} ms</figcaption><img src="data:image/png;base64,${f.png}"></figure>`).join('')
  await sheetPage.setContent(`<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; padding: 14px; background: #14171f; color: #e9eefb; font: 13px system-ui, sans-serif; width: ${run.cols * 492 - 12}px; }
    h1 { font-size: 17px; margin: 0 0 12px; font-weight: 600; } h1 span { color: #97a4c4; font-weight: 400; }
    .grid { display: grid; grid-template-columns: repeat(${run.cols}, 480px); gap: 12px 12px; }
    figure { margin: 0; } figcaption { font: 600 13px ui-monospace, monospace; color: #e8b05a; margin-bottom: 3px; }
    img { display: block; box-sizing: border-box; width: 480px; border: 1px solid #2a3145; }
  </style>${run.title ? `<h1>${run.title} <span>— stills, milliseconds after the trigger</span></h1>` : ''}<div class="grid">${cells}</div>`)
  await sheetPage.locator('img').last().evaluate(i => i.decode())
  // the sheet and nothing under it: a short sheet must not carry the rest of the viewport
  const box = await sheetPage.evaluate(() => { const r = document.body.getBoundingClientRect(); return { x: 0, y: 0, width: Math.ceil(r.width), height: Math.ceil(r.height) } })
  await sheetPage.screenshot({ path: path.join(here, 'shots', `${run.name}.png`), fullPage: true, clip: box })
  console.log(`${run.name}: ${frames.map(f => f.at).join(' ')}`)
}
await browser.close()
if (problems.length) { console.log('PROBLEMS:\n' + problems.join('\n')); process.exit(1) }
console.log('no console errors')
