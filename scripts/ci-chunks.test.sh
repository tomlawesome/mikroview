#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1775: test:go is split into five named chunks. This checks the real
# ci/chunks-manifest.yml, ci/chunks-jobs.yml and .gitlab-ci.yml, then the same
# rules against small scratch repositories, so each rule is shown able to fail.
# Needs python3 with PyYAML and git (lint:script-tests has both). It does not
# need Go and runs no Go test: package directories come from `git ls-files`.
#
# Names the build must use (everything else is free):
#   chunks      test:go:authe2e, :api, :storage, :app, :repo, in the manifest
#               under chunks.<name>.tests.go, and as jobs in ci/chunks-jobs.yml,
#               which .gitlab-ci.yml brings in with a local `include:`.
#   packages    each job's `variables: GO_PACKAGES`, space separated, as the
#               manifest writes them ("./internal/api", "."); `go test` uses
#               $GO_PACKAGES. The job's packages are the manifest's plus
#               packages that have no tests (no *_test.go file).
#   quarantine  `$GO_QUARANTINE`, set from `scripts/quarantine-args.sh go` and
#               used on the `go test` line, as test:go did.
#   profiles    every chunk's artifacts.paths names its coverage files, each
#               ending .out, and no two chunks share a path.
#   storage     the empty-folder check is in its own script item(s) that
#               mention `upgrade-fixture-*.tar.gz`, need only sh, ls, find,
#               grep and $CI_PROJECT_DIR, and sit after fetch-upgrade-fixtures.sh.
#               Run for real against a folder with and without a recording.
#   counts      authe2e and api set MIKROVIEW_COVERDIR on the `go test` line,
#               and the step that saves the counts is script item(s) that
#               mention `covdata`, define their own variables, check for
#               covcounters.* files themselves (go is not trusted to fail) and
#               write the text profile with `go tool covdata textfmt ... -o`.
#               Run for real with a stand-in `go`.
#   coverage:go in .gitlab-ci.yml itself, rules equal to the chunks' rules,
#               needs the five chunks (artifacts on), runs its script for real
#               here with the real merge-coverprofiles.py and a stand-in
#               coverage-floor.py: all profiles present passes, any chunk's
#               profiles absent fails.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${CHUNKS_ROOT:-$(dirname "$HERE")}"
export MERGER="$HERE/merge-coverprofiles.py"
exec python3 - "$ROOT" <<'PY'
import copy, json, os, re, shutil, subprocess, sys, tempfile
import yaml

REAL = os.path.abspath(sys.argv[1])
MERGER = os.environ["MERGER"]
CHUNKS = ["test:go:authe2e", "test:go:api", "test:go:storage", "test:go:app", "test:go:repo"]
RETRY_OK = {"runner_system_failure", "stuck_or_timeout_failure"}

class Loader(yaml.SafeLoader):
    pass
Loader.add_constructor("!reference", lambda l, n: {"__ref__": l.construct_sequence(n)})

fails = 0
def check(ok, label, detail=""):
    global fails
    if ok:
        print("ok - " + label)
    else:
        fails += 1
        print("FAIL - " + label + (": " + detail if detail else ""))

# ---- loading: local includes merged, !reference and extends resolved --------
def local_includes(d):
    inc = d.get("include", [])
    inc = [inc] if isinstance(inc, (str, dict)) else (inc or [])
    out = []
    for i in inc:
        loc = i if isinstance(i, str) else (i.get("local") if isinstance(i, dict) else None)
        if loc and not loc.startswith("http"):
            out.append(loc.lstrip("/"))
    return out

def load(root, rel, merged=True):
    d = yaml.load(open(os.path.join(root, rel)), Loader) or {}
    if merged:
        for loc in local_includes(d):
            p = os.path.join(root, loc)
            if os.path.exists(p):
                for k, v in load(root, loc).items():
                    if k != "include" and k not in d:
                        d[k] = v
    return d

def resolve(doc, v):
    if isinstance(v, dict) and "__ref__" in v:
        name, *path = v["__ref__"]
        if name not in doc:
            return v
        t = doc[name]
        for p in path:
            t = t[p]
        return resolve(doc, t)
    if isinstance(v, list):
        out = []
        for x in v:
            r = resolve(doc, x)
            if isinstance(x, dict) and "__ref__" in x and isinstance(r, list):
                out.extend(r)
            else:
                out.append(r)
        return out
    if isinstance(v, dict):
        return {k: resolve(doc, x) for k, x in v.items()}
    return v

def deepmerge(a, b):
    out = dict(a)
    for k, v in b.items():
        out[k] = deepmerge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out

def raw_job(doc, name):
    j = doc[name]
    ext = j.get("extends")
    base = {}
    for e in ([ext] if isinstance(ext, str) else ext or []):
        if e in doc:
            base = deepmerge(base, raw_job(doc, e))
    return deepmerge(base, {k: v for k, v in j.items() if k != "extends"})

