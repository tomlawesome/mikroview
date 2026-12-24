#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Keep the test:go-docs job (#1645) in step with the Go tests that read docs.

A merge request into batch-a or batch-b skips the Go chunks (batch intake), so a
README or docs/ edit can break a Go test that asserts on that text and nobody
sees it until the batch merges. test:go-docs runs just those tests on such a
merge request. Its package list (DOCS_TEST_PACKAGES) and -run pattern
(DOCS_TEST_RUN) are variables on the job in .gitlab-ci.yml.

This guard is what stops that list rotting. It reads every *_test.go file and
finds each top-level Test function that reads a doc file, directly or through
a helper function or constant in the same package, then exits 1 if

  - such a test is not in DOCS_TEST_PACKAGES and matched by DOCS_TEST_RUN,
  - DOCS_TEST_RUN names a test that is no longer a doc-reading test (a
    renamed test would otherwise run nothing and pass), or
  - a doc file a test names outright is not matched by the job's
    `changes:` list, so editing it would not start the job.

A doc path is a string literal that is, whole, a path under docs/ or site/,
README.md, SECURITY.md or CHANGELOG.md, or exactly "docs" or "site" (the
directory, as a filepath.Join argument).

Exit codes: 0 in step; 1 out of step; 2 the job could not be read.
"""
import argparse
import os
import re
import subprocess
import sys

JOB = "test:go-docs"
DOC_LIT = re.compile(
    r'"((?:\.\./)*(?:docs(?:/[^"\s]*)?|site(?:/[^"\s]*)?|README\.md|SECURITY\.md|CHANGELOG\.md))"')
FUNC = re.compile(r"^func (?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[(\[]")
DECL = re.compile(r"^\s*(?:const\s+|var\s+)?([A-Za-z_]\w*)\s*(?:[A-Za-z_.]+\s*)?=\s*(.*)$")


MESSAGE = re.compile(r"\b(?:Contains|HasPrefix|HasSuffix|Errorf|Fatalf|Error|Fatal|Logf|Log|Skipf)\(")


def doc_lits(body):
    """Doc path literals the body could read: not those on a line that only
    checks or reports text (strings.Contains, t.Errorf, ...)."""
    return [m for line in body.split("\n") if not MESSAGE.search(line)
            for m in DOC_LIT.findall(line)]


def glob_re(pat):
    out = ""
    segs = pat.split("/")
    for i, seg in enumerate(segs):
        last = i == len(segs) - 1
        if seg == "**":
            out += "(?:[^/]+/)*[^/]+" if last else "(?:[^/]+/)*"
            continue
        out += "".join("[^/]*" if c == "*" else "[^/]" if c == "?" else re.escape(c) for c in seg)
        if not last:
            out += "/"
    return re.compile("^" + out + "$")


def load_job(ci_file):
    import yaml

    class Loader(yaml.SafeLoader):
        pass

    Loader.add_constructor("!reference", lambda ld, node: {"!reference": ld.construct_sequence(node)})
    with open(ci_file, encoding="utf-8") as fh:
        doc = yaml.load(fh, Loader=Loader)  # noqa: S506 -- SafeLoader subclass
    job = doc.get(JOB) if isinstance(doc, dict) else None
    if not isinstance(job, dict):
        print(f"docs-tests-guard: no {JOB} job in {ci_file}", file=sys.stderr)
        sys.exit(2)
    var = job.get("variables") or {}
    pkgs, run = var.get("DOCS_TEST_PACKAGES"), var.get("DOCS_TEST_RUN")
    if not isinstance(pkgs, str) or not isinstance(run, str):
        print(f"docs-tests-guard: {JOB} has no DOCS_TEST_PACKAGES / DOCS_TEST_RUN variables",
              file=sys.stderr)
        sys.exit(2)
    changes = []
    for rule in job.get("rules") or []:
        if isinstance(rule, dict) and isinstance(rule.get("changes"), list):
            changes += [c for c in rule["changes"] if isinstance(c, str)]
    return pkgs.split(), run, changes


def go_files(root):
    out = subprocess.run(["git", "-C", root, "ls-files", "*_test.go"],
                         capture_output=True, text=True, check=True).stdout
    return [f for f in out.splitlines() if f]


def parse(root, files):
    """{dir: {name: (body, is_test)}}: top-level funcs plus package-level
    constants and variables (body = the declaration line)."""
    pkgs = {}
    for rel in files:
        d = os.path.dirname(rel) or "."
        defs = pkgs.setdefault(d, {})
        with open(os.path.join(root, rel), encoding="utf-8") as fh:
            lines = fh.read().split("\n")
        i = 0
        while i < len(lines):
            line = lines[i]
            m = FUNC.match(line)
            if m:
                j = i
                if not (line.rstrip().endswith("}") and "{" in line):
                    while j + 1 < len(lines) and lines[j] != "}":
                        j += 1
                name = m.group(1)
                is_test = bool(re.match(r"Test[A-Z0-9_]", name)) and "*testing.T" in line
                prev = defs.get(name, ("", False))
                defs[name] = (prev[0] + "\n".join(lines[i:j + 1]), is_test or prev[1])
                i = j + 1
                continue
            m = DECL.match(line)
            if m and not line.startswith("\t\t"):
                defs[m.group(1)] = (defs.get(m.group(1), ("", False))[0] + line, False)
            i += 1
    return pkgs


def readers(defs):
    """Names whose body names a doc path, then every name that uses one."""
    hit = {n for n, (body, _) in defs.items() if doc_lits(body)}
    changed = True
    while changed:
        changed = False
        for n, (body, _) in defs.items():
            if n in hit:
                continue
            if any(re.search(rf"\b{re.escape(h)}\b", body) for h in hit):
                hit.add(n)
                changed = True
    return hit


def main():
    ap = argparse.ArgumentParser()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ap.add_argument("--root", default=root)
    ap.add_argument("--ci-file", default=None)
    args = ap.parse_args()
    ci = args.ci_file or os.path.join(args.root, ".gitlab-ci.yml")
    job_pkgs, run, changes = load_job(ci)
    try:
        run_rx = re.compile(run)
    except re.error as e:
        print(f"docs-tests-guard: DOCS_TEST_RUN is not a regular expression: {e}", file=sys.stderr)
        return 2
    change_rx = [glob_re(c) for c in changes]

    problems, found, need_files = [], set(), set()
    for d, defs in sorted(parse(args.root, go_files(args.root)).items()):
        hit = readers(defs)
        pkg = "." if d == "." else "./" + d
        for n in sorted(hit):
            body, is_test = defs[n]
            for lit in doc_lits(body):
                lit = re.sub(r"^(?:\.\./)+", "", lit)
                if re.search(r"\.\w+$", lit):
                    need_files.add((lit, f"{pkg} {n}"))
            if not is_test:
                continue
            found.add((pkg, n))
            if pkg not in job_pkgs:
                problems.append(f"{n} ({pkg}) reads a doc file but {pkg} is not in DOCS_TEST_PACKAGES")
            if not run_rx.search(n):
                problems.append(f"{n} ({pkg}) reads a doc file but DOCS_TEST_RUN does not match it")
    names = {n for _, n in found}
    m = re.fullmatch(r"\^\(([\w|]+)\)\$", run)
    if m:
        for n in m.group(1).split("|"):
            if n not in names:
                problems.append(f"DOCS_TEST_RUN names {n}, which is no longer a test that reads a doc file")
    else:
        problems.append("DOCS_TEST_RUN must have the form ^(TestA|TestB)$ so every name can be checked")
    for pkg in job_pkgs:
        if not any(p == pkg for p, _ in found):
            problems.append(f"DOCS_TEST_PACKAGES lists {pkg}, which has no test that reads a doc file")
    for path, who in sorted(need_files):
        if not any(r.match(path) for r in change_rx):
            problems.append(f"{path} (read by {who}) is not matched by {JOB}'s changes: list")

    if problems:
        print(f"docs-tests-guard: {JOB} in {ci} is out of step with the Go tests that read docs (#1645):",
              file=sys.stderr)
        for p in sorted(set(problems)):
            print(f"  {p}", file=sys.stderr)
        return 1
    print(f"docs-tests-guard: {len(found)} doc-reading test(s) in {len(job_pkgs)} package(s), "
          f"all covered by {JOB}. PASS.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
