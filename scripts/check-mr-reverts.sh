#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Fails a merge request whose branch undoes work the target already has
# (#1771): one commit that was a snapshot of an older tree once reverted 146
# files and deleted 22, and every other job stayed green.
#
# Usage: scripts/check-mr-reverts.sh <target-ref>
#
# Judges only what the branch changed since its merge base with the target:
#   1. VERSION must not go down.
#   2. A file must not return to content it had earlier in the target's history.
#   3. A file added in the 30 days before the merge base must not be deleted.
# A line "Reverts-file: <path>" in any of the branch's commit messages allows
# 2 and 3 for that path; "Reverts-file: <dir>/" allows everything below it.
#
# Exit 0: nothing found. 1: found, listed on stdout. 2: could not check.
# Needs git, python3 and the full history (GIT_DEPTH: 0 in CI).
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: check-mr-reverts.sh <target-ref>" >&2
  exit 2
fi
exec python3 -I - "$1" <<'PY'
import re, subprocess, sys

WINDOW = 30 * 86400
NONE = "0" * 40


def git(*args):
    r = subprocess.run(["git", *args], capture_output=True)
    if r.returncode:
        err = r.stderr.decode(errors="replace").strip()
        raise RuntimeError(f"git {args[0]} failed: {err or 'no output'}")
    return r.stdout.decode(errors="surrogateescape")


def raw_entries(out):
    """Yields (old blob, new blob, status, path, new path) from -z --raw output."""
    fields = out.split("\0")
    i = 0
    while i < len(fields):
        meta = fields[i].lstrip("\n")
        i += 1
        if not meta.startswith(":"):
            continue
        _, _, old, new, status = meta[1:].split(" ")
        path = fields[i]
        i += 1
        new_path = path
        if status[0] in "RC":
            new_path = fields[i]
            i += 1
        yield old, new, status[0], path, new_path


def version(ref):
    try:
        text = git("show", f"{ref}:VERSION").strip()
    except RuntimeError:
        return None, ""
    m = re.fullmatch(r"v?(\d+(?:\.\d+)*)", text)
    return (tuple(int(n) for n in m[1].split(".")) if m else None), text


def check(target):
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        raise RuntimeError("this is a shallow clone, so older versions of the files cannot be seen")
    git("rev-parse", "--verify", "--quiet", f"{target}^{{commit}}")
    base = git("merge-base", target, "HEAD").strip()

    found = []
    old_v, old_text = version(base)
    new_v, new_text = version("HEAD")
    if old_v and new_v and new_v < old_v:
        found.append(f"VERSION: goes down from {old_text} to {new_text} (cannot be declared)")

    declared = set(re.findall(r"^Reverts-file:[ \t]*(.+?)[ \t\r]*$", git("log", "--format=%B", f"{base}..HEAD"), re.M))
    dirs = tuple(d for d in declared if d.endswith("/"))

    def allowed(path):
        return path in declared or (bool(dirs) and path.startswith(dirs))

    changed, deleted = {}, set()
    for old, new, status, path, _ in raw_entries(git("diff", "--raw", "--no-abbrev", "-z", "-M100%", base, "HEAD")):
        if allowed(path) or status in "RC":
            continue
        if path == "VERSION" and found:
            continue  # already reported above
        if status == "D":
            deleted.add(path)
        elif old != new:
            changed[path] = new

    if changed or deleted:
        since = int(git("show", "-s", "--format=%ct", base)) - WINDOW
        # -m shows a merge against each parent, so a version that only ever
        # existed in a merge commit is seen too.
        log = git("log", "--format=%x00commit %ct", "--raw", "--no-abbrev", "-z", "-m", "--no-renames", base)
        when, recent, reverted = 0, set(), set()
        for part in re.split(r"\0+commit (?=\d+(?:\0|\n|$))", "\0" + log):
            m = re.match(r"\d+", part)
            if not m:
                continue
            when = int(m[0])
            for old, new, status, path, _ in raw_entries(part[m.end():].lstrip("\0\n")):
                if path in changed and changed[path] in (old, new) and changed[path] != NONE:
                    reverted.add(path)
                if path in deleted and status == "A" and when >= since:
                    recent.add(path)
        found += [f"{p}: goes back to a version the target has already moved on from" for p in sorted(reverted)]
        found += [f"{p}: deleted, though the target added it in the last 30 days" for p in sorted(recent)]
    return found


try:
    found = check(sys.argv[1])
except (RuntimeError, OSError, ValueError) as e:
    print(f"check-mr-reverts: could not check: {e}", file=sys.stderr)
    sys.exit(2)
sys.stdout.reconfigure(errors="surrogateescape")
if not found:
    print("check-mr-reverts: the branch undoes nothing the target already has")
    sys.exit(0)
for line in found:
    print(line)
print("If this is meant, say so in a commit message on the branch, one line per path (a path ending in / covers a directory): Reverts-file: <path>")
sys.exit(1)
PY