def job(doc, name):
    j = raw_job(doc, name)
    for k, v in (doc.get("default") or {}).items():
        j.setdefault(k, v)
    return resolve(doc, j)

def script_items(j):
    def flat(x):
        if isinstance(x, list):
            for y in x:
                yield from flat(y)
        else:
            yield str(x)
    return list(flat(j.get("script", [])))

# ---- Go package directories, as `go list ./...` would find them -------------
def git(root, *a):
    return subprocess.run(["git", "-C", root, *a], capture_output=True, text=True, check=True).stdout

def go_packages(root):
    """(all package dirs, those with no test file). Leaves out testdata,
    dot and underscore directories, and nested modules; files that carry
    `//go:build ignore` are not part of a package."""
    files = [f for f in git(root, "ls-files", "*.go").split("\n") if f]
    mods = {os.path.dirname(f) for f in git(root, "ls-files", "go.mod", "*/go.mod").split("\n") if f}
    pk, tests = {}, set()
    for f in files:
        d, base = os.path.split(f)
        parts = d.split("/") if d else []
        if any(p == "testdata" or p[:1] in ".#_" for p in parts) or base[:1] in "._":
            continue
        if any(m != "" and (d == m or d.startswith(m + "/")) for m in mods):
            continue
        try:
            head = open(os.path.join(root, f), errors="replace").read()
        except OSError:
            continue
        head = head.split("\npackage ")[0]
        if re.search(r"^//go:build\s+ignore\b", head, re.M):
            continue
        key = "." if d == "" else "./" + d
        pk.setdefault(key, False)
        if base.endswith("_test.go"):
            pk[key] = True
    return set(pk), {p for p, t in pk.items() if not t}

def norm(p):
    p = p.strip().rstrip("/")
    return "." if p in ("", ".", "./") else (p if p.startswith("./") else "./" + p)

# ---- running shell fragments for real ---------------------------------------
def run_items(items, cwd, env_extra=None, path_dir=None):
    env = dict(os.environ, CI_PROJECT_DIR=cwd)
    env.update(env_extra or {})
    if path_dir:
        env["PATH"] = path_dir + os.pathsep + env["PATH"]
    out = ""
    for it in items:
        r = subprocess.run(["sh", "-e", "-c", it], cwd=cwd, env=env, capture_output=True, text=True)
        out += r.stdout + r.stderr
        if r.returncode != 0:
            return r.returncode, out
    return 0, out

def fake_go(d):
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, "go")
    open(p, "w").write('#!/bin/sh\necho "$*" >>"${GOLOG:-/dev/null}"\nout=\n'
                       'while [ $# -gt 0 ]; do case "$1" in -o=*) out=${1#-o=};; -o) out=$2;; esac; shift; done\n'
                       '[ -z "$out" ] || echo "mode: atomic" >"$out"\n')
    os.chmod(p, 0o755)

