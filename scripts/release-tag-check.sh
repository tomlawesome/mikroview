#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# May this commit be released as v<VERSION>? Run by the release button's two
# jobs, release:version and release:gitlab (#1564), before the tag exists.
#
#   scripts/release-tag-check.sh [REMOTE]     (from the root of a checkout)
#
# REMOTE (default origin) is asked for its own tags and `main` in one read: a
# CI clone is shallow, holds no tags and may be older than the press. Only
# reads; never writes a ref.
#
# Good: exit 0, and stdout is exactly `RELEASE_TAG=v<VERSION>` (a dotenv file).
# Refused: exit 1. Remote unreadable: exit 2. Both print nothing on stdout and
# say why on stderr.
#
# POSIX sh and busybox tools only: the release-cli image has nothing more.
set -eu

stop() { # stop <exit code> <why, and what to do>
  printf 'release-tag-check: %s\n' "$2" >&2
  exit "$1"
}

remote=${1:-origin}
number='(0|[1-9][0-9]*)'

[ -r VERSION ] || stop 1 "there is no VERSION file here; it must hold the release number as X.Y.Z, on one line"
version=$(awk -v shape="^${number}[.]${number}[.]${number}\$" '
  NR == 1 && $0 ~ shape { v = $0 }
  NR > 1 { v = "" }
  END { print v }' VERSION)
[ -n "$version" ] ||
  stop 1 "VERSION must be one line, X.Y.Z, digits only and no leading zeros; correct it on dev and promote it to main, then press the button on main's new pipeline"
tag="v$version"

refs=$(git ls-remote -- "$remote" refs/heads/main 'refs/tags/v*') ||
  stop 2 "could not read the tags and main from '$remote' (git's error is above); nothing was tagged, so press release:version again, then retry release:gitlab"

if printf '%s\n' "$refs" | awk -v ref="refs/tags/$tag" '$2 == ref { found = 1 } END { exit !found }'; then
  stop 1 "tag $tag already exists, so this version is already released; do not press again. If its tag pipeline failed, re-run that pipeline; for a new release, bump VERSION and promote it to main"
fi

newest=$(printf '%s\n' "$refs" |
  awk -v shape="^refs/tags/v${number}[.]${number}[.]${number}\$" '$2 ~ shape { print substr($2, 12) }' |
  sort -t . -k 1,1n -k 2,2n -k 3,3n | tail -n 1)
if [ -n "$newest" ]; then
  highest=$(printf '%s\n%s\n' "$newest" "$version" | sort -t . -k 1,1n -k 2,2n -k 3,3n | tail -n 1)
  [ "$highest" = "$version" ] ||
    stop 1 "$tag is not above the newest tag, v$newest; bump VERSION past it and promote that to main"
fi

here=$(git rev-parse --verify HEAD) || stop 1 "could not tell which commit is checked out (git's error is above)"
tip=$(printf '%s\n' "$refs" | awk '$2 == "refs/heads/main" { print $1 }')
[ -n "$tip" ] || stop 1 "'$remote' has no main branch, so there is nothing to release"
[ "$here" = "$tip" ] ||
  stop 1 "this commit ($here) is not the tip of main ($tip); use the button on main's newest pipeline"

printf 'RELEASE_TAG=%s\n' "$tag"
