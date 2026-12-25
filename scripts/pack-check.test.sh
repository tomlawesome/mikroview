#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for pack-check.sh (ai/mikroview#1794, ai/glass#23): the one entry point that tries a packed, unreleased
# Glass engine and skin in the app. It runs in a made-up checkout whose npm, node, go and make are stand-ins, first on
# PATH, that record what they were called with: order, arguments, working folder and the values the script exports.
# Nothing is installed, built or started. The values the script must export are read from .gitlab-ci.yml.
#
# PACK_CHECK=<path> runs another implementation (default: the one beside this file). CI_FILE=<path> names the CI file.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$here/.." && pwd)"
script="${PACK_CHECK:-$here/pack-check.sh}"
ci_file="${CI_FILE:-$repo_root/.gitlab-ci.yml}"
work="$(mktemp -d "${TMPDIR:-/tmp}/pack-check.XXXXXX")"
trap 'rm -rf "$work"' EXIT
pass=0; fail=0

ok()  { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; shift; for l in "$@"; do echo "       $l"; done; fail=$((fail + 1)); }

[ -f "$script" ] || { echo "FAIL script under test is missing: $script"; exit 1; }

# --- the values the CI file gives (top-level `variables:`) ---------------------------------------------------------
ci_var() {
  awk -v k="$1" '
    /^variables:/ { inv = 1; next }
    inv && /^[^ #]/ { inv = 0 }
    inv && $1 == k ":" {
      v = $0; sub(/^[^:]*:[ ]*/, "", v); gsub(/^"|"$/, "", v); print v; exit
    }' "$ci_file"
}
want_goflags="$(ci_var GOFLAGS)"
want_goprivate="$(ci_var GOPRIVATE)"
want_required="$(ci_var GLASS_REQUIRED)"
reg_template="$(ci_var PACK_NPM_REGISTRY)"
api="https://ci.example.invalid/api/v4"
want_registry="${reg_template//\$\{CI_API_V4_URL\}/$api}"
for v in want_goflags want_goprivate want_required reg_template; do
  [ -n "${!v}" ] || { echo "FAIL could not read $v from $ci_file"; exit 1; }
done
case "$want_registry" in *'${'*|*'$'*) echo "FAIL registry not resolved: $want_registry"; exit 1 ;; esac

# --- the made-up checkout ----------------------------------------------------------------------------------------
repo="$work/repo"; stubs="$work/stubs"; home="$work/home"; dir="$work/pack"
COMMIT="$(printf 'd%.0s' $(seq 40))"
FAKE_TOKEN="fake-job-token-not-a-secret"
mkdir -p "$repo/scripts" "$repo/frontend" "$stubs" "$home" "$dir"
cp "$script" "$repo/scripts/pack-check.sh"
: > "$repo/scripts/pack-override.mjs"
printf '{"commit": "%s", "pipeline": "77", "packages": []}\n' "$COMMIT" > "$dir/manifest.json"
: > "$dir/engine.tgz"; : > "$dir/mikroview.tgz"
printf '# comment\nlive-aaa-quarantined\nlive-bbb-quarantined\n' > "$repo/scripts/quarantine.txt"

# Every stand-in appends one line: name | args | working folder | exported values | npmrc state.
# FAIL_ON="<name> <args prefix>" makes the matching call exit 7. SCEN_LINE is what `make` prints as its summary.
record_body='
rec="${REC:?}"
line="$NAME|$*|$PWD|GOFLAGS=${GOFLAGS-<unset>}|GOPRIVATE=${GOPRIVATE-<unset>}|GLASS_REQUIRED=${GLASS_REQUIRED-<unset>}|PACK_NPM_REGISTRY=${PACK_NPM_REGISTRY-<unset>}|MV_SKIN_REF=${MV_SKIN_REF-<unset>}|MV_SCENARIOS=${MV_SCENARIOS-<unset>}|MV_SHARD=${MV_SHARD-<unset>}|token=${CI_JOB_TOKEN+set}"
if [ -f "$HOME/.npmrc" ]; then line="$line|npmrc=$(tr "\n" "~" < "$HOME/.npmrc")"; else line="$line|npmrc=none"; fi
echo "$line" >> "$rec"
case "$NAME $*" in "${FAIL_ON:-@@none@@}"*) exit 7 ;; esac
'
for n in npm go; do
  printf '#!/bin/sh\nNAME=%s\n%s\nexit 0\n' "$n" "$record_body" > "$stubs/$n"
