#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for scripts/release-readiness.py (#1504), written from
# docs/releases/readiness-checks.md alone. Every case builds a throwaway git
# repository with a bare remote, and answers the GitLab API and go.dev from a
# local HTTP stub; nothing touches the network.
#
# CONTRACT (what the spec leaves open, chosen here; the script must meet it)
#
#   Pinned by the spec: `--target preview|main [--remote NAME]`, default
#   remote `gitlab`; exit 0 ready, 1 any check failed, 2 usage error with no
#   check run; the header, `ok:`, `FAIL:` and summary lines and the check ids
#   and order; CI_API_V4_URL, CI_PROJECT_ID (default `ai%2Fmikroview`),
#   CI_REUSE_TOKEN then GITLAB_TOKEN sent as PRIVATE-TOKEN;
#   RELEASE_READINESS_GO_DL_URL; the script never fetches.
#
#   Chosen here:
#   1. API paths, all GET, JSON, relative to $CI_API_V4_URL/projects/$PID:
#        issues/<n>                     -> {"iid":n,"state":"closed"|"opened"}
#        milestones?title=v<version>    -> [{"id":..,"title":"v<version>"}],
#                                          [] when there is none
#        issues?milestone=v<version>&state=opened
#                                       -> [{"iid":n,...}] open issues of it
#        pipelines?sha=<full sha>&ref=<source branch>&source=push
#                                       -> [{"id","status","web_url"}] newest
#                                          first, [] when none
#      The stub ignores query strings (it only logs them), so a script may
#      add parameters, but must send those above.
#   2. Go list: GET $RELEASE_READINESS_GO_DL_URL -> JSON list of
#      {"version":"go1.27.4","stable":true}; unstable entries are ignored.
#   3. A usage error prints to stderr a first line starting
#      `release-readiness: ` (so a missing script, which python also exits 2
#      on, is not mistaken for one), and prints no `ok:`/`FAIL:` line.
#   4. Problem text is the script's own where the spec says `{problem}` or
#      `{problems}`. These keywords must appear in it: changelog `heading`
#      (no heading), `date` (bad date), `empty` (no entries), `Unreleased`
#      (entries still there); release-audit/review-issue/milestone/
#      source-pipeline/go-toolchain/release-record only the fixed prefix and
#      suffix the spec gives are pinned, and the problem part is non-empty.
#   5. check 6 repeats each FAIL line of check-release-surfaces.sh (the text
#      after its `FAIL:` marker is what is tested, in order, joined by '; ').
#   6. With no token no API request is sent at all (fail closed).
#
#   7. Check 12 (release-record) reads only two things: that
#      docs/releases/v<version>.md exists, and that it has a `promote-issue: #N`
#      line (a missing or malformed one fails). Everything else in the record
#      (version, guide blob, step lines, sign-off) is the shared release-record
#      job's (ai/agent-infra#261, #1815), so the cases here assert that a record
#      broken in those ways still passes this check. The ok line must say the
#      promote issue is there and that the release-record job checks the rest,
#      not that the record is complete or signed.
#   8. Check 13 (upgrade-pins) asks, only when ci/upgrade-matrix.yml lists a tag
#      as unpublished:
#        registry/repositories          -> [{"id","name","path",...}]; the
#                                          release images are in the one with
#                                          an empty name (docs/decisions/
#                                          upgrade-matrix.md, point 5)
#        registry/repositories/<id>/tags/<tag>
#                                       -> 200 when the image exists, 404 when
#                                          it does not
#      The Ready line's list is `waived: ...` first, then
#      `unpublished: <tag> (<reason>)`.
#   9. The last section reads .gitlab-ci.yml: the shared release-record include
#      is there, and its `ref:` and its input `sha` are the same commit.
#
# Not covered here: the .gitlab-ci.yml wiring test of the release_readiness job
# (spec, last section).
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/release-readiness.py"
TMP="$(mktemp -d)"
STUB="$TMP/stub"
mkdir -p "$STUB"
BG_PID=""
trap cleanup EXIT

export GIT_CONFIG_GLOBAL="$TMP/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
git config --global user.name "Release Agent"
git config --global user.email "ra@example.org"
git config --global commit.gpgsign false
git config --global init.defaultBranch main
git config --global advice.detachedHead false
# Git tidies a repository in the background after a push or commit. A clone taken
# while that runs can meet a file that vanishes and fail, so no tidying here.
git config --global maintenance.auto false
git config --global gc.auto 0
git config --global receive.autogc false

fail=0
COUNT=0
chk() { local n="$1"; shift; COUNT=$((COUNT + 1))
  if "$@"; then echo "ok - $n"; else echo "FAIL - $n"; fail=1; fi; }
eq() { [ "$1" = "$2" ]; }
# shellcheck disable=SC2053  # $p is a pattern on purpose
glob() { local p="${2//\[/\\[}"; p="${p//\]/\\]}"; [[ "$1" == $p ]]; }  # glob <value> <pattern>; [ ] are literal, * ? wild
has() { grep -qF -- "$2" <<<"$1"; }
hasnt() { ! grep -qF -- "$2" <<<"$1"; }
nglob() { ! glob "$@"; }

# ---------------------------------------------------------------- stub server
cat >"$TMP/stub.py" <<'PY'
import http.server, json, sys
D = sys.argv[1]
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        path, _, q = self.path.partition("?")
        with open(D + "/log", "a") as f:
            f.write("%s?%s\t%s\n" % (path, q, self.headers.get("PRIVATE-TOKEN", "")))
        routes = json.load(open(D + "/routes.json"))
        r = routes.get(path)
        status, body = (404, {"message": "404 Not found"}) if r is None else (r["status"], r["body"])
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(D + "/port", "w").write(str(s.server_address[1]))
s.serve_forever()
PY
echo '{}' >"$STUB/routes.json"
python3 "$TMP/stub.py" "$STUB" &
# shellcheck disable=SC2034  # read by cleanup() in lib/test-lib.sh
BG_PID=$!
for _ in $(seq 1 50); do [ -s "$STUB/port" ] && break; sleep 0.1; done
PORT="$(cat "$STUB/port")"
apilog() { grep "/api/v4/" "$STUB/log"; true; }   # GitLab requests only (go.dev is sent without a token)
API="http://127.0.0.1:$PORT/api/v4"

PID=42
# The project's image repositories, as GitLab lists them: the release images are
# in the one without a name, and it is not the first.
REG_OTHER='{"id":31,"name":"live-check","path":"ai/mikroview/live-check","project_id":42,"location":"registry.example.org/ai/mikroview/live-check"}'
REG_ROOT='{"id":30,"name":"","path":"ai/mikroview","project_id":42,"location":"registry.example.org/ai/mikroview"}'
reg_tag() {  # reg_tag <repository id> <tag> <status>: what the stub answers for one tag
  REG_TAGS="$REG_TAGS \"/api/v4/projects/$PID/registry/repositories/$1/tags/$2\":{\"status\":$3,\"body\":{\"name\":\"$2\"}},"; }
reset_stub() {
  PID=42
  ISSUE_STATUS=200; ISSUE_BODY='{"iid":1426,"state":"closed"}'
  MS_BODY='[{"id":7,"title":"v'"$V"'"}]'
  ISSUES_BODY='[{"iid":1500,"state":"opened"}]'
  PIPE_STATUS=200; PIPE_BODY='[{"id":9,"status":"success","web_url":"http://gl.example.org/p/9"}]'
  REG_STATUS=200; REG_BODY="[$REG_OTHER,$REG_ROOT]"; REG_TAGS=""
  GO_STATUS=200; GO_BODY='[{"version":"go1.27.4","stable":true},{"version":"go1.26.9","stable":true}]'
}
write_routes() {
  : >"$STUB/log"
  cat >"$STUB/routes.json" <<EOF
{"/api/v4/projects/$PID/issues/1426":{"status":$ISSUE_STATUS,"body":$ISSUE_BODY},
 "/api/v4/projects/$PID/milestones":{"status":200,"body":$MS_BODY},
 "/api/v4/projects/$PID/issues":{"status":200,"body":$ISSUES_BODY},
 "/api/v4/projects/$PID/pipelines":{"status":$PIPE_STATUS,"body":$PIPE_BODY},
 "/api/v4/projects/$PID/registry/repositories":{"status":$REG_STATUS,"body":$REG_BODY},
$REG_TAGS
 "/dl/":{"status":$GO_STATUS,"body":$GO_BODY}}
EOF
}

# -------------------------------------------------------------------- fixture
N=0
set_file() { mkdir -p "$(dirname "$WORK/$1")"; cat >"$WORK/$1"; }
head12() { git -C "$WORK" rev-parse HEAD | cut -c1-12; }
tip12() { git -C "$WORK" rev-parse "$REMOTE/$1" | cut -c1-12; }
push_tip() {
  git -C "$WORK" push -q "$REMOTE" HEAD:dev
  [ "$LEG" = main ] && git -C "$WORK" push -q "$REMOTE" HEAD:preview
  return 0
}
commit_push() {  # commit_push <message>   (after editing files)
  git -C "$WORK" add -A && git -C "$WORK" commit -q -m "$1" && push_tip
}
remote_extra() {  # remote_extra <branch>: a commit on the remote only, then fetch
  local c="$TMP/extra$N"; rm -rf "$c"
  git clone -q "$REMOTE_DIR" "$c" && git -C "$c" checkout -q "$1" \
    && echo x >"$c/extra.txt" && git -C "$c" add -A && git -C "$c" commit -q -m extra \
    && git -C "$c" push -q origin "$1"
  git -C "$WORK" fetch -q "$REMOTE"
}
add_tag() { git -C "$WORK" tag "$1" "${2:-HEAD}" && git -C "$WORK" push -q "$REMOTE" "$1"; }

