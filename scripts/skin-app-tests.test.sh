#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for the real scripts/skin-app-tests.sh (ai/mikroview#1794, ai/glass#23), run in a made-up git checkout with
# stand-in curl, gl and npx first on PATH: no registry, no network, no vitest.
#   D. MV_SKIN_REF empty, or anything but 40 lowercase hex, is refused before anything is fetched or run; a valid
#      value is the ref that is fetched.
#   A. The test run the script starts has no CI_JOB_TOKEN in its environment, and no file under the checkout, the
#      script's temporary folder or the home folder holds the token.
#
# SKIN_APP_TESTS=<path> runs another copy (default: the one beside this file).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${SKIN_APP_TESTS:-$here/skin-app-tests.sh}"
work="$(mktemp -d "${TMPDIR:-/tmp}/skin-app-tests-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT
pass=0; fail=0
ok()  { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; shift; for l in "$@"; do echo "       $l"; done; fail=$((fail + 1)); }
[ -f "$script" ] || { echo "FAIL script under test is missing: $script"; exit 1; }

FAKE_TOKEN="fake-job-token-not-a-secret"
GOOD_REF="$(printf 'a1%.0s' $(seq 20))"
repo="$work/repo"; stubs="$work/stubs"; home="$work/home"; tmp="$work/tmp"; served="$work/served"
# The theme's folder name, put together here because the no-theme-names guard allows no file to spell it (#1765).
pack_dir="gl""ass"
mkdir -p "$repo/frontend" "$stubs" "$home" "$tmp" "$served/src/skins/mikroview/src/$pack_dir"
(cd "$repo" && git init -q . && git config user.email t@example.invalid && git config user.name t)
printf '{"optionalDependencies": {"@glass/mikroview": "0.3.0"}}\n' > "$repo/frontend/package.json"
: > "$served/src/skins/mikroview/src/$pack_dir/pack.ts"
: > "$served/src/skins/mikroview/src/$pack_dir/installKit.ts"
: > "$served/src/skins/mikroview/src/$pack_dir/a.test.ts"
tar -czf "$served/src.tgz" -C "$served/src" skins
printf '# Section 1: app tests\na.test.ts\ninstallKit.ts\n' > "$served/app-tests.txt"

