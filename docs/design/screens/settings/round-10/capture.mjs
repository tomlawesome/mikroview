// Screenshot round 10's scenes. Dark only: the app has one theme.
// Rebuild first (python3 build.py), then run from frontend/:
//   node ../docs/design/screens/settings/round-10/capture.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

const SCENES = ['s1', 's2', 's3', 's4'];
const DIRECTIONS = [
  ['ba', 'ba-one-line-that-opens.html'],
  ['bb', 'bb-the-inside-list.html'],
  ['bc', 'bc-only-when-a-router-disagrees.html'],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1080 }, deviceScaleFactor: 2 });
for (const [letter, file] of DIRECTIONS) {
  await page.goto('file://' + path.join(here, file));
  // sticky bars ride mid-scene when a scene is taller than the viewport
  await page.addStyleTag({ content: '.concept, .scene-tag { position: static !important; }' });
  await page.waitForTimeout(400);
  for (const scene of SCENES) {
    const el = page.locator('#' + scene);
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await el.screenshot({ path: path.join(here, 'shots', `${letter}-${scene}-dark.png`) });
    console.log(`${letter}-${scene}-dark.png`);
  }
}
await browser.close();
