#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Commits regenerated THIRD-PARTY-NOTICES.md files onto Renovate's branches
# (#1408). This is the "publish trusted" half of a build-untrusted,
# publish-trusted split: renovate:notices builds each file from the branch's
# own dependencies, with no token; this runs where the bot token is visible,
# so it runs only git and shell -- no package manager, no interpreter for
# repository code -- and treats everything in the artifact as hostile.
#
#   RENOVATE_REMOTE=<url or path> RENOVATE_GIT_AUTHOR='Name <email>' \
#     scripts/ci/renovate-notices-commit.sh
#
# Environment:
#   RENOVATE_REMOTE      repository to read and push to; the caller supplies
#                        credentials (git config from the environment), never
#                        a URL that embeds them
#   RENOVATE_GIT_AUTHOR  commit author and committer, "Name <email>"
#   NOTICES_DIR          the artifact directory (default: notices)
#
# What it trusts: only the branch list, read from the remote here. For each
# renovate/ branch it finds, it looks in NOTICES_DIR/<branch, / as __>/ for
#   THIRD-PARTY-NOTICES.md   the file to commit
#   TIP                      the branch tip the file was built from
# and commits the file only when all of these hold:
#   - the branch name is renovate/ plus ordinary path characters;
#   - the directory and both files are regular, not symlinks, and the notices
#     file is non-empty and under MAX_BYTES;
#   - TIP still equals the branch tip (otherwise the branch moved and the
#     artifact is stale: skipped, not an error);
#   - the file differs from the one on the branch.
# The commit is built with git plumbing in a scratch repository: no checkout,
# no hooks, no working tree. Its tree differs from the tip's in exactly one
# path, which is checked before the push. The push is a plain fast-forward.
#
# Exit 0: nothing refused (skips for a missing or stale artifact are not
# refusals). Exit 1: a guard refused a branch or a push failed.
set -euo pipefail

FILE_PATH="THIRD-PARTY-NOTICES.md"
PREFIX="renovate/"
MAX_BYTES=5242880
MESSAGE=$'deps: regenerate THIRD-PARTY-NOTICES.md\n\nRefs #1408'

fail() { printf 'renovate-notices-commit: %s\n' "$1" >&2; exit 1; }
note() { printf 'renovate-notices-commit: %s\n' "$1"; }

remote="${RENOVATE_REMOTE:-}"
author="${RENOVATE_GIT_AUTHOR:-}"
notices_dir="${NOTICES_DIR:-notices}"
[ -n "$remote" ] || fail "RENOVATE_REMOTE is not set"
[[ "$author" =~ ^([^\<\>]+[^\<\>\ ])\ \<([^\<\>]+)\>$ ]] ||
  fail "RENOVATE_GIT_AUTHOR must look like: Name <email>"
author_name="${BASH_REMATCH[1]}"
author_email="${BASH_REMATCH[2]}"

if [ ! -d "$notices_dir" ] || [ -L "$notices_dir" ]; then
  note "no artifact directory '$notices_dir'; nothing to do"
  exit 0
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
git init --quiet --bare "$scratch/repo"
export GIT_DIR="$scratch/repo"
export GIT_INDEX_FILE="$scratch/index"
export GIT_AUTHOR_NAME="$author_name" GIT_AUTHOR_EMAIL="$author_email"
export GIT_COMMITTER_NAME="$author_name" GIT_COMMITTER_EMAIL="$author_email"

refused=0
refuse() { printf 'renovate-notices-commit: REFUSED %s: %s\n' "$1" "$2" >&2; refused=1; }

# The branch list comes from the remote. Keep exact refs under the prefix:
# ls-remote matches patterns by suffix.
branches="$(git ls-remote --heads "$remote" "refs/heads/${PREFIX}*" |
  awk -v p="refs/heads/$PREFIX" 'index($2, p) == 1 { print substr($2, 12) }')"

