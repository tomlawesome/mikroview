#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Runs every browser scenario -- or, with MV_SHARD=i/N, one slice of them,
# see plan() below -- against whatever instance the environment already
# points at (MV_URL/MV_USER/MV_PASS, and MV_ENV_SCRIPT for the
# feeders). Owns no lifecycle: bringing something up and tearing it down
# belongs to the caller, which is what lets the identical set of
# scenarios run against a local binary, against the shipped container,
# and against the container with Postgres behind it.
#
# One file rather than the same loop pasted into three Makefile targets.
# The loop had already been copied three times, and the exclusion list
# below is exactly the kind of thing that gets updated in one copy and
# not the other two -- a scenario needing a booted router would then
# appear to fail in the two plain targets rather than being skipped.
set -eu

# #671: an outside kill of the process running a scenario (or of
# whatever started this run and forwards the signal on, see the
# Makefile) used to leave the scenario's node process orphaned to init,
# still driving Chromium against an instance nobody owns any more. The
# old code ran node inside a plain foreground pipeline (`{ ... } | tee`),
# and a plain foreground command is not interruptible: dash's default
# reaction to a signal it has no trap for is to die on the spot without
# touching its own children, so the shell went away and node kept going.
#
# The fix is the same shape as every other live-* script's `trap
# cleanup EXIT` (live-cert-reload.sh, live-migrate-data.sh, ...), plus
# the two pieces that make it fire promptly instead of only on a normal
# exit:
#
#   - the node process is backgrounded and `wait`-ed on, because `wait`
#     is the one blocking construct POSIX carves out as interruptible --
#     a signal for which a trap is set makes `wait` return immediately
#     (128+signal), rather than deferring the trap until the foreground
#     command finishes, which is what a plain foreground pipeline does.
#   - the subshell that changes into frontend `exec`s node rather than
#     just running it, so the backgrounded PID this script tracks *is*
#     node's own PID and not a wrapper shell that would itself orphan
#     node a second time if killed.
child=""
log=""
# shellcheck disable=SC2317  # only invoked indirectly, via 'trap ... stop N' below
stop() {
  [ -n "$child" ] && kill "$child" 2>/dev/null
  [ -n "$log" ] && rm -f "$log"
  # $1 is the signal number the caller's trap was armed with; 128+n is
  # the conventional exit status for death by signal n.
  exit "$((128 + $1))"
}
trap 'stop 15' TERM
trap 'stop 2' INT

