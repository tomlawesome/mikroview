<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-only
  //
  // #1747 ruling 2: the live reading, the watch count and the account, at the wide dock's right end; the flag count is
  // the docket place's badge.
  import AccountMenu from '../components/AccountMenu.svelte'
  import AlarmCluster from '../components/AlarmCluster.svelte'
  import ConnectionIndicator from '../components/ConnectionIndicator.svelte'
</script>

<ConnectionIndicator />
<AlarmCluster flags={false} />
<AccountMenu />
