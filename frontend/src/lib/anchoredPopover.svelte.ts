// SPDX-License-Identifier: AGPL-3.0-only

import { appState } from './state.svelte'

// The one base for the row-anchored popover stores -- ipLookup,
// portLookup, routerLookup, nameEditor (#1520). Each is a singleton
// driving a single popover mounted at the app root.
//
// What they share is the hold-the-stream guard (#413's "the stream holds
// while you edit", stated once for every row-anchored surface).
// Newest-at-top pushes rows down as events arrive, and a popover
// anchored to a row that keeps moving is hostile. The hold is guarded on
// the anchor, so re-opening for a different token does not take a second
// hold that nothing would release; every way of clearing the anchor
// goes through releaseAnchor(), so the count stays balanced.
export class AnchoredPopover<A extends { x: number; y: number }> {
  anchor = $state<A | null>(null)

  /** Anchors the popover, taking the stream hold if it was closed. */
  protected setAnchor(anchor: A): void {
    if (this.anchor === null) appState.holdStream()
    this.anchor = anchor
  }

  /** Clears the anchor and releases the hold. False if it was not open. */
  protected releaseAnchor(): boolean {
    if (this.anchor === null) return false
    this.anchor = null
    appState.releaseStream()
    return true
  }
}
