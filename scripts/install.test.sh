#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises install.sh's argument/env handling against a stub `docker`
# placed first on PATH, one case per behaviour #1242's ruling names:
# default image/version, version from the first argument, version from
# MIKROVIEW_VERSION, MIKROVIEW_IMAGE skipping the pull, the port env
# overrides landing in the run line, an existing container being
# stopped and removed before re-creation, and a missing docker refusing
# plainly. Same reasoning as assert-ui-built.test.sh: a script nobody
# has watched run is not tested.
#
# The stub also fakes curl (always "answers" healthz on the first try)
# so the suite does not sit through install.sh's real 30s wait loop --
# real docker and real curl are both on this host, but nothing in here
# is actually listening on the ports install.sh prints.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL="$HERE/../install.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

# stub_bin <dir> <with-docker>: a PATH entry carrying real hostname/awk/
# curl/sleep (via symlink, so install.sh's non-docker calls behave
# normally) plus, unless told otherwise, a fake docker that logs every
# invocation to $DOCKER_LOG and answers just enough to let the script
# run to completion.
stub_bin() {
  local dir="$1" with_docker="$2"
  mkdir -p "$dir"
  for real in hostname awk; do
    ln -s "$(command -v "$real")" "$dir/$real"
  done
  # A no-op sleep, not the real one: nothing here waits on real time, and
  # the only caller (the healthz retry loop) would otherwise cost up to
  # 30 real seconds in the STUB_CURL_RC test below.
  cat >"$dir/sleep" <<'EOF'
#!/bin/sh
exit 0
EOF
  chmod +x "$dir/sleep"
  # A chown that changes nothing: the key helper's script chowns to uid 1000,
  # which the sandbox below (a plain directory, not a volume) cannot do
  # unprivileged. STUB_CHOWN_RC makes it refuse; STUB_CHOWN_LOG records the
  # mode of the file it was asked to give away, which must already be 600;
  # STUB_CHOWN_GO holds it until that file appears (a barrier for the
  # two-installers case, with the held ones named in STUB_CHOWN_REACHED_DIR).
  cat >"$dir/probe" <<'EOF'
#!/bin/sh
# Appends the mode of every file in keys/ to STUB_PROBE_LOG.
[ -n "${STUB_PROBE_LOG:-}" ] || exit 0
for f in "$STUB_ETC"/keys/* "$STUB_ETC"/keys/.[!.]* "$STUB_ETC"/keys/..?*; do
  [ -f "$f" ] && stat -c '%a %n' "$f" >>"$STUB_PROBE_LOG"
done
exit 0
EOF
  chmod +x "$dir/probe"
  cat >"$dir/chown" <<'EOF'
#!/bin/sh
"${0%/*}/probe"
if [ -n "${STUB_CHOWN_GO:-}" ]; then
  : >"$STUB_CHOWN_REACHED_DIR/$$"
  i=0
  while [ ! -e "$STUB_CHOWN_GO" ] && [ "$i" -lt 100 ]; do /bin/sleep 0.1; i=$((i + 1)); done
fi
if [ -n "${STUB_CHOWN_LOG:-}" ]; then
  for last; do :; done
  [ ! -f "$last" ] || stat -c '%a %n' "$last" >>"$STUB_CHOWN_LOG"
fi
# STUB_CHOWN_FINAL_RC refuses only the published name, not a temp file.
for last; do :; done
case "$last" in */history.key) [ -z "${STUB_CHOWN_FINAL_RC:-}" ] || exit "$STUB_CHOWN_FINAL_RC" ;; esac
exit "${STUB_CHOWN_RC:-0}"
EOF
  chmod +x "$dir/chown"
  # ln and chmod run for real, after recording the modes in keys/, unless
  # STUB_LN_RC / STUB_CHMOD_RC make them fail: how a filesystem without hard
  # links and a refused chmod are made here.
  printf '#!/bin/sh\n"${0%%/*}/probe"\n[ -z "${STUB_LN_RC:-}" ] || exit "$STUB_LN_RC"\nexec %s "$@"\n' "$(command -v ln)" >"$dir/ln"
  printf '#!/bin/sh\n"${0%%/*}/probe"\n[ -z "${STUB_CHMOD_LOG:-}" ] || echo called >>"$STUB_CHMOD_LOG"\n[ -z "${STUB_CHMOD_RC:-}" ] || exit "$STUB_CHMOD_RC"\nexec %s "$@"\n' "$(command -v chmod)" >"$dir/chmod"
  chmod +x "$dir/ln" "$dir/chmod"
  # A fake curl that answers healthz on the first try unless
  # STUB_CURL_RC says otherwise -- nothing in this suite ever really
  # listens on the ports install.sh prints, so the real curl would sit
  # through all 30 of install.sh's retries. The fake sleep above is what
  # keeps that case (STUB_CURL_RC=1, below) from costing 30 real seconds.
  cat >"$dir/curl" <<'EOF'
