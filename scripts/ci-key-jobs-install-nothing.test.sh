#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Static check for #1613: the jobs that hold a signing or publishing secret
# (sync:mirror-to-github, sign:release-digest, publish:ghcr) install nothing
# while they run, and the two signing jobs use the project's own
# ci-tools-signing image, named by digest and never by tag.
# docs/release-signing.md, "The signing tools image".
#
# What counts as the job's own lines: before_script, script and after_script
# of the job, of every template it `extends` (transitively) and of `default`;
# `!reference [job, key]` is replaced by the lines it points at; and each
# `bash scripts/<x>.sh` a job (or a script it calls) runs is read too.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

python3 -I - "${1:-.gitlab-ci.yml}" <<'PY'
import os, re, sys
import yaml

class Ref(list):
    """A GitLab !reference tag: the path [job, key, ...] it points at."""

class L(yaml.SafeLoader):
    pass
L.add_constructor("!reference", lambda l, n: Ref(l.construct_sequence(n)))
jobs = yaml.load(open(sys.argv[1]), Loader=L)
fail = 0

def ok(cond, msg):
    global fail
    print(("ok - " if cond else "FAIL - ") + msg)
    if not cond:
        fail = 1

def lines(v, seen=()):
    if v is None:
        return []
    if isinstance(v, Ref):
        key = tuple(v)
        if key in seen:
            return []
        node = jobs
        for part in v:
            node = node.get(part) if isinstance(node, dict) else None
        return lines(node, seen + (key,))
    out = []
    for item in (v if isinstance(v, list) else [v]):
        if isinstance(item, list):
            out.extend(lines(item, seen))
        else:
            out.extend(str(item).splitlines())
    return out

def chain(name, seen=()):
    """The job and every template it extends, transitively."""
    job = jobs.get(name)
    if not isinstance(job, dict) or name in seen:
        return []
    ext = job.get("extends") or []
    out = [job]
    for parent in ([ext] if isinstance(ext, str) else ext):
        out += chain(parent, seen + (name,))
    return out

# Everything that can put a package or a program on the job's machine.
# apk takes flags before `add`; go install and a download piped into a
# shell fetch unpinned code too.
INSTALL = re.compile(
    r"\b(apk\s+(-\S+\s+)*add"
    r"|apt(-get)?\s+(-\S+\s+)*install"
    r"|pip3?\s+(-\S+\s+)*install"
    r"|npm\s+(-\S+\s+)*(install|i|ci)\b"
    r"|go\s+install"
    r"|(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b)")
CALLED = re.compile(r"\b(?:ba|z|da)?sh\s+(?:-\S+\s+)*(?:\./)?(scripts/[\w./-]+\.sh)\b")
SIGNING = re.compile(r"^registry\.tomlawson\.io/ai/mikroview/ci-tools-signing@sha256:[0-9a-f]{64}$")

def code(ls):
    return [l.strip() for l in ls if l.strip() and not l.lstrip().startswith("#")]

def scan(ls, seen, missing):
    """Install lines in ls and in the scripts it calls, one hop per call."""
    bad = []
    for l in code(ls):
        if INSTALL.search(l):
            bad.append(l)
        for path in CALLED.findall(l):
            if path in seen:
                continue
            seen.add(path)
            if not os.path.isfile(path):
                missing.append(path)
                continue
            # A script a called script calls (ensure-cosign.sh, from the
            # signing script) is read as well.
            bad += [f"{path}: {x}" for x in scan(open(path).read().splitlines(), seen, missing)]
    return bad

for name in ("sync:mirror-to-github", "sign:release-digest", "publish:ghcr"):
    job = jobs.get(name)
    ok(isinstance(job, dict), f"{name} exists")
    if not isinstance(job, dict):
        continue
    body = []
    for src in chain(name) + [jobs.get("default") or {}]:
        for key in ("before_script", "script", "after_script"):
            body += lines(src.get(key))
    missing = []
    bad = scan(body, set(), missing)
    ok(not missing, f"{name} calls only scripts that exist" + (f" (missing: {missing})" if missing else ""))
    ok(not bad, f"{name} installs nothing at run time" + (f" (found: {bad})" if bad else ""))

# The one download the signing jobs make, scripts/ensure-cosign.sh, is
# allowed by form, not by name: a `curl -o <file>` that is then verified
# against a SHA-256 pinned in the script before it is made executable. It
# is not matched by INSTALL (no package manager, no pipe into a shell).
# So the allowance rests on the pin: if the checksum or its check goes, or
# the fetch becomes a pipe into a shell (which INSTALL does catch), this
# check fails.
cosign = "scripts/ensure-cosign.sh"
if os.path.isfile(cosign):
    text = "\n".join(code(open(cosign).read().splitlines()))
    ok(re.search(r'readonly COSIGN_SHA256="[0-9a-f]{64}"', text)
       and "sha256sum -c" in text
       and text.index("sha256sum -c") < text.index("chmod 0755"),
       "scripts/ensure-cosign.sh checks its download against a pinned SHA-256 before chmod")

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
