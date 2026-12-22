#!/usr/bin/env bash
# shellcheck disable=SC2154  # rc and out are set by run() in lib/test-lib.sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/check-mr-reverts.sh (#1771) against real scratch git
# repositories. Every commit carries an explicit author and committer date,
# so the 30-day rule is measured from the merge base's own date and never
# from today. Plain bash and busybox tools only.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib/test-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"
export CHECK_EQ_NOUN="exit"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/check-mr-reverts.sh"
TMP="$(mktemp -d)"
trap cleanup EXIT

fail=0

# Scratch repos must not inherit the host's global git settings (commit hooks).
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

# Dates. BASE is the date of the commit the branch is cut from (the merge
# base). D29 and D31 sit 29 and 31 days before it; D90 is far outside.
BASE="2020-06-30T12:00:00Z"
D29="2020-06-01T12:00:00Z"
D31="2020-05-30T12:00:00Z"
D90="2020-04-01T12:00:00Z"
D5="2020-06-25T12:00:00Z"
AFTER="2020-07-05T12:00:00Z"

REPO=""

mk() { # mk <name>: fresh scratch repo on branch main, example.invalid identity
  REPO="$TMP/$1"
  new_repo "$REPO"
  git -C "$REPO" symbolic-ref HEAD refs/heads/main
  git -C "$REPO" config user.email test@example.invalid
  git -C "$REPO" config user.name test
  git -C "$REPO" config commit.gpgsign false
}

g() { git -C "$REPO" "$@"; }

put() { # put <path> <content>
  mkdir -p "$(dirname "$REPO/$1")"
  printf '%s\n' "$2" >"$REPO/$1"
}

ci() { # ci <date> <message>: commit everything at that date
  g add -A
  GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" g commit -q --allow-empty -m "$2"
}

merge_at() { # merge_at <date> <ref>
  GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" g merge -q --no-edit "$2"
}

# check <want-exit> <label> [target]: run the guard in $REPO, set $rc and $out
check() {
  local want="$1" label="$2" target="${3:-main}"
  run bash -c 'cd "$1" && exec bash "$2" "$3"' _ "$REPO" "$SCRIPT" "$target"
  check_eq "$rc" "$want" "$label"
}

named() { # named <path> <label>: the output has a line naming the path
  local n
  n="$(printf '%s\n' "$out" | grep -cF -- "$1" || true)"
  if [ "$n" -ge 1 ]; then check_eq yes yes "$2"; else check_eq no yes "$2"; fi
}

not_named() { # not_named <path> <label>
  local n
  n="$(printf '%s\n' "$out" | grep -cF -- "$1" || true)"
  if [ "$n" -eq 0 ]; then check_eq yes yes "$2"; else check_eq no yes "$2"; fi
}

check_declare_line() { # check_declare_line <label>: exactly one line, and it is last
  local n last
  n="$(printf '%s\n' "$out" | grep -cF 'Reverts-file:' || true)"
  last="$(printf '%s\n' "$out" | tail -n 1)"
  case "$last" in
    *Reverts-file:*) last=yes ;;
    *) last=no ;;
  esac
  check_eq "$n/$last" "1/yes" "$1"
}

# A repo whose main has VERSION and three files with a history v1 -> v2 -> v3,
# the last commit at BASE. Branch "feature" is cut from main's tip.
history3() { # history3 <name>
  mk "$1"
  put VERSION 0.8.0
  put a.txt "a v1"
  put b.txt "b v1"
  put dir/c.txt "c v1"
  ci "$D90" "seed"
  put a.txt "a v2"
  put b.txt "b v2"
  put dir/c.txt "c v2"
  ci "$D90" "second"
  put a.txt "a v3"
  put b.txt "b v3"
  put dir/c.txt "c v3"
  ci "$BASE" "third"
  g checkout -q -b feature
}

echo "# the script exists"
if [ -f "$SCRIPT" ]; then check_eq yes yes "scripts/check-mr-reverts.sh exists"; else check_eq no yes "scripts/check-mr-reverts.sh exists"; fi

echo "# a branch only behind its target passes"
mk behind
put VERSION 0.8.0
put a.txt "a v1"
put gone.txt "added recently, deleted on main"
ci "$D5" "seed"
g checkout -q -b feature
g checkout -q main
put a.txt "a v2"
put VERSION 0.9.0
put new.txt "new on main"
rm -f "$REPO/gone.txt"
ci "$AFTER" "main moves on"
g checkout -q feature
check 0 "feature with zero commits, behind main: passes"
g checkout -q -b feature2
put own.txt "feature work"
ci "$AFTER" "branch work"
check 0 "feature with its own commit, behind main: passes (main's side is kept)"