#!/bin/sh
exit "${STUB_CURL_RC:-0}"
EOF
  chmod +x "$dir/curl"
  [ "$with_docker" = "true" ] || return 0
  # STUB_INFO_RC/STUB_RUN_RC fake a failing `docker info`/`docker run`;
  # STUB_RUN_ERR is what `docker run` prints to stderr when it fails, so
  # a test can exercise install.sh's port-conflict-hint pattern match
  # against real-looking daemon text instead of an empty message.
  #
  # #1357/#1426: history.key runs act on a fake volume ($STUB_ETC, empty
  # by default, so the default across every test below is a fresh
  # install); see the run) branch for STUB_KEY_RC / STUB_KEY_CHECK_RC.
  cat >"$dir/docker" <<'EOF'
#!/bin/sh
echo "$*" >>"$DOCKER_LOG"
case "$1" in
  info) exit "${STUB_INFO_RC:-0}" ;;
  pull) exit 0 ;;
  inspect) [ -z "${STUB_DIGEST:-}" ] || echo "$STUB_DIGEST"; exit "${STUB_INSPECT_RC:-0}" ;;
  container) [ "$2" = "inspect" ] && { [ "${STUB_EXISTS:-0}" = "1" ] && exit 0 || exit 1; }; exit 0 ;;
  stop|rm) exit 0 ;;
  run)
    # Any run naming history.key is a fake volume: STUB_KEY_RC is a
    # docker-level failure (nothing executed); the old separate
    # `test -e` check answers STUB_KEY_CHECK_RC or the sandbox; any other
    # helper script is run for real against $STUB_ETC standing in for
    # /etc/mikroview.
    case "$*" in
      *history.key*)
        PATH="${0%/*}:/usr/bin:/bin"
        [ -z "${STUB_KEY_RC:-}" ] || exit "$STUB_KEY_RC"
        case "$*" in
          *"test -e /etc/mikroview/keys/history.key"*)
            [ -z "${STUB_KEY_CHECK_RC:-}" ] || exit "$STUB_KEY_CHECK_RC"
            test -e "$STUB_ETC/keys/history.key"; exit $? ;;
        esac
        eval "script=\${$#}"
        script="$(printf '%s' "$script" | sed "s#/etc/mikroview#$STUB_ETC#g")"
        # STUB_URANDOM stands in for the random source (a short file, or a
        # path that does not exist, for a read that fails).
        [ -z "${STUB_URANDOM:-}" ] || script="$(printf '%s' "$script" | sed "s#/dev/u\{0,1\}random#$STUB_URANDOM#g")"
        # alpine's default umask, whatever the host's is.
        ( umask 022; sh -c "$script" )
        exit $?
        ;;
    esac
    rc="${STUB_RUN_RC:-0}"
    [ "$rc" = "0" ] || { [ -z "${STUB_RUN_ERR:-}" ] || echo "${STUB_RUN_ERR}" >&2; }
    exit "$rc"
    ;;
  *) exit 0 ;;
esac
EOF
  chmod +x "$dir/docker"
}

# run <label>; runs install.sh with $ARGS under $ENV_VARS (both arrays,
# set by the caller before calling), against a fresh stub PATH. Sets
# rc, out and DOCKER_LOG's contents in $calls.
run() {
  local dir="$TMP/$1"
  stub_bin "$dir" "${WITH_DOCKER:-true}"
  DOCKER_LOG="$dir/docker-calls.log"
  : >"$DOCKER_LOG"
  STUB_ETC="$dir/etc"
  mkdir -p "$STUB_ETC"
  set +e
  out="$(env -i PATH="$dir" DOCKER_LOG="$DOCKER_LOG" STUB_ETC="$STUB_ETC" "${ENV_VARS[@]}" "$(command -v sh)" "$INSTALL" "${ARGS[@]}" 2>&1)"
  rc=$?
  set -e
  calls="$(cat "$DOCKER_LOG" 2>/dev/null || true)"
}

# --- default image/version ------------------------------------------------
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run default
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "default run exits 0 (rc=$rc, out: $out)"
check_true "$(case "$calls" in *"run -d --name mikroview --restart unless-stopped --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 -p 6514:6514 -p 443:8080 -p 47022:47022 -v mikroview-data:/var/lib/mikroview -v mikroview-etc:/etc/mikroview:ro ghcr.io/tomlawesome/mikroview:latest"*) echo true;; *) echo false;; esac)" \
  "default run line: latest, mikroview name, both named volumes, 6514/443/47022"
check_true "$(case "$out" in *"SECURITY.md"*) echo false;; *) echo true;; esac)" \
  "#1282: no resolvable digest (stub inspect prints nothing) means no SECURITY.md line"

