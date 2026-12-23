#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1765 (spec 1763 section 12 ruling 5a): the theme pack's tests of *mikroview with the pack in it*. They import the
# pack's inner files and the app's own (../../lib, ../ThemeHost, ../loader), which no package door gives, so they are
# not shipped in @glass/mikroview and are not copied into this repository either. They stay in ai/glass, and this
# script runs them here, from the skin's source at the tag of the version this tree has locked -- the standard shape
# for an integration suite: run the provider's own tests, at the released tag, against the consumer.
#
#   scripts/skin-app-tests.sh
#
# It fetches ai/glass at `mikroview-v<locked version>`, copies `skins/mikroview/src/glass/` to
# `frontend/src/themes/pack-source/` (a copy, not a link, so `../../lib` resolves as written; the path is git-ignored and the
# no-theme-names guard reads tracked files only), and runs the files the skin's `tests/app-tests.txt` lists. Every
# section of that list is run except section 3, whose tests need @testing-library/svelte as a skin dependency and are
# left off pending the owner's decision -- the sections run and the section skipped are both printed, so a reader sees
# what was not run rather than having to infer it. MV_PACK_SOURCE points vitest's theme-pack door
# (frontend/themePacks.ts) at that folder, so the run has one copy of the pack rather than the source and the installed
# package side by side. A listed file that is missing, or a run whose file count differs from the list's, fails. The
# copy is removed afterwards, pass or fail.
#
# MV_SKIN_REF=<full commit id> takes the source at that commit instead of the locked version's tag: scripts/pack-check.sh,
# where an unreleased pack replaced the locked one (ai/glass#23).
#
# Credentials: in CI the job token (JOB-TOKEN header); locally the `gl` wrapper's own GitLab credential. Neither ever
# reaches a file, a URL or this script's arguments. No read access to ai/glass, or no tag for the locked version,
# fails loudly -- read access for mikroview's pipeline is a project setting, not something a job can arrange.
#
# Known and deliberately not addressed here: the tag is a tag, not a commit, so what it points at can be moved on the
# skin's side; and nothing compares the source fetched here against the tarball of @glass/mikroview that this tree
# actually installed. A run can therefore test source that is not the code the app runs. Recorded, not fixed.
set -euo pipefail

SKIN='@glass/mikroview'
SKIN_PROJECT=${MV_SKIN_PROJECT:-102}           # ai/glass
SKIN_SRC=skins/mikroview/src                   # the skin's sources, the pack's folder among them
SKIN_LIST=skins/mikroview/tests/app-tests.txt  # its list of tests left out of its own run

repo=$(git rev-parse --show-toplevel)
cd "$repo"

version=$(node -e 'const p=require("./frontend/package.json");const v=p.optionalDependencies&&p.optionalDependencies["@glass/mikroview"];if(!v){console.error("frontend/package.json does not list @glass/mikroview");process.exit(1)}process.stdout.write(v)')
tag="mikroview-v$version"
if [ -n "${MV_SKIN_REF+set}" ]; then
  # Set but empty is a caller that lost its commit; running the released tag for it would test the wrong pack.
  [[ "$MV_SKIN_REF" =~ ^[0-9a-f]{40}$ ]] || { echo "skin-app-tests: MV_SKIN_REF must be a full commit id" >&2; exit 1; }
  tag=$MV_SKIN_REF
  what="the packed commit $tag"
else
  what="the tag for the locked $SKIN $version"
fi
dest="$repo/frontend/src/themes/pack-source"
work=$(mktemp -d "${TMPDIR:-/tmp}/skin-app-tests.XXXXXX")
cleanup() {
  rm -rf "$work" "$dest"
  rm -f "$repo/frontend/.skin-app-tests.config.ts"
}
trap cleanup EXIT

# Limits on what one read may cost. The archive of the pack's sources is a few hundred KB and the list a few KB, so
# both bounds are far above anything legitimate and far below anything that could hang the job or fill the runner's
# disk. curl takes them as flags; `gl api` takes neither, so it runs under `timeout` and its output is measured by
# bounded() after it is written -- which also covers curl, whose --max-filesize only acts on a declared length.
FETCH_TIMEOUT=120
FETCH_MAX_BYTES=$((50 * 1024 * 1024))