echo "# the theme-branch case: merge the target, then restore an old tree"
mk theme
put VERSION 0.8.0
put a.txt "a v1"
put b.txt "b v1"
put dir/c.txt "c v1"
ci "$D90" "old tree"
g checkout -q -b feature
put f.txt "feature file"
ci "$D90" "branch work"
g checkout -q main
put VERSION 0.9.0
put a.txt "a v2"
put b.txt "b v2"
put dir/c.txt "c v2"
ci "$BASE" "main moves on"
g checkout -q feature
merge_at "$BASE" main
check 0 "merged the target, nothing else: passes"
put VERSION 0.8.0
put a.txt "a v1"
put b.txt "b v1"
put dir/c.txt "c v1"
ci "$AFTER" "snapshot of the old tree"
check 1 "merge then one commit restoring the old tree: fails"
named a.txt "names a.txt"
named b.txt "names b.txt"
named dir/c.txt "names dir/c.txt"
named VERSION "names VERSION"
check_declare_line "one last line says how to declare"

echo "# VERSION is compared as numbers"
ver() { # ver <old> <new> <want> <label> [declare]
  mk ver
  put VERSION "$1"
  put a.txt "a"
  ci "$BASE" "seed"
  g checkout -q -b feature
  put VERSION "$2"
  if [ -n "${5:-}" ]; then ci "$AFTER" "bump

Reverts-file: VERSION"; else ci "$AFTER" "bump"; fi
  check "$3" "$4"
}
ver 0.9.0 0.10.0 0 "VERSION 0.9.0 -> 0.10.0 passes"
ver 0.9.0 0.9.1 0 "VERSION 0.9.0 -> 0.9.1 passes"
ver 0.9.0 0.9.0 0 "VERSION unchanged passes"
ver 0.10.0 0.9.0 1 "VERSION 0.10.0 -> 0.9.0 fails"
named VERSION "VERSION failure names VERSION"
ver 0.8.0 0.7.1 1 "VERSION 0.8.0 -> 0.7.1 fails"
ver 0.10.0 0.9.0 1 "VERSION 0.10.0 -> 0.9.0 still fails when declared" declare
named VERSION "declared VERSION failure still names VERSION"

echo "# a file edited to new content passes; old states fail"
history3 edits
put a.txt "a v4"
ci "$AFTER" "edit"
check 0 "edited to brand new content: passes"
put b.txt "b v3 and more"
put c-new.txt "added"
ci "$AFTER" "another edit and an addition"
check 0 "another edit and a new file: passes"

history3 twoback
put a.txt "a v1"
ci "$AFTER" "restore"
check 1 "content two edits back: fails"
named a.txt "names the file two edits back"
not_named b.txt "does not name an untouched file"

history3 oneback
put b.txt "b v2"
ci "$AFTER" "restore"
check 1 "content one edit back: fails"
named b.txt "names the file one edit back"

history3 notbytes
printf 'a v1' >"$REPO/a.txt"
ci "$AFTER" "old text without the final newline"
check 0 "old text differing by a trailing newline is not byte for byte: passes"

history3 midway
put a.txt "a v1"
ci "$AFTER" "step back"
put a.txt "a v4"
ci "$AFTER" "then new content"
check 0 "intermediate commit reverts, HEAD is new content: passes"

history3 roundtrip
put a.txt "a v1"
ci "$AFTER" "step back"
put a.txt "a v3"
ci "$AFTER" "and return"
check 0 "HEAD equal to base again: passes"

# the file at base already equals an older version; the branch does not touch it
mk untouched
put a.txt "a v1"
ci "$D90" "v1"
put a.txt "a v2"
ci "$D90" "v2"
put a.txt "a v1"
ci "$BASE" "already reverted on the target"
g checkout -q -b feature
put other.txt "other"
ci "$AFTER" "unrelated"
check 0 "a file the branch left alone passes even if it equals an old version"

