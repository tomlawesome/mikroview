#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# gate-remote.sh reaches a real second host over SSH and runs a live
# instance there, so nothing here can exercise it end to end -- this
# checks its shape instead: it parses, and it contains the tidy step
# #1387 added (both prune commands, the non-fatal guard, the log prefix).
set -euo pipefail
#
# No `grep -q` on the receiving end of a pipe in here (#1770). With pipefail
# set, `grep ... | grep -q x` can report "no match" when there is one: the -q
# grep exits the moment it matches, the producer gets SIGPIPE, and pipefail
# takes the pipeline's status from the producer. Whether the producer has
# finished writing by then depends on load, so the check fails only sometimes
# and only on a busy runner. Redirect to /dev/null instead, so the producer
# always reaches the end of its input.
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/gate-remote.sh"

fail=0
has() {  # has <pattern> <label>
  if grep -qF -- "$1" "$SCRIPT"; then
    echo "ok - $2"
  else
    echo "FAIL - $2 (looking for: $1)"
    fail=1
  fi
}

set +e
bash -n "$SCRIPT"
check_eq "$?" "0" "gate-remote.sh parses (bash -n)"
set -e

has "docker image prune -f" "prunes dangling images (no -a, so the tagged image stays)"
has "docker builder prune -af" "prunes the build cache"
# Check the two prune command lines themselves: a bare "|| true" elsewhere
# in the script (the lock cleanup) must not satisfy this.
for prune in "docker image prune -f" "docker builder prune -af"; do
  lines="$(grep -E "^[[:space:]]*docker (image|builder) prune" "$SCRIPT" | grep -F -- "$prune" || true)"
  if [ -n "$lines" ] && ! printf '%s\n' "$lines" | grep -vE '\|\| true[[:space:]]*$' >/dev/null; then
    echo "ok - '$prune' is guarded with || true so it cannot fail the gate"
  else
    echo "FAIL - '$prune' must be a command line ending in || true (found: $lines)"
    fail=1
  fi
done
has "==> tidy:" "tidy output is prefixed for gate-run.log"

# The image prune must not carry -a/-af, or the tagged mv-gate:local image
# the next run relies on as its cache would go too.
if grep -qF -- "docker image prune -af" "$SCRIPT" || grep -qF -- "docker image prune -a " "$SCRIPT"; then
  echo "FAIL - image prune must stay dangling-only (no -a), or mv-gate:local would be pruned"
  fail=1
else
  echo "ok - image prune is dangling-only"
fi

# Q6C-F1: gate-local.sh has --shard i/N (run one slice, e.g. to reproduce a
# single red CI shard without four browsers' worth of contention); this
# host script had no way to pass that through at all. Its argument parsing
# and validation run before the dirty-tree check and before anything
# touches the network, so the invalid/conflicting cases below can be run
# directly -- deterministic regardless of this checkout's own git status --
# without ever attempting SSH. A *valid* --shard is checked by shape (grep)
# instead, since actually running it would either hit the dirty-tree
# refusal or a real (and here unreachable) second host.
has "--shard)   SHARD=\"\$2\"; shift 2 ;;" "--shard is a recognised flag"
has "MV_SHARD=\$SHARD live-check" "a valid --shard threads MV_SHARD into the remote make invocation, same as gate-local.sh"
has "[--shards N | --shard i/N]" "the usage string mentions --shard"

set +e
out="$("$SCRIPT" --shard 9/2 2>&1)"; rc=$?
set -e
check_eq "$rc" "2" "--shard with i>8 exits 2"
grep -qF "must be i/N with 1 <= i <= N <= 8" <<< "$out" && echo "ok - out-of-range --shard names the rule" || { echo "FAIL - out-of-range --shard names the rule: $out"; fail=1; }

set +e
out="$("$SCRIPT" --shard 2/1 2>&1)"; rc=$?
set -e
check_eq "$rc" "2" "--shard with index > count exits 2"
grep -qF "exceeds the shard count" <<< "$out" && echo "ok - --shard 2/1 is refused as index-exceeds-count" || { echo "FAIL - --shard 2/1 is refused as index-exceeds-count: $out"; fail=1; }

set +e
out="$("$SCRIPT" --shards 2 --shard 1/2 2>&1)"; rc=$?
set -e
check_eq "$rc" "2" "--shards and --shard together exits 2"
grep -qF "pick one" <<< "$out" && echo "ok - --shards and --shard together is refused" || { echo "FAIL - --shards and --shard together is refused: $out"; fail=1; }

