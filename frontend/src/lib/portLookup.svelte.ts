// SPDX-License-Identifier: AGPL-3.0-only

import { lookupPort, type PortInfo } from './commonPorts'
import { AnchoredPopover } from './anchoredPopover.svelte'

interface Anchor {
  port: number
  x: number
  y: number
}

// Drives the single PortLookupPopover instance mounted at the app root
// (see App.svelte) -- same singleton-plus-trigger-button shape as
// lib/ipLookup.svelte.ts, minus the async loading/error states, since this
// is a synchronous local lookup rather than a network call.
class PortLookupState extends AnchoredPopover<Anchor> {
  results = $state<PortInfo[]>([])

  open(port: number, rect: DOMRect) {
    this.setAnchor({ port, x: rect.left, y: rect.bottom })
    this.results = lookupPort(port) ?? []
  }

  close() {
    this.releaseAnchor()
  }
}

export const portLookupState = new PortLookupState()