# ---- the audit: returns [(tag, message)] ------------------------------------
def audit(root, real):
    P = []
    def bad(tag, msg):
        P.append((tag, msg))
    need = ["ci/chunks-manifest.yml", "ci/chunks-jobs.yml", ".gitlab-ci.yml"]
    absent = [f for f in need if not os.path.exists(os.path.join(root, f))]
    for f in absent:
        bad("files", "%s does not exist: the chunk split (#1775) has not been built" % f)
    if absent:
        return P
    man = load(root, "ci/chunks-manifest.yml", False)
    main = load(root, ".gitlab-ci.yml", False)
    doc = load(root, ".gitlab-ci.yml")
    cj = load(root, "ci/chunks-jobs.yml", False)

    # 1: manifest, include, jobs
    mch = {k: v for k, v in (man.get("chunks") or {}).items() if k.startswith("test:go:")}
    if sorted(mch) != sorted(CHUNKS):
        bad("manifest", "the manifest's Go chunks are %s, want %s" % (sorted(mch), sorted(CHUNKS)))
    if "ci/chunks-jobs.yml" not in local_includes(main):
        bad("include", ".gitlab-ci.yml has no local include of ci/chunks-jobs.yml")
    for k, v in cj.items():
        doc.setdefault(k, v)  # judge the jobs even when the include is missing
    for c in CHUNKS:
        if c not in cj:
            bad("jobs", "ci/chunks-jobs.yml has no job %s" % c)
    if "test:go" in doc or "test:go" in cj:
        bad("jobs", "test:go still exists")
    man_pk = {c: [norm(p) for p in (((mch.get(c) or {}).get("tests") or {}).get("go") or [])] for c in CHUNKS}
    for c in CHUNKS:
        if not man_pk[c]:
            bad("manifest", "%s lists no Go packages" % c)
    if any(t == "jobs" for t, _ in P):
        return P
    jobs = {c: job(doc, c) for c in CHUNKS}

    # 2: every package in exactly one chunk, job == manifest + no-test packages
    allp, notest = go_packages(root)
    jpk = {}
    for c in CHUNKS:
        v = (jobs[c].get("variables") or {}).get("GO_PACKAGES")
        if not v:
            bad("pkgs-differ", "%s sets no variables.GO_PACKAGES" % c)
        jpk[c] = {norm(p) for p in str(v or "").split()}
        if not re.search(r"\$\{?GO_PACKAGES\b", "\n".join(script_items(jobs[c]))):
            bad("pkgs-differ", "%s does not run `go test` on $GO_PACKAGES" % c)
        m = set(man_pk[c])
        if m - jpk[c]:
            bad("pkgs-differ", "%s misses manifest packages %s" % (c, sorted(m - jpk[c])))
        extra = jpk[c] - m
        if extra - notest:
            bad("pkgs-differ", "%s runs %s, not in the manifest and with tests" % (c, sorted(extra - notest)))
        for p in sorted((m | jpk[c]) - allp):
            bad("stale-pkg", "%s names %s, which is no Go package here" % (c, p))
    for p in sorted(allp):
        n = [c for c in CHUNKS if p in jpk[c]]
        if not n:
            bad("cover-none", "package %s is in no chunk" % p)
        elif len(n) > 1:
            bad("cover-two", "package %s is in %s" % (p, n))
    if real:
        for p in ("./scripts/routerosfreshness", "./scripts/routerosreference"):
            if p not in jpk["test:go:app"]:
                bad("cover-none", "no-test package %s is not run by test:go:app" % p)

    # 3, 4: how each chunk runs
    heavy = resolve(doc, doc.get(".dev_or_mr_heavy", {}).get("rules"))
    if not heavy:
        bad("rules", ".dev_or_mr_heavy has no rules to compare with")
    images = set()
    owned = {}
    for c in CHUNKS:
        j, items = jobs[c], script_items(jobs[c])
        text = "\n".join(items)
        gt = [l for l in text.split("\n") if re.search(r"\bgo test\b", l)]
        if not gt:
            bad("flags", "%s runs no `go test`" % c)
        for l in gt:
            for rx, what in ((r"(^|\s)-race(\s|$|\\|\")", "-race"), (r"-parallel[ =]8\b", "-parallel 8"),
                             (r"-timeout[ =]40m\b", "-timeout 40m"), (r"-count[ =]1\b", "-count=1")):
                if not re.search(rx, l):
                    bad("flags", "%s: `go test` lacks %s" % (c, what))
            if not re.search(r"-coverprofile[ =]\S", l):
                bad("coverprofile", "%s: `go test` writes no coverage profile" % c)
            if not re.search(r"\$\{?GO_QUARANTINE\b", l):
                bad("quarantine", "%s: `go test` does not take $GO_QUARANTINE" % c)
        if not re.search(r"quarantine-args\.sh\s+go\b", text):
            bad("quarantine", "%s does not set GO_QUARANTINE from quarantine-args.sh go" % c)
        if "10001" not in text:
            bad("uid", "%s does not run as uid 10001" % c)
        if "parallel" in j:
            bad("parallel", "%s has parallel:" % c)
        if re.search(r"CI_NODE_(INDEX|TOTAL)", json.dumps(j, default=str)):
            bad("parallel", "%s reads CI_NODE_INDEX/TOTAL" % c)
        r = j.get("retry")
        if isinstance(r, int) and not isinstance(r, bool):
            if r > 0:
                bad("retry", "%s retries every failure kind" % c)
        elif isinstance(r, dict) and r.get("max", 0):
            w = r.get("when")
            w = [w] if isinstance(w, str) else w
            if not w or set(w) - RETRY_OK:
                bad("retry", "%s retries on %s" % (c, w or "any failure"))
        img = j.get("image")
        img = img.get("name") if isinstance(img, dict) else img
        images.add(img)
        if not (isinstance(img, str) and img.startswith("golang:") and re.search(r"@sha256:[0-9a-f]{64}$", img)):
            bad("image", "%s image is not a pinned golang image: %s" % (c, img))
        if "big" not in (j.get("tags") or []):
            bad("tags", "%s is not on the big lane" % c)
        if heavy and j.get("rules") != heavy:
            bad("rules", "%s runs in other pipelines than dev_or_mr_heavy" % c)
        nd = j.get("needs")
        if nd is None:
            bad("needs", "%s has no needs:" % c)
        for n in nd or []:
            name, opt = (n, False) if isinstance(n, str) else (n.get("job"), n.get("optional"))
            if name != "release_readiness" or not opt:
                bad("needs", "%s needs %s; only optional release_readiness is allowed" % (c, name))
        ap = (j.get("artifacts") or {}).get("paths") or []
        outs = [p for p in ap if str(p).endswith(".out")]
        if not outs:
            bad("artifacts", "%s keeps no .out coverage profile" % c)
        for p in outs:
            if p in owned:
                bad("artifacts", "%s and %s both keep %s" % (owned[p], c, p))
            owned[p] = c
        m = re.search(r"-coverprofile[ =]([^\s'\"\\]+)", text)
        if m and "$" not in m[1] and m[1] not in ap:
            bad("artifacts", "%s writes %s but does not keep it" % (c, m[1]))
    if len(images) > 1:
        bad("image", "chunks use different images: %s" % sorted(map(str, images)))

    # 5: upgrade recordings
    for c in CHUNKS:
        has = any("fetch-upgrade-fixtures.sh" in i for i in script_items(jobs[c]))
        if c != "test:go:storage" and has:
            bad("other-fetch", "%s fetches the upgrade recordings" % c)
    its = script_items(jobs["test:go:storage"])
    fi = [n for n, i in enumerate(its) if "fetch-upgrade-fixtures.sh" in i]
    chk = [(n, i) for n, i in enumerate(its) if "upgrade-fixture-" in i and "fetch-upgrade-fixtures.sh" not in i]
    if not fi:
        bad("storage-fetch", "test:go:storage does not fetch the upgrade recordings")
    if not chk:
        bad("storage-fetch", "test:go:storage has no step that checks .upgrade-fixtures/ holds recordings")
    else:
        if fi and min(n for n, _ in chk) < fi[0]:
            bad("storage-fetch", "the recordings check runs before the fetch")
        frag = [i for _, i in chk]
        for state, want in (("absent", 1), ("empty", 1), ("junk", 1), ("recording", 0)):
            sb = tempfile.mkdtemp()
            try:
                d = os.path.join(sb, ".upgrade-fixtures")
                if state != "absent":
                    os.makedirs(d)
                if state == "junk":
                    open(os.path.join(d, "notes.txt"), "w").write("x")
                if state == "recording":
                    open(os.path.join(d, "upgrade-fixture-v1.tar.gz"), "w").write("x")
                rc, out = run_items(frag, sb)
                if (rc != 0) != bool(want):
                    bad("storage-fetch", "recordings check with %s folder exits %d" % (state, rc))
                if want and not out.strip():
                    bad("storage-fetch", "recordings check with %s folder fails without saying why" % state)
            finally:
                shutil.rmtree(sb)

    # 6: counts of the real program, authe2e and api only
    for c in ("test:go:authe2e", "test:go:api"):
        text = "\n".join(script_items(jobs[c])) + json.dumps(jobs[c].get("variables") or {})
        m = re.search(r"MIKROVIEW_COVERDIR=['\"]?([^'\" \\]+)", text)
        frag = [i for i in script_items(jobs[c]) if "covdata" in i]
        if not m:
            bad("counts", "%s does not set MIKROVIEW_COVERDIR" % c)
            continue
        if not frag:
            bad("counts", "%s has no covdata step that saves the counts" % c)
            continue
        for state, want in (("none", 1), ("counts", 0)):
            sb = tempfile.mkdtemp()
            try:
                cov = re.sub(r"\$\{?CI_PROJECT_DIR\}?", sb, m[1])
                if not os.path.isabs(cov):
                    cov = os.path.join(sb, cov)
                os.makedirs(cov)
                if state == "counts":
                    for n in ("covmeta.abc", "covcounters.abc.1.2"):
                        open(os.path.join(cov, n), "w").write("x")
                log = os.path.join(sb, "go.log")
                fake_go(os.path.join(sb, "bin"))
                rc, out = run_items(frag, sb, {"GOLOG": log}, os.path.join(sb, "bin"))
                if (rc != 0) != bool(want):
                    bad("counts", "%s: saving counts with %s exits %d" % (c, state, rc))
                if want and not out.strip():
                    bad("counts", "%s: no counts fails without saying why" % c)
                if not want:
                    seen = open(log).read() if os.path.exists(log) else ""
                    if not re.search(r"covdata\s+textfmt\b.*-o", seen):
                        bad("counts", "%s: counts present but no text profile is written (go %s)" % (c, seen.strip()))
            finally:
                shutil.rmtree(sb)
    for c in CHUNKS:
        if c not in ("test:go:authe2e", "test:go:api") and any("covdata" in i for i in script_items(jobs[c])):
            pass  # extra counts in other chunks are not refused

    # 7: coverage:go
    if "coverage:go" not in main:
        bad("coverage-go", "coverage:go is not a job in .gitlab-ci.yml")
        return P
    cg = job(doc, "coverage:go")
    gt = "\n".join(script_items(cg))
    ndn = {}
    for n in cg.get("needs") or []:
        if isinstance(n, str):
            ndn[n] = True
        else:
            ndn[n.get("job")] = n.get("artifacts", True)
    for c in CHUNKS:
        if c not in ndn:
            bad("coverage-go", "coverage:go does not need %s" % c)
        elif not ndn[c]:
            bad("coverage-go", "coverage:go does not take %s's artifacts" % c)
    if re.search(r"\bgo test\b", gt):
        bad("coverage-go", "coverage:go runs go test")
    if "merge-coverprofiles.py" not in gt or "coverage-floor.py" not in gt:
        bad("coverage-go", "coverage:go must run merge-coverprofiles.py and coverage-floor.py")
    if heavy and cg.get("rules") != heavy:
        bad("coverage-go", "coverage:go does not run in the chunks' pipelines")
    a = cg.get("artifacts") or {}
    if "coverage.out" not in (a.get("paths") or []) or str(a.get("expire_in")) not in ("1 week", "7 days", "1 weeks"):
        bad("coverage-go", "coverage.out is not kept as an artifact for a week")
    if any(t == "coverage-go" for t, _ in P) or any(t == "artifacts" for t, _ in P):
        return P
    items = script_items(cg)
    profiles = {c: [p for p in (jobs[c].get("artifacts") or {}).get("paths", []) if p.endswith(".out") and "$" not in p and "*" not in p]
                for c in CHUNKS}
    mrg = os.path.join(root, "scripts/merge-coverprofiles.py")
    for gone in [None] + CHUNKS:
        sb = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(sb, "scripts"))
            shutil.copy(MERGER, os.path.join(sb, "scripts/merge-coverprofiles.py"))
            open(os.path.join(sb, "scripts/coverage-floor.py"), "w").write(
                "import sys\nopen('floor.log','a').write(' '.join(sys.argv[1:])+'\\n')\n"
                "sys.exit(0 if len(sys.argv) > 1 and __import__('os').path.exists(sys.argv[1]) else 1)\n")
            n = 0
            for c in CHUNKS:
                if c == gone:
                    continue
                for p in profiles[c]:
                    n += 1
                    os.makedirs(os.path.dirname(os.path.join(sb, p)) or sb, exist_ok=True)
                    open(os.path.join(sb, p), "w").write("mode: atomic\nexample.com/m/p%d/f.go:1.1,2.1 2 1\n" % n)
            rc, out = run_items(items, sb, None, None)
            if gone is None:
                if rc != 0:
                    bad("coverage-go", "coverage:go fails with every profile present: %s" % out.strip()[-200:])
                elif not os.path.exists(os.path.join(sb, "coverage.out")):
                    bad("coverage-go", "coverage:go leaves no coverage.out")
                else:
                    got = open(os.path.join(sb, "coverage.out")).read().count("/f.go:")
                    if got != n:
                        bad("coverage-go", "coverage.out holds %d blocks, want %d" % (got, n))
                    if "coverage.out" not in (open(os.path.join(sb, "floor.log")).read() if os.path.exists(os.path.join(sb, "floor.log")) else ""):
                        bad("coverage-go", "coverage-floor.py is not run on coverage.out")
            elif rc == 0:
                bad("coverage-go", "coverage:go passes with %s's profiles missing" % gone)
        finally:
            shutil.rmtree(sb)
    return P

