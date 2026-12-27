#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1604: when RouterOS refuses the pasted block (or the console never
# returns), scripts/routeros-chr-paste.sh must not print a fragment of the
# ingest or enrol token. The console echoes the block back, but wraps
# long lines and redraws them with terminal sequences, so an exact-match
# mask misses the token. The RouterOS error line must still be printed.
#
# Nothing boots and nothing is reached: CHR_BOOT is a stub whose `run`
# prints a canned console transcript, and a stub curl on PATH answers the
# MikroView calls the script makes. Tokens are obvious fakes.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

export FAKE_INGEST="fake-ingest-0123456789abcdef"
export FAKE_ENROL="fake-enrol-fedcba9876543210"
ERR_LINE="syntax error (line 6 column 199)"

mkdir -p "$TMP/bin"
# curl: answers by URL path; drains stdin so the script's printf never breaks.
cat >"$TMP/bin/curl" <<'STUB'
#!/usr/bin/env bash
url="${*: -1}"
case " $* " in *" @- "*) cat >/dev/null ;; esac
case "$url" in
  */api/devices/*/enrolment) printf '{"token":"%s"}' "$FAKE_ENROL" ;;
  */api/devices) printf '{"id":"dev-1"}' ;;
  */api/tokens) printf '{"value":"%s"}' "$FAKE_INGEST" ;;
  */api/setup/commands)
    printf '{"steps":{"caTrust":{"commands":"/put ca"},"syslog":{"commands":"/put log"},"schedule":{"commands":"/put push"},"backup":{"commands":"/put bk"},"backupSchedule":{"commands":""}}}' ;;
  */api/setup/status) printf '{"pushKinds":[],"devices":[]}' ;;
  *) printf '{}' ;;
esac
STUB
# CHR boot stub: up/down succeed; run swallows the block and replays the
# transcript in $FAKE_CONSOLE, exiting with $FAKE_RUN_STATUS.
cat >"$TMP/bin/boot" <<'STUB'
#!/usr/bin/env bash
case "$1" in
  run) cat >/dev/null; cat "$FAKE_CONSOLE"; exit "${FAKE_RUN_STATUS:-0}" ;;
  *) exit 0 ;;
esac
STUB
chmod +x "$TMP/bin/curl" "$TMP/bin/boot"
: >"$TMP/jar"

ESC=$'\e'
# variant NAME TOKEN: the token as the console might echo it.
variant() {
  local t="$2"
  case "$1" in
    whole) printf '%s' "$t" ;;
    wrap) printf '%s\r\n> %s' "${t:0:12}" "${t:12}" ;;
    wrap-many) printf '%s\r\n> %s\r\n> %s\r\n> %s' "${t:0:6}" "${t:6:6}" "${t:12:6}" "${t:18}" ;;
    redraw-K) printf '%s\r%s[K%s%s' "${t:0:14}" "$ESC" "${t:0:14}" "${t:14}" ;;
    redraw-2K) printf '%s%s[2K\r> %s' "${t:0:10}" "$ESC" "${t:0:10}${t:10}" ;;
    mixed) printf '%s%s[K%s\r\n%s[2K\r%s' "${t:0:9}" "$ESC" "${t:9:9}" "$ESC" "${t:18}" ;;
  esac
}

# run_case VARIANT RUN_STATUS: runs the script; sets out and status.
run_case() {
  local v="$1"
  {
    printf '[admin@MikroTik] > {\r\n> # 3 · Push router state\r\n'
    printf '> /system script add source="/tool fetch http-header-field=\\"Authorization: Bearer '
    variant "$v" "$FAKE_INGEST"
    printf '\\""\r\n> /log info "mikroview-enrol '
    variant "$v" "$FAKE_ENROL"
    printf '"\r\n%s\r\n[admin@MikroTik] > ' "$ERR_LINE"
  } >"$TMP/console"
  set +e
  out="$(env FAKE_CONSOLE="$TMP/console" FAKE_RUN_STATUS="$2" PATH="$TMP/bin:$PATH" \
    CHR_BOOT="$TMP/bin/boot" MV_URL=https://127.0.0.1:1 MV_ADMIN_USER=admin \
    MV_ADMIN_PASSWORD=fake-password MV_COOKIE_JAR="$TMP/jar" \
    MV_SETUP_ADDRESS=192.0.2.1:8443 MV_EXPECTED_ADDRESS=192.0.2.2 \
    bash "$HERE/routeros-chr-paste.sh" 2>&1)"
  status=$?
  set -e
}

