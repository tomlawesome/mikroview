#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/ci-docs-tests-guard.py (#1645): once against the real
# repository and .gitlab-ci.yml, then against small scratch repositories so
# each way the test:go-docs list can rot is shown to turn the job red.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$HERE")"
SCRIPT="$HERE/ci-docs-tests-guard.py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
check() {
  if [ "$1" = "$2" ]; then echo "ok - $3"; else echo "FAIL - $3: expected exit [$2] got [$1]"; fail=1; fi
}

set +e
python3 "$SCRIPT" --root "$ROOT" >"$TMP/out" 2>&1; rc=$?
set -e
check "$rc" "0" "the real test:go-docs job covers every doc-reading Go test"
[ "$rc" = 0 ] || cat "$TMP/out"

# scratch <dir> <packages> <run> <changes-line>: a git repo with a doc-reading
# test in pkg/a, a helper-reading test in pkg/b, and a CI file with the job.
scratch() {
  local d="$1"
  mkdir -p "$d/pkg/a" "$d/pkg/b"
  cat >"$d/pkg/a/a_test.go" <<'G'
package a

func TestReadsDocDirectly(t *testing.T) {
	_, _ = os.ReadFile("../../docs/guide.md")
}

func TestOnlyQuotesDocs(t *testing.T) {
	t.Errorf("see docs/guide.md for more")
	_ = strings.Contains(s, "docs/other.md")
}
G
  cat >"$d/pkg/b/b_test.go" <<'G'
package b

const readme = "../../README.md"

func load(t *testing.T) []byte { b, _ := os.ReadFile(readme); return b }

func TestReadsDocViaHelper(t *testing.T) { _ = load(t) }
G
  cat >"$d/.gitlab-ci.yml" <<Y
test:go-docs:
  variables:
    DOCS_TEST_PACKAGES: "$2"
    DOCS_TEST_RUN: "$3"
  rules:
    - if: \$CI_PIPELINE_SOURCE == "merge_request_event"
      changes:
$4
  script:
    - go test -run "\$DOCS_TEST_RUN" \$DOCS_TEST_PACKAGES
Y
  git -C "$d" init -q
  git -C "$d" add -A
}
run() {  # run <want> <label> <packages> <run> <changes...>
  local want="$1" label="$2" pk="$3" rn="$4"; shift 4
  local d="$TMP/case$RANDOM"
  local ch=""; for c in "$@"; do ch+="        - \"$c\""$'\n'; done
  scratch "$d" "$pk" "$rn" "${ch%$'\n'}"
  set +e
  python3 "$SCRIPT" --root "$d" >"$TMP/out" 2>"$TMP/err"; local rc=$?
  set -e
  check "$rc" "$want" "$label"
  echo "$d" >"$TMP/last"
}

run 0 "complete job passes" "./pkg/a ./pkg/b" '^(TestReadsDocDirectly|TestReadsDocViaHelper)$' "docs/**/*.md" README.md
run 1 "a doc-reading test missing from -run fails" "./pkg/a ./pkg/b" '^(TestReadsDocDirectly)$' "docs/**/*.md" README.md
grep -q 'TestReadsDocViaHelper' "$TMP/err" && echo "ok - the failure names the test" || { echo "FAIL - the failure names the test"; fail=1; }
run 1 "a package missing from the list fails" "./pkg/a" '^(TestReadsDocDirectly|TestReadsDocViaHelper)$' "docs/**/*.md" README.md
run 1 "a renamed test left in -run fails" "./pkg/a ./pkg/b" '^(TestReadsDocDirectly|TestReadsDocViaHelper|TestGone)$' "docs/**/*.md" README.md
run 1 "a doc file no changes: entry matches fails" "./pkg/a ./pkg/b" '^(TestReadsDocDirectly|TestReadsDocViaHelper)$' "docs/**/*.md"
grep -q 'README.md' "$TMP/err" && echo "ok - the failure names the file" || { echo "FAIL - the failure names the file"; fail=1; }
run 1 "a package with no doc reader fails" "./pkg/a ./pkg/b ./pkg/c" '^(TestReadsDocDirectly|TestReadsDocViaHelper)$' "docs/**/*.md" README.md
run 1 "-run in a free-form shape fails" "./pkg/a ./pkg/b" 'TestReads' "docs/**/*.md" README.md

# A test that only quotes a doc path in a message is not a reader.
case_dir="$(cat "$TMP/last")"
python3 - "$SCRIPT" "$case_dir" <<'PY' >"$TMP/q.out" 2>&1 && qrc=0 || qrc=$?
import importlib.util, sys
spec = importlib.util.spec_from_file_location("g", sys.argv[1])
g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)
defs = g.parse(sys.argv[2], g.go_files(sys.argv[2]))["pkg/a"]
hit = g.readers(defs)
sys.exit(0 if "TestOnlyQuotesDocs" not in hit and "TestReadsDocDirectly" in hit else 1)
PY
check "$qrc" "0" "quoting a doc path in a message is not reading it"

exit "$fail"
