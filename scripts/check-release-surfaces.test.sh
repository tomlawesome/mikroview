#!/usr/bin/env bash
# shellcheck disable=SC2154  # rc and out are set by run() in lib/test-lib.sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/check-release-surfaces.sh against a throwaway git
# fixture, one case per way a release surface can drift: a changelog
# heading nobody cut, a dead GitHub Issues link (the tracker is off), a
# relative link with no target, a docs/ page nobody links to, a stale Go
# version claim, and a screenshot that predates the code it shows. Same
# reasoning as assert-ui-built.test.sh: a check nobody has watched fail
# is not a check.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/check-release-surfaces.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

run_surfaces() { # run_surfaces <dir>; sets rc and out
  run sh "$1/scripts/check-release-surfaces.sh"
}

commit() { # commit <dir> <date> <message>
  local d="$1" date="$2" msg="$3"
  git -C "$d" add -A
  GIT_AUTHOR_DATE="$date" GIT_COMMITTER_DATE="$date" \
    git -C "$d" commit -q -m "$msg"
}

# A minimal, entirely-clean fixture: every check should pass against it
# unmodified. Each test case below copies this (git history and all)
# and breaks exactly one thing.
new_fixture_repo() { # new_fixture_repo <dir>: new_repo plus the clean fixture
  local dir="$1"
  new_repo "$dir"
  mkdir -p "$dir/docs/screenshots" "$dir/docs/reviews" "$dir/site" \
    "$dir/frontend/src/components" "$dir/frontend/src/lib" \
    "$dir/.github/workflows" "$dir/scripts"

  cp "$SCRIPT" "$dir/scripts/check-release-surfaces.sh"
  chmod +x "$dir/scripts/check-release-surfaces.sh"

  printf '0.1.0\n' >"$dir/VERSION"
  cat >"$dir/CHANGELOG.md" <<'EOF'
# Changelog

## [0.1.0] - 2026-01-01

Initial release.
EOF
  cat >"$dir/README.md" <<'EOF'
# Example

See [docs/x.md](docs/x.md) for details and
[docs/development.md](docs/development.md) to build it.

![screenshot](docs/screenshots/fall-dark.png)
EOF
  cat >"$dir/SECURITY.md" <<'EOF'
# Security

Report privately, not via a public tracker.
EOF
  cat >"$dir/docs/development.md" <<'EOF'
# Contributing

Requires Go 1.21+.
EOF
  cat >"$dir/go.mod" <<'EOF'
module example.com/x

go 1.21.0
EOF
  cat >"$dir/site/index.html" <<'EOF'
<!doctype html><title>x</title>
EOF
  cat >"$dir/docs/x.md" <<'EOF'
# X

Details.
EOF
  printf 'png-v1\n' >"$dir/docs/screenshots/fall-dark.png"
  cat >"$dir/.github/workflows/pages.yml" <<'EOF'
name: pages
on: push
EOF
  # fall-dark.png's mapped sources (check-release-surfaces.sh's own
  # screenshot_sources()) -- both must exist and predate the screenshot
  # in the fixture's history, or the "all-good fixture passes" baseline
  # itself would fail check 6.
  printf 'export const Fall = 1;\n' >"$dir/frontend/src/components/Fall.svelte"
  printf 'export const FallRig = 1;\n' >"$dir/frontend/src/components/FallRig.svelte"
  printf 'export const fall = 1;\n' >"$dir/frontend/src/lib/fall.svelte.ts"
  cat >"$dir/docs/reviews/2026-01-01-v0.1.0.md" <<'EOF'
# Pre-release review: v0.1.0

No findings.
EOF
  cat >"$dir/install.sh" <<'EOF'
#!/bin/sh
set -- run -d --name mikroview --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 \
  -p 6514:6514 -p 443:8080 \
  -v mikroview-data:/var/lib/mikroview -v mikroview-etc:/etc/mikroview:ro \
  ghcr.io/tomlawesome/mikroview:latest
EOF
  mkdir -p "$dir/deploy"
  cat >"$dir/deploy/docker-compose.yml" <<'EOF'
services:
  mikroview:
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    pids_limit: 128
    read_only: true
    volumes:
      - ./mikroview:/etc/mikroview:ro
EOF

  commit "$dir" "2026-01-01T00:00:00" "initial"
}

