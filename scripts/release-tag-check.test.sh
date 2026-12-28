#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for scripts/release-tag-check.sh (#1564): the check that runs behind
# the release button, before the `v*` tag exists. Every case is a throwaway
# bare remote and a depth-1 clone without tags, as a CI job has; nothing
# touches the network or this repository.
#
# CONTRACT the script must meet
#
#   Run as `sh scripts/release-tag-check.sh [REMOTE]` (POSIX sh: the release-cli
#   image has no bash) from the root of a checkout. REMOTE defaults to `origin`.
#   It reads the VERSION file, the checked-out commit (HEAD), and the remote's
#   own tags and `main` with `git ls-remote`; never the clone's copies.
#
#   Good: exit 0, and stdout is exactly `RELEASE_TAG=v<VERSION>` (a dotenv file).
#   Refused: exit 1. Could not read the remote: exit 2. Either way stdout is
#   empty, and stderr has a line starting `release-tag-check: ` that holds
#   the words tested below. It never writes to the remote or the clone.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib/test-lib.sh"

SCRIPT="${RELEASE_TAG_CHECK:-$HERE/release-tag-check.sh}"
TMP="$(mktemp -d)"
trap cleanup EXIT
export GIT_CONFIG_GLOBAL="$TMP/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
git config --global user.name "Test"
git config --global user.email "test@example.com"
git config --global init.defaultBranch main
git config --global maintenance.auto false
git config --global gc.auto 0
git config --global receive.autogc false

fail=0

# setup <VERSION text> [existing tag...]: a remote whose main holds two
# commits, the tags on the older one, and a clone of main's tip at $CLONE.
setup() {
  local text="$1" t
  shift
  rm -rf "$TMP/remote" "$TMP/work" "$TMP/clone"
  git init -q --bare "$TMP/remote"
  new_repo "$TMP/work"
  WORK="$TMP/work"
  git -C "$WORK" remote add origin "$TMP/remote"
  printf '0.0.1\n' >"$WORK/VERSION"
  git -C "$WORK" add VERSION
  git -C "$WORK" commit -qm old
  for t in "$@"; do git -C "$WORK" tag "$t"; done
  printf '%s' "$text" >"$WORK/VERSION"
  git -C "$WORK" add VERSION
  git -C "$WORK" commit -q --allow-empty -m new
  git -C "$WORK" push -q origin main --tags
  clone
}
clone() {
  CLONE="$TMP/clone"
  rm -rf "$CLONE"
  git clone -q --depth 1 --no-tags --branch main "file://$TMP/remote" "$CLONE"
}
refs() { git -C "$1" for-each-ref; }

run_check() { # run_check [REMOTE]; sets RC, OUT, ERR, WROTE
  local before after
  before="$(refs "$TMP/remote" 2>&1; refs "$CLONE")"
  (cd "$CLONE" && sh "$SCRIPT" "$@") >"$TMP/out" 2>"$TMP/err" </dev/null
  RC=$?
  OUT="$(cat "$TMP/out")"
  ERR="$(grep '^release-tag-check: ' "$TMP/err")"
  after="$(refs "$TMP/remote" 2>&1; refs "$CLONE")"
  WROTE=no
  [ "$before" = "$after" ] || WROTE=yes
}
passes() { # passes <label> <tag>
  check_eq "$RC" 0 "$1: exit 0"
  check_eq "$OUT" "RELEASE_TAG=$2" "$1: prints the tag and nothing else"
  check_eq "$WROTE" no "$1: changes no ref"
}
refuses() { # refuses <label> <exit> <words the message must hold>...
  local label="$1" want="$2" w
  shift 2
  check_eq "$RC" "$want" "$label: exit $want"
  check_eq "$OUT" "" "$label: prints no tag"
  for w in "$@"; do
    case "$ERR" in
      *"$w"*) echo "ok - $label: says '$w'" ;;
      *) echo "FAIL - $label: message lacks '$w': [$(cat "$TMP/err")]"; fail=1 ;;
    esac
  done
  check_eq "$WROTE" no "$label: changes no ref"
}

