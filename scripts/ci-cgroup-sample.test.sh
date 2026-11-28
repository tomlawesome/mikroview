#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for ci-cgroup-sample.sh (#1555). The script reads a CI job's cgroup v2
# counters and prints ONE line, `cgroup-sample LABEL key=value ...`, so two
# samples taken around `npm test` show whether the job was CPU-throttled,
# under memory pressure or waiting on disk. It runs in the job's own image
# under plain `sh` and must never fail the job: whatever is missing or
# unreadable reads `na`, the exit code is 0, stdout is exactly one line,
# stderr stays empty and nothing is written.
#
# Every case builds fake cgroup folders (plain files with the contents a
# cgroup v2 kernel produces) in a temp directory and passes one as ROOT.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/ci-cgroup-sample.sh"
work="$(mktemp -d)"
trap 'chmod -R u+rwx "$work" 2>/dev/null || true; rm -rf "$work"' EXIT
pass=0; fail=0

KEYS="usage_usec nr_periods nr_throttled throttled_usec mem_current mem_peak mem_max mem_high mem_max_events oom oom_kill pgmajfault cpu_some_usec mem_some_usec io_some_usec"

# The value each key has in the full fixture below. Every number is distinct,
# and a near-neighbour line (user_usec, nr_throttled, oom_kill, pgfault, the
# `full` pressure line) carries a different one, so a prefix match or a
# wrong-line read shows up as a wrong value rather than a lucky pass.
declare -A BASE=(
  [usage_usec]=123456789 [nr_periods]=4321 [nr_throttled]=17 [throttled_usec]=9876543
  [mem_current]=734003200 [mem_peak]=1048576000 [mem_max]=2147483648
  [mem_high]=11 [mem_max_events]=22 [oom]=3 [oom_kill]=2
  [pgmajfault]=777
  [cpu_some_usec]=4000111 [mem_some_usec]=5000222 [io_some_usec]=6000333
)

# mkfix <dir>: a complete, realistic cgroup v2 folder.
mkfix() {
  local d="$1"
  mkdir -p "$d"
  cat > "$d/cpu.stat" <<EOT
usage_usec 123456789
user_usec 100000001
system_usec 23456788
nr_periods 4321
nr_throttled 17
throttled_usec 9876543
nr_bursts 0
burst_usec 0
EOT
  echo 734003200 > "$d/memory.current"
  echo 1048576000 > "$d/memory.peak"
  echo 2147483648 > "$d/memory.max"
  cat > "$d/memory.events" <<EOT
low 9
high 11
max 22
oom 3
oom_kill 2
oom_group_kill 8
EOT
  cat > "$d/memory.stat" <<EOT
anon 600000000
file 100000000
pgfault 555555
pgmajfault 777
pgrefill 0
EOT
  cat > "$d/cpu.pressure" <<EOT
some avg10=1.50 avg60=0.80 avg300=0.20 total=4000111
full avg10=0.00 avg60=0.00 avg300=0.00 total=4999999
EOT
  cat > "$d/memory.pressure" <<EOT
some avg10=0.00 avg60=0.00 avg300=0.00 total=5000222
full avg10=0.00 avg60=0.00 avg300=0.00 total=5999999
EOT
  cat > "$d/io.pressure" <<EOT
some avg10=2.00 avg60=1.00 avg300=0.30 total=6000333
full avg10=1.00 avg60=0.50 avg300=0.10 total=6999999
EOT
}

# fixture <name>: a fresh full fixture; prints its path.
fixture() {
  local d="$work/$1"
  mkfix "$d"
  echo "$d"
}

# snapshot <root>: names and checksums of everything under root.
snapshot() {
  { find "$1" -print 2>/dev/null | sort
    find "$1" -type f -exec cksum {} + 2>/dev/null | sort; } || true
}

