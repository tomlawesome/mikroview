<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // The doors panel (#1319): "Doors from the internet" -- what the
  // pushed input-chain and dst-nat tables let the internet reach, and
  // the pushed /ip service rows beside them. Ported from
  // HostDossier.svelte's own sheet (same .sheet/.head, same .from/
  // .absent/.probe/.honesty vocabulary) rather than built from an
  // impression of it.
  //
  // One section per device, in name order. Within a device, two groups
  // in this fixed order: "to the router itself" (input-chain accepts on
  // the WAN interface, plus the pushed /ip service rows once #1329 is
  // pushed) and "through to a host" (enabled dst-nat rules). Rows keep
  // the pushed table's own rule order.
  //
  // Two marks, never a judgement: "allowed through ○" is always present
  // on a rule row -- a pushed rule names the door, whatever traffic did.
  // "seen arriving ●" is the event buffer's own answer, kept apart the
  // same way #1018's port doors keep policy and traffic apart. This
  // panel evaluates no precedence and claims no port is safe or unsafe.
  import { trapFocus } from '../lib/focusTrap'
  import FailureLine from './FailureLine.svelte'
  import { wanDoorsState, portUnion } from '../lib/wanDoors.svelte'
  import { parseAddress } from '../lib/addressMatch'
  import { formatRelative } from '../lib/format'
  import CopyButton from './CopyButton.svelte'
  import GhostRows from './GhostRows.svelte'
  import type { WanDeviceDoors, WanDoor, WanService, WanUnjudged } from '../lib/api'

  const titleId = 'wan-doors-title'
  let sheetEl: HTMLDivElement | undefined = $state()

  // One clock read per open sheet, the same reasoning HostDossier's own
  // nowMs carries: a ticking "3m ago" under a static answer would imply
  // a freshness this panel does not have.
  const nowMs = $derived.by(() => {
    wanDoorsState.devices
    return Date.now()
  })

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') wanDoorsState.close()
  }

  $effect(() => {
    if (wanDoorsState.isOpen && sheetEl) sheetEl.focus()
  })

  function destinationText(door: WanDoor): string {
    if (!door.to) return 'this router'
    return door.to.name ? `${door.to.ip} · ${door.to.name}` : door.to.ip
  }

  // A rule that names no dst-port at all is still a door -- it covers
  // every port, not none -- so the row says so in words rather than
  // rendering the field's own empty string.
  function portText(door: WanDoor): string {
    if (!door.dstPort) return 'any port'
    return door.proto ? `${door.dstPort}/${door.proto}` : door.dstPort
  }

  // Line 2 of a rule row: the comment if any, then the two marks. A
  // door with no traffic in the window still reads "allowed through" --
  // that mark is the pushed table's own statement, not a claim about
  // what happened.
  function markLine(door: WanDoor): string {
    const parts: string[] = []
    if (door.comment) parts.push(door.comment)
    parts.push('allowed through ○')
    parts.push(door.lastSeen ? `seen arriving ● ${formatRelative(door.lastSeen, nowMs)}` : 'nothing arrived in the window')
    return parts.join(' · ')
  }

  // Line 2 of an unjudged row: the comment if any, then the condition
  // verbatim. No marks: it is not "allowed through" and nothing was
  // asked of the window.
  function unjudgedLine(u: WanUnjudged): string {
    return u.comment ? `${u.comment} · ${u.scope}` : u.scope
  }

  function serviceLine(svc: WanService): string {
    return `${svc.name} · ${svc.port}/tcp · ${svc.address ? `from ${svc.address}` : 'any address'}`
  }

  // The address is the router's own report and the line is pasted into a
  // shell, so only a plain address is printed; anything else reads as none
  // pushed (#1547).
  function probeCommand(d: WanDeviceDoors, proto: 'tcp' | 'udp' = 'tcp'): string {
    const ports = portUnion(d, proto)
    if (ports.length === 0) return ''
    const address = d.publicAddress && parseAddress(d.publicAddress) ? d.publicAddress : 'your-public-address'
    return `nmap -Pn${proto === 'udp' ? ' -sU' : ''} -p ${ports.join(',')} ${address}`
  }

  function routerDoors(d: WanDeviceDoors): WanDoor[] {
    return d.doors.filter((door) => !door.to)
  }

  function hostDoors(d: WanDeviceDoors): WanDoor[] {
    return d.doors.filter((door) => Boolean(door.to))
  }

  // The server always sends an array; an older one sends none, and
  // that reads as nothing unjudged rather than a crash.
  function unjudgedOf(d: WanDeviceDoors): WanUnjudged[] {
    return d.unjudged ?? []
  }

  function hasAnything(d: WanDeviceDoors): boolean {
    return d.doors.length > 0 || unjudgedOf(d).length > 0 || (d.services !== null && d.services.length > 0)
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if wanDoorsState.isOpen}
  <div class="scrim" onclick={() => wanDoorsState.close()} role="presentation"></div>
  <div
    bind:this={sheetEl}
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    tabindex="-1"
    data-testid="wan-doors"
    use:trapFocus
  >
    <div class="head">
      <h2 id={titleId}>Doors from the internet</h2>
      <button type="button" class="close" onclick={() => wanDoorsState.close()} aria-label="Close">✕</button>
    </div>

    <div class="body">
      {#if wanDoorsState.loading && wanDoorsState.devices.length === 0}
        <GhostRows label="Reading the pushed tables…" rows={5} />
      {:else if wanDoorsState.error}
        <FailureLine verb="read" thing="the pushed tables" said={wanDoorsState.error} />
      {:else if wanDoorsState.devices.length === 0}
        <p class="from">No device has shown a WAN interface yet.</p>
      {:else}
        {#each wanDoorsState.devices as d (d.id)}
          <section aria-labelledby="wd-{d.id}">
            <h3 id="wd-{d.id}">{d.name || d.id} · {d.wan}</h3>

            {#if !hasAnything(d)}
              <p class="from" data-testid="wd-empty-{d.id}">
                Nothing in the pushed tables lets the internet in.
              </p>
            {:else}
              <p class="sub">to the router itself</p>
              {#if routerDoors(d).length === 0 && d.services === null}
                <p class="absent" data-testid="wd-absent-{d.id}">
                  This router does not push /ip service yet; its own services are read from filter rules.
                </p>
              {:else}
                {#if routerDoors(d).length > 0}
                  <ul class="doors">
                    {#each routerDoors(d) as door (door.label)}
                      <li>
                        <span class="peer">{door.label} {portText(door)} → this router</span>
                        <span class="from">{markLine(door)}</span>
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if d.services !== null}
                  <p class="from">services the router itself runs</p>
                  <ul class="doors">
                    {#each d.services as svc (svc.name)}
                      <li><span class="peer">{serviceLine(svc)}</span></li>
                    {/each}
                  </ul>
                {/if}
              {/if}

              {#if hostDoors(d).length > 0}
                <p class="sub">through to a host</p>
                <ul class="doors">
                  {#each hostDoors(d) as door (door.label)}
                    <li>
                      <span class="peer">{door.label} {portText(door)} → {destinationText(door)}</span>
                      <span class="from">{markLine(door)}</span>
                    </li>
                  {/each}
                </ul>
              {/if}

              {#if unjudgedOf(d).length > 0}
                <p class="sub">not judged</p>
                <!-- prettier-ignore -->
                <p class="from" data-testid="wd-unjudged-{d.id}">These rules may be doors; MikroView cannot tell, because it is never sent a list's members or asked who an address is.</p>
                <ul class="doors">
                  {#each unjudgedOf(d) as u ((u.to ? 'nat' : 'filter') + u.label)}
                    <li>
                      <span class="peer">{u.label} {portText(u)} → {destinationText(u)}</span>
                      <span class="from">{unjudgedLine(u)}</span>
                    </li>
                  {/each}
                </ul>
              {/if}

              {#if probeCommand(d)}
                <p class="probe mono" data-testid="wd-probe-{d.id}">
                  <code>{probeCommand(d)}</code>
                  <CopyButton value={probeCommand(d)} label="suggested probe command for {d.name || d.id}" />
                </p>
              {/if}
              {#if probeCommand(d, 'udp')}
                <p class="probe mono" data-testid="wd-probe-udp-{d.id}">
                  <code>{probeCommand(d, 'udp')}</code>
                  <CopyButton value={probeCommand(d, 'udp')} label="suggested UDP probe command for {d.name || d.id}" />
                </p>
              {/if}
              {#if probeCommand(d) || probeCommand(d, 'udp')}
                <p class="from">MikroView never runs this; you would.</p>
              {/if}
            {/if}
          </section>
        {/each}

        <p class="honesty">
          Rule order, a filter at your ISP and CGNAT can all keep a listed door shut; MikroView sees none of them.
          Nothing here was probed.
        </p>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* Same right-hand sheet as HostDossier.svelte -- fixed right, one
     scrolling body, the type never shrinking past the legibility floor. */
  .scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim-panel);
    z-index: 50;
  }

  .sheet {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(460px, 100vw);
    display: flex;
    flex-direction: column;
    background: var(--bg-elevated);
    border-left: var(--stroke-1) solid var(--border);
    box-shadow: -12px 0 32px -12px var(--shadow-card);
    z-index: 51;
    font-size: var(--text-130);
    color: var(--fg);
    overflow: hidden;
  }

  @media (max-width: 640px) {
    .sheet {
      width: 100vw;
      border-left: none;
    }
  }

  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-8);
    padding: var(--space-12) var(--space-14);
    border-bottom: var(--stroke-1) solid var(--border);
  }

  .head h2 {
    margin: 0;
    font-size: var(--text-140);
    font-weight: 600;
  }

  .close {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
    border-radius: var(--radius-5);
    width: 22px;
    height: 22px;
    font-size: var(--text-110);
    line-height: 1;
    cursor: pointer;
  }

  .close:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .body {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-12) var(--space-14) var(--space-18);
  }

  section {
    margin: 0 0 var(--space-18);
  }

  h3 {
    margin: 0 0 var(--space-6);
    font-size: var(--text-120);
    font-weight: 700;
    color: var(--fg);
  }

  p {
    margin: 0 0 var(--space-3);
  }

  .sub {
    color: var(--fg-dim);
    font-size: var(--text-110);
    font-weight: 700;
    letter-spacing: var(--tracking-06);
    text-transform: uppercase;
    margin-top: var(--space-8);
  }

  .from,
  .absent {
    color: var(--fg-muted);
  }

  ul.doors {
    margin: var(--space-4) 0 0;
    padding: 0;
    list-style: none;
  }

  ul.doors li {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-3) 0;
  }

  .peer {
    font-family: var(--font-mono);
  }

  .mono {
    font-family: var(--font-mono);
  }

  .probe {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin-top: var(--space-8);
    word-break: break-all;
  }

  .honesty {
    margin: var(--space-14) 0 0;
    padding-top: var(--space-10);
    border-top: var(--stroke-1) solid var(--border);
    color: var(--fg-dim);
  }
</style>
