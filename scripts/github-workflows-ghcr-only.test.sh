#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Static checks for #1563: GitHub's runners cannot reach the owner's
# GitLab, so the three workflows that used to pull from it read only GHCR,
# and .gitlab-ci.yml gains the publish:ghcr job that pushes there.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

fail=0
absent() {  # absent <file> <fixed string>
  if [ -f "$1" ] && ! grep -qF -- "$2" "$1"; then echo yes; else echo no; fi
}

WF=.github/workflows
for f in publish-from-gitlab.yml release-on-tag.yml countersign.yml; do
  for needle in gitlab.tomlawson.io registry.tomlawson.io GITLAB_READ_TOKEN gitlab-await-tested-image; do
    check_eq "$(absent "$WF/$f" "$needle")" "yes" "$f does not mention $needle"
  done
done

for f in publish-from-gitlab.yml release-on-tag.yml; do
  ok=no
  if [ -f "$WF/$f" ] && grep -E 'verify-release-signature\.sh' "$WF/$f" | grep -F 'ghcr.io/' >/dev/null; then ok=yes
  elif [ -f "$WF/$f" ] && grep -qF 'verify-release-signature.sh' "$WF/$f" &&
       python3 -I - "$WF/$f" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
# a verify-release-signature.sh call whose argument list (continuations
# included) names a ghcr.io/ reference
for m in re.finditer(r"verify-release-signature\.sh((?:[^\n]*\\\n)*[^\n]*)", text):
    if "ghcr.io/" in m.group(1):
        sys.exit(0)
sys.exit(1)
PY
  then ok=yes; fi
  check_eq "$ok" "yes" "$f runs verify-release-signature.sh against a ghcr.io/ reference"
done

# #1789: the commit check runs after the signature check and before the first
# attest step. tools/supply-chain/image-commit.test.mjs runs it for real.
first_line() { grep -nE -- "$1" "$2" 2>/dev/null | grep -vE '^[0-9]+:[[:space:]]*#' | head -1 | cut -d: -f1 | grep . || echo 0; }
for f in publish-from-gitlab.yml release-on-tag.yml; do
  sig="$(first_line 'verify-release-signature\.sh' "$WF/$f")"
  com="$(first_line 'verify-image-commit\.sh' "$WF/$f")"
  att="$(first_line 'uses: actions/attest@' "$WF/$f")"
  if [ "$sig" -gt 0 ] && [ "$com" -gt "$sig" ] && [ "$att" -gt "$com" ]; then ok=yes; else ok=no; fi
  check_eq "$ok" "yes" "$f runs verify-image-commit.sh after the signature check and before attesting"
done

# --- .gitlab-ci.yml: the publish:ghcr job ---
# Standard library only (the gate image has no PyYAML): each job's block is
# cut as text, from its `name:` line to the next line starting with a
# character that is neither a space nor `#`.
py_out="$(python3 -I - <<'PY'
import re

lines = open(".gitlab-ci.yml").read().split("\n")

def block(name):
    for i, line in enumerate(lines):
        if line == name + ":":
            out = []
            for nxt in lines[i + 1:]:
                if nxt and nxt[0] not in " #":
                    break
                out.append(nxt)
            return "\n".join(out)
    return None

def code(text):
    return "\n".join(l for l in text.split("\n") if not l.lstrip().startswith("#"))

job = block("publish:ghcr")
sign = block("sign:release-digest")
print("exists=" + ("yes" if job is not None else "no"))
if job is None:
    raise SystemExit
job = code(job)
needs = re.search(r"^  needs:\n((?:    .*\n?|  #.*\n?)*)", job + "\n", re.M)
print("needs_channel=" + ("yes" if needs and re.search(r"^\s+- (job: )?publish:channel\b|job: publish:channel\b", needs.group(1), re.M) else "no"))
def scalar(v):
    """One YAML flow scalar, comment and quoting removed."""
    v = v.strip()
    if v[:1] == "'":
        i = 1
        while i < len(v):
            if v[i] == "'":
                if v[i + 1:i + 2] == "'":
                    i += 2
                    continue
                break
            i += 1
        return v[1:i].replace("''", "'")
    if v[:1] == '"':
        i = 1
        while i < len(v) and v[i] != '"':
            i += 2 if v[i] == "\\" else 1
        return re.sub(r"\\(.)", r"\1", v[1:i])
    return re.split(r"\s#", v)[0].strip()

def rule_items(text):
    """Every list item under the `  rules:` key, normalised, nothing skipped.
    `- if: X` becomes ("if", X) with quoting and comments gone; any other
    item (a `when:` rule, a `!reference`, ...) is its whitespace-collapsed
    text, so an unexpected item can never be ignored."""
    m = re.search(r"^  rules:[ ]*\n((?:    .*\n?|\s*\n)*)", code(text or "") + "\n", re.M)
    if not m:
        return None
    body = [l for l in m.group(1).split("\n") if l.strip()]
    if not body:
        return []
    base = min(len(l) - len(l.lstrip()) for l in body)
    items = []
    for l in body:
        if len(l) - len(l.lstrip()) == base and l.lstrip().startswith("- "):
            items.append([l.strip()[2:].strip()])
        elif items:
            items[-1].append(l.strip())
        else:
            return None
    out = []
    for it in items:
        txt = " ".join(it)
        mm = re.match(r"if:\s*(.*)$", txt)
        out.append(("if", scalar(mm.group(1))) if mm else re.sub(r"\s+", " ", txt))
    return out

PUSH = '$CI_PIPELINE_SOURCE == "push"'
protected_ifs = [
    ("if", PUSH + ' && $CI_COMMIT_BRANCH == "preview"'),
    ("if", PUSH + ' && $CI_COMMIT_TAG =~ /^v[0-9]/'),
]
# The job's rules are exactly the one shared .publish_ref reference, whose
# own rules are exactly the preview push and the v* tag push; or exactly
# those two rules inline. Whole items are compared, so an extra rule of any
# kind or a widened condition fails.
job_rules = rule_items(job)
if job_rules == ["!reference [.publish_ref, rules]"]:
    protected = rule_items(block(".publish_ref")) == protected_ifs
else:
    protected = job_rules == protected_ifs
print("protected_refs=" + ("yes" if protected else "no"))
tag_re = r"^  tags:.*$"
jt = re.search(tag_re, job, re.M)
st = re.search(tag_re, code(sign or ""), re.M)
print("tags=" + ("yes" if jt and st and jt.group(0) == st.group(0) else "no"))
# CI_REPOSITORY_URL carries the job token: never in the job
print("repourl=" + ("no" if "CI_REPOSITORY_URL" in job else "yes"))
print("script=" + ("yes" if "scripts/publish-ghcr.sh" in job else "no"))
PY
)"
get() { printf '%s\n' "$py_out" | sed -n "s/^$1=//p"; }
check_eq "$(get exists)" "yes" ".gitlab-ci.yml defines job publish:ghcr"
check_eq "$(get needs_channel)" "yes" "publish:ghcr needs publish:channel"
check_eq "$(get protected_refs)" "yes" "publish:ghcr runs only on protected refs (preview push or v* tag)"
check_eq "$(get tags)" "yes" "publish:ghcr uses the signing runner's tags (as sign:release-digest)"
check_eq "$(get repourl)" "yes" "publish:ghcr script does not use CI_REPOSITORY_URL (it carries the job token)"
check_eq "$(get script)" "yes" "publish:ghcr script calls scripts/publish-ghcr.sh"

exit "$fail"
