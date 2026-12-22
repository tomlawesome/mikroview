<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  // #1476: draws the enrolment QR from the server's `qr` field (rows of
  // '0'/'1', one string per row) as one inline <svg>, no canvas and no
  // library. Anything that is not a square list of at least 21 rows of
  // only 0 and 1 is refused and a short note is shown instead; the
  // secret is always shown as text by the caller.
  let { qr, label = 'QR code for the authenticator secret' }: { qr: unknown; label?: string } = $props()

  const QUIET = 4
  const MIN_SIDE = 21

  function dark(code: unknown): { n: number; mods: Array<[number, number]> } | null {
    if (!Array.isArray(code) || code.length < MIN_SIDE) return null
    const n = code.length
    const mods: Array<[number, number]> = []
    for (let r = 0; r < n; r++) {
      const row = code[r]
      if (typeof row !== 'string' || row.length !== n || !/^[01]+$/.test(row)) return null
      for (let c = 0; c < n; c++) if (row[c] === '1') mods.push([r, c])
    }
    return { n, mods }
  }

  const grid = $derived(dark(qr))
</script>

{#if grid}
  {@const side = grid.n + 2 * QUIET}
  <svg class="qrsvg" role="img" aria-label={label} viewBox="0 0 {side} {side}" shape-rendering="crispEdges">
    <rect width={side} height={side} fill="var(--qr-paper)" />
    {#each grid.mods as [r, c] (r * grid.n + c)}
      <rect x={c + QUIET} y={r + QUIET} width="1" height="1" fill="var(--qr-ink)" />
    {/each}
  </svg>
{:else}
  <p class="qrnote" data-testid="qr-note">
    No QR code could be shown. Type the secret in by hand instead.
  </p>
{/if}

<style>
  .qrsvg {
    display: block;
    width: 100%;
    height: 100%;
  }
  .qrnote {
    margin: 0;
    padding: var(--space-6);
    font-size: var(--text-110);
    line-height: 1.3;
    color: var(--qr-note-ink);
  }
</style>
