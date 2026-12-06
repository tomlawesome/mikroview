#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Static check for #1621: trivy's vulnerability-database download gets a
# timeout of at least 10 minutes and a second source. `.trivy` sets
# TRIVY_TIMEOUT and TRIVY_DB_REPOSITORY (mirror.gcr.io first, ghcr.io
# second), and no job extending `.trivy` overrides either to something weaker.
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

UNIT = {"h": 3600, "m": 60, "s": 1}

def seconds(v):
    """'15m', '10m0s', '1h', '900s' -> seconds; None if unparseable."""
    s = str(v).strip().strip('"\'')
    if not re.fullmatch(r"(\d+(\.\d+)?[hms])+", s):
        return None
    return sum(float(n) * UNIT[u] for n, u in re.findall(r"(\d+(?:\.\d+)?)([hms])", s))

MIRROR = "mirror.gcr.io/aquasec/trivy-db:2"
GHCR = "ghcr.io/aquasecurity/trivy-db:2"

def timeout_ok(v):
    t = seconds(v) if v is not None else None
    return t is not None and t >= 600

def repo_ok(v):
    if v is None:
        return False
    parts = [p.strip() for p in str(v).split(",")]
    return MIRROR in parts and GHCR in parts and parts.index(MIRROR) < parts.index(GHCR) and parts[0] == MIRROR

def vars_of(name):
    job = jobs.get(name)
    return (job.get("variables") or {}) if isinstance(job, dict) else {}

base = jobs.get(".trivy")
ok(isinstance(base, dict), ".trivy exists")
bv = vars_of(".trivy")
ok(timeout_ok(bv.get("TRIVY_TIMEOUT")),
   f".trivy sets TRIVY_TIMEOUT to at least 10 minutes (got [{bv.get('TRIVY_TIMEOUT')}])")
ok(repo_ok(bv.get("TRIVY_DB_REPOSITORY")),
   f".trivy sets TRIVY_DB_REPOSITORY to mirror.gcr.io first, then ghcr.io (got [{bv.get('TRIVY_DB_REPOSITORY')}])")

for name, job in jobs.items():
    if not isinstance(job, dict) or name == ".trivy":
        continue
    ext = job.get("extends")
    ext = ext if isinstance(ext, list) else [ext]
    if ".trivy" not in ext:
        continue
    v = vars_of(name)
    if "TRIVY_TIMEOUT" in v:
        ok(timeout_ok(v["TRIVY_TIMEOUT"]), f"{name} does not weaken TRIVY_TIMEOUT (got [{v['TRIVY_TIMEOUT']}])")
    if "TRIVY_DB_REPOSITORY" in v:
        ok(repo_ok(v["TRIVY_DB_REPOSITORY"]), f"{name} does not weaken TRIVY_DB_REPOSITORY (got [{v['TRIVY_DB_REPOSITORY']}])")
    ok(True, f"{name} extends .trivy")

sys.exit(fail)
PY
