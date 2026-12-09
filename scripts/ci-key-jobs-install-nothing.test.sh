#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Static check for #1613: the jobs that hold a signing or publishing secret
# (sync:mirror-to-github, sign:release-digest, publish:ghcr) install nothing
# while they run, and the two signing jobs use the project's own
# ci-tools-signing image, named by digest and never by tag.
# docs/release-signing.md, "The signing tools image".
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

python3 -I - .gitlab-ci.yml <<'PY'
import re, sys
import yaml

class L(yaml.SafeLoader):
    pass
# GitLab's !reference tag: keep it as a plain list of its parts.
L.add_constructor("!reference", lambda l, n: l.construct_sequence(n))
jobs = yaml.load(open(sys.argv[1]), Loader=L)
fail = 0

def ok(cond, msg):
    global fail
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond:
        fail = 1

def lines(v):
    if v is None:
        return []
    out = []
    for item in (v if isinstance(v, list) else [v]):
        if isinstance(item, list):
            out.extend(lines(item))
        else:
            out.extend(str(item).splitlines())
    return out

INSTALL = re.compile(r"\b(apk\s+(add|--no-cache\s+add)|apt(-get)?\s+(-\S+\s+)*install|pip3?\s+install|npm\s+(install|i|ci)\b)")
SIGNING = re.compile(r"^registry\.tomlawson\.io/ai/mikroview/ci-tools-signing@sha256:[0-9a-f]{64}$")

for name in ("sync:mirror-to-github", "sign:release-digest", "publish:ghcr"):
    job = jobs.get(name)
    ok(isinstance(job, dict), f"{name} exists")
    if not isinstance(job, dict):
        continue
    body = lines(job.get("before_script")) + lines(job.get("script"))
    bad = [l.strip() for l in body if INSTALL.search(l) and not l.lstrip().startswith("#")]
    ok(not bad, f"{name} installs nothing at run time" + (f" (found: {bad})" if bad else ""))

for name in ("sign:release-digest", "publish:ghcr"):
    job = jobs.get(name)
    if not isinstance(job, dict):
        continue
    image = job.get("image")
    if isinstance(image, dict):
        image = image.get("name")
    ok(isinstance(image, str) and bool(SIGNING.match(image)),
       f"{name} uses the ci-tools-signing image by sha256 digest (got [{image}])")

sys.exit(fail)
PY
