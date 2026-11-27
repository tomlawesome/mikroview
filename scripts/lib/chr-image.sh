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
# Overridable so the download-failure path can actually be exercised.
BASE_URL="${MVCHR_BASE_URL:-https://download.mikrotik.com/routeros}"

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
  mkdir -p "$CHR_DIR"
  local zip="$CHR_DIR/chr-$CHR_VERSION.img.zip"
  local img="$CHR_DIR/chr-$CHR_VERSION.img"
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
    if ! unzip -oq "$zip" -d "$CHR_DIR"; then
      rm -f "$zip"
      log "the downloaded CHR archive is not a readable zip -- removed, so the next run fetches it again"
      return 1
    fi
    if [ ! -f "$img" ]; then
      log "the CHR archive unpacked without producing $img"
      return 1
    fi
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