good="$TMP/good"
new_fixture_repo "$good"

# --- an all-good fixture passes ------------------------------------------
run_surfaces "$good"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an all-good fixture passes (rc=$rc)"

# --- check 1: changelog heading ------------------------------------------
#
# Checks 1-7 and 9 below: reported, not blocking, since 2026-12-18 (owner: a release is blocked only by
# harm that cannot be undone once shipped; docs drift is fixed in the next one).
# Detection is unchanged -- only the verdict moved from FAIL to DRIFT.
# Only the pending-disclosure marker (check 7) and install/compose hardening
# parity (check 8) still block; those assertions are unchanged.
c1="$TMP/case1-changelog"
cp -r "$good" "$c1"
cat >"$c1/CHANGELOG.md" <<'EOF'
# Changelog

## [9.9.9] - 2026-01-01

Wrong version heading.
EOF
run_surfaces "$c1"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a changelog with no heading for VERSION is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: CHANGELOG.md has no '## [0.1.0] - ' heading"*) echo true;; *) echo false;; esac)" \
  "and names the missing heading"

# --- check 2: dead tracker ------------------------------------------------
c2="$TMP/case2-tracker"
cp -r "$good" "$c2"
printf '\nSee https://github.com/tomlawesome/mikroview/issues/5 for background.\n' >>"$c2/README.md"
run_surfaces "$c2"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a dead GitHub Issues link is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: README.md:"*"dead GitHub Issues link"*) echo true;; *) echo false;; esac)" \
  "and names the file and line"

# --- check 3: relative links resolve --------------------------------------
c3="$TMP/case3-link"
cp -r "$good" "$c3"
printf '\nSee [missing](docs/missing.md) for more.\n' >>"$c3/README.md"
run_surfaces "$c3"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a broken relative link is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: README.md:"*"docs/missing.md"*) echo true;; *) echo false;; esac)" \
  "and names the missing target"

# --- check 4: docs listed --------------------------------------------------
c4="$TMP/case4-docs"
cp -r "$good" "$c4"
cat >"$c4/docs/orphan.md" <<'EOF'
# Orphan

Not linked from anywhere.
EOF
run_surfaces "$c4"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an unreferenced docs page is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/orphan.md -- not referenced"*) echo true;; *) echo false;; esac)" \
  "and names the orphaned doc"

# --- check 5: Go version ----------------------------------------------------
c5="$TMP/case5-go"
cp -r "$good" "$c5"
cat >"$c5/docs/development.md" <<'EOF'
# Contributing

Requires Go 1.20+.
EOF
run_surfaces "$c5"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a stale Go version claim is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/development.md says Go 1.20+ but go.mod requires 1.21"*) echo true;; *) echo false;; esac)" \
  "and names both versions"

# --- check 6: screenshots checked against their own mapped source files ---
#
# new_fixture_repo()'s install.sh/deploy/docker-compose.yml used to be missing
# the ":ro" suffix on the /etc/mikroview volume line, which failed check
# 8's hardening-parity pairing and made the script's overall rc always 1
# for every fixture derived from new_fixture_repo() -- fixed (#1295). The
# "passes" cases below now assert the whole-script rc again, alongside
# the section's own ok:/FAIL: lines.
shots="$TMP/screens"
new_fixture_repo "$shots"

# the all-good fixture's own screenshot passes against its mapped sources
run_surfaces "$shots"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an unmodified fixture's screenshot check passes (rc=$rc)"
check_true "$(case "$out" in *"ok: screenshot fresh: docs/screenshots/fall-dark.png"*) echo true;; *) echo false;; esac)" \
  "a screenshot fresh against its mapped sources passes"
check_true "$(case "$out" in *"FAIL:"*"fall-dark.png"*) echo false;; *) echo true;; esac)" \
  "and no FAIL line names it"

# one of the two mapped sources changes after the screenshot -> DRIFT,
# naming that source specifically (not just "something in frontend/src").
# DRIFT rather than FAIL since 2026-12-18 (owner: "why would screenshots block
# a release?"): the staleness is still detected and still named, it just does
# not stop a release. The naming matters as much as before -- a reader has to
# know which image to recapture -- so that part is asserted unchanged.
printf 'export const Fall = 2;\n' >"$shots/frontend/src/components/Fall.svelte"
commit "$shots" "2026-01-02T00:00:00" "change Fall.svelte"
run_surfaces "$shots"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/fall-dark.png -- frontend/src/components/Fall.svelte changed at"*) echo true;; *) echo false;; esac)" \
  "a screenshot whose mapped source moved after capture is reported, naming the specific source file"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "and a stale screenshot alone does not fail the check (rc=$rc)"
