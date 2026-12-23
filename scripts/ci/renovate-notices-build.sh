#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Builds THIRD-PARTY-NOTICES.md for each open renovate/ branch (#1408, #1619).
# The body of renovate:notices, which runs dependency code in a job that sees
# every protected variable but the bot token.
#
#   scripts/ci/renovate-notices-build.sh      (from the trusted checkout, as root)
#
# Privilege separation: nothing from a branch runs as the job's own user. The
# install and the build run as BUILD_USER with an emptied environment, in a
# directory with no git metadata, in two phases:
#
#   fetch  npm ci with scripts off. The only phase that can read a credential,
#          and only the job token, for the @glass registry.
#   build  generate-notices.mjs, which runs a vite build. No credential.
#
# The one result comes back through a file descriptor this script opened; it
# never opens a path the build wrote. Between phases every process the build
# user still has is killed, so none lives to see the next branch's token.
# Before any of that, a probe proves the drop holds here, or nothing is built.
#
# Environment:
#   PACK_NPM_REGISTRY, CI_JOB_TOKEN   where @glass comes from, and the token
#   GLASS_REQUIRED, GOFLAGS, GOPRIVATE  passed on to the build
#   BUILD_USER    who the branch's code runs as (default: node)
#   NOTICES_DIR   output directory (default: notices)
#   BASE_REF      what branches are judged against (default: origin's dev)
#
# Output: NOTICES_DIR/<branch, / as __>/ with THIRD-PARTY-NOTICES.md and TIP,
# the commit it was built from. renovate-notices-commit.sh reads it.
#
# Exit 0: every branch the guard accepted was built. Exit 1: one was not.
# Exit 2: the job is not fit to build in; nothing was built.
#
# Never enable `set -x` here: the shell itself writes the token to a file.
set -euo pipefail
umask 077

FILE_PATH=THIRD-PARTY-NOTICES.md
MAX_BYTES=5242880
DROP_PATH=/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
build_user="${BUILD_USER:-node}"
notices_dir="${NOTICES_DIR:-notices}"
base_ref="${BASE_REF:-refs/remotes/origin/dev}"
registry="${PACK_NPM_REGISTRY:-}"
# install-go.sh puts Go here; the job's own PATH may not name it.
PATH="$PATH:/usr/local/go/bin"

unfit() { printf 'renovate-notices-build: %s\n' "$1" >&2; exit 2; }

# --- 1. preconditions ------------------------------------------------------
[ "$EUID" = 0 ] || unfit "must start as root (uid 0), to be able to drop to another user"
build_uid="$(id -u "$build_user" 2>/dev/null)" || unfit "there is no user $build_user to build as"
[ "$build_uid" != 0 ] || unfit "the build user $build_user is uid 0"
for command in setpriv timeout tar git node npm go; do
  command -v "$command" >/dev/null 2>&1 || unfit "$command is not on PATH"
done
if [ -n "${GLASS_REQUIRED:-}" ]; then
  [ -n "$registry" ] || unfit "GLASS_REQUIRED is set but PACK_NPM_REGISTRY is not"
  [ -n "${CI_JOB_TOKEN:-}" ] || unfit "GLASS_REQUIRED is set but CI_JOB_TOKEN is not"
fi

# --- 2. lock down ----------------------------------------------------------
# The checkout's git settings hold the job token, and GitLab keeps file-type
# variables in the directory beside it.
chmod 700 "$PWD" || unfit "could not lock down $PWD"
if [ -e "$PWD.tmp" ]; then
  chmod -R go-rwx "$PWD.tmp" || unfit "could not lock down $PWD.tmp"
fi

private="$(mktemp -d)" # only this script reads it
stage=''               # one branch's directory, the build user's
npmrc=''
# shellcheck disable=SC2317,SC2329  # called by the trap
clean_up() { rm -rf -- "$private" ${stage:+"$stage"} ${npmrc:+"$npmrc"}; }
trap clean_up EXIT

