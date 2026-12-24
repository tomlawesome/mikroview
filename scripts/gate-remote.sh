#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Run the live-check gate on the second host, from the tree you are sitting in.
#
# Why this exists: the gate takes 35-50 minutes and holds the machine it runs
# on, which is the bottleneck #673's image was built to relieve. docs/runner-host.md's
# "The account" section has the account and its limits.
#
# Transport is `git push` over SSH into a bare repo on the host. Not rsync,
# and not a clone from GitHub or GitLab:
#
#   - Both repos are private and that account deliberately holds no
#     credential, so it cannot pull. docs/runner-host.md's "The account" section:
#     "Never put a token on that host ... If a step seems to need one, the step is wrong." Pushing
#     authenticates from this side instead, so nothing lands over there.
#   - Only new objects cross after the first run, and node_modules and the
#     worktrees/ trees never do -- git simply does not carry them. That is a
#     saving, not an omission: the far side installs the frontend's
#     dependencies itself, below, because what lands there is a fresh clone.
#   - The host gets a real checkout, so live-env.sh's `git rev-parse HEAD`
#     stamps the build honestly rather than falling back to "nogit".
#
# The bare repo and the built image are left behind on purpose: they are the
# cache that makes the second run quick. The work tree is removed, so the
# host is tidy for whoever runs next.
#
# Since 2026-09-08 CI runs the gate on the runner's own Docker daemon, not
# this account's -- so the image and build cache left here only ever serve
# a manual run of this script. That means they are safe to prune whenever
# nothing holds ~/gate-lock (#1387): nothing else on this host depends on
# them.

set -euo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/gate-summary.sh"

HOST="${MV_GATE_HOST:-mikroview-runner}"
BROWSER="${MV_BROWSER:-chromium}"
# --shards N / MV_SHARDS: run `make live-check-sharded` over there instead
# of `make live-check` -- N instances, N slices, the same scenarios in a
# fraction of the window (#1004). Empty means the unsharded gate.
SHARDS="${MV_SHARDS:-}"
# --shard i/N / MV_SHARD: run just the i-th slice, on its own -- same as
# gate-local.sh's (#1387's sibling gap, Q6C-F1): CI runs the slices as four
# separate jobs, so reproducing one red job on this host meant running all
# four and hoping four browsers' worth of contention did not change the
# answer. Mutually exclusive with --shards.
SHARD="${MV_SHARD:-}"
# --theme-leg <id>|pack / MV_THEME_LEG, --theme-variant <name> / MV_THEME_VARIANT:
# a theme pack's leg (#1692, #1764), checked by scripts/run-scenarios.sh --leg below.
THEME_LEG="${MV_THEME_LEG:-}"
THEME_VARIANT="${MV_THEME_VARIANT:-}"
KEEP=0
# --wait / MV_GATE_WAIT: poll for the lock instead of refusing (#811).
WAIT="${MV_GATE_WAIT:-0}"
WAIT_INTERVAL="${MV_GATE_WAIT_INTERVAL:-30}"
REF="$(git rev-parse --abbrev-ref HEAD)"

while [ $# -gt 0 ]; do
  case "$1" in
    --browser) BROWSER="$2"; shift 2 ;;
    --shards)  SHARDS="$2"; shift 2 ;;
    --shard)   SHARD="$2"; shift 2 ;;
    --theme-leg)     THEME_LEG="$2"; shift 2 ;;
    --theme-variant) THEME_VARIANT="$2"; shift 2 ;;
    --host)    HOST="$2"; shift 2 ;;
    --keep)    KEEP=1; shift ;;
    --wait)    WAIT=1; shift ;;
    -h|--help)
      echo "usage: scripts/gate-remote.sh [--browser chromium|firefox|webkit] [--shards N | --shard i/N] [--theme-leg <id>|pack [--theme-variant <name>]] [--host NAME] [--keep] [--wait]"
      exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$BROWSER" in
  chromium|firefox|webkit) ;;
  *) echo "--browser must be chromium, firefox or webkit (got '$BROWSER')" >&2; exit 2 ;;
esac

case "$SHARDS" in
  ''|[1-8]) ;;
  *) echo "--shards must be 1 to 8 (got '$SHARDS')" >&2; exit 2 ;;
esac
case "$SHARD" in
  '') ;;
  [1-8]/[1-8])
    if [ "${SHARD%/*}" -gt "${SHARD#*/}" ]; then
      echo "--shard index exceeds the shard count (got '$SHARD')" >&2; exit 2
    fi ;;
  *) echo "--shard must be i/N with 1 <= i <= N <= 8 (got '$SHARD')" >&2; exit 2 ;;