done
cat > "$stubs/node" <<STUB
#!/bin/sh
NAME=node
$record_body
if [ "\$2" = commit ]; then sed -n 's/.*"commit": *"\([0-9a-f]*\)".*/\1/p' "\$3/manifest.json"; fi
exit 0
STUB
cat > "$stubs/make" <<STUB
#!/bin/sh
NAME=make
$record_body
echo "MAKE-RAN"
echo "\${SCEN_LINE-SCENARIOS shard 1/1: 3 run, 0 failed}"
exit 0
STUB
# the repository's own helper scripts, as stand-ins
cat > "$repo/scripts/skin-app-tests.sh" <<STUB
#!/usr/bin/env bash
NAME=skin-app-tests.sh
$record_body
exit 0
STUB
{
  printf '#!/usr/bin/env bash\nNAME=run-scenarios.sh\n%s\n' "$record_body"
  cat <<'STUB'
# --list with MV_QUARANTINE=only: the quarantined names; plain --list: one that is not.
# PACK_EMPTY=1 stands for an installed pack with no scenario: MV_SCENARIOS=pack is then refused with exit 2.
if [ "${MV_SCENARIOS-}" = pack ] && [ -n "${PACK_EMPTY-}" ]; then echo "run-scenarios: empty pack" >&2; exit 2; fi
root="$(cd "$(dirname "$0")/.." && pwd)"
if [ "${MV_QUARANTINE-}" = only ]; then grep '^live-' "$root/scripts/quarantine.txt"; else echo live-ordinary-scenario; fi
STUB
} > "$repo/scripts/run-scenarios.sh"
chmod +x "$stubs"/* "$repo/scripts/skin-app-tests.sh" "$repo/scripts/run-scenarios.sh"

# run <args...> (env: EXTRA="VAR=val ...", FAIL_ON, SCEN_LINE): sets rc, out, err, rec (the recorded lines)
run() {
  : > "$work/rec"; rm -f "$home/.npmrc"
  [ -z "${PRE_NPMRC-}" ] || printf '%s\n' "$PRE_NPMRC" > "$home/.npmrc"
  local -a extra=(); [ -n "${EXTRA-}" ] && read -r -a extra <<< "$EXTRA"
  rc=0
  (cd "$repo" && env -i PATH="$stubs:/usr/bin:/bin" HOME="$home" TMPDIR="$work" REC="$work/rec" \
      CI_API_V4_URL="$api" ${FAIL_ON:+FAIL_ON="$FAIL_ON"} ${SCEN_LINE:+SCEN_LINE="$SCEN_LINE"} "${extra[@]}" \
      bash "$repo/scripts/pack-check.sh" "$@") > "$work/out" 2> "$work/err" || rc=$?
  out="$(cat "$work/out")"; err="$(cat "$work/err")"; rec="$(cat "$work/rec")"
}
# steps: the recorded lines as "name args", leaving out the `commit` lookup and the plain listing helper
steps() { printf '%s\n' "$rec" | awk -F'|' '$1 != "" && $1 != "run-scenarios.sh" && $2 !~ /^[^ ]*pack-override\.mjs commit /{ print $1 " " $2 }' | sed "s#$dir#DIR#g; s#[^ ]*/pack-override\.mjs#pack-override.mjs#"; }
# nth_call <mode> <n>: the n-th recorded call of a clean run, as "name args" (what FAIL_ON matches)
nth_call() {
  FAIL_ON= run "$1" "$dir"
  printf '%s\n' "$rec" | awk -F'|' '$1 != "run-scenarios.sh" && $2 !~ /pack-override\.mjs commit /{ print $1 " " $2 }' | sed -n "${2}p"
}
step_cwd() { printf '%s\n' "$rec" | awk -F'|' -v pat="$1" '($1 " " $2) ~ pat { print $3; exit }'; }

