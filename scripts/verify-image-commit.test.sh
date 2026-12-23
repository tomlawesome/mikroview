#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/verify-image-commit.sh (#1789) against a stubbed cosign,
# never a registry or a key: an image passes only when one verified SLSA
# provenance attestation ties its digest to the expected commit (and
# version). Ends with the test that runs both GitHub workflows' verify job.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SCRIPT="$HERE/verify-image-commit.sh"
TMP="$(mktemp -d)"
trap cleanup EXIT

fail=0

if [ ! -x "$SCRIPT" ]; then
  echo "FAIL - scripts/verify-image-commit.sh does not exist or is not executable"
  exit 1
fi

COMMIT="$(printf '1%.0s' $(seq 1 40))"
OTHER_COMMIT="$(printf '2%.0s' $(seq 1 40))"
DIGEST="sha256:$(printf 'a%.0s' $(seq 1 64))"
OTHER_DIGEST="sha256:$(printf 'e%.0s' $(seq 1 64))"
TARGET="ghcr.io/tomlawesome/mikroview@${DIGEST}"

mkdir "$TMP/bin"
COSIGN_STUB="$TMP/bin/cosign"
cat > "$COSIGN_STUB" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_LOG"
printf '%s' "${STUB_STDOUT:-}"
printf '%s' "${STUB_STDERR:-}" >&2
exit "${STUB_EXIT:-0}"
STUB
chmod +x "$COSIGN_STUB"

env_line() { python3 -I "$HERE/lib/provenance-envelope.py" "digest=$DIGEST" "commit=$COMMIT" "$@"; }

STUB_OUT="" STUB_ERR="" STUB_RC=0 rc="" out=""
verify() { # verify <args...>: runs the script on the STUB_* values; sets rc, out
  : > "$TMP/cosign.log"
  run env -i PATH="/usr/bin:/bin" MV_COSIGN="$COSIGN_STUB" STUB_LOG="$TMP/cosign.log" \
    STUB_STDOUT="$STUB_OUT" STUB_STDERR="$STUB_ERR" STUB_EXIT="$STUB_RC" bash "$SCRIPT" "$@"
}
commands() { grep -cE '^[[:space:]]*(::|##\[)' <<< "$out" || true; }
errors() { grep -cE '^::error::' <<< "$out" || true; }

accepts() { # accepts <label> <args...>
  local label="$1"; shift
  verify "$@"
  check_eq "$rc" "0" "$label: accepted (output: $out)"
  check_eq "$(commands)" "0" "$label: no error line"
}
refuses() { # refuses <label> <args...>: exit 1 and exactly one ::error:: line
  local label="$1"; shift
  verify "$@"
  check_eq "$rc" "1" "$label: refused with exit 1"
  check_eq "$(errors)/$(commands)" "1/1" "$label: one ::error:: line and no other workflow command"
  check_eq "$(grep -c Traceback <<< "$out" || true)" "0" "$label: no traceback"
}
says() { # says <yes|no> <fixed string> <label>
  local got=no
  if grep -qF -- "$2" <<< "$out"; then got=yes; fi
  check_eq "$got" "$1" "$3"
}

# --- match ---
STUB_OUT="$(env_line)"
accepts "same commit, no version" "$TARGET" "$COMMIT"
check_eq "$(cat "$TMP/cosign.log")" \
  "verify-attestation --key $ROOT/cosign.pub --type slsaprovenance1 $TARGET" \
  "asks cosign once, with the committed key, the provenance type and the digest"
STUB_OUT="$(env_line version=v1.2.3)"
accepts "same commit and version" "$TARGET" "$COMMIT" v1.2.3

: > "$TMP/cosign.log"
run env -i PATH="$TMP/bin:/usr/bin:/bin" STUB_LOG="$TMP/cosign.log" STUB_STDOUT="$(env_line)" \
  bash "$SCRIPT" "$TARGET" "$COMMIT"
check_eq "$rc/$(wc -l < "$TMP/cosign.log" | tr -d ' ')" "0/1" "without MV_COSIGN, runs cosign from PATH"

