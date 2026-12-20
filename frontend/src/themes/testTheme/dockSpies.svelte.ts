// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1764 chunk 2: a dock controller of spies (contract section 3, "Deck and BottomBar"). `paneOpen` is
// reactive, as the contract says; `togglePane` flips it.
import { vi } from 'vitest'

export function spyDock(icon: string = 'map') {
  const s = $state({ open: false })
  const release = vi.fn()
  return {
    place: { name: 'Test pane', pane: 'tt-pane', icon },
    attach: vi.fn((_nav: HTMLElement, _blob: HTMLElement) => release),
    fit: vi.fn(),
    get paneOpen() {
      return s.open
    },
    togglePane: vi.fn(() => {
      s.open = !s.open
    }),
    release,
    setOpen(v: boolean) {
      s.open = v
    },
  }
}
export type SpyDock = ReturnType<typeof spyDock>