# ---- the real repository ----------------------------------------------------
problems = audit(REAL, True)
for f in ("ci/chunks-manifest.yml", "ci/chunks-jobs.yml", ".gitlab-ci.yml"):
    check(os.path.exists(os.path.join(REAL, f)), "%s exists" % f,
          "missing: the five Go chunks (#1775) are not built")
tags = sorted({t for t, _ in problems})
check(not problems, "the real chunk files follow every rule",
      "\n    " + "\n    ".join("[%s] %s" % x for x in problems[:40]))

# ---- scratch repositories ---------------------------------------------------
IMG = "golang:1.27.5@sha256:" + "ab" * 32

def chunk_text(name, pkgs, short, storage=False, counts=False, extra=""):
    s = ['"%s":' % name, "  extends: .go-chunk", "  variables:", '    GO_PACKAGES: "%s"' % pkgs,
         "  needs:", "    - {job: release_readiness, optional: true}", "  script:"]
    if storage:
        s += ["    - scripts/fetch-upgrade-fixtures.sh",
              "    - |",
              '      if ! ls "$CI_PROJECT_DIR"/.upgrade-fixtures/upgrade-fixture-*.tar.gz >/dev/null 2>&1; then',
              '        echo "no upgrade-fixture-*.tar.gz in .upgrade-fixtures/: the recordings were not fetched"',
              "        exit 1", "      fi"]
    s += ["    - useradd -m -u 10001 ci-test",
          "    - GO_QUARANTINE=$(scripts/quarantine-args.sh go)",
          "    - export GO_QUARANTINE",
          "    - |",
          "      su ci-test -c \"cd '$CI_PROJECT_DIR' && HOME=/home/ci-test %s go test $GO_PACKAGES -race -parallel 8 -timeout 40m -count=1 -coverprofile=coverage-%s.out \\$GO_QUARANTINE\""
          % ("MIKROVIEW_COVERDIR='$CI_PROJECT_DIR/.coverdata/go'" if counts else "", short)]
    if counts:
        s += ["    - |",
              '      covdir="$CI_PROJECT_DIR/.coverdata/go"',
              '      if ! ls "$covdir"/covcounters.* >/dev/null 2>&1; then',
              '        echo "no coverage counts from the real program in $covdir (#1451)"',
              "        exit 1", "      fi",
              '      go tool covdata textfmt -i="$covdir" -o=coverage-program-%s.out' % short]
    paths = ["coverage-%s.out" % short] + (["coverage-program-%s.out" % short] if counts else [])
    s += ["  artifacts:", "    paths: [%s]" % ", ".join(paths), "    expire_in: 1 week"]
    return "\n".join(s) + extra + "\n"