# --- 1. arguments ------------------------------------------------------------------------------------------------
check_refused() {
  local label="$1"; shift
  EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run "$@"
  if [ "$rc" -eq 2 ] && [ -z "$rec" ] && [ ! -e "$home/.npmrc" ]; then ok "refused, exit 2, nothing recorded: $label"
  else bad "refused: $label" "rc=$rc recorded=[$rec] npmrc=$([ -e "$home/.npmrc" ] && echo yes || echo no)"; fi
}
check_refused "no arguments"
check_refused "unknown mode" bogus "$dir"
check_refused "fetch as a mode" fetch "$dir"
check_refused "quick without a dir" quick
check_refused "scenarios without a dir" scenarios
check_refused "dir that does not exist" quick "$work/nope"
mkdir -p "$work/empty"
check_refused "dir without manifest.json" scenarios "$work/empty"

# --- 3. quick: order, working folders, stop at each step ------------------------------------------------------------
quick_steps="npm ci --ignore-scripts
node pack-override.mjs install DIR
npm run check
skin-app-tests.sh 
npm run build
node pack-override.mjs verify DIR"
scen_steps="npm ci --ignore-scripts
node pack-override.mjs install DIR
make live-check
node pack-override.mjs verify DIR"

run quick "$dir"
if [ "$rc" -eq 0 ] && [ "$(steps | sed 's/^make live-check.*/make live-check/')" = "$quick_steps" ]; then ok "quick: six steps in order, exit 0"
else bad "quick order" "rc=$rc" "got:" "$(steps)" "$err"; fi
if [ "$(step_cwd '^npm ci')" = "$repo/frontend" ] && [ "$(step_cwd '^npm run check')" = "$repo/frontend" ] \
   && [ "$(step_cwd '^npm run build')" = "$repo/frontend" ] && [ "$(step_cwd 'pack-override.mjs install')" = "$repo" ] \
   && [ "$(step_cwd 'pack-override.mjs verify')" = "$repo" ]; then ok "quick: npm steps in frontend/, pack-override in the repository root"
else bad "quick working folders" "$rec"; fi
if printf '%s\n' "$rec" | grep -F 'skin-app-tests.sh|' | grep -F >/dev/null "MV_SKIN_REF=$COMMIT|"; then ok "quick: skin-app-tests.sh runs with MV_SKIN_REF set to the manifest's commit"
else bad "quick MV_SKIN_REF" "$rec"; fi
if [ "$(printf '%s\n' "$rec" | tail -n 1 | cut -d'|' -f2 | sed "s#[^ ]*/pack-override#pack-override#")" = "pack-override.mjs verify $dir" ]; then ok "quick: verify is the last command run"
else bad "quick verify last" "$rec"; fi

for i in 1 2 3 4 5 6; do
  target="$(nth_call quick "$i")"
  FAIL_ON="$target" run quick "$dir"
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ] && [ "$(steps | wc -l)" -eq "$i" ]; then
    ok "quick: stops at a failing step $i (${target%% *}), rc=$rc, nothing after it runs"
  else bad "quick stop at step $i" "rc=$rc" "failing: $target" "ran:" "$(steps)"; fi
done