# --- #1282: a resolved digest is printed with a pointer to SECURITY.md -----
ARGS=(); ENV_VARS=(STUB_DIGEST="ghcr.io/tomlawesome/mikroview@sha256:deadbeef"); WITH_DOCKER=true
run digest-resolved
check_true "$(case "$out" in *"ghcr.io/tomlawesome/mikroview@sha256:deadbeef"*"SECURITY.md"*"cosign verify"*) echo true;; *) echo false;; esac)" \
  "the resolved digest is printed, pointing at SECURITY.md's cosign verify"

# --- hardening flags (#1286): each must appear on the run line -------------
for flag in "--read-only" "--cap-drop ALL" "--security-opt no-new-privileges" "--pids-limit 128"; do
  check_true "$(case "$calls" in *"$flag"*) echo true;; *) echo false;; esac)" \
    "hardening flag on the run line: $flag"
done

# --- version from the first argument --------------------------------------
ARGS=(v0.6.0); ENV_VARS=(); WITH_DOCKER=true
run arg-version
check_true "$(case "$calls" in *"ghcr.io/tomlawesome/mikroview:v0.6.0"*) echo true;; *) echo false;; esac)" \
  "a first argument sets the version (v0.6.0)"

# --- version from MIKROVIEW_VERSION ----------------------------------------
ARGS=(); ENV_VARS=(MIKROVIEW_VERSION=v0.7.0); WITH_DOCKER=true
run env-version
check_true "$(case "$calls" in *"ghcr.io/tomlawesome/mikroview:v0.7.0"*) echo true;; *) echo false;; esac)" \
  "MIKROVIEW_VERSION sets the version when no argument is given"

# --- MIKROVIEW_IMAGE skips the pull ----------------------------------------
ARGS=(); ENV_VARS=(MIKROVIEW_IMAGE=registry.example/mikroview:custom); WITH_DOCKER=true
run image-override
check_true "$(case "$calls" in *"pull "*) echo false;; *) echo true;; esac)" \
  "MIKROVIEW_IMAGE skips the pull entirely (no pull line in the docker log)"
check_true "$(case "$calls" in *"registry.example/mikroview:custom"*) echo true;; *) echo false;; esac)" \
  "MIKROVIEW_IMAGE's exact reference reaches the run line"

# --- port env overrides appear in the run line ------------------------------
ARGS=(); ENV_VARS=(MIKROVIEW_HTTPS_PORT=8443 MIKROVIEW_SYSLOG_PORT=16514); WITH_DOCKER=true
run port-override
check_true "$(case "$calls" in *"-p 16514:6514 -p 8443:8080"*) echo true;; *) echo false;; esac)" \
  "MIKROVIEW_HTTPS_PORT/MIKROVIEW_SYSLOG_PORT land in the run line"

# --- #1361: the router-backup drop box's port is always published,
# and MIKROVIEW_BACKUP_PORT can move it the same way the other two do ---
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run backup-port-default
check_true "$(case "$calls" in *"-p 47022:47022"*) echo true;; *) echo false;; esac)" \
  "the router-backup drop box's port (47022) is published by default"
check_true "$(case "$out" in *"nothing answers"*"Settings"*) echo true;; *) echo false;; esac)" \
  "the final output warns that nothing answers on it until an admin opens the drop box"

ARGS=(); ENV_VARS=(MIKROVIEW_BACKUP_PORT=17022); WITH_DOCKER=true
run backup-port-override
check_true "$(case "$calls" in *"-p 17022:47022"*) echo true;; *) echo false;; esac)" \
  "MIKROVIEW_BACKUP_PORT lands in the run line"

# --- an existing container is stopped/removed before re-creation -----------
ARGS=(); ENV_VARS=(STUB_EXISTS=1); WITH_DOCKER=true
run existing-container
check_true "$(case "$calls" in *$'\n'"stop mikroview"$'\n'*) echo true;; *) echo false;; esac)" \
  "an existing container is stopped"
check_true "$(case "$calls" in *$'\n'"rm mikroview"$'\n'*) echo true;; *) echo false;; esac)" \
  "and removed, before the run line (both appear ahead of it in the log)"
check_true "$(case "$calls" in *"rm mikroview"$'\n'*"run -d"*) echo true;; *) echo false;; esac)" \
  "stop/rm happen before the new run, not after"

# --- container name drives both volume names --------------------------------
ARGS=(); ENV_VARS=(MIKROVIEW_CONTAINER=mikroview-ci); WITH_DOCKER=true
run container-name
check_true "$(case "$calls" in *"--name mikroview-ci"*"-v mikroview-ci-data:/var/lib/mikroview -v mikroview-ci-etc:/etc/mikroview:ro"*) echo true;; *) echo false;; esac)" \
  "MIKROVIEW_CONTAINER renames the container and both named volumes"

# --- no existing container: nothing is stopped or removed ------------------
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run no-existing-container
check_true "$(case "$calls" in *$'\n'"stop mikroview"$'\n'*) echo false;; *) echo true;; esac)" \
  "no existing container: nothing is stopped"