# The scenarios this run drives, in filename order, one per line. The
# exclusions live here rather than in the loop so the shard planner below
# and the loop agree on what a scenario is.
#
# Quarantine (flake log, #1459): scripts/quarantine.txt names one scenario
# per line (`live-<thing>`, no directory or .mjs; `#` comments allowed).
# The default run leaves those out; MV_QUARANTINE=only runs just those, for
# a non-blocking job. scripts/ci/flake-check.sh --quarantined reads the same
# file, so what is skipped and what is checked cannot drift apart.
quarantine_names() {
  [ -f scripts/quarantine.txt ] || return 0
  grep -v -e '^[[:space:]]*#' -e '^[[:space:]]*$' scripts/quarantine.txt \
    | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' || true
}
scenarios() {
  quarantined=$(quarantine_names)
  # The app's scenarios and every installed pack's (theme-pack-live.mjs
  # `scripts`, absolute, written here relative to this tree), in file-name
  # order together, so a pack's sit among the app's as they always have.
  {
    for scenario in frontend/scripts/live-*.mjs; do
      printf '%s\n' "$scenario"
    done
    for id in $pack_ids; do
      node frontend/scripts/theme-pack-live.mjs scripts "$id" | sed "s#^$PWD/##"
    done
  } | awk '{ n = $0; sub(/^.*\//, "", n); print n "\t" $0 }' | LC_ALL=C sort | cut -f 2 |
  while IFS= read -r scenario; do
    name=${scenario##*/}
    name=${name%.mjs}
    if printf '%s\n' "$quarantined" | grep -xF -- "$name" >/dev/null; then
      [ "${MV_QUARANTINE:-}" = "only" ] || continue
    else
      [ "${MV_QUARANTINE:-}" != "only" ] || continue
    fi
    case "$scenario" in
      # The shared helper every scenario imports, not a scenario itself.
      *live-browser.mjs) continue ;;
      # #1764: the helpers a pack's scenarios import (MV_LIVE_KIT), not a scenario.
      *live-kit.mjs) continue ;;
      # #1837: the dock helpers live-browser.mjs re-exports, not a scenario.
      *live-dock.mjs) continue ;;
      # Needs a real RouterOS CHR booted alongside the instance, which the
      # plain targets do not stand up. Run by `make live-routeros-container`.
      *live-routeros-real.mjs) continue ;;
      # #1363: restarts the server mid-run (live-env.sh's `upgrade`) to
      # simulate a real upgrade. Every other scenario shares this one
      # instance and depends on state an earlier one left in it (see the
      # live-check skill, "a scenario cannot be judged on its own") --
      # restarting it here would silently wipe that for everything after
      # it in filename order. Run standalone instead: scripts/live-
      # freshness-reload.sh, its own instance, picked up by
      # run-live-scripts.sh after this shared one is already down.
      *live-freshness-reload.mjs) continue ;;
      # #1415: needs an instance with no account, so the server has
      # logged a setup code and shows the create-account screen; this one
      # already holds its admin. Run standalone by
      # scripts/live-setup-code.sh, its own instance, the same way.
      *live-setup-code.mjs) continue ;;
    esac
    # ai/glass#23: MV_SCENARIOS=pack drives the installed pack's own only.
    if [ "${MV_SCENARIOS:-}" = pack ]; then
      case "$scenario" in frontend/scripts/*) continue ;; esac
    fi
    # #1692, #1764: a variant whose suite is `theme` checks the theme
    # scenarios and the pack's own only, not the whole suite.
    if [ "$leg_suite" = theme ]; then
      case "$scenario" in
        frontend/scripts/live-theme-*) ;;
        frontend/scripts/*) continue ;;
      esac
    fi
    echo "$scenario"
  done
}

# The theme pack's leg (#1692, #1764; .agents/specs/1763-theme-pack-contract.md
# sections 4 and 11). MV_THEME_LEG names an installed pack (its id, or `pack`
# for the one installed: CI names no theme) and runs the same scenarios with
# that pack's theme as the signed-in account's; session() in
# frontend/scripts/live-browser.mjs applies it, once, centrally, and calls
# the pack's live/setup.mjs. MV_THEME_VARIANT picks one of the pack's
# variants (its live/legs.json; unset is its default): a variant whose suite
# is `all` runs the whole suite, `theme` the theme scenarios and the pack's
# own only. Unset is the normal Atlas II pass, unchanged. Any other value
# refuses to start, for the same reason MV_BROWSER does: a run that reports
# PASS believing it exercised a theme is worse than no run.
#
# Validated here, at top level, like MV_SHARD below: scenarios() runs in a
# command substitution, where an exit would only empty the list.
#
# MV_LIVE_KIT (spec 1763 section 11 rule 3), always: the helpers a pack's
# scenarios import, by absolute path, from their environment.
MV_LIVE_KIT="$PWD/frontend/scripts/live-kit.mjs"
export MV_LIVE_KIT
pack_live() {
  [ -f frontend/scripts/theme-pack-live.mjs ] || return 0
  node frontend/scripts/theme-pack-live.mjs "$@"
}
pack_ids=$(pack_live ids)
leg_suite=""
leg_label=""
if [ -n "${MV_THEME_LEG:-}" ]; then
  MV_THEME_LEG=$(pack_live resolve "$MV_THEME_LEG" 2>&1) || {
    echo "run-scenarios: $MV_THEME_LEG" >&2
    exit 2
  }
  [ -n "$MV_THEME_LEG" ] || {
    echo "run-scenarios: MV_THEME_LEG names a theme pack, but this tree has no theme-pack-live.mjs" >&2
    exit 2
  }
  variants=$(pack_live variants "$MV_THEME_LEG")
  MV_THEME_VARIANT="${MV_THEME_VARIANT:-$(printf '%s\n' "$variants" | head -n 1 | cut -f 1)}"
  row=$(printf '%s\n' "$variants" | awk -F '\t' -v v="$MV_THEME_VARIANT" '$1 == v')
  if [ -z "$row" ]; then
    echo "run-scenarios: MV_THEME_VARIANT must be one of $(printf '%s\n' "$variants" | cut -f 1 | tr '\n' ' ')for $MV_THEME_LEG, got '$MV_THEME_VARIANT'" >&2
    exit 2
  fi
  leg_suite=$(printf '%s\n' "$row" | cut -f 2)
  leg_label=$(printf '%s\n' "$row" | cut -f 3)
  export MV_THEME_LEG MV_THEME_VARIANT
fi
# The leg's name, as the first line of a run's log, so a log for the wrong
# leg cannot be taken for the right one. Nothing for the normal pass.
leg_line() {
  [ -z "$leg_suite" ] || \
    echo "leg: $MV_THEME_LEG $leg_label engine=${MV_BROWSER:-chromium}"
}
# MV_SCENARIOS=pack (ai/glass#23, scripts/pack-check.sh): only the installed theme
# pack's own scenarios. Checked before --leg, which `make live-check` runs
# before it builds, so a bad value or an empty pack fails at once, in every
# way this script is called. Empty means the pack has no scenario at all,
# quarantined or not: a pack whose scenarios are all quarantined is not
# empty, and a run that then drives none is caught by its own summary.
case "${MV_SCENARIOS:-}" in
  "") ;;
  pack)
    if [ -z "$(MV_QUARANTINE='' scenarios)" ]; then
      echo "run-scenarios: MV_SCENARIOS=pack, but no installed theme pack has a scenario to run" >&2; exit 2
    fi ;;
  *) echo "run-scenarios: MV_SCENARIOS must be unset or 'pack', got '$MV_SCENARIOS'" >&2; exit 2 ;;
esac
# --leg validates and prints that line, and runs nothing: `make live-check`
# calls it before building, so a bad value fails at once and the line is
# the log's first. It then sets MV_LEG_SHOWN so the line is not repeated.
if [ "${1:-}" = "--leg" ]; then
  leg_line
  exit 0
fi

# Sharding (#1004). MV_SHARD=i/N runs the i-th of N contiguous slices of
# the list above against this instance, so N instances can take the suite
# in a fraction of the time. The whole suite ran at ~36 minutes on ~3
# cores; the point of slicing is a shorter window on a host CI shares,
# not more throughput -- #1004 has the measurements.
#
# The slices are contiguous, never interleaved, and they are cut only
# between *families* -- the word after `live-` (`city`, `history`,
# `topography`, `watchlist`...). Scenarios share one instance in filename
# order and a few lean on what a sibling left: live-history.mjs expects
# the day files live-history-control.mjs wrote, and
# live-watchlist-coverage.mjs starts from the non-logging table
# live-watchlist-broken-ring.mjs resets. Every one of those pairs shares a
# family, so a slice that never splits a family never splits a
# dependency -- and a new scenario that needs its sibling's leftovers has
# only to be named into the same family to stay beside it. The
# `live-before-*` pair, which asserts nothing has been pushed yet, keeps
# sorting first in the first slice, where nothing ahead of it pushes.
#
# An installed pack's family is the first two words (`glass-fall`,
# `glass-stream`): every scenario of a pack shares the first, so by that word
# alone a pack could never be cut (ai/glass#23, #1840).
#
# The cut points are chosen by expected time: a pack's scenario counts as
# PACK_WEIGHT of the app's. In pipeline 8763 it took 150 s on average against
# 37 s, and by count alone 34 of them landed in one slice and ran out of its
# 50 minutes (#1840). Time per scenario is printed below (`-- <scenario> Ns`),
# so the balance can be read off a run rather than guessed at.
#
# Validated here, at top level, not inside plan(): plan() runs in a command
# substitution below, where an exit would only empty the list and let the
# run "pass" having driven nothing.
if [ -n "${MV_SHARD:-}" ]; then
  case "$MV_SHARD" in
    [1-8]/[1-8]) ;;
    *) echo "run-scenarios: MV_SHARD must be i/N with 1 <= i <= N <= 8, got '$MV_SHARD'" >&2; exit 2 ;;
  esac
  if [ "${MV_SHARD%/*}" -gt "${MV_SHARD#*/}" ]; then
    echo "run-scenarios: MV_SHARD index exceeds the shard count: '$MV_SHARD'" >&2; exit 2
  fi
