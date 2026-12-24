#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
#
# Proves a token sweep changed nothing a browser computes (#1780).
#
# The rule every sweep onto the scales follows is "each token holds the value it
# replaces": `4px` becomes `var(--space-4)`, which *is* `4px`. That makes the
# whole substitution checkable rather than a thing to photograph -- expand every
# scale token in the new text back to the value app.css gives it, and the result
# must be the same CSS as before the sweep.
#
# This is a stronger check than a screenshot comparison, which can only speak for
# the scenes it photographs and the states they happen to be in. A file that
# matches here cannot render differently, in any state, on any screen.
#
#   scripts/sweep-equivalence.py <base-commit>
#
# Exits 1, naming the declarations, if any file differs, and 2 if the base cannot
# be read or no file was compared: that proves nothing. Not a CI job: it
# compares a branch against the commit its sweep started from, which is a
# question only during that branch's review.

import re
import subprocess
import sys

GIT = "/usr/bin/git"
# The prefixes of the scale tokens (docs/decisions/themes.md decision 9).
SCALES = r"(?:space|radius|stroke|text|tracking|motion|ease)-[\w-]+"


def show(rev: str, path: str) -> str | None:
    r = subprocess.run([GIT, "show", f"{rev}:{path}"], check=False, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def scale_tokens(app_css: str) -> dict[str, str]:
    """Each scale token and the value it holds, read from app.css itself."""
    at = app_css.index("The scales")
    block = app_css[at : app_css.index("\n}", at)]
    return dict(re.findall(rf"^\s*--({SCALES}):\s*([^;]+);", block, re.MULTILINE))


def expand(text: str, tokens: dict[str, str]) -> str:
    """var(--space-8) -> 8px. One pass is enough: no token's value holds a var()."""
    return re.sub(r"var\(\s*--([\w-]+)\s*\)", lambda m: tokens.get(m.group(1), m.group(0)), text)


def normalise(text: str) -> str:
    """The form a browser would agree with: no comments, no reflow, times in ms.

    Comments are restored to their pre-sweep text by hand, and a declaration
    moved onto its own line is not a change anything renders. A duration in
    seconds is the same computed value as the same duration in milliseconds,
    and the motion tokens are declared in ms -- so a swept `0.35s` comes back
    as `350ms`, a difference in the text and in nothing else.
    """
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.DOTALL)
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.DOTALL)
    text = re.sub(
        r"(?<![\w.])(\d*\.?\d+)s(?![\w%])",
        lambda m: f"{round(float(m.group(1)) * 1000, 6):g}ms",
        text,
    )
    return re.sub(r"\s+", " ", text).strip()


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__ or "", file=sys.stderr)
        print("usage: scripts/sweep-equivalence.py <base-commit>", file=sys.stderr)
        return 2
    base = sys.argv[1]

    app = show("HEAD", "frontend/src/app.css")
    if app is None:
        print("frontend/src/app.css not found at HEAD", file=sys.stderr)
        return 2
    tokens = scale_tokens(app)
    print(f"{len(tokens)} scale tokens read from app.css")

    known = subprocess.run(
        [GIT, "rev-parse", "--verify", "--quiet", "--end-of-options", f"{base}^{{commit}}"],
        check=False,
        capture_output=True,
    )
    if known.returncode != 0:
        print(f"base commit {base} cannot be read", file=sys.stderr)
        return 2

    changed = subprocess.run(
        [GIT, "diff", "--name-only", f"{base}..HEAD", "--", "frontend/src"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.split()

    same = differ = skipped = 0
    for path in changed:
        # app.css declares the tokens, themes/ declare their own, and a test
        # file renders nothing: none of the three is a swept component style.
        if path.endswith("app.css") or "/themes/" in path or re.search(r"\.(test|spec)\.ts$", path):
            skipped += 1
            continue
        old, new = show(base, path), show("HEAD", path)
        if old is None or new is None:
            print(f"not in both trees, not compared: {path}")
            skipped += 1
            continue
        if normalise(expand(new, tokens)) == normalise(old):
            same += 1
            continue
        differ += 1
        print(f"\nDIFFERS: {path}")
        now, was = normalise(expand(new, tokens)).split("; "), normalise(old).split("; ")
        for line in [x for x in was if x not in set(now)][:6]:
            print(f"  was:  {line[:150]}")
        for line in [x for x in now if x not in set(was)][:6]:
            print(f"  now:  {line[:150]}")

    print(f"\nidentical after expansion: {same}   differs: {differ}   not compared: {skipped}")
    if same + differ == 0:
        print(f"nothing was compared between {base} and HEAD", file=sys.stderr)
        return 2
    return 1 if differ else 0


if __name__ == "__main__":
    sys.exit(main())
