#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for MV_SCENARIOS in the real scripts/run-scenarios.sh (ai/mikroview#1794, ai/glass#23), through --list and --leg,
# which run no browser and need no instance. The script runs in a made-up checkout with two app scenarios and a pack
# (frontend/scripts/theme-pack-live.mjs is a small stand-in that names the pack's scenarios in $PWD/packfiles).
#
# RUN_SCENARIOS=<path> runs another copy (default: the one beside this file).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${RUN_SCENARIOS:-$here/run-scenarios.sh}"
work="$(mktemp -d "${TMPDIR:-/tmp}/run-scenarios.XXXXXX")"
trap 'rm -rf "$work"' EXIT
pass=0; fail=0
ok()  { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; shift; for l in "$@"; do echo "       $l"; done; fail=$((fail + 1)); }
[ -f "$script" ] || { echo "FAIL script under test is missing: $script"; exit 1; }

tree="$work/tree"
mkdir -p "$tree/scripts" "$tree/frontend/scripts" "$tree/packfiles"
cp "$script" "$tree/scripts/run-scenarios.sh"
for n in live-app-one live-app-two live-browser live-kit; do : > "$tree/frontend/scripts/$n.mjs"; done
: > "$tree/packfiles/live-zpack-one.mjs"; : > "$tree/packfiles/live-zpack-two.mjs"
cat > "$tree/frontend/scripts/theme-pack-live.mjs" <<'JS'
import { readdirSync } from 'node:fs'
const [cmd] = process.argv.slice(2)
const files = readdirSync('packfiles').filter((f) => f.startsWith('live-')).sort()
if (cmd === 'ids') console.log('fakepack')
else if (cmd === 'scripts') for (const f of files) console.log(`${process.cwd()}/packfiles/${f}`)
else if (cmd === 'resolve') console.log('fakepack')
else if (cmd === 'variants') console.log('default\tall\tdefault')
JS

# run <env assignments...> -- <args...>: sets rc, out, err
run() {
  local -a e=()
  while [ "$1" != -- ]; do e+=("$1"); shift; done; shift
  rc=0
  (cd "$tree" && env -i PATH="/usr/bin:/bin:$(dirname "$(command -v node)")" HOME="$work" "${e[@]}" sh scripts/run-scenarios.sh "$@") > "$work/out" 2> "$work/err" || rc=$?
  out="$(cat "$work/out")"; err="$(cat "$work/err")"
}
all_app=$'frontend/scripts/live-app-one.mjs\nfrontend/scripts/live-app-two.mjs'
all_pack=$'packfiles/live-zpack-one.mjs\npackfiles/live-zpack-two.mjs'
# The sort is by file name, so the pack's (live-zpack-*) come after the app's.
unset_list="$all_app"$'\n'"$all_pack"

run -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$unset_list" ]; then ok "MV_SCENARIOS unset: the list is the app's scenarios and the pack's, as before"; else bad "unset list" "rc=$rc" "$out"; fi
run MV_SCENARIOS= -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$unset_list" ]; then ok "MV_SCENARIOS empty is the same as unset"; else bad "empty list" "rc=$rc" "$out"; fi

run MV_SCENARIOS=pack -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$all_pack" ]; then ok "MV_SCENARIOS=pack: only the pack's scenarios, none of the app's"; else bad "pack list" "rc=$rc" "$out"; fi
run MV_SCENARIOS=pack MV_SHARD=1/1 -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$all_pack" ]; then ok "MV_SCENARIOS=pack with MV_SHARD=1/1: the same list"; else bad "pack shard list" "rc=$rc" "$out"; fi

run MV_SCENARIOS=bogus -- --list
if [ "$rc" -eq 2 ] && [ -z "$out" ]; then ok "an unknown MV_SCENARIOS value is refused (exit 2, no list)"; else bad "unknown value, --list" "rc=$rc" "$out"; fi
run MV_SCENARIOS=app -- --list
if [ "$rc" -eq 2 ]; then ok "MV_SCENARIOS=app is refused too"; else bad "MV_SCENARIOS=app" "rc=$rc" "$out"; fi
run MV_SCENARIOS=bogus -- --leg
if [ "$rc" -eq 2 ]; then ok "an unknown MV_SCENARIOS value is refused with --leg"; else bad "unknown value, --leg" "rc=$rc"; fi

# the pack with nothing in it
rm -f "$tree"/packfiles/live-*.mjs
run MV_SCENARIOS=pack -- --list
if [ "$rc" -eq 2 ] && [ -z "$out" ]; then ok "an empty pack: --list exits 2"; else bad "empty pack --list" "rc=$rc" "$out"; fi
run MV_SCENARIOS=pack -- --leg
if [ "$rc" -eq 2 ]; then ok "an empty pack: --leg exits 2, before any build"; else bad "empty pack --leg" "rc=$rc" "$out"; fi
# never.sh stands in for the feed: if a plain run gets as far as feeding the instance it leaves $work/fed behind.
printf '#!/bin/sh\n: > "%s/fed"\nexit 1\n' "$work" > "$work/never.sh"
chmod +x "$work/never.sh"
rm -f "$work/fed"
run MV_SCENARIOS=pack MV_ENV_SCRIPT="$work/never.sh" -- 
if [ "$rc" -eq 2 ] && [ ! -e "$work/fed" ]; then ok "an empty pack: a plain run exits 2 before it feeds the instance"; else bad "empty pack plain run" "rc=$rc" "$err"; fi
run -- --leg
if [ "$rc" -eq 0 ]; then ok "MV_SCENARIOS unset: --leg is untouched by an empty pack"; else bad "unset --leg, empty pack" "rc=$rc" "$err"; fi
run -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$all_app" ]; then ok "MV_SCENARIOS unset: the list is unchanged by an empty pack"; else bad "unset list, empty pack" "$out"; fi
: > "$tree/packfiles/live-zpack-one.mjs"; : > "$tree/packfiles/live-zpack-two.mjs"

run MV_SCENARIOS=pack -- --leg
if [ "$rc" -eq 0 ]; then ok "a pack with scenarios: --leg exits 0"; else bad "pack --leg" "rc=$rc" "$err"; fi
# listing the quarantined ones may be empty: that is not an empty pack
run MV_SCENARIOS=pack MV_QUARANTINE=only -- --list
if [ "$rc" -eq 0 ] && [ -z "$out" ]; then ok "a pack with scenarios, none quarantined: the quarantine listing is empty and exits 0"; else bad "quarantine listing" "rc=$rc" "$out"; fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
