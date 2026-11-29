#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# How a live check stops a background server before it removes the
# server's directory. Sourced, never run.
#
# The pattern is a graceful stop with a deadline, then force (what
# `docker stop` and systemd's stop timeout do): send TERM, wait up to a
# limit for the process to go, send KILL, wait a little more. A cleanup()
# that stops a server and then runs `rm -rf` on its directory needs that
# wait (#1562): the server is still writing its store while it shuts
# down, so an rm straight after the signal fails with "Directory not
# empty", and the EXIT trap turns that into a failed check. A bare
# `wait` does not help -- it returns at once for a process that is not a
# child, and the fixed sleep it replaced waited for the wrong thing.
#
#   live_stop_pid PID [SECONDS]
#   live_stop_matching PATTERN [SECONDS]
#
# SECONDS is the limit before KILL (default 10); KILL gets up to 2 s more.
# Both return once the process is gone, polling every 0.1 s, so a server
# that exits in a second costs a second, not the limit. Both reap a
# process that is a child of the calling shell, and both always return 0,
# also for an empty, vanished or unmatched target, so they are safe in an
# EXIT trap under `set -e` and `set -u`.
#
# live_stop_matching is `pgrep -f`: it never signals the calling shell
# (or the subshell running it), and an empty PATTERN matches nothing here
# although `pgrep -f ''` matches everything.

# _live_stop_gone PID: true when PID no longer exists or is a zombie. A
# zombie holds no files and cannot write, but `kill -0` still succeeds on
# it until its parent reaps it, which is the case for our own children.
_live_stop_gone() {
  local stat
  kill -0 "$1" 2>/dev/null || return 0
  if [ -r "/proc/$1/stat" ]; then
    stat="$(cat "/proc/$1/stat" 2>/dev/null)" || return 0
    stat="${stat##*) }"
    [ "${stat%% *}" = Z ] && return 0
  fi
  return 1
}

# _live_stop_all_gone PID...: true when every PID is gone.
_live_stop_all_gone() {
  local p
  for p in "$@"; do
    _live_stop_gone "$p" || return 1
  done
  return 0
}

# _live_stop_wait TICKS PID...: poll every 0.1 s until all are gone or
# TICKS polls have passed. Returns 0 if they are all gone.
_live_stop_wait() {
  local ticks="$1" i=0
  shift
  while ! _live_stop_all_gone "$@"; do
    [ "$i" -ge "$ticks" ] && return 1
    sleep 0.1
    i=$((i + 1))
  done
  return 0
}

# _live_stop_set LIMIT PID...: the stop itself, for one or many PIDs.
_live_stop_set() {
  local limit="$1" p
  shift
  [ "$#" -gt 0 ] || return 0
  case "$limit" in '' | *[!0-9]*) limit=10 ;; esac
  for p in "$@"; do kill -TERM "$p" 2>/dev/null || true; done
  if ! _live_stop_wait $((limit * 10)) "$@"; then
    for p in "$@"; do kill -KILL "$p" 2>/dev/null || true; done
    _live_stop_wait 20 "$@" || true
  fi
  # Reap what is ours; a non-child gives 127, which is fine. Only a
  # process that is gone is waited for, so this cannot block.
  for p in "$@"; do
    if _live_stop_gone "$p"; then wait "$p" 2>/dev/null || true; fi
  done
  return 0
}

live_stop_pid() {
  local pid="${1:-}"
  case "$pid" in '' | *[!0-9]*) return 0 ;; esac
  [ "$pid" -gt 1 ] || return 0
  # Never the calling shell or its subshell.
  if [ "$pid" = "$$" ] || [ "$pid" = "${BASHPID:-}" ]; then return 0; fi
  _live_stop_set "${2:-10}" "$pid"
  return 0
}

live_stop_matching() {
  local pattern="${1:-}" found="" p
  local -a pids=()
  [ -n "$pattern" ] || return 0
  found="$(pgrep -f -- "$pattern" 2>/dev/null)" || found=""
  for p in $found; do
    if [ "$p" = "$$" ] || [ "$p" = "${BASHPID:-}" ]; then continue; fi
    pids+=("$p")
  done
  [ "${#pids[@]}" -gt 0 ] || return 0
  _live_stop_set "${2:-10}" "${pids[@]}"
  return 0
}