CH = {  # name: (short, packages, storage, counts)
    "test:go:authe2e": ("authe2e", "./internal/authe2e", False, True),
    "test:go:api": ("api", "./internal/api", False, True),
    "test:go:storage": ("storage", "./internal/persist", True, False),
    "test:go:app": ("app", "./internal/app ./scripts/nt", False, False),
    "test:go:repo": ("repo", ". ./internal/repo", False, False),
}

def write(root, rel, text):
    p = os.path.join(root, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, "w").write(text)

def fixture():
    root = tempfile.mkdtemp()
    write(root, "go.mod", "module example.com/m\n")
    write(root, "main.go", "package main\n")
    write(root, "main_test.go", "package main\n")
    for d in ("internal/authe2e", "internal/api", "internal/persist", "internal/app", "internal/repo"):
        write(root, d + "/x.go", "package x\n")
        write(root, d + "/x_test.go", "package x\n")
    write(root, "scripts/nt/nt.go", "package main\n")                      # no tests
    write(root, "scripts/skip/skip.go", "//go:build ignore\n\npackage main\n")  # not a package
    write(root, "internal/api/testdata/t/t.go", "package t\n")             # testdata
    write(root, "tools/go.mod", "module example.com/tools\n")              # separate module
    write(root, "tools/t.go", "package tools\n")
    man = ["version: 1", "jobs_file: ci/chunks-jobs.yml", "chunks:"]
    for c, (short, pk, st, cn) in CH.items():
        man += ['  "%s":' % c, "    tests:", "      go:"]
        man += ['        - "%s"' % p for p in pk.split() if p != "./scripts/nt"]
        man += ["      paths: []"]
    write(root, "ci/chunks-manifest.yml", "\n".join(man) + "\n")
    jobs = [".go-chunk:", "  image: " + IMG, "  tags: [big]", "  timeout: 60m",
            "  rules: !reference [.dev_or_mr_heavy, rules]", ""]
    for c, (short, pk, st, cn) in CH.items():
        jobs.append(chunk_text(c, pk, short, st, cn))
    write(root, "ci/chunks-jobs.yml", "\n".join(jobs))
    write(root, ".gitlab-ci.yml", """include:
  - local: /ci/chunks-jobs.yml
default:
  tags: [big]
.dev_or_mr:
  rules:
    - if: '$CI_PIPELINE_SOURCE == "push"'
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
.dev_or_mr_heavy: &dev_or_mr_heavy
  rules:
    - !reference [.dev_or_mr, rules]
release_readiness:
  script: ["true"]
coverage:go:
  <<: *dev_or_mr_heavy
  needs:
    - job: test:go:authe2e
      artifacts: true
    - job: test:go:api
      artifacts: true
    - job: test:go:storage
      artifacts: true
    - job: test:go:app
      artifacts: true
    - job: test:go:repo
      artifacts: true
  script:
    - |
      for f in coverage-authe2e.out coverage-program-authe2e.out coverage-api.out coverage-program-api.out coverage-storage.out coverage-app.out coverage-repo.out; do
        [ -s "$f" ] || { echo "missing profile $f"; exit 1; }
      done
    - python3 scripts/merge-coverprofiles.py coverage.out coverage-*.out
    - python3 scripts/coverage-floor.py coverage.out
  artifacts:
    paths: [coverage.out]
    expire_in: 1 week
""")
    git(root, "init", "-q")
    git(root, "add", "-A")
    return root