esac
if [ -n "$SHARDS" ] && [ -n "$SHARD" ]; then
  echo "--shards runs every slice at once and --shard runs one; pick one" >&2
  exit 2
fi
LEG_ENV=""
if [ -n "$THEME_LEG" ]; then
  # Refuse a leg or variant no installed pack has before anything reaches the host, where this tree can tell (it
  # carries theme-pack-live.mjs); otherwise the host's run-scenarios.sh refuses it the same way, exit 2.
  if [ -f "$(git rev-parse --show-toplevel)/frontend/scripts/theme-pack-live.mjs" ]; then
    MV_THEME_LEG="$THEME_LEG" MV_THEME_VARIANT="$THEME_VARIANT" "$(dirname "${BASH_SOURCE[0]}")/run-scenarios.sh" --leg >/dev/null || exit 2
  fi
  LEG_ENV="MV_THEME_LEG=$THEME_LEG${THEME_VARIANT:+ MV_THEME_VARIANT=$THEME_VARIANT}"
fi
# #1764, #1765: the container's `npm ci` has no npmrc for the @glass scope, so the private packages the theme pack
# needs -- the pack itself and the engine under it -- never install there, and no registry credential may go to this
# host. On a leg, pack each of them that is installed locally, ship the tarballs with the work, and
# `npm install --no-save` them after `npm ci` (package.json and the lock stay untouched). Refuse before any host call.
ENGINE_TGZ=""
ENGINE_PACK_DIR=""
ENGINE_INSTALL=""
if [ -n "$THEME_LEG" ]; then
  PACK_ROOT="$(git rev-parse --show-toplevel)/frontend/node_modules"
  PACK_NAMES=""
  for name in @glass/mikroview @glass/engine; do
    [ -f "$PACK_ROOT/$name/package.json" ] && PACK_NAMES="$PACK_NAMES $name"
  done
  if [ -z "$PACK_NAMES" ]; then
    echo "--theme-leg needs the theme pack installed locally (frontend/node_modules/@glass/mikroview, and @glass/engine under it); run npm ci in frontend/ with registry access first" >&2
    exit 2
  fi
  ENGINE_PACK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/gate-packs.XXXXXX")"
  for name in $PACK_NAMES; do
    # --ignore-scripts: what is packed here is an *installed* copy, and the published package's own prepack/postpack
    # pair is written for its source checkout -- prepack copies a LICENSE from two folders up, which does not exist in
    # node_modules, so it fails and npm writes no tarball at all, and postpack would delete the installed LICENSE and
    # leave a dangling link behind it. Skipping them packs the installed tree exactly as it stands, which is what this
    # tree resolved, what the lock pins and what the local run tested: honest about what it ships to the host.
    # Taken in two steps, not `npm pack ... | tail -n1`: with `set -o pipefail` that pipeline's failure ends the script
    # at the assignment, so the message below could never be printed and a failed pack left only npm's own stderr.
    tgz=""
    if packed="$(npm pack "$PACK_ROOT/$name" --ignore-scripts --silent --pack-destination "$ENGINE_PACK_DIR")"; then
      tgz="$(printf '%s\n' "$packed" | tail -n1)"
    fi
    if [ -z "$tgz" ] || [ ! -f "$ENGINE_PACK_DIR/$tgz" ]; then
      rm -rf "$ENGINE_PACK_DIR"
      echo "npm pack of $name produced no tarball" >&2
      exit 2
    fi
    # ci-gate (uid 10001) must be able to read it inside the container.
    chmod a+r "$ENGINE_PACK_DIR/$tgz"
    ENGINE_TGZ="${ENGINE_TGZ:+$ENGINE_TGZ }$tgz"
  done
  ENGINE_INSTALL="&& HOME=/home/ci-gate npm install --no-save"
  for tgz in $ENGINE_TGZ; do ENGINE_INSTALL="$ENGINE_INSTALL /work/$tgz"; done
fi
if [ -n "$SHARDS" ]; then
  GATE_TARGET="MV_SHARDS=$SHARDS live-check-sharded"
elif [ -n "$SHARD" ]; then
  # `make live-check` reads MV_SHARD itself and skips the standalone
  # scripts when it is set, which is what the sharded target does too.
  GATE_TARGET="MV_SHARD=$SHARD live-check"
else
  GATE_TARGET="live-check"
fi

echo "==> gate on $HOST, engine $BROWSER${SHARDS:+, $SHARDS shards}${SHARD:+, slice $SHARD alone}${LEG_ENV:+, $LEG_ENV}, from $REF ($(git rev-parse --short HEAD))"

