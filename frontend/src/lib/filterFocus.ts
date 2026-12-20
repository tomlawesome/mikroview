// SPDX-License-Identifier: AGPL-3.0-only
//
// Moves focus to the filter box without the field menu opening over the rows
// (#1697 13b: "clear the filter" hands focus back, and FilterBar opens its
// menu on focus). FilterBar reads `quietFocus.on` in its focus handler; the
// focus event is synchronous, so the flag is only up for that one call.
// On the phone there is no box: the drawer's Filters button, else the page's
// first heading, so focus never falls back to <body>.

export const quietFocus = { on: false }

export function focusFilterBox(): void {
  const box = document.querySelector<HTMLElement>('input.fbtype')
  const target =
    box ?? document.querySelector<HTMLElement>('.mobile-row .trigger') ?? document.querySelector<HTMLElement>('h1')
  if (!target) return
  if (!target.matches('input, button, a[href], [tabindex]')) target.tabIndex = -1
  quietFocus.on = true
  try {
    target.focus()
  } finally {
    quietFocus.on = false
  }
}
