#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1562, round two: live_stop_pid and live_stop_matching (live-stop.sh),
# and `live-env.sh down`, against small fake servers. The pattern is a
# graceful stop with a deadline, then force: TERM, wait up to a limit for
# the process to go, KILL, then remove the directory. What must hold:
#   1. a server that needs about 1 s to exit after TERM, writing into its
#      directory until it does, is gone before the function returns, so
#      an immediate rm -rf of that directory succeeds;
#   2. a process that ignores TERM is dead within limit + about 2 s, and
#      the function still returns 0;
#   3. both hold whether or not the process is a child of the caller;
#   4. `live-env.sh down` removes $MV_DIR with such a server (pid file, or
#      a stray process matching $MV_DIR/mikroview) and has no fixed sleep.
# Every fake is killed on exit, whatever happens.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TMP="$(mktemp -d)"
FAKES=()
cleanup() {
  local p
  exec 2>/dev/null
  for p in "${FAKES[@]:-}"; do
    [ -n "$p" ] && kill -9 "$p" 2>/dev/null || true
  done
  pkill -9 -f "$TMP/" 2>/dev/null || true
  sleep 0.3
  rm -rf "$TMP" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT

fails=0
now_ms() { echo $(($(date +%s%N) / 1000000)); }
# A zombie is not a live server: it holds no files and cannot write.
alive() {
  local s
  [ -r "/proc/$1/stat" ] || return 1
  s="$(sed 's/.*) //; s/ .*//' "/proc/$1/stat" 2>/dev/null || true)"
  [ -n "$s" ] && [ "$s" != Z ]
}

if [ -f "$HERE/live-stop.sh" ]; then
  # shellcheck source=scripts/live-stop.sh
  . "$HERE/live-stop.sh"
else
  check_true false "scripts/live-stop.sh exists"
  live_stop_pid() { echo "live_stop_pid: scripts/live-stop.sh missing" >&2; return 127; }
  live_stop_matching() { echo "live_stop_matching: scripts/live-stop.sh missing" >&2; return 127; }
fi

# slow: on TERM keeps writing into its directory for about 1 s, then exits.
cat >"$TMP/fake-slow.sh" <<'FAKE'
#!/usr/bin/env bash
d="$1"
term() {
  mkdir -p "$d/late"
  for i in 1 2 3 4 5 6 7 8 9 10; do : >"$d/late/$i"; sleep 0.1; done
  exit 0
}
trap term TERM
mkdir -p "$d"
: >"$d/ready"
while :; do sleep 0.1; done
FAKE
# stubborn: ignores TERM; only KILL ends it.
cat >"$TMP/fake-ignore.sh" <<'FAKE'
#!/usr/bin/env bash
d="$1"
trap '' TERM
mkdir -p "$d"
: >"$d/ready"
while :; do sleep 0.1; done
FAKE

PID=""
wait_ready() {
  local d="$1" _
  for _ in $(seq 1 50); do
    [ -e "$d/ready" ] && return 0
    sleep 0.1
  done
  echo "  (fake never became ready in $d)"
  return 0
}
# start_child SCRIPT DIR: a child of this shell. Sets PID.
start_child() {
  mkdir -p "$2"
  bash "$1" "$2" >/dev/null 2>&1 &
  PID=$!
  FAKES+=("$PID")
  wait_ready "$2"
}
# start_orphan SCRIPT DIR: started from a subshell that exits, so it is not
# a child of this shell. Sets PID.
start_orphan() {
  mkdir -p "$2"
  ( bash "$1" "$2" >/dev/null 2>&1 & echo $! >"$TMP/orphan.pid" )
  PID="$(cat "$TMP/orphan.pid")"
  FAKES+=("$PID")
  wait_ready "$2"
}

# --- live_stop_pid, slow exit, default limit ------------------------------
for kind in child orphan; do
  d="$TMP/pid-slow-$kind"
  "start_$kind" "$TMP/fake-slow.sh" "$d"
  t0="$(now_ms)"
  rc=0
  live_stop_pid "$PID" || rc=$?
  ms=$(($(now_ms) - t0))
  check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
    "live_stop_pid slow-exit $kind: returns 0 (got $rc)"
  check_true "$(alive "$PID" && echo false || echo true)" \
    "live_stop_pid slow-exit $kind: process is gone on return"
  rmrc=0
  rm -rf "$d" 2>/dev/null || rmrc=$?
  check_true "$([ "$rmrc" -eq 0 ] && [ ! -e "$d" ] && echo true || echo false)" \
    "live_stop_pid slow-exit $kind: rm -rf straight after succeeds, directory gone"
  check_true "$([ "$ms" -lt 5000 ] && echo true || echo false)" \
    "live_stop_pid slow-exit $kind: returns once the process is gone, not at the limit (${ms} ms)"
done

# --- live_stop_pid, ignores TERM, limit 1 ---------------------------------
for kind in child orphan; do
  d="$TMP/pid-ignore-$kind"
  "start_$kind" "$TMP/fake-ignore.sh" "$d"
  t0="$(now_ms)"
  rc=0
  live_stop_pid "$PID" 1 || rc=$?
  ms=$(($(now_ms) - t0))
  check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
    "live_stop_pid ignores-TERM $kind: returns 0 (got $rc)"
  check_true "$(alive "$PID" && echo false || echo true)" \
    "live_stop_pid ignores-TERM $kind: process is dead on return"
  check_true "$([ "$ms" -lt 4000 ] && echo true || echo false)" \
    "live_stop_pid ignores-TERM $kind: dead within limit + 2 s (${ms} ms)"
done

# --- live_stop_matching ----------------------------------------------------
# Slow-exit servers, one a child and one not; both match one pattern.
d1="$TMP/match-slow-1"
d2="$TMP/match-slow-2"
start_child "$TMP/fake-slow.sh" "$d1"
p1="$PID"
start_orphan "$TMP/fake-slow.sh" "$d2"
p2="$PID"
t0="$(now_ms)"
rc=0
live_stop_matching "$TMP/fake-slow.sh" || rc=$?
ms=$(($(now_ms) - t0))
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
  "live_stop_matching slow-exit: returns 0 (got $rc)"
check_true "$(alive "$p1" && echo false || echo true)" \
  "live_stop_matching slow-exit: the child match is gone on return"
check_true "$(alive "$p2" && echo false || echo true)" \
  "live_stop_matching slow-exit: the non-child match is gone on return"
rmrc=0
rm -rf "$d1" "$d2" 2>/dev/null || rmrc=$?
check_true "$([ "$rmrc" -eq 0 ] && [ ! -e "$d1" ] && [ ! -e "$d2" ] && echo true || echo false)" \
  "live_stop_matching slow-exit: rm -rf straight after succeeds, directories gone"
check_true "$([ "$ms" -lt 5000 ] && echo true || echo false)" \
  "live_stop_matching slow-exit: returns once the processes are gone, not at the limit (${ms} ms)"

for kind in child orphan; do
  d="$TMP/match-ignore-$kind"
  "start_$kind" "$TMP/fake-ignore.sh" "$d"
  t0="$(now_ms)"
  rc=0
  live_stop_matching "$TMP/fake-ignore.sh" 1 || rc=$?
  ms=$(($(now_ms) - t0))
  check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
    "live_stop_matching ignores-TERM $kind: returns 0 (got $rc)"
  check_true "$(alive "$PID" && echo false || echo true)" \
    "live_stop_matching ignores-TERM $kind: process is dead on return"
  check_true "$([ "$ms" -lt 4000 ] && echo true || echo false)" \
    "live_stop_matching ignores-TERM $kind: dead within limit + 2 s (${ms} ms)"
done

# --- always 0, safe under set -e and in an EXIT trap ------------------------
out="$(bash -c '
  set -e
  . "$1"
  live_stop_pid ""
  live_stop_pid 2147483646 1
  sleep 0 & p=$!; wait "$p" || true
  live_stop_pid "$p" 1
  live_stop_matching "$2/no-such-process-xyzzy" 1
  echo reached
' _ "$HERE/live-stop.sh" "$TMP" 2>&1)" && rc=0 || rc=$?
check_true "$([ "$rc" -eq 0 ] && [ "${out##*$'\n'}" = reached ] && echo true || echo false)" \
  "empty, vanished and unmatched targets return 0 under set -e (rc $rc)"
rc=0
bash -c '
  set -e
  . "$1"
  trap "live_stop_pid \"\"; live_stop_matching \"$2/no-such-process-xyzzy\" 1" EXIT
  exit 0
' _ "$HERE/live-stop.sh" "$TMP" >/dev/null 2>&1 || rc=$?
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
  "helpers in an EXIT trap under set -e leave the exit status 0 (rc $rc)"

# --- live-env.sh down ----------------------------------------------------------
# MV_DIR is taken from the environment (MV_DIR="${MV_DIR:-...}"), so down
# runs against a temp directory with no edit to live-env.sh.
down_body="$(awk '/^down\(\) *\{/{on=1} on{print} on&&/^\}/{exit}' "$HERE/live-env.sh")"
check_true "$([ -n "$down_body" ] && ! printf '%s\n' "$down_body" | grep -E '(^|[^[:alnum:]_])sleep[[:space:]]' >/dev/null && echo true || echo false)" \
  "live-env.sh down(): no fixed sleep standing in for the wait"

run_down() {
  local label="$1" mv="$2" pid="$3" t0 ms rc
  t0="$(now_ms)"
  rc=0
  MV_DIR="$mv" bash "$HERE/live-env.sh" down >/dev/null 2>&1 || rc=$?
  ms=$(($(now_ms) - t0))
  check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
    "live-env.sh down $label: exits 0 (got $rc)"
  check_true "$(alive "$pid" && echo false || echo true)" \
    "live-env.sh down $label: the server is gone"
  check_true "$([ ! -e "$mv" ] && echo true || echo false)" \
    "live-env.sh down $label: \$MV_DIR was removed"
  check_true "$([ "$ms" -lt 8000 ] && echo true || echo false)" \
    "live-env.sh down $label: does not wait out the whole limit (${ms} ms)"
}

mv1="$TMP/mv-with-pidfile"
mkdir -p "$mv1/data"
cp "$TMP/fake-slow.sh" "$mv1/mikroview"
start_orphan "$mv1/mikroview" "$mv1/data"
echo "$PID" >"$mv1/pid"
run_down "(pid file)" "$mv1" "$PID"

mv2="$TMP/mv-stray"
mkdir -p "$mv2/data"
cp "$TMP/fake-slow.sh" "$mv2/mikroview"
start_orphan "$mv2/mikroview" "$mv2/data"
run_down "(stray process, no pid file)" "$mv2" "$PID"

echo
if [ "$fails" -ne 0 ]; then
  echo "RESULT: FAIL ($fails)"
  exit 1
fi
echo "PASS: live_stop_pid, live_stop_matching and live-env.sh down stop a server and wait for it before rm -rf."