# A dirty tree would run code that is not what gets pushed, and the run would
# claim to have tested a commit it did not. Refuse rather than mislead.
if ! git diff --quiet HEAD || ! git diff --cached --quiet; then
  echo "working tree has uncommitted changes -- commit or set them aside first" >&2
  exit 1
fi

# One host, one branch (`gate-run`), one work tree (`~/gate-work`): the gate
# has always been single-tenant, but until #809 nothing enforced it. A
# second run used to force-push over the first run's branch and rm -rf the
# tree the first run was still standing in -- destroying both runs instead
# of running one after the other. The lock below makes that single-tenancy
# explicit: a run that cannot take the lock refuses immediately (exit 75,
# distinct from a gate failure so a caller can tell "try later" from "the
# gate found something"), which is cheaper than two runs that both fail an
# hour in. See #809. #811 corroborated the same collision from the
# npm-ci-mid-extract side and added `--wait`/`MV_GATE_WAIT` for a caller
# that would rather queue than be told to retry by hand.
# shellcheck disable=SC2317  # only invoked indirectly, via 'trap release_lock EXIT' below
release_lock() {
  local status=$?
  [ -z "$ENGINE_PACK_DIR" ] || rm -rf "$ENGINE_PACK_DIR"
  ssh "$HOST" 'rm -rf ~/gate-lock' >/dev/null 2>&1 || true
  exit "$status"
}

OWNER_INFO="host=$(hostname) user=$USER ref=$REF sha=$(git rev-parse --short HEAD) pid=$$ start=$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Single-quoted so $HOME, $(...) etc. resolve on the far side, not here --
# same convention as RECLAIM below. HOST_PLACEHOLDER is swapped for the
# local $HOST after the fact, since it must name the host as this side
# knows it, for the hint printed on refusal.
LOCK_ACQUIRE='set -eu
if mkdir ~/gate-lock 2>/dev/null; then
  cat > ~/gate-lock/owner
  exit 0
fi
existing=$(cat ~/gate-lock/owner 2>/dev/null || echo "(no owner file)")
if [ -n "$(find ~/gate-lock -maxdepth 0 -mmin +15 2>/dev/null)" ] && ! docker ps --format "{{.Names}}" | grep -x mv-gate-run >/dev/null; then
  echo "==> gate-lock is older than 15 minutes and no mv-gate-run container is running -- treating it as abandoned" >&2
  echo "==> previous owner: $existing" >&2
  rm -rf ~/gate-lock
  mkdir ~/gate-lock
  cat > ~/gate-lock/owner
  exit 0
fi
echo "another gate run holds HOST_PLACEHOLDER: $existing; wait for it, or if it is dead: ssh HOST_PLACEHOLDER rm -r ~/gate-lock" >&2
exit 1
'
LOCK_ACQUIRE="${LOCK_ACQUIRE//HOST_PLACEHOLDER/$HOST}"

echo "==> taking the gate lock on $HOST"
# shellcheck disable=SC2064
trap '[ -z "$ENGINE_PACK_DIR" ] || rm -rf "$ENGINE_PACK_DIR"' EXIT
if ! ssh "$HOST" "$LOCK_ACQUIRE" <<<"$OWNER_INFO"; then
  if [ "$WAIT" -ne 1 ]; then
    echo "==> exiting 75 (lock held) -- pass --wait or set MV_GATE_WAIT=1 to queue instead" >&2
    exit 75
  fi
  echo "==> --wait set: polling every ${WAIT_INTERVAL}s until the lock is free (Ctrl-C to give up)" >&2
  until ssh "$HOST" "$LOCK_ACQUIRE" <<<"$OWNER_INFO"; do
    sleep "$WAIT_INTERVAL"
  done
fi
trap release_lock EXIT

echo "==> pushing the tree"
ssh "$HOST" 'mkdir -p ~/gate-repo.git && cd ~/gate-repo.git && git rev-parse --is-bare-repository >/dev/null 2>&1 || git init --bare -q'
git push --force --quiet "$HOST:gate-repo.git" "HEAD:refs/heads/gate-run"

# The gate's container chowns /work to uid 10001, which under rootless Docker
# lands on the host as a subuid this account does not own -- so a plain
# `rm -rf ~/gate-work` fails on every file, leaves a quarter of a gigabyte
# behind, and blocks the next run's checkout too. Hand the tree back through
# the image, which can, before each removal. A no-op when the tree or the
# image is not there yet, which is the first run.
RECLAIM='if [ -d ~/gate-work ]; then
  if ! docker run --rm --user 0 -v "$HOME/gate-work:/work" mv-gate:local \
    chown -R 0:0 /work >/dev/null 2>&1; then
    echo "==> warning: could not reclaim ~/gate-work through the image -- rm -rf may leave root-owned files behind" >&2
  fi
