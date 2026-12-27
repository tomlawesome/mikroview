# SPDX-License-Identifier: AGPL-3.0-only
# shellcheck shell=bash
#
# Sourced, not executed. The one copy of how MikroTik's CHR image is
# fetched, cached, copied and waited on (#1524); live-routeros.sh,
# routeros-chr-boot.sh and live-blocklist-chr.sh source it. Each keeps its
# own "up", because how the VM is started differs (container vs bare QEMU).
#
# The caller must set REPO (repo root) before calling chr_wait_ready.
# CHR_RETRY_PAUSE (seconds, default 10) is the pause between download
# attempts; the test overrides it so it does not sleep.

CHR_VERSION="${CHR_VERSION:-7.23.3}"
CHR_DIR="${CHR_DIR:-/tmp/mikroview-chr}"
# Overridable so the download-failure path can actually be exercised, but
# only outside CI (#1615): a web or API pipeline lets whoever starts it set
# variables, and this image is booted in a job that holds an api token.
# $CI is set by GitLab in every job, so there the overrides are ignored.
_CHR_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -n "${CI:-}" ]; then
  if [ -n "${MVCHR_BASE_URL:-}${CHR_SHA256:-}" ]; then
    printf '%s\n' "ignoring MVCHR_BASE_URL and CHR_SHA256: not honoured in CI" >&2
  fi
  BASE_URL="https://download.mikrotik.com/routeros"
  CHR_SHA256=""
else
  BASE_URL="${MVCHR_BASE_URL:-https://download.mikrotik.com/routeros}"
fi

# chr_expected_sha prints the committed sha256 of the pinned image's zip
# (#1615): lib/chr-<version>.sha256, or, outside CI only, $CHR_SHA256 for a
# version with no committed file (trying a newer RouterOS locally). Fails
# when there is none: an unpinned image is not fetched.
chr_expected_sha() {
  local f="$_CHR_LIB_DIR/chr-$CHR_VERSION.sha256" sha=""
  if [ -n "${CHR_SHA256:-}" ]; then
    sha="$CHR_SHA256"
  elif [ -f "$f" ]; then
    sha="$(grep -v '^#' "$f" | head -n 1 | tr -d '[:space:]')"
  fi
  if ! [[ "$sha" =~ ^[0-9a-f]{64}$ ]]; then
    log "no committed sha256 for CHR $CHR_VERSION ($f) -- refusing to fetch an unchecked image"
    return 1
  fi
  printf '%s\n' "$sha"
}

if ! declare -F log >/dev/null; then
  log() { printf '%s\n' "$*" >&2; }
fi

