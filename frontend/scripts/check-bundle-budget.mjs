// SPDX-License-Identifier: AGPL-3.0-only
//
// CI size budget for the shipped JS bundle (#462).
//
// README.md quotes the bundle's size, and that figure went 3-5x stale
// before anything caught it (#382) -- nothing measured the build, so
// nobody noticed it drift. This script measures the real build output on
// every CI run and fails when it grows past budget, so a bundle that has
// outgrown the README is caught at the PR that grew it rather than
// noticed later by someone reading the number and doubting it.
//
// Gated on gzip only, not raw -- see #462: gzip is what an operator's
// connection actually carries, and a single budget is one less number to
// keep in sync than two (a change that compresses unusually badly is
// still caught, just via the gzip figure rather than a second budget).
//
// BUDGET_BYTES is the gzip-compressed size, in bytes, of the JavaScript
// the built index.html loads at start-up: the entry, any other script
// tag and every modulepreload file, each gzipped at level 9. Until #1414 it was
// dist/assets/index-*.js alone, which held everything; once Settings
// loaded on demand, Rollup moved shared code into a second start-up
// file that the old measure would have missed. History: set to 92,000 on #462 (2026-08-21),
// ~15% headroom over the then-current bundle. Reset to 200,000 by the
// owner's decision on #482 (2026-08-23, docs/decisions/ui-framework.md):
// the gate is a tripwire against drift, not a design ceiling, and the
// v0.4.0 interface reshape builds against room rather than a number
// derived from the interface it replaces. Re-derived the original way on
// #910 (2026-09-03), the reshape having shipped as v0.4.0 on 2026-08-25:
// the bundle then measured 201,044 bytes gzipped (666,551 raw), and
// 201,044 + ~15% is 230,000. Re-derived again on #1249 (2026-09-23),
// which added the `qrcode` package for TOTP enrolment's QR code: the
// bundle then measured 230,235 bytes gzipped (780,756 raw) -- already
// over the old 230,000 gate -- and 230,235 + ~15% is 265,000. Raised
// to 300,000 by the owner's decision on #1360 (2026-10-02): the
// blocklist builder took the bundle to 265,556 bytes gzipped (897,943
// raw), and the owner set a round figure rather than trim first --
// ~13% headroom, in line with the ~15% used before. #1414 then
// trimmed the bundle and left the budget where it was.
//
// Raise this only alongside a stated reason in the commit that does so,
// and update docs/features.md's "UI" bullet (the shipped-bundle figure)
// in the same change -- otherwise raising the budget just relocates the
// drift this check exists to close off. Do not "tidy" it down to match
// whatever the bundle happens to measure today; that would turn the
// very next legitimate feature PR into a spurious CI failure.
const BUDGET_BYTES = 300_000

import { readFileSync, existsSync } from 'node:fs'
import { gzipSync, constants as zlibConstants } from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.join(here, '..', 'dist')

// An absent build is a failure, not a skip. A check that quietly passes
// when its input is missing would report green having measured nothing.
if (!existsSync(distDir)) {
  console.error(
    `${distDir} does not exist -- the frontend has not been built.\n` +
      'This check needs a real build to measure. Run `npm run build` ' +
      '(inside frontend/) before this script, or `make frontend` from ' +
      'the repo root.',
  )
  process.exit(1)
}

const html = readFileSync(path.join(distDir, 'index.html'), 'utf8')
const tags = html.match(/<(?:script|link)\b[^>]*>/g) ?? []
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
const entries = tags.filter((t) => attr(t, 'type') === 'module').map((t) => attr(t, 'src'))
const classic = tags.filter((t) => attr(t, 'src') && attr(t, 'type') !== 'module').map((t) => attr(t, 'src'))
const preloads = tags.filter((t) => attr(t, 'rel') === 'modulepreload').map((t) => attr(t, 'href'))
if (entries.length !== 1 || !/^\/assets\/index-.*\.js$/.test(entries[0] ?? '')) {
  console.error(
    `Expected dist/index.html to load exactly one /assets/index-*.js module, found: ${entries.join(', ') || 'none'}.\n` +
      'The build output shape changed -- update this script to find the ' +
      'right files before trusting its result.',
  )
  process.exit(1)
}

let rawBytes = 0
let gzipBytes = 0
for (const url of [...entries, ...classic, ...preloads]) {
  const raw = readFileSync(path.join(distDir, url))
  const gzipped = gzipSync(raw, { level: zlibConstants.Z_BEST_COMPRESSION }).length
  console.log(`${url}: ${raw.length} bytes raw, ${gzipped} bytes gzipped`)
  rawBytes += raw.length
  gzipBytes += gzipped
}
console.log(`Start-up JavaScript: ${rawBytes} bytes raw, ${gzipBytes} bytes gzipped`)

if (gzipBytes > BUDGET_BYTES) {
  console.error(
    `\nJS bundle budget exceeded: ${gzipBytes} bytes gzipped > ${BUDGET_BYTES} byte budget ` +
      `(${rawBytes} bytes raw).\n\n` +
      'Either bring the bundle back under budget, or -- if the growth is ' +
      'deliberate -- raise BUDGET_BYTES at the top of this file with a ' +
      "stated reason, and update docs/features.md's shipped-bundle figure " +
      '(the "UI" bullet) to the new measurement in the same PR. ' +
      'A budget raised without updating docs/features.md just moves the drift ' +
      'this check exists to catch.',
  )
  process.exit(1)
}

console.log(`Within budget (${BUDGET_BYTES} bytes gzipped).`)
