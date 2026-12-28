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

# --- jobs filled by time, a pack's files spread over them (#1840) ------------------------------------------------------
# Without MV_SCENARIOS=pack the cut is still between families -- the app's (frontend/scripts/) by the first word after
# `live-`, a pack's by the first two -- and a pack's file counts as four of the app's. So the pack's twelve files (one
# first word) no longer stay in one job.
for n in 2 3; do
  holders=0; count=0; split=""; declare -A seen=()
  for i in $(seq 1 "$n"); do
    run MV_SHARD="$i/$n" -- --list
    c="$(printf '%s\n' "$out" | grep -c 'packfiles/live-alpha')"
    if [ "$c" -gt 0 ]; then holders=$((holders + 1)); count=$((count + c)); fi
    while IFS= read -r f; do
      case "$f" in packfiles/*) ;; *) continue ;; esac
      g="$(group_of "$f")"
      if [ -n "${seen[$g]-}" ] && [ "${seen[$g]}" != "$i" ]; then split="$split $g(parts ${seen[$g]},$i)"; fi
      seen[$g]="$i"
    done <<< "$out"
  done
  unset seen
  if [ "$count" -eq 12 ] && [ "$holders" -gt 1 ]; then ok "MV_SCENARIOS unset, N=$n: the pack's twelve files reach $holders jobs"
  else bad "unset N=$n spreads a pack's files over jobs" "jobs holding them: $holders, files: $count"; fi
  if [ -z "$split" ]; then ok "MV_SCENARIOS unset, N=$n: no two-word group of the pack is split"; else bad "unset N=$n split pack groups" "$split"; fi
done

# mk_tree "<app names>" "<pack names>": replaces the made-up tree's scenarios (names without `live-` and `.mjs`)
mk_tree() {
  local n
  rm -f "$tree"/packfiles/live-*.mjs "$tree"/frontend/scripts/live-*.mjs
  for n in live-browser live-kit; do : > "$tree/frontend/scripts/$n.mjs"; done
  for n in $1; do : > "$tree/frontend/scripts/live-$n.mjs"; done
  for n in $2; do : > "$tree/packfiles/live-$n.mjs"; done
}
# weight_of <file>: expected time, a pack's file counts as four of the app's
weight_of() { case "$1" in packfiles/*) echo 4 ;; *) echo 1 ;; esac; }
# key_of <file>: its family, the kind and the first word (app) or the first two (pack)
key_of() {
  local g="${1##*/live-}"; g="${g%.mjs}"
  case "$1" in packfiles/*) printf 'pack:%s' "$(printf '%s' "$g" | awk -F'[-.]' '{ print ($2 == "" ? $1 : $1 "-" $2) }')" ;;
               *) printf 'app:%s' "$(printf '%s' "$g" | awk -F'[-.]' '{ print $1 }')" ;; esac
}
# check_jobs <label> <env assignments...>: for N = 1 to 8 every file is in exactly one job and in order, no family is split,
# and no job is more than one family over its share of the total weight.
check_jobs() {
  local label="$1" n i f k w tot maxg job
  shift
  run "$@" -- --list; local whole="$out"
  tot=0; declare -A gw=(); maxg=0
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    w="$(weight_of "$f")"; k="$(key_of "$f")"; tot=$((tot + w)); gw[$k]=$(( ${gw[$k]:-0} + w ))
  done <<< "$whole"
  for k in "${!gw[@]}"; do [ "${gw[$k]}" -le "$maxg" ] || maxg="${gw[$k]}"; done
  for n in 1 2 3 4 5 6 7 8; do
    local joined="" split="" over=""; declare -A seen=()
    for i in $(seq 1 "$n"); do
      run "$@" MV_SHARD="$i/$n" -- --list
      [ "$rc" -eq 0 ] || { split="$split rc=$rc at $i/$n"; continue; }
      joined="$joined$out"$'\n'; job=0
      while IFS= read -r f; do
        [ -n "$f" ] || continue
        k="$(key_of "$f")"; job=$((job + $(weight_of "$f")))
        if [ -n "${seen[$k]-}" ] && [ "${seen[$k]}" != "$i" ]; then split="$split $k(jobs ${seen[$k]},$i)"; fi
        seen[$k]="$i"
      done <<< "$out"
      [ $((job * n)) -le $((tot + n * maxg)) ] || over="$over job $i/$n weighs $job of $tot"
    done
    unset seen
    joined="$(printf '%s' "$joined" | grep .)"
    if [ "$joined" = "$whole" ]; then ok "$label N=$n: every check is in exactly one job, in order"; else bad "$label N=$n coverage and order" "$joined"; fi
    if [ -z "$split" ]; then ok "$label N=$n: no family is split"; else bad "$label N=$n split families" "$split"; fi
    if [ -z "$over" ]; then ok "$label N=$n: no job is more than one family over its share of the time"; else bad "$label N=$n balance by time (a pack's file = 4)" "$over"; fi
  done
  unset gw
}

# The shape of the real tree: 121 app names in 40 families (c01..c20 sort before the pack, x01..x20 after) and 34 pack names
# in 20 two-word groups, the pack's first word between the two.
app_names=""; pack_names=""
for g in $(seq -w 1 20); do app_names="$app_names c$g-a c$g-b c$g-c x$g-a x$g-b x$g-c"; done
app_names="$app_names x20-d"
for g in $(seq -w 1 20); do
  pack_names="$pack_names pk-g$g-a"
  [ "$g" -gt 14 ] || pack_names="$pack_names pk-g$g-b"
done
mk_tree "$app_names" "$pack_names"
run -- --list
if [ "$(printf '%s\n' "$out" | grep -c '^frontend/')" -eq 121 ] && [ "$(printf '%s\n' "$out" | grep -c '^packfiles/')" -eq 34 ]; then ok "time split: the made-up list has 121 app names and 34 pack names"; else bad "made-up list shape" "$out"; fi
check_jobs "time split, MV_SCENARIOS unset"
check_jobs "time split, pack alone" MV_SCENARIOS=pack
for i in 1 2 3 4; do
  run MV_SHARD="$i/4" -- --list
  c="$(printf '%s\n' "$out" | grep -c '^packfiles/')"
  if [ "$c" -le 20 ]; then ok "time split N=4: job $i holds $c of the pack's checks (at most 20)"; else bad "N=4 job $i holds $c of the pack's checks" "limit is 20"; fi
done

# a pack file and an app file next to each other are never the same family
mk_tree "qq-a1 qq-a2 qq-a3 qq-a4" "qq-b"
run MV_SHARD=1/2 -- --list; j1="$out"; run MV_SHARD=2/2 -- --list; j2="$out"
if [ "$j1" = $'frontend/scripts/live-qq-a1.mjs\nfrontend/scripts/live-qq-a2.mjs\nfrontend/scripts/live-qq-a3.mjs\nfrontend/scripts/live-qq-a4.mjs' ] && [ "$j2" = "packfiles/live-qq-b.mjs" ]; then ok "an app family, then a pack file with the same first word: the cut falls between them (4 + 4)"; else bad "app then pack, same first word" "job 1: $j1" "job 2: $j2"; fi
mk_tree "rr-b1 rr-b2 rr-b3 rr-b4" "rr-a"
run MV_SHARD=1/2 -- --list; j1="$out"; run MV_SHARD=2/2 -- --list; j2="$out"
if [ "$j1" = "packfiles/live-rr-a.mjs" ] && [ "$j2" = $'frontend/scripts/live-rr-b1.mjs\nfrontend/scripts/live-rr-b2.mjs\nfrontend/scripts/live-rr-b3.mjs\nfrontend/scripts/live-rr-b4.mjs' ]; then ok "a pack file, then an app family with the same first word: the cut falls between them (4 + 4)"; else bad "pack then app, same first word" "job 1: $j1" "job 2: $j2"; fi

# the app's own files are cut only at a change of the first word: ss-a..ss-d stay together though the share falls inside them
mk_tree "ss-a ss-b ss-c ss-d tt-a tt-b" ""
run MV_SHARD=1/2 -- --list; j1="$out"; run MV_SHARD=2/2 -- --list; j2="$out"
if [ "$j1" = $'frontend/scripts/live-ss-a.mjs\nfrontend/scripts/live-ss-b.mjs\nfrontend/scripts/live-ss-c.mjs\nfrontend/scripts/live-ss-d.mjs' ] && [ "$j2" = $'frontend/scripts/live-tt-a.mjs\nfrontend/scripts/live-tt-b.mjs' ]; then ok "the app's files are cut at the first word only (ss-a..ss-d together)"; else bad "app family by first word" "job 1: $j1" "job 2: $j2"; fi

# --- exactly as today: fixed lists, written down from running the script before #1840 ------------------------------------
# expand <dir> <names>: the file list, one per line
expand() { local d="$1" n; local -a names; shift; read -ra names <<< "$*"; for n in "${names[@]}"; do echo "$d/live-$n.mjs"; done; }
today_app="aa-1 aa-2 aa-3 bb-1 cc-1 cc-2 dd ee-1 ee-2 ee-3 ee-4 ff-1"
today_pack="alpha-fall-beads alpha-fall alpha-hail alpha-mist-a alpha-mist-b alpha-rain-a alpha-rain-b alpha-rain-c alpha-snow alpha-wind-x alpha-wind alpha"
mk_tree "$today_app" ""
for n in $today_pack; do : > "$tree/packfiles/live-$n.mjs"; done
# no MV_SHARD: the list is the same as ever, the app's and the pack's together in file-name order
want="$(expand frontend/scripts aa-1 aa-2 aa-3; expand packfiles "$today_pack"; expand frontend/scripts bb-1 cc-1 cc-2 dd ee-1 ee-2 ee-3 ee-4 ff-1)"
run -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$want" ]; then ok "no MV_SHARD: the list is as before"; else bad "list without MV_SHARD" "$out"; fi
# the pack alone: the same cuts as before
want1="$(expand packfiles alpha-fall-beads alpha-fall alpha-hail alpha-mist-a alpha-mist-b)"
want2="$(expand packfiles alpha-rain-a alpha-rain-b alpha-rain-c)"
want3="$(expand packfiles alpha-snow alpha-wind-x alpha-wind alpha)"
run MV_SCENARIOS=pack MV_SHARD=1/3 -- --list; g1="$out"; run MV_SCENARIOS=pack MV_SHARD=2/3 -- --list; g2="$out"; run MV_SCENARIOS=pack MV_SHARD=3/3 -- --list; g3="$out"
if [ "$g1" = "$want1" ] && [ "$g2" = "$want2" ] && [ "$g3" = "$want3" ]; then ok "the pack alone, N=3: the same three jobs as before"; else bad "pack alone N=3" "$g1" "--" "$g2" "--" "$g3"; fi
want1="$(expand packfiles alpha-fall-beads alpha-fall alpha-hail)"
want2="$(expand packfiles alpha-mist-a alpha-mist-b alpha-rain-a alpha-rain-b alpha-rain-c)"
want3="$(expand packfiles alpha-snow)"
want4="$(expand packfiles alpha-wind-x alpha-wind alpha)"
run MV_SCENARIOS=pack MV_SHARD=1/4 -- --list; g1="$out"; run MV_SCENARIOS=pack MV_SHARD=2/4 -- --list; g2="$out"
run MV_SCENARIOS=pack MV_SHARD=3/4 -- --list; g3="$out"; run MV_SCENARIOS=pack MV_SHARD=4/4 -- --list; g4="$out"
if [ "$g1" = "$want1" ] && [ "$g2" = "$want2" ] && [ "$g3" = "$want3" ] && [ "$g4" = "$want4" ]; then ok "the pack alone, N=4: the same four jobs as before"; else bad "pack alone N=4" "$g1" "--" "$g2" "--" "$g3" "--" "$g4"; fi
# no pack installed (no theme-pack-live.mjs): the app's checks split as before
mv "$tree/frontend/scripts/theme-pack-live.mjs" "$work/theme-pack-live.mjs"
rm -f "$tree"/packfiles/live-*.mjs
want1="$(expand frontend/scripts aa-1 aa-2 aa-3 bb-1)"
want2="$(expand frontend/scripts cc-1 cc-2 dd ee-1 ee-2 ee-3 ee-4)"
want3="$(expand frontend/scripts ff-1)"
run MV_SHARD=1/3 -- --list; g1="$out"; run MV_SHARD=2/3 -- --list; g2="$out"; run MV_SHARD=3/3 -- --list; g3="$out"
if [ "$g1" = "$want1" ] && [ "$g2" = "$want2" ] && [ "$g3" = "$want3" ]; then ok "no pack installed, N=3: the same three jobs as before"; else bad "no pack N=3" "$g1" "--" "$g2" "--" "$g3"; fi
run MV_SHARD=1/1 -- --list
if [ "$rc" -eq 0 ] && [ "$out" = "$(expand frontend/scripts "$today_app")" ]; then ok "no pack installed, N=1: every check, in order"; else bad "no pack N=1" "$out"; fi
mv "$work/theme-pack-live.mjs" "$tree/frontend/scripts/theme-pack-live.mjs"
mk_tree "" ""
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