# chr_image downloads and unpacks MikroTik's image into the cache and
# prints its path. It is never committed: it is 45MiB of someone else's
# binary, and it is one HTTP request to get a fresh one.
#
# Every step is checked and a failed download deleted rather than left in
# the cache: a truncated zip would otherwise fail in unzip, leave no .img,
# start the qemu container with no disk, and surface as "connection
# refused" on the serial port, far from the real cause.
chr_image() {
  # The default cache is in /tmp, where another local user could plant an
  # image and its marker: use only a real folder of ours that others cannot
  # write to. An older 755 folder of ours keeps working (not group/other-writable).
  if [ -L "$CHR_DIR" ]; then
    log "CHR_DIR $CHR_DIR is a symlink -- refusing to use it"
    return 1
  fi
  [ -d "$CHR_DIR" ] || (umask 077 && mkdir -p "$CHR_DIR") || return 1
  if [ "$(stat -c %u "$CHR_DIR")" != "$(id -u)" ]; then
    log "CHR_DIR $CHR_DIR is not owned by the current user -- refusing to use it"
    return 1
  fi
  local mode
  mode="$(stat -c %a "$CHR_DIR")"
  if [ $(( 8#$mode & 8#022 )) -ne 0 ]; then
    log "CHR_DIR $CHR_DIR is writable by group or others (mode $mode) -- refusing to use it; delete it and run again: it is only a download cache"
    return 1
  fi
  local zip="$CHR_DIR/chr-$CHR_VERSION.img.zip"
  local img="$CHR_DIR/chr-$CHR_VERSION.img"
  local want
  want="$(chr_expected_sha)" || return 1
  # An unpacked image counts only if it came from a zip that passed the
  # check (the marker records which); anything else is fetched afresh.
  if [ -f "$img" ] && [ "$(cat "$img.sha256" 2>/dev/null)" != "$want" ]; then
    log "cached CHR $CHR_VERSION image has no matching checksum record -- discarding it"
    rm -f "$img" "$img.sha256" "$zip"
  fi
  if [ ! -f "$img" ]; then
    log "downloading CHR $CHR_VERSION"
    # -C - and --retry-all-errors, not just --retry: download.mikrotik.com
    # resets the connection partway through the ~43 MB image (curl exit
    # 56), which plain --retry does not cover. The server answers Range
    # requests with 206, so -C - resumes at the byte it stopped at.
    #
    # The reset still lands inside curl's own --retry budget often enough
    # (#929, two hosts) that one invocation is not a sure thing, so there
    # is an outer loop: up to three whole attempts, a pause between them,
    # each resuming from whatever the last left in $zip. Three failures in
    # a row is a real failure, reported as one by the callers rather than
    # as an exercise failure, since RouterOS itself was never reached.
    # The zip is removed once all attempts are exhausted.
    local ok=0
    local attempt=1
    while [ "$attempt" -le 3 ]; do
      if curl -fsS -C - --retry 10 --retry-delay 3 --retry-all-errors \
        -o "$zip" "$BASE_URL/$CHR_VERSION/chr-$CHR_VERSION.img.zip"; then
        ok=1
        break
      fi
      log "downloading CHR $CHR_VERSION from $BASE_URL failed (attempt $attempt/3)"
      attempt=$((attempt + 1))
      [ "$attempt" -le 3 ] && sleep "${CHR_RETRY_PAUSE:-10}"
    done
    if [ "$ok" -ne 1 ]; then
      rm -f "$zip"
      log "downloading CHR $CHR_VERSION from $BASE_URL failed after 3 attempts -- this fixture needs to reach download.mikrotik.com"
      return 1
    fi
    # Fail closed (#1615): checked before the archive is opened, let alone
    # booted. A mismatch deletes the file so it is never resumed or reused.
    local got
    got="$(sha256sum "$zip" | cut -d' ' -f1)"
    if [ "$got" != "$want" ]; then
      rm -f "$zip"
      log "CHR $CHR_VERSION archive sha256 $got does not match the committed $want -- removed, not unpacked"
      return 1
    fi
    if ! unzip -oq "$zip" -d "$CHR_DIR"; then
      rm -f "$zip"
      log "the downloaded CHR archive is not a readable zip -- removed, so the next run fetches it again"
      return 1
    fi
    if [ ! -f "$img" ]; then
      log "the CHR archive unpacked without producing $img"
      return 1
    fi
    printf '%s\n' "$want" >"$img.sha256"
  fi
  printf '%s\n' "$img"
}

# chr_scratch_path prints where the per-run writable copy lives.
chr_scratch_path() {
  printf '%s\n' "$CHR_DIR/run-$CHR_VERSION.img"
}

# chr_scratch_copy <pristine image> copies it to the scratch path. Every
# run starts from the pristine image: a fixture that inherits the previous
# run's config passes because of something the change under test did not do.
chr_scratch_copy() {
  cp -f "$1" "$(chr_scratch_path)"
}

# chr_wait_ready waits for the serial console to answer. The listener is
# ready slightly after the VM process or container is, and connecting into
# that gap yields a socket that accepts and then says nothing, which reads
# as a hung boot.
chr_wait_ready() {
  sleep 6
  python3 "$REPO/scripts/live-routeros-console.py" --port "$SERIAL_PORT" \
    ':put [/system resource get version]' >/dev/null
}
