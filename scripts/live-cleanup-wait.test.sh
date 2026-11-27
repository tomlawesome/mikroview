#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1562: a live-*.sh cleanup() that kills a background server and then
# runs rm -rf on its directory must `wait` for that PID in between. The
# server is still writing its store under the directory, so an immediate
# rm fails ("Directory not empty") and the EXIT trap fails the check.
# Static check: in each cleanup() body, every `kill "$VAR"` (a real
# signal, not -0) that precedes an `rm -rf` needs `wait "$VAR"` between.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fails=0
checked=0

for f in "$HERE"/live-*.sh; do
  body="$(awk '/^cleanup\(\) *\{/{on=1} on{print} on&&/^\}/{exit}' "$f")"
  [ -n "$body" ] || continue
  # Reduce to ordered events: "kill VAR", "wait VAR", "rm".
  events="$(printf '%s\n' "$body" | sed -nE '
    s/.*\bkill +("\$\{?([A-Za-z_]+)\}?").*/kill \2/p
    s/.*\bwait +"\$\{?([A-Za-z_]+)\}?".*/wait \1/p
    s/.*\brm +-rf\b.*/rm/p' | grep -v '^kill .*-0' || true)"
  pids="$(printf '%s\n' "$events" | awk '$1=="kill"{print $2}' | sort -u)"
  [ -n "$pids" ] || continue
  for pid in $pids; do
    checked=$((checked + 1))
    ok=$(printf '%s\n' "$events" | awk -v p="$pid" '
      $1=="kill" && $2==p {k=1}
      $1=="wait" && $2==p && k {w=1}
      $1=="rm" && k && !w {bad=1}
      END {print bad ? "false" : "true"}')
    if [ "$ok" = "true" ]; then
      echo "  ok   $(basename "$f"): cleanup waits for $pid before rm"
    else
      echo "  FAIL $(basename "$f"): cleanup kills $pid then rm -rf without wait \"\$$pid\""
      fails=$((fails + 1))
    fi
  done
done

if [ "$checked" -eq 0 ]; then
  echo "FAIL: no live-*.sh cleanup() with a kill was found; the check examined nothing"
  exit 1
fi
if [ "$fails" -ne 0 ]; then
  echo "RESULT: FAIL ($fails)"
  exit 1
fi
echo "PASS: every live-*.sh cleanup waits for its killed PID before rm -rf."