fi
PACK_WEIGHT=4
plan() {
  if [ -z "${MV_SHARD:-}" ]; then
    scenarios
    return
  fi
  scenarios | awk -v i="${MV_SHARD%/*}" -v n="${MV_SHARD#*/}" -v heavy="$PACK_WEIGHT" '
    {
      pack = $0 !~ /^frontend\/scripts\//
      family = $0
      sub(/^.*\/live-/, "", family)
      sub(/\.mjs$/, "", family)
      words = split(family, word, /[-.]/)
      family = word[1]
      if (pack) family = "pack " family (words > 1 ? "-" word[2] : "")
      fam[NR] = family; file[NR] = $0
      weight[NR] = pack ? heavy : 1
      total += weight[NR]
    }
    END {
      k = 1
      for (r = 1; r <= NR; r++) {
        # Move to the next slice at a family boundary once this one holds
        # its share: slice k ends when k/n of the whole weight has been dealt.
        if (k < n && dealt >= k * total / n && fam[r] != fam[r - 1]) k++
        dealt += weight[r]
        if (k == i) print file[r]
      }
    }'
}

# --list prints the plan and runs nothing: what `MV_SHARD=2/4` would
# drive, for checking a split before spending a run on it.
if [ "${1:-}" = "--list" ]; then
  plan
  exit 0
