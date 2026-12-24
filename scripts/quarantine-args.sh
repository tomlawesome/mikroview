#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# The arguments that leave a suite's quarantined checks out of its run, one per
# line; nothing when it has none (#1783). The list is scripts/quarantine.txt,
# which run-scenarios.sh and scripts/ci/flake-check.sh read too, so what is
# skipped and what is checked cannot drift.
#
#   scripts/quarantine-args.sh go|frontend [--only]
#
# --only prints the arguments that run just those checks. Nothing printed means
# nothing listed: a caller must then run nothing, not the whole suite.
#
# A name says whose it is: `live-...` a live scenario, `Test...`, `Fuzz...` or
# `Example...` Go (`/` before a subtest), a path under frontend/ ending .test.ts
# or .test.mjs the frontend's. Any other line, or a path that is not there, is
# an error whichever suite asks: a mistyped line must not skip nothing in
# silence. MV_QUARANTINE_FILE names another list, for this script's own tests.
set -eu

usage() {
  echo "usage: quarantine-args.sh go|frontend [--only]" >&2
  exit 2
}

[ $# -ge 1 ] && [ $# -le 2 ] || usage
suite=$1
only=${2:-}
case "$suite" in go | frontend) ;; *) usage ;; esac
case "$only" in '' | --only) ;; *) usage ;; esac

root=$(cd "$(dirname "$0")/.." && pwd)
file=${MV_QUARANTINE_FILE:-$root/scripts/quarantine.txt}
[ -r "$file" ] || { echo "quarantine-args: cannot read $file" >&2; exit 2; }

pattern=
paths=
bad=0
while IFS= read -r line || [ -n "$line" ]; do
  line=$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  case "$line" in
    '' | '#'*) ;;
    live-*) ;;
    Test* | Fuzz* | Example*)
      # Every part whole: ^TestB$/^one$.
      part=$(printf '%s' "$line" | sed -e 's/[][\.*^$+?(){}|]/\\&/g' -e 's#/#$/^#g' -e 's/^/^/' -e 's/$/$/')
      pattern=${pattern:+$pattern|}$part
      ;;
    frontend/*.test.ts | frontend/*.test.mjs)
      if [ -f "$root/$line" ]; then
        paths="$paths${line#frontend/}
"
      else
        echo "quarantine-args: no such test file: $line" >&2
        bad=1
      fi
      ;;
    *)
      echo "quarantine-args: no suite owns this line: $line" >&2
      bad=1
      ;;
  esac
done < "$file"
[ "$bad" = 0 ] || exit 2

if [ "$suite" = go ]; then
  [ -n "$pattern" ] || exit 0
  if [ -n "$only" ]; then echo "-run"; else echo "-skip"; fi
  printf '%s\n' "$pattern"
else
  printf '%s' "$paths" | while IFS= read -r path; do
    [ -n "$only" ] || echo "--exclude"
    printf '%s\n' "$path"
  done
fi