echo "# deletions and the 30 day window"
del() { # del <added-date> <want> <label> [declare-line]
  mk del
  put keep.txt "keep"
  ci "$D90" "seed"
  put target.txt "target"
  ci "$1" "add target"
  put keep.txt "keep 2"
  ci "$BASE" "base"
  g checkout -q -b feature
  g rm -q target.txt
  if [ -n "${4:-}" ]; then ci "$AFTER" "delete

$4"; else ci "$AFTER" "delete"; fi
  check "$2" "$3"
}
del "$D90" 0 "deleting a file added long before the window: passes"
del "$D31" 0 "deleting a file added 31 days before base: passes"
del "$D29" 1 "deleting a file added 29 days before base: fails"
named target.txt "names the recently added file"
del "$BASE" 1 "deleting a file added in the base commit itself: fails"
del "$D29" 0 "a declared recent deletion passes" "Reverts-file: target.txt"
del "$D90" 0 "a declared old deletion passes" "Reverts-file: target.txt"

echo "# the window is measured from base, not from today"
mk window
put keep.txt "keep"
ci "2001-01-01T12:00:00Z" "seed"
put target.txt "target"
ci "2001-01-10T12:00:00Z" "add target"
put keep.txt "keep 2"
ci "2001-02-01T12:00:00Z" "base"
g checkout -q -b feature
g rm -q target.txt
ci "2020-01-01T12:00:00Z" "delete years later"
check 1 "added 22 days before base, deleted years later: fails"

echo "# declarations"
mk decl
put a.txt "a v1"
put b.txt "b v1"
ci "$D90" "v1"
put a.txt "a v2"
put b.txt "b v2"
ci "$BASE" "v2"
g checkout -q -b feature
put a.txt "a v1"
put b.txt "b v1"
ci "$AFTER" "revert both"
check 1 "two reverted files, nothing declared: fails"
named a.txt "names a.txt"
named b.txt "names b.txt"
g commit -q --amend --allow-empty -m "revert both

Reverts-file: a.txt"
check 1 "declaring a.txt does not excuse b.txt: fails"
named b.txt "still names b.txt"
not_named a.txt "does not name the declared a.txt"
check_declare_line "the declare line is still given"
g commit -q --amend --allow-empty -m "revert both

Some explanation.
Reverts-file: a.txt
More explanation.
Reverts-file: b.txt"
check 0 "both declared among other text: passes"

g reset -q --hard main
put a.txt "a v1"
ci "$AFTER" "revert a

Reverts-file: a.txt"
put b.txt "b v1"
ci "$AFTER" "revert b"
check 1 "a declaration in one commit does not cover another file: fails"
named b.txt "names b.txt"
g reset -q --hard main
put a.txt "a v1"
ci "$AFTER" "revert a"
put b.txt "b v1"
ci "$AFTER" "revert b

Reverts-file: a.txt
Reverts-file: b.txt"
check 0 "a declaration in the last of several commits covers a file reverted in an earlier one"
g reset -q --hard main
put a.txt "a v1"
ci "$AFTER" "revert a

Reverts-file: a.txt"
put b.txt "b v1"
put b.txt "b v1"
ci "$AFTER" "revert b

Reverts-file: b.txt"
check 0 "declarations in different commits of the branch both count"

# a declaration made before base (in the target's history) is not the branch's
mk declold
put a.txt "a v1"
ci "$D90" "v1"
put a.txt "a v2"
ci "$BASE" "target commit

Reverts-file: a.txt"
g checkout -q -b feature
put a.txt "a v1"
ci "$AFTER" "revert"
check 1 "a declaration at or before base does not count"

echo "# directory declarations"
mk dirdecl
for p in docs/a.md docs/sub/b.md docs-old/c.md docs2/d.md; do put "$p" "v1"; done
ci "$D90" "v1"
for p in docs/a.md docs/sub/b.md docs-old/c.md docs2/d.md; do put "$p" "v2"; done
ci "$BASE" "v2"
g checkout -q -b feature
for p in docs/a.md docs/sub/b.md docs-old/c.md docs2/d.md; do put "$p" "v1"; done
ci "$AFTER" "revert

Reverts-file: docs/"
check 1 "docs/ covers docs/ but not docs-old/ or docs2/: fails"
named docs-old/c.md "names docs-old/c.md"
named docs2/d.md "names docs2/d.md"
not_named docs/a.md "does not name docs/a.md"
not_named docs/sub/b.md "does not name docs/sub/b.md"
g reset -q --hard main
for p in docs/a.md docs/sub/b.md; do put "$p" "v1"; done
ci "$AFTER" "revert

Reverts-file: docs/"
check 0 "everything reverted sits below the declared directory: passes"
g reset -q --hard main
for p in docs/a.md docs/sub/b.md; do put "$p" "v1"; done
ci "$AFTER" "revert

Reverts-file: docs"
check 1 "a declaration without the trailing slash is a file path, not a directory: fails"

