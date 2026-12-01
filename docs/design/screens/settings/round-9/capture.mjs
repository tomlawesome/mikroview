// Screenshot round 9's scenes. Dark only -- round 30 (#708) removed the
// theme picker, so there is no light theme in the app to draw.
// Rebuild first (python3 build.py), then run from frontend/:
//   node ../docs/design/screens/settings/round-9/capture.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

const SCENES = ['s1', 's2', 's3', 's4'];
const DIRECTIONS = [
  ['ar', 'ar-list-then-block.html', SCENES],
  ['as', 'as-list-beside-block.html', SCENES],
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1080 }, deviceScaleFactor: 2 });
for (const [letter, file, scenes] of DIRECTIONS) {
  await page.goto('file://' + path.join(here, file));
  // sticky bars ride mid-scene when a scene is taller than the viewport
  // ...and so does AS's block, which rides beside the list: pinned to the
  // top of its column here so the shot shows it where a reader starts
  await page.addStyleTag({ content: '.concept, .scene-tag, .side { position: static !important; }' });
  await page.waitForTimeout(600);
  for (const scene of scenes) {
    const el = page.locator('#' + scene);
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await el.screenshot({ path: path.join(here, 'shots', `${letter}-${scene}-dark.png`) });
    console.log(`${letter}-${scene}-dark.png`);
  }
}
await browser.close();
