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

# --- parts of a pack (ai/glass#23 item 15) ------------------------------------------------------------------------------
# MV_SCENARIOS=pack cuts between groups named by the first two words after `live-` (split at - or .); without it the cut
# stays by the first word. A made-up pack of twelve files, all with the first word `alpha`, in several multi-file groups.
rm -f "$tree"/packfiles/live-*.mjs
for n in alpha-fall-beads alpha-fall alpha-hail alpha-mist-a alpha-mist-b alpha-rain-a alpha-rain-b alpha-rain-c \
         alpha-snow alpha-wind-x alpha-wind alpha; do : > "$tree/packfiles/live-$n.mjs"; done
group_of() { local g="${1##*/live-}"; g="${g%.mjs}"; g="$(printf '%s' "$g" | awk -F'[-.]' '{ print ($2 == "" ? $1 : $1 "-" $2) }')"; printf '%s' "$g"; }

run MV_SCENARIOS=pack -- --list
whole_pack="$out"
if [ "$rc" -eq 0 ] && [ "$(printf '%s\n' "$whole_pack" | grep -c .)" -eq 12 ]; then ok "pack parts: the made-up pack lists twelve files"; else bad "pack list of twelve" "rc=$rc" "$out"; fi
if [ "$(group_of packfiles/live-alpha-fall-beads.mjs)" = alpha-fall ] && [ "$(group_of packfiles/live-alpha-fall.mjs)" = alpha-fall ] \
   && [ "$(group_of packfiles/live-alpha.mjs)" = alpha ]; then ok "pack parts: (the test's own reading of a group name)"; else bad "group_of"; fi

for n in 1 2 3 4 5 6 7 8; do
  joined=""; empty=0; split=""; declare -A seen=()
  for i in $(seq 1 "$n"); do
    run MV_SCENARIOS=pack MV_SHARD="$i/$n" -- --list
    [ "$rc" -eq 0 ] || { split="$split rc=$rc at $i/$n"; continue; }
    [ -n "$out" ] || empty=$((empty + 1))
    joined="$joined$out"$'\n'
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      g="$(group_of "$f")"
      if [ -n "${seen[$g]-}" ] && [ "${seen[$g]}" != "$i" ]; then split="$split $g(parts ${seen[$g]},$i)"; fi
      seen[$g]="$i"
    done <<< "$out"
  done
  unset seen
  joined="$(printf '%s' "$joined" | grep .)"
  if [ "$joined" = "$whole_pack" ]; then ok "pack parts N=$n: every scenario is in exactly one part, in order"; else bad "pack N=$n coverage and order" "$joined"; fi
  if [ -z "$split" ]; then ok "pack parts N=$n: no group is split between parts"; else bad "pack N=$n split groups" "$split"; fi
  [ "$n" -gt 3 ] || { [ "$empty" -eq 0 ] && ok "pack parts N=$n: no part is empty" || bad "pack N=$n has $empty empty part(s)"; }
done

# the point of the finer cut: the files of one first word reach more than one part
spread=""
for i in 1 2 3; do run MV_SCENARIOS=pack MV_SHARD="$i/3" -- --list; spread="$spread$(printf '%s\n' "$out" | grep -c .) "; done
case "$spread" in "12 0 0 "|"0 12 0 "|"0 0 12 ") bad "pack N=3: all twelve files of one first word sit in one part" "$spread" ;; *) ok "pack N=3: files of one first word are spread over parts ($spread)" ;; esac
run MV_SCENARIOS=pack MV_SHARD=1/3 -- --list; p1="$out"
if printf '%s\n' "$p1" | grep 'live-alpha-fall-beads' >/dev/null && printf '%s\n' "$p1" | grep 'live-alpha-fall.mjs' >/dev/null; then ok "pack N=3: alpha-fall-beads and alpha-fall are in the same part"; else bad "alpha-fall group" "$p1"; fi

# without MV_SCENARIOS=pack: by the first word only, so the pack's files (one first word) stay together
for n in 2 3; do
  holders=0; count=0
  for i in $(seq 1 "$n"); do
    run MV_SHARD="$i/$n" -- --list
    c="$(printf '%s\n' "$out" | grep -c 'packfiles/live-alpha')"
    if [ "$c" -gt 0 ]; then holders=$((holders + 1)); count=$((count + c)); fi
  done
  if [ "$holders" -eq 1 ] && [ "$count" -eq 12 ]; then ok "MV_SCENARIOS unset, N=$n: the pack's twelve files (one first word) stay in one part"
  else bad "unset N=$n keeps a first word together" "parts holding them: $holders, files: $count"; fi
done
# ai/glass#33: a scenario that exits 3 (the browser tab crashed) is a failure like any other, and the script's
# own RESULT line is not followed by a second one. Real runs, with a stand-in feeder and made-up scenarios.
rm -f "$tree"/packfiles/live-*.mjs "$tree"/frontend/scripts/live-app-*.mjs
printf '#!/bin/sh\nexit 0\n' > "$work/feed.sh"; chmod +x "$work/feed.sh"
crash_line='RESULT: FAIL (the browser tab crashed; this is not a failed check)'
printf 'console.log(%s)\nprocess.exit(3)\n' "'$crash_line'" > "$tree/frontend/scripts/live-app-one.mjs"
run MV_ENV_SCRIPT="$work/feed.sh" -- 
n=$(printf '%s\n' "$out" | grep -c '^RESULT: ')
if [ "$rc" -ne 0 ]; then ok "a scenario exiting 3: the overall exit code is non-zero"; else bad "exit 3 overall code" "rc=$rc" "$out"; fi
if [ "$n" -eq 1 ] && printf '%s\n' "$out" | grep -xF "$crash_line" >/dev/null; then ok "a scenario exiting 3: only its own RESULT line, no second one"; else bad "exit 3 RESULT lines" "count=$n" "$out"; fi
if printf '%s\n' "$out" | grep 'without printing a result' >/dev/null; then bad "exit 3 gets the 'without printing a result' line" "$out"; else ok "a scenario exiting 3: no 'without printing a result' line"; fi
if printf '%s\n' "$out" | grep -x 'SCENARIOS: 1 run, 1 failed' >/dev/null; then ok "a scenario exiting 3 is counted as failed"; else bad "exit 3 counted" "$out"; fi
# exit 3 with several scenarios: the others still run and count
printf 'console.log("RESULT: PASS")\n' > "$tree/frontend/scripts/live-app-two.mjs"
run MV_ENV_SCRIPT="$work/feed.sh" -- 
if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -x 'SCENARIOS: 2 run, 1 failed' >/dev/null; then ok "a crash in one scenario does not stop the next, and the run still fails"; else bad "exit 3 then pass" "rc=$rc" "$out"; fi
# a silent exit 3 still gets the line the script has always printed for a scenario with no result
printf 'process.exit(3)\n' > "$tree/frontend/scripts/live-app-one.mjs"
run MV_ENV_SCRIPT="$work/feed.sh" -- 
if [ "$rc" -ne 0 ] && printf '%s\n' "$out" | grep -xF 'RESULT: FAIL (frontend/scripts/live-app-one.mjs exited 3 without printing a result)' >/dev/null; then ok "exit 3 with no result printed: the usual line, naming code 3"; else bad "silent exit 3" "rc=$rc" "$out"; fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