GUIDE=$'# Guide\n\n## What you do, in short\n\n1. Close the milestone.\n   A continuation line.\n2. Bump VERSION.\n3. Audit.\n4. Cut the changelog.\n\n## Later section\n\n5. Not a step of the short list.\n'
guide_n() {  # guide_n <count>: a guide whose short list has <count> steps
  { printf '# Guide\n\n## What you do, in short\n\n'
    for i in $(seq 1 "$1"); do printf '%s. Step text.\n' "$i"; done
    printf '\n## Later section\n\n99. Not a step.\n'; } | set_file docs/releasing.md
}

pins_file() {  # pins_file <window> <tags...>: ci/upgrade-matrix.yml with a pin for each
  { printf 'window: %s\npins:\n' "$1"; shift
    for t in "$@"; do printf '  - {version: %s, digest: "sha256:%064d"}\n' "$t" 7; done
    [ -z "${UNPUB:-}" ] || printf 'unpublished:\n  - {version: %s, reason: "%s"}\n' "$UNPUB" "$WHYNOT"
    printf 'steps: []\nerrors: []\n'; } | set_file ci/upgrade-matrix.yml
}

good_record() {  # good_record [steps]
  local n="${1:-4}" blob gc
  blob="$(git -C "$WORK" rev-parse HEAD:docs/releasing.md)"
  gc="$(git -C "$WORK" log -1 --format=%H -- docs/releasing.md)"
  printf 'version: v%s\nguide-blob: %s\nguide-commit: %s\npromote-issue: #1500\n\n' "$V" "$blob" "$gc"
  for i in $(seq 1 "$n"); do
    if [ "$i" -le 3 ]; then printf 'step %s: done: https://gitlab.example.org/ai/mikroview/-/issues/1500#note_%s\n' "$i" "$i"
    else printf 'step %s: after-merge\n' "$i"; fi
  done
  printf '\nSigned-off-by: Release Agent\n'
}
HARMLESS='s/^(step 1: .*)$/\1 (rechecked)/'   # a real change to the record, so a commit exists
RC_TRAILER="Release Agent"; RC_AUTHOR=""
rec_commit() {  # rec_commit <sed script> [steps]: rewrite and commit the record
  local f="docs/releases/v$V.md"
  mkdir -p "$WORK/docs/releases"
  good_record "${2:-4}" | sed -E "$1" >"$WORK/$f"
  git -C "$WORK" add -A
  local args=(-q -m "release record")
  [ -n "$RC_TRAILER" ] && args+=(--trailer "Signed-off-by: $RC_TRAILER")
  [ -n "$RC_AUTHOR" ] && args+=(--author "$RC_AUTHOR <x@example.org>")
  git -C "$WORK" commit "${args[@]}" && push_tip
  RC_TRAILER="Release Agent"; RC_AUTHOR=""
}

new() {  # new <preview|main> ; knobs: VER, TAGS, REMOTE_NAME
  LEG="$1"; N=$((N + 1))
  V="${VER:-1.2.3}"; REMOTE="${REMOTE_NAME:-origin}"
  case "$LEG" in preview) T=preview; SRC=dev;; main) T=main; SRC=preview;; esac
  local W="$TMP/case$N"; REMOTE_DIR="$W/remote.git"; WORK="$W/work"
  mkdir -p "$W"
  git init -q --bare "$REMOTE_DIR"
  git init -q "$WORK"
  git -C "$WORK" remote add "$REMOTE" "$REMOTE_DIR"
  printf '1.2.2\n' | set_file VERSION
  printf '# Changelog\n\n## [Unreleased]\n\n## [1.2.2] - 2026-10-01\n\n- Older thing.\n' | set_file CHANGELOG.md
  printf 'FROM golang:1.27.4-alpine AS build\nRUN true\n' | set_file Dockerfile
  printf '%s' "$GUIDE" | set_file docs/releasing.md
  printf '#!/bin/sh\n[ -f VERSION ] || { echo "FAIL: not run from the repository root"; exit 1; }\nexit 0\n' | set_file scripts/check-release-surfaces.sh
  echo readme | set_file README.md
  # This version and the next too: some cases tag them, about something else.
  # shellcheck disable=SC2086 # a list of tags
  pins_file 2 ${TAGS-v1.2.2} "v$V" v1.2.4
  git -C "$WORK" add -A && git -C "$WORK" commit -q -m base
  for t in ${TAGS-v1.2.2}; do git -C "$WORK" tag "$t"; done
  git -C "$WORK" push -q "$REMOTE" HEAD:main HEAD:preview
  [ -n "${TAGS-v1.2.2}" ] && git -C "$WORK" push -q "$REMOTE" --tags
  git -C "$WORK" checkout -q -b dev
  # the batch
  printf '%s\n' "$V" | set_file VERSION
  printf '# Changelog\n\n## [Unreleased]\n\n## [%s] - 2026-11-12\n\n### Added\n- A thing.\n\n## [1.2.2] - 2026-10-01\n\n- Older thing.\n' "$V" | set_file CHANGELOG.md
  git -C "$WORK" add -A && git -C "$WORK" commit -q -m batch
  local audited; audited="$(git -C "$WORK" rev-parse HEAD)"
  printf '# v%s audit record, #1426\n\nAudited-through: %s\n' "$V" "$audited" | set_file ".agents/reviews/2026-11-10-v$V-record.md"
  git -C "$WORK" add -A && git -C "$WORK" commit -q -m audit
  RC_TRAILER="Release Agent"; RC_AUTHOR=""
  # the record, last: push dev first (preview stays at main on the preview leg)
  mkdir -p "$WORK/docs/releases"
  good_record 4 >"$WORK/docs/releases/v$V.md"
  git -C "$WORK" add -A && git -C "$WORK" commit -q -m "release record" --trailer "Signed-off-by: Release Agent"
  git -C "$WORK" push -q "$REMOTE" HEAD:dev
  [ "$LEG" = main ] && git -C "$WORK" push -q "$REMOTE" HEAD:preview
  reset_stub
  TOKEN_ENV=(GITLAB_TOKEN=tok-gl-SECRET1234)
  PROJ_ENV=(CI_PROJECT_ID=42)
}

run_rr() {  # run_rr [args...]; default args come from the leg
  local args=("$@")
  [ $# -eq 0 ] && args=(--target "$T" --remote "$REMOTE")
  [ "${1-}" = "--none" ] && args=()   # really no arguments
  write_routes
  OUT="$(cd "$WORK" && env -u CI_REUSE_TOKEN -u GITLAB_TOKEN -u CI_PROJECT_ID \
    ${TOKEN_ENV[@]+"${TOKEN_ENV[@]}"} ${PROJ_ENV[@]+"${PROJ_ENV[@]}"} \
    CI_API_V4_URL="${API_URL:-$API}" RELEASE_READINESS_GO_DL_URL="http://127.0.0.1:$PORT/dl/?mode=json" \
    python3 "$SCRIPT" "${args[@]}" 2>"$TMP/err")"
  RC=$?
  ERR="$(cat "$TMP/err")"
}

IDS="source-tip contains-target version tag-free changelog release-surfaces release-audit review-issue milestone source-pipeline go-toolchain release-record upgrade-pins"
failline() { grep -m1 "^FAIL: $1: " <<<"$OUT"; }
okcount() { grep -c '^ok: ' <<<"$OUT"; }
has_fail() { [ -n "$(failline "$1")" ]; }
has_ok() { grep -q "^ok: $1: " <<<"$OUT"; }
fails_in_block() { grep -c '^  FAIL: ' <<<"$OUT"; }
only_fail() {  # only_fail <id>: the one check that failed, 12 others ok, exit 1
  [ "$RC" = 1 ] && [ "$(okcount)" = 12 ] && has_fail "$1" \
    && has "$OUT" "release-readiness: 1 of 13 checks failed:" \
    && has "$OUT" "  $(failline "$1")" && ! has "$OUT" "Ready ("
}

# ----------------------------------------------------------- the script exists
chk "script scripts/release-readiness.py exists" test -f "$SCRIPT"

# ------------------------------------------------------- all pass, both legs
for leg in preview main; do
  new $leg; run_rr
  chk "$leg leg: all pass, exit 0" eq "$RC" 0
  chk "$leg leg: header line" has "$OUT" "release-readiness: target $T, source $SRC at $(head12), version 1.2.3"
  chk "$leg leg: Ready summary" has "$OUT" "release-readiness: Ready (13 of 13 checks passed)"
  chk "$leg leg: thirteen ok lines in spec order" eq "$(sed -nE 's/^ok: ([a-z0-9-]+):.*/\1/p' <<<"$OUT" | tr '\n' ' ')" "$IDS "
  chk "$leg leg: no FAIL line" hasnt "$OUT" "FAIL:"
  for id in $IDS; do chk "$leg leg: ok line for $id" has_ok "$id"; done
done

# ---------------------------------------------------------------- usage errors
new preview
run_rr; : # default args fine; now the usage cases
for args in "--none" "--target bogus" "--target" "--remote origin"; do
  run_rr $args
  chk "usage '$args': exit 2" eq "$RC" 2
  chk "usage '$args': stderr says release-readiness:" glob "$ERR" "release-readiness: *"
  chk "usage '$args': no check run" eq "$(grep -cE '^(ok|FAIL): ' <<<"$OUT")" 0
done
mkdir -p "$TMP/nogit"
OUT="$(cd "$TMP/nogit" && env CI_API_V4_URL="$API" GITLAB_TOKEN=x python3 "$SCRIPT" --target preview 2>"$TMP/err")"; RC=$?; ERR="$(cat "$TMP/err")"
chk "outside a git work tree: exit 2" eq "$RC" 2
chk "outside a git work tree: stderr says release-readiness:" glob "$ERR" "release-readiness: *"
chk "outside a git work tree: no check run" eq "$(grep -cE '^(ok|FAIL): ' <<<"$OUT")" 0

