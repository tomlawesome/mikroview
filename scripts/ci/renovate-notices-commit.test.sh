#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Runs scripts/ci/renovate-notices-commit.sh against a scratch bare
# repository with fake artifacts (#1408): it must commit only
# THIRD-PARTY-NOTICES.md, as the bot, to renovate/ branches, and refuse a
# symlink, a non-regular file, a stale artifact and a branch outside
# renovate/. Nothing leaves the temporary directory.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/renovate-notices-commit.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=seed GIT_AUTHOR_EMAIL=seed@example.invalid
export GIT_COMMITTER_NAME=seed GIT_COMMITTER_EMAIL=seed@example.invalid
BOT='mikroview-bot <mikroview-bot@noreply.example.invalid>'

fail=0
ok() { echo "ok - $1"; }
bad() { echo "FAIL - $1"; fail=1; }
check() { if [ "$1" = "$2" ]; then ok "$3"; else bad "$3: expected [$2] got [$1]"; fi; }

# Remote with dev plus three branches, each with a notices file, a lockfile
# and an unrelated source file the script must never touch.
REMOTE="$TMP/remote.git"
git init --quiet --bare -b dev "$REMOTE"
SEED="$TMP/seed"
git init --quiet -b dev "$SEED"
(
  cd "$SEED"
  printf 'old notices\n' >THIRD-PARTY-NOTICES.md
  printf 'lock v1\n' >lock.json
  printf 'src\n' >main.txt
  git add . && git commit --quiet -m base
  for b in renovate/npm-a renovate/npm-b renovate/npm-c renovate/other-branch evil/branch; do
    git branch "$b"
  done
  git push --quiet "$REMOTE" --all
)
tip() { git --git-dir="$REMOTE" rev-parse "refs/heads/$1"; }
blob() { git --git-dir="$REMOTE" show "refs/heads/$1:$2"; }

# The artifact: one directory per branch, key = branch with / as __.
mk() { # branch content
  local k="${1//\//__}"
  mkdir -p "$ART/$k"
  printf '%s' "$2" >"$ART/$k/THIRD-PARTY-NOTICES.md"
  tip "$1" >"$ART/$k/TIP"
}
run() {
  (cd "$TMP" && NOTICES_DIR="$ART" RENOVATE_REMOTE="$REMOTE" RENOVATE_GIT_AUTHOR="$BOT" bash "$SCRIPT")
}

ART="$TMP/art"
mkdir -p "$ART"
mk renovate/npm-a $'new notices A\n'
mk renovate/npm-b $'old notices\n' # same as the branch: nothing to commit
mk evil/branch $'evil\n'           # outside renovate/: never read
mk renovate/other-branch $'new notices other\n'
before_a="$(tip renovate/npm-a)"
before_evil="$(tip evil/branch)"
before_dev="$(tip dev)"

set +e
out="$(run 2>&1)"
rc=$?
set -e
printf '%s\n' "$out" | while IFS= read -r l; do echo "    | $l"; done
check "$rc" 0 "clean run exits 0"

check "$(blob renovate/npm-a THIRD-PARTY-NOTICES.md)" "new notices A" "npm-a: notices file replaced"
check "$(blob renovate/npm-a lock.json)" "lock v1" "npm-a: lockfile untouched"
check "$(blob renovate/npm-a main.txt)" "src" "npm-a: other source untouched"
check "$(git --git-dir="$REMOTE" diff-tree --no-commit-id --name-only -r "$before_a" "$(tip renovate/npm-a)")" "THIRD-PARTY-NOTICES.md" "npm-a: the commit changes only the notices file"
check "$(git --git-dir="$REMOTE" rev-parse "refs/heads/renovate/npm-a^")" "$before_a" "npm-a: one commit on top of the old tip"
check "$(git --git-dir="$REMOTE" log -1 --format='%an <%ae>|%cn <%ce>' renovate/npm-a)" "$BOT|$BOT" "npm-a: authored and committed by the bot"
check "$(git --git-dir="$REMOTE" log -1 --format=%B renovate/npm-a | sed '/^$/d')" $'deps: regenerate THIRD-PARTY-NOTICES.md\nRefs #1408' "npm-a: fixed message"
check "$(blob renovate/other-branch THIRD-PARTY-NOTICES.md)" "new notices other" "other-branch under renovate/ is committed"
check "$(tip evil/branch)" "$before_evil" "evil/branch (outside renovate/) untouched"
check "$(tip dev)" "$before_dev" "dev untouched"
check "$(tip renovate/npm-b)" "$before_a" "npm-b with an identical file gets no commit"

# Symlink as the notices file: refused, exit 1, branch untouched. The target
# is a real file, so a naive cp or hash-object would follow it.
printf 'secret target\n' >"$TMP/target.txt"
rm -rf "$ART"; mkdir -p "$ART"
mk renovate/npm-a $'x\n'
rm -f "$ART/renovate__npm-a/THIRD-PARTY-NOTICES.md"
ln -s "$TMP/target.txt" "$ART/renovate__npm-a/THIRD-PARTY-NOTICES.md"
before_a="$(tip renovate/npm-a)"
set +e; out="$(run 2>&1)"; rc=$?; set -e
check "$rc" 1 "symlinked notices file: exit 1"
check "$(tip renovate/npm-a)" "$before_a" "symlinked notices file: branch untouched"
case "$out" in *"not a regular file"*) ok "symlinked notices file: refusal names the cause" ;; *) bad "refusal message missing: $out" ;; esac