# #1764, #1765: the browser gate's container runs `npm ci` with no npmrc for the private scope, so the optional
# packages (the pack and the engine under it) never install and every pack scenario dies. No registry credential may
# go to the gate host, so on a theme-pack leg the script packs each of the two that is installed locally, ships the
# tarballs with the work, and installs them with --no-save after `npm ci`. Run the real script in a throwaway repo with
# ssh, scp, rsync, docker and npm faked on PATH (each logs its arguments to one ordered file) and git push faked, so the
# real host is never contacted.
TMP="$(mktemp -d "${TMPDIR:-/tmp}/gate-remote-test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
REAL_GIT="$(command -v git)"
mkdir -p "$TMP/bin"
for tool in ssh scp rsync docker; do
  cat > "$TMP/bin/$tool" <<EOF
#!/usr/bin/env bash
printf '$tool: %s\n' "\$(printf '%s ' "\$@" | tr '\n' ' ')" >> "\$CALLS"
cat >/dev/null 2>&1 || true
exit 0
EOF
done
# The fake npm behaves as the real one does on an *installed* copy of the package: its prepack script copies a LICENSE
# from two folders above the package, which exists in the skin's checkout and not in node_modules, so without
# --ignore-scripts the script fails, npm prints its error to stderr and writes no tarball. Reproduced here, because a
# stub that packs happily whatever it is given cannot tell a gate that passes the flag from one that does not. Both
# halves are now noticed: gate-remote.sh runs `npm pack` on its own and tests its exit status, then reads the tarball
# name from the captured output, so a failed pack and a missing tarball each stop the run.
cat > "$TMP/bin/npm" <<'EOF'
#!/usr/bin/env bash
printf 'npm: %s\n' "$*" >> "$CALLS"
if [ "${1:-}" = "pack" ]; then
  src="$2"
  dest="."
  scripts=1
  while [ $# -gt 0 ]; do
    [ "$1" = "--pack-destination" ] && dest="$2"
    [ "$1" = "--ignore-scripts" ] && scripts=0
    shift
  done
  if [ "$scripts" = 1 ]; then
    echo "npm error code 1" >&2
    echo "npm error prepack: cp: cannot stat '../../LICENSE': No such file or directory" >&2
    exit 1
  fi
  name="packed-$(basename "$src")-0.1.1.tgz"
  echo "fake tarball" > "$dest/$name"
  echo "$name"
fi
exit 0
EOF
cat > "$TMP/bin/git" <<EOF
#!/usr/bin/env bash
if [ "\${1:-}" = "push" ]; then
  printf 'git: %s\n' "\$*" >> "\$CALLS"
  exit 0
fi
exec "$REAL_GIT" "\$@"
EOF
chmod +x "$TMP/bin/"*

new_repo "$TMP/repo"
cp -R "$HERE" "$TMP/repo/scripts"
git -C "$TMP/repo" add -A
git -C "$TMP/repo" -c core.hooksPath=/dev/null commit -q -m fixture

gate() {  # gate <args...>: run the copied script in the fixture repo; calls land in calls.log
  : > "$TMP/calls.log"
  run env CALLS="$TMP/calls.log" PATH="$TMP/bin:$PATH" MV_GATE_HOST=fake-gate-host USER=tester \
    bash -c 'cd "$1" && shift && timeout 60 bash scripts/gate-remote.sh "$@"' _ "$TMP/repo" "$@"
}

# No leg: nothing is packed.
gate
if grep -qE 'npm: pack|--no-save|\.tgz' "$TMP/calls.log"; then
  echo "FAIL - no leg: no package may be packed, shipped or installed"; fail=1
else
  echo "ok - no leg: no packing, shipping or install"
fi

# Leg set, no package installed locally: refuse before contacting the host.
gate --theme-leg testpack
if [ "$rc" -ne 0 ] && grep -qF "@glass/mikroview" <<< "$out" && [ ! -s "$TMP/calls.log" ]; then
  echo "ok - leg without a local package is refused before any host call, naming @glass/mikroview"
else
  echo "FAIL - leg without a local package must exit non-zero, name @glass/mikroview and make no ssh/git call (rc=$rc, calls made: $(grep -c . "$TMP/calls.log"))"
  fail=1
fi

# Leg set, the pack and the engine installed locally.
for pkg in mikroview engine; do
  mkdir -p "$TMP/repo/frontend/node_modules/@glass/$pkg"
  printf '{"name":"@glass/%s","version":"0.1.1"}\n' "$pkg" > "$TMP/repo/frontend/node_modules/@glass/$pkg/package.json"
done
gate --theme-leg testpack
check_eq "$rc" "0" "leg with the packages installed locally: the run completes against the fakes"
for pkg in mikroview engine; do
  if grep -E '^npm: pack' "$TMP/calls.log" | grep -F "@glass/$pkg" >/dev/null; then
    echo "ok - leg packs the local $pkg (npm pack)"
  else
    echo "FAIL - leg must run npm pack on the locally installed $pkg"
    fail=1
  fi
  if grep -E '^npm: pack' "$TMP/calls.log" | grep -F "@glass/$pkg" | grep -F -- '--ignore-scripts' >/dev/null; then
    echo "ok - the $pkg is packed with --ignore-scripts, so the package's prepack cannot fail the pack"
  else
    echo "FAIL - npm pack of $pkg must carry --ignore-scripts: its prepack reads a path that exists only in the package's own checkout, so on an installed copy it fails and no tarball is written"
    fail=1
  fi
  if grep -E '^(ssh|scp|rsync):' "$TMP/calls.log" | grep -F "packed-$pkg-0.1.1.tgz" >/dev/null; then
    echo "ok - the $pkg tarball is shipped to the host"
  else
    echo "FAIL - the packed $pkg tarball must reach the host (ssh/scp/rsync args name no packed-$pkg-0.1.1.tgz)"
    fail=1
  fi
  if grep -E '^ssh:' "$TMP/calls.log" | grep -E "npm ci.*npm install --no-save .*packed-$pkg-0.1.1.tgz" >/dev/null; then
    echo "ok - the $pkg tarball is installed with --no-save after npm ci"
  else
    echo "FAIL - the container must run 'npm install --no-save' on the $pkg tarball after 'npm ci'"
    fail=1
  fi
done
if grep -E 'npm install' "$TMP/calls.log" | grep -vF -- '--no-save' >/dev/null; then
  echo "FAIL - every npm install must be --no-save so package.json and the lock stay untouched"
  fail=1
else
  echo "ok - no npm install rewrites package.json or the lock"
fi
if grep -qiE 'npmrc|_authToken|NPM_TOKEN' "$TMP/calls.log"; then
  echo "FAIL - no npmrc or registry credential may be copied to the gate host"
  fail=1
else
  echo "ok - no npmrc or credential reaches the host"
fi

# A pack that writes no tarball must stop the run, not ship the work with a package missing from it. This is the fault
# the real prepack caused before --ignore-scripts, run here with an npm that always fails at pack. Both ways out are
# covered: gate-remote.sh tests npm's own exit status, and then checks the named tarball is really on disk, so this
# case stops the run whichever of the two the failure shows up as.
mkdir -p "$TMP/bin-nopack"
cat > "$TMP/bin-nopack/npm" <<'EOF'
#!/usr/bin/env bash
printf 'npm: %s\n' "$*" >> "$CALLS"
if [ "${1:-}" = "pack" ]; then
  echo "npm error prepack: cp: cannot stat '../../LICENSE': No such file or directory" >&2
  exit 1
fi
exit 0
EOF
chmod +x "$TMP/bin-nopack/npm"
: > "$TMP/calls.log"
run env CALLS="$TMP/calls.log" PATH="$TMP/bin-nopack:$TMP/bin:$PATH" MV_GATE_HOST=fake-gate-host USER=tester \
  bash -c 'cd "$1" && shift && timeout 60 bash scripts/gate-remote.sh "$@"' _ "$TMP/repo" --theme-leg testpack
if [ "$rc" -ne 0 ] && grep -qF "produced no tarball" <<< "$out" && ! grep -qE '^(ssh|scp|rsync):' "$TMP/calls.log"; then
  echo "ok - a pack that writes no tarball stops the run before any host call, naming the fault"
else
  echo "FAIL - npm pack writing no tarball must exit non-zero, say so, and reach no host (rc=$rc, out: $out)"
  fail=1
fi

exit "$fail"
