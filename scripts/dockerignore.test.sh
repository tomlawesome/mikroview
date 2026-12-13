#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# .gitignore keeps a recorded upgrade fixture (.upgrade-fixtures/,
# password and token hashes plus a TLS key -- see docs/upgrades.md) out
# of the history. The Dockerfile's `COPY . .` reads the checkout, not
# the history, so the same directory has to be named in .dockerignore
# too or `make container` on a machine that ran
# scripts/fetch-upgrade-fixtures.sh ships it into the build context and
# the daemon's layer cache. This checks the two files agree on every
# path that must never leave the machine. Same reasoning as
# check-release-surfaces.test.sh: a rule said in one place drifts.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fails=0

# Paths that hold secret-shaped material and are gitignored for that
# reason. Add here whenever .gitignore gains another such entry.
# shellcheck disable=SC2043 # one path today; the comment above says more are added
for path in .upgrade-fixtures; do
  ok=false
  grep -qxE "/?${path}/?" "$ROOT/.gitignore" && ok=true
  check_true "$ok" ".gitignore names $path"
  ok=false
  grep -qxE "/?${path}/?" "$ROOT/.dockerignore" && ok=true
  check_true "$ok" ".dockerignore names $path"
done

if [ "$fails" -gt 0 ]; then
  echo "dockerignore.test.sh: $fails failure(s)" >&2
  exit 1
fi
echo "dockerignore.test.sh: all passed"