check_true "$(case "$calls" in *$'\n'"rm mikroview"$'\n'*) echo false;; *) echo true;; esac)" \
  "no existing container: nothing is removed"

# --- docker installed but daemon unreachable --------------------------------
ARGS=(); ENV_VARS=(STUB_INFO_RC=1); WITH_DOCKER=true
run daemon-unreachable
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "docker info failing exits non-zero (rc=$rc)"
check_true "$(case "$out" in *"not answering"*) echo true;; *) echo false;; esac)" \
  "and says plainly that docker is installed but not answering"
check_true "$(case "$calls" in *"pull"*) echo false;; *) echo true;; esac)" \
  "and never reaches the pull (info is checked first)"

# --- docker run fails, no recognizable pattern ------------------------------
ARGS=(); ENV_VARS=(STUB_RUN_RC=1 STUB_RUN_ERR="docker: some other daemon error."); WITH_DOCKER=true
run run-fails-generic
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "a failing docker run exits non-zero (rc=$rc)"
check_true "$(case "$out" in *"some other daemon error"*) echo true;; *) echo false;; esac)" \
  "docker run's own stderr reaches the operator"
check_true "$(case "$out" in *"port conflict"*) echo false;; *) echo true;; esac)" \
  "an unrecognized failure gets no port-conflict hint"
check_true "$(case "$calls" in *$'\n'"rm -f mikroview"*) echo true;; *) echo false;; esac)" \
  "the half-created container is cleaned up with rm -f after a failed run"
check_true "$(case "$out" in *"already gone"*) echo false;; *) echo true;; esac)" \
  "no existing container was removed, so no recovery message about one being gone"

# --- R3 (#1304): a run failure after the old container was already removed -
# says plainly that it is gone, that the data volumes are untouched, and
# that re-running the script recovers.
ARGS=(); ENV_VARS=(STUB_EXISTS=1 STUB_RUN_RC=1 STUB_RUN_ERR="docker: some other daemon error."); WITH_DOCKER=true
run run-fails-after-existing-removed
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "a failing run after removing the old container still exits non-zero (rc=$rc)"
check_true "$(case "$out" in *"already gone"*"mikroview-data"*"mikroview-etc"*"re-running"*) echo true;; *) echo false;; esac)" \
  "says the previous container is already gone, its data is untouched in both volumes, and re-running recovers"

# --- docker run fails on a port conflict: the operator gets the hint -------
ARGS=(); ENV_VARS=(STUB_RUN_RC=125 STUB_RUN_ERR="docker: Error response from daemon: driver failed programming external connectivity: Bind for 0.0.0.0:443 failed: port is already allocated."); WITH_DOCKER=true
run run-fails-port-conflict
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "a port-conflict run failure exits non-zero (rc=$rc)"
check_true "$(case "$out" in *"port conflict"*"MIKROVIEW_HTTPS_PORT=8443"*) echo true;; *) echo false;; esac)" \
  "a bind/already-allocated failure gets the port-conflict hint with the retry command"
check_true "$(case "$calls" in *$'\n'"rm -f mikroview"*) echo true;; *) echo false;; esac)" \
  "the half-created container is cleaned up here too"

# --- healthz never answers: install.sh warns but still exits 0 -------------
ARGS=(); ENV_VARS=(STUB_CURL_RC=1); WITH_DOCKER=true
run healthz-never-answers
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a healthz that never answers is a warning, not a failure (rc=$rc)"
check_true "$(case "$out" in *"healthz did not answer within 30s"*) echo true;; *) echo false;; esac)" \
  "and says so, pointing at docker logs"

# --- #1357: a fresh install gets a history key before mikroview starts -----
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run fresh-history-key
KEYF="$TMP/fresh-history-key/etc/keys/history.key"
check_true "$(case "$calls" in *"run --rm -v mikroview-etc:/etc/mikroview alpine:3.24 sh -c"*"history.key"*"set -C"*) echo true;; *) echo false;; esac)" \
  "one writable helper container checks for and creates the key under noclobber (set -C)"
check_true "$(case "$calls" in *":ro alpine:3.24 test -e"*) echo false;; *) echo true;; esac)" \
  "no separate :ro key-exists check is made"
check_true "$([ -f "$KEYF" ] && [ "$(wc -c <"$KEYF")" -eq 45 ] && echo true || echo false)" \
  "a fresh install leaves a 44-char base64 key plus newline at keys/history.key"
# history.key appears in the helper's own logged call; the position check
# must be on the helper call, so look at the first line mentioning it.
first_key_line="$(printf '%s\n' "$calls" | grep -n 'history.key' | head -n1 | cut -d: -f1)"
run_d_line="$(printf '%s\n' "$calls" | grep -n 'run -d --name mikroview' | head -n1 | cut -d: -f1)"
check_true "$([ -n "$first_key_line" ] && [ -n "$run_d_line" ] && [ "$first_key_line" -lt "$run_d_line" ] && echo true || echo false)" \
  "the key helper runs before mikroview's own run -d line"
