#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1524: scripts/lib/chr-image.sh is the one copy of the CHR image
# download. Two cases: the outer retry loop (#929) survives two failed curl
# calls and succeeds on the third, and the CHR version is declared once.
# curl and unzip are stubs on PATH; nothing touches the network.
# CHR_RETRY_PAUSE=0 keeps the pause between attempts from sleeping.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$HERE/lib/chr-image.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0
check() {
  if [ "$1" = "true" ]; then
    echo "  ok   $2"
  else
    echo "  FAIL $2"
    fails=$((fails + 1))
  fi
}

# --- one declaration of the version -------------------------------------
# Pattern assembled so this file does not itself contain the literal.
ver_re="7.23"".3"
n="$(grep -rn "$ver_re" "$HERE" | wc -l)"
check "$([ "$n" -eq 1 ] && echo true || echo false)" \
  "grep -rn on the pinned CHR version in scripts finds exactly one line (found $n)"

# --- retry loop ---------------------------------------------------------
mkdir -p "$TMP/bin" "$TMP/cache"
cat >"$TMP/bin/curl" <<STUB
#!/usr/bin/env bash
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
  PATH="$TMP/bin:$PATH" CHR_DIR="$TMP/cache" CHR_RETRY_PAUSE=0 \
    bash -c '
      log() { printf "%s\n" "$*" >&2; }
      source "$1" || exit 90
      chr_image
    ' _ "$LIB" 2>"$TMP/err"
)" || rc=$?

calls="$(cat "$TMP/curl.count" 2>/dev/null || echo 0)"
check "$([ "$rc" -eq 0 ] && echo true || echo false)" \
  "chr_image succeeds on the third attempt (exit $rc)"
check "$([ "$calls" -eq 3 ] && echo true || echo false)" \
  "exactly three curl calls (got $calls)"
check "$([ -n "$out" ] && [ -f "$out" ] && echo true || echo false)" \
  "chr_image prints the path of the unpacked image ($out)"

if [ "$fails" -ne 0 ]; then
  echo "chr-image.test.sh: $fails failure(s)" >&2
  sed 's/^/  stderr: /' "$TMP/err" >&2 || true
  exit 1
fi
echo "chr-image.test.sh: all passed"