# default remote is gitlab
REMOTE_NAME=gitlab new preview; run_rr --target preview
chk "default remote is gitlab: exit 0" eq "$RC" 0
# default project and CI_PROJECT_ID absent
new preview; PROJ_ENV=(); PID='ai%2Fmikroview'; run_rr
PID=42
write_routes_pid() { :; }
chk "project defaults to ai%2Fmikroview" eq "$RC" 0

# the script never fetches: a remote move that was not fetched is not seen
new preview; git -C "$WORK" fetch -q "$REMOTE"; before="$(git -C "$WORK" rev-parse "$REMOTE/dev")"
c="$TMP/mv"; git clone -q "$REMOTE_DIR" "$c" && git -C "$c" checkout -q dev && echo y >"$c/y" && git -C "$c" add -A && git -C "$c" commit -q -m y && git -C "$c" push -q origin dev
run_rr
chk "no fetch: tracking ref unchanged" eq "$(git -C "$WORK" rev-parse "$REMOTE/dev")" "$before"
chk "no fetch: source-tip still ok on the stale ref" has_ok source-tip

# ---------------------------------------------------------------- 1 source-tip
new preview; echo more >"$WORK/note.txt"; git -C "$WORK" add -A; git -C "$WORK" commit -q -m local-only
run_rr
chk "1 source-tip: HEAD ahead of remote fails" eq "$(failline source-tip)" "FAIL: source-tip: HEAD $(head12) is not origin/dev ($(tip12 dev)), or tracked files are modified -- fetch, then check out origin/dev cleanly and run again"
chk "1 source-tip: only that fails" only_fail source-tip
new main; echo more >"$WORK/note.txt"; git -C "$WORK" add -A; git -C "$WORK" commit -q -m local-only
run_rr
chk "1 source-tip: main leg names origin/preview" eq "$(failline source-tip)" "FAIL: source-tip: HEAD $(head12) is not origin/preview ($(tip12 preview)), or tracked files are modified -- fetch, then check out origin/preview cleanly and run again"
new preview; echo changed >>"$WORK/README.md"; run_rr
chk "1 source-tip: modified tracked file fails" eq "$(failline source-tip)" "FAIL: source-tip: HEAD $(head12) is not origin/dev ($(tip12 dev)), or tracked files are modified -- fetch, then check out origin/dev cleanly and run again"
chk "1 source-tip: dirty tree, only that fails" only_fail source-tip
new preview; echo junk >"$WORK/untracked.txt"; run_rr
chk "1 source-tip: an untracked file does not fail" eq "$RC" 0

# ------------------------------------------------------------ 2 contains-target
new preview; remote_extra preview; run_rr
chk "2 contains-target preview leg fails with its message" eq "$(failline contains-target)" "FAIL: contains-target: dev does not contain preview's tip $(tip12 preview) -- the main -> dev back-merge of the last release is missing; merge it first (docs/releasing.md step 12)"
chk "2 contains-target preview leg: only that fails" only_fail contains-target
new main; remote_extra main; run_rr
chk "2 contains-target main leg fails with its message" eq "$(failline contains-target)" "FAIL: contains-target: preview does not contain main's tip $(tip12 main) -- main has a commit preview lacks; back-merge main -> dev and promote dev -> preview again"
chk "2 contains-target main leg: only that fails" only_fail contains-target
# #1581: the preview leg also needs main's tip in the source's history
MSG2M() { echo "FAIL: contains-target: dev does not contain main's tip $(tip12 main) -- the main -> dev back-merge of the last release is missing; merge it first (docs/releasing.md step 12)"; }
new preview; remote_extra main; run_rr
chk "2 contains-target preview leg: main's tip missing fails with the main message (#1581)" eq "$(failline contains-target)" "$(MSG2M)"
chk "2 contains-target preview leg: main's tip missing, only that fails (#1581)" only_fail contains-target
new preview; remote_extra preview; remote_extra main; run_rr
chk "2 contains-target preview leg: both tips missing reports one contains-target FAIL (#1581)" eq "$(grep -c '^FAIL: contains-target: ' <<<"$OUT")" 1
new preview; remote_extra main
git -C "$WORK" merge -q --no-edit "$REMOTE/main" && push_tip; run_rr
chk "2 contains-target preview leg: main's tip merged into dev passes (#1581)" eq "$RC" 0
chk "2 contains-target preview leg: main's tip merged into dev, ok line (#1581)" has_ok contains-target
new preview; remote_extra preview; remote_extra main
git -C "$WORK" merge -q --no-edit "$REMOTE/preview" "$REMOTE/main" && push_tip; run_rr
chk "2 contains-target preview leg: both tips ancestors passes (#1581)" eq "$RC" 0
chk "2 contains-target preview leg: both tips ancestors, ok line (#1581)" has_ok contains-target
new main; remote_extra main; run_rr
chk "2 contains-target main leg message is unchanged by #1581" eq "$(failline contains-target)" "FAIL: contains-target: preview does not contain main's tip $(tip12 main) -- main has a commit preview lacks; back-merge main -> dev and promote dev -> preview again"

# ------------------------------------------------------------------- 3 version
new preview; add_tag v1.2.4; run_rr
chk "3 version: not above newest tag" eq "$(failline version)" "FAIL: version: VERSION is '1.2.3', not above the newest tag v1.2.4 -- bump VERSION on the batch before the audit (docs/releasing.md step 2)"
chk "3 version: only that fails" only_fail version
VER=1.2.10 TAGS="v1.2.9 v1.2.2" new preview; run_rr
chk "3 version: numeric not string comparison (1.2.10 > 1.2.9)" eq "$RC" 0
TAGS="v1.2.2 nightly v1.2.3-rc1" new preview; run_rr
chk "3 version: tags not shaped vX.Y.Z are ignored" eq "$RC" 0
for bad in '1.2' 'v1.2.3' '1.2.3-rc1' '1.2.3 1.2.4'; do
  new preview; printf '%s\n' "$bad" | set_file VERSION; commit_push "bad version"; run_rr
  chk "3 version: '$bad' is the wrong shape" glob "$(failline version)" "FAIL: version: VERSION is '$bad'*"
  chk "3 version '$bad': exit 1" eq "$RC" 1
  for id in tag-free changelog release-audit release-record; do
    chk "3 version '$bad': $id says could not run" glob "$(failline $id)" "FAIL: $id: could not run: VERSION is not X.Y.Z*"
  done
done

# #1837: the release button's own check (release-tag-check.sh) and this one must
# refuse exactly the same VERSION files, so nobody promotes a version the button
# will not take. For each file both scripts run on it, and the answer about the
# version's form must be the same; where they differ on stray spaces or blank
# lines, release-tag-check.sh's answer is the one expected.
TAGCHECK="$HERE/release-tag-check.sh"
tagcheck_form() {  # tagcheck_form <VERSION bytes>: ok when it takes the form, refused when it does not
  local d="$TMP/tc$N" rd="$TMP/tcr$N"; N=$((N + 1))
  rm -rf "$d" "$rd"
  git init -q --bare "$rd"; git init -q "$d"
  printf '%s' "$1" >"$d/VERSION"
  git -C "$d" add VERSION; git -C "$d" commit -q -m v
  git -C "$d" push -q "$rd" HEAD:refs/heads/main
  if (cd "$d" && sh "$TAGCHECK" "$rd") >"$TMP/tc.out" 2>"$TMP/tc.err" </dev/null; then echo ok
  elif [ "$(git -C "$d" ls-remote "$rd" >/dev/null 2>&1; echo $?)" = 0 ] && grep -q 'VERSION must be one line' "$TMP/tc.err"; then echo refused
  else echo "other: $(cat "$TMP/tc.err")"; fi
}
readiness_form() {  # readiness_form <VERSION bytes>: sets FORM, ok when it takes the form, refused when it does not
  new preview; printf '%s' "$1" | set_file VERSION; commit_push "version form"; run_rr
  if grep -q '^FAIL: tag-free: could not run: VERSION is not X.Y.Z' <<<"$OUT"; then FORM=refused; else FORM=ok; fi
}
AR=$'\xd9\xa1'  # ARABIC-INDIC DIGIT ONE
while IFS='|' read -r label want text; do
  [ -n "$label" ] || continue
  bytes="$(printf '%b' "$text")"
  # $(...) drops trailing newlines: put them back from the escape text
  case "$text" in *'\n\n') bytes="$bytes"$'\n\n';; *'\n') bytes="$bytes"$'\n';; esac
  tc="$(tagcheck_form "$bytes")"; readiness_form "$bytes"; rr="$FORM"
  chk "3 version form '$label': release-tag-check.sh answers $want" eq "$tc" "$want"
  chk "3 version form '$label': release-readiness.py answers the same ($want)" eq "$rr" "$want"
  chk "3 version form '$label': both scripts agree" eq "$rr" "$tc"
done <<'CASES'
plain|ok|1.2.3\n
no final newline|ok|1.2.3
zero parts|ok|0.0.0\n
two-digit parts|ok|10.20.30\n
leading zero in major|refused|01.2.3\n
leading zero in minor|refused|0.011.0\n
two numbers|refused|1.2\n
pre-release|refused|1.2.3-rc1\n
v in front|refused|v1.2.3\n
Arabic-Indic digits|refused|\xd9\xa1.\xd9\xa2.\xd9\xa3\n
second line with text|refused|1.2.3\nnotes\n
empty|refused|
trailing space|refused|1.2.3 \n
leading space|refused| 1.2.3\n
blank second line|refused|1.2.3\n\n
blank first line|refused|\n1.2.3\n
carriage return|refused|1.2.3\r\n
CASES

