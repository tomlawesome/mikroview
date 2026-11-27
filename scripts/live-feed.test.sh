#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1523 (live feeders): the two live harnesses, live-env.sh and
# live-container.sh, share ONE set of feeders in scripts/lib/live-feed.sh.
# Until then each carried its own copy and the copies disagreed: the
# container's send_tls lacked the close-notify step (#450), and its raw
# and rawfrom sent only their first line, so frontend feedRaw(...lines)
# lost every line after the first under `make live-container`.
#
# Checks (standalone: bash, python3 and openssl only; no harness, no
# container, nothing but a throwaway TLS listener on 127.0.0.1):
#   1. the library exists, sources under `set -euo pipefail` silently and
#      sends nothing, and defines send_tls raw rawfrom syslog portscan recon;
#   2. neither harness defines any of those six, and each sources the library;
#   3. raw (3 lines) and rawfrom (3 lines) deliver all of them, in order;
#   4. a 200-line burst through send_tls arrives whole and the connection
#      ends with TLS close-notify, not a reset or a bare TCP close;
#   5. syslog, called as the canonical harness calls it, prints "sent N events";
#   6. every `case` label in each harness's dispatch appears in its usage text;
#   7. shellcheck passes on the library (a host without shellcheck FAILS).
# Plus: portscan and recon deliver their lines.
#
# CONTRACT the library must honour (named here so the builder sees it):
#   - the feeders dial "$SYSLOG_TLS_HOST":"$SYSLOG_TLS_PORT", read when a
#     feeder is CALLED. The canonical live-env.sh sets SYSLOG_TLS_HOST
#     itself; live-container.sh must set SYSLOG_TLS_HOST="$BIND" to match.
#   - no CA variable is needed: the feeders do not verify the certificate
#     (CERT_NONE), as in the canonical copy.
#   - send_tls [source-ip] reads lines on stdin; raw LINE...; rawfrom SRC
#     LINE...; syslog [N [label]]; portscan [N [src]]; recon [N [src [port]]].
#   - the file carries `# shellcheck shell=bash` (it has no shebang).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/lib/live-feed.sh"
ENVSH="$HERE/live-env.sh"
CONTSH="$HERE/live-container.sh"
FUNCS=(send_tls raw rawfrom syslog portscan recon)

