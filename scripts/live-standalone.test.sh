#!/usr/bin/env bash
# shellcheck disable=SC2154  # rc and out are set by run() in lib/test-lib.sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests the standalone live checks' shared skeleton (lib/live-standalone.sh,
# #1527) without building or starting the server: wait_healthz_or_fail must
# fail loudly -- exit 1, "server never came up", the server log's tail --
# when nothing answers on the port, and the three standalone checks must use
# it rather than a poll loop of their own.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The skeleton defines its own cleanup(); the test-lib one (rm -rf $TMP) goes
# second so it wins here.
. "$HERE/lib/live-standalone.sh"
. "$HERE/lib/test-lib.sh"

TMP="$(mktemp -d)"
trap cleanup EXIT
fails=0

check_true "$(command -v curl >/dev/null 2>&1 && echo true || echo false)" \
  "curl is available (without it the poll below would fail for the wrong reason)"

# A port nothing listens on: the first one in a high range that refuses.
port=49100
while (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; do port=$((port + 1)); done

DIR="$TMP/server"
mkdir -p "$DIR"
for n in $(seq 1 30); do echo "server log line $n"; done >"$DIR/server.log"

run wait_healthz_or_fail "$port" 2 0.05
check_true "$([ "$rc" -eq 1 ] && echo true || echo false)" \
  "wait_healthz_or_fail exits 1 when nothing answers (rc=$rc)"
check_true "$(grep -qF 'FAIL: server never came up' <<<"$out" && echo true || echo false)" \
  "it says the server never came up"
check_true "$(grep -qxF 'server log line 30' <<<"$out" && grep -qxF 'server log line 11' <<<"$out" && echo true || echo false)" \
  "it prints the last 20 lines of the server log"
check_true "$(grep -qxF 'server log line 10' <<<"$out" && echo false || echo true)" \
  "it prints only the tail, not the whole log"

# The three standalone checks use the skeleton instead of their own poll.
for f in live-logspam-check.sh live-cert-reload.sh live-tls-log-lines.sh; do
  check_true "$(grep -q 'lib/live-standalone.sh' "$HERE/$f" && grep -q '^wait_healthz_or_fail ' "$HERE/$f" && ! grep -q 'api/healthz' "$HERE/$f" && echo true || echo false)" \
    "$f sources the skeleton and has no poll loop of its own"
done

if [ "$fails" -ne 0 ]; then
  echo "live-standalone.test.sh: $fails check(s) failed"
  exit 1
fi
echo "live-standalone.test.sh: all checks passed"