# ------------------------------------------------------------------ 4 tag-free
new preview; add_tag v1.2.3; run_rr
chk "4 tag-free: existing tag fails" eq "$(failline tag-free)" "FAIL: tag-free: tag v1.2.3 already exists -- this version is released; bump VERSION for a new release"
chk "4 tag-free: exit 1 (version fails too: not above its own tag)" eq "$RC" 1
chk "4 tag-free: version also fails" has_fail version
chk "4 tag-free: two checks fail" has "$OUT" "release-readiness: 2 of 13 checks failed:"

# ------------------------------------------------------------------ 5 changelog
FIX5=" -- rename '## [Unreleased]' to '## [1.2.3] - YYYY-MM-DD' and add an empty '## [Unreleased]' above it, on the release branch (docs/releasing.md step 4)"
cl() { printf '%s' "$1" | set_file CHANGELOG.md; commit_push changelog; run_rr; }
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n- Not yet released.\n\n## [1.2.3] - 2026-11-12\n\n- Thing.\n'
chk "5 changelog: entries under Unreleased fail" glob "$(failline changelog)" "FAIL: changelog: ?*Unreleased*$FIX5"
chk "5 changelog: only that fails" only_fail changelog
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n### Added\n\n## [1.2.3] - 2026-11-12\n\n- Thing.\n'
chk "5 changelog: a ### under Unreleased fails" has_fail changelog
new preview; cl $'# Changelog\n\n## [1.2.2] - 2026-10-01\n\n- Older.\n'
chk "5 changelog: no heading for the version" glob "$(failline changelog)" "FAIL: changelog: ?*heading*$FIX5"
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-02-30\n\n- Thing.\n'
chk "5 changelog: impossible calendar date" glob "$(failline changelog)" "FAIL: changelog: ?*date*$FIX5"
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 12 Nov 2026\n\n- Thing.\n'
chk "5 changelog: wrong date format" glob "$(failline changelog)" "FAIL: changelog: ?*date*$FIX5"
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-11-12\n\nJust prose, no entry.\n\n## [1.2.2] - 2026-10-01\n\n- Older.\n'
chk "5 changelog: section with no '- ' line is empty" glob "$(failline changelog)" "FAIL: changelog: ?*empty*$FIX5"
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-11-12\n\n## [1.2.2] - 2026-10-01\n\n- Older entry must not count.\n'
chk "5 changelog: an entry in the next section does not count" has_fail changelog
new preview; cl $'# Changelog\n\n## [Unreleased]\n\n- Left over.\n\n## [1.2.3] - 2026-13-45\n\n- Thing.\n'
chk "5 changelog: several problems, one FAIL line naming both" glob "$(failline changelog)" "FAIL: changelog: *Unreleased*date*$FIX5"
chk "5 changelog: several problems, still one FAIL line" eq "$(grep -c '^FAIL: changelog: ' <<<"$OUT")" 1
new preview; cl $'# Changelog\n\n## [1.2.3] - 2026-11-12\n\n- Thing.\n'
chk "5 changelog: no Unreleased section at all passes" has_ok changelog
new preview; cl $'# Changelog\n\n## [Unreleased]\n\nSome intro prose, no entries.\n\n## [1.2.3] - 2026-11-12\n\n- Thing.\n'
chk "5 changelog: prose without '- ' under Unreleased passes" has_ok changelog

# -------------------------------------------------------- 6 release-surfaces
FIX6=" -- fix each as it says, on the batch; make release-surfaces runs it alone"
new preview
printf '#!/bin/sh\necho "checking"\necho "FAIL: docs/screenshots/stream-dark.png is stale"\necho "FAIL: README.md Features is stale"\nexit 1\n' | set_file scripts/check-release-surfaces.sh
commit_push surfaces; run_rr
chk "6 release-surfaces: two FAIL lines repeated, in order, with the count" glob "$(failline release-surfaces)" "FAIL: release-surfaces: 2 surface check(s) failed: *stream-dark.png is stale*; *README.md Features is stale$FIX6"
chk "6 release-surfaces: only that fails" only_fail release-surfaces
chk "6 release-surfaces: non-FAIL output is not repeated" hasnt "$(failline release-surfaces)" "checking"
new preview
printf '#!/bin/sh\necho "FAIL: one"\nexit 1\n' | set_file scripts/check-release-surfaces.sh
commit_push surfaces; run_rr
chk "6 release-surfaces: one failure" glob "$(failline release-surfaces)" "FAIL: release-surfaces: 1 surface check(s) failed: *one$FIX6"
new preview; git -C "$WORK" rm -q scripts/check-release-surfaces.sh; commit_push "no surfaces script"; run_rr
chk "6 release-surfaces: missing script is could not run" glob "$(failline release-surfaces)" "FAIL: release-surfaces: could not run:*"
chk "6 release-surfaces: missing script does not stop the run (12 others ran)" eq "$(( $(okcount) + $(grep -c '^FAIL: ' <<<"$OUT") ))" 13

# ------------------------------------------------------------- 7 release-audit
FIX7=" -- the pre-release audit for v1.2.3 must land on dev with its record before promoting (docs/releasing.md step 3)"
new preview; git -C "$WORK" rm -q .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "no audit"; run_rr
chk "7 release-audit: no record file" glob "$(failline release-audit)" "FAIL: release-audit: ?*$FIX7"
new preview; cp "$WORK/.agents/reviews/2026-11-10-v1.2.3-record.md" "$WORK/.agents/reviews/2026-11-11-v1.2.3-record.md"; commit_push "two audits"; run_rr
chk "7 release-audit: two record files" glob "$(failline release-audit)" "FAIL: release-audit: ?*$FIX7"
new preview; printf '# v1.2.3 audit record, #1426\n\nNo marker here.\n' | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "no marker"; run_rr
chk "7 release-audit: no Audited-through line" glob "$(failline release-audit)" "FAIL: release-audit: ?*$FIX7"
new preview; printf '# v1.2.3 audit record, #1426\n\nAudited-through: deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n' | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "bad marker"; run_rr
chk "7 release-audit: marker not in history" glob "$(failline release-audit)" "FAIL: release-audit: ?*$FIX7"
chk "7 release-audit: only that fails (milestone/issue unaffected)" only_fail release-audit
new preview; printf '# v1.2.3 audit record, #1426\n\nAudited-through: %s\n' "$(git -C "$WORK" rev-parse --short HEAD)" | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "short marker"; run_rr
chk "7 release-audit: a short sha is not a 40-hex marker" has_fail release-audit
new preview; git -C "$WORK" checkout -q -b side main; echo s >"$WORK/side.txt"; git -C "$WORK" add -A; git -C "$WORK" commit -q -m side
side="$(git -C "$WORK" rev-parse HEAD)"; git -C "$WORK" checkout -q dev
printf '# v1.2.3 audit record, #1426\n\nAudited-through: %s\n' "$side" | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "marker on another branch"; run_rr
chk "7 release-audit: a real commit that is not an ancestor fails" has_fail release-audit

# ------------------------------------------------------------- 8 review-issue
new preview; ISSUE_BODY='{"iid":1426,"state":"opened"}'; run_rr
chk "8 review-issue: open issue message" glob "$(failline review-issue)" "FAIL: review-issue: ?* -- close the review issue #1426 with its evidence before promoting (docs/releasing.md step 3)"
chk "8 review-issue: only that fails" only_fail review-issue
chk "8 review-issue: the API was asked for issue 1426" has "$(cat "$STUB/log")" "/api/v4/projects/42/issues/1426"
new preview; printf '# v1.2.3 audit record\n\nAudited-through: %s\n' "$(git -C "$WORK" rev-parse HEAD~2)" | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "no issue number"; run_rr
chk "8 review-issue: no issue number on the first line" glob "$(failline review-issue)" "FAIL: review-issue: ?* -- close the review issue*"
new preview; printf '# v1.2.3 audit #1426 and then #1300\n\nAudited-through: %s\n' "$(git -C "$WORK" rev-parse HEAD~2)" | set_file .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "two numbers"; run_rr
chk "8 review-issue: first #number on the line is used" has "$(cat "$STUB/log")" "/issues/1426"
chk "8 review-issue: second number is not asked for" hasnt "$(cat "$STUB/log")" "/issues/1300"
new preview; TOKEN_ENV=(); run_rr
chk "8 review-issue: no token, exact message" eq "$(failline review-issue)" "FAIL: review-issue: could not run: no GitLab token -- set GITLAB_TOKEN to a read_api token (CI: CI_REUSE_TOKEN)"
new preview; ISSUE_STATUS=500; ISSUE_BODY='{"message":"boom"}'; run_rr
chk "8 review-issue: API error is could not run" glob "$(failline review-issue)" "FAIL: review-issue: could not run: *"
chk "8 review-issue: API error, other 12 checks still ran" eq "$(( $(okcount) + $(grep -c '^FAIL: ' <<<"$OUT") ))" 13

