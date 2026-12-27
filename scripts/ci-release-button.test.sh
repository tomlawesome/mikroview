#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for the release button in .gitlab-ci.yml (#1564): `release:version`,
# pressed by hand on main's push pipeline, then `release:gitlab`, which makes
# the tag and the GitLab release. Part 1 reads the configuration. Part 2 runs
# the two jobs' own script lines under `sh -e` in a throwaway clone.
# Part 3 checks that no guide still tells anyone to make the tag by hand.
#
# Needs PyYAML (py3-yaml in lint:script-tests). CI_FILE and RELEASE_TAG_CHECK
# point it at other files.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/lib/test-lib.sh"
ROOT="$(cd "$HERE/.." && pwd)"
CI_FILE="${CI_FILE:-$ROOT/.gitlab-ci.yml}"
CHECK="${RELEASE_TAG_CHECK:-$HERE/release-tag-check.sh}"
TMP="$(mktemp -d)"
trap cleanup EXIT
fail=0

# -------------------------------------------------------- 1. the configuration
cat >"$TMP/config.py" <<'PY'
import os, re, sys
import yaml

class Ref(list):
    """A GitLab !reference tag: the path [job, key] it points at."""

class L(yaml.SafeLoader):
    pass
L.add_constructor("!reference", lambda l, n: Ref(l.construct_sequence(n)))

path, root, out = sys.argv[1:4]
doc = yaml.load(open(path), Loader=L)
for inc in doc.get("include") or []:
    if isinstance(inc, dict) and inc.get("local"):
        for k, v in yaml.load(open(os.path.join(root, inc["local"].lstrip("/"))), Loader=L).items():
            doc.setdefault(k, v)
# The one rule these jobs may take from another project's template: ai/agent-infra
# scripts/dev-landing. Rules from any other template are left out.
doc.setdefault(".dev-landing", {"job_rule": [{"if": '$DEV_LANDING == "true"', "when": "never"}]})

fail = 0
def ok(cond, msg, got=None):
    global fail
    print(("ok - " if cond else "FAIL - ") + msg + ("" if cond or got is None else f" (got {got!r})"))
    if not cond:
        fail = 1

def flat(v):
    if isinstance(v, Ref):
        node = doc
        for part in v:
            node = node.get(part) if isinstance(node, dict) else None
        return flat(node)
    if v is None:
        return []
    if isinstance(v, list):
        return [x for item in v for x in flat(item)]
    return [v]

def job(name, seen=()):
    j = dict(doc.get(name) or {})
    ext = j.pop("extends", None) or []
    for e in reversed([ext] if isinstance(ext, str) else ext):
        if e not in seen:
            for k, v in job(e, seen + (name,)).items():
                if k == "variables":
                    j[k] = {**v, **(j.get(k) or {})}
                else:
                    j.setdefault(k, v)
    return j

def matches(cond, V):
    e = re.sub(r"\$(\w+)\s*=~\s*/((?:\\/|[^/])*)/", lambda m: f"HIT({m[1]!r}, {m[2]!r})", cond)
    e = re.sub(r"\$(\w+)", lambda m: f"V.get({m[1]!r})", e)
    e = e.replace("&&", " and ").replace("||", " or ").replace("null", "None")
    hit = lambda name, rx: bool(re.search(rx, V.get(name) or ""))
    return bool(eval(" ".join(e.split()), {"__builtins__": {}}, {"V": V, "HIT": hit}))

def outcome(j, V):
    """The rule that decides whether the job is in the pipeline, or None."""
    if "rules" not in j:
        return {}
    for r in flat(j["rules"]):
        if "if" not in r or matches(r["if"], V):
            return None if r.get("when") == "never" else r
    return None

def mr(src, dst):
    return {"CI_PIPELINE_SOURCE": "merge_request_event", "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": src,
            "CI_MERGE_REQUEST_TARGET_BRANCH_NAME": dst}
def on(source, branch, **more):
    return {"CI_PIPELINE_SOURCE": source, "CI_COMMIT_BRANCH": branch, "MIRROR_TO_GITHUB": "true", **more}
