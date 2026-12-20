// SPDX-License-Identifier: AGPL-3.0-only
//
// #1697 13c review, point 3: "watch source" in Line detail hands the watchlist a draft. The server refuses a watch of
// mode `expect` with no port (internal/watchlist ErrNoPorts: "a non-inverted entry must watch at least one port"), and
// Watchlist.svelte's draft takes ports only from `toward` (parseToward). The flag path (watchDraftForFlag) always
// supplies `toward` and a provenance line, and gives no draft when it cannot. So a draft from a line must be one the
// server accepts (its `toward` names at least one port) or one that says what to fill in (a provenance line naming
// the missing destination or port). Admin only; absent otherwise (#490).

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/svelte'
import type { Component } from 'svelte'
import { authState } from '../lib/auth.svelte'
import { topologyNavState } from '../lib/topologyNav.svelte'
import { appState } from '../lib/state.svelte'
import { firewallEvent } from '../lib/testing/fixtures'

const found = import.meta.glob<{ default: Component<any> }>('./LineDetail.svelte')

async function open(over = {}) {
  const f = found['./LineDetail.svelte']
  if (!f) throw new Error('LineDetail.svelte does not exist yet')
  const LineDetail = (await f()).default
  const event = firewallEvent({ id: 7, srcIp: '203.0.113.10', dstIp: '192.0.2.5', dstPort: 443, protocol: 'tcp', ...over })
  return render(LineDetail, { props: { mode: 'aside', event, deviceName: 'router1', onClose: () => {} } })
}

afterEach(() => {
  cleanup()
  authState.role = ''
  topologyNavState.pendingWatchDraft = null
})

describe('LineDetail "watch source" draft (#1697 13c review)', () => {
  it('is absent for a non-admin, not disabled', async () => {
    authState.role = ''
    const { queryByRole } = await open()
    expect(queryByRole('button', { name: /watch source/i })).toBeNull()
  })

  it('hands over a draft the server accepts, or one that says what to fill in', async () => {
    authState.role = 'admin'
    const { getByRole } = await open()
    await fireEvent.click(getByRole('button', { name: /watch source/i }))
    const d = topologyNavState.pendingWatchDraft
    expect(d).not.toBeNull()
    expect(d!.who).toBe('203.0.113.10')
    expect(d!.mode).toBe('expect')
    const hasPort = /:\d+/.test(d!.toward ?? '') // parseToward reads ports after the separator
    const says = /port|toward|destination|fill/i.test(d!.provenance ?? '')
    expect(hasPort || says, `toward ${JSON.stringify(d!.toward)}, provenance ${JSON.stringify(d!.provenance)}`).toBe(true)
    expect(appState.view).toBe('watchlist')
  })
})