check_true "$(case "$out" in *"-- reported, not blocking"*) echo true;; *) echo false;; esac)" \
  "and the summary says the drift is reported rather than blocking"

# #1716: the drawing lives in FallRig.svelte, so changing only that file
# after the capture is reported as drift, naming it, as Fall.svelte is.
c6r="$TMP/case6r-fallrig"
cp -r "$good" "$c6r"
printf 'export const FallRig = 2;\n' >"$c6r/frontend/src/components/FallRig.svelte"
commit "$c6r" "2026-01-02T00:00:00" "change FallRig.svelte"
run_surfaces "$c6r"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/fall-dark.png -- frontend/src/components/FallRig.svelte changed at"*) echo true;; *) echo false;; esac)" \
  "a change to only FallRig.svelte is reported as drift for fall-dark.png, naming that file"

# an unrelated component changing does NOT flag this screenshot (the old
# blanket frontend/src diff would have) -- based on $good, not $shots,
# so it does not inherit the staleness just introduced above
c6b="$TMP/case6b-unrelated"
cp -r "$good" "$c6b"
mkdir -p "$c6b/frontend/src/components"
printf 'export const Other = 1;\n' >"$c6b/frontend/src/components/Other.svelte"
commit "$c6b" "2026-01-02T12:00:00" "add unrelated component"
run_surfaces "$c6b"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an unrelated component change still passes overall (rc=$rc)"
check_true "$(case "$out" in *"FAIL:"*"fall-dark.png"*) echo false;; *) echo true;; esac)" \
  "a change to an unmapped component does not flag fall-dark.png"

# recapturing the screenshot after its source moved clears it -> pass
printf 'png-v2\n' >"$shots/docs/screenshots/fall-dark.png"
commit "$shots" "2026-01-03T00:00:00" "recapture screenshot"
run_surfaces "$shots"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a recaptured screenshot's fixture passes overall (rc=$rc)"
check_true "$(case "$out" in *"ok: screenshot fresh: docs/screenshots/fall-dark.png"*) echo true;; *) echo false;; esac)" \
  "a recaptured screenshot passes"
check_true "$(case "$out" in *"FAIL:"*"fall-dark.png"*) echo false;; *) echo true;; esac)" \
  "and no FAIL line names it"

# a recapture that comes out pixel-identical (#1317): the source moved
# somewhere the crop does not show, so git has nothing to commit and the
# image's own commit cannot move. A sibling .checked file records that
# the recapture was run, and clears the failure.
c6d="$TMP/case6d-identical-recapture"
cp -r "$good" "$c6d"
printf 'changed\n' >>"$c6d/frontend/src/components/Fall.svelte"
commit "$c6d" "2026-01-03T00:00:00" "move the component the crop does not show"
run_surfaces "$c6d"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "before the record, the identical recapture is still reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/fall-dark.png"*) echo true;; *) echo false;; esac)" \
  "and a DRIFT line names the image to recapture"
printf 'recaptured at this commit, output identical\n' >"$c6d/docs/screenshots/fall-dark.png.checked"
commit "$c6d" "2026-01-04T00:00:00" "record the identical recapture"
run_surfaces "$c6d"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a recorded identical recapture passes overall (rc=$rc)"
check_true "$(case "$out" in *"ok: screenshot fresh: docs/screenshots/fall-dark.png"*) echo true;; *) echo false;; esac)" \
  "and the screenshot reads as fresh"

# the record does not silence later drift: the source moving again after
# it is reported exactly as an unrecaptured screenshot is
printf 'changed again\n' >>"$c6d/frontend/src/components/Fall.svelte"
commit "$c6d" "2026-01-05T00:00:00" "move the component again"
run_surfaces "$c6d"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "drift after the record is reported again, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/fall-dark.png"*) echo true;; *) echo false;; esac)" \
  "and a DRIFT line names the image again"