fi

# A floor of traffic before the first scenario. The suite was written
# against one instance that the earlier scenarios had already been
# feeding for half an hour: live-group-mode.mjs waits for 200 rows and
# feeds none, live-entities-views.mjs 60, live-scroll-position.mjs 60,
# live-setup-wizard.mjs relies on events having arrived so the wizard's
# first auto-launch is already behind it, and live-journey.mjs says in so
# many words that "this instance has been pouring events since long
# before the page loaded". A slice that starts mid-suite starts on an
# empty instance, so the floor is fed here, in every run and every slice
# alike -- the same generator every scenario's own feed uses, under a
# label none of them filters on, so the first slice sees the same floor as
# the last and an unsharded run differs from before only by these rows.
[ -n "${MV_LEG_SHOWN:-}" ] || leg_line
env_script="${MV_ENV_SCRIPT:-scripts/live-env.sh}"
"$env_script" syslog 300 live-baseline >/dev/null 2>&1 || {
  echo "run-scenarios: could not feed the baseline through $env_script" >&2
  exit 1
}

status=0
ran=0
failed=0
for scenario in $(plan); do
  echo "== $scenario"
  started_at=$(date +%s)
  # A scenario that *throws* -- a stale selector, an import error -- dies
  # before printing its own RESULT line. The log then showed a header,
  # some passing checks and a stack trace, with no RESULT anywhere, so
  # reading a run by counting RESULT: PASS against RESULT: FAIL reported
  # a clean browser phase while a scenario was timing out in it. That is
  # #661, and it went unnoticed across two full runs.
  #
  # The exit status was always right and `make live-check` always failed.
  # What was missing was a line saying so where a reader looks for one.
  # So: capture node's output to a file rather than only streaming it,
  # to tell "failed and said so" from "died without saying anything".
  log="$(mktemp)"
  # A pack's scenario outside this tree is listed by its absolute path.
  case "$scenario" in /*) script="$scenario" ;; *) script="../$scenario" ;; esac
  ( cd frontend && exec node "$script" ) >"$log" 2>&1 &
  child=$!
  # Still streamed live -- a silent forty minutes is its own problem --
  # but from the file rather than through node's own stdout, so this
  # script blocks on `wait`, not on the pipeline itself. `--pid` is a
  # GNU coreutils extension; live-check only ever runs on the Linux
  # hosts this project targets (docs/runner-host.md), so that is
  # not a portability cost paid here. It stops following (after a final
  # read) once node exits, so it never outlives the scenario the way an
  # unmanaged `tail -f` would.
  tail -f -n +1 --pid="$child" "$log" 2>/dev/null &
  tail_pid=$!
  rc=0
  wait "$child" || rc=$?
  child=""
  wait "$tail_pid" 2>/dev/null || true
  ran=$((ran + 1))
  # Wall time per scenario, on its own prefix: gate-remote.sh counts
  # `== ` lines as scenarios started, so this must not look like one.
  echo "-- $scenario $(( $(date +%s) - started_at ))s"
  if [ "$rc" -ne 0 ]; then
    status=1
    failed=$((failed + 1))
    # Only when the scenario never got as far as its own verdict. A
    # scenario that throws -- a stale selector, an import error -- dies
    # before printing one, so the log showed a header, some passing
    # checks, a stack trace, and no RESULT line anywhere. Reading a run
    # by counting RESULT: PASS against RESULT: FAIL therefore showed a
    # clean browser phase while a scenario was timing out in it (#661,
    # missed across two full runs that way).
    grep -q '^RESULT: ' "$log" || \
      echo "RESULT: FAIL ($scenario exited $rc without printing a result)"
  fi
  rm -f "$log"
done
# One line a reader can find, whichever slice this was.
echo "SCENARIOS${MV_SHARD:+ shard $MV_SHARD}: $ran run, $failed failed"
exit $status