def mutate(root, rel, old, new, count=1):
    t = open(os.path.join(root, rel)).read()
    if old not in t:
        raise SystemExit("the fixture does not hold %r in %s: fix the test" % (old, rel))
    open(os.path.join(root, rel), "w").write(t.replace(old, new, count))

def case(label, want, edit):
    root = fixture()
    try:
        edit(root)
        git(root, "add", "-A")
        got = {t for t, _ in audit(root, False)}
        check(want in got, "scratch: %s is refused as [%s]" % (label, want), "got %s" % sorted(got))
    finally:
        shutil.rmtree(root)

root = fixture()
try:
    p = audit(root, False)
    check(not p, "scratch: the good fixture passes every rule", "\n    " + "\n    ".join("[%s] %s" % x for x in p))
finally:
    shutil.rmtree(root)

J, M, C = "ci/chunks-jobs.yml", "ci/chunks-manifest.yml", ".gitlab-ci.yml"
def new_pkg(r):
    write(r, "internal/new/n.go", "package n\n"); write(r, "internal/new/n_test.go", "package n\n")
case("a new package in no chunk", "cover-none", new_pkg)
def drop_pkg(r):
    mutate(r, J, '"./internal/persist"', '""'); mutate(r, M, '        - "./internal/persist"\n', "")