# Symlinked directory.
rm -rf "$ART"; mkdir -p "$ART/real"
printf 'dir link\n' >"$ART/real/THIRD-PARTY-NOTICES.md"; tip renovate/npm-a >"$ART/real/TIP"
ln -s real "$ART/renovate__npm-a"
set +e; out="$(run 2>&1)"; rc=$?; set -e
check "$rc" 1 "symlinked artifact directory: exit 1"
check "$(tip renovate/npm-a)" "$before_a" "symlinked artifact directory: branch untouched"

# Not a regular file: a directory named like the file.
rm -rf "$ART"; mkdir -p "$ART/renovate__npm-a/THIRD-PARTY-NOTICES.md"
tip renovate/npm-a >"$ART/renovate__npm-a/TIP"
set +e; run >/dev/null 2>&1; rc=$?; set -e
check "$rc" 1 "directory in place of the file: exit 1"

# Empty file.
rm -rf "$ART"; mk renovate/npm-a ""
set +e; run >/dev/null 2>&1; rc=$?; set -e
check "$rc" 1 "empty notices file: exit 1"
check "$(tip renovate/npm-a)" "$before_a" "empty notices file: branch untouched"

# Stale artifact: the branch moved after the artifact was built. Skipped.
rm -rf "$ART"; mk renovate/npm-a $'stale\n'
(
  cd "$SEED"
  git fetch --quiet "$REMOTE" renovate/npm-a
  git checkout --quiet -B renovate/npm-a FETCH_HEAD
  printf 'moved\n' >main.txt
  git commit --quiet -am moved
  git push --quiet "$REMOTE" renovate/npm-a
)
moved="$(tip renovate/npm-a)"
set +e; out="$(run 2>&1)"; rc=$?; set -e
check "$rc" 0 "stale artifact: exit 0"
check "$(tip renovate/npm-a)" "$moved" "stale artifact: branch untouched"
case "$out" in *"moved since"*) ok "stale artifact: reported as skipped" ;; *) bad "stale message missing: $out" ;; esac

# Artifact carrying a hostile key and a forged branch: only remote branches
# count, so a directory for evil/branch or a path-traversal name is ignored.
rm -rf "$ART"; mkdir -p "$ART/..__..__etc" "$ART/evil__branch"
printf 'x\n' >"$ART/evil__branch/THIRD-PARTY-NOTICES.md"; tip evil/branch >"$ART/evil__branch/TIP"
set +e; run >/dev/null 2>&1; rc=$?; set -e
check "$rc" 0 "forged artifact directories are ignored"
check "$(tip evil/branch)" "$before_evil" "forged evil/branch directory: branch untouched"

# A renovate/ branch whose name carries shell-significant characters is
# refused outright, artifact or not.
# shellcheck disable=SC2016  # the $( is the point: it must stay literal
ODD='refs/heads/renovate/x$(id)'
(cd "$SEED" && git push --quiet "$REMOTE" "dev:$ODD")
weird="$(git --git-dir="$REMOTE" rev-parse "$ODD")"
set +e; out="$(run 2>&1)"; rc=$?; set -e
check "$rc" 1 "odd renovate/ branch name: exit 1"
check "$(git --git-dir="$REMOTE" rev-parse "$ODD")" "$weird" "odd renovate/ branch name: untouched"
git --git-dir="$REMOTE" update-ref -d "$ODD"

# One branch's push failing must not stop the others: a hook on the remote
# rejects npm-c; npm-a (listed first) and a later branch still get theirs, and
# the exit is non-zero.
cat >"$REMOTE/hooks/pre-receive" <<'HOOK'
#!/bin/sh
while read -r old new ref; do [ "$ref" = refs/heads/renovate/npm-c ] && exit 1; done
exit 0
HOOK
chmod +x "$REMOTE/hooks/pre-receive"
rm -rf "$ART"
mk renovate/npm-a $'after failure A\n'
mk renovate/npm-c $'rejected C\n'
mk renovate/other-branch $'after failure other\n'
before_c="$(tip renovate/npm-c)"
set +e; out="$(run 2>&1)"; rc=$?; set -e
check "$rc" 1 "a failed push: exit 1 at the end"
check "$(tip renovate/npm-c)" "$before_c" "a failed push: that branch untouched"
check "$(blob renovate/npm-a THIRD-PARTY-NOTICES.md)" "after failure A" "a failed push: earlier branch still committed"
check "$(blob renovate/other-branch THIRD-PARTY-NOTICES.md)" "after failure other" "a failed push: later branch still committed"
rm -f "$REMOTE/hooks/pre-receive"

# No artifact directory at all.
rm -rf "$ART"
set +e; run >/dev/null 2>&1; rc=$?; set -e
check "$rc" 0 "missing artifact directory: exit 0"

# Bad author.
mkdir -p "$ART"
set +e; (cd "$TMP" && NOTICES_DIR="$ART" RENOVATE_REMOTE="$REMOTE" RENOVATE_GIT_AUTHOR="nobody" bash "$SCRIPT") >/dev/null 2>&1; rc=$?; set -e
check "$rc" 1 "malformed RENOVATE_GIT_AUTHOR: exit 1"

exit "$fail"