TMP="$(mktemp -d)"
LPID=""
cleanup() {
  exec 2>/dev/null
  if [ -n "$LPID" ]; then kill -9 "$LPID" 2>/dev/null || true; fi
  rm -rf "$TMP" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT

fails=0
check() {
  if [ "$1" = "true" ]; then
    echo "  ok   $2"
  else
    echo "  FAIL $2"
    fails=$((fails + 1))
  fi
}
tf() { if "$@"; then echo true; else echo false; fi; }

have_lib=false
[ -f "$LIB" ] && have_lib=true

# ---- throwaway TLS listener ------------------------------------------------
# One connection per listener: records the bytes received, the peer address
# and how the connection ended. status is "clean" only for a TLS close-notify
# (suppress_ragged_eofs=False turns a bare TCP close into SSLEOFError).
cat >"$TMP/listener.py" <<'PY'
import os, socket, ssl, sys
out, cert, key = sys.argv[1], sys.argv[2], sys.argv[3]
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
ls = socket.socket()
ls.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
ls.bind(("127.0.0.1", 0))
ls.listen(4)
with open(out + "/port.tmp", "w") as f:
    f.write(str(ls.getsockname()[1]))
os.rename(out + "/port.tmp", out + "/port")
ls.settimeout(10)
try:
    conn, peer = ls.accept()
except socket.timeout:
    sys.exit(0)
conn.settimeout(10)
buf, status = b"", "clean"
try:
    tls = ctx.wrap_socket(conn, server_side=True, suppress_ragged_eofs=False)
    while True:
        d = tls.recv(65536)
        if not d:
            break
        buf += d
    try:
        tls.unwrap()
    except OSError:
        pass
except ssl.SSLEOFError:
    status = "eof-without-close-notify"
except ConnectionResetError:
    status = "reset"
except (ssl.SSLError, OSError) as e:
    status = "error:" + type(e).__name__
with open(out + "/lines", "wb") as f:
    f.write(buf)
with open(out + "/peer", "w") as f:
    f.write(peer[0])
with open(out + "/status.tmp", "w") as f:
    f.write(status)
os.rename(out + "/status.tmp", out + "/status")
PY
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -days 1 -subj "/CN=localhost" >/dev/null 2>&1

LOUT="" LPORT=""
start_listener() {
  LOUT="$(mktemp -d "$TMP/l.XXXXXX")"
  python3 -I "$TMP/listener.py" "$LOUT" "$TMP/cert.pem" "$TMP/key.pem" &
  LPID=$!
  for _ in $(seq 1 100); do
    [ -f "$LOUT/port" ] && break
    sleep 0.05
  done
  LPORT="$(cat "$LOUT/port" 2>/dev/null || true)"
}
# Wait for the listener to record its one connection (or give up, 12 s).
finish_listener() {
  for _ in $(seq 1 240); do
    [ -f "$LOUT/status" ] && break
    sleep 0.05
  done
  wait "$LPID" 2>/dev/null || true
  LPID=""
}
# feed FUNC ARGS... -- run a feeder in a fresh shell, library sourced under
# set -euo pipefail, pointed at the listener. Output goes to $TMP/feed.out.
# shellcheck disable=SC2016  # the scripts run in the child shell
feed() {
  SYSLOG_TLS_HOST=127.0.0.1 SYSLOG_TLS_PORT="$LPORT" timeout 30 \
    bash -c 'set -euo pipefail; . "$1"; shift; "$@"' _ "$LIB" "$@" \
    >"$TMP/feed.out" 2>&1
}

echo "== 1. library exists, sources silently, defines the six feeders"
check "$have_lib" "scripts/lib/live-feed.sh exists"
if $have_lib; then
  start_listener
  rc=0
  # shellcheck disable=SC2016
  out="$(env -u SYSLOG_TLS_HOST -u SYSLOG_TLS_ADDR -u BIND \
    SYSLOG_TLS_PORT="$LPORT" \
    bash -c 'set -euo pipefail; . "$1"' _ "$LIB" 2>&1)" || rc=$?
  check "$([ "$rc" -eq 0 ] && echo true || echo false)" "sourcing under set -euo pipefail exits 0 (got $rc)"
  check "$([ -z "$out" ] && echo true || echo false)" "sourcing prints nothing"
  kill "$LPID" 2>/dev/null || true
  wait "$LPID" 2>/dev/null || true
  LPID=""
  check "$([ ! -e "$LOUT/lines" ] && echo true || echo false)" "sourcing sends nothing"
  for f in "${FUNCS[@]}"; do
    d=false
    bash -c 'set -euo pipefail; . "$1"; declare -F "$2" >/dev/null' _ "$LIB" "$f" >/dev/null 2>&1 && d=true
    check "$d" "after sourcing, $f is a function"
  done
else
  for f in "${FUNCS[@]}"; do check false "after sourcing, $f is a function (library missing)"; done
fi

echo "== 2. harnesses define no feeder of their own and source the library"
for h in "$ENVSH" "$CONTSH"; do
  n="scripts/$(basename "$h")"
  for f in "${FUNCS[@]}"; do
    # shellcheck disable=SC2016
    check "$(tf bash -c '! grep -Eq "^[[:space:]]*(function[[:space:]]+)?$2[[:space:]]*\(\)|^[[:space:]]*function[[:space:]]+$2([[:space:]]|\$)" "$1"' _ "$h" "$f")" \
      "$n does not define $f"
  done
  check "$(tf grep -Eq '^[[:space:]]*(\.|source)[[:space:]]+[^#]*live-feed\.sh' "$h")" \
    "$n sources lib/live-feed.sh"
done

# expect_lines NAME EXPECTED-FILE -- the listener got exactly that, in order.
expect_lines() {
  check "$(tf cmp -s "$LOUT/lines" "$2")" "$1: listener received exactly the expected lines, in order"
  check "$([ "$(cat "$LOUT/status" 2>/dev/null)" = clean ] && echo true || echo false)" \
    "$1: connection ended with TLS close-notify (status: $(cat "$LOUT/status" 2>/dev/null || echo none))"
}

echo "== 3. raw and rawfrom deliver every line"
if $have_lib; then
  printf '%s\n' "line one" "line two" "line three" >"$TMP/exp3"
  start_listener
  rc=0
  feed raw "line one" "line two" "line three" || rc=$?
  finish_listener
  check "$([ "$rc" -eq 0 ] && echo true || echo false)" "raw: exits 0 (got $rc)"
  expect_lines "raw (3 lines)" "$TMP/exp3"

  # 127.0.0.7, not 192.0.2.10: the source address is bound locally, and a
  # documentation address is not local, so bind() would fail. Anything in
  # 127.0.0.0/8 is local, and the listener reports the address it saw.
  start_listener
  rc=0
  feed rawfrom 127.0.0.7 "line one" "line two" "line three" || rc=$?
  finish_listener
  check "$([ "$rc" -eq 0 ] && echo true || echo false)" "rawfrom: exits 0 (got $rc)"
  expect_lines "rawfrom (3 lines)" "$TMP/exp3"
  check "$([ "$(cat "$LOUT/peer" 2>/dev/null)" = 127.0.0.7 ] && echo true || echo false)" \
    "rawfrom: connection came from the source-address argument (peer: $(cat "$LOUT/peer" 2>/dev/null || echo none))"
else
  check false "raw delivers three lines (library missing)"
  check false "rawfrom delivers three lines (library missing)"
fi

echo "== 4. a 200-line burst arrives whole, with a clean TLS close"
if $have_lib; then
  printf 'burst %d\n' $(seq 1 200) >"$TMP/exp4"
  start_listener
  rc=0
  # shellcheck disable=SC2046
  printf 'burst %d\n' $(seq 1 200) | feed send_tls || rc=$?
  finish_listener
  check "$([ "$rc" -eq 0 ] && echo true || echo false)" "send_tls: exits 0 (got $rc)"
  check "$([ "$(wc -l <"$LOUT/lines" 2>/dev/null || echo 0)" -eq 200 ] && echo true || echo false)" \
    "send_tls: listener received 200 lines (got $(wc -l <"$LOUT/lines" 2>/dev/null || echo 0))"
  expect_lines "send_tls (200-line burst)" "$TMP/exp4"
else
  check false "send_tls delivers a 200-line burst with a clean close (library missing)"
fi

echo "== 5. syslog prints its sent-N-events line"
if $have_lib; then
  start_listener
  rc=0
  feed syslog 7 feedtest || rc=$?
  finish_listener
  check "$([ "$rc" -eq 0 ] && echo true || echo false)" "syslog 7 feedtest: exits 0 (got $rc)"
  check "$(tf grep -Eq '^sent 7 events' "$TMP/feed.out")" "syslog prints 'sent 7 events ...'"
  check "$([ "$(wc -l <"$LOUT/lines" 2>/dev/null || echo 0)" -eq 7 ] && echo true || echo false)" \
    "syslog 7: listener received 7 lines"
else
  check false "syslog prints 'sent 7 events' (library missing)"
fi

echo "== extra. portscan and recon deliver their lines"
if $have_lib; then
  start_listener
  feed portscan 20 || true
  finish_listener
  check "$([ "$(wc -l <"$LOUT/lines" 2>/dev/null || echo 0)" -eq 20 ] && echo true || echo false)" \
    "portscan 20: listener received 20 lines"
  start_listener
  feed recon 12 || true
  finish_listener
  check "$([ "$(wc -l <"$LOUT/lines" 2>/dev/null || echo 0)" -eq 12 ] && echo true || echo false)" \
    "recon 12: listener received 12 lines"
else
  check false "portscan and recon deliver their lines (library missing)"
fi

echo "== 6. every dispatch subcommand is in the usage text"
# The dispatch is the last top-level `case "${1:-}" in`; its labels are the
# two-space-indented `name)` arms, and the usage text is the `*)` arm.
for h in "$CONTSH" "$ENVSH"; do
  n="scripts/$(basename "$h")"
  disp="$(awk '/^case "\$\{1:-\}" in/ {buf=""; on=1; next} on && /^esac/ {on=0; last=buf} on {buf = buf $0 "\n"} END {printf "%s", last}' "$h")"
  usage="$(printf '%s' "$disp" | awk '/^  \*\)/ {on=1} on {print} on && /;;/ {exit}')"
  labels="$(printf '%s' "$disp" | sed -n 's/^  \([a-z][a-z-]*\)).*/\1/p')"
  check "$([ -n "$labels" ] && [ -n "$usage" ] && echo true || echo false)" \
    "$n: found the dispatch labels and the usage text"
  for l in $labels; do
    # shellcheck disable=SC2016
    check "$(tf bash -c 'printf "%s" "$1" | grep -Eq "[{|]$2([ |}])"' _ "$usage" "$l")" \
      "$n: usage lists '$l'"
  done
done

echo "== 7. shellcheck passes on the library"
if ! command -v shellcheck >/dev/null 2>&1; then
  check false "shellcheck is installed (it is not; this check does not skip)"
elif ! $have_lib; then
  check false "shellcheck scripts/lib/live-feed.sh (library missing)"
else
  sc=0
  shellcheck "$LIB" >"$TMP/sc.out" 2>&1 || sc=$?
  check "$([ "$sc" -eq 0 ] && echo true || echo false)" "shellcheck scripts/lib/live-feed.sh exits 0 (got $sc)"
  if [ "$sc" -ne 0 ]; then sed 's/^/       /' "$TMP/sc.out"; fi
fi

echo
if [ "$fails" -ne 0 ]; then
  echo "RESULT: FAIL ($fails)"
  exit 1
fi
echo "PASS: the live harnesses share one set of feeders (scripts/lib/live-feed.sh)."