# --- another commit or version, named in the message ---
STUB_OUT="$(env_line "commit=$OTHER_COMMIT")"
refuses "other commit" "$TARGET" "$COMMIT"
says yes "$OTHER_COMMIT" "other commit: the message names the commit found"
other_msg="$(grep '^::error::' <<< "$out")"
STUB_OUT="$(env_line "commit=$OTHER_COMMIT" version=v1.2.3)"
refuses "other commit, right version" "$TARGET" "$COMMIT" v1.2.3
STUB_OUT="$(env_line version=v1.2.4)"
refuses "other version" "$TARGET" "$COMMIT" v1.2.3
says yes "v1.2.4" "other version: the message names the version found"
STUB_OUT="$(env_line)"
refuses "version expected, none carried" "$TARGET" "$COMMIT" v1.2.3
STUB_OUT="$(env_line version=v1.2.3)"
refuses "version carried, none expected" "$TARGET" "$COMMIT"
says yes "v1.2.3" "version carried, none expected: the message names the version found"

# --- verified, but not provenance of this image from this repository ---
STUB_OUT="$(env_line type=https://slsa.dev/provenance/v0.2)"
refuses "wrong predicateType" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line "digest=$OTHER_DIGEST")"
refuses "subject is another image's digest" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line deps=2)"
refuses "two resolvedDependencies" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line deps=0)"
refuses "no resolvedDependencies" "$TARGET" "$COMMIT"
for uri in git+https://github.com/someone-else/mikroview git+https://github.com/tomlawesome/mikroview-fork; do
  STUB_OUT="$(env_line "uri=$uri")"
  refuses "other repository ($uri)" "$TARGET" "$COMMIT"
done

# --- several attestations: all conditions in the same one ---
STUB_OUT="$(env_line "commit=$OTHER_COMMIT"; env_line; env_line version=v9.9.9)"
accepts "several attestations, one good" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line version=v1.2.3; env_line "commit=$OTHER_COMMIT")"
accepts "several attestations, the first one good" "$TARGET" "$COMMIT" v1.2.3
STUB_OUT="$(env_line; env_line "commit=$OTHER_COMMIT" version=v1.2.3)"
refuses "commit in one attestation, version in another" "$TARGET" "$COMMIT" v1.2.3
STUB_OUT="$(env_line "digest=$OTHER_DIGEST"; env_line "commit=$OTHER_COMMIT")"
refuses "commit in one attestation, subject in another" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line type=https://example.test/other; env_line "commit=$OTHER_COMMIT")"
refuses "commit in one attestation, predicateType in another" "$TARGET" "$COMMIT"
STUB_OUT="$(env_line uri=git+https://example.test/x; env_line "commit=$OTHER_COMMIT")"
refuses "commit in one attestation, repository in another" "$TARGET" "$COMMIT"

# --- none found, or not verifying ---
STUB_OUT="" STUB_RC=1 STUB_ERR="Error: no matching attestations: no signatures found"
refuses "no attestation" "$TARGET" "$COMMIT"
missing_msg="$(grep '^::error::' <<< "$out")"
STUB_OUT="$(env_line)" STUB_ERR="Error: verification failed"
refuses "cosign fails although it printed a good attestation" "$TARGET" "$COMMIT"
STUB_OUT="" STUB_ERR=$'Error: none matched, found: x\n::warning::PWNED\n##[error]PWNED'
refuses "cosign's own error text holds a workflow command" "$TARGET" "$COMMIT"
STUB_RC=0 STUB_ERR=""
refuses "empty output with exit 0" "$TARGET" "$COMMIT"
STUB_OUT=$'\n\n'
refuses "blank output with exit 0" "$TARGET" "$COMMIT"

# --- output that cannot be read ---
b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
unreadable_msg=""
for bad in 'not json' '[]' '"text"' '{"payloadType":"x"}' '{"payload":7}' '{"payload":"%%%"}' \
  "{\"payload\":\"$(b64 'not json')\"}" "{\"payload\":\"$(b64 '[1]')\"}" "{\"payload\":\"$(b64 'null')\"}" \
  "{\"payload\":\"/w==\"}" \
  $'not json\n::warning::PWNED'; do
  STUB_OUT="$bad"
  refuses "unreadable output (${bad%%$'\n'*})" "$TARGET" "$COMMIT"
  says no "PWNED" "unreadable output (${bad%%$'\n'*}): not echoed raw"
  if [ -z "$unreadable_msg" ]; then unreadable_msg="$(grep '^::error::' <<< "$out")"; fi