# drop_in <command>...: as the build user, with these variables and no others.
# $fetch_env adds NPM_CONFIG_USERCONFIG, in install() alone. It starts in /,
# since the build user cannot enter the checkout.
fetch_env=()
drop_in() {
  (
    cd /
    exec env -i PATH="$DROP_PATH" HOME="$stage/home" TMPDIR="$stage/tmp" LANG=C.UTF-8 \
      GOFLAGS="${GOFLAGS:-}" GOPRIVATE="${GOPRIVATE:-}" GLASS_REQUIRED="${GLASS_REQUIRED:-}" "${fetch_env[@]}" \
      setpriv --reuid="$build_user" --regid="$build_user" --clear-groups --no-new-privs -- "$@"
  )
}
drop() { drop_in "$@" </dev/null; }

open_stage() {
  stage="$(mktemp -d)" && chown "$build_user" "$stage" &&
    drop mkdir "$stage/src" "$stage/home" "$stage/tmp"
}
close_stage() {
  rm -rf -- "$stage"
  stage=''
}

# survivors: true while the build user has a live process. Threads are read,
# not processes: a process whose first thread has ended looks like a zombie
# while its others run.
survivors() {
  local status key value rest state uids
  for status in /proc/[0-9]*/task/[0-9]*/status; do
    state='' uids=''
    { while read -r key value rest; do
      case "$key" in
        State:) state="$value" ;;
        Uid:) uids=" $value ${rest//$'\t'/ } " ;;
      esac
    done <"$status"; } 2>/dev/null || true
    case "$state" in '' | Z | X) continue ;; esac
    case "$uids" in *" $build_uid "*) return 0 ;; esac
  done
  return 1
}
# sweep: end every process the build user has. One kill can lose a race with a
# process that kills the killer, so it looks, and tries again. A survivor could
# read the next branch's npm settings, so failing here ends the whole run.
sweep() {
  local try
  for try in 1 2 3 4 5 6 7 8 9 10; do
    drop sh -c 'kill -KILL -1' >/dev/null 2>&1 || true
    survivors || return 0
    sleep "0.$try"
  done
  echo "renovate-notices-build: could not end every process of $build_user; stopping" >&2
  exit 1
}

# --- 3. probe --------------------------------------------------------------
open_stage || unfit "privilege drop does not hold: $build_user could not make a directory"
printf 'canary\n' >"$private/canary"
export RENOVATE_NOTICES_CANARY=canary
# "Cannot read it" proves something only when there is something to read.
for secret in "$private/canary" "$PWD/.git/config" "/proc/$$/environ"; do
  [ -f "$secret" ] && [ -r "$secret" ] || unfit "cannot probe the privilege drop: no $secret"
done
# Prints `ok`, or the first miss. Opening is the test, by the shell itself, so
# a missing tool cannot look like a file out of reach. (/proc/$$ and not
# /proc/self: a descriptor on the latter goes dead when `tr` starts.)
# shellcheck disable=SC2016  # expanded by the dropped shell
probe='
  can_open() { ( : <"$1" ) 2>/dev/null; }
  can_open "/proc/$$/environ" || { echo "it cannot read its own environment"; exit 1; }
  uid="$(id -u)"
  case "$uid" in "" | 0) echo "its uid is ${uid:-unknown}"; exit 1 ;; esac
  if can_open "$1"; then echo "it can read the canary file"; exit 1; fi
  if can_open "$2"; then echo "it can read the git settings of the checkout"; exit 1; fi
  if can_open "$3"; then echo "it can read the environment of the job"; exit 1; fi
  names="$(tr "\0" "\n" <"/proc/$$/environ" | sed "s/=.*//" | LC_ALL=C sort | tr "\n" " ")"
  if [ "$names" != "GLASS_REQUIRED GOFLAGS GOPRIVATE HOME LANG PATH TMPDIR " ]; then
    echo "its environment variables are not the seven named ones: $names"; exit 1
  fi
  echo ok'