# a screenshot with no entry in screenshot_sources() fails loudly, naming
# itself, rather than silently passing or guessing
c6c="$TMP/case6c-unmapped"
cp -r "$shots" "$c6c"
printf '\n![other](docs/screenshots/unmapped.png)\n' >>"$c6c/README.md"
printf 'png\n' >"$c6c/docs/screenshots/unmapped.png"
commit "$c6c" "2026-01-04T00:00:00" "add an unmapped screenshot"
run_surfaces "$c6c"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a screenshot with no screenshot_sources() entry is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/unmapped.png -- no entry in check-release-surfaces.sh's screenshot_sources()"*) echo true;; *) echo false;; esac)" \
  "and names it as unmapped rather than guessing"

# a screenshot referenced but never committed fails as untracked
c6d="$TMP/case6d-untracked"
cp -r "$shots" "$c6d"
printf '\n![other](docs/screenshots/stream-dark.png)\n' >>"$c6d/README.md"
# deliberately not committed -- README references it, nothing ever added it
run_surfaces "$c6d"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a screenshot referenced but never committed is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/stream-dark.png -- untracked (never committed)"*) echo true;; *) echo false;; esac)" \
  "and names it as untracked"

# a screenshot used only by site/index.html (as img/<name>.png, which
# the Pages job copies from docs/screenshots/) is checked too (#1456:
# stream-dark.png was named by neither README.md nor docs/*.md, so its
# staleness was never looked at)
c6e="$TMP/case6e-site-only"
cp -r "$shots" "$c6e"
printf '<!doctype html><title>x</title>\n<img src="img/stream-dark.png" alt="s" />\n' >"$c6e/site/index.html"
printf 'png-s1\n' >"$c6e/docs/screenshots/stream-dark.png"
for f in components/EventRow.svelte components/LiveTable.svelte components/FilterBar.svelte lib/columns.svelte.ts lib/tokenBar.ts; do
  printf 'export const v = 1;\n' >"$c6e/frontend/src/$f"
done
commit "$c6e" "2026-01-05T00:00:00" "add the site-only screenshot and its sources"
run_surfaces "$c6e"
check_true "$(case "$out" in *"ok: screenshot fresh: docs/screenshots/stream-dark.png"*) echo true;; *) echo false;; esac)" \
  "a site-only screenshot fresh against its sources is checked and passes"
printf 'export const v = 2;\n' >"$c6e/frontend/src/components/EventRow.svelte"
commit "$c6e" "2026-01-06T00:00:00" "move a component the site screenshot shows"
run_surfaces "$c6e"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a site-only screenshot whose source moved after capture is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/screenshots/stream-dark.png -- frontend/src/components/EventRow.svelte changed at"*) echo true;; *) echo false;; esac)" \
  "and names the site-only screenshot and the moved source"

# --- check 7: review records -----------------------------------------------

# no record for VERSION -> FAIL, names the missing version
c7a="$TMP/case7a-missing-review"
cp -r "$good" "$c7a"
rm "$c7a/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7a"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a missing review record for VERSION is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/reviews has no record for v0.1.0 (docs/quality-strategy.md: every release gets one)"*) echo true;; *) echo false;; esac)" \
  "and names the missing version"

# an older record still carrying the pending-disclosure marker -> FAIL, names the file
c7b="$TMP/case7b-pending-older"
cp -r "$good" "$c7b"
printf '0.2.0\n' >"$c7b/VERSION"
printf '\n<!-- pending-disclosure: #1 #2 -->\n' >>"$c7b/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7b"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "an older review record with a pending-disclosure marker fails (rc=$rc)"
check_true "$(case "$out" in *"FAIL: docs/reviews/2026-01-01-v0.1.0.md -- still carries a pending-disclosure marker"*) echo true;; *) echo false;; esac)" \
  "and names the file"

# the current version's own record may still carry the marker -> passes
c7c="$TMP/case7c-pending-current"
cp -r "$good" "$c7c"
printf '\n<!-- pending-disclosure: #3 -->\n' >>"$c7c/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7c"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "the current version's own pending-disclosure marker does not fail (rc=$rc)"

# --- #1570: pending-disclosure `allowed-for: vX` passes for that release only