# verify <name> <root> <label> <shell-words...> -- <key=val>...
# Runs the script under the given shell with <label> and <root> and checks
# one output line starting `cgroup-sample <label> `, exit 0, empty stderr,
# nothing written under <root>, `t` plausible, and every key equal to its
# BASE value unless overridden by a trailing key=val (key=na for "missing").
verify() {
  local name="$1" root="$2" label="$3"; shift 3
  local sh_cmd=()
  while [ "$1" != "--" ]; do sh_cmd+=("$1"); shift; done
  shift
  declare -A want=()
  local k kv
  for k in "${!BASE[@]}"; do want[$k]="${BASE[$k]}"; done
  for kv in "$@"; do want[${kv%%=*}]="${kv#*=}"; done

  local out="$work/out" err="$work/err" rc=0 before after problems=()
  before="$(snapshot "$root")"
  "${sh_cmd[@]}" "$script" "$label" "$root" >"$out" 2>"$err" || rc=$?
  after="$(snapshot "$root")"

  local lines
  lines="$(wc -l < "$out" | tr -d ' ')"
  [ "$rc" = 0 ] || problems+=("exit $rc, want 0")
  [ "$lines" = 1 ] || problems+=("$lines output lines, want 1")
  [ ! -s "$err" ] || problems+=("stderr not empty: $(head -c 120 "$err" | tr '\n' ' ')")
  [ "$before" = "$after" ] || problems+=("ROOT was modified")

  if [ "$lines" = 1 ] && [ "$rc" = 0 ]; then
    local line f got_label i now t
    line="$(cat "$out")"
    declare -A got=()
    read -ra f <<< "$line"
    got_label="${f[1]:-}"
    [ "${f[0]:-}" = "cgroup-sample" ] || problems+=("line does not start with 'cgroup-sample'")
    [ "$got_label" = "$label" ] || problems+=("label '$got_label', want '$label'")
    for ((i = 2; i < ${#f[@]}; i++)); do got[${f[i]%%=*}]="${f[i]#*=}"; done
    for k in $KEYS; do
      [ "${got[$k]-<absent>}" = "${want[$k]}" ] || problems+=("$k=${got[$k]-<absent>}, want ${want[$k]}")
    done
    t="${got[t]-}"
    now="$(date +%s)"
    if [[ "$t" =~ ^[0-9]+$ ]] && [ "$t" -ge $((now - 600)) ] && [ "$t" -le $((now + 600)) ]; then :; else
      problems+=("t='$t', want epoch seconds near $now")
    fi
  fi

  if [ "${#problems[@]}" = 0 ]; then
    echo "ok   $name"; pass=$((pass + 1))
  else
    local joined; joined="$(printf '%s; ' "${problems[@]}")"
    echo "FAIL $name: ${joined%; }"; fail=$((fail + 1))
  fi
}

# ---- the script must exist ---------------------------------------------------
if [ -f "$script" ]; then
  echo "ok   scripts/ci-cgroup-sample.sh exists"; pass=$((pass + 1))
else
  echo "FAIL scripts/ci-cgroup-sample.sh does not exist"; fail=$((fail + 1))
fi

# ---- full fixture ------------------------------------------------------------
r="$(fixture full)"
verify "full fixture: one line, every key equals the fixture value" "$r" start sh --
verify "the label is echoed (label 'end')" "$r" end sh --

r="$(fixture maxlit)"; echo max > "$r/memory.max"
verify "memory.max holding the literal 'max' is reported as max" "$r" start sh -- mem_max=max

# ---- each file missing in turn -----------------------------------------------
# file -> the keys that come from it
declare -A FILE_KEYS=(
  [cpu.stat]="usage_usec nr_periods nr_throttled throttled_usec"
  [memory.current]="mem_current"
  [memory.peak]="mem_peak"
  [memory.max]="mem_max"
  [memory.events]="mem_high mem_max_events oom oom_kill"
  [memory.stat]="pgmajfault"
  [cpu.pressure]="cpu_some_usec"
  [memory.pressure]="mem_some_usec"
  [io.pressure]="io_some_usec"
)
FILES="cpu.stat memory.current memory.peak memory.max memory.events memory.stat cpu.pressure memory.pressure io.pressure"

na_for() { local k out=(); for k in $1; do out+=("$k=na"); done; echo "${out[*]}"; }

for f in $FILES; do
  r="$(fixture "missing-$f")"; rm "$r/$f"
  # shellcheck disable=SC2046 # words are key=na pairs, no spaces inside
  verify "$f missing: its keys read na, the rest keep their values" "$r" start sh -- $(na_for "${FILE_KEYS[$f]}")
done

# ---- file present but empty --------------------------------------------------
for f in $FILES; do
  r="$(fixture "empty-$f")"; : > "$r/$f"
  # shellcheck disable=SC2046
  verify "$f empty: its keys read na, the rest keep their values" "$r" start sh -- $(na_for "${FILE_KEYS[$f]}")
done

# ---- file present but lacking one key ----------------------------------------
# key -> file, and the line pattern (sed) that removes that key's line.
lacking() { # <file> <key> <sed-delete-pattern>
  local r; r="$(fixture "lack-$2")"; sed -i "/$3/d" "$r/$1"
  verify "$1 lacks the $2 line: $2 reads na, the rest keep their values" "$r" start sh -- "$2=na"
}
lacking cpu.stat usage_usec '^usage_usec '
lacking cpu.stat nr_periods '^nr_periods '
lacking cpu.stat nr_throttled '^nr_throttled '
lacking cpu.stat throttled_usec '^throttled_usec '
lacking memory.events mem_high '^high '
lacking memory.events mem_max_events '^max '
lacking memory.events oom '^oom '
lacking memory.events oom_kill '^oom_kill '
lacking memory.stat pgmajfault '^pgmajfault '
lacking cpu.pressure cpu_some_usec '^some '
lacking memory.pressure mem_some_usec '^some '
lacking io.pressure io_some_usec '^some '

# ---- unreadable file ---------------------------------------------------------
if [ "$(id -u)" = 0 ]; then
  echo "skip memory.current unreadable (running as root: chmod 000 does not block reads)"
else
  r="$(fixture unreadable)"; chmod 000 "$r/memory.current" "$r/cpu.pressure"
  verify "unreadable files read na, no error text" "$r" start sh -- mem_current=na cpu_some_usec=na
fi

# ---- nothing to read ---------------------------------------------------------
r="$work/emptyroot"; mkdir -p "$r"
# shellcheck disable=SC2046
verify "empty ROOT folder: every key na, one line, exit 0" "$r" start sh -- $(na_for "$KEYS")

r="$work/no-such-root"
# shellcheck disable=SC2046
verify "ROOT that does not exist: every key na, one line, exit 0, ROOT not created" "$r" start sh -- $(na_for "$KEYS")
if [ -e "$r" ]; then
  echo "FAIL ROOT that does not exist was created"; fail=$((fail + 1))
else
  echo "ok   ROOT that does not exist is still absent"; pass=$((pass + 1))
fi

# ---- memory.events: neighbours are not mixed up ------------------------------
# oom / oom_kill / oom_group_kill / max / high share prefixes; each key reads
# only its own line.
r="$(fixture ev-only-oom-kill)"; printf 'oom_kill 5\n' > "$r/memory.events"
verify "memory.events with only oom_kill: oom is na, not oom_kill's value" "$r" start sh -- \
  mem_high=na mem_max_events=na oom=na oom_kill=5

r="$(fixture ev-only-oom)"; printf 'oom 6\n' > "$r/memory.events"
verify "memory.events with only oom: oom_kill is na" "$r" start sh -- \
  mem_high=na mem_max_events=na oom=6 oom_kill=na

r="$(fixture ev-only-group-kill)"; printf 'oom_group_kill 8\n' > "$r/memory.events"
verify "memory.events with only oom_group_kill: oom and oom_kill are na" "$r" start sh -- \
  mem_high=na mem_max_events=na oom=na oom_kill=na

r="$(fixture ev-only-max)"; printf 'max 4\n' > "$r/memory.events"
verify "memory.events with only max: mem_max_events=4, the rest na" "$r" start sh -- \
  mem_high=na mem_max_events=4 oom=na oom_kill=na

r="$(fixture ev-order)"
printf 'oom_group_kill 8\noom_kill 2\noom 3\nmax 22\nhigh 11\nlow 9\n' > "$r/memory.events"
verify "memory.events lines in another order read the same" "$r" start sh --

r="$(fixture ev-cpu-neighbours)"
printf 'user_usec 100000001\nnr_throttled 17\nthrottled_usec 9876543\nsystem_usec 5\nusage_usec 123456789\nnr_periods 4321\n' > "$r/cpu.stat"
verify "cpu.stat lines in another order read the same" "$r" start sh --

r="$(fixture stat-pgfault-only)"; printf 'pgfault 555555\n' > "$r/memory.stat"
verify "memory.stat with only pgfault: pgmajfault is na" "$r" start sh -- pgmajfault=na

r="$(fixture cpu-user-only)"; printf 'user_usec 100000001\nnr_throttled 17\n' > "$r/cpu.stat"
verify "cpu.stat with only user_usec and nr_throttled: usage_usec, nr_periods and throttled_usec are na" "$r" start sh -- \
  usage_usec=na nr_periods=na throttled_usec=na

# ---- pressure: the `some` line, not `full` -----------------------------------
r="$(fixture pressure-full-first)"
for p in cpu memory io; do
  v="$(sed -n 's/^some .*total=\([0-9]*\).*/\1/p' "$r/$p.pressure")"
  printf 'full avg10=9.00 avg60=9.00 avg300=9.00 total=8888888\nsome avg10=1.00 avg60=1.00 avg300=1.00 total=%s\n' "$v" > "$r/$p.pressure"
done
verify "pressure files with the full line first still read the some line" "$r" start sh --

r="$(fixture pressure-only-full)"
for p in cpu memory io; do
  printf 'full avg10=0.00 avg60=0.00 avg300=0.00 total=8888888\n' > "$r/$p.pressure"
done
verify "pressure files with only a full line: all three read na" "$r" start sh -- \
  cpu_some_usec=na mem_some_usec=na io_some_usec=na

# ---- stdout is one line, whatever the label ----------------------------------
r="$(fixture label-words)"
verify "a label with a hyphen and a digit (end-2) is echoed" "$r" end-2 sh --

# ---- plain sh ----------------------------------------------------------------
# The job image is Alpine: busybox ash. Run the full-fixture case under every
# other POSIX shell present, so bash-only syntax in the script is caught.
ran_other=0
if command -v dash >/dev/null 2>&1; then
  r="$(fixture under-dash)"
  verify "full fixture under dash" "$r" start dash --
  ran_other=1
fi
if command -v busybox >/dev/null 2>&1; then
  r="$(fixture under-busybox)"
  if busybox sh -c 'exit 0' >/dev/null 2>&1; then
    verify "full fixture under busybox sh" "$r" start busybox sh --
    ran_other=1
  fi
fi
[ "$ran_other" = 1 ] || echo "note: neither dash nor busybox is installed; plain-sh case skipped"

# D-F3: test:frontend's `end` sample must be taken in `script`, not
# `after_script` (which runs as its own executor step in a different cgroup, so
# cumulative counters restart: see the gate:scenarios shard comment), and must
# still run when `npm test` fails: either in the same script item as `npm test`
# or in an EXIT/ERR trap registered in an earlier item. Needs python3 + PyYAML
# (lint:script-tests installs both).
ci_yml="$here/../.gitlab-ci.yml"
if python3 -c 'import yaml' 2>/dev/null; then
  if python3 - "$ci_yml" <<'PYEOF'
import sys, yaml
class L(yaml.SafeLoader): pass
L.add_multi_constructor('!', lambda l, s, n: None)
doc = yaml.load(open(sys.argv[1]), Loader=L)
job = doc['test:frontend']
def flat(x):
    for i in x or []:
        yield from flat(i) if isinstance(i, list) else [str(i)]
script = list(flat(job.get('script')))
after = list(flat(job.get('after_script')))
end = 'ci-cgroup-sample.sh end'
if any(end in a for a in after):
    sys.exit('test:frontend takes the end sample in after_script (different cgroup)')
ends = [i for i, c in enumerate(script) if end in c]
if not ends:
    sys.exit('test:frontend has no end sample in script')
npm = next((i for i, c in enumerate(script) if 'npm test' in c), None)
if npm is None:
    sys.exit('test:frontend has no npm test step')
e = ends[0]
same_item = e == npm
trapped = e < npm and 'trap' in script[e] and end in script[e]
if not (same_item or trapped):
    sys.exit('end sample is not guaranteed to run when npm test fails (needs a trap before npm test, or the same item as it)')
PYEOF
  then pass=$((pass+1)); echo "ok   test:frontend end sample is in script and survives a failing npm test"
  else fail=$((fail+1)); echo "FAIL test:frontend end sample placement (D-F3)"; fi
else
  echo "note: python3 with PyYAML missing; D-F3 CI-shape check skipped"
fi

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