check_true "$(case "$calls" in *"sh -c"*"history.key"*"run -d --name mikroview"*) echo true;; *) echo false;; esac)" \
  "the create helper (sh -c script naming history.key) itself runs before run -d, not just a check"
check_true "$(case "$out" in *"a key now lives"*"keys/history.key"*"Back it up"*) echo true;; *) echo false;; esac)" \
  "the operator is told a key now lives, where, and to back it up"
check_true "$(case "$out" in *"will not start without it"*) echo true;; *) echo false;; esac)" \
  "the operator is told mikroview will not start without the key"
check_true "$(case "$out" in *"locks you out"*"no way to recover a lost key"*) echo true;; *) echo false;; esac)" \
  "the operator is told losing it locks them out and a lost key cannot be recovered"
check_true "$(case "$out" in *"makes the retained history unreadable"*) echo false;; *) echo true;; esac)" \
  "the old understated 'makes the retained history unreadable' wording is gone"
check_true "$(case "$out" in *"accounts"*"API tokens"*"recovery keys"*"sign-in history"*"event history"*) echo true;; *) echo false;; esac)" \
  "the message names what the key seals: accounts, API tokens, recovery keys, sign-in history, event history"

# --- #1357: an already-mounted key is left alone and not re-announced ------
mkdir -p "$TMP/existing-history-key/etc/keys"
printf OLDKEY >"$TMP/existing-history-key/etc/keys/history.key"
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run existing-history-key
check_true "$([ "$(cat "$TMP/existing-history-key/etc/keys/history.key")" = "OLDKEY" ] && echo true || echo false)" \
  "an existing key is left byte-for-byte unchanged"
check_true "$(case "$out" in *"Back it up"*|*"locks you out"*|*"a key now lives"*) echo false;; *) echo true;; esac)" \
  "and nothing is printed about it -- it was told on an earlier run"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an upgrade run over an existing key exits 0 (rc=$rc)"

# --- #1426: the key check failing at docker level never replaces the key ---
mkdir -p "$TMP/key-check-fails/etc/keys"
printf OLDKEY >"$TMP/key-check-fails/etc/keys/history.key"
ARGS=(); ENV_VARS=(STUB_KEY_CHECK_RC=125); WITH_DOCKER=true
run key-check-fails
check_true "$([ "$(cat "$TMP/key-check-fails/etc/keys/history.key")" = "OLDKEY" ] && echo true || echo false)" \
  "a failing key check (daemon error) does not replace the existing key"
check_true "$(case "$out" in *"Back it up"*) echo false;; *) echo true;; esac)" \
  "and no fresh-key announcement is printed"
check_true "$(case "$out" in *"could not"*) echo false;; *) echo true;; esac)" \
  "and no failure is reported, as the key was found"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "and the install exits 0 (rc=$rc)"

# --- #1426: the single key helper failing at docker level is named ---------
mkdir -p "$TMP/key-helper-docker-fails/etc/keys"
printf OLDKEY >"$TMP/key-helper-docker-fails/etc/keys/history.key"
ARGS=(); ENV_VARS=(STUB_KEY_RC=125); WITH_DOCKER=true
run key-helper-docker-fails
check_true "$([ "$(cat "$TMP/key-helper-docker-fails/etc/keys/history.key")" = "OLDKEY" ] && echo true || echo false)" \
  "a key helper that fails at docker level leaves the existing key alone"
check_true "$(case "$out" in *"could not check for or create a history encryption key in mikroview-etc"*"exited 125"*"nothing in the volume was changed"*) echo true;; *) echo false;; esac)" \
  "and the failure names the exit code and says nothing in the volume was changed"
check_true "$(case "$out" in *"Back it up"*) echo false;; *) echo true;; esac)" \
  "and no fresh-key announcement is printed"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "and the install goes on to the run line (rc=$rc)"