fi'

# A checkout that git clone reports as clean can still be missing tracked
# files -- #809's other half, where the second run's rm -rf landed mid
# checkout and the next clone inherited whatever the OS had not yet
# deleted. status --porcelain would not catch that on its own (a missing
# tracked file with nothing re-added just looks clean); ls-files --deleted
# is what actually sees it.
CHECKOUT_AND_BUILD='set -eu
rm -rf ~/gate-work
git clone -q --branch gate-run ~/gate-repo.git ~/gate-work
cd ~/gate-work
dirty=$(git status --porcelain)
deleted=$(git ls-files --deleted)
if [ -n "$dirty" ] || [ -n "$deleted" ]; then
  echo "checkout on $(hostname) is incomplete -- refusing to build:" >&2
  [ -n "$dirty" ] && printf "%s\n" "$dirty" >&2
  [ -n "$deleted" ] && printf "%s\n" "$deleted" >&2
  exit 1
fi
docker build -q -f live-check.Dockerfile -t mv-gate:local . >/dev/null'

echo "==> checking out and building the image (cached after the first run)"
ssh "$HOST" "$RECLAIM
$CHECKOUT_AND_BUILD"
if [ -n "$ENGINE_TGZ" ]; then
  echo "==> shipping the local theme-pack tarballs ($ENGINE_TGZ)"
  for tgz in $ENGINE_TGZ; do
    scp -q "$ENGINE_PACK_DIR/$tgz" "$HOST:gate-work/$tgz"
  done
fi

echo "==> running the gate (35-50 minutes unsharded; about 36 divided by the shard count plus the standalone scripts, sharded)"
# --user 0 then dropping to ci-gate inside is deliberate, and is what the
# GitLab job worked out: under rootless Docker this account maps to container
# root, so it owns the bind mount, while the gate itself must not run as root
# -- mikroview ships USER 1000:1000, and one of the defects this gate
# exists to catch was a recovery key reaching the log through a TTY check that
# a Docker pty satisfies. See docs/decisions/gitlab-ci-root-in-container-test-failure.md.
set +e
ssh "$HOST" "set -eu
  cd ~/gate-work
  set +e
  docker run --rm --name mv-gate-run --user 0 --shm-size=1g -v \"\$HOME/gate-work:/work\" -w /work mv-gate:local bash -c '
    set -e
    useradd -m -u 10001 ci-gate
    chown -R ci-gate:ci-gate /work
    su ci-gate -c \"cd /work/frontend && HOME=/home/ci-gate npm ci $ENGINE_INSTALL\"
    su ci-gate -c \"cd /work && HOME=/home/ci-gate MV_BROWSER=$BROWSER $LEG_ENV make $GATE_TARGET\"
  '
  gate_rc=\$?
  set -e
  # Tidy the daemon after every run, pass or fail, before the ssh session
  # closes, so the reclaimed-space lines land in this same gate-run.log.
  # Dangling images only (docker image prune -f, no -a) -- the tagged
  # mv-gate:local this run used or rebuilt stays. The build cache only
  # ever speeds up a *rebuild*: CHECKOUT_AND_BUILD above already skips
  # the build whenever the image exists, and a Dockerfile change forces
  # most layers to rebuild regardless of what the cache held, so a full
  # docker builder prune -af here costs nothing a manual run will miss.
  echo '==> tidy: pruning docker cache (best-effort; a failure here does not affect the gate result)'
  docker image prune -f 2>&1 | tail -n1 | sed 's/^/==> tidy: /' || true
  docker builder prune -af 2>&1 | tail -n1 | sed 's/^/==> tidy: /' || true
  exit \$gate_rc" 2>&1 | tee gate-run.log
gate_status=${PIPESTATUS[0]}
set -e

# See gate-summary.sh (#661, #1337) for why this count matters and what
# it means for it to come out equal.
mv_gate_summary gate-run.log

if [ "$KEEP" -eq 1 ]; then
  echo "==> leaving ~/gate-work on $HOST (--keep)"
else
  echo "==> cleaning up the work tree on $HOST"
  ssh "$HOST" "$RECLAIM
rm -rf ~/gate-work"
fi
echo "==> log saved to gate-run.log"

exit "$gate_status"