# --- 4. scenarios -------------------------------------------------------------------------------------------------
run scenarios "$dir"
if [ "$rc" -eq 0 ] && [ "$(steps | sed 's/^make live-check.*/make live-check/')" = "$scen_steps" ]; then ok "scenarios: four steps in order, exit 0"
else bad "scenarios order" "rc=$rc" "got:" "$(steps)" "$err"; fi
mk="$(printf '%s\n' "$rec" | grep '^make|')"
if printf '%s\n' "$mk" | grep >/dev/null 'live-check'; then
  if { printf '%s' "$mk" | grep -F >/dev/null 'MV_SCENARIOS=pack|' || printf '%s' "$mk" | grep -F >/dev/null 'MV_SCENARIOS=pack'; } \
     && printf '%s' "$mk" | grep -F >/dev/null 'MV_SHARD=1/1'; then ok "scenarios: make live-check gets MV_SCENARIOS=pack and MV_SHARD=1/1"
  else bad "scenarios make environment" "$mk"; fi
  if [ "$(step_cwd '^make ')" = "$repo" ]; then ok "scenarios: make runs in the repository root"; else bad "scenarios make cwd" "$mk"; fi
fi
if [ "$(printf '%s\n' "$rec" | tail -n 1 | cut -d'|' -f2 | sed "s#[^ ]*/pack-override#pack-override#")" = "pack-override.mjs verify $dir" ]; then ok "scenarios: verify is the last command run"
else bad "scenarios verify last" "$rec"; fi
if printf '%s\n' "$out" | awk '/live-aaa-quarantined/{a=NR} /live-bbb-quarantined/{b=NR} /MAKE-RAN/{m=NR} END{exit !(a && b && m && a < m && b < m)}' \
   && ! printf '%s\n' "$out" | grep >/dev/null 'live-ordinary-scenario'; then ok "scenarios: names the quarantined scenarios, before make runs, and no others"
else bad "scenarios quarantined names" "$out"; fi

for i in 1 2 3 4; do
  target="$(nth_call scenarios "$i")"
  FAIL_ON="$target" run scenarios "$dir"
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ] && [ "$(steps | wc -l)" -eq "$i" ]; then
    ok "scenarios: stops at a failing step $i (${target%% *}), rc=$rc, nothing after it runs"
  else bad "scenarios stop at step $i" "rc=$rc" "failing: $target" "ran:" "$(steps)"; fi
done

SCEN_LINE="SCENARIOS shard 1/1: 0 run, 0 failed" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: a run that drove none (0 run) exits non-zero"; else bad "scenarios drove none" "rc=$rc" "$out"; fi
SCEN_LINE="no summary at all" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: a run with no scenario summary exits non-zero"; else bad "scenarios no summary" "rc=$rc" "$out"; fi
SCEN_LINE="SCENARIOS shard 1/1: 2 run, 0 failed" run scenarios "$dir"
if [ "$rc" -eq 0 ]; then ok "scenarios: a run that drove two exits 0"; else bad "scenarios drove two" "rc=$rc" "$err"; fi

# --- 4b. the part of the scenarios (MV_SHARD, ai/glass#23 item 15) ------------------------------------------------------
# unset or empty means 1/1; the value is what `make live-check` receives; a malformed one exits 2 before anything runs
# (no npm, node or make call, no npmrc written); quick does not use it.
for v in "" "unset"; do
  if [ "$v" = unset ]; then run scenarios "$dir"; else EXTRA="MV_SHARD=" run scenarios "$dir"; fi
  if [ "$rc" -eq 0 ] && printf '%s\n' "$rec" | grep '^make|' | grep -F 'MV_SHARD=1/1|' >/dev/null; then ok "scenarios: MV_SHARD ${v:-empty} runs the whole as 1/1 (exit 0)"
  else bad "scenarios MV_SHARD ${v:-empty}" "rc=$rc" "$rec" "$err"; fi