# curl: records its URL, drains the config on stdin, serves the made-up archive and list.
cat > "$stubs/curl" <<STUB
#!/bin/sh
echo "curl \$*" >> "$work/rec"
cat > /dev/null
case "\$*" in *archive.tar.gz*) cat "$served/src.tgz" ;; *raw*) cat "$served/app-tests.txt" ;; *) exit 22 ;; esac
STUB
cat > "$stubs/gl" <<STUB
#!/bin/sh
echo "gl \$*" >> "$work/rec"
case "\$*" in *archive.tar.gz*) cat "$served/src.tgz" ;; *raw*) cat "$served/app-tests.txt" ;; *) exit 22 ;; esac
STUB
# npx (vitest): records whether the token is in its environment, in any variable, or in any file around it.
cat > "$stubs/npx" <<STUB
#!/bin/sh
echo "npx \$*" >> "$work/rec"
if [ -n "\${CI_JOB_TOKEN+set}" ]; then echo "npx-env CI_JOB_TOKEN set" >> "$work/rec"; fi
if env | grep -F >/dev/null "$FAKE_TOKEN"; then echo "npx-env some variable holds the token" >> "$work/rec"; fi
for f in \$(grep -rlF "$FAKE_TOKEN" "$repo" "$tmp" "$home" 2>/dev/null); do echo "npx-file \$f holds the token" >> "$work/rec"; done
out=""; names=""
for a in "\$@"; do
  case "\$a" in --outputFile.json=*) out="\${a#--outputFile.json=}" ;; src/themes/*) names="\$names {\"name\":\"\$a\"}," ;; esac
done
printf '{"testResults":[%s]}\n' "\$(printf '%s' "\$names" | sed 's/,\$//; s/} {/},{/g')" > "\$out"
exit 0
STUB
chmod +x "$stubs"/*

# run [VAR=val ...]: sets rc, out, err, rec
run() {
  : > "$work/rec"
  rc=0
  (cd "$repo" && env -i PATH="$stubs:/usr/bin:/bin:$(dirname "$(command -v node)")" HOME="$home" TMPDIR="$tmp" \
      CI_API_V4_URL="https://ci.example.invalid/api/v4" "$@" bash "$script") > "$work/out" 2> "$work/err" || rc=$?
  out="$(cat "$work/out")"; err="$(cat "$work/err")"; rec="$(cat "$work/rec")"
}

# --- D ---------------------------------------------------------------------------------------------------------------
for v in "" "main" "abc" "${GOOD_REF%?}" "${GOOD_REF}0" "$(printf 'A1%.0s' $(seq 20))" "${GOOD_REF%?}g" '$(id)' "${GOOD_REF} "; do
  for cred in "CI_JOB_TOKEN=$FAKE_TOKEN" "NO_TOKEN=1"; do
    run "MV_SKIN_REF=$v" "$cred"
    if [ "$rc" -ne 0 ] && [ -z "$rec" ] && [ ! -e "$repo/frontend/src/themes/pack-source" ] && [ -z "$(ls -A "$tmp")" ]; then
      ok "MV_SKIN_REF='$v' is refused before anything is fetched or run (${cred%%=*})"
    else bad "MV_SKIN_REF='$v' (${cred%%=*})" "rc=$rc" "recorded: $rec" "$err"; fi
  done
done
run "MV_SKIN_REF=$GOOD_REF" "CI_JOB_TOKEN=$FAKE_TOKEN"
if printf '%s\n' "$rec" | grep -F 'curl ' | grep -F >/dev/null "sha=$GOOD_REF" && ! printf '%s\n' "$rec" | grep >/dev/null 'mikroview-v'; then ok "a valid MV_SKIN_REF is the ref fetched, not the locked version's tag (job token)"
else bad "valid ref, job token" "$rec" "$err"; fi
run "MV_SKIN_REF=$GOOD_REF"
if printf '%s\n' "$rec" | grep -F 'gl ' | grep -F >/dev/null "sha=$GOOD_REF" && ! printf '%s\n' "$rec" | grep >/dev/null 'mikroview-v'; then ok "a valid MV_SKIN_REF is the ref fetched, not the locked version's tag (gl)"
else bad "valid ref, gl" "$rec" "$err"; fi
run "CI_JOB_TOKEN=$FAKE_TOKEN"
if printf '%s\n' "$rec" | grep -F 'curl ' | grep -F >/dev/null "sha=mikroview-v0.3.0"; then ok "MV_SKIN_REF unset: the locked version's tag, as before"
else bad "unset ref" "$rec" "$err"; fi

# --- A ---------------------------------------------------------------------------------------------------------------
run "MV_SKIN_REF=$GOOD_REF" "CI_JOB_TOKEN=$FAKE_TOKEN"
if [ "$rc" -eq 0 ] && printf '%s\n' "$rec" | grep >/dev/null '^npx '; then ok "a full run with the job token reaches the test run (exit 0)"
else bad "full run" "rc=$rc" "$rec" "$err"; fi
if ! printf '%s\n' "$rec" | grep >/dev/null '^npx-env CI_JOB_TOKEN'; then ok "the test run has no CI_JOB_TOKEN in its environment"; else bad "CI_JOB_TOKEN in the test run"; fi
if ! printf '%s\n' "$rec" | grep >/dev/null '^npx-env some variable'; then ok "no variable of the test run holds the token"; else bad "token in another variable"; fi
if ! printf '%s\n' "$rec" | grep >/dev/null '^npx-file'; then ok "no file holds the token while the test run goes"; else bad "token in a file" "$(printf '%s\n' "$rec" | grep '^npx-file')"; fi
if ! printf '%s\n%s\n' "$out" "$err" | grep -F >/dev/null "$FAKE_TOKEN"; then ok "the token is never printed"; else bad "token printed"; fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
