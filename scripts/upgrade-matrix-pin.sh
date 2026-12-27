#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Prints the pin of one released image for ci/upgrade-matrix.yml (#1580,
# docs/decisions/upgrade-matrix.md, point 4). Changes no file: paste the line
# under `pins:` yourself.
#
#   CI_REGISTRY_IMAGE=registry.example.org/ai/mikroview \
#     scripts/upgrade-matrix-pin.sh v0.9.0 sha256:<64 hex>
#
# Where the digest comes from does not matter, because nothing is taken on
# trust: the signature decides that it is ours, and the two labels, which the
# signature covers, decide that it is this release. Reading it off the tag is
# fine:
#   docker buildx imagetools inspect "$CI_REGISTRY_IMAGE:v0.9.0"
#
# Refuses (non-zero, nothing on stdout) when the digest has no single valid
# key-based signature under cosign.pub, when its version label is not the tag,
# or when its revision label is not the tag's commit.
#
# Needs docker (logged in to the registry), git with the release tags, and
# cosign (MV_COSIGN names another one).
set -euo pipefail

root="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"

refuse() { echo "upgrade-matrix-pin: $* -- not pinned" >&2; exit 1; }

[ $# -eq 2 ] || { echo "usage: scripts/upgrade-matrix-pin.sh <vX.Y.Z> <sha256:digest>" >&2; exit 2; }
tag="$1" digest="$2"
image="${CI_REGISTRY_IMAGE:?upgrade-matrix-pin: set CI_REGISTRY_IMAGE to the registry image, without a tag}"

[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || refuse "'$tag' is not a stable release tag (vX.Y.Z)"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || refuse "'$digest' is not a sha256 digest"
commit="$(git -C "$root" rev-parse --verify -q "refs/tags/$tag^{commit}")" \
  || refuse "there is no tag $tag in this checkout (fetch the tags first)"

ref="$image@$digest"
bash "$root/scripts/verify-release-signature.sh" "$ref" "$root/cosign.pub" >&2 \
  || refuse "the signature on $ref does not verify"
docker pull "$ref" >&2 || refuse "could not pull $ref"

label() { docker inspect --format "{{index .Config.Labels \"org.opencontainers.image.$1\"}}" "$ref"; }
got="$(label version)" || refuse "could not read the labels of $ref"
[ "$got" = "$tag" ] || refuse "the version label is '$got', not $tag"
got="$(label revision)" || refuse "could not read the labels of $ref"
[ "$got" = "$commit" ] || refuse "the revision label is '$got', not $tag's commit $commit"

printf -- '- {version: %s, digest: "%s"}\n' "$tag" "$digest"
