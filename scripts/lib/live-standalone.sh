#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# The skeleton of the standalone live checks (live-logspam-check.sh,
# live-cert-reload.sh, live-tls-log-lines.sh; #1527): build once, start
# the server from $DIR/cfg.yaml, poll /api/healthz, and fail loudly with
# the server log's tail if it never answers. Sourced, never run.
#
# The caller sources live-stores.sh and live-slot.sh first (this file
# sources live-stop.sh and live-web-dist.sh itself), cd's to the repo root,
# sets DIR (a mktemp -d),
# writes $DIR/cfg.yaml, and installs `trap cleanup EXIT`.

_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$_lib_dir/../live-stop.sh"
. "$_lib_dir/../live-web-dist.sh"

say() { printf '  %-5s %s\n' "$1" "$2"; }

cleanup() {
  live_stop_pid "${PID:-}"
  rm -rf "$DIR"
}

# build_once [--rebuild-frontend] -- the binary at $DIR/mikroview. The
# embedded frontend only needs to exist for the build, so it is rebuilt
# only when missing unless asked.
build_once() {
  if [ "${1:-}" = "--rebuild-frontend" ] || [ ! -f web/dist/index.html ]; then
    ( cd frontend && npm run build >/dev/null 2>&1 )
    mv_rebuild_web_dist
  fi
  # -buildvcs=false: throwaway binary, nothing reads its VCS stamp, and
  # stamping fails outright in a linked git worktree (#357).
  go build -buildvcs=false -o "$DIR/mikroview" .
}

# start_server -- runs $DIR/mikroview on $DIR/cfg.yaml; sets PID.
start_server() {
  MIKROVIEW_CONFIG="$DIR/cfg.yaml" "$DIR/mikroview" > "$DIR/server.log" 2>&1 &
  PID=$!
}

# wait_healthz_or_fail <https-port> [tries] [interval-seconds] -- polls
# /api/healthz; if it never answers, prints the server log's tail and
# exits 1 (the caller's EXIT trap cleans up).
wait_healthz_or_fail() {
  local port="$1" tries="${2:-40}" interval="${3:-0.25}" up=0 _
  for _ in $(seq 1 "$tries"); do
    if curl -fsS -k "https://127.0.0.1:$port/api/healthz" >/dev/null 2>&1; then up=1; break; fi
    sleep "$interval"
  done
  if [ "$up" -ne 1 ]; then
    echo "FAIL: server never came up"
    tail -20 "$DIR/server.log"
    exit 1
  fi
}
