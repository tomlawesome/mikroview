// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 step 13b, "The empty Stream": the filtered-empty reading in a real browser, against a real server, under
// Atlas II (a theme pack's own reading is its scenario's: #1764 split it out).
//
// At 1440 by 900:
//  - a filter that matches nothing (a rule name nothing carries) shows, in the table's `.empty`, a status holding the
//    heading "No lines match", a sentence that names the filter's term ("rule" and its value) and starts "Nothing held"
//    (then "in the last N min" only when the fed lines span a minute or more), and the button "clear the filter"; the old one-line "No events match the current filters." is gone;
//  - the heading and the term are on screen (their boxes are inside the window);
//  - clicking "clear the filter" brings the rows back (at least 100 rows), leaves no filter chip, and leaves focus
//    on the filter box (input.fbtype);
// a screenshot is written to STREAM_EMPTY_SHOTS (default /tmp/stream-empty-shots). It is not posted anywhere.
// The script feeds what it asserts: 520 lines of three actions from 198.51.100.x sources.

import { mkdirSync } from "node:fs";
import {
  session,
  check,
  done,
  api,
  feedRaw,
  goTo,
  waitForStreamRows,
  unfoldStreamFilter,
  leg,
} from "./live-browser.mjs";

const OUT = process.env.STREAM_EMPTY_SHOTS || "/tmp/stream-empty-shots";
mkdirSync(OUT, { recursive: true });

const { page } = await session({ viewport: { width: 1440, height: 900 } });

const ACTIONS = [
  ["A", "accept"],
  ["D", "drop"],
  ["R", "reject"],
];
const lines = Array.from({ length: 520 }, (_, i) => {
  const [code, name] = ACTIONS[i % 3];
  return (
    `firewall,info ${code}|stream-empty-${name}| forward: in:bridge1 out:ether1, connection-state:new, proto TCP (SYN), ` +
    `198.51.100.${1 + (i % 50)}:${40000 + i}->198.51.100.${100 + (i % 20)}:${1000 + (i % 40)}, len 60`
  );
});
feedRaw(...lines);

const STREAM = '.card[data-card="live"]';
const NO_RULE = "no-such-rule-zz";

async function savePrefs(prefs) {
  const res = await api(page.request, "PATCH", "/api/me/preferences", { version: 1, prefs });
  if (res.status !== 204) throw new Error(`PATCH /api/me/preferences answered ${res.status}: ${res.text}`);
}
async function applyTheme(theme) {
  await savePrefs({ uiTheme: theme });
  await page.reload({ waitUntil: "domcontentloaded" });
  // under a pack's leg, until the pack's theme has gone
  await page.waitForFunction((id) => document.documentElement.getAttribute("data-theme") !== id, leg?.id ?? "", { timeout: 15000 });
  await page.waitForSelector("nav.roll-rail, nav.bottom-bar", { timeout: 20000 });
  await goTo(page, "Stream");
  await waitForStreamRows(page, 500, { timeoutMs: 30000 });
  await page.waitForTimeout(1500);
}

async function filterToNothing() {
  await unfoldStreamFilter(page);
  // the strip's own rule field, to which unfoldStreamFilter hands focus
  await page.locator("input.rule").fill(NO_RULE);
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${STREAM} .empty:not(.fbox)`, { timeout: 15000 });
  await page.waitForTimeout(800);
}

// what the empty reading is and where it sits
const reading = () =>
  page.evaluate((root) => {
    const e = document.querySelector(`${root} .empty:not(.fbox)`);
    if (!e) return null;
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height };
    };
    const h = e.querySelector("h1, h2, h3, h4, h5, h6");
    const p = e.querySelector("p");
    const b = [...e.querySelectorAll("button")].find((x) => x.textContent.trim() === "clear the filter");
    return {
      role: h?.closest("[role]")?.getAttribute("role") ?? null,
      text: e.textContent.replace(/\s+/g, " ").trim(),
      heading: h ? h.textContent.trim() : null,
      sentence: p ? p.textContent.replace(/\s+/g, " ").trim() : null,
      hasButton: !!b,
      h: box(h),
      p: box(p),
      b: box(b),
      all: box(e),
    };
  }, STREAM);

const inWindow = (r, vw, vh) =>
  r && r.w > 0 && r.h > 0 && r.left >= -1 && r.right <= vw + 1 && r.top >= -1 && r.bottom <= vh + 1;

async function emptyReading(label, { shot }) {
  await filterToNothing();
  const got = await reading();
  check(got !== null, `${label}: a filter that matches nothing shows the empty reading`);
  if (!got) return;
  check(got.role === "status", `${label}: the empty reading is a status -- got ${got.role}`);
  check(got.heading === "No lines match", `${label}: the heading reads "No lines match" -- got ${JSON.stringify(got.heading)}`);
  check(
    !!got.sentence && /^Nothing held (?:in the last .+ )?has rule .*no-such-rule-zz\./.test(got.sentence),
    `${label}: the sentence names the term -- got ${JSON.stringify(got.sentence)}`,
  );
  check(
    !!got.sentence && /Still following: a line that matches will arrive here\.$/.test(got.sentence),
    `${label}: the sentence says the view is following -- got ${JSON.stringify(got.sentence)}`,
  );
  check(got.hasButton, `${label}: the button "clear the filter" is there`);
  check(!got.text.includes("No events match the current filters."), `${label}: the old one-line reading is gone`);
  check(
    inWindow(got.h, 1440, 900) && inWindow(got.p, 1440, 900),
    `${label}: the heading and the sentence (with the term) are on screen -- got ${JSON.stringify([got.h, got.p])}`,
  );
  await page.screenshot({ path: `${OUT}/${shot}` });

  // the button: rows come back, the chip goes, focus lands on the filter box
  await page.locator(`${STREAM} .empty:not(.fbox) button`, { hasText: "clear the filter" }).click();
  await page.waitForFunction(
    (root) => document.querySelectorAll(`${root} .row`).length >= 100,
    STREAM,
    { timeout: 15000 },
  );
  const after = await page.evaluate((root) => ({
    empty: !!document.querySelector(`${root} .empty:not(.fbox)`),
    chips: document.querySelectorAll(`${root} .fchips .chip, .filterline .fchips .chip`).length,
    focus: document.activeElement?.classList.contains("fbtype") ?? false,
    ruleValue: document.querySelector("input.rule")?.value ?? "",
  }), STREAM);
  check(!after.empty, `${label}: "clear the filter" brings the rows back`);
  check(after.chips === 0 && after.ruleValue === "", `${label}: no filter is left -- got ${JSON.stringify(after)}`);
  check(after.focus, `${label}: focus is on the filter box -- got ${JSON.stringify(after)}`);
}

try {
  await applyTheme("atlas");
  await emptyReading("Atlas II", { shot: "empty-atlas.png" });
} finally {
  await savePrefs({ uiTheme: "atlas" });
}

done();
