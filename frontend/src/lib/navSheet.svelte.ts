// SPDX-License-Identifier: AGPL-3.0-only
//
// The phone navigation's half-sheet: which group it shows, or null. BottomBar.svelte draws it; the bar's own buttons
// and a theme's dock (themes/ThemeDock.svelte) both raise it. One pushed history entry per open sheet, so one Back
// press always leaves it, however many groups were tapped along the way.
class NavSheetState {
  open = $state<string | null>(null)

  raise(name: string): void {
    this.open = name
    if (history.state?.mvSheet) history.replaceState({ mvSheet: name }, '')
    else history.pushState({ mvSheet: name }, '')
  }

  /** Every way out but the browser's own Back, whose popstate only clears `open`. */
  close(): void {
    if (this.open === null) return
    this.open = null
    if (history.state?.mvSheet) history.back()
  }
}

export const navSheet = new NavSheetState()
