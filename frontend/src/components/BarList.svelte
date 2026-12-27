<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Generic horizontal bar-list panel: a bordered card carrying one
  // ranked count. Originally extracted from TopRulesMenu's row markup for
  // the dashboard's five fixed panels; #488 removed that page, and its
  // ranked answers are now the metrics ledger, which draws its own bare
  // rows (MetricsTotals.svelte) because cards are the thing that design
  // removed. What still wants a card uses this: Flags' "Active flags by
  // type" and each saved top-talkers widget.
  interface Row {
    label: string
    count: number
    colorVar?: string
  }

  interface Props {
    title: string
    rows: Row[]
    emptyMessage?: string
  }

  const { title, rows, emptyMessage = 'No data yet' }: Props = $props()

  const maxCount = $derived(rows[0]?.count ?? 0)
</script>

<div class="bar-list">
  <div class="header">{title}</div>
  {#if rows.length === 0}
    <div class="empty">{emptyMessage}</div>
  {:else}
    <div class="rows">
      {#each rows as r (r.label)}
        <div class="row">
          <span class="label">{r.label}</span>
          <span class="bar-track">
            <span
              class="bar"
              style="width: {maxCount ? (r.count / maxCount) * 100 : 0}%; background: {r.colorVar ?? 'var(--accent)'}"
            ></span>
          </span>
          <span class="count">{r.count}</span>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .bar-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-10);
    background: var(--bg-elevated);
    border: var(--stroke-1) solid var(--border);
    border-radius: var(--radius-8);
    padding: var(--space-14) var(--space-16);
  }

  .header {
    font-size: var(--text-130);
    font-weight: 600;
    color: var(--fg);
  }

  .empty {
    color: var(--fg-dim);
    font-size: var(--text-130);
    padding: var(--space-10) 0;
  }

  .rows {
    display: flex;
    flex-direction: column;
    gap: var(--space-7);
  }

  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 80px auto;
    align-items: center;
    gap: var(--space-10);
    font-size: var(--text-130);
  }

  .label {
    font-family: var(--font-mono);
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .bar-track {
    height: 7px;
    border-radius: var(--radius-3);
    background: var(--bg-hover);
    overflow: hidden;
  }

  .bar {
    display: block;
    height: 100%;
    border-radius: var(--radius-3);
  }

  .count {
    min-width: 40px;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
</style>