# ------------------------------------------------ audit waiver (checks 7 and 8)
WAIVE='/^promote-issue:/a audit-waived-for: v1.2.3'
no_audit() { git -C "$WORK" rm -q .agents/reviews/2026-11-10-v1.2.3-record.md; commit_push "no audit"; }
new preview; rec_commit "$WAIVE"; no_audit; run_rr
chk "waiver: no audit record, run exits 0" eq "$RC" 0
chk "waiver: release-audit prints WAIVED" has "$OUT" "WAIVED: release-audit: "
chk "waiver: review-issue prints WAIVED" has "$OUT" "WAIVED: review-issue: "
chk "waiver: no FAIL line" hasnt "$OUT" "FAIL:"
chk "waiver: summary names both and the reduced count" has "$OUT" "release-readiness: Ready (11 of 13 checks passed, waived: release-audit, review-issue)"
# The API assertion needs the audit record left in place: with it deleted,
# check 8 fails before it would call the API, so it would pass either way.
new preview; rec_commit "$WAIVE"; run_rr
chk "waiver: with a record present, both are still waived" has "$OUT" "WAIVED: review-issue: "
chk "waiver: the review issue is never requested" hasnt "$(apilog)" "issues/1426"
# A waiver for one version must not be read as one for another that starts
# with it, or for the same version with the line dressed up.
new preview; rec_commit '/^promote-issue:/a audit-waived-for: v1.2.30'; no_audit; run_rr
chk "waiver: a longer version is not this one" hasnt "$OUT" "WAIVED:"
chk "waiver: a longer version, release-audit still fails" has_fail release-audit
# s///, not a: GNU sed's `a` strips the leading blanks, so the line would not
# be indented at all and the case would test nothing.
new preview; rec_commit 's/^promote-issue:.*/&\n  audit-waived-for: v1.2.3/'; no_audit; run_rr
chk "waiver: an indented line does not waive" hasnt "$OUT" "WAIVED:"
new preview; rec_commit 's/^promote-issue:.*/&\naudit-waived-for:\nv1.2.3/'; no_audit; run_rr
chk "waiver: the version must be on the line" hasnt "$OUT" "WAIVED:"
new preview; rec_commit 's/^promote-issue:.*/&\naudit-waived-for: v9.9.9/'; no_audit; run_rr
chk "waiver: another version leaves release-audit failing" has_fail release-audit
chk "waiver: another version leaves review-issue failing" has_fail review-issue
chk "waiver: another version, run exits 1" eq "$RC" 1
chk "waiver: another version, nothing is waived" hasnt "$OUT" "WAIVED:"
new preview; rec_commit "$WAIVE"; no_audit
printf '# Changelog\n\n## [1.2.2] - 2026-10-01\n\n- Older.\n' | set_file CHANGELOG.md; commit_push changelog; run_rr
chk "waiver: another failing check still fails the run" eq "$RC" 1
chk "waiver: the changelog failure is reported" has_fail changelog
chk "waiver: the audit checks stay waived" has "$OUT" "WAIVED: release-audit: "

# ------------------------------------------------------- missing token, tokens
new preview; TOKEN_ENV=(); run_rr
chk "token: missing token exits 1" eq "$RC" 1
for id in review-issue milestone source-pipeline; do chk "token: missing token fails $id as could not run" glob "$(failline $id)" "FAIL: $id: could not run:*"; done
chk "token: only the three API checks fail" has "$OUT" "release-readiness: 3 of 13 checks failed:"
chk "token: no API request is sent without a token" eq "$(apilog | wc -l | tr -d ' ')" 0
new preview; TOKEN_ENV=(GITLAB_TOKEN=tok-gl-AAAA CI_REUSE_TOKEN=tok-reuse-BBBB); run_rr
chk "token: CI_REUSE_TOKEN wins over GITLAB_TOKEN" eq "$(apilog | cut -f2 | sort -u | tr '\n' ' ')" "tok-reuse-BBBB "
chk "token: passes with it" eq "$RC" 0
new preview; TOKEN_ENV=(CI_REUSE_TOKEN=tok-reuse-CCCC); run_rr
chk "token: CI_REUSE_TOKEN alone works" eq "$RC" 0
new preview; TOKEN_ENV=(GITLAB_TOKEN=tok-gl-DDDD); run_rr
chk "token: GITLAB_TOKEN alone is sent as the PRIVATE-TOKEN header" eq "$(apilog | cut -f2 | sort -u | tr '\n' ' ')" "tok-gl-DDDD "
new preview; TOKEN_ENV=(GITLAB_TOKEN=tok-gl-LEAKTEST); ISSUE_BODY='{"iid":1426,"state":"opened"}'; PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://gl.example.org/p/9"}]'; ISSUE_STATUS=200; run_rr
chk "token: never printed on failure (stdout)" hasnt "$OUT" "tok-gl-LEAKTEST"
chk "token: never printed on failure (stderr)" hasnt "$ERR" "tok-gl-LEAKTEST"
new preview; TOKEN_ENV=(GITLAB_TOKEN=tok-gl-LEAKTEST2); ISSUE_STATUS=500; ISSUE_BODY='{"message":"x"}'; run_rr
chk "token: never printed on API error" hasnt "$OUT$ERR" "tok-gl-LEAKTEST2"

# ----------------------------------------------------------------- 9 milestone
FIX9=" -- close them, or have the owner move them to the next milestone (docs/releasing.md step 1)"
new preview; ISSUES_BODY='[{"iid":1500},{"iid":1501},{"iid":1502}]'; run_rr
chk "9 milestone: two other open issues" glob "$(failline milestone)" "FAIL: milestone: v1.2.3 has 2 open issue(s) besides the promote issue: *1501*1502*$FIX9"
chk "9 milestone: the promote issue is not listed" hasnt "$(failline milestone)" "1500"
chk "9 milestone: only that fails" only_fail milestone
new preview; ISSUES_BODY='[]'; run_rr
chk "9 milestone: no open issues passes" eq "$RC" 0
new preview; MS_BODY='[]'; run_rr
chk "9 milestone: missing milestone fails" glob "$(failline milestone)" "FAIL: milestone: ?*v1.2.3*"
new preview; ISSUES_BODY="[$(seq -s, 2001 2012 | sed -E 's/([0-9]+)/{"iid":\1}/g')]"; run_rr
chk "9 milestone: counts all twelve" glob "$(failline milestone)" "FAIL: milestone: v1.2.3 has 12 open issue(s) besides the promote issue: *"
chk "9 milestone: lists at most ten numbers" eq "$(failline milestone | grep -oE '20[0-9][0-9]' | wc -l | tr -d ' ')" 10
new preview; rec_commit '/^promote-issue:/d'; run_rr
chk "9 milestone: no promote-issue line, every open issue counts" glob "$(failline milestone)" "FAIL: milestone: v1.2.3 has 1 open issue(s) besides the promote issue: *1500*"
new preview; git -C "$WORK" rm -q docs/releases/v1.2.3.md; commit_push "no record"; run_rr
chk "9 milestone: no record, every open issue counts" glob "$(failline milestone)" "FAIL: milestone: v1.2.3 has 1 open issue(s)*"
chk "9 milestone: the record's promote issue is asked about the milestone" has "$(cat "$STUB/log")" "milestone"
new preview; ISSUES_BODY='[{"iid":1500}]'; run_rr
chk "9 milestone: milestone title queried as v1.2.3" has "$(cat "$STUB/log")" "title=v1.2.3"
chk "9 milestone: open issues queried for the milestone" has "$(cat "$STUB/log")" "milestone=v1.2.3"

# ------------------------------------------------------------ 10 source-pipeline
FIX10=" -- wait for it, or fix it and push again, before promoting"
new preview; PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://gl.example.org/p/9"}]'; run_rr
chk "10 source-pipeline: failed" eq "$(failline source-pipeline)" "FAIL: source-pipeline: the dev push pipeline for $(head12) is failed (http://gl.example.org/p/9)$FIX10"
chk "10 source-pipeline: only that fails" only_fail source-pipeline
new preview; PIPE_BODY='[{"id":9,"status":"running","web_url":"http://gl.example.org/p/9"}]'; run_rr
chk "10 source-pipeline: running counts as a fail with its own message" glob "$(failline source-pipeline)" "FAIL: source-pipeline: *running*$FIX10"
new preview; PIPE_BODY='[]'; run_rr
chk "10 source-pipeline: none found" glob "$(failline source-pipeline)" "FAIL: source-pipeline: ?*$FIX10"
new preview; PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://x/9"},{"id":8,"status":"success","web_url":"http://x/8"}]'; run_rr
chk "10 source-pipeline: newest (first) failed, an older success does not rescue it" has_fail source-pipeline
new preview; PIPE_BODY='[{"id":9,"status":"success","web_url":"http://x/9"},{"id":8,"status":"failed","web_url":"http://x/8"}]'; run_rr
chk "10 source-pipeline: newest success passes over an older failure" eq "$RC" 0
chk "10 source-pipeline: queried by sha, ref and push source" has "$(cat "$STUB/log")" "sha=$(git -C "$WORK" rev-parse HEAD)"
chk "10 source-pipeline: ref=dev on the preview leg" has "$(cat "$STUB/log")" "ref=dev"
chk "10 source-pipeline: source=push" has "$(cat "$STUB/log")" "source=push"
new main; run_rr
chk "10 source-pipeline: ref=preview on the main leg" has "$(cat "$STUB/log")" "ref=preview"
new main; PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://gl.example.org/p/9"}]'; run_rr
chk "10 source-pipeline: main leg names preview" eq "$(failline source-pipeline)" "FAIL: source-pipeline: the preview push pipeline for $(head12) is failed (http://gl.example.org/p/9)$FIX10"

# #1581: --in-source-pipeline skips check 10 and makes no pipelines request
SKIP10="SKIP: source-pipeline: running inside the source branch's own push pipeline; the merge's pipeline gate covers it"
pipelines_reqs() { apilog | grep -c '/pipelines'; true; }
for leg in preview main; do
  new $leg; PIPE_STATUS=500; PIPE_BODY='{"message":"must not be asked"}'; run_rr --target "$T" --remote "$REMOTE" --in-source-pipeline
  chk "10 source-pipeline: --in-source-pipeline prints the exact SKIP line ($leg leg, #1581)" eq "$(grep -m1 '^SKIP: ' <<<"$OUT")" "$SKIP10"
  chk "10 source-pipeline: --in-source-pipeline sends no pipelines request ($leg leg, #1581)" eq "$(pipelines_reqs)" 0
  chk "10 source-pipeline: --in-source-pipeline, a SKIP does not fail the run ($leg leg, #1581)" eq "$RC" 0
  chk "10 source-pipeline: --in-source-pipeline, no FAIL line ($leg leg, #1581)" hasnt "$OUT" "FAIL:"
  chk "10 source-pipeline: --in-source-pipeline, no ok line for it ($leg leg, #1581)" eq "$(grep -c '^ok: source-pipeline:' <<<"$OUT")" 0
  chk "10 source-pipeline: --in-source-pipeline, the other checks still run ($leg leg, #1581)" eq "$(sed -nE 's/^ok: ([a-z0-9-]+):.*/\1/p' <<<"$OUT" | tr '\n' ' ')" "source-tip contains-target version tag-free changelog release-surfaces release-audit review-issue milestone go-toolchain release-record upgrade-pins "
  chk "10 source-pipeline: --in-source-pipeline, the Ready line counts the skip ($leg leg, #1581)" has "$OUT" "release-readiness: Ready (12 of 13 checks passed, 1 skipped)"
  chk "10 source-pipeline: --in-source-pipeline, the API checks still ask the API ($leg leg, #1581)" has "$(cat "$STUB/log")" "/issues/1426"