MAIN = on("push", "main")
OTHERS = {
    "push to dev": on("push", "dev", DEV_LANDING="true"),
    "push to preview": on("push", "preview"),
    "push to a feature branch": on("push", "feature/x"),
    "push to a branch ending in main": on("push", "a/main"),
    "a v* tag": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_TAG": "v1.2.3", "MIRROR_TO_GITHUB": "true"},
    "a tag called main": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_TAG": "main"},
    "merge request preview -> main": mr("preview", "main"),
    "merge request main -> dev": mr("main", "dev"),
    "merge request dev -> preview": mr("dev", "preview"),
    "schedule on main": on("schedule", "main"),
    "schedule on main with Renovate": on("schedule", "main", RENOVATE="true"),
    "web run on main": on("web", "main"),
    "API run on main": on("api", "main"),
    "trigger token on main": on("trigger", "main"),
    "another pipeline on main": on("pipeline", "main"),
}
stages = doc["stages"]
SECRETLESS = {"CI_COMMIT_SHA", "CI_COMMIT_SHORT_SHA", "CI_COMMIT_BRANCH", "CI_PROJECT_DIR",
              "CI_PIPELINE_SOURCE", "CI_PIPELINE_URL", "RELEASE_TAG", "HOME", "PWD"}
INSTALL = re.compile(r"\b(apk|apt|apt-get|pip3?|npm)\s+(-\S+\s+)*(add|install|i|ci)\b|\bgo\s+install\b|\b(curl|wget)\b")
WRITES = re.compile(r"\bgit\s+(-\S+\s+)*(push|tag)\b|\b(glab|release-cli)\b")

for name in ("release:version", "release:gitlab"):
    if name not in doc:
        ok(False, f"{name} is a job in .gitlab-ci.yml")
        continue
    ok(True, f"{name} is a job in .gitlab-ci.yml")
    j = job(name)
    rule = outcome(j, MAIN)
    ok(rule is not None, f"{name} is on main's push pipeline")
    for label, V in OTHERS.items():
        ok(outcome(j, V) is None, f"{name} is not on: {label}")
    if name == "release:version":
        ok((rule or {}).get("when") == "manual", "release:version is pressed by hand", rule)
        ok((rule or {}).get("allow_failure") is True,
           "release:version left unpressed does not leave main's pipeline blocked", rule)
        ok("needs" not in j, "release:version has no needs:, so it waits for every earlier stage", j.get("needs"))
        late = [n for n in doc if not n.startswith(".") and isinstance(doc[n], dict)
                and ("script" in job(n)) and n not in ("default", "release:version", "release:gitlab")
                and outcome(job(n), MAIN) is not None
                and stages.index(job(n).get("stage", "test")) >= stages.index(j.get("stage", "test"))]
        ok(not late, "every other job on main's push pipeline is in an earlier stage", late)
        ok(outcome(job("sync:mirror-to-github"), MAIN) is not None
           and stages.index(doc["sync:mirror-to-github"]["stage"]) < stages.index(j.get("stage", "test")),
           "main reaches GitHub before the button can be pressed")
        env = ((j.get("artifacts") or {}).get("reports") or {}).get("dotenv")
        ok(isinstance(env, str), "release:version hands RELEASE_TAG on in a dotenv report", env)
        open(os.path.join(out, "dotenv"), "w").write(env if isinstance(env, str) else "")
        ok("release" not in j, "release:version itself makes no release")
    else:
        ok((rule or {}).get("when", "on_success") == "on_success" and "when" not in j,
           "release:gitlab follows the press by itself, only on success", rule)
        needs = [n if isinstance(n, dict) else {"job": n} for n in flat(j.get("needs"))]
        ok([n.get("job") for n in needs] == ["release:version"] and not needs[0].get("optional")
           and needs[0].get("artifacts", True) is True,
           "release:gitlab needs release:version and its artifacts, nothing else", needs)
        rel = j.get("release") or {}
        ok(rel.get("tag_name") == "$RELEASE_TAG", "the release's tag is $RELEASE_TAG", rel.get("tag_name"))
        ok(rel.get("ref") == "$CI_COMMIT_SHA", "the tag goes on this pipeline's commit", rel.get("ref"))
        ok(bool(rel.get("description")), "the release has a description")
        ok(bool(rel) and "tag_message" not in rel, "the tag is lightweight: no tag_message, so no name or address in it")
        ok(bool(j.get("resource_group")), "only one release:gitlab runs at a time (resource_group)")
    img = j.get("image")
    img = img.get("name") if isinstance(img, dict) else img
    ok(isinstance(img, str) and re.search(r"@sha256:[0-9a-f]{64}$", img) is not None,
       f"{name}'s image is pinned by digest", img)
    if name == "release:gitlab":
        ok(isinstance(img, str) and re.match(r"registry\.gitlab\.com/gitlab-org/release-cli:v\d+\.\d+\.\d+@", img) is not None,
           "release:gitlab runs in the release-cli image, by version and digest", img)
    ok(j.get("interruptible") is False, f"{name} is never cut short by a newer push", j.get("interruptible"))
    ok(j.get("tags") == ["light"], f"{name} is on the light lane", j.get("tags"))
    ok(not flat(j.get("cache")), f"{name} uses no cache", j.get("cache"))
    ok("retry" not in j, f"{name} does not retry by itself", j.get("retry"))

    body = [str(x) for key in ("before_script", "script", "after_script")
            for x in flat(j.get(key, (doc.get("default") or {}).get(key)))]
    code = "\n".join(l for x in body for l in x.splitlines() if not l.lstrip().startswith("#"))
    settings = yaml.dump({k: v for k, v in j.items() if k in ("variables", "release", "environment")})
    assigned = set(re.findall(r"(?m)(?:^|[\s;])([A-Za-z_]\w*)=", code))
    used = set(re.findall(r"\$\{?([A-Za-z_]\w*)", code + "\n" + settings))
    ok(not used - SECRETLESS - assigned, f"{name} reads no token, key or other stored variable",
       sorted(used - SECRETLESS - assigned))
    ok(not [k for k in ("secrets", "id_tokens", "environment") if k in j], f"{name} asks for no secret or environment")
    ok(not [k for k in (j.get("variables") or {}) if re.search("TOKEN|KEY|SECRET|PASS", k)],
       f"{name} sets no secret variable")
    ok(not INSTALL.search(code), f"{name} installs and downloads nothing", INSTALL.findall(code))
    ok(not WRITES.search(code), f"{name}'s script makes no tag or release itself", WRITES.findall(code))
    open(os.path.join(out, name.replace(":", "-") + ".sh"), "w").write(
        "\n".join(str(x) for key in ("before_script", "script")
                  for x in flat(j.get(key, (doc.get("default") or {}).get(key)))) + "\n")