found="$(drop sh -c "$probe" sh "$private/canary" "$PWD/.git/config" "/proc/$$/environ")" || true
[ "$found" = ok ] || unfit "privilege drop does not hold: ${found:-the probe did not run, uid unknown}"
unset RENOVATE_NOTICES_CANARY
close_stage
echo "privilege drop holds: branches are built as $build_user (uid $build_uid)"

# --- the branches ----------------------------------------------------------
install() {
  local fetch_env=()
  if [ -n "$npmrc" ]; then fetch_env=("NPM_CONFIG_USERCONFIG=$npmrc"); fi
  drop timeout -k 10 600 npm --prefix "$stage/src/frontend" ci --ignore-scripts
}

# build_branch <tip> <file>: leaves the notices in <file>, which is ours. Its
# callers run it with set -e off, so each step is checked.
build_branch() {
  local tip="$1" capture="$2" ok=1 size
  open_stage || return 1
  git archive --format=tar "$tip" | drop_in tar -x -C "$stage/src" || return 1

  if [ -n "$registry" ] && [ -n "${CI_JOB_TOKEN:-}" ]; then
    npmrc="$(mktemp)" || return 1
    # The shell's own printf: the token is never a process argument. Written
    # while the file is still ours, then handed over.
    printf '@glass:registry=%s\n//%s:_authToken=%s\n' "$registry" "${registry#*://}" "$CI_JOB_TOKEN" >"$npmrc" || return 1
    chmod 600 "$npmrc" && chown "$build_user" "$npmrc" || return 1
  fi
  install || ok=0
  if [ -n "$npmrc" ]; then
    rm -f -- "$npmrc" || { echo "renovate-notices-build: could not remove the npm settings; stopping" >&2; exit 1; }
    npmrc=''
  fi
  sweep
  [ "$ok" = 1 ] || return 1

  # shellcheck disable=SC2016  # expanded by the dropped shell
  drop timeout -k 10 900 sh -c \
    'cd "$1/src" && node tools/licenses/generate-notices.mjs >&2 && head -c 5242881 THIRD-PARTY-NOTICES.md' \
    sh "$stage" >"$capture" || ok=0
  sweep
  [ "$ok" = 1 ] || return 1
  size="$(wc -c <"$capture")" || return 1
  if [ "$size" -lt 1 ] || [ "$size" -gt "$MAX_BYTES" ]; then
    echo "the notices file is empty or over $MAX_BYTES bytes" >&2
    return 1
  fi
}

# Read-only: the checkout's own credentials fetch the branches, and the only
# output is the notices directory. ls-remote matches patterns by suffix, so
# keep exact refs under the prefix.
git fetch --quiet origin '+refs/heads/dev:refs/remotes/origin/dev'
git ls-remote origin 'refs/heads/renovate/*' >"$private/refs"
awk 'index($2, "refs/heads/renovate/") == 1 { print substr($2, 12) }' "$private/refs" >"$private/branches"
mapfile -t branches <"$private/branches"

mkdir -p "$notices_dir"
failed=0
for branch in "${branches[@]}"; do
  git fetch --quiet origin "+refs/heads/$branch:refs/remotes/origin/$branch"
  tip="$(git rev-parse --verify "refs/remotes/origin/$branch^{commit}")"
  if ! reason="$(bash "$here/renovate-branch-guard.sh" "$base_ref" "$tip")"; then
    echo "$branch: not built: $reason"
    continue
  fi
  echo "== $branch ($tip)"
  if build_branch "$tip" "$private/notices"; then
    out="$notices_dir/${branch//\//__}"
    mkdir -p "$out"
    mv -f "$private/notices" "$out/$FILE_PATH"
    printf '%s\n' "$tip" >"$out/TIP"
  else
    echo "$branch: notices could not be built"
    failed=1
  fi
  [ -z "$npmrc" ] || { rm -f -- "$npmrc"; npmrc=''; }
  [ -z "$stage" ] || close_stage
done
exit "$failed"
