// SPDX-License-Identifier: AGPL-3.0-only
//
// ai/mikroview#1810: where the status parts are drawn. A theme with a dock may give `statusInHeadQuery`; while it
// matches they ride in the page's title row (SceneBar) and the dock is not handed them (ThemeDock). Call during a
// component's setup: it listens with matchMedia and lets go when the theme changes or the component ends.
import { themeLoader } from './loader.svelte'
import { themeDockPart } from './dockPart.svelte'

export function statusInHead(): { readonly value: boolean } {
  let matches = $state(false)
  // no dock component, no query: the parts stay where they were
  const query = $derived(themeDockPart() ? themeLoader.parts?.statusInHeadQuery : undefined)
  $effect(() => {
    if (!query || typeof matchMedia !== 'function') {
      matches = false
      return
    }
    const mq = matchMedia(query)
    matches = mq.matches
    const follow = (e: MediaQueryListEvent) => (matches = e.matches)
    mq.addEventListener?.('change', follow)
    return () => {
      mq.removeEventListener?.('change', follow)
      matches = false
    }
  })
  return {
    get value() {
      return matches
    },
  }
}
