<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  // Collapsed by default (just a "+" trigger card, same footprint as the
  // saved widgets beside it); expands into a small filter form -- a
  // purpose-built subset of FilterBar's fields bound to local draft state
  // rather than appState.filters, since a widget's filter is independent
  // of whatever's active in the live view.
  import { appState } from '../lib/state.svelte'
  import { emptyFilters, type Filters } from '../lib/types'
  import { ACTION_FILTER_OPTIONS } from '../lib/actions'
  import { GROUP_BY_FIELDS, GROUP_BY_LABELS, type GroupByField } from '../lib/groupBy'
  import { topTalkerWidgetsState } from '../lib/topTalkers.svelte'

  const actions = ACTION_FILTER_OPTIONS

  let expanded = $state(false)
  let title = $state('')
  let groupBy = $state<GroupByField>('srcIp')
  let filters = $state<Filters>(emptyFilters())

  function reset() {
    title = ''
    groupBy = 'srcIp'
    filters = emptyFilters()
    expanded = false
  }

  function save() {
    if (!title.trim()) return
    topTalkerWidgetsState.add(title, groupBy, filters)
    reset()
  }
</script>

{#if !expanded}
  <button class="trigger" onclick={() => (expanded = true)}>
    + Add custom top talkers
  </button>
{:else}
  <div class="form">
    <div class="header">Add custom top talkers</div>

    <input
      type="text"
      placeholder="Title (e.g. SSH attempts)"
      bind:value={title}
      aria-label="Widget title"
    />

    <label class="field">
      <span>Group by</span>
      <select bind:value={groupBy} aria-label="Group by">
        {#each GROUP_BY_FIELDS as f (f)}
          <option value={f}>{GROUP_BY_LABELS[f]}</option>
        {/each}
      </select>
    </label>

    <div class="filters">
      <select bind:value={filters.device} aria-label="Device">
        <option value="">Any device</option>
        {#each appState.devices as d (d.id)}
          <option value={d.id}>{d.name}</option>
        {/each}
      </select>

      <select bind:value={filters.action} aria-label="Action">
        {#each actions as a (a.value)}
          <option value={a.value}>{a.label}</option>
        {/each}
      </select>

      <input type="text" placeholder="Protocol" bind:value={filters.protocol} aria-label="Protocol" />
      <!-- #438 split the old single "IP or CIDR" box into side-scoped
           Source/Destination fields on the live-view bar; mirrored here
           since this widget shares the same Filters shape. -->
      <input
        type="text"
        placeholder="Source — name, IP or CIDR"
        bind:value={filters.srcQuery}
        aria-label="Source — name, IP or CIDR"
      />
      <input
        type="text"
        placeholder="Destination — name, IP or CIDR"
        bind:value={filters.dstQuery}
        aria-label="Destination — name, IP or CIDR"
      />
      <input type="text" inputmode="numeric" placeholder="Port" bind:value={filters.port} aria-label="Port" />
      <input type="text" placeholder="Interface" bind:value={filters.interface} aria-label="Interface" />

      <select bind:value={filters.srcScope} aria-label="Source scope">
        <option value="">Any source</option>
        <option value="internal">Internal source</option>
        <option value="external">External source</option>
      </select>

      <select bind:value={filters.dstScope} aria-label="Destination scope">
        <option value="">Any destination</option>
        <option value="internal">Internal destination</option>
        <option value="external">External destination</option>
      </select>

      <div class="rule-group">
        <input
          type="text"
          placeholder={filters.ruleRegex ? 'Rule / raw line regex…' : 'Rule / label contains…'}
          bind:value={filters.rule}
          aria-label="Rule filter"
        />
        <button
          class="regex-toggle"
          class:active={filters.ruleRegex}
          onclick={() => (filters.ruleRegex = !filters.ruleRegex)}
          title="Treat the rule filter as a regular expression"
          aria-pressed={filters.ruleRegex}
        >
          .*
        </button>
      </div>
    </div>

    <div class="actions">
      <button class="cancel" onclick={reset}>Cancel</button>
      <button class="save" onclick={save} disabled={!title.trim()}>Save</button>
    </div>
  </div>
{/if}

<style>
  .trigger {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 80px;
    background: transparent;
    border: var(--stroke-1) dashed var(--border);
    border-radius: var(--radius-8);
    color: var(--fg-muted);
    font-size: var(--text-130);
  }

  .trigger:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .form {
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

  input,
  select {
    background: var(--bg);
    border: var(--stroke-1) solid var(--border);
    color: var(--fg);
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-9);
    font-size: var(--text-130);
    width: 100%;
  }

  input::placeholder {
    color: var(--fg-dim);
  }

  input:focus,
  select:focus {
    outline: none;
    border-color: var(--accent);
  }

  .field {
    display: flex;
    align-items: center;
    gap: var(--space-8);
    font-size: var(--text-120);
    color: var(--fg-muted);
  }

  .field select {
    flex: 1;
  }

  .filters {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: var(--space-8);
  }

  .rule-group {
    grid-column: 1 / -1;
    display: flex;
    gap: var(--space-4);
  }

  .rule-group input {
    flex: 1;
  }

  .regex-toggle {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-dim);
    border-radius: var(--radius-5);
    padding: 0 var(--space-10);
    font-family: var(--font-mono);
    font-size: var(--text-130);
    flex: none;
  }

  .regex-toggle.active {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-bg);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-8);
  }

  .cancel,
  .save {
    border-radius: var(--radius-5);
    padding: var(--space-7) var(--space-14);
    font-size: var(--text-130);
  }

  .cancel {
    background: transparent;
    border: var(--stroke-1) solid var(--border);
    color: var(--fg-muted);
  }

  .cancel:hover {
    color: var(--fg);
    border-color: var(--fg-muted);
  }

  .save {
    background: var(--accent);
    border: var(--stroke-1) solid var(--accent);
    color: var(--bg);
    font-weight: 600;
  }

  .save:hover {
    opacity: 0.9;
  }

  .save:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
