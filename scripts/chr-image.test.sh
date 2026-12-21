#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1524: scripts/lib/chr-image.sh is the one copy of the CHR image
# download. Two cases: the outer retry loop (#929) survives two failed curl
# calls and succeeds on the third, and the CHR version is declared once.
# curl and unzip are stubs on PATH; nothing touches the network.
# #1615: the image is checked against a committed sha256 before it is
# unpacked, and MVCHR_BASE_URL is ignored in CI. The stub cases run against
# a copy of the library next to a checksum file of their own (version 9.9.9),
# since the stub "image" cannot match the real one's hash.
# CHR_RETRY_PAUSE=0 keeps the pause between attempts from sleeping.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/lib/chr-image.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

# --- one declaration of the version -------------------------------------
# Pattern assembled so this file does not itself contain the literal.
ver_re="7.23"".3"
n="$(grep -rn "$ver_re" "$HERE" | wc -l)"
check_true "$([ "$n" -eq 1 ] && echo true || echo false)" \
  "grep -rn on the pinned CHR version in scripts finds exactly one line (found $n)"

# --- the committed checksum is real ------------------------------------
want_sha="$(env -u CI bash -c 'log() { :; }; source "$1"; chr_expected_sha' _ "$LIB" 2>/dev/null)"
check_true "$([[ "$want_sha" =~ ^[0-9a-f]{64}$ ]] && echo true || echo false)" \
  "the pinned CHR version has a committed 64-hex sha256"

# --- retry loop ---------------------------------------------------------
mkdir -p "$TMP/bin" "$TMP/cache" "$TMP/fakelib"
cp "$LIB" "$TMP/fakelib/chr-image.sh"
FAKE_SHA="$(printf 'fake zip' | sha256sum | cut -d' ' -f1)"
printf '%s\n' "$FAKE_SHA" >"$TMP/fakelib/chr-9.9.9.sha256"
LIB="$TMP/fakelib/chr-image.sh"
cat >"$TMP/bin/curl" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$TMP/curl.args"
n=\$(cat "$TMP/curl.count" 2>/dev/null || echo 0)
n=\$((n + 1))
echo "\$n" >"$TMP/curl.count"
[ "\$n" -lt 3 ] && exit 56
out=""
while [ \$# -gt 0 ]; do
  [ "\$1" = "-o" ] && out="\$2"
  shift
done
printf 'fake zip' >"\$out"
STUB
# unzip stub: "unpacks" by creating the .img the download expects.
cat >"$TMP/bin/unzip" <<STUB
#!/usr/bin/env bash
touch "$TMP/unzip.called"
dir=""; zip=""
while [ \$# -gt 0 ]; do
  case "\$1" in -d) dir="\$2"; shift ;; -*) ;; *) zip="\$1" ;; esac
  shift
done
base="\$(basename "\$zip" .zip)"
printf 'fake img' >"\$dir/\$base"
STUB
chmod +x "$TMP/bin/curl" "$TMP/bin/unzip"

rc=0
out="$(
  env -u CI PATH="$TMP/bin:$PATH" CHR_VERSION=9.9.9 CHR_DIR="$TMP/cache" CHR_RETRY_PAUSE=0 \
    bash -c '
      log() { printf "%s\n" "$*" >&2; }
      source "$1" || exit 90
      chr_image
    ' _ "$LIB" 2>"$TMP/err"
)" || rc=$?

calls="$(cat "$TMP/curl.count" 2>/dev/null || echo 0)"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" \
  "chr_image succeeds on the third attempt (exit $rc)"
check_true "$([ "$calls" -eq 3 ] && echo true || echo false)" \
  "exactly three curl calls (got $calls)"
check_true "$([ -n "$out" ] && [ -f "$out" ] && echo true || echo false)" \
  "chr_image prints the path of the unpacked image ($out)"

# --- checksum mismatch fails closed -----------------------------------
rm -f "$TMP/unzip.called"
printf '%s\n' "$(printf 'something else' | sha256sum | cut -d' ' -f1)" >"$TMP/fakelib/chr-9.9.9.sha256"
rc=0
env -u CI PATH="$TMP/bin:$PATH" CHR_VERSION=9.9.9 CHR_DIR="$TMP/cache2" CHR_RETRY_PAUSE=0 \
  bash -c 'log() { printf "%s\n" "$*" >&2; }; source "$1" || exit 90; chr_image' _ "$LIB" \
  >/dev/null 2>"$TMP/err2" || rc=$?
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "a checksum mismatch fails (exit $rc)"
check_true "$([ ! -e "$TMP/unzip.called" ] && echo true || echo false)" "the archive is not unpacked after a mismatch"
check_true "$([ ! -e "$TMP/cache2/chr-9.9.9.img" ] && [ ! -e "$TMP/cache2/chr-9.9.9.img.zip" ] && echo true || echo false)" \
  "no image and no zip are left after a mismatch"
check_true "$(grep -q 'does not match' "$TMP/err2" && echo true || echo false)" "the mismatch is reported"

# --- no committed checksum fails closed, before any download -----------
rm -f "$TMP/fakelib/chr-9.9.9.sha256" "$TMP/curl.args"
rc=0
env -u CI PATH="$TMP/bin:$PATH" CHR_VERSION=9.9.9 CHR_DIR="$TMP/cache3" CHR_RETRY_PAUSE=0 \
  bash -c 'log() { printf "%s\n" "$*" >&2; }; source "$1" || exit 90; chr_image' _ "$LIB" \
  >/dev/null 2>"$TMP/err3" || rc=$?
check_true "$([ "$rc" -ne 0 ] && [ ! -e "$TMP/curl.args" ] && echo true || echo false)" \
  "a version with no committed sha256 fails without downloading (exit $rc)"

# --- MVCHR_BASE_URL: honoured outside CI, ignored in CI ----------------
printf '%s\n' "$FAKE_SHA" >"$TMP/fakelib/chr-9.9.9.sha256"
url_used() {  # url_used <CI value, or empty for unset> -> the URL curl got
  rm -f "$TMP/curl.args"
  local ci=(-u CI)
  [ -n "$1" ] && ci=(CI="$1")
  env "${ci[@]}" PATH="$TMP/bin:$PATH" CHR_VERSION=9.9.9 CHR_DIR="$TMP/cache-url-$RANDOM" \
    CHR_RETRY_PAUSE=0 MVCHR_BASE_URL=http://base.example.test/x \
    bash -c 'log() { :; }; source "$1"; chr_image >/dev/null' _ "$LIB" >/dev/null 2>&1
  grep -o 'http[^ ]*' "$TMP/curl.args" | head -n 1
}
check_true "$(url_used "" | grep 'base.example.test' >/dev/null && echo true || echo false)" \
  "outside CI MVCHR_BASE_URL is honoured"
check_true "$(url_used true | grep 'download.mikrotik.com' >/dev/null && echo true || echo false)" \
  "in CI MVCHR_BASE_URL is ignored"

if [ "$fails" -ne 0 ]; then
  echo "chr-image.test.sh: $fails failure(s)" >&2
  sed 's/^/  stderr: /' "$TMP/err" >&2 || true
  exit 1
fi
echo "chr-image.test.sh: all passed"
