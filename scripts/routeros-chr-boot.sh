#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Boots MikroTik's CHR image straight under software-emulated QEMU
# (-accel tcg) -- no Docker, no /dev/kvm, no privilege of any kind.
#
# This is the CI counterpart of scripts/live-routeros.sh, not a
# replacement for it. That script containerises QEMU so a local,
# unprivileged developer doesn't need root to install it; a GitLab CI
# job container can just have qemu-system-x86 installed into it
# directly (see .gitlab-ci.yml's chr-exercise stage), which makes
# Docker-in-Docker pure overhead there -- and DinD needs a privileged
# runner that this project doesn't have tagged for it. #894 only ever
# exercises RouterOS command syntax, never throughput, so TCG's
# software emulation costs nothing this job needs.
#
# Deliberately narrower than live-routeros.sh: only the up/run/down
# vocabulary scripts/routeros-chr-exercise.sh actually calls. No
# hostfwd ports, because the exercise never sends traffic through the
# router -- only console commands, including one /tool fetch that is
# *expected* to fail at runtime against an unreachable placeholder
# address (see routeros-chr-exercise.sh's header).
#
# Usage:
#   eval "$(scripts/routeros-chr-boot.sh up)"   # exports MVCHR_*
#   scripts/routeros-chr-boot.sh run '/system resource print'
#   scripts/routeros-chr-boot.sh down
set -euo pipefail

# CHR_VERSION, CHR_DIR, BASE_URL, chr_image and friends (#1524).
# shellcheck source=lib/chr-image.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/chr-image.sh"

SERIAL_PORT="${MVCHR_SERIAL_PORT:-15901}"
PID_FILE="${MVCHR_PID_FILE:-$CHR_DIR/qemu-$CHR_VERSION.pid}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"


require_qemu() {
  if ! command -v qemu-system-x86_64 >/dev/null 2>&1; then
    log "routeros-chr-boot: qemu-system-x86_64 not on PATH -- install qemu-system-x86 (and qemu-utils) first"
    exit 2
  fi
}

up() {
  down >/dev/null 2>&1 || true
  require_qemu
  local base scratch
  if ! base="$(chr_image)"; then
    return 1
  fi
  scratch="$(chr_scratch_path)"
  chr_scratch_copy "$base"

  log "booting CHR $CHR_VERSION (tcg, no docker)"
  qemu-system-x86_64 \
    -m 512 -smp 2 -accel tcg \
    -drive "file=$scratch,format=raw,if=virtio" \
    -netdev user,id=n0 \
    -device virtio-net-pci,netdev=n0 \
    -display none -serial "tcp:127.0.0.1:$SERIAL_PORT,server=on,wait=off" \
    >"$CHR_DIR/qemu-$CHR_VERSION.log" 2>&1 &
  echo $! >"$PID_FILE"

  chr_wait_ready

  echo "export MVCHR_SERIAL_PORT=$SERIAL_PORT"
  echo "export MVCHR_VERSION=$CHR_VERSION"
}

# run executes console commands and prints what RouterOS printed back.
run() {
  python3 "$REPO/scripts/live-routeros-console.py" --port "$SERIAL_PORT" "$@"
}

down() {
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" >/dev/null 2>&1 || true
    rm -f "$PID_FILE"
  fi
  rm -f "$CHR_DIR/run-$CHR_VERSION.img"
}

case "${1:-}" in
  up) up ;;
  run) shift; run "$@" ;;
  down) down ;;
  *) echo "usage: $0 {up|run <command>...|down}" >&2; exit 2 ;;
esac
