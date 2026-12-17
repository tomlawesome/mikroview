#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Prints ONE line of the job's cgroup v2 counters: `cgroup-sample LABEL k=v ...`
# (#1555). Taken before and after `npm test`, two lines show whether the job
# was CPU-throttled (throttled_usec), under memory pressure (mem_some_usec,
# pgmajfault) or waiting on disk (io_some_usec).
#
# Usage: ci-cgroup-sample.sh LABEL [ROOT]     (ROOT defaults to /sys/fs/cgroup)
#
# Runs in the CI job's own image, so it is POSIX sh with busybox awk and date
# only. It must never fail a job: anything missing, unreadable or empty reads
# `na`, mem_max keeps the literal `max`, stderr stays empty, the exit code is 0
# and nothing is written under ROOT.

label="${1:-sample}"
root="${2:-/sys/fs/cgroup}"

# kv FILE KEY: the number on the `KEY N` line of FILE, else na.
kv() {
  v="$(awk -v k="$2" '$1 == k { print $2; exit }' "$root/$1" 2>/dev/null)"
  num "$v"
}

# one FILE [max]: the first word of FILE, else na; `max` counts as a value
# only when a second argument says so.
one() {
  v="$(awk 'NR == 1 { print $1; exit }' "$root/$1" 2>/dev/null)"
  if [ -n "${2:-}" ] && [ "$v" = max ]; then echo max; else num "$v"; fi
}

# some FILE: total= of the `some` line of a pressure file, else na.
some() {
  v="$(awk '$1 == "some" { for (i = 2; i <= NF; i++) if ($i ~ /^total=/) { print substr($i, 7); exit } }' "$root/$1" 2>/dev/null)"
  num "$v"
}

# num VALUE: VALUE if it is all digits, else na.
num() {
  case "$1" in
    '' | *[!0-9]*) echo na ;;
    *) echo "$1" ;;
  esac
}

printf 'cgroup-sample %s t=%s usage_usec=%s nr_periods=%s nr_throttled=%s throttled_usec=%s mem_current=%s mem_peak=%s mem_max=%s mem_high=%s mem_max_events=%s oom=%s oom_kill=%s pgmajfault=%s cpu_some_usec=%s mem_some_usec=%s io_some_usec=%s\n' \
  "$label" \
  "$(date +%s 2>/dev/null || echo na)" \
  "$(kv cpu.stat usage_usec)" \
  "$(kv cpu.stat nr_periods)" \
  "$(kv cpu.stat nr_throttled)" \
  "$(kv cpu.stat throttled_usec)" \
  "$(one memory.current)" \
  "$(one memory.peak)" \
  "$(one memory.max keep-max)" \
  "$(kv memory.events high)" \
  "$(kv memory.events max)" \
  "$(kv memory.events oom)" \
  "$(kv memory.events oom_kill)" \
  "$(kv memory.stat pgmajfault)" \
  "$(some cpu.pressure)" \
  "$(some memory.pressure)" \
  "$(some io.pressure)" 2>/dev/null
exit 0