done
new preview; PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://gl.example.org/p/9"}]'; run_rr --target preview --remote "$REMOTE" --in-source-pipeline
chk "10 source-pipeline: --in-source-pipeline ignores a failed pipeline, exit 0 (#1581)" eq "$RC" 0
new preview; ISSUE_BODY='{"iid":1426,"state":"opened"}'; run_rr --target preview --remote "$REMOTE" --in-source-pipeline
chk "10 source-pipeline: --in-source-pipeline, another failing check still fails the run (#1581)" eq "$RC" 1
chk "10 source-pipeline: --in-source-pipeline, that failure is review-issue (#1581)" has_fail review-issue
chk "10 source-pipeline: --in-source-pipeline, SKIP still printed beside a failure (#1581)" has "$OUT" "$SKIP10"
new preview; run_rr
chk "10 source-pipeline: without the flag the pipelines API is asked (#1581)" eq "$([ "$(pipelines_reqs)" -ge 1 ] && echo yes)" yes
chk "10 source-pipeline: without the flag there is no SKIP line (#1581)" hasnt "$OUT" "SKIP:"
chk "10 source-pipeline: without the flag the ok line stays (#1581)" has_ok source-pipeline

# ------------------------------------------------------------ 11 go-toolchain
new preview; printf 'FROM golang:1.27.3-alpine AS build\n' | set_file Dockerfile; commit_push "old go"
GO_BODY='[{"version":"go1.27.5","stable":true},{"version":"go1.27.4","stable":true},{"version":"go1.26.9","stable":true}]'; run_rr
chk "11 go-toolchain: newer patch exists" eq "$(failline go-toolchain)" "FAIL: go-toolchain: the image builds with go1.27.3, newest is go1.27.5 -- bump Go on the batch everywhere lint:supply-chain-pins checks (Dockerfile, .gitlab-ci.yml, supply-chain/pins-policy.json)"
chk "11 go-toolchain: only that fails" only_fail go-toolchain
new preview; GO_BODY='[{"version":"go1.28.1","stable":true},{"version":"go1.26.9","stable":true}]'; run_rr
chk "11 go-toolchain: X.Y no longer listed fails" glob "$(failline go-toolchain)" "FAIL: go-toolchain: *go1.27.4*"
new preview; GO_STATUS=500; GO_BODY='{"message":"x"}'; run_rr
chk "11 go-toolchain: page cannot be read fails" has_fail go-toolchain
new preview; GO_BODY='[{"version":"go1.27.5rc1","stable":false},{"version":"go1.27.4","stable":true}]'; run_rr
chk "11 go-toolchain: an unstable newer release is ignored" has_ok go-toolchain
new preview; printf 'FROM golang:1.27.9-alpine AS build\n' | set_file Dockerfile; commit_push "go 1.27.9"
GO_BODY='[{"version":"go1.27.10","stable":true},{"version":"go1.27.9","stable":true}]'; run_rr
chk "11 go-toolchain: numeric patch comparison (1.27.10 newer than 1.27.9)" glob "$(failline go-toolchain)" "FAIL: go-toolchain: the image builds with go1.27.9, newest is go1.27.10 --*"
new preview; GO_BODY='[{"version":"go1.27.4","stable":true}]'; run_rr
chk "11 go-toolchain: current patch passes" has_ok go-toolchain
new preview; printf 'FROM alpine:3.24\n' | set_file Dockerfile; commit_push "no go"; run_rr
chk "11 go-toolchain: Dockerfile without a golang FROM fails" has_fail go-toolchain

# ------------------------------------------------------------ 12 release-record
# Only two rules stay here (#1815): the record exists, and it has a
# `promote-issue: #N` line. The rest of the record is read by the shared
# release-record job (ai/agent-infra#261); the pin test at the end of this file
# checks that job is wired in.
FIX12_MISSING="copy docs/releases/TEMPLATE.md to docs/releases/v1.2.3.md and fill it in (docs/releasing.md step 4)"
FIX12_PROMOTE="add a line 'promote-issue: #N' naming the promote issue (docs/releasing.md, The signed release record)"
rr12() { glob "$(failline release-record)" "FAIL: release-record: ?* -- $1"; }
for leg in preview main; do
  new $leg; git -C "$WORK" rm -q docs/releases/v1.2.3.md; commit_push "no record"; run_rr
  chk "12 release-record ($leg leg): missing file, fix names the template" rr12 "$FIX12_MISSING"
  new $leg; rec_commit '/^promote-issue:/d'; run_rr
  chk "12 release-record ($leg leg): promote-issue missing" rr12 "$FIX12_PROMOTE"
  new $leg; rec_commit 's/^promote-issue: .*/promote-issue: 1500/'; run_rr
  chk "12 release-record ($leg leg): promote-issue without # fails" rr12 "$FIX12_PROMOTE"
  new $leg; rec_commit 's/^promote-issue: .*/promote-issue: <#N>/'; run_rr
  chk "12 release-record ($leg leg): placeholder promote-issue fails" rr12 "$FIX12_PROMOTE"
  new $leg; run_rr
  chk "12 release-record ($leg leg): a record with the line passes, and does not claim more" glob "$(grep -m1 '^ok: release-record: ' <<<"$OUT")" "ok: release-record: * names its promote issue; the release-record job checks the rest*"
done
# The rules that moved to the shared job are not read here: a stale guide-blob,
# a missing step line and an unsigned record all pass this check.
new preview; rec_commit 's/^guide-blob: .*/guide-blob: 0000000000000000000000000000000000000000/'; run_rr
chk "12 release-record: a stale guide-blob is the shared job's to refuse" has_ok release-record
new preview; rec_commit '/^step 3:/d'; run_rr
chk "12 release-record: a missing step line is the shared job's to refuse" has_ok release-record
new preview; RC_TRAILER=""; rec_commit "$HARMLESS"; run_rr
chk "12 release-record: an unsigned record is the shared job's to refuse" has_ok release-record

# ------------------------------------------------------------ 13 upgrade-pins (#1580)
# scripts/upgrade-matrix.test.sh has the window and the newest-tags rule; here
# is what a pin line may look like, and that the check never passes unread.
for leg in preview main; do
  TAGS="v1.2.1 v1.2.2" new "$leg"; pins_file 2 v1.2.2; commit_push "one pin gone"; run_rr
  chk "13 upgrade-pins ($leg leg): names the tag with no pin and the script" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: no pinned image for v1.2.1, * -- *scripts/upgrade-matrix-pin.sh*"
done
new preview; pins_file 1 v1.2.2; sed -E 's/0{50}//' "$WORK/ci/upgrade-matrix.yml" >"$TMP/short"; set_file ci/upgrade-matrix.yml <"$TMP/short"; commit_push "short digest"; run_rr
chk "13 upgrade-pins: a digest that is not 64 hex digits is no pin" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: no pinned image for v1.2.2, *"
new preview; pins_file 1 v1.2.2; sed 's/  - {/  # - {/' "$WORK/ci/upgrade-matrix.yml" >"$TMP/off"; set_file ci/upgrade-matrix.yml <"$TMP/off"; commit_push "pin commented out"; run_rr
chk "13 upgrade-pins: a pin in a comment is no pin" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: no pinned image for v1.2.2, *"
new preview; pins_file three v1.2.2; commit_push "no window"; run_rr
chk "13 upgrade-pins: no readable window fails, it is not taken as none" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: could not run: *window*"

# A tag listed as unpublished is believed only when the project's own registry
# says its image is not there: a release operators can pull would go untested.
WHYNOT="the release job failed before it signed"
new_unpub() {  # new_unpub <leg>: v1.2.1 has no image, v1.2.0 takes its place
  TAGS="v1.2.0 v1.2.1 v1.2.2" new "$1"; UNPUB=v1.2.1 pins_file 2 v1.2.2 v1.2.0; commit_push "one unpublished"; }
for leg in preview main; do
  new_unpub "$leg"; run_rr
  chk "13 upgrade-pins ($leg leg): an unpublished tag with no image is accepted, exit 0" eq "$RC" 0
  chk "13 upgrade-pins ($leg leg): the next older release takes its place, and the reason is printed" glob "$(grep -m1 '^ok: upgrade-pins: ' <<<"$OUT")" "ok: upgrade-pins: *v1.2.2, v1.2.0*v1.2.1*$WHYNOT*"
  chk "13 upgrade-pins ($leg leg): the Ready line names the skipped tag and its reason" has "$OUT" "release-readiness: Ready (13 of 13 checks passed, unpublished: v1.2.1 ($WHYNOT))"
  chk "13 upgrade-pins ($leg leg): the project's own repository was asked for that tag, with the token" glob "$(apilog | grep '/tags/')" "*/projects/42/registry/repositories/30/tags/v1.2.1?*	tok-gl-SECRET1234"