# ------------------------------------------------------------- the good cases
setup $'0.10.0\n' v0.8.0 v0.9.0
run_check; passes "above the newest tag (0.10.0 over v0.9.0, by number)" v0.10.0
run_check; passes "run twice before a tag exists: same answer" v0.10.0

setup '0.10.0' v0.9.0
run_check; passes "VERSION without a final newline" v0.10.0

setup $'0.10.0\n'
run_check; passes "no release tag yet" v0.10.0

setup $'0.10.0\n' v0.9.0 v0.10.0-rc.1 v0.11.0-rc.1 vnext 9.9.9 other/v0.10.0
run_check; passes "tags that are not vX.Y.Z are ignored" v0.10.0

setup $'0.10.0\n' v0.9.0
git -C "$CLONE" remote rename origin gitlab
run_check gitlab; passes "the remote can be named" v0.10.0

# A branch whose name ends in /main is not main.
setup $'0.10.0\n' v0.9.0
git -C "$WORK" push -q origin 'HEAD~1:refs/heads/a/main'
run_check; passes "a branch called a/main is not taken for main" v0.10.0

# ------------------------------------------------------------- the tag exists
setup $'0.10.0\n' v0.9.0 v0.10.0
run_check; refuses "tag exists on another commit" 1 v0.10.0 "already exists"

setup $'0.10.0\n' v0.9.0
git -C "$WORK" tag v0.10.0
git -C "$WORK" push -q origin v0.10.0
run_check; refuses "pressed again after the tag was made" 1 v0.10.0 "already exists"

setup $'0.10.0\n' v0.9.0
git -C "$WORK" tag -a -m v0.10.0 v0.10.0
git -C "$WORK" push -q origin v0.10.0
run_check; refuses "the existing tag is annotated" 1 v0.10.0 "already exists"

# -------------------------------------------------- not above the newest tag
setup $'0.9.5\n' v0.9.0 v0.10.0
run_check; refuses "below the newest tag (0.9.5 under v0.10.0, by number)" 1 v0.9.5 "newest tag" v0.10.0

setup $'0.9.5\n' v0.9.0
git -C "$WORK" tag -a -m v1.0.0 v1.0.0
git -C "$WORK" push -q origin v1.0.0
run_check; refuses "the newest tag is annotated" 1 "newest tag" v1.0.0

# ------------------------------------------------------------ not main's tip
setup $'0.10.0\n' v0.9.0
git -C "$WORK" commit -q --allow-empty -m "main moved on"
git -C "$WORK" push -q origin main
run_check; refuses "main has moved on since this pipeline" 1 "main" "tip"

setup $'0.10.0\n' v0.9.0
here="$(git -C "$WORK" rev-parse HEAD)"
git -C "$WORK" commit -q --allow-empty -m "main moved on"
git -C "$WORK" push -q origin main "$here:refs/heads/a/main"
run_check; refuses "the commit is the tip of a/main only" 1 "main" "tip"

setup $'0.10.0\n' v0.9.0
git -C "$TMP/remote" update-ref -d refs/heads/main
run_check
check_eq "$([ "$RC" != 0 ] && [ -n "$ERR" ] && echo refused)" refused "the remote has no main: refused"
check_eq "$OUT" "" "the remote has no main: prints no tag"

# --------------------------------------------------------- VERSION malformed
while IFS='|' read -r label text; do
  setup "$(printf '%b' "$text")" v0.0.9
  run_check; refuses "VERSION malformed: $label" 1 VERSION X.Y.Z
done <<'CASES'
empty|
two numbers|0.10\n
a fourth part|0.10.0.beta\n
a v in front|v0.10.0\n
a pre-release|0.10.0-rc.1\n
build data|0.10.0+1\n
a leading zero|0.010.0\n
a space inside|0.1 0.0\n
two lines|0.10.0\n0.11.0
shell characters|0.10.0;id\n
CASES

setup $'0.10.0\n' v0.9.0
rm "$CLONE/VERSION"
run_check; refuses "VERSION missing" 1 VERSION

# ------------------------------------------------------ the remote is unreadable
setup $'0.10.0\n' v0.9.0
rm -rf "$TMP/remote"
run_check; refuses "the remote cannot be read" 2 "could not"

exit "$fail"
