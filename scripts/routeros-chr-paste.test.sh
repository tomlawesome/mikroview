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

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0
check() {
  if [ "$1" = "true" ]; then echo "  ok   $2"; else echo "  FAIL $2"; fails=$((fails + 1)); fi
}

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
  check "$([ "$status" -ne 0 ] && echo true || echo false)" "exits non-zero (got $status)"
  check "$([[ "$out" == *"$ERR_LINE"* ]] && echo true || echo false)" "prints the RouterOS error line"
  check "$([ "$(leaks "$out" "$FAKE_INGEST")" = false ] && echo true || echo false)" "no 8+ character run of the ingest token"
  check "$([ "$(leaks "$out" "$FAKE_ENROL")" = false ] && echo true || echo false)" "no 8+ character run of the enrol token"
done

for v in whole wrap mixed; do
  echo "console timeout, token echoed: $v"
  run_case "$v" 1
  check "$([ "$status" -ne 0 ] && echo true || echo false)" "exits non-zero (got $status)"
  check "$([ "$(leaks "$out" "$FAKE_INGEST")" = false ] && echo true || echo false)" "no 8+ character run of the ingest token"
  check "$([ "$(leaks "$out" "$FAKE_ENROL")" = false ] && echo true || echo false)" "no 8+ character run of the enrol token"
done

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all checks passed"