if "release:version" in doc and "release:gitlab" in doc:
    ok(job("release:version").get("stage") == job("release:gitlab").get("stage"),
       "both jobs are in the same stage")

# The tag pipeline is what publishes; it must stay as it was, and nothing else
# may make a tag or a release.
TAG = OTHERS["a v* tag"]
for name in ("build:image", "test:container", "release:check-version", "security:trivy-image", "publish:image",
             "sign:release-digest", "publish:channel", "publish:ghcr", "sync:mirror-to-github"):
    ok(name in doc and outcome(job(name), TAG) is not None, f"the tag pipeline still runs {name}")
makers = [n for n in doc if isinstance(doc[n], dict) and "release" in job(n) and not n.startswith(".")]
ok(makers == ["release:gitlab"], "release:gitlab is the only job that makes a release", makers)
tests = "\n".join(map(str, flat(job("lint:script-tests").get("script"))))
for t in ("scripts/release-tag-check.test.sh", "scripts/ci-release-button.test.sh"):
    ok(f"bash {t}" in tests, f"lint:script-tests runs {t}")
sys.exit(fail)
PY
mkdir "$TMP/jobs"
python3 -I "$TMP/config.py" "$CI_FILE" "$ROOT" "$TMP/jobs" </dev/null
rc=$?
[ "$rc" = 0 ] || fail=1
[ "$rc" -le 1 ] || echo "FAIL - the configuration reader stopped with exit $rc"

# ------------------------------------------------- 2. what the two jobs decide
export GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export HOME="$TMP/home"
mkdir -p "$HOME"
git config --global user.name "Test"
git config --global user.email "test@example.com"
git config --global init.defaultBranch main
git config --global maintenance.auto false
git config --global gc.auto 0
git config --global receive.autogc false