# Builds the one-file commit on the tip and pushes it. Returns non-zero, with
# the reason on stderr, on any failure.
publish() {
  local branch="$1" tip="$2" blob="$3" tree commit changed
  rm -f "$GIT_INDEX_FILE"
  git read-tree "$tip" || return 1
  git update-index --add --cacheinfo "100644,$blob,$FILE_PATH" || return 1
  tree="$(git write-tree)" || return 1
  commit="$(git commit-tree "$tree" -p "$tip" -m "$MESSAGE")" || return 1
  changed="$(git diff-tree --no-commit-id --name-only -r "$tip" "$commit")" || return 1
  if [ "$changed" != "$FILE_PATH" ]; then
    printf 'commit would change more than %s: %s\n' "$FILE_PATH" "$changed" >&2
    return 1
  fi
  git push --quiet "$remote" "$commit:refs/heads/$branch" || return 1
  note "$branch: committed $FILE_PATH as $commit"
}

while IFS= read -r branch; do
  [ -n "$branch" ] || continue

  # Branch name: renovate/ plus ordinary path characters, nothing else.
  if [[ "$branch" != "$PREFIX"* ]] ||
    [[ ! "$branch" =~ ^[A-Za-z0-9._/+-]+$ ]] ||
    [[ "$branch" == *..* || "$branch" == *//* || "$branch" == */ || "$branch" == *.lock ]]; then
    refuse "$branch" "not a plain ${PREFIX} branch name"
    continue
  fi

  key="${branch//\//__}"
  dir="$notices_dir/$key"
  file="$dir/$FILE_PATH"
  tipfile="$dir/TIP"
  if [ ! -e "$dir" ] && [ ! -L "$dir" ]; then
    note "$branch: no artifact (no frontend dependency change); skipped"
    continue
  fi
  if [ -L "$dir" ] || [ ! -d "$dir" ]; then
    refuse "$branch" "artifact directory is not a regular directory"
    continue
  fi
  if [ -L "$file" ] || [ ! -f "$file" ]; then
    refuse "$branch" "$FILE_PATH is not a regular file"
    continue
  fi
  if [ -L "$tipfile" ] || [ ! -f "$tipfile" ]; then
    note "$branch: no TIP record; skipped"
    continue
  fi
  size="$(wc -c <"$file")"
  if [ "$size" -eq 0 ] || [ "$size" -gt "$MAX_BYTES" ]; then
    refuse "$branch" "$FILE_PATH is $size bytes (must be 1..$MAX_BYTES)"
    continue
  fi

  recorded="$(head -c 64 "$tipfile" | head -n 1)" || true
  tip="$({ git ls-remote --heads "$remote" "refs/heads/$branch" || true; } |
    awk -v r="refs/heads/$branch" '$2 == r { print $1 }')"
  if [[ ! "$tip" =~ ^[0-9a-f]{40}$ ]]; then
    note "$branch: gone from the remote; skipped"
    continue
  fi
  if [ "$recorded" != "$tip" ]; then
    note "$branch: moved since the artifact was built ($recorded vs $tip); skipped"
    continue
  fi

  git fetch --quiet "$remote" "refs/heads/$branch" ||
    { refuse "$branch" "fetch failed"; continue; }
  [ "$(git rev-parse FETCH_HEAD)" = "$tip" ] ||
    { note "$branch: moved during fetch; skipped"; continue; }

  blob="$(git hash-object -w --no-filters -- "$file")" ||
    { refuse "$branch" "could not hash $FILE_PATH"; continue; }
  current="$(git rev-parse --verify --quiet "$tip:$FILE_PATH" || true)"
  if [ "$blob" = "$current" ]; then
    note "$branch: $FILE_PATH already up to date"
    continue
  fi

  # A failure in any step refuses this branch and moves on to the next.
  # (Not set -e: a function in an `if` runs with it off, so each step is
  # checked.)
  if ! publish "$branch" "$tip" "$blob" "$file"; then
    refuse "$branch" "could not build or push the commit"
  fi
done <<<"$branches"

exit "$refused"
