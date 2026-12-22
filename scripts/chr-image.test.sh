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
# The folders made here stand for private ones; the permission cases set
# their own modes.
umask 022
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/lib/chr-image.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

# --- one declaration of the version -------------------------------------
# The version is read from the library, not held here, so a routine bump of
# the pin does not touch this file (#1606 D-T1). declared_once <scripts dir>
# prints "ok" or the reason: the library must declare a default, its literal
# must appear on no other non-comment line outside the *.test.sh files, and
# no other script may declare any CHR_VERSION default, of whatever version
# (a ${CHR_VERSION:-x}, ${CHR_VERSION:=x} or plain CHR_VERSION=<number>).
lib_version() { # lib_version <lib file>
  sed -n 's/^CHR_VERSION="${CHR_VERSION:-\([^}"]*\)}"$/\1/p' "$1"
}
declared_once() { # declared_once <scripts dir>
  local dir="$1" ver n others
  ver="$(lib_version "$dir/lib/chr-image.sh")"
  [ -n "$ver" ] || { echo "the library declares no CHR_VERSION default"; return; }
  # find, not grep --include: CI's grep is busybox's, which has no --include.
  n="$(find "$dir" -name '*.sh' ! -name '*.test.sh' -exec grep -HnF -- "$ver" {} + | grep -vE '^[^:]*:[0-9]+:[[:space:]]*#' | wc -l)"
  [ "$n" -eq 1 ] || { echo "the pinned version $ver is on $n non-comment lines, not one"; return; }
  others="$(find "$dir" -name '*.sh' ! -name '*.test.sh' ! -name chr-image.sh -exec grep -HnE \
    '(\$\{CHR_VERSION:?[-=]|^[[:space:]]*(export[[:space:]]+)?CHR_VERSION=["'"'"']?[0-9])' {} + |
    grep -vE '^[^:]*:[0-9]+:[[:space:]]*#' || true)"
  [ -z "$others" ] || { echo "another script declares a CHR_VERSION default: $others"; return; }
  echo ok
}
got="$(declared_once "$HERE")"
check_true "$([ "$got" = ok ] && echo true || echo false)" "the CHR version is declared once, in the library ($got)"
ver="$(lib_version "$LIB")"
check_true "$([[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && echo true || echo false)" "the library's version reads as x.y.z ($ver)"