# --- #1426 O1-R4 break attempt: odd-but-present keys are never replaced ----
# A key that is a dangling symlink (test -e is false for it), a zero-byte
# file, a file nobody can read, or a key inside a directory nobody can
# search must each come through an upgrade run with its bytes (or link)
# exactly as they were -- "present" is not the same as "test -e passes".
mkdir -p "$TMP/odd-dangling/etc/keys" "$TMP/odd-empty/etc/keys" "$TMP/odd-locked/etc/keys" "$TMP/odd-lockeddir/etc/keys"
ln -s /nonexistent/elsewhere.key "$TMP/odd-dangling/etc/keys/history.key"
: >"$TMP/odd-empty/etc/keys/history.key"
printf OLDKEY >"$TMP/odd-locked/etc/keys/history.key"; chmod 000 "$TMP/odd-locked/etc/keys/history.key"
printf OLDKEY >"$TMP/odd-lockeddir/etc/keys/history.key"; chmod 000 "$TMP/odd-lockeddir/etc/keys"
for odd in odd-dangling odd-empty odd-locked odd-lockeddir; do
  ARGS=(); ENV_VARS=(); WITH_DOCKER=true
  run "$odd"
  chmod 700 "$TMP/$odd/etc/keys"; chmod 600 "$TMP/$odd/etc/keys/history.key" 2>/dev/null || true
  K="$TMP/$odd/etc/keys/history.key"
  case "$odd" in
    odd-dangling) same="$([ -L "$K" ] && [ "$(readlink "$K")" = "/nonexistent/elsewhere.key" ] && echo true || echo false)" ;;
    odd-empty) same="$([ -f "$K" ] && [ ! -s "$K" ] && echo true || echo false)" ;;
    *) same="$([ "$(cat "$K")" = "OLDKEY" ] && echo true || echo false)" ;;
  esac
  check_true "$same" "$odd: the existing key is left exactly as it was by an upgrade run"
  check_true "$(case "$out" in *"a key now lives"*) echo false;; *) echo true;; esac)" \
    "$odd: and no fresh-key announcement is printed"
done

# --- FIX-C1: the key is never readable by group or others -------------------
# keys_left <label>: what the keys folder holds, one name per line.
keys_left() { ls -A "$TMP/$1/etc/keys" 2>/dev/null || true; }
mode_of() { stat -c %a "$1" 2>/dev/null || echo none; }
# private_log <file>: true when the log has lines and every mode in it is
# free of group and other bits.
private_log() {
  if [ -s "$1" ] && awk '{ if ($1 % 100 != 0) bad = 1 } END { exit bad }' "$1"; then echo true; else echo false; fi
}
# never_open <file>: true when no mode in the (possibly absent) log has
# group or other bits.
never_open() {
  if [ ! -e "$1" ] || awk '{ if ($1 % 100 != 0) bad = 1 } END { exit bad }' "$1"; then echo true; else echo false; fi
}
announced() { printf '%s\n' "$1" | grep -c 'a key now lives' || true; }
exit_of_helper() { printf '%s' "$1" | sed -n 's/.*exited \([0-9][0-9]*\).*/\1/p' | head -n1; }

# A fresh install: complete, private, handed to uid 1000 while still private.
mkdir -p "$TMP/key-private"
ARGS=(); ENV_VARS=(STUB_CHOWN_LOG="$TMP/key-private/chown.log" STUB_PROBE_LOG="$TMP/key-private/probe.log"); WITH_DOCKER=true
run key-private
K="$TMP/key-private/etc/keys/history.key"
check_true "$([ -f "$K" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && echo true || echo false)" \
  "a fresh install leaves a 45-byte key with mode 600"
check_true "$(private_log "$TMP/key-private/chown.log")" \
  "the key was mode 600 at the moment it was given to uid 1000"
check_true "$(never_open "$TMP/key-private/probe.log")" \
  "no file in keys/ was group- or other-accessible at any step the helper took"
check_true "$([ "$(keys_left key-private)" = "history.key" ] && echo true || echo false)" \
  "nothing but history.key is left in keys/"
check_true "$([ "$(announced "$out")" = "1" ] && [ "$rc" -eq 0 ] && echo true || echo false)" \
  "the key is announced once and the install exits 0 (rc=$rc)"
check_true "$([ "$(mode_of "$TMP/key-private/etc/keys")" = "755" ] && echo true || echo false)" \
  "keys/ itself keeps the mode a fresh install gives it (755 under umask 022), so uid 1000 can reach it"

# chown refused: no key, no temp file, no announcement, on to the run line.
mkdir -p "$TMP/key-chown-refused"
ARGS=(); ENV_VARS=(STUB_CHOWN_RC=1 STUB_PROBE_LOG="$TMP/key-chown-refused/probe.log"); WITH_DOCKER=true
run key-chown-refused
check_true "$([ ! -e "$TMP/key-chown-refused/etc/keys/history.key" ] && echo true || echo false)" \
  "a refused chown leaves no history.key"
check_true "$([ -z "$(keys_left key-chown-refused)" ] && echo true || echo false)" \
  "and no temp file or other key material in keys/"
check_true "$(never_open "$TMP/key-chown-refused/probe.log")" \
  "and nothing in keys/ was group- or other-accessible at any step"
check_true "$(case "$out" in *"could not check for or create"*) echo true;; *) echo false;; esac)" \
  "and the failure message is printed"
check_true "$([ "$(announced "$out")" = "0" ] && echo true || echo false)" "and nothing is announced"
helper_rc="$(exit_of_helper "$out")"
check_true "$([ -n "$helper_rc" ] && [ "$helper_rc" != "0" ] && [ "$helper_rc" != "3" ] && echo true || echo false)" \
  "and the helper's exit code is neither 0 nor 3 (was ${helper_rc:-none})"
