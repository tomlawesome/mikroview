// Screenshot round 6's scenes. Run from frontend/:
//   node ../docs/design/screens/navigation/round-6/capture.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = require('playwright');

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
await page.goto('file://' + path.join(here, 'index.html'));
await page.waitForTimeout(1600);
for (const scene of ['s1', 's2', 's3']) {
  const el = page.locator('#' + scene);
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await el.screenshot({ path: path.join(here, 'shots', `r6-${scene}-dark.png`) });
  const chips = await el.locator('.chip').allTextContents();
  console.log(`r6-${scene}-dark.png  ${chips.join(' | ')}`);
}
await browser.close();
