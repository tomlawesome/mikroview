#!/usr/bin/env bash
# shellcheck disable=SC2034  # fail, rc and out are read by the sourcing script
# SPDX-License-Identifier: AGPL-3.0-only
#
# Shared helpers for scripts/*.test.sh (#1527). Sourced, never run:
#
#   . "$(dirname "${BASH_SOURCE[0]}")/lib/test-lib.sh"
#
# The caller owns the counters and the final exit:
#   check_true <true|false> <label>   counts failures in $fails
#   check_eq <got> <want> <label>     sets $fail=1 on a mismatch
#                                     (CHECK_EQ_NOUN="exit" words the
#                                     message "expected exit [..]")
#   run <cmd> [args...]               runs with errexit off; sets $rc, $out
#   new_repo <dir>                    empty git repo with a test identity
#   cleanup                           the shared EXIT-trap shape: stop $BG_PID
#                                     if set, then rm -rf $TMP
#
# A script whose run() has its own shape (install, sign-release-digest,
# publish-ghcr, ...) defines it after sourcing, which shadows this one.
#
# Plain bash only (also under Alpine's bash package); no GNU-only tools.

check_true() { # check_true <true|false> <label>
  if [ "$1" = "true" ]; then
    echo "  ok   $2"
  else
    echo "  FAIL $2"
    fails=$((fails + 1))
  fi
}

check_eq() { # check_eq <got> <want> <label>
  if [ "$1" = "$2" ]; then
    echo "ok - $3"
  else
    echo "FAIL - $3: expected ${CHECK_EQ_NOUN:+$CHECK_EQ_NOUN }[$2] got [$1]"
    fail=1
  fi
}

run() { # run <cmd> [args...]; sets rc and out (stdout and stderr)
  local errexit=0
  case "$-" in *e*) errexit=1 ;; esac
  set +e
  out="$("$@" 2>&1)"
  rc=$?
  if [ "$errexit" = 1 ]; then set -e; fi
}

new_repo() { # new_repo <dir>
  local dir="$1"
  rm -rf "$dir"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.email "test@example.com"
  git -C "$dir" config user.name "Test"
}

cleanup() {
  if [ -n "${BG_PID:-}" ]; then kill "$BG_PID" 2>/dev/null || true; fi
  rm -rf "${TMP:?}"
}