check_true "$(case "$calls" in *"run -d --name mikroview"*) echo true;; *) echo false;; esac)" \
  "and the install goes on to the run line"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "and exits 0 (rc=$rc)"
# Run again after chown works: the key is made and announced.
mkdir -p "$TMP/key-chown-works-again"
cp -a "$TMP/key-chown-refused/etc" "$TMP/key-chown-works-again/etc"
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run key-chown-works-again
K="$TMP/key-chown-works-again/etc/keys/history.key"
check_true "$([ -f "$K" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && [ "$(announced "$out")" = "1" ] && echo true || echo false)" \
  "a later run, with chown working, makes the key and announces it"

# chmod refused: the same -- unless the helper never needed chmod at all
# (a key created private from the start), in which case the key is made
# and chmod was never asked.
mkdir -p "$TMP/key-chmod-refused"
ARGS=(); ENV_VARS=(STUB_CHMOD_RC=1 STUB_CHMOD_LOG="$TMP/key-chmod-refused/chmod.log"); WITH_DOCKER=true
run key-chmod-refused
K="$TMP/key-chmod-refused/etc/keys/history.key"
if [ -e "$K" ]; then
  check_true "$([ ! -s "$TMP/key-chmod-refused/chmod.log" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && [ "$(announced "$out")" = "1" ] && echo true || echo false)" \
    "a key made while chmod is refused is only made without asking chmod, and is 45 bytes, mode 600"
else
  check_true "$([ -z "$(keys_left key-chmod-refused)" ] && [ "$(announced "$out")" = "0" ] && [ "$rc" -eq 0 ] && echo true || echo false)" \
    "a refused chmod leaves no history.key and no temp file, announces nothing, and the install goes on"
fi

# A short or failed read of random bytes publishes nothing.
printf 'short' >"$TMP/short-random.bin"
for rnd in short-random.bin does-not-exist.bin; do
  lbl="key-random-${rnd%%.*}"
  mkdir -p "$TMP/$lbl"
  ARGS=(); ENV_VARS=(STUB_URANDOM="$TMP/$rnd"); WITH_DOCKER=true
  run "$lbl"
  check_true "$([ ! -e "$TMP/$lbl/etc/keys/history.key" ] && [ -z "$(keys_left "$lbl")" ] && echo true || echo false)" \
    "$rnd: a short or failed random read leaves no history.key and no temp file"
  check_true "$(case "$out" in *"could not check for or create"*) echo true;; *) echo false;; esac)" \
    "$rnd: and the failure message is printed"
  check_true "$([ "$(announced "$out")" = "0" ] && [ "$rc" -eq 0 ] && echo true || echo false)" \
    "$rnd: and nothing is announced (rc=$rc)"
  # The failure text must stay true: where it says nothing was changed,
  # keys/ holds nothing.
  check_true "$(case "$out" in *"nothing in the volume was changed"*) [ -z "$(keys_left "$lbl")" ] && echo true || echo false;; *) echo true;; esac)" \
    "$rnd: a failure that claims nothing in the volume was changed leaves keys/ empty"
done

# Killed before publishing: a stray private temp file does not stop the next run.
mkdir -p "$TMP/key-stray-temp/etc/keys"
printf 'partial' >"$TMP/key-stray-temp/etc/keys/.history.key.tmp-stray"; chmod 600 "$TMP/key-stray-temp/etc/keys/.history.key.tmp-stray"
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run key-stray-temp
K="$TMP/key-stray-temp/etc/keys/history.key"
check_true "$([ -f "$K" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && [ "$(announced "$out")" = "1" ] && echo true || echo false)" \
  "a stray temp file from a killed run does not stop the next run making a key"

# Killed after publishing: the key is complete and private, and is left alone.
mkdir -p "$TMP/key-after-publish/etc/keys"
head -c 32 /dev/zero | base64 >"$TMP/key-after-publish/etc/keys/history.key"; chmod 600 "$TMP/key-after-publish/etc/keys/history.key"
printf 'partial' >"$TMP/key-after-publish/etc/keys/.history.key.tmp-stray"; chmod 600 "$TMP/key-after-publish/etc/keys/.history.key.tmp-stray"
before_key="$(cat "$TMP/key-after-publish/etc/keys/history.key")"
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run key-after-publish
K="$TMP/key-after-publish/etc/keys/history.key"
check_true "$([ "$(cat "$K")" = "$before_key" ] && [ "$(mode_of "$K")" = "600" ] && [ "$(announced "$out")" = "0" ] && [ "$rc" -eq 0 ] && echo true || echo false)" \
  "a published key left by a killed run keeps its bytes and mode, and is not announced again"