done
# A statement whose parts have the wrong JSON types must refuse, not crash.
T=https://slsa.dev/provenance/v1
S="[{\"digest\":{\"sha256\":\"${DIGEST#sha256:}\"}}]"
for st in "{\"predicateType\":\"$T\"}" \
  "{\"predicateType\":\"$T\",\"subject\":7,\"predicate\":7}" \
  "{\"predicateType\":\"$T\",\"subject\":[7],\"predicate\":{\"buildDefinition\":[]}}" \
  "{\"predicateType\":\"$T\",\"subject\":$S,\"predicate\":{\"buildDefinition\":{\"externalParameters\":[],\"resolvedDependencies\":[7]}}}" \
  "{\"predicateType\":\"$T\",\"subject\":$S,\"predicate\":{\"buildDefinition\":{\"externalParameters\":{},\"resolvedDependencies\":[{\"uri\":[],\"digest\":\"x\"}]}}}"; do
  STUB_OUT="{\"payload\":\"$(b64 "$st")\"}"
  refuses "statement of the wrong shape (${st:0:90})" "$TARGET" "$COMMIT"
done

# The three kinds of refusal read differently.
check_eq "$(printf '%s\n' "$other_msg" "$missing_msg" "$unreadable_msg" | sort -u | wc -l | tr -d ' ')" "3" \
  "other commit, missing and unreadable have three different messages"

# --- evidence values never reach the output raw ---
for evil in $'x\n::warning::PWNED' "::warning::PWNED" "${OTHER_COMMIT}"$'\n::warning::PWNED' "##[error]PWNED" "%0A::warning::PWNED"; do
  shown="${evil//$'\n'/\\n}"
  for field in commit version uri type; do
    STUB_OUT="$(env_line "$field=$evil")"
    refuses "injection in $field ($shown)" "$TARGET" "$COMMIT" v1.2.3
    says no "PWNED" "injection in $field ($shown): value not printed"
  done
done
STUB_OUT="$(env_line version=$'v1.2.3\n::warning::PWNED')"
refuses "injection in an unexpected version" "$TARGET" "$COMMIT"
says no "PWNED" "injection in an unexpected version: value not printed"
STUB_OUT="$(env_line "commit=$COMMIT"$'\n')"
refuses "right commit with a trailing newline" "$TARGET" "$COMMIT"

# --- malformed arguments: exit 2 before cosign runs ---
bad_args() { # bad_args <label> <args...>
  local label="$1"; shift
  STUB_OUT="$(env_line)"
  verify "$@"
  check_eq "$rc" "2" "bad arguments, $label: exit 2"
  check_eq "$(wc -c < "$TMP/cosign.log" | tr -d ' ')" "0" "bad arguments, $label: cosign not run"
  check_eq "$(grep -cE '^[[:space:]]*(::warning|##\[)' <<< "$out" || true)" "0" "bad arguments, $label: no command injected"
}
bad_args "none"
bad_args "no commit" "$TARGET"
bad_args "a tag, not a digest" ghcr.io/tomlawesome/mikroview:preview "$COMMIT"
bad_args "short digest" ghcr.io/tomlawesome/mikroview@sha256:abc "$COMMIT"
bad_args "digest without image" "@$DIGEST" "$COMMIT"
bad_args "digest with a tail" "${TARGET}0" "$COMMIT"
bad_args "short commit" "$TARGET" 1111111
bad_args "commit too long" "$TARGET" "${COMMIT}1"
bad_args "commit not hex" "$TARGET" "${COMMIT:0:39}g"
bad_args "commit in capitals" "$TARGET" "$(printf 'A%.0s' $(seq 1 40))"
bad_args "commit with a second line" "$TARGET" "$COMMIT"$'\n::warning::x'
bad_args "version without v" "$TARGET" "$COMMIT" 1.2.3
bad_args "version with a suffix" "$TARGET" "$COMMIT" v1.2.3-rc1
bad_args "version empty" "$TARGET" "$COMMIT" ""
bad_args "version with a second line" "$TARGET" "$COMMIT" v1.2.3$'\n::warning::x'
bad_args "one argument too many" "$TARGET" "$COMMIT" v1.2.3 extra

# --- both workflows' verify job, run for real against stubs ---
# Run from here because this job has python3, which the script needs;
# lint:supply-chain-pins, which globs tools/supply-chain/, has not.
run node --test "$ROOT/tools/supply-chain/image-commit.test.mjs"
if [ "$rc" -ne 0 ]; then printf '%s\n' "$out"; fi
check_eq "$rc" "0" "tools/supply-chain/image-commit.test.mjs passes"

exit "$fail"
