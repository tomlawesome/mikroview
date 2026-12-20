// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 (contract section 1): installs the theme packs the registry lists, once, at start-up (main.ts, before the app
// mounts), each with a host built for its id, and keeps what each returns. packHooks fan the app's moments out to them
// (observer): lib/theme.svelte.ts calls `applied` after each switch of the document and `signOut` on sign-out, App
// calls `search` once. A runtime that throws is caught and logged; the others still hear it.

import { buildHost } from './host'
import { PACKS } from './index'
import type { PackRuntime } from './pack'

const runtimes: { id: string; runtime: PackRuntime }[] = []
let installed = false

/** Installs each listed pack once; a second call does nothing. */
export function installPacks(): void {
  if (installed) return
  installed = true
  for (const pack of PACKS) {
    try {
      const runtime = pack.install(buildHost(pack.id))
      if (runtime) runtimes.push({ id: pack.id, runtime })
    } catch (e) {
      console.error(`theme pack ${pack.id}: install failed`, e)
    }
  }
}

function fan<K extends keyof PackRuntime>(member: K, ...args: Parameters<NonNullable<PackRuntime[K]>>): void {
  for (const { id, runtime } of runtimes) {
    const f = runtime[member] as ((...a: unknown[]) => void) | undefined
    if (typeof f !== 'function') continue
    try {
      f.apply(runtime, args)
    } catch (e) {
      console.error(`theme pack ${id}: ${member} failed`, e)
    }
  }
}

export const packHooks = {
  applied: (id: string): void => fan('onThemeApplied', id),
  signOut: (): void => fan('onSignOut'),
  search: (search: string): void => fan('onSearch', search),
}