# No hard links on the filesystem: a key is still made, private from the start.
mkdir -p "$TMP/key-no-links"
ARGS=(); ENV_VARS=(STUB_LN_RC=1 STUB_CHOWN_LOG="$TMP/key-no-links/chown.log" STUB_PROBE_LOG="$TMP/key-no-links/probe.log"); WITH_DOCKER=true
run key-no-links
K="$TMP/key-no-links/etc/keys/history.key"
check_true "$([ -f "$K" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && [ "$(announced "$out")" = "1" ] && [ "$rc" -eq 0 ] && echo true || echo false)" \
  "with hard links refused a 45-byte mode 600 key is still made and announced once"
check_true "$([ "$(keys_left key-no-links)" = "history.key" ] && echo true || echo false)" \
  "and nothing else is left in keys/"
check_true "$(private_log "$TMP/key-no-links/chown.log")" \
  "and the key was mode 600 when it was given to uid 1000"
check_true "$(never_open "$TMP/key-no-links/probe.log")" \
  "and nothing in keys/ was group- or other-accessible at any step"

# No hard links, and the last step on the published name is refused: the
# key this run put there goes again.
ARGS=(); ENV_VARS=(STUB_LN_RC=1 STUB_CHOWN_FINAL_RC=1); WITH_DOCKER=true
run key-no-links-chown-refused
check_true "$([ -z "$(keys_left key-no-links-chown-refused)" ] && echo true || echo false)" \
  "with hard links refused, a failed last step leaves no history.key and no temp file"
check_true "$(case "$out" in *"could not check for or create"*) [ "$(announced "$out")" = "0" ] && echo true || echo false;; *) echo false;; esac)" \
  "and the failure message is printed and nothing is announced"

# An existing key is never tightened, whoever owns it: 0644 stays 0644.
mkdir -p "$TMP/key-existing-644/etc/keys"
head -c 32 /dev/zero | base64 >"$TMP/key-existing-644/etc/keys/history.key"; chmod 644 "$TMP/key-existing-644/etc/keys/history.key"
before_key="$(cat "$TMP/key-existing-644/etc/keys/history.key")"
ARGS=(); ENV_VARS=(); WITH_DOCKER=true
run key-existing-644
K="$TMP/key-existing-644/etc/keys/history.key"
check_true "$([ "$(cat "$K")" = "$before_key" ] && [ "$(mode_of "$K")" = "644" ] && [ "$(announced "$out")" = "0" ] && echo true || echo false)" \
  "an existing 0644 key keeps its bytes and its mode"

# Two installers at once: one key published, the loser changes nothing and
# announces nothing. Both are held at chown until both have made their
# temp file (or a short deadline passes), then released together.
two="$TMP/two-installers"; mkdir -p "$two/reached" "$two/etc"
for n in a b; do
  stub_bin "$two/$n" true
  : >"$two/$n/docker-calls.log"
  ( env -i PATH="$two/$n" DOCKER_LOG="$two/$n/docker-calls.log" STUB_ETC="$two/etc" \
      STUB_CHOWN_GO="$two/go" STUB_CHOWN_REACHED_DIR="$two/reached" \
      "$(command -v sh)" "$INSTALL" >"$two/$n.out" 2>&1; echo $? >"$two/$n.rc" ) &
done
for _ in $(seq 1 50); do
  [ "$(ls "$two/reached" | wc -l)" -ge 2 ] && break
  sleep 0.1
done
: >"$two/go"
for _ in $(seq 1 300); do
  [ -e "$two/a.rc" ] && [ -e "$two/b.rc" ] && break
  sleep 0.1
done
wait || true
K="$two/etc/keys/history.key"
check_true "$([ -e "$two/a.rc" ] && [ -e "$two/b.rc" ] && [ "$(cat "$two/a.rc")" = "0" ] && [ "$(cat "$two/b.rc")" = "0" ] && echo true || echo false)" \
  "both installers finish and exit 0"
check_true "$([ -f "$K" ] && [ "$(wc -c <"$K")" -eq 45 ] && [ "$(mode_of "$K")" = "600" ] && echo true || echo false)" \
  "one complete mode 600 key is published"
check_true "$([ "$(ls -A "$two/etc/keys")" = "history.key" ] && echo true || echo false)" \
  "the loser's temp file is gone: only history.key is in keys/"
check_true "$([ "$(cat "$two/a.out" "$two/b.out" | grep -c 'a key now lives')" = "1" ] && echo true || echo false)" \
  "the key is announced exactly once between the two"

# --- missing docker refuses plainly with a non-zero exit -------------------
ARGS=(); ENV_VARS=(); WITH_DOCKER=false
run missing-docker
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "no docker on PATH exits non-zero (rc=$rc)"
check_true "$(case "$out" in *"docker is not installed"*) echo true;; *) echo false;; esac)" \
  "and says plainly that docker is not installed"

echo
if [ "$fails" -ne 0 ]; then
  echo "install.test.sh: $fails check(s) failed"
  exit 1
fi
echo "install.test.sh: all checks passed"