done
new_unpub preview; rec_commit "$WAIVE"; no_audit; run_rr
chk "13 upgrade-pins: a waived check and a skipped tag are both on the Ready line" has "$OUT" "release-readiness: Ready (11 of 13 checks passed, waived: release-audit, review-issue, unpublished: v1.2.1 ($WHYNOT))"
new_unpub preview; reg_tag 31 v1.2.1 200; run_rr
chk "13 upgrade-pins: an image of that tag in another repository of the project does not count" has_ok upgrade-pins
chk "13 upgrade-pins: ... and the project's own repository was asked" has "$(apilog)" "/registry/repositories/30/tags/v1.2.1"
new_unpub preview; reg_tag 30 v1.2.1 200; run_rr
chk "13 upgrade-pins: an unpublished tag whose image exists is refused, by name" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: *v1.2.1*registry*"
chk "13 upgrade-pins: ... and only that fails" only_fail upgrade-pins
TAGS="v1.2.0 v1.2.1 v1.2.2" new preview; UNPUB=v1.2.0 pins_file 1 v1.2.2; commit_push "an old one unpublished"; reg_tag 30 v1.2.0 200; run_rr
chk "13 upgrade-pins: so is one older than the window" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: *v1.2.0*registry*"
TAGS="v1.2.0 v1.2.1 v1.2.2" new preview; UNPUB=v1.2.1 pins_file 2 v1.2.2; commit_push "no pin for the next one"; run_rr
chk "13 upgrade-pins: the next older release without a pin is asked for, the reason is printed" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: no pinned image for v1.2.0,*v1.2.1*$WHYNOT*"
chk "13 upgrade-pins: ... after the registry was asked" has "$(apilog)" "/registry/repositories/30/tags/v1.2.1"
# cannot be read: never taken as "not there"
unread() { chk "13 upgrade-pins: $1: could not run" glob "$(failline upgrade-pins)" "FAIL: upgrade-pins: could not run: ?*"; }
for st in 401 403 404 500; do
  new_unpub preview; REG_STATUS=$st; REG_BODY='{"message":"no"}'; run_rr; unread "the list of repositories answered with $st"
done
for st in 403 500; do
  new_unpub preview; reg_tag 30 v1.2.1 $st; run_rr; unread "the tag answered with $st"
done
new_unpub preview; REG_BODY="[$REG_OTHER]"; run_rr; unread "the project's own repository is not in the list"
new_unpub preview; REG_BODY='[]'; run_rr; unread "a list with no repository"
new_unpub preview; TOKEN_ENV=(); run_rr; unread "no token"
new_unpub preview; API_URL="http://127.0.0.1:1/api/v4"; run_rr; unread "no answer at all"
API_URL=""
new preview; run_rr
chk "13 upgrade-pins: with no tag listed the registry is not asked" hasnt "$(apilog)" "/registry/"

# ---------------------------------------------------- several fail, all reported
new preview
add_tag v1.2.4
printf '# Changelog\n\n## [Unreleased]\n\n- Left.\n\n## [1.2.3] - 2026-11-12\n\n- Thing.\n' | set_file CHANGELOG.md; commit_push "dirty changelog"
ISSUE_BODY='{"iid":1426,"state":"opened"}'
PIPE_BODY='[{"id":9,"status":"failed","web_url":"http://gl.example.org/p/9"}]'
GO_BODY='[{"version":"go1.27.5","stable":true}]'
run_rr
chk "several: exit 1" eq "$RC" 1
chk "several: five of thirteen failed" has "$OUT" "release-readiness: 5 of 13 checks failed:"
for id in version changelog review-issue source-pipeline go-toolchain; do
  chk "several: $id reported in the closing block" has "$OUT" "  $(failline $id)"
done
chk "several: closing block has exactly five lines" eq "$(fails_in_block)" 5
chk "several: eight others still ran and passed" eq "$(okcount)" 8
chk "several: closing block is in check order" eq "$(grep '^  FAIL: ' <<<"$OUT" | sed -E 's/^  FAIL: ([a-z0-9-]+):.*/\1/' | tr '\n' ' ')" "version changelog review-issue source-pipeline go-toolchain "
chk "several: no Ready line" hasnt "$OUT" "Ready ("
chk "several: header line present" has "$OUT" "release-readiness: target preview, source dev at $(head12), version 1.2.3"
chk "several: the block comes after the per-check lines" eq "$(grep -n 'checks failed:' <<<"$OUT" | cut -d: -f1 | head -1 | awk -v t="$(grep -n '^ok: release-record' <<<"$OUT" | cut -d: -f1)" '{print ($1 > t)}')" 1

# --------------------------------------------- a check that cannot run, run goes on
new preview; API_URL="http://127.0.0.1:1/api/v4"; run_rr
chk "cannot run: API unreachable, exit 1" eq "$RC" 1
for id in review-issue milestone source-pipeline; do chk "cannot run: $id says could not run" glob "$(failline $id)" "FAIL: $id: could not run: *"; done
chk "cannot run: the ten other checks still ran and passed" eq "$(okcount)" 10
chk "cannot run: three failed" has "$OUT" "release-readiness: 3 of 13 checks failed:"
API_URL=""

# ------------------------------------------------- CI wiring (spec, last section)
# Needs PyYAML (py3-yaml in the lint:script-tests image). Reads the real
# .gitlab-ci.yml. Heuristic for "a rule can match a promotion merge request":
# no rules, or a rule that is not `when: never` and has no `if`, or whose `if`
# names merge_request_event and does not restrict the target to another branch.
cat >"$TMP/wiring.py" <<'PY'
import sys, yaml
class L(yaml.SafeLoader): pass
L.add_constructor("!reference", lambda ld, n: {"!reference": ld.construct_sequence(n)})
doc = yaml.load(open(sys.argv[1]), Loader=L)
# Jobs in a file the main one includes locally (ci/chunks-jobs.yml, #1775) are
# judged too, and a job's `extends` brings in its needs and rules: without
# both, moving jobs to an included file would hide them from this check.
import os
def merge_includes(d, root):
    inc = d.get("include") or []
    for i in [inc] if isinstance(inc, (str, dict)) else inc:
        loc = i if isinstance(i, str) else (i.get("local") if isinstance(i, dict) else None)
        if loc and not loc.startswith("http"):
            sub = yaml.load(open(os.path.join(root, loc.lstrip("/"))), Loader=L) or {}
            merge_includes(sub, root)
            for k, v in sub.items():
                if k != "include" and k not in d: d[k] = v
merge_includes(doc, os.path.dirname(os.path.abspath(sys.argv[1])))
def with_base(name, seen=()):
    j = dict(doc[name])
    ext = j.pop("extends", None)
    for e in [ext] if isinstance(ext, str) else ext or []:
        if e in doc and e not in seen and isinstance(doc[e], dict):
            for k, v in with_base(e, seen + (name,)).items(): j.setdefault(k, v)
    return j
for _n in [n for n, j in doc.items() if isinstance(j, dict) and "extends" in j]:
    doc[_n] = with_base(_n)
errs = []
stages = doc.get("stages", [])
job = doc.get("release_readiness")
def ref(v):
    while isinstance(v, dict) and "!reference" in v:
        a, b = v["!reference"]; v = (doc.get(a) or {}).get(b)
    return v
def rules_of(j):
    out = []
    for r in j.get("rules") or []:
        r = ref(r)
        if isinstance(r, list): out += [ref(x) for x in r]
        elif r is not None: out.append(r)
    return out
def can_match(j):
    rs = rules_of(j)
    if "rules" not in j: return True
    for r in rs:
        if not isinstance(r, dict) or r.get("when") == "never": continue
        c = r.get("if")
        if c is None: return True
        if "merge_request_event" in c and ("TARGET_BRANCH_NAME" not in c or "preview" in c or "main" in c): return True
        if "merge_request_event" not in c and "CI_PIPELINE_SOURCE" not in c and "CI_COMMIT_BRANCH" not in c and "CI_COMMIT_TAG" not in c: return True
    return False
if not isinstance(job, dict):
    errs.append("job release_readiness does not exist")
else:
    if not stages or stages[0] != "readiness": errs.append("stage readiness is not first in stages")
    if job.get("stage") != "readiness": errs.append("release_readiness is not in stage readiness")
    others = [n for n, j in doc.items() if isinstance(j, dict) and j.get("stage") == "readiness" and n != "release_readiness"]
    if others: errs.append("stage readiness holds other jobs: %s" % others)
    if job.get("tags") != ["light"]: errs.append("release_readiness tags are not [light]")
    if str(job.get("image")).split("@")[0] != "alpine:3.24": errs.append("release_readiness image is not alpine:3.24")
    if job.get("needs") != []: errs.append("release_readiness needs is not []")
    if job.get("interruptible") is not False: errs.append("release_readiness is interruptible")
    if str(job.get("timeout")) != "10m": errs.append("release_readiness timeout is not 10m")
    if str((job.get("variables") or {}).get("GIT_DEPTH")) != "0": errs.append("release_readiness GIT_DEPTH is not 0")
    txt = yaml.dump(job)
    if ".git_safe" in txt: txt += yaml.dump(doc.get(".git_safe") or {})
    for need in ("apk add --no-cache git python3", "release-readiness.py --target", "--remote origin", "safe.directory", "CI_COMMIT_SHA"):
        if need not in txt: errs.append("release_readiness script lacks %r" % need)
    rs = " ".join(str(r) for r in rules_of(job))
    if "preview" not in rs: errs.append("release_readiness rules do not name preview")

def waits(name, seen=()):
    j = doc.get(name)
    if not isinstance(j, dict): return True  # unknown (template or external): not judged
    if name == "release_readiness": return True
    needs = j.get("needs")
    if needs is None:
        st = j.get("stage", "test")
        return st in stages and stages.index(st) > 0
    names = []
    for n in needs:
        names.append(n.get("job") if isinstance(n, dict) else n)
        if isinstance(n, dict) and n.get("job") == "release_readiness": return True
    if "release_readiness" in names: return True
    if not names or name in seen: return False
    return all(waits(n, seen + (name,)) for n in names)