done
for part in 1/3 2/3 3/3 5/8; do
  SCEN_LINE="SCENARIOS shard $part: 4 run, 0 failed" EXTRA="MV_SHARD=$part" run scenarios "$dir"
  if [ "$rc" -eq 0 ] && printf '%s\n' "$rec" | grep '^make|' | grep -F "MV_SHARD=$part|" >/dev/null && printf '%s\n' "$rec" | grep '^make|' | grep -F 'MV_SCENARIOS=pack|' >/dev/null; then
    ok "scenarios: MV_SHARD=$part reaches make live-check, and its own summary line passes"
  else bad "scenarios MV_SHARD=$part" "rc=$rc" "$rec" "$err"; fi
done
for bad_value in 0/3 4/3 3 a/b 1/9 1/3x; do
  EXTRA="MV_SHARD=$bad_value CI_JOB_TOKEN=$FAKE_TOKEN" run scenarios "$dir"
  if [ "$rc" -eq 2 ] && [ -z "$rec" ] && [ ! -e "$home/.npmrc" ]; then ok "scenarios: MV_SHARD=$bad_value is refused, exit 2, nothing recorded, no npmrc"
  else bad "scenarios MV_SHARD=$bad_value" "rc=$rc recorded=[$rec] npmrc=$([ -e "$home/.npmrc" ] && echo yes || echo no)"; fi
done
# the summary has to be the one for the same part
SCEN_LINE="SCENARIOS shard 1/3: 4 run, 0 failed" EXTRA="MV_SHARD=2/3" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: a summary for another part (1/3 when 2/3 ran) does not count, non-zero exit"; else bad "other part's summary" "rc=$rc" "$out"; fi
SCEN_LINE="SCENARIOS shard 1/1: 4 run, 0 failed" EXTRA="MV_SHARD=2/3" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: the whole run's summary (1/1) does not count for 2/3, non-zero exit"; else bad "1/1 summary for 2/3" "rc=$rc" "$out"; fi
SCEN_LINE="SCENARIOS shard 2/3: 0 run, 0 failed" EXTRA="MV_SHARD=2/3" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: a part that drove none (2/3, 0 run) exits non-zero"; else bad "2/3 drove none" "rc=$rc" "$out"; fi
SCEN_LINE="SCENARIOS: 4 run, 0 failed" EXTRA="MV_SHARD=2/3" run scenarios "$dir"
if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then ok "scenarios: a summary with no part in it does not count for 2/3"; else bad "unsharded summary for 2/3" "rc=$rc" "$out"; fi
SCEN_LINE="SCENARIOS shard 2/3: 1 run, 0 failed" EXTRA="MV_SHARD=2/3" run scenarios "$dir"
if [ "$rc" -eq 0 ]; then ok "scenarios: a part that drove one (2/3, 1 run) exits 0"; else bad "2/3 drove one" "rc=$rc" "$err"; fi
# quick has no part
for v in 2/3 0/3 junk; do
  EXTRA="MV_SHARD=$v" run quick "$dir"
  if [ "$rc" -eq 0 ] && [ "$(steps)" = "$quick_steps" ]; then ok "quick: MV_SHARD=$v is not read (six steps, exit 0)"; else bad "quick MV_SHARD=$v" "rc=$rc" "$(steps)" "$err"; fi
done

# --- 2. exported values, registry, npmrc -----------------------------------------------------------------------------
for mode in quick scenarios; do
  EXTRA="GOFLAGS=-mod=mod GOPRIVATE=elsewhere GLASS_REQUIRED=0" run "$mode" "$dir"
  want_line="GOFLAGS=$want_goflags|GOPRIVATE=$want_goprivate|GLASS_REQUIRED=$want_required|PACK_NPM_REGISTRY=$want_registry"
  bad_lines="$(printf '%s\n' "$rec" | grep -vF "$want_line")"
  if [ -n "$rec" ] && [ -z "$bad_lines" ]; then ok "$mode: every command sees the CI file's GOFLAGS, GOPRIVATE, GLASS_REQUIRED and registry"
  else bad "$mode exported values" "wanted $want_line" "$bad_lines"; fi
done

