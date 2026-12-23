#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# ai/mikroview#1794, ai/glass#23: tries a packed, unreleased Glass engine and skin in the app.
#
#   scripts/pack-check.sh quick <dir>       type check, the skin's app tests, build
#   scripts/pack-check.sh scenarios <dir>   the skin's own browser scenarios (make live-check, MV_SCENARIOS=pack)
#
# <dir> holds engine.tgz, mikroview.tgz and manifest.json, as scripts/pack-override.mjs reads them. Both modes install
# with the lock, put the packed files over the two locked packages, and end with `pack-override.mjs verify`, so a run
# never passes on the published pack. Stops at the first failing step. A bad argument exits 2 before anything runs.
#
# CI_JOB_TOKEN, when set, is written to the npm config in the home folder (the .pack_registry script in .gitlab-ci.yml
# does the same), never printed and never passed as an argument. The values below must match the variables: block of
# .gitlab-ci.yml; scripts/pack-check.test.sh fails when they differ.
set -euo pipefail

mode="${1:-}"
dir="${2:-}"
case "$mode" in
  quick | scenarios) ;;
  *) echo "usage: pack-check.sh quick|scenarios <dir>" >&2; exit 2 ;;
esac
if [ -z "$dir" ] || [ ! -d "$dir" ] || [ ! -f "$dir/manifest.json" ]; then
  echo "pack-check: <dir> must exist and hold manifest.json, engine.tgz and mikroview.tgz" >&2
  exit 2
fi
case "$dir" in /*) ;; *) dir="$PWD/$dir" ;; esac

# A lookup through the public Go proxy publishes a version for good: GOPRIVATE comes before any command that runs go.
export GOFLAGS="-mod=readonly"
export GOPRIVATE="github.com/tomlawesome/gauntlet"
export GLASS_REQUIRED="1"
if [ -z "${PACK_NPM_REGISTRY:-}" ]; then
  if [ -z "${CI_API_V4_URL:-}" ]; then
    echo "pack-check: set PACK_NPM_REGISTRY (or CI_API_V4_URL) so the lock's pack can be installed" >&2
    exit 2
  fi
  PACK_NPM_REGISTRY="${CI_API_V4_URL}/projects/102/packages/npm/"
fi
export PACK_NPM_REGISTRY

if [ -n "${CI_JOB_TOKEN:-}" ]; then
  (umask 077; printf '@glass:registry=%s\n//%s:_authToken=%s\n' "$PACK_NPM_REGISTRY" "${PACK_NPM_REGISTRY#*://}" "$CI_JOB_TOKEN" > "$HOME/.npmrc")
fi

cd "$(dirname "${BASH_SOURCE[0]}")/.."
override="scripts/pack-override.mjs"

(cd frontend && npm ci --ignore-scripts)
node "$override" install "$dir"

if [ "$mode" = quick ]; then
  (cd frontend && npm run check)
  # The skin's app tests, from the source of the commit that was packed.
  MV_SKIN_REF="$(node "$override" commit "$dir")"
  export MV_SKIN_REF
  bash scripts/skin-app-tests.sh
  (cd frontend && npm run build)
else
  echo "Skipped, as in every gate run (scripts/quarantine.txt):"
  MV_SCENARIOS=pack MV_QUARANTINE=only scripts/run-scenarios.sh --list
  log="$(mktemp "${TMPDIR:-/tmp}/pack-check.XXXXXX")"
  trap 'rm -f "$log"' EXIT
  MV_SCENARIOS=pack MV_SHARD=1/1 make live-check 2>&1 | tee "$log"
  # A run that drove nothing must not pass: the summary line has to be there and count at least one scenario.
  ran="$(sed -n 's/^SCENARIOS shard 1\/1: \([0-9][0-9]*\) run, [0-9][0-9]* failed$/\1/p' "$log" | tail -n 1)"
  if [ -z "$ran" ] || [ "$ran" -lt 1 ]; then
    echo "pack-check: the run drove no scenario" >&2
    exit 1
  fi
fi

node "$override" verify "$dir"