mk dirdel
put tree/x.txt "x"
put tree/deep/y.txt "y"
put treehouse/z.txt "z"
put keep.txt "keep"
ci "$D5" "recent files"
put keep.txt "keep 2"
ci "$BASE" "base"
g checkout -q -b feature
g rm -q -r tree treehouse
ci "$AFTER" "delete

Reverts-file: tree/"
check 1 "deleting recent files: tree/ covers tree/ only, treehouse/z.txt fails"
named treehouse/z.txt "names treehouse/z.txt"
not_named tree/x.txt "does not name tree/x.txt"
not_named tree/deep/y.txt "does not name tree/deep/y.txt"
g reset -q --hard main
g rm -q -r tree
ci "$AFTER" "delete

Reverts-file: tree/"
check 0 "recent deletion wholly below a declared directory: passes"

echo "# several offenders at once, with different reasons"
mk mixed
put VERSION 0.9.0
put a.txt "a v1"
ci "$D90" "v1"
put a.txt "a v2"
ci "$D90" "v2"
put recent.txt "recent"
put recent2.txt "recent too"
ci "$D5" "recent files"
put keep.txt "k"
ci "$BASE" "base"
g checkout -q -b feature
put VERSION 0.8.0
put a.txt "a v1"
g rm -q recent.txt recent2.txt
ci "$AFTER" "everything wrong"
check 1 "version drop, old content and two recent deletions: fails"
named VERSION "names VERSION"
named a.txt "names a.txt"
named recent.txt "names recent.txt"
named recent2.txt "names recent2.txt"
check_declare_line "one declare line at the end"
not_named keep.txt "does not name keep.txt"

echo "# moves"
mk move
put old/name.txt "contents that stay put"
put keep.txt "k"
ci "$D5" "recent file"
put keep.txt "k2"
ci "$BASE" "base"
g checkout -q -b feature
mkdir -p "$REPO/new"
g mv old/name.txt new/name.txt
ci "$AFTER" "pure move"
check 0 "a pure move of a recent file: passes"
g reset -q --hard main
mkdir -p "$REPO/new"
g mv old/name.txt new/name.txt
put new/name.txt "contents that changed"
ci "$AFTER" "move and edit"
check 1 "a move that also changes content counts as a deletion of the recent file: fails"
named old/name.txt "names the old path"

echo "# paths with spaces"
mk spaces
put "my dir/my file.txt" "v1"
put "plain.txt" "v1"
ci "$D90" "v1"
put "my dir/my file.txt" "v2"
put "plain.txt" "v2"
put "my dir/recent file.txt" "recent"
ci "$D5" "v2 and a recent file"
put "plain.txt" "v3"
ci "$BASE" "base"
g checkout -q -b feature
put "my dir/my file.txt" "v1"
ci "$AFTER" "revert"
check 1 "reverting a file with spaces in its path: fails"
named "my dir/my file.txt" "names the whole path with spaces"
g commit -q --amend --allow-empty -m "revert

Reverts-file: my dir/my file.txt"
check 0 "declaring a path with spaces: passes"
g reset -q --hard main
g rm -q "my dir/recent file.txt"
ci "$AFTER" "delete"
check 1 "deleting a recent file with spaces in its path: fails"
named "my dir/recent file.txt" "names the recent file with spaces"
g commit -q --amend --allow-empty -m "delete

Reverts-file: my dir/"
check 0 "a directory with a space declared: passes"

echo "# exit 2: could not check"
history3 unknown
put a.txt "a v1"
ci "$AFTER" "revert"
check 2 "unknown target ref" no-such-ref
check 1 "the same branch against a real target: fails" main

mk unrelated
put a.txt "a"
ci "$D90" "first root"
g checkout -q --orphan other
g rm -q -rf .
put z.txt "z"
ci "$BASE" "second root"
check 2 "no merge base (unrelated histories)" main

echo "# shallow clone is never read as a pass"
history3 shallowsrc
put a.txt "a v1"
ci "$AFTER" "revert"
SRC="$REPO"
SHALLOW="$TMP/shallow"
git clone -q --depth 1 --no-single-branch "file://$SRC" "$SHALLOW"
git -C "$SHALLOW" config user.email test@example.invalid
git -C "$SHALLOW" config user.name test
git -C "$SHALLOW" checkout -q feature
check_eq "$(git -C "$SHALLOW" rev-parse --is-shallow-repository)" true "scratch clone really is shallow"
REPO="$SHALLOW"
check 2 "shallow clone" origin/main

exit "$fail"
