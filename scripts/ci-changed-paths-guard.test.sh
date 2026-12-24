#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/ci-changed-paths-guard.py against the real
# .gitlab-ci.yml lists, plus the two diff-base cases that must pass
# without consulting git at all.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"
export CHECK_EQ_NOUN="exit"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/ci-changed-paths-guard.py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
run_stdin() {  # run_stdin <expected-exit> <label> <paths...>
  local want="$1" label="$2"; shift 2
  set +e
  printf '%s\n' "$@" | python3 "$SCRIPT" --stdin >"$TMP/out" 2>"$TMP/err"
  local rc=$?
  set -e
  check_eq "$rc" "$want" "$label"
}

run_stdin 0 "docs-only diff passes" README.md docs/configuration.md docs/screenshots/x.png LICENSE
run_stdin 0 "code diff passes" main.go frontend/src/App.svelte go.mod
run_stdin 0 "empty diff passes"
run_stdin 1 "unlisted path fails" newdir/thing.rs
grep -q 'newdir/thing.rs' "$TMP/err" && echo "ok - failure names the path" || { echo "FAIL - failure names the path"; fail=1; }
grep -q 'code_paths' "$TMP/err" && echo "ok - failure says where to add it" || { echo "FAIL - failure says where to add it"; fail=1; }
run_stdin 1 "doc + unlisted path fails" README.md newdir/thing.rs
run_stdin 0 "THIRD-PARTY-NOTICES.md is listed (as code)" THIRD-PARTY-NOTICES.md
run_stdin 0 "docs mockup is listed (as code)" docs/design/concepts/round-46/index.html
run_stdin 0 "a CHR verification log is listed (as docs)" docs/routeros-verification-logs/7.24.4.log
run_stdin 1 "a log outside that tree still fails" some/other/place.log
run_stdin 0 "cosign.pub is listed (as code)" cosign.pub
# #1775: the chunks live in ci/, a tree of their own. Any file there is code, so
# a note beside them paired with a README edit is not read as documentation.
run_stdin 0 "ci/chunks-jobs.yml is listed (as code)" ci/chunks-jobs.yml
run_stdin 0 "a file of any extension in ci/ is listed (as code)" ci/notes.txt
run_stdin 0 "ci/ paired with a doc edit is still code" README.md ci/notes.txt
# Paired with a README edit it must still be code: reading a signing-key
# change as documentation would skip most of the pipeline (#1309).
run_stdin 0 "cosign.pub paired with a doc edit is still code" README.md cosign.pub

# The lists must come from the CI file: a file without them is exit 2.
printf 'stages: [lint]\n' >"$TMP/no-lists.yml"
set +e
echo main.go | python3 "$SCRIPT" --stdin --ci-file "$TMP/no-lists.yml" >/dev/null 2>"$TMP/err"; rc=$?
set -e
check_eq "$rc" "2" "missing lists is a red job, not a pass"

# `!reference` elsewhere in the file must parse (the batch rules use it); one
# inside a path list is not a string list, so it fails red (exit 2).
printf '.docs_only_paths:\n  - "README.md"\n.code_paths:\n  - "**/*.go"\njob:\n  rules:\n    - !reference [.x, rules]\n' >"$TMP/ref-ok.yml"
set +e
echo main.go | python3 "$SCRIPT" --stdin --ci-file "$TMP/ref-ok.yml" >/dev/null 2>"$TMP/err"; rc=$?
set -e
check_eq "$rc" "0" "a !reference outside the path lists parses"
printf '.docs_only_paths:\n  - "README.md"\n.code_paths:\n  - !reference [.x, paths]\n' >"$TMP/ref-bad.yml"
set +e
echo main.go | python3 "$SCRIPT" --stdin --ci-file "$TMP/ref-bad.yml" >/dev/null 2>"$TMP/err"; rc=$?
set -e
check_eq "$rc" "2" "a !reference inside a path list fails red"

# Diff-base cases that pass by design (GitLab's changes: runs everything there).
set +e
CI_PIPELINE_SOURCE=push CI_COMMIT_BEFORE_SHA=0000000000000000000000000000000000000000 \
  python3 "$SCRIPT" --git >"$TMP/out" 2>&1; rc=$?
set -e
check_eq "$rc" "0" "all-zeros before SHA passes"
grep -q 'nothing to guard' "$TMP/out" && echo "ok - all-zeros prints its note" || { echo "FAIL - all-zeros note"; fail=1; }
set +e
CI_PIPELINE_SOURCE=merge_request_event CI_MERGE_REQUEST_DIFF_BASE_SHA=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef \
  python3 "$SCRIPT" --git >"$TMP/out" 2>&1; rc=$?
set -e
check_eq "$rc" "0" "unreachable base passes"
grep -q 'not in this clone' "$TMP/out" && echo "ok - unreachable prints its note" || { echo "FAIL - unreachable note"; fail=1; }

# The glob matcher agrees with the table scripts/ci-reuse-inputs.test.js reads.
python3 - "$HERE" <<'PY' >"$TMP/glob.out" 2>&1 && rc=0 || rc=$?
import importlib.util, json, os, sys
here = sys.argv[1]
spec = importlib.util.spec_from_file_location("guard", os.path.join(here, "ci-changed-paths-guard.py"))
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
rows = json.load(open(os.path.join(here, "glob-cases.json")))["cases"]
bad = [r for r in rows if bool(guard.glob_re(r["glob"]).match(r["path"])) != r["match"]]
for r in bad:
    print("glob_re disagrees: %r vs %r expected %s" % (r["glob"], r["path"], r["match"]))
sys.exit(1 if bad or not rows else 0)
PY
check_eq "$rc" "0" "glob_re agrees with scripts/glob-cases.json"
[ "$rc" = 0 ] || cat "$TMP/glob.out"

exit "$fail"
