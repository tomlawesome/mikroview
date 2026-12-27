#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1562: a live-*.sh cleanup() that stops a background server and then
# runs rm -rf on its directory must wait until the server has really gone.
# The server is still writing its store under the directory, so an
# immediate rm fails ("Directory not empty") and the EXIT trap fails the
# check. Round one added a bare `wait`, which does nothing for a server
# that is not a child or that takes longer to exit than the signal takes
# to arrive; round two stops through live_stop_pid (live-stop.sh: TERM,
# wait up to a limit, then KILL), whose behaviour live-stop.test.sh runs.
#
# Static check, in three parts:
#   - every cleanup() in scripts/live-*.sh and lib/live-standalone.sh that stops a server (a kill,
#     pkill or live_stop_* call) before an rm -rf does so through
#     live_stop_pid;
#   - neither those cleanups nor down() in live-env.sh have a bare kill
#     (anything but `kill -0`) or a pkill before the rm -rf;
#   - a file whose cleanup() or down() calls live_stop_* sources
#     live-stop.sh, or the call would be a command-not-found that `|| true`
#     hides.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fails=0
checked=0

# body FILE FUNC: the text of FUNC() { ... } at column 0.
body() {
  awk -v fn="$2" '$0 ~ "^" fn "\\(\\) *\\{" {on=1} on{print} on&&/^\}/{exit}' "$1"
}

# facts BODY: "bare stops helper rm" as 0/1 flags, in script order. Comments
# and `kill -0` (a liveness probe, not a signal) are dropped first.
facts() {
  printf '%s\n' "$1" |
    sed -E 's/^[[:space:]]*#.*$//; s/[[:space:]]#[[:space:]].*$//; s/\bkill[[:space:]]+-0\b/probe/g' |
    awk '
      !rm && /(^|[^A-Za-z_])(kill|pkill)([^A-Za-z_]|$)/ { bare = 1; stops = 1 }
      !rm && /(^|[^A-Za-z_])live_stop_(pid|matching)([^A-Za-z_]|$)/ { stops = 1 }
      !rm && /(^|[^A-Za-z_])live_stop_pid([^A-Za-z_]|$)/ { helper = 1 }
      /(^|[^A-Za-z_])rm[[:space:]]+-rf([^A-Za-z_]|$)/ { rm = 1 }
      END { print bare + 0, stops + 0, helper + 0, rm + 0 }'
}

# lib/live-standalone.sh holds the cleanup() the standalone live checks share.
for f in "$HERE"/live-*.sh "$HERE"/lib/live-standalone.sh; do
  case "$f" in *.test.sh) continue ;; esac
  name="$(basename "$f")"
  uses_helper=0
  for fn in cleanup down; do
    # down() is only a server-stopper in live-env.sh; the other scripts'
    # down() tear down containers, with no kill or rm -rf of a server dir.
    b="$(body "$f" "$fn")"
    [ -n "$b" ] || continue
    read -r bare stops helper rm < <(facts "$b")
    [ "$rm" -eq 1 ] || continue
    # cleanup() is examined when it stops a server itself; down() whenever
    # it removes a directory.
    [ "$fn" = down ] || [ "$stops" -eq 1 ] || continue
    checked=$((checked + 1))
    if [ "$bare" -eq 1 ]; then
      echo "  FAIL $name: $fn() has a bare kill or pkill before rm -rf (stop through live_stop_pid)"
      fails=$((fails + 1))
    elif [ "$fn" = cleanup ] && [ "$helper" -ne 1 ]; then
      echo "  FAIL $name: cleanup() stops a server before rm -rf without live_stop_pid"
      fails=$((fails + 1))
    else
      echo "  ok   $name: $fn() stops through the helper, no bare kill before rm -rf"
    fi
    if printf '%s\n' "$b" | grep -E '\<live_stop_(pid|matching)\>' >/dev/null; then uses_helper=1; fi
  done
  if [ "$uses_helper" -eq 1 ]; then
    if grep -Eq '^[[:space:]]*(\.|source)[[:space:]].*live-stop\.sh' "$f"; then
      echo "  ok   $name: sources live-stop.sh"
    else
      echo "  FAIL $name: calls live_stop_* but does not source live-stop.sh"
      fails=$((fails + 1))
    fi
  fi
done

if [ "$checked" -eq 0 ]; then
  echo "FAIL: no live-*.sh cleanup() or down() that stops a server before rm -rf was found; the check examined nothing"
  exit 1
fi
if [ "$fails" -ne 0 ]; then
  echo "RESULT: FAIL ($fails)"
  exit 1
fi
echo "PASS: every live-*.sh cleanup and live-env.sh down stop through live_stop_pid, never a bare kill before rm -rf."