case("a package dropped from manifest and job", "cover-none", drop_pkg)
def two(r):
    mutate(r, J, '"./internal/persist"', '"./internal/persist ./internal/api"')
    mutate(r, M, '        - "./internal/persist"\n', '        - "./internal/persist"\n        - "./internal/api"\n')
case("a package in two chunks", "cover-two", two)
case("a job whose packages differ from the manifest", "pkgs-differ", lambda r: mutate(r, J, '"./internal/api"', '"./internal/api ./internal/repo"'))
case("a job missing a manifest package", "pkgs-differ", lambda r: mutate(r, J, '". ./internal/repo"', '"."'))
case("an extra tested package on a job", "pkgs-differ", lambda r: mutate(r, J, '"./internal/app ./scripts/nt"', '"./internal/app ./scripts/nt ./internal/x"'))
case("a missing chunk in coverage:go needs", "coverage-go", lambda r: mutate(r, C, "    - job: test:go:repo\n      artifacts: true\n", ""))
case("a chunk's artifacts switched off in coverage:go", "coverage-go", lambda r: mutate(r, C, "job: test:go:repo\n      artifacts: true", "job: test:go:repo\n      artifacts: false"))
case("parallel: on a chunk", "parallel", lambda r: mutate(r, J, "  extends: .go-chunk\n", "  extends: .go-chunk\n  parallel: 2\n"))
case("a script_failure retry", "retry", lambda r: mutate(r, J, "  extends: .go-chunk\n", "  extends: .go-chunk\n  retry: {max: 2, when: [script_failure]}\n"))
case("a retry of everything", "retry", lambda r: mutate(r, J, "  extends: .go-chunk\n", "  extends: .go-chunk\n  retry: 2\n"))
case("a chunk without -race", "flags", lambda r: mutate(r, J, " -race", ""))
case("a chunk without -count=1", "flags", lambda r: mutate(r, J, " -count=1", ""))
case("a chunk without the quarantine arguments", "quarantine", lambda r: mutate(r, J, " \\$GO_QUARANTINE", ""))
case("a chunk without a coverage profile", "coverprofile", lambda r: mutate(r, J, " -coverprofile=coverage-app.out", ""))
case("a chunk run as root", "uid", lambda r: mutate(r, J, "useradd -m -u 10001 ci-test", "true"))
case("an unpinned image", "image", lambda r: mutate(r, J, "  image: " + IMG, "  image: golang:1.27.5"))
case("a chunk off the big lane", "tags", lambda r: mutate(r, J, "  tags: [big]", "  tags: [light]"))
case("a chunk in other pipelines", "rules", lambda r: mutate(r, J, "  rules: !reference [.dev_or_mr_heavy, rules]", "  rules: [{if: '$CI_COMMIT_BRANCH'}]"))
case("a chunk waiting on another job", "needs", lambda r: mutate(r, J, '"test:go:app":\n  extends: .go-chunk\n  variables:\n    GO_PACKAGES: "./internal/app ./scripts/nt"\n  needs:\n    - {job: release_readiness, optional: true}',
                                                '"test:go:app":\n  extends: .go-chunk\n  variables:\n    GO_PACKAGES: "./internal/app ./scripts/nt"\n  needs:\n    - {job: test:go:api}'))
case("a chunk with no needs", "needs", lambda r: mutate(r, J, "  needs:\n    - {job: release_readiness, optional: true}\n", "", 1))
case("two chunks keeping the same profile", "artifacts", lambda r: mutate(r, J, "paths: [coverage-app.out]", "paths: [coverage-repo.out]"))
case("test:go left behind", "jobs", lambda r: write(r, "ci/chunks-jobs.yml", open(os.path.join(r, J)).read() + 'test:go:\n  script: ["true"]\n'))
case("the include dropped", "include", lambda r: mutate(r, C, "include:\n  - local: /ci/chunks-jobs.yml\n", ""))
case("a chunk missing from the jobs file", "jobs", lambda r: mutate(r, J, '"test:go:repo":', '"test:go:other":'))
case("a manifest chunk missing", "manifest", lambda r: mutate(r, M, '  "test:go:repo":', '  "test:go:other":'))
case("a package the repository does not have", "stale-pkg", lambda r: mutate(r, M, '        - "./internal/repo"', '        - "./internal/repo"\n        - "./internal/gone"'))