# cut_release <dir> <version>: VERSION, a dated changelog heading and a
# review record for <version>, so only the markers decide the result.
cut_release() {
  printf '%s\n' "$2" >"$1/VERSION"
  printf '# Changelog\n\n## [%s] - 2026-02-01\n\nFixes.\n\n## [0.1.0] - 2026-01-01\n\nInitial release.\n' "$2" >"$1/CHANGELOG.md"
  printf '# Review v%s\n' "$2" >"$1/docs/reviews/2026-02-01-v$2.md"
}

# older record, marker allowed for the version being cut -> passes, ok line names file and version
c7d="$TMP/case7d-allowed-for-current"
cp -r "$good" "$c7d"
cut_release "$c7d" 0.2.0
printf '\n<!-- pending-disclosure: #1 allowed-for: v0.2.0 -->\n' >>"$c7d/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7d"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an older record's marker allowed-for the version being cut passes (rc=$rc)"
check_true "$(printf '%s\n' "$out" | grep 'ok:' | grep -F 'docs/reviews/2026-01-01-v0.1.0.md' | grep -F 'v0.2.0' >/dev/null && echo true || echo false)" \
  "and an ok line names the file and the version it was allowed for"

# same marker, a different version being cut -> fails, names the file
c7e="$TMP/case7e-allowed-for-other"
cp -r "$good" "$c7e"
cut_release "$c7e" 0.3.0
printf '\n<!-- pending-disclosure: #1 allowed-for: v0.2.0 -->\n' >>"$c7e/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7e"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "a marker allowed-for another version fails (rc=$rc)"
check_true "$(case "$out" in *"FAIL: docs/reviews/2026-01-01-v0.1.0.md"*) echo true;; *) echo false;; esac)" \
  "and names the file"

# two markers, one allowed for this release and one without allowed-for -> fails
c7f="$TMP/case7f-allowed-and-bare"
cp -r "$good" "$c7f"
cut_release "$c7f" 0.2.0
printf '\n<!-- pending-disclosure: #1 allowed-for: v0.2.0 -->\n<!-- pending-disclosure: #2 -->\n' >>"$c7f/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7f"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "one allowed marker plus one bare marker fails (rc=$rc)"
check_true "$(case "$out" in *"FAIL: docs/reviews/2026-01-01-v0.1.0.md"*) echo true;; *) echo false;; esac)" \
  "and names the file"

# two markers, one allowed for this release and one for another version -> fails
c7g="$TMP/case7g-allowed-and-other"
cp -r "$good" "$c7g"
cut_release "$c7g" 0.2.0
printf '\n<!-- pending-disclosure: #1 allowed-for: v0.2.0 -->\n<!-- pending-disclosure: #2 allowed-for: v0.9.0 -->\n' >>"$c7g/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7g"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "one allowed marker plus one for another version fails (rc=$rc)"

# two markers both allowed for this release -> passes
c7h="$TMP/case7h-two-allowed"
cp -r "$good" "$c7h"
cut_release "$c7h" 0.2.0
printf '\n<!-- pending-disclosure: #1 allowed-for: v0.2.0 -->\n<!-- pending-disclosure: #2 allowed-for: v0.2.0 -->\n' >>"$c7h/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7h"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "two markers both allowed-for the version being cut pass (rc=$rc)"

# D-F1: a marker on the last line with no trailing newline still fails
c7i="$TMP/case7i-unterminated-marker"
cp -r "$good" "$c7i"
cut_release "$c7i" 0.2.0
printf '\n<!-- pending-disclosure: #1 -->' >>"$c7i/docs/reviews/2026-01-01-v0.1.0.md"
run_surfaces "$c7i"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "an older record whose last line is an unterminated pending-disclosure marker fails (rc=$rc)"
check_true "$(case "$out" in *"FAIL: docs/reviews/2026-01-01-v0.1.0.md -- still carries a pending-disclosure marker"*) echo true;; *) echo false;; esac)" \
  "and names the file"

# D-F1 control: an older record with no marker at all passes
c7j="$TMP/case7j-no-marker-older"
cp -r "$good" "$c7j"
cut_release "$c7j" 0.2.0
run_surfaces "$c7j"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an older record with no pending-disclosure marker passes (rc=$rc)"

# --- check 8: install/compose hardening parity ------------------------------