# One read of ai/glass, by whichever credential this run has. $1 is the API path under the project.
fetch() {
  if [ -n "${CI_JOB_TOKEN:-}" ]; then
    # The token goes to curl on stdin as a config line, so it is never in argv or the process list.
    printf 'header = "JOB-TOKEN: %s"\n' "$CI_JOB_TOKEN" |
      curl -fsS --max-time "$FETCH_TIMEOUT" --max-filesize "$FETCH_MAX_BYTES" --config - \
        "${CI_API_V4_URL:?CI_API_V4_URL is unset}/projects/$SKIN_PROJECT/$1"
  else
    timeout "$FETCH_TIMEOUT" gl api "projects/$SKIN_PROJECT/$1"
  fi
}

# bounded <file> <label>: refuse what came back if it is over the size limit.
bounded() {
  local size
  size=$(wc -c < "$1")
  if [ "$size" -gt "$FETCH_MAX_BYTES" ]; then
    echo "skin-app-tests: $2 is $size bytes, over the $FETCH_MAX_BYTES-byte limit for one read" >&2
    exit 1
  fi
}

no_access() {
  echo "skin-app-tests: cannot read the skin's repository (project $SKIN_PROJECT) at $tag ($1)." >&2
  echo "  Either $what does not exist, or this run may not read that repository." >&2
  echo "  Read access for mikroview's pipeline is a project setting (spec 1763 section 12 ruling 5a); no job can" >&2
  echo "  grant it to itself." >&2
  exit 1
}

echo "==> fetching $SKIN_SRC from the skin's repository at $tag"
fetch "repository/archive.tar.gz?sha=$tag&path=$SKIN_SRC" > "$work/src.tgz" || no_access "the source archive"
[ -s "$work/src.tgz" ] || no_access "the source archive came back empty"
bounded "$work/src.tgz" "the source archive"
fetch "repository/files/$(printf '%s' "$SKIN_LIST" | sed 's#/#%2F#g')/raw?ref=$tag" > "$work/app-tests.txt" || no_access "tests/app-tests.txt"
[ -s "$work/app-tests.txt" ] || no_access "tests/app-tests.txt came back empty"
bounded "$work/app-tests.txt" "tests/app-tests.txt"
# Both reads are done: the token is not needed again, and the tests below run code from the pack under test.
unset CI_JOB_TOKEN