# The check itself, on a temporary copy: a routine bump passes, and a second
# script declaring a default fails (the same version, or a different one).
copy_scripts() { # copy_scripts <name>
  rm -rf "${TMP:?}/$1"
  mkdir -p "$TMP/$1/lib"
  cp "$HERE"/lib/*.sh "$TMP/$1/lib/"
  cp "$HERE"/*.sh "$TMP/$1/"
}
copy_scripts bumped
sed -i "s/$ver/99.88.77/g" "$TMP/bumped/lib/chr-image.sh" "$TMP"/bumped/*.sh
check_true "$([ "$(declared_once "$TMP/bumped")" = ok ] && echo true || echo false)" "a routine version bump still passes ($(declared_once "$TMP/bumped"))"
copy_scripts second-other
printf '%s\n' 'CHR_VERSION="${CHR_VERSION:-1.2.3}"' >>"$TMP/second-other/live-routeros.sh"
check_true "$([ "$(declared_once "$TMP/second-other")" != ok ] && echo true || echo false)" "a second script defaulting CHR_VERSION to another version fails"
copy_scripts second-same
printf '%s\n' 'CHR_VERSION="${CHR_VERSION:-'"$ver"'}"' >>"$TMP/second-same/live-routeros.sh"
check_true "$([ "$(declared_once "$TMP/second-same")" != ok ] && echo true || echo false)" "a second script defaulting CHR_VERSION to the same version fails"
copy_scripts second-plain
printf '%s\n' 'export CHR_VERSION=7.1.1' >>"$TMP/second-plain/routeros-chr-boot.sh"
check_true "$([ "$(declared_once "$TMP/second-plain")" != ok ] && echo true || echo false)" "a plain CHR_VERSION=<number> in another script fails"
copy_scripts passthrough
printf '%s\n' 'export CHR_VERSION="$candidate"' >>"$TMP/passthrough/routeros-chr-boot.sh"
check_true "$([ "$(declared_once "$TMP/passthrough")" = ok ] && echo true || echo false)" "passing a variable through as CHR_VERSION is not a default"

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

# --- #1578 a:D-X1: the cache folder is private to this user ------------
# The default cache is in /tmp, where another local user could plant an image
# and its marker. chr_image creates CHR_DIR mode 0700 and refuses a symlink, a
# folder owned by someone else, and one writable by group or others: non-zero,
# a message naming the folder and the fault, no download, nothing on stdout.
printf '%s\n' "$FAKE_SHA" >"$TMP/fakelib/chr-9.9.9.sha256"
dir_try() {  # dir_try <dir>: sets rc, dir_out, dir_err; leaves curl.args if curl ran
  rm -f "$TMP/curl.args"
  rc=0
  dir_out="$(env -u CI PATH="$TMP/bin:$PATH" CHR_VERSION=9.9.9 CHR_DIR="$1" CHR_RETRY_PAUSE=0 \
    bash -c 'umask 022; log() { printf "%s\n" "$*" >&2; }; source "$1" || exit 90; chr_image' _ "$LIB" 2>"$TMP/dir.err")" || rc=$?
  dir_err="$(cat "$TMP/dir.err")"
}
refused() {  # refused <dir> <fault regex> <label>
  check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "$3: exits non-zero (exit $rc)"
  check_true "$([ ! -e "$TMP/curl.args" ] && echo true || echo false)" "$3: nothing is downloaded"
  check_true "$([ -z "$dir_out" ] && echo true || echo false)" "$3: no image path is printed (got [$dir_out])"
  check_true "$([[ "$dir_err" == *"$1"* ]] && echo true || echo false)" "$3: the message names the folder (got [$dir_err])"
  check_true "$(printf '%s' "$dir_err" | grep -iE "$2" >/dev/null && echo true || echo false)" "$3: the message says what is wrong (got [$dir_err])"
}

dir_try "$TMP/new-cache"
mode="$(stat -c %a "$TMP/new-cache" 2>/dev/null || echo none)"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a missing cache folder is created and used (exit $rc)"
check_true "$([ "$mode" = 700 ] && echo true || echo false)" "a folder chr_image creates is mode 0700 (got $mode)"

mkdir -p "$TMP/own-cache"
chmod 700 "$TMP/own-cache"
printf 'fake img' >"$TMP/own-cache/chr-9.9.9.img"
printf '%s\n' "$FAKE_SHA" >"$TMP/own-cache/chr-9.9.9.img.sha256"
dir_try "$TMP/own-cache"
check_true "$([ "$rc" -eq 0 ] && [ "$dir_out" = "$TMP/own-cache/chr-9.9.9.img" ] && [ ! -e "$TMP/curl.args" ] && echo true || echo false)" \
  "an existing private folder of our own works as today, cached image reused (exit $rc, got [$dir_out])"

mkdir -p "$TMP/real-cache"
chmod 700 "$TMP/real-cache"
ln -s "$TMP/real-cache" "$TMP/link-cache"
dir_try "$TMP/link-cache"
refused "$TMP/link-cache" 'symlink|symbolic' "CHR_DIR is a symlink to a private folder"

mkdir -p "$TMP/group-cache"
chmod 775 "$TMP/group-cache"
dir_try "$TMP/group-cache"
refused "$TMP/group-cache" 'writable|write|permission|mode' "CHR_DIR is group-writable"

mkdir -p "$TMP/other-cache"
chmod 757 "$TMP/other-cache"
dir_try "$TMP/other-cache"
refused "$TMP/other-cache" 'writable|write|permission|mode' "CHR_DIR is writable by others"

if [ "$(id -u)" -eq 0 ]; then
  echo "  skip CHR_DIR owned by someone else: running as root, so no folder here can belong to another user"
else
  dir_try /usr
  refused /usr 'owner|owned' "CHR_DIR is owned by another user"
fi

if [ "$fails" -ne 0 ]; then
  echo "chr-image.test.sh: $fails failure(s)" >&2
  sed 's/^/  stderr: /' "$TMP/err" >&2 || true
  exit 1
fi
echo "chr-image.test.sh: all passed"
