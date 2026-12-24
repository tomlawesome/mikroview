// SPDX-License-Identifier: AGPL-3.0-only

// Reactive viewport-width breakpoint (issue #85): a single shared
// matchMedia listener, rather than every component that needs to know
// "are we at phone width" wiring its own resize handler. 700px matches
// the breakpoint issue #85 itself specifies -- narrow enough that the
// desktop LiveTable grid's fixed-width columns (time/device/action/...)
// no longer fit without horizontal scrolling, which is the actual
// layout problem this exists to detect, not a generic "mobile" guess.
const MOBILE_BREAKPOINT = 700

// A second, wider breakpoint (#1150): a desktop window narrow enough
// that a wide table's controls no longer fit beside its content, while
// still being nothing like a phone. 1366x768 is a desktop width and
// stays in scope of #635's desktop-first ruling -- what fails there is
// the column count, not the platform. The docket's verdict chips are the
// first user: below this they move into the row's drawer rather than
// being pushed off the right edge.
const NARROW_BREAKPOINT = 1300

// An environment with no matchMedia (a bare test DOM) reads as wide, with nothing to listen to.
const media = (width: number) => (typeof window.matchMedia === 'function' ? window.matchMedia(`(max-width: ${width}px)`) : null)

class ViewportState {
  isMobile = $state(media(MOBILE_BREAKPOINT)?.matches ?? false)
  isNarrow = $state(media(NARROW_BREAKPOINT)?.matches ?? false)

  constructor() {
    media(MOBILE_BREAKPOINT)?.addEventListener('change', (e) => {
      this.isMobile = e.matches
    })
    media(NARROW_BREAKPOINT)?.addEventListener('change', (e) => {
      this.isNarrow = e.matches
    })
  }
}

export const viewportState = new ViewportState()
