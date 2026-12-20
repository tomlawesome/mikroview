// SPDX-License-Identifier: AGPL-3.0-only
//
// #1722: Stream rows skip rendering offscreen (content-visibility: auto, contain-intrinsic-size), under Atlas II (a
// theme pack's own half is its scenario's, #1764).
// 520 rows are fed. At 1440 by 900, it checks:
//  - every row is still in the DOM (no list windowing: Ctrl+F and the scrollbar are unchanged);
//  - a row far below the fold computes content-visibility: auto and is skipped (checkVisibility with
//    contentVisibilityAuto is false for its cell), while one on screen is not;
//  - the compositor layers with the 520 fed rows in the table are at most LAYER_CAP (the accepted built result plus a small margin);
//  - the Time cell is still sticky at the left edge and the Rule cell at the right after a sideways scroll, and the
//    scroll position of the body is unchanged by a row coming into view (the scrollbar does not jump: the
//    intrinsic size matches the row height, scrollHeight drifting under 1px a row).
// Not checked here: layout objects walked (a trace figure, taken by hand on #1714).

import { session, check, done, api, feedRaw, goTo, waitForStreamRows, leg } from "./live-browser.mjs";

// The accepted built result (decision 49a, note on #1722): layers fell from about 254 to 147 under Atlas II (42% fewer),
// measured with about 100 rows. The cap adds a small margin for run-to-run noise: Atlas II 147 + 5. A theme pack's
// cap is its own scenario's (#1764).
const LAYER_CAP = { atlas: 152 };
// scrollHeight may move by under this many px a row once every row has been seen (a 38.6px vs 28px intrinsic-height
// mistake is 10px a row; rounding noise is well under 1)
const DRIFT_PER_ROW = 1;
const STREAM = '.card[data-card="live"]';
const { page } = await session({ viewport: { width: 1440, height: 900 } });

const lines = Array.from(
  { length: 520 },
  (_, i) =>
    `firewall,info A|rowskip-${i}| forward: in:bridge1 out:ether1, connection-state:new, proto TCP (SYN), ` +
    `198.51.100.${1 + (i % 50)}:${40000 + i}->198.51.100.${100 + (i % 20)}:${1000 + (i % 40)}, len 60`,
);
feedRaw(...lines);

async function open(theme) {
  const prefs = { uiTheme: theme };
  const res = await api(page.request, "PATCH", "/api/me/preferences", { version: 1, prefs });
  if (res.status !== 204) throw new Error(`PATCH /api/me/preferences answered ${res.status}: ${res.text}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    // under a pack's leg, until the pack's theme has gone
    (id) => document.documentElement.getAttribute("data-theme") !== id,
    leg?.id ?? "",
    { timeout: 15000 },
  );
  await page.waitForSelector("nav.roll-rail, nav.bottom-bar", { timeout: 20000 });
  await goTo(page, "Stream");
  await waitForStreamRows(page, 500, { timeoutMs: 30000 });
  await page.waitForTimeout(1500);
}

async function layerCount() {
  const cdp = await page.context().newCDPSession(page);
  let layers = null;
  cdp.on("LayerTree.layerTreeDidChange", (e) => {
    if (e.layers) layers = e.layers;
  });
  await cdp.send("DOM.enable");
  await cdp.send("LayerTree.enable");
  // a scroll and a hover make the tree report
  await page.evaluate((root) => {
    const b = document.querySelector(`${root} .grid-body`);
    b.scrollTop = 40;
  }, STREAM);
  await page.waitForTimeout(800);
  await cdp.send("LayerTree.disable");
  await cdp.detach();
  if (layers === null) return null;
  return layers.length;
}

for (const theme of ["atlas"]) {
  await open(theme);
  const label = "Atlas II";
  const info = await page.evaluate((root) => {
    const body = document.querySelector(`${root} .grid-body`);
    const rows = [...document.querySelectorAll(`${root} .row`)];
    const cellOf = (r) => r.querySelector(".cell.time") || r.querySelector(".cell");
    const first = rows[0];
    const last = rows[rows.length - 1];
    const vis = (el) => el.checkVisibility({ contentVisibilityAuto: true });
    return {
      rows: rows.length,
      cv: getComputedStyle(last).contentVisibility,
      cis: getComputedStyle(last).containIntrinsicSize,
      firstShown: vis(cellOf(first)),
      lastSkipped: !vis(cellOf(last)),
      scrollable: body.scrollHeight > body.clientHeight,
    };
  }, STREAM);
  check(info.rows >= 500, `${label}: all rows are in the DOM (no windowing) -- ${info.rows}`);
  check(info.cv === "auto", `${label}: a row computes content-visibility: auto -- got ${info.cv}`);
  check(/\d/.test(info.cis) && info.cis !== "none", `${label}: a row has a contain-intrinsic-size -- got ${info.cis}`);
  check(info.firstShown, `${label}: a row on screen is rendered`);
  check(info.lastSkipped, `${label}: a row far below the fold is skipped`);

  // the scrollbar does not jump: bring the middle into view, then the last rows; scrollHeight moves by under 1px a row
  const jump = await page.evaluate(async (root) => {
    const body = document.querySelector(`${root} .grid-body`);
    const rows = document.querySelectorAll(`${root} .row`).length;
    const before = body.scrollHeight;
    body.scrollTop = body.scrollHeight / 2;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    body.scrollTop = body.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const after = body.scrollHeight;
    body.scrollTop = 0;
    return { rows, drift: Math.abs(after - before) };
  }, STREAM);
  check(jump.drift <= jump.rows * DRIFT_PER_ROW, `${label}: the scrollable height after seeing every row is within ${DRIFT_PER_ROW}px a row -- drift ${jump.drift}px`);

  // sticky Time and Rule cells stay at the edges after a sideways scroll
  const sticky = await page.evaluate(async (root) => {
    const body = document.querySelector(`${root} .grid-body`);
    body.scrollLeft = 200;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const b = body.getBoundingClientRect();
    const t = document.querySelector(`${root} .row .cell.time`)?.getBoundingClientRect();
    const r = document.querySelector(`${root} .row .cell.rule`)?.getBoundingClientRect();
    const out = { scrollable: body.scrollWidth > body.clientWidth, t: t && Math.round(t.left - b.left), r: r && Math.round(b.right - r.right) };
    body.scrollLeft = 0;
    return out;
  }, STREAM);
  if (sticky.scrollable) {
    check(sticky.t !== null && sticky.t <= 1, `${label}: the Time cell holds the left edge after a sideways scroll -- ${sticky.t}px in`);
    check(sticky.r !== null && sticky.r <= 17, `${label}: the Rule cell holds the right edge (within the scrollbar) -- ${sticky.r}px in`);
  } else console.log(`${label}: the table does not scroll sideways at 1440; sticky not exercised`);

  const layers = await layerCount();
  check(layers !== null, `${label}: a layerTreeDidChange event arrived, so the layer count is real`);
  console.log(`${label}: ${layers} compositor layers with ${info.rows} rows (cap ${LAYER_CAP[theme]})`);
  check(layers !== null && layers <= LAYER_CAP[theme], `${label}: at most ${LAYER_CAP[theme]} compositor layers -- got ${layers}`);
}
await done();
