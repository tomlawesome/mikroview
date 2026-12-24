#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Builds THIRD-PARTY-NOTICES.md for each open renovate/ branch (#1408, #1619).
# The body of renovate:notices, which runs dependency code in a job that sees
# every protected variable but the bot token.
#
#   scripts/ci/renovate-notices-build.sh             (in the trusted checkout, as root)
#   scripts/ci/renovate-notices-build.sh --restore   (the same, from after_script)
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
# While it runs, the checkout and the folder of file variables beside it are
# closed to everyone else, and the folders above them to writing: whoever may
# rename one of those can put a checkout of their own in place of ours. Later
# jobs in the same slot need the modes back, so they are written to a record
# first, and put back at the end. --restore does that for a job that was killed.
# Neither does it while a process of the build user is left: then all stays
# locked.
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
# Exit 0: every branch the guard accepted was built. Exit 1: one was not, or
# the modes could not be put back.
# Exit 2: the job is not fit to build in; nothing was built.
#
# Never enable `set -x` here: the shell itself writes the token to a file.
set -euo pipefail
umask 077

FILE_PATH=THIRD-PARTY-NOTICES.md
MAX_BYTES=5242880
DROP_PATH=/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$PWD.tmp" # GitLab keeps file-type variables here
record="$tmp/.renovate-notices-modes"
RECORD_HEADER='renovate-notices-build modes 1'
build_user="${BUILD_USER:-node}"
notices_dir="${NOTICES_DIR:-notices}"
base_ref="${BASE_REF:-refs/remotes/origin/dev}"
registry="${PACK_NPM_REGISTRY:-}"
# install-go.sh puts Go here; the job's own PATH may not name it.
PATH="$PATH:/usr/local/go/bin"

complain() { printf 'renovate-notices-build: %s\n' "$1" >&2; }
unfit() { complain "$1"; exit 2; }

# --- the modes, and the record of them -------------------------------------
# parents: every folder above the checkout but /.
parents=()
dir="$PWD"
while dir="${dir%/*}" && [ -n "$dir" ]; do parents+=("$dir"); done