EXTRA="PACK_NPM_REGISTRY=https://custom.example.invalid/pk/ CI_JOB_TOKEN=$FAKE_TOKEN" run quick "$dir"
if [ -n "$rec" ] && ! printf '%s\n' "$rec" | grep -vF 'PACK_NPM_REGISTRY=https://custom.example.invalid/pk/|' | grep >/dev/null . \
   && printf '%s\n' "$rec" | head -n 1 | grep -F >/dev/null '@glass:registry=https://custom.example.invalid/pk/~//custom.example.invalid/pk/:_authToken='; then
  ok "a PACK_NPM_REGISTRY already set is kept, in the environment and in the npmrc"
else bad "PACK_NPM_REGISTRY kept" "$rec"; fi

EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run quick "$dir"
want_npmrc="npmrc=@glass:registry=$want_registry~//${want_registry#*://}:_authToken=$FAKE_TOKEN~"
if [ "$rc" -eq 0 ] && [ -n "$rec" ] && printf '%s\n' "$rec" | head -n 1 | grep -F >/dev/null "|$want_npmrc"; then ok "CI_JOB_TOKEN set: the npmrc is written as .pack_registry writes it, before the first command (npm ci)"
else bad "npmrc content" "wanted $want_npmrc" "$rec"; fi
if ! printf '%s\n%s\n' "$out" "$err" | grep -F >/dev/null "$FAKE_TOKEN"; then ok "the token value is never printed"; else bad "token printed" "$out" "$err"; fi
run quick "$dir"
if [ "$rc" -eq 0 ] && [ ! -e "$home/.npmrc" ] && ! printf '%s\n' "$rec" | grep -vF '|npmrc=none' | grep >/dev/null .; then ok "CI_JOB_TOKEN unset: no npmrc is written"
else bad "npmrc without token" "$rec"; fi
EXTRA="CI_JOB_TOKEN=" run quick "$dir"
if [ ! -e "$home/.npmrc" ]; then ok "CI_JOB_TOKEN empty: no npmrc is written"; else bad "npmrc with empty token"; fi

# --- A. the job token does not reach the packed code ---------------------------------------------------------------------
# After install: no CI_JOB_TOKEN in check, build, make, the quarantine listing or verify, and the npmrc the script wrote
# is gone (an earlier one put back as it was) before they run, and after a run that failed anywhere.
ORIGINAL_NPMRC="registry=https://original.example.invalid/"
packed_code_clean() { # <label> <expected npmrc state after install: none | original>
  local label="$1" want="$2" bad="" line name args
  while IFS= read -r line; do
    name="${line%%|*}"; args="$(printf '%s' "$line" | cut -d'|' -f2)"
    case "$name $args" in
      "npm run check"*|"npm run build"*|"make live-check"*|"run-scenarios.sh --list"*|*"pack-override.mjs verify"*|"skin-app-tests.sh"*) ;;
      *) continue ;;
    esac
    case "$name $args" in skin-app-tests.sh*) tok_ok="any" ;; *) tok_ok="unset" ;; esac
    [ "$tok_ok" = any ] || case "$line" in *"|token=|"*) ;; *) bad="$bad
token still set: $name $args" ;; esac
    case "$want" in
      none) case "$line" in *"|npmrc=none") ;; *) bad="$bad
npmrc still there: $name $args" ;; esac ;;
      original) case "$line" in *"|npmrc=$ORIGINAL_NPMRC~") ;; *) bad="$bad