# storage: the empty-folder check
FIX_CHK = '      if ! ls "$CI_PROJECT_DIR"/.upgrade-fixtures/upgrade-fixture-*.tar.gz >/dev/null 2>&1; then\n        echo "no upgrade-fixture-*.tar.gz in .upgrade-fixtures/: the recordings were not fetched"\n        exit 1\n      fi'
case("storage without the empty-folder check", "storage-fetch", lambda r: mutate(r, J, "    - |\n" + FIX_CHK + "\n", ""))
case("storage with a check that passes on an empty folder", "storage-fetch",
     lambda r: mutate(r, J, FIX_CHK, '      ls "$CI_PROJECT_DIR"/.upgrade-fixtures/ >/dev/null # upgrade-fixture-*.tar.gz'))
case("storage with a check that never fails", "storage-fetch",
     lambda r: mutate(r, J, FIX_CHK, '      echo "found upgrade-fixture-*.tar.gz"'))
case("storage with a silent check", "storage-fetch",
     lambda r: mutate(r, J, '        echo "no upgrade-fixture-*.tar.gz in .upgrade-fixtures/: the recordings were not fetched"\n', ""))
case("storage that counts any file as a recording", "storage-fetch",
     lambda r: mutate(r, J, 'ls "$CI_PROJECT_DIR"/.upgrade-fixtures/upgrade-fixture-*.tar.gz >/dev/null 2>&1', 'ls "$CI_PROJECT_DIR"/.upgrade-fixtures/* >/dev/null 2>&1; : upgrade-fixture-*.tar.gz'))
case("storage without the fetch", "storage-fetch", lambda r: mutate(r, J, "    - scripts/fetch-upgrade-fixtures.sh\n", ""))
case("another chunk fetching the recordings", "other-fetch",
     lambda r: mutate(r, J, '"test:go:repo":\n  extends: .go-chunk\n  variables:\n    GO_PACKAGES: ". ./internal/repo"\n  needs:\n    - {job: release_readiness, optional: true}\n  script:\n',
                  '"test:go:repo":\n  extends: .go-chunk\n  variables:\n    GO_PACKAGES: ". ./internal/repo"\n  needs:\n    - {job: release_readiness, optional: true}\n  script:\n    - scripts/fetch-upgrade-fixtures.sh\n'))

# counts of the real program
CNT = '      if ! ls "$covdir"/covcounters.* >/dev/null 2>&1; then\n        echo "no coverage counts from the real program in $covdir (#1451)"\n        exit 1\n      fi\n'
case("counts saved with no check for counts", "counts", lambda r: mutate(r, J, CNT, "", 1))
case("counts check that never fails", "counts", lambda r: mutate(r, J, CNT, '      ls "$covdir"/covcounters.* >/dev/null 2>&1 || true\n', 1))
case("counts never written as a text profile", "counts", lambda r: mutate(r, J, "go tool covdata textfmt -i=", "go tool covdata percent -i=", 1))
case("authe2e or api without MIKROVIEW_COVERDIR", "counts", lambda r: mutate(r, J, "MIKROVIEW_COVERDIR='$CI_PROJECT_DIR/.coverdata/go' ", "", 1))

# coverage:go
case("coverage:go that runs go test", "coverage-go", lambda r: mutate(r, C, "    - python3 scripts/coverage-floor.py coverage.out", "    - go test ./...\n    - python3 scripts/coverage-floor.py coverage.out"))
case("coverage:go that merges whatever is there", "coverage-go",
     lambda r: mutate(r, C, '      for f in coverage-authe2e.out coverage-program-authe2e.out coverage-api.out coverage-program-api.out coverage-storage.out coverage-app.out coverage-repo.out; do\n        [ -s "$f" ] || { echo "missing profile $f"; exit 1; }\n      done\n', "      true\n"))
case("coverage:go without the floor check", "coverage-go", lambda r: mutate(r, C, "    - python3 scripts/coverage-floor.py coverage.out\n", ""))
case("coverage:go with a day's artifact", "coverage-go", lambda r: mutate(r, C, "expire_in: 1 week", "expire_in: 1 day"))
case("coverage:go in other pipelines", "coverage-go", lambda r: mutate(r, C, "  <<: *dev_or_mr_heavy\n", "  rules: [{if: '$CI_COMMIT_BRANCH'}]\n"))
case("coverage:go missing", "coverage-go", lambda r: mutate(r, C, "coverage:go:", "coverage-all:"))

# missing files give clear messages
root = tempfile.mkdtemp()
try:
    write(root, ".gitlab-ci.yml", "x:\n  script: ['true']\n")
    git(root, "init", "-q")
    msgs = [m for t, m in audit(root, False) if t == "files"]
    check(len(msgs) == 2 and all("does not exist" in m for m in msgs), "scratch: absent manifest and jobs file are named, not a traceback", str(msgs))
finally:
    shutil.rmtree(root)

sys.exit(1 if fails else 0)
PY