# has_mode <path> <mask>: whether any of those bits is set.
has_mode() {
  local mode
  mode="$(stat -c %a -- "$1")" && [ "$((8#$mode & 8#$2))" != 0 ]
}
# no_links <absolute path>: no part of it is a symlink, so that chmod, which
# follows them, changes that path and nothing else.
no_links() {
  local path="$1"
  while [ -n "$path" ]; do
    [ ! -L "$path" ] || return 1
    path="${path%/*}"
  done
}
# record_state: `none`, `ours`, or `bad` for something in its place that must
# not be read. Other jobs run as the build user and may have left a file by
# that name in a folder open to all. So it counts only inside a locked folder:
# write_record throws out whatever was there, and locks the folder next.
record_state() {
  if [ -L "$tmp" ] || [ ! -d "$tmp" ]; then echo none; return; fi
  if [ ! -e "$record" ] && [ ! -L "$record" ]; then echo none; return; fi
  if [ "$(stat -c %u -- "$tmp")" != 0 ] || has_mode "$tmp" 077; then echo none; return; fi
  if [ ! -L "$record" ] && [ -f "$record" ] && [ "$(stat -c '%u %a %h' -- "$record")" = '0 600 1' ]; then
    echo ours
  else
    echo bad
  fi
}
# lockable <path>: one of the paths this script locks. A record names no other.
lockable() {
  local parent
  case "$1" in
    */../* | */.. | */./* | */.) return 1 ;;
    "$PWD" | "$tmp" | "$tmp"/* | /cache) return 0 ;;
  esac
  for parent in "${parents[@]}"; do [ "$1" != "$parent" ] || return 0; done
  return 1
}
# give_back <mode> <path>: only the bits locking takes away, those of group and
# others, are ever added. So no record can make a file setuid.
give_back() {
  local bits
  no_links "$2" || return 1
  printf -v bits '%04o' "$((8#$1 & 8#77))"
  [ "$bits" = 0000 ] || chmod "+$bits" -- "$2"
}
# restore_modes <file>: from this run's own copy of the record, or from the
# record itself. The folder that holds the record comes last: once that is
# open the rest is done, and a record left in it means nothing.
restore_modes() {
  local entry='' mode path tmp_mode='' made=0 bad=0
  {
    IFS= read -r -d '' entry || true
    [ "$entry" = "$RECORD_HEADER" ] || { complain "$1 is not a record of modes"; return 1; }
    while IFS= read -r -d '' entry; do
      if [ "$entry" = made ]; then made=1; continue; fi
      mode="${entry%% *}" path="${entry#* }"
      if [[ ! "$mode" =~ ^[0-7]{1,4}$ ]] || ! lockable "$path"; then
        complain "the record names something this script does not lock"
        bad=1
      elif [ "$path" = "$tmp" ]; then
        tmp_mode="$mode"
      elif [ -e "$path" ] || [ -L "$path" ]; then
        give_back "$mode" "$path" || { complain "could not put back the mode of $path"; bad=1; }
      fi
    done
  } <"$1"
  if [ "$made" = 0 ] && [ -z "$tmp_mode" ]; then
    complain "$1 has no mode for $tmp"
    bad=1
  fi
  [ "$bad" = 0 ] || return 1
  if [ "$made" = 1 ]; then
    rm -f -- "$record" || return 1
    rmdir -- "$tmp" || complain "$tmp is not empty, so it stays, closed to others"
  else
    give_back "$tmp_mode" "$tmp" || { complain "could not put back the mode of $tmp"; return 1; }
    rm -f -- "$record"
  fi
}
# write_record <made>: this run's own copy, and the record beside the checkout,
# before any mode is changed.
write_record() {
  local path paths mode
  rm -rf -- "$record" "$record.new" || return 1
  find "$tmp" ! -type l -print0 >"$private/paths" || return 1
  mapfile -d '' -t paths <"$private/paths"
  paths+=("$PWD" "${parents[@]}")
  if [ -d /cache ] && [ ! -L /cache ]; then paths+=(/cache); fi
  {
    printf '%s\0' "$RECORD_HEADER"
    if [ "$1" = 1 ]; then printf 'made\0'; fi
    for path in "${paths[@]}"; do
      mode="$(stat -c %a -- "$path")" || return 1
      printf '%s %s\0' "$mode" "$path"
    done
  } >"$private/modes" || return 1
  cp -- "$private/modes" "$record.new" && mv -f -- "$record.new" "$record" || return 1
  locked=1
}
# lock: exactly what write_record recorded. The record's own folder is the
# first path in it, so it is closed before anything else changes.
lock() {
  local entry path take
  while IFS= read -r -d '' entry; do
    case "$entry" in "$RECORD_HEADER" | made) continue ;; esac
    path="${entry#* }"
    case "$path" in "$PWD" | "$tmp" | "$tmp"/* | /cache) take=077 ;; *) take=022 ;; esac
    no_links "$path" || return 1
    if has_mode "$path" "$take"; then chmod "-$take" -- "$path" || return 1; fi
  done <"$private/modes"
}

# --- 1. preconditions ------------------------------------------------------
[ "$EUID" = 0 ] || unfit "must start as root (uid 0), to be able to drop to another user"
[ "$(pwd -P)" = "$PWD" ] || unfit "the path of the checkout, $PWD, goes through a symlink"
case "$#:${1:-}" in
  0:) action=build ;;
  1:--restore) action=restore ;;
  *) unfit "the one argument it takes is --restore" ;;
esac
state="$(record_state)"
if [ "$action" = restore ] && [ "$state" = none ]; then exit 0; fi

build_uid="$(id -u "$build_user" 2>/dev/null)" || unfit "there is no user $build_user to build as"
[ "$build_uid" != 0 ] || unfit "the build user $build_user is uid 0"
command -v setpriv >/dev/null 2>&1 || unfit "setpriv is not on PATH"
if [ "$action" = build ]; then
  for command in timeout tar git node npm go find; do
    command -v "$command" >/dev/null 2>&1 || unfit "$command is not on PATH"
  done
  if [ -n "${GLASS_REQUIRED:-}" ]; then
    [ -n "$registry" ] || unfit "GLASS_REQUIRED is set but PACK_NPM_REGISTRY is not"
    [ -n "${CI_JOB_TOKEN:-}" ] || unfit "GLASS_REQUIRED is set but CI_JOB_TOKEN is not"
  fi
  if [ -L "$tmp" ] || { [ -e "$tmp" ] && [ ! -d "$tmp" ]; }; then
    unfit "$tmp is not a plain folder"
  fi
fi

# drop_in <command>...: as the build user, with these variables and no others.
# $fetch_env adds NPM_CONFIG_USERCONFIG, in install() alone. $limit is a
# `timeout` that stays root outside the drop, where the branch cannot stop it.
# It starts in /, since the build user cannot enter the checkout.
stage='' # one branch's directory, the build user's
fetch_env=()
limit=()
drop_in() {
  (
    cd /
    exec env -i PATH="$DROP_PATH" HOME="${stage:-/nonexistent}/home" TMPDIR="${stage:-/nonexistent}/tmp" LANG=C.UTF-8 \
      GOFLAGS="${GOFLAGS:-}" GOPRIVATE="${GOPRIVATE:-}" GLASS_REQUIRED="${GLASS_REQUIRED:-}" "${fetch_env[@]}" \
      "${limit[@]}" setpriv --reuid="$build_user" --regid="$build_user" --clear-groups --no-new-privs -- "$@"
  )
}
drop() { drop_in "$@" </dev/null; }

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
# end_processes: end every process the build user has. One kill can lose a race
# with a process that kills the killer, so it looks, and tries again. The uid is
# asked for first: as root this kill would end the whole job.
end_processes() {
  local try
  for try in 1 2 3 4 5 6 7 8 9; do
    # shellcheck disable=SC2016  # expanded by the dropped shell
    drop sh -c '[ "$(id -u)" = "$1" ] && kill -KILL -1' sh "$build_uid" >/dev/null 2>&1 || true
    survivors || return 0
    sleep "0.$try"
  done
  stuck=1
  complain "could not end every process of $build_user; everything stays locked"
  return 1
}
# sweep: a survivor could read the next branch's npm settings, so failing here
# ends the whole run.
stuck=0
sweep() { end_processes || exit 1; }

# --- 2. put back what a killed run left ------------------------------------
if [ "$state" = bad ]; then
  complain "$record is not a record this script made, so it is not read"
  if [ "$action" = restore ]; then exit 1; else exit 2; fi
elif [ "$state" = ours ]; then
  sweep
  restore_modes "$record" || exit 1
  echo "the folder modes a killed run had changed are put back"
fi
if [ "$action" = restore ]; then exit 0; fi
# Someone else's processes: what follows is only safe with none about.
if survivors; then unfit "processes of $build_user are running before the build has started"; fi

# --- 3. lock down ----------------------------------------------------------
private='' # only this script reads it
base=''    # holds the stages: root's, and open only to passing through
locked=0
# shellcheck disable=SC2317,SC2329  # called by the trap
clean_up() {
  local rc=$?
  set +e
  if [ "$locked" = 1 ]; then
    if [ "$stuck" = 0 ] && survivors; then end_processes; fi
    if [ "$stuck" = 1 ] || ! restore_modes "$private/modes"; then
      rc=1
    fi
  elif [ "$made" = 1 ]; then
    rm -rf -- "$tmp"
  fi
  rm -rf -- ${private:+"$private"} ${base:+"$base"}
  exit "$rc"
}
made=0
trap clean_up EXIT

private="$(mktemp -d)"
if has_mode "${private%/*}" 002 && ! has_mode "${private%/*}" 1000; then
  unfit "${private%/*} is anyone's to write and not sticky"
fi
# Not in a shared folder: a build looks for node_modules, go.work and the like
# in every folder above its own.
base="$(mktemp -d /var/lib/renovate-notices.XXXXXX)" && chmod 711 "$base"

# The guard is run from here. The checkout's own copy could be replaced if the
# lock on it had a hole.
mkdir "$private/ci"
cp -- "$here/renovate-branch-guard.sh" "$here/renovate-content-check.mjs" "$private/ci/"

if [ ! -e "$tmp" ]; then
  made=1
  mkdir -m 700 -- "$tmp"
fi
write_record "$made" || unfit "could not record the folder modes in $tmp"
lock || unfit "could not lock down the checkout and the folders above it"

open_stage() {
  stage="$(mktemp -d "$base/stage.XXXXXX")" && chown "$build_user" "$stage" &&
    drop mkdir "$stage/src" "$stage/home" "$stage/tmp"
}
close_stage() {
  rm -rf -- "$stage"
  stage=''
}
# clear_shared: what the build user left where the next branch could find it.
# find neither follows a link nor leaves the folder. Only after a sweep.
clear_shared() {
  local shared
  for shared in /tmp /var/tmp /dev/shm; do
    if [ -d "$shared" ] && [ ! -L "$shared" ]; then
      find "$shared" -mindepth 1 -user "$build_uid" -delete || return 1
    fi
  done
}

# --- 4. probe --------------------------------------------------------------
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
  if [ -r "$4" ] || [ -x "$4" ]; then echo "it can look into $4"; exit 1; fi
  shift 4
  for dir in "$@"; do
    if [ -w "$dir" ] || [ -O "$dir" ]; then echo "it can write to $dir"; exit 1; fi
  done
  echo ok'
# The folders above the checkout, and above the stages: up to /, both.
fixed=("$PWD" "$tmp" "${parents[@]}" "$base" "${base%/*}" / /var)
cache='' # other jobs unpack what is in it
if [ -e /cache ]; then cache=/cache fixed+=(/cache); fi
found="$(drop sh -c "$probe" sh "$private/canary" "$PWD/.git/config" "/proc/$$/environ" "$cache" "${fixed[@]}")" || true
[ "$found" = ok ] || unfit "privilege drop does not hold: ${found:-the probe did not run, uid unknown}"
unset RENOVATE_NOTICES_CANARY
close_stage
echo "privilege drop holds: branches are built as $build_user (uid $build_uid)"

# --- the branches ----------------------------------------------------------
install() {
  local fetch_env=() limit=(timeout --kill-after=10 600)
  if [ -n "$npmrc" ]; then fetch_env=("NPM_CONFIG_USERCONFIG=$npmrc"); fi
  drop npm --prefix "$stage/src/frontend" ci --ignore-scripts
}

# build_branch <tip> <file>: leaves the notices in <file>, which is ours. Its
# callers run it with set -e off, so each step is checked.
build_branch() {
  local tip="$1" capture="$2" ok=1 size npmrc=''
  local limit=()
  open_stage || return 1
  git archive --format=tar "$tip" | drop_in tar -x -C "$stage/src" || return 1

  if [ -n "$registry" ] && [ -n "${CI_JOB_TOKEN:-}" ]; then
    npmrc="$(mktemp "$base/npmrc.XXXXXX")" || return 1
    # The shell's own printf: the token is never a process argument. Written
    # while the file is still ours, then handed over.
    printf '@glass:registry=%s\n//%s:_authToken=%s\n' "$registry" "${registry#*://}" "$CI_JOB_TOKEN" >"$npmrc" || return 1
    chmod 600 "$npmrc" && chown "$build_user" "$npmrc" || return 1
  fi
  install || ok=0
  if [ -n "$npmrc" ] && ! rm -f -- "$npmrc"; then
    complain "could not remove the npm settings; stopping"
    exit 1
  fi
  sweep
  [ "$ok" = 1 ] || return 1

  limit=(timeout --kill-after=10 900)
  # shellcheck disable=SC2016  # expanded by the dropped shell
  drop sh -c \
    'cd "$1/src" && node tools/licenses/generate-notices.mjs >&2 && head -c 5242881 THIRD-PARTY-NOTICES.md' \
    sh "$stage" >"$capture" || ok=0
  limit=()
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
# What a fetch adds to .git stays for later jobs, which run as `node`, so it is
# written readable. The closed checkout is what keeps the build user out.
fetch() { (umask 022 && git fetch --quiet origin "$1"); }
fetch '+refs/heads/dev:refs/remotes/origin/dev'
git ls-remote origin 'refs/heads/renovate/*' >"$private/refs"
awk 'index($2, "refs/heads/renovate/") == 1 { print substr($2, 12) }' "$private/refs" >"$private/branches"
mapfile -t branches <"$private/branches"

mkdir -p "$notices_dir"
failed=0
for branch in "${branches[@]}"; do
  # Renovate can delete or replace a branch after it was listed: one that cannot
  # be read fails the run at the end, not the branches after it.
  if ! fetch "+refs/heads/$branch:refs/remotes/origin/$branch" ||
    ! tip="$(git rev-parse --verify "refs/remotes/origin/$branch^{commit}")"; then
    echo "$branch: could not be fetched; skipped"
    failed=1
    continue
  fi
  if ! reason="$(bash "$private/ci/renovate-branch-guard.sh" "$base_ref" "$tip")"; then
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
  [ -z "$stage" ] || close_stage
  clear_shared || { complain "could not remove what $branch left in a shared folder; stopping"; exit 1; }
done
exit "$failed"
