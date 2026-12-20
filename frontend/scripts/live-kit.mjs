// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (spec 1763 sections 4 and 11, rule 4): the app's live helpers a theme pack's scenarios may use, and no
// others. scripts/run-scenarios.sh exports MV_LIVE_KIT as this file's absolute path, so a pack's live/live-*.mjs
// imports it from its environment: `await import(process.env.MV_LIVE_KIT)`. The list is pinned by
// guards/themeLegs.test.ts. `leg` is { id, variant, traits }, null on the plain pass.

export {
  REQUESTED_WITH,
  URL_BASE,
  api,
  check,
  completeSecondFactor,
  done,
  feedInternalRecon,
  feedPortScan,
  feedRaw,
  feedSyslog,
  goTo,
  leg,
  openAccountMenu,
  push,
  session,
  tokenMint,
  unfoldStreamFilter,
  waitForSettle,
  waitForStreamRows,
} from './live-browser.mjs'