npmrc is not the original: $name $args" ;; esac ;;
    esac
  done <<< "$rec"
  if [ -z "$bad" ] && printf '%s\n' "$rec" | grep -E >/dev/null '^(npm\|run check|npm\|run build|make\|live-check)'; then ok "$label"
  else bad "$label" "$bad" "$rec"; fi
  # a leaked token would show in the output of a failing run too
}
for mode in quick scenarios; do
  EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run "$mode" "$dir"
  packed_code_clean "$mode: after the install, no token and no npmrc for check, build, make, the listing and verify" none
  if [ ! -e "$home/.npmrc" ]; then ok "$mode: no npmrc is left behind after a run"; else bad "$mode: npmrc left behind"; fi
  PRE_NPMRC="$ORIGINAL_NPMRC" EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run "$mode" "$dir"
  packed_code_clean "$mode: an npmrc that was there before is what the later commands see" original
  if [ "$(cat "$home/.npmrc" 2>/dev/null)" = "$ORIGINAL_NPMRC" ]; then ok "$mode: the earlier npmrc is put back as it was"; else bad "$mode: earlier npmrc not restored" "$(cat "$home/.npmrc" 2>&1)"; fi
  n=6; [ "$mode" = scenarios ] && n=4
  for i in $(seq 1 "$n"); do
    target="$(nth_call "$mode" "$i")"
    FAIL_ON="$target" EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run "$mode" "$dir"
    if [ "$rc" -ne 0 ] && [ ! -e "$home/.npmrc" ]; then ok "$mode: a run failing at step $i (${target%% *}) leaves no npmrc"
    else bad "$mode: npmrc after failure at step $i" "rc=$rc"; fi
    FAIL_ON="$target" PRE_NPMRC="$ORIGINAL_NPMRC" EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run "$mode" "$dir"
    if [ "$rc" -ne 0 ] && [ "$(cat "$home/.npmrc" 2>/dev/null)" = "$ORIGINAL_NPMRC" ]; then ok "$mode: a run failing at step $i puts the earlier npmrc back"
    else bad "$mode: earlier npmrc after failure at step $i" "rc=$rc" "$(cat "$home/.npmrc" 2>&1)"; fi
  done
done
# the failing run that printed nothing of the token
FAIL_ON="npm ci" EXTRA="CI_JOB_TOKEN=$FAKE_TOKEN" run quick "$dir"
if ! printf '%s\n%s\n' "$out" "$err" | grep -F >/dev/null "$FAKE_TOKEN"; then ok "a failing run does not print the token"; else bad "token printed by a failing run"; fi

# --- C. an empty pack is refused before any build starts ------------------------------------------------------------------
PACK_EMPTY=1 EXTRA="PACK_EMPTY=1" run scenarios "$dir"
if [ "$rc" -ne 0 ] && ! printf '%s\n' "$rec" | grep >/dev/null '^make|' && ! printf '%s\n' "$rec" | grep >/dev/null 'pack-override.mjs verify'; then
  ok "scenarios: an empty pack is met before make runs (nothing after the refusal runs)"
else bad "scenarios with an empty pack" "rc=$rc" "$rec"; fi

# --- 5. no other CI variable, no cache ----------------------------------------------------------------------------------
used="$(grep -v '^[[:space:]]*#' "$script" | grep -o 'CI_[A-Z0-9_]*' | sort -u | tr '\n' ' ')"
if [ -z "$(printf '%s' "$used" | tr ' ' '\n' | grep -vxE 'CI_JOB_TOKEN|CI_API_V4_URL|')" ]; then ok "the script reads no CI variable but CI_JOB_TOKEN and CI_API_V4_URL (names seen: ${used:-none})"
else bad "other CI variables" "$used"; fi
if ! grep -v '^[[:space:]]*#' "$script" | grep -i >/dev/null 'cache'; then ok "the script uses no cache"; else bad "cache used" "$(grep -vn '^[[:space:]]*#' "$script" | grep -i cache)"; fi

# --- 6. the docs ----------------------------------------------------------------------------------------------------
doc="$repo_root/docs/quality-strategy.md"
if grep -qF 'scripts/pack-check.sh' "$doc" && grep -qE 'pack-check\.sh +quick' "$doc" && grep -qE 'pack-check\.sh +scenarios' "$doc"; then
  ok "docs/quality-strategy.md describes the entry script and how to run it by hand (quick and scenarios)"
else bad "docs/quality-strategy.md lacks the entry script and its two modes"; fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