# removing a flag from install.sh's docker run fails, names the drift
c8a="$TMP/case8a-install-drift"
cp -r "$good" "$c8a"
sed 's/--read-only //' "$c8a/install.sh" >"$c8a/install.sh.new" && mv "$c8a/install.sh.new" "$c8a/install.sh"
run_surfaces "$c8a"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "install.sh missing --read-only fails hardening parity (rc=$rc)"
check_true "$(case "$out" in *"FAIL: hardening drift"*"--read-only"*) echo true;; *) echo false;; esac)" \
  "and names the drifted flag"

# removing the matching line from deploy/docker-compose.yml fails too
c8b="$TMP/case8b-compose-drift"
cp -r "$good" "$c8b"
grep -v 'pids_limit: 128' "$c8b/deploy/docker-compose.yml" >"$c8b/deploy/docker-compose.yml.new" && mv "$c8b/deploy/docker-compose.yml.new" "$c8b/deploy/docker-compose.yml"
run_surfaces "$c8b"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "deploy/docker-compose.yml missing pids_limit fails hardening parity (rc=$rc)"
check_true "$(case "$out" in *"FAIL: hardening drift"*"pids_limit: 128"*) echo true;; *) echo false;; esac)" \
  "and names the drifted line"

# neither file present (a repo mid-migration, or another project's fixture): skip, not a failure
c8c="$TMP/case8c-no-install-files"
cp -r "$good" "$c8c"
rm -f "$c8c/install.sh"
rm -rf "$c8c/deploy"
run_surfaces "$c8c"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "no install.sh/docker-compose.yml present passes (rc=$rc)"
check_true "$(case "$out" in *"skip: install/compose hardening parity"*) echo true;; *) echo false;; esac)" \
  "and says so"

# --- check 9: shot markers realized -----------------------------------------

# a <!-- shot: --> marker with no image in its place fails, naming the
# file, the line, and the marker's own text
c9a="$TMP/case9a-shot-marker"
cp -r "$good" "$c9a"
printf '\n<!-- shot: the widget in its collapsed state -->\n' >>"$c9a/docs/x.md"
commit "$c9a" "2026-01-02T00:00:00" "add an unrealized shot marker"
run_surfaces "$c9a"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "an unrealized shot marker is reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"DRIFT: docs/x.md:"*"shot marker 'the widget in its collapsed state' has no screenshot yet"*) echo true;; *) echo false;; esac)" \
  "and names the file, the line, and the marker's own text"

# a fixture with no shot markers at all passes that check specifically
run_surfaces "$good"
check_true "$(case "$out" in *"ok: no unrealized shot markers"*) echo true;; *) echo false;; esac)" \
  "a fixture with no shot markers passes"

# two markers sharing one line are reported as two failures, each with
# its own marker text -- not one garbled failure spanning both (#1345
# S6S-F2)
c9b="$TMP/case9b-two-shot-markers-one-line"
cp -r "$good" "$c9b"
printf '\n<!-- shot: the widget collapsed --><!-- shot: the widget expanded -->\n' >>"$c9b/docs/x.md"
commit "$c9b" "2026-01-02T00:00:00" "add two unrealized shot markers on one line"
run_surfaces "$c9b"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "two shot markers on one line are reported, not blocking (rc=$rc)"
check_true "$(case "$out" in *"shot marker 'the widget collapsed' has no screenshot yet"*) echo true;; *) echo false;; esac)" \
  "and names the first marker's own text"
check_true "$(case "$out" in *"shot marker 'the widget expanded' has no screenshot yet"*) echo true;; *) echo false;; esac)" \
  "and the second marker's own text, not garbled together with the first"

# --- check 10 is retired (#1482) ------------------------------------------
# The release smoke test lived in .github/workflows/docker.yml, now deleted.
# The fixture has no docker.yml and the script must neither mention the
# retired check nor skip it by name.
run_surfaces "$good"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "a fixture with no docker.yml passes (rc=$rc)"
check_true "$(case "$out" in *"docker.yml"*|*"release smoke test"*) echo false;; *) echo true;; esac)" \
  "and the output never mentions docker.yml or the release smoke test"

echo
if [ "$fails" -ne 0 ]; then
  echo "check-release-surfaces.test.sh: $fails check(s) failed"
  exit 1
fi
echo "check-release-surfaces.test.sh: all checks passed"
