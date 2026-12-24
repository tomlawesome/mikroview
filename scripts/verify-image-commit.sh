#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Checks which commit a published image was built from (#1789). A signature
# alone says GitLab signed the digest, not that the digest belongs to the
# commit or release being published. scripts/publish-ghcr.sh attests that
# as SLSA v1 build provenance, with the same key; this reads it back.
#
# Usage:
#   scripts/verify-image-commit.sh <image>@<digest> <40-hex commit> [vX.Y.Z]
#
# Exit 0 when one attestation verifies against cosign.pub and, by itself, is
# SLSA v1 provenance of this digest, built from exactly one source: this
# repository at <commit>, for this version. Without a version the
# attestation must not carry one: a release's evidence does not pass for a
# preview.
# Exit 1 and one ::error:: line (absence, mismatch or unreadable) otherwise,
# and exit 2 on malformed arguments -- never a silent fall-through.
#
# Values from the evidence are printed only when they are a 40-hex commit or
# a vX.Y.Z version, so nothing in it can inject a workflow command.
#
# Inputs (environment):
#   MV_COSIGN   Optional; the cosign command to run. Default: cosign.
set -Eeuo pipefail

repo_root="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

usage() {
  echo "::error::$1 -- usage: verify-image-commit.sh <image>@sha256:<64 hex> <40-hex commit> [vX.Y.Z]" >&2
  exit 2
}
[[ $# -eq 2 || $# -eq 3 ]] || usage "expected two or three arguments, got $#"
target="$1"
commit="$2"
[[ "$target" =~ ^[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[0-9a-f]{64}$ ]] ||
  usage "the image is not named by digest"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || usage "the commit is not 40 lowercase hex digits"
version=""
if [[ $# -eq 3 ]]; then
  version="$3"
  [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage "the version is not vX.Y.Z"
fi

pubkey="$repo_root/cosign.pub"
cosign_cmd="${MV_COSIGN:-cosign}"
wanted="commit ${commit}, ${version:-no version}"

errfile="$(mktemp)"
trap 'rm -f "$errfile"' EXIT

# stdout and stderr stay apart, as in verify-release-signature.sh: cosign
# writes prose to stderr even on success.
set +e
output="$("$cosign_cmd" verify-attestation --key "$pubkey" --type slsaprovenance1 "$target" 2>"$errfile")"
status=$?
set -e

if [ "$status" -ne 0 ] || [[ "$output" =~ ^[[:space:]]*$ ]]; then
  echo "::error::no provenance attestation on ${target} verifies against cosign.pub -- refusing (absence)"
  # cosign quotes predicate types from the registry. Prefix each line and
  # break "##[", so the runner reads none of it as a command.
  tr '\r' '\n' < "$errfile" | sed 's/##\[/# #[/g; s/^/cosign: /' >&2
  exit 1
fi

# python3 rather than jq, as in verify-release-signature.sh. Exit 0: match;
# 3: readable, no match, what was found on stdout; anything else: unreadable.
set +e
found="$(python3 -I -c '
import base64, json, re, sys

digest, commit, version = sys.argv[1:4]
REPO = "git+https://github.com/tomlawesome/mikroview"


def obj(value):
    return value if isinstance(value, dict) else {}


def items(value):
    return value if isinstance(value, list) else []


def shown(pattern, value):
    return isinstance(value, str) and re.fullmatch(pattern, value)


matched, found = False, []
try:
    for line in sys.stdin.buffer.read().split(b"\n"):
        if not line.strip():
            continue
        envelope = json.loads(line)
        statement = json.loads(base64.b64decode(envelope["payload"], validate=True))
        if not isinstance(statement, dict):
            raise ValueError("not a statement")
        build = obj(obj(statement.get("predicate")).get("buildDefinition"))
        external = build.get("externalParameters")
        sources = items(build.get("resolvedDependencies"))
        if (
            statement.get("predicateType") != "https://slsa.dev/provenance/v1"
            or not any(obj(obj(s).get("digest")).get("sha256") == digest
                       for s in items(statement.get("subject")))
            or not isinstance(external, dict)
            or len(sources) != 1
            or obj(sources[0]).get("uri") != REPO
        ):
            continue
        got = obj(sources[0].get("digest")).get("gitCommit")
        got_version = external.get("version")
        # A null version is still a version carried, so it is not "none".
        same_version = got_version == version if version else "version" not in external
        if got == commit and same_version:
            matched = True
            continue
        c = got if shown("[0-9a-f]{40}", got) else "(not a commit)"
        if "version" not in external:
            v = "no version"
        else:
            v = got_version if shown(r"v[0-9]+\.[0-9]+\.[0-9]+", got_version) else "(not a version)"
        text = f"commit {c}, {v}"
        if text not in found:
            found.append(text)
except (ValueError, KeyError, TypeError, RecursionError):
    sys.exit(4)
if matched:
    sys.exit(0)
print("; ".join(found) or "no provenance of this image from this repository")
sys.exit(3)
' "${target##*@sha256:}" "$commit" "$version" <<< "$output")"
status=$?
set -e

case "$status" in
  0) echo "Verified ${target} was built from ${wanted}, against ${pubkey}." ;;
  3)
    echo "::error::${target} is signed, but not for ${wanted}; found: ${found} -- refusing (mismatch)"
    exit 1
    ;;
  *)
    echo "::error::could not read cosign's provenance output for ${target} -- refusing (unreadable)"
    exit 1
    ;;
esac