# leaks TEXT TOKEN: true if any 8-character run of TOKEN is in TEXT once
# escape sequences, line breaks and the "> " continuation markers a wrapped
# line gains are removed (so 6-character pieces split by markers rejoin).
leaks() {
  local flat tok="$2" i
  flat="$(printf '%s' "$1" | sed -E $'s/\x1b\\[[0-9;?]*[A-Za-z]//g' | tr -d '\r\n' | sed 's/> //g')"
  for ((i = 0; i + 8 <= ${#tok}; i++)); do
    case "$flat" in *"${tok:i:8}"*) echo true; return ;; esac
  done
  echo false
}

for v in whole wrap wrap-many redraw-K redraw-2K mixed; do
  echo "refused block, token echoed: $v"
  run_case "$v" 0
  check_true "$([ "$status" -ne 0 ] && echo true || echo false)" "exits non-zero (got $status)"
  check_true "$([[ "$out" == *"$ERR_LINE"* ]] && echo true || echo false)" "prints the RouterOS error line"
  check_true "$([ "$(leaks "$out" "$FAKE_INGEST")" = false ] && echo true || echo false)" "no 8+ character run of the ingest token"
  check_true "$([ "$(leaks "$out" "$FAKE_ENROL")" = false ] && echo true || echo false)" "no 8+ character run of the enrol token"
done

for v in whole wrap mixed; do
  echo "console timeout, token echoed: $v"
  run_case "$v" 1
  check_true "$([ "$status" -ne 0 ] && echo true || echo false)" "exits non-zero (got $status)"
  check_true "$([ "$(leaks "$out" "$FAKE_INGEST")" = false ] && echo true || echo false)" "no 8+ character run of the ingest token"
  check_true "$([ "$(leaks "$out" "$FAKE_ENROL")" = false ] && echo true || echo false)" "no 8+ character run of the enrol token"
done

# --- #1578 D-S1: "down" only after this run called "up" --------------------
# A run that stops before it boots (bad login, API error) must not stop a CHR
# somebody else started; a run whose "up" failed part-way still cleans up.
# The boot stub logs each call; the curl stub fails any URL holding $FAKE_FAIL_URL.
cat >"$TMP/bin/boot-log" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$1" >>"$BOOT_LOG"
case "$1" in
  up) exit "${FAKE_UP_STATUS:-0}" ;;
  run) cat >/dev/null; cat "$FAKE_CONSOLE"; exit "${FAKE_RUN_STATUS:-0}" ;;
  *) exit 0 ;;
esac
STUB
sed 's|^url="\${\*: -1}"$|url="${*: -1}"; case "$url" in *"${FAKE_FAIL_URL:-@@none@@}"*) exit 22 ;; esac|' "$TMP/bin/curl" >"$TMP/bin/curl-fail"
chmod +x "$TMP/bin/boot-log" "$TMP/bin/curl-fail"
mv "$TMP/bin/curl-fail" "$TMP/bin/curl"
printf '[admin@MikroTik] > ' >"$TMP/console-empty"

# boot_case NAME FAIL_URL UP_STATUS [use the cookie jar: yes|no]: sets status, out, boot_calls.
boot_case() {
  : >"$TMP/boot.log"
  local jar=()
  [ "${4:-yes}" = yes ] && jar=(MV_COOKIE_JAR="$TMP/jar")
  set +e
  out="$(env BOOT_LOG="$TMP/boot.log" FAKE_FAIL_URL="$2" FAKE_UP_STATUS="$3" FAKE_RUN_STATUS=1 \
    FAKE_CONSOLE="$TMP/console-empty" PATH="$TMP/bin:$PATH" CHR_BOOT="$TMP/bin/boot-log" \
    MV_URL=https://127.0.0.1:1 MV_ADMIN_USER=admin MV_ADMIN_PASSWORD=fake-password "${jar[@]}" \
    MV_SETUP_ADDRESS=192.0.2.1:8443 MV_EXPECTED_ADDRESS=192.0.2.2 \
    bash "$HERE/routeros-chr-paste.sh" 2>&1)"
  status=$?
  set -e
  boot_calls="$(tr '\n' ' ' <"$TMP/boot.log")"
}

echo "bad login: never booted, so never taken down"
boot_case login /api/auth/login 0 no
check_true "$([ "$status" -eq 2 ] && echo true || echo false)" "exits 2 (got $status)"
check_true "$([ -z "$boot_calls" ] && echo true || echo false)" "no boot call at all (got: $boot_calls)"

echo "API error before boot: never booted, so never taken down"
boot_case device /api/devices 0
check_true "$([ "$status" -eq 2 ] && echo true || echo false)" "exits 2 (got $status)"
check_true "$([ -z "$boot_calls" ] && echo true || echo false)" "no boot call at all (got: $boot_calls)"

echo "a failing 'up' is still taken down"
boot_case up-fails @@none@@ 1
check_true "$([ "$status" -eq 2 ] && echo true || echo false)" "exits 2 (got $status)"
check_true "$([ "$boot_calls" = "up down " ] && echo true || echo false)" "calls up, then down (got: $boot_calls)"

echo "a run that booted is taken down after the failed paste"
boot_case booted @@none@@ 0
check_true "$([ "$boot_calls" = "up run down " ] && echo true || echo false)" "calls up, run, down (got: $boot_calls)"

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all checks passed"