if isinstance(job, dict):
    for name, j in doc.items():
        if name.startswith(".") or name in ("stages", "default", "variables", "workflow", "include") or not isinstance(j, dict): continue
        if name == "release_readiness" or not can_match(j): continue
        if not waits(name): errs.append("job %s can run in a promotion pipeline but does not wait for release_readiness" % name)
for e in errs: print(e)
sys.exit(1 if errs else 0)
PY
wiring="$(python3 "$TMP/wiring.py" "$HERE/../.gitlab-ci.yml" 2>&1)"; wrc=$?
chk "CI wiring: release_readiness exists and every promotion-pipeline job waits for it" eq "$wrc" 0
[ "$wrc" != 0 ] && printf '  wiring: %s\n' "$wiring"
# the check itself must catch an unwired new job
cat >"$TMP/w-bad.yml" <<'Y'
stages: [readiness, lint]
release_readiness: {stage: readiness, tags: [light], image: "alpine:3.24", needs: [], interruptible: false, timeout: 10m, variables: {GIT_DEPTH: 0}, rules: [{if: '$CI_MERGE_REQUEST_TARGET_BRANCH_NAME == "preview" || $CI_MERGE_REQUEST_TARGET_BRANCH_NAME == "main"'}], script: ["apk add --no-cache git python3", "git config --global --add safe.directory x", "git checkout $CI_COMMIT_SHA", "python3 scripts/release-readiness.py --target x --remote origin"]}
newjob: {stage: lint, needs: [], script: [true], rules: [{if: '$CI_PIPELINE_SOURCE == "merge_request_event"'}]}
Y
bad="$(python3 "$TMP/wiring.py" "$TMP/w-bad.yml" 2>&1)"
chk "CI wiring: a needs: [] job without the readiness need is named" glob "$bad" "*job newjob can run in a promotion pipeline*"
# #1775: the same job in an included file, through `extends`, is still named
mkdir -p "$TMP/wi/ci"
sed '/^newjob:/d' "$TMP/w-bad.yml" | sed '1a include:\n  - local: /ci/jobs.yml' >"$TMP/wi/.gitlab-ci.yml"
printf '.base:\n  stage: lint\n  needs: []\n  rules: [{if: '"'"'$CI_PIPELINE_SOURCE == "merge_request_event"'"'"'}]\nincjob:\n  extends: .base\n  script: [true]\n' >"$TMP/wi/ci/jobs.yml"
bad="$(python3 "$TMP/wiring.py" "$TMP/wi/.gitlab-ci.yml" 2>&1)"
chk "CI wiring: an unwired job in an included file, via extends, is named" glob "$bad" "*job incjob can run in a promotion pipeline*"

# ---------------------------------------------------- CI wiring, main leg (#1581)
# release_readiness:main runs in preview's push pipeline; release_readiness no
# longer runs on a preview -> main merge request. Rules are evaluated against
# pipeline scenarios (only `if` is read; `when: never` and unresolved
# !reference rules never match; a job with no rules matches every scenario).
cat >"$TMP/wiring-main.py" <<'PY'
import sys, re, yaml
class L(yaml.SafeLoader): pass
L.add_constructor("!reference", lambda ld, n: {"!reference": ld.construct_sequence(n)})
doc = yaml.load(open(sys.argv[1]), Loader=L)
def ref(v):
    while isinstance(v, dict) and "!reference" in v:
        a, b = v["!reference"]; v = (doc.get(a) or {}).get(b)
    return v
def rules_of(j):
    out = []
    for r in j.get("rules") or []:
        r = ref(r)
        if isinstance(r, list): out += [ref(x) for x in r]
        elif r is not None: out.append(r)
    return out
MR = "merge_request_event"
def mr(s, t): return {"CI_PIPELINE_SOURCE": MR, "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": s, "CI_MERGE_REQUEST_TARGET_BRANCH_NAME": t, "CI_COMMIT_BRANCH": None}
SC = {
  "push:preview": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "preview"},
  "push:dev": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "dev"},
  "push:main": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "main"},
  "push:feature": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "feature/x"},
  "tag:v1.2.3": {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_TAG": "v1.2.3"},
  "web:preview": {"CI_PIPELINE_SOURCE": "web", "CI_COMMIT_BRANCH": "preview"},
  "schedule:preview": {"CI_PIPELINE_SOURCE": "schedule", "CI_COMMIT_BRANCH": "preview"},
  "mr:dev->preview": mr("dev", "preview"),
  "mr:preview->main": mr("preview", "main"),
  "mr:feature->dev": mr("feature/x", "dev"),
}
def ev(cond, V):
    if "=~" in cond: raise ValueError("unsupported =~ in: " + cond)
    e = re.sub(r"\$([A-Z0-9_]+)", lambda m: "V.get('%s')" % m.group(1), cond)
    e = e.replace("&&", " and ").replace("||", " or ").replace("null", "None")
    return bool(eval(e, {"__builtins__": {}}, {"V": V}))
def matches(j, V):
    if "rules" not in j: return True
    for r in rules_of(j):
        if not isinstance(r, dict) or r.get("when") == "never": continue
        if "if" not in r or ev(r["if"], V): return True
    return False
def hit(j): return ",".join(k for k, V in SC.items() if matches(j, V))
rr = doc.get("release_readiness") or {}
m = doc.get("release_readiness:main")
print("main_exists=%s" % ("yes" if isinstance(m, dict) else "no"))
print("rr_hits=%s" % hit(rr))
if isinstance(m, dict):
    print("main_hits=%s" % hit(m))
    print("main_needs=%s" % ("empty" if m.get("needs") == [] else repr(m.get("needs"))))
    print("main_stage=%s" % m.get("stage"))
    sc = m.get("script") or []
    print("main_script=%s" % " ".join(str(x) for x in sc if isinstance(x, str)))
PY
wm="$(python3 "$TMP/wiring-main.py" "$HERE/../.gitlab-ci.yml" 2>&1)"; wmrc=$?
wmget() { sed -n "s/^$1=//p" <<<"$wm"; }
chk "CI wiring (#1581): the wiring probe runs" eq "$wmrc" 0
[ "$wmrc" != 0 ] && printf '  wiring: %s\n' "$wm"
chk "CI wiring (#1581): job release_readiness:main exists" eq "$(wmget main_exists)" yes
chk "CI wiring (#1581): release_readiness:main matches only a push to preview" eq "$(wmget main_hits)" "push:preview"
chk "CI wiring (#1581): release_readiness:main has needs: []" eq "$(wmget main_needs)" empty
chk "CI wiring (#1581): release_readiness:main is not in stage readiness" test -n "$(wmget main_stage)" -a "$(wmget main_stage)" != readiness
chk "CI wiring (#1581): release_readiness:main script passes --target main" glob "$(wmget main_script)" "*--target main*"
chk "CI wiring (#1581): release_readiness:main script passes --in-source-pipeline" glob "$(wmget main_script)" "*--in-source-pipeline*"
chk "CI wiring (#1581): release_readiness still matches dev -> preview" glob ",$(wmget rr_hits)," "*,mr:dev->preview,*"
chk "CI wiring (#1581): release_readiness no longer matches preview -> main" nglob ",$(wmget rr_hits)," "*,mr:preview->main,*"

# The shared release-record job (#1815): the include is there, and its `ref:` and
# its input `sha` are the same 40-hex commit (ai/agent-infra's release-record
# README asks every consumer to check this): the job fetches the script at
# `sha`, so a `ref:` that moved alone would run a template from one commit and a
# script from another. Plain text, so it needs no YAML library.
cat >"$TMP/rr-pin.py" <<'PY'
import re, sys
text = open(sys.argv[1]).read()
m = re.search(r"^include:\n((?:[ \t]+.*\n|[ \t]*\n|#.*\n)*)", text, re.MULTILINE)
block = m.group(1) if m else ""
entries = re.split(r"^  - ", block, flags=re.MULTILINE)
found = [e for e in entries if re.search(r"^\s*file:\s*scripts/release-record/ci-template\.yml\s*$", e, re.MULTILINE)]
print("count=%d" % len(found))
if found:
    e = found[0]
    ref = re.search(r"^\s*ref:\s*([0-9a-f]{40})\b", e, re.MULTILINE)
    sha = re.search(r"^\s*sha:\s*([0-9a-f]{40})\s*(#.*)?$", e, re.MULTILINE)
    print("ref=%s" % (ref.group(1) if ref else ""))
    print("sha=%s" % (sha.group(1) if sha else ""))
PY
rrp="$(python3 -I "$TMP/rr-pin.py" "${RR_CI_FILE:-$HERE/../.gitlab-ci.yml}" 2>&1)"; rrprc=$?
rrpget() { sed -n "s/^$1=//p" <<<"$rrp"; }
chk "release-record include (#1815): the probe runs" eq "$rrprc" 0
chk "release-record include (#1815): the include is in .gitlab-ci.yml" eq "$(rrpget count)" 1
chk "release-record include (#1815): ref is a 40-hex commit" glob "$(rrpget ref)" "????????????????????????????????????????"
chk "release-record include (#1815): input sha is a 40-hex commit" glob "$(rrpget sha)" "????????????????????????????????????????"
chk "release-record include (#1815): ref and input sha are the same commit" test -n "$(rrpget ref)" -a "$(rrpget ref)" = "$(rrpget sha)"
chk "release-record include (#1815): docs/releasing.md runs the script at the same commit" eq "$(grep -oE '[0-9a-f]{40}:scripts/release-record/release-record.sh' "$HERE/../docs/releasing.md")" "$(rrpget ref):scripts/release-record/release-record.sh"

echo "# $COUNT checks"
exit "$fail"