mkdir -p "$work/src"
tar -xzf "$work/src.tgz" -C "$work/src"
# The pack's own folder inside those sources: the one holding its descriptor (pack.ts). Found by shape, not by name.
descriptor=$(find "$work/src" -type f -name 'pack.ts' -print -quit)
from=${descriptor%/*}
[ -n "$descriptor" ] || no_access "the archive holds no pack descriptor under $SKIN_SRC"
rm -rf "$dest"
mkdir -p "$(dirname "$dest")"
cp -r "$from" "$dest"

# The whole list, section by section: one path a line, relative to the pack's folder, under a `# Section <n>:`
# heading. Every entry is checked against the fetched source; the sections below decide which are run.
#
# Section 3 is the only one left out, and it is left out for a reason outside this repository: its tests need
# @testing-library/svelte, which the skin does not depend on, and whether it may become a skin dev dependency is the
# owner's decision, still open. Sections 2 and 4 are run: section 2's tests import nothing of the app but read its
# files by path or need the host its setup file builds, and section 4's needs @sveltejs/vite-plugin-svelte to compile
# runes -- both of which this repository has and the skin's own run does not, which is exactly why they are listed
# here. They ran nowhere between M4 and this change.
SKIPPED_SECTIONS='3'

mapfile -t entries < <(awk '
  /^#[[:space:]]*[Ss]ection[[:space:]]+[0-9]+/ { match($0, /[0-9]+/); section = substr($0, RSTART, RLENGTH); next }
  /^[A-Za-z]/ { if (section != "") print section "\t" $1 }
' "$work/app-tests.txt")
[ "${#entries[@]}" -gt 0 ] || { echo "skin-app-tests: $SKIN_LIST lists nothing under any section heading" >&2; exit 1; }

skipped_in() { case " $SKIPPED_SECTIONS " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }

missing=()
files=()          # the test files to run, as vitest paths
listed_run=0      # entries in the sections that are run (tests and the kits they use)
sections_run=''
for e in "${entries[@]}"; do
  s=${e%%$'\t'*}
  f=${e#*$'\t'}
  [ -f "$dest/$f" ] || missing+=("section $s: $f")
  if skipped_in "$s"; then
    echo "==> section $s is not run: $f"
    continue
  fi
  case " $sections_run " in *" $s "*) ;; *) sections_run="${sections_run:+$sections_run }$s" ;; esac
  listed_run=$((listed_run + 1))
  case "$f" in *.test.ts) files+=("src/themes/pack-source/$f") ;; esac
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "skin-app-tests: ${#missing[@]} file(s) on $SKIN_LIST are not in the pack's source at $tag:" >&2
  printf '  %s\n' "${missing[@]}" >&2
  exit 1
fi
[ "${#files[@]}" -gt 0 ] || { echo "skin-app-tests: no test file to run from sections $sections_run of $SKIN_LIST" >&2; exit 1; }
for s in $SKIPPED_SECTIONS; do
  n=0
  for e in "${entries[@]}"; do
    if [ "${e%%$'\t'*}" = "$s" ]; then n=$((n + 1)); fi
  done
  echo "==> section $s skipped on purpose ($n entr$([ "$n" = 1 ] && echo y || echo ies)): needs @testing-library/svelte as a skin dependency, the owner's decision is open"
done
echo "==> ${#files[@]} test file(s) listed, of $listed_run entries in section(s) $sections_run"

# The pack's tests start as the app does, through the kit the list names (installKit.ts): a vitest setup file, which
# has no command-line flag, so the run gets a config of its own that adds it to the one the suite normally uses.
cat > "$repo/frontend/.skin-app-tests.config.ts" <<'CONFIG'
// #1765: generated by scripts/skin-app-tests.sh; removed when it ends. Git-ignored.
import { mergeConfig } from 'vite'
import base from './vitest.config.ts'

export default mergeConfig(base, { test: { setupFiles: ['src/themes/pack-source/installKit.ts'] } })
CONFIG

echo "==> running the pack's app tests against this tree"
rc=0
(
  cd frontend
  # dot rather than the per-test tree: 55 files of app screens print a great deal.
  # --testTimeout for the same reason the app's own jobs pass it (#1778): the
  # app's vitest.config.ts sets none, so without this the run takes vitest's
  # default of 5,000 ms while `test:frontend` and `test:frontend:no-pack` both
  # take 20,000. That gave the pack's tests a quarter of the time the app's own
  # tests get on the same runner, and every flake recorded against this job has
  # been an exact 5,000 ms timeout in a test that passed on retry, never a real
  # assertion failure. The pack sets no limit of its own: this is the app's
  # default reaching the pack's tests, which is why it is fixed here.
  MV_PACK_SOURCE="$dest" npx vitest run --config .skin-app-tests.config.ts \
    --testTimeout=20000 \
    --reporter=dot --reporter=json --outputFile.json="$work/run.json" "${files[@]}"
) || rc=$?

ran=$(node -e 'const fs=require("fs");const f=process.argv[1];if(!fs.existsSync(f)){console.log(-1);process.exit(0)}const r=JSON.parse(fs.readFileSync(f,"utf8"));console.log(new Set((r.testResults||[]).map((t)=>t.name)).size)' "$work/run.json")
if [ "$ran" != "${#files[@]}" ]; then
  echo "skin-app-tests: ran $ran test file(s), but section(s) $sections_run of $SKIN_LIST name ${#files[@]}" >&2
  exit 1
fi
[ "$rc" -eq 0 ] || { echo "skin-app-tests: the pack's app tests failed (vitest exit $rc)" >&2; exit "$rc"; }
echo "==> ok - ${#files[@]} of the pack's app test files pass against this tree"