setup() { # a remote at v0.9.0 whose main says 0.10.0, and a job's checkout of it
  rm -rf "$TMP/remote" "$TMP/work" "$TMP/clone"
  git init -q --bare "$TMP/remote"
  new_repo "$TMP/work"
  WORK="$TMP/work"
  git -C "$WORK" remote add origin "$TMP/remote"
  git -C "$WORK" commit -q --allow-empty -m old
  git -C "$WORK" tag v0.9.0
  mkdir "$WORK/scripts"
  printf '0.10.0\n' >"$WORK/VERSION"
  [ ! -f "$CHECK" ] || cp "$CHECK" "$WORK/scripts/release-tag-check.sh"
  git -C "$WORK" add -A
  git -C "$WORK" commit -qm new
  git -C "$WORK" push -q origin main --tags
  git clone -q --depth 1 --no-tags --branch main "file://$TMP/remote" "$TMP/clone"
}
main_moves() { git -C "$WORK" commit -q --allow-empty -m later; git -C "$WORK" push -q origin main; }
tag_made() { git -C "$WORK" tag v0.10.0; git -C "$WORK" push -q origin v0.10.0; }

play() { # play <release-version|release-gitlab> [NAME=value]; sets RC, LOG
  if [ ! -s "$TMP/jobs/$1.sh" ]; then RC="no job"; LOG=""; return; fi
  LOG="$(cd "$TMP/clone" && env -i PATH="$PATH" HOME="$HOME" GIT_CONFIG_NOSYSTEM=1 \
    CI_PROJECT_DIR="$TMP/clone" CI_COMMIT_SHA="$(git rev-parse HEAD)" CI_COMMIT_BRANCH=main \
    CI_PIPELINE_SOURCE=push "${@:2}" sh -e "$TMP/jobs/$1.sh" 2>&1 </dev/null)"
  RC=$?
}
refused() { # refused <label> [checker]: the job failed, and with `checker` the check script said why
  case "$RC" in
    "no job" | 0) echo "FAIL - $1: expected a refusal, got [$RC]"; fail=1 ;;
    *) if [ "${2:-}" = checker ] && ! grep '^release-tag-check: ' <<<"$LOG" >/dev/null; then
         echo "FAIL - $1: failed, but not by release-tag-check.sh: [$LOG]"; fail=1
       else echo "ok - $1"; fi ;;
  esac
}
dotenv() { cat "$TMP/clone/$(cat "$TMP/jobs/dotenv" 2>/dev/null || echo none)" 2>/dev/null; }

setup; play release-version
check_eq "$RC" 0 "press: a good commit passes"
check_eq "$(dotenv)" "RELEASE_TAG=v0.10.0" "press: the dotenv report holds the tag and nothing else"
setup; tag_made; play release-version
refused "press: refused when the tag exists" checker
check_eq "$(dotenv)" "" "press: a refusal hands on no tag"
setup; main_moves; play release-version
refused "press: refused when main has moved on" checker

setup; play release-gitlab RELEASE_TAG=v0.10.0
check_eq "$RC" 0 "tagging job: the checked tag passes"
setup; play release-gitlab
refused "tagging job: refused when release:version handed on no tag"
setup; play release-gitlab RELEASE_TAG=
refused "tagging job: refused when the tag name is empty"
setup; play release-gitlab RELEASE_TAG=v0.9.9
refused "tagging job: refused when the tag is not v<VERSION>"
setup; tag_made; play release-gitlab RELEASE_TAG=v0.10.0
refused "tagging job: retried after the tag was made, it stops before the release step" checker
setup; main_moves; play release-gitlab RELEASE_TAG=v0.10.0
refused "tagging job: refused when main moved on after the press" checker

# ------------------------------------------------------------- 3. the guides
step9="$(sed -n '/^9\. /,/^10\. /p' "$ROOT/docs/releasing.md")"
for j in release:version release:gitlab; do
  check_eq "$(grep -cF "$j" <<<"$step9" | sed 's/^[1-9].*/yes/')" yes "docs/releasing.md step 9 names $j"
done
for f in docs/releasing.md docs/decisions/release-versioning.md docs/release-signing.md docs/gitlab-delivery.md \
  docs/releases/readiness-checks.md docs/releases/TEMPLATE.md AGENTS.md scripts/release-readiness.py \
  ".gitlab/issue_templates/Promote to main.md"; do
  # shellcheck disable=SC2016  # the backtick is text
  hits="$(grep -nE 'git tag v|git push (gitlab|origin) v|tag `v[^`]*` pushed|protected `v\*` tag pushed' "$ROOT/$f" | cut -d: -f1 | paste -sd, -)"
  check_eq "$hits" "" "$f does not tell anyone to make or push the tag by hand (lines)"
done

exit "$fail"
