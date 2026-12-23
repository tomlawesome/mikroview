#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Test fixture (#1789): prints one DSSE envelope line, as `cosign
verify-attestation --type slsaprovenance1` does for a verified attestation.
Used by publish-ghcr.test.sh and verify-image-commit.test.sh; never shipped.

Arguments are key=value, each optional but digest and commit:
  digest=sha256:<hex>  the subject's digest
  commit=<value>       gitCommit of the source dependency
  version=<value>      externalParameters.version; absent when not given
  uri=<value>          the source dependency's uri
  type=<value>         predicateType
  deps=0|1|2           how many resolvedDependencies (2 adds another repository)
"""
import base64
import json
import sys

opt = {
    "uri": "git+https://github.com/tomlawesome/mikroview",
    "type": "https://slsa.dev/provenance/v1",
    "deps": "1",
}
for arg in sys.argv[1:]:
    key, _, value = arg.partition("=")
    if key not in ("digest", "commit", "version", "uri", "type", "deps"):
        sys.exit(f"unknown option {key}")
    opt[key] = value

external = {"ref": "refs/heads/preview"}
if "version" in opt:
    external = {"ref": "refs/tags/" + opt["version"], "version": opt["version"]}
deps = [
    {"uri": opt["uri"], "digest": {"gitCommit": opt["commit"]}},
    {"uri": "git+https://example.test/other", "digest": {"gitCommit": "9" * 40}},
]
statement = {
    "_type": "https://in-toto.io/Statement/v0.1",
    "predicateType": opt["type"],
    "subject": [{
        "name": "ghcr.example.test/owner/mikroview",
        "digest": {"sha256": opt["digest"].removeprefix("sha256:")},
    }],
    "predicate": {
        "buildDefinition": {
            "buildType": "https://example.test/build-type",
            "externalParameters": external,
            "resolvedDependencies": deps[: int(opt["deps"])],
        },
        "runDetails": {"builder": {"id": "https://example.test/builder"}},
    },
}
print(json.dumps({
    "payload": base64.b64encode(json.dumps(statement).encode()).decode(),
    "payloadType": "application/vnd.in-toto+json",
    "signatures": [{"sig": "ZmFrZQ=="}],
}))
