#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Scratch-repository cases for scripts/ci/renovate-branch-guard.sh: which
# paths a branch may change (#1408), and what it may change inside the
# manifest and the lockfile (#1619). The rule-by-rule cases for the content
# check alone are in renovate-content-check.test.mjs.
#
# Every refusal differs from an accepted branch in one thing, and names words
# its reason must contain, so an unrelated refusal cannot pass for it: the
# field or section at fault, and the entry or path where there is one.
# Package names, addresses and hashes are made up. Needs node.
# shellcheck disable=SC2016,SC2034  # each case's commands are evaluated later
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
GUARD="$HERE/renovate-branch-guard.sh"
CHECK="$HERE/renovate-content-check.mjs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

# No case may start npm: this one leaves a mark when it is run.
mkdir "$TMP/bin"
printf '#!/bin/sh\necho "npm $*" >>"%s/npm-calls"\n' "$TMP" >"$TMP/bin/npm"
chmod +x "$TMP/bin/npm"
export PATH="$TMP/bin:$PATH"

# edit '<js>': change frontend/package.json (m) and package-lock.json (l).
cat >"$TMP/edit.mjs" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const M = "frontend/package.json";
const L = "frontend/package-lock.json";
const m = JSON.parse(readFileSync(M, "utf8"));
const l = JSON.parse(readFileSync(L, "utf8"));
const p = l.packages;
const sha = (c) => `sha512-${c.repeat(86)}==`;
const tgz = (name, v) => `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${v}.tgz`;
// put: a whole lockfile entry; bump: a new version of one that is there.
const put = (key, v, extra = {}) => {
  p[key] = { version: v, resolved: tgz(key.split("node_modules/").pop(), v), integrity: sha("A"), dev: true, license: "MIT", ...extra };
};
const bump = (key, v) => {
  p[key].version = v;
  if (p[key].resolved) p[key].resolved = tgz(key.split("node_modules/").pop(), v);
  p[key].integrity = sha("B");
};
// range: the same value in the manifest and the lockfile's root entry, as npm
// writes it, so the two never disagree by accident; undefined removes it.
const range = (map, name, value) => {
  for (const o of [m, p[""]]) {
    o[map] ??= {};
    if (value === undefined) delete o[map][name];
    else o[map][name] = value;
  }
};
new Function("m", "l", "p", "sha", "tgz", "put", "bump", "range", process.argv[2])(m, l, p, sha, tgz, put, bump, range);
writeFileSync(M, `${JSON.stringify(m, null, 2)}\n`);
writeFileSync(L, `${JSON.stringify(l, null, 2)}\n`);
JS
edit() { node "$TMP/edit.mjs" "$1"; }
# pad <file> <bytes>: blanks at the end, so it is still the same JSON.
pad() { head -c "$(($2 - $(wc -c <"$1")))" /dev/zero | tr '\0' ' ' >>"$1"; }

MAN=frontend/package.json
LOCK=frontend/package-lock.json
cd "$TMP"
git init -q -b dev r && cd r
git config user.name t && git config user.email t@example.invalid
mkdir frontend tools
echo '{"name":"made-up-app","private":true,"version":"0.0.0","scripts":{"build":"true"}}' >"$MAN"
echo '{"name":"made-up-app","version":"0.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"made-up-app","version":"0.0.0"}}}' >"$LOCK"
edit '
  range("devDependencies", "made-up-lib", "^1.2.0");
  range("optionalDependencies", "@glass/made-up-pack", "0.2.0");
  m.overrides = { "made-up-deep": "^2.0.0" };
  put("node_modules/made-up-lib", "1.2.0", { dependencies: { "made-up-deep": "^2.0.0" } });
  put("node_modules/made-up-deep", "2.0.0");
  put("node_modules/made-up-lib/node_modules/@made-up/nested", "3.0.0");
  p["node_modules/@glass/made-up-pack"] = { version: "0.2.0", integrity: sha("A"), optional: true };'
echo n >THIRD-PARTY-NOTICES.md; echo g >tools/gen.mjs
git add . && git commit -qm base
# Two more bases: no overrides at all, and a name in every dependency map.
git checkout -q -b no-overrides dev
edit 'delete m.overrides'
git commit -qam no-overrides
git checkout -q -b all-maps dev
edit 'range("dependencies", "made-up-run", "^1.0.0"); range("peerDependencies", "made-up-peer", "^1.0.0");
  put("node_modules/made-up-run", "1.0.0"); put("node_modules/made-up-peer", "1.0.0");'
git commit -qam all-maps
git checkout -q dev

fail=0
# branch_ <name> <commands>: a branch from $BASE. MODE="<mode> <path>" commits
# that path's bytes, unchanged, under another file mode.
branch_() {
  git checkout -q -f -B "t-$1" "${BASE:-dev}"
  eval "$2"
  git add -A
  if [ -n "${MODE:-}" ]; then
    git update-index --cacheinfo "${MODE% *},$(git rev-parse ":${MODE#* }"),${MODE#* }"
  fi
  git commit -qm "$1" --allow-empty
}
# judge <name> <expected exit> [<words the reason must match>...]; LABEL
# replaces the branch's name in the output.
judge() {
  local name="$1" label="${LABEL:-$1}" want="$2" why="" re
  shift 2
  set +e; out="$(PATH="${GUARD_PATH:-$PATH}" "$BASH" "$GUARD" "${BASE:-dev}" "t-$name" 2>"$TMP/err")"; rc=$?; set -e
  [ "$rc" = "$want" ] || why="want $want got $rc"
  for re in "$@"; do
    grep -Eiq -- "$re" <<<"$out" || why="$why; the reason does not say /$re/"
  done
  if [ -z "$why" ]; then echo "ok - $label"; else echo "FAIL - $label: $why ($out $(cat "$TMP/err"))"; fail=1; fi
}
# case_ <name> <expected exit> <commands run on a branch from dev> [<words>...]
case_() {
  branch_ "$1" "$3"
  judge "$1" "$2" "${@:4}"
}

BUMP='range("devDependencies", "made-up-lib", "^1.3.0"); bump("node_modules/made-up-lib", "1.3.0");'

# Paths and the notices file (#1408); check 16.
case_ bump-only 0 'edit "$BUMP"'
case_ manifest-only 0 'edit "m.overrides[\"made-up-deep\"] = \"^2.1.0\""'
case_ bump-plus-notices 0 'edit "$BUMP"; echo new >THIRD-PARTY-NOTICES.md'
case_ empty-diff 1 ':' 'empty diff'
case_ notices-only 1 'echo new >THIRD-PARTY-NOTICES.md' 'no frontend dependency change'
case_ touches-generator 1 'edit "$BUMP"; echo evil >tools/gen.mjs' 'other than the dependency files: tools/gen.mjs'
case_ touches-vite-config 1 'edit "$BUMP"; echo evil >frontend/vite.config.ts' 'other than the dependency files: frontend/vite.config.ts'
case_ touches-ci 1 'edit "$BUMP"; echo evil >.gitlab-ci.yml' 'other than the dependency files: .gitlab-ci.yml'
case_ notices-symlink 1 'edit "$BUMP"; rm THIRD-PARTY-NOTICES.md; ln -s frontend/package.json THIRD-PARTY-NOTICES.md' 'THIRD-PARTY-NOTICES.md is not a regular file'

# 1 is bump-only above. 2, 3: lockfile maintenance and a grouped update.
MAINTAIN='bump("node_modules/made-up-lib", "1.2.9"); bump("node_modules/made-up-deep", "2.0.9"); bump("node_modules/made-up-lib/node_modules/@made-up/nested", "3.0.9");'
case_ lockfile-maintenance 0 'edit "$MAINTAIN"'
BASE=all-maps case_ grouped-update 0 'edit "$BUMP range(\"dependencies\", \"made-up-run\", \"^1.1.0\"); bump(\"node_modules/made-up-run\", \"1.1.0\");"'

# 4: our own scope never carries an address.
OWN='bump("node_modules/@glass/made-up-pack", "0.2.1");'
case_ own-scope-bump 0 'edit "$OWN"'
case_ own-scope-resolved 1 'edit "$OWN p[\"node_modules/@glass/made-up-pack\"].resolved = tgz(\"@glass/made-up-pack\", \"0.2.1\")"' '@glass/made-up-pack' 'resolved'

# 5: a range is a range. bump-only with another value, in both files.
n=0
for value in https://made-up.example.invalid/x.tgz git+https://made-up.example.invalid/x.git made-up-user/made-up-repo \
  file:../x link:../x npm:other@1.0.0 latest ''; do
  n=$((n + 1))
  case_ "range-$n" 1 'edit "$BUMP range(\"devDependencies\", \"made-up-lib\", \"$value\")"' 'made-up-lib'
done

# 6: the set of direct names is the base's, in each map.
for map in dependencies devDependencies optionalDependencies peerDependencies; do
  case "$map" in
    dependencies) have=made-up-run ;;
    devDependencies) have=made-up-lib ;;
    optionalDependencies) have=@glass/made-up-pack ;;
    peerDependencies) have=made-up-peer ;;
  esac
  BASE=all-maps case_ "add-name-$map" 1 'edit "$BUMP range(\"$map\", \"made-up-new\", \"^1.0.0\"); put(\"node_modules/made-up-new\", \"1.0.0\")"' "$map" 'made-up-new'
  BASE=all-maps case_ "remove-name-$map" 1 'edit "range(\"$map\", \"$have\", undefined)"' "$map" "$have"
done

# 7: manifest-only above raises an override.
case_ override-added 1 'edit "m.overrides[\"made-up-new\"] = \"^2.1.0\""' 'override'
BASE=no-overrides case_ overrides-block-kept-out 0 'edit "$BUMP"'
BASE=no-overrides case_ overrides-block-added 1 'edit "$BUMP m.overrides = { \"made-up-deep\": \"^2.1.0\" }"' 'override'
case_ override-url 1 'edit "m.overrides[\"made-up-deep\"] = \"https://made-up.example.invalid/x.tgz\""' 'override'

# 8: nothing else in the manifest.
case_ manifest-scripts 1 'edit "$BUMP m.scripts.build = \"false\""' 'scripts|field'
case_ manifest-workspaces 1 'edit "$BUMP m.workspaces = [\"made-up\"]"' 'workspaces|field'
case_ manifest-new-field 1 'edit "$BUMP m.madeUpField = 1"' 'madeUpField|field'

# 9, 10: the address is the canonical one for this name and version.
n=0
for url in https://made-up.example.invalid/made-up-lib/-/made-up-lib-1.3.0.tgz \
  http://registry.npmjs.org/made-up-lib/-/made-up-lib-1.3.0.tgz \
  https://registry.npmjs.org/x/made-up-lib/-/made-up-lib-1.3.0.tgz \
  'https://registry.npmjs.org/made-up-lib/-/made-up-lib-1.3.0.tgz?x=1' \
  'https://registry.npmjs.org/made-up-lib/-/made-up-lib-1.3.0.tgz#x' \
  https://registry.npmjs.org/made-up-deep/-/made-up-deep-1.3.0.tgz \
  https://registry.npmjs.org/made-up-lib/-/made-up-lib-1.2.0.tgz; do
  n=$((n + 1))
  case_ "resolved-$n" 1 'edit "$BUMP p[\"node_modules/made-up-lib\"].resolved = \"$url\""' 'made-up-lib' 'resolved'
done

# 11, 12: an entry's fields.
E='p["node_modules/made-up-lib"]'
case_ entry-name 1 'edit "$BUMP $E.name = \"made-up-deep\""' 'made-up-lib' '\bname\b'
case_ entry-link 1 'edit "$BUMP $E.link = true"' 'made-up-lib' '\blink\b'
case_ entry-in-bundle 1 'edit "$BUMP $E.inBundle = true"' 'made-up-lib' 'inBundle'
case_ entry-unknown-field 1 'edit "$BUMP $E.madeUpField = true"' 'made-up-lib' 'madeUpField'
case_ entry-no-integrity 1 'edit "$BUMP delete $E.integrity"' 'made-up-lib' 'integrity'
case_ entry-sha1 1 'edit "$BUMP $E.integrity = \"sha1-\" + \"A\".repeat(27) + \"=\""' 'made-up-lib' 'integrity'
case_ entry-no-resolved 1 'edit "$BUMP delete $E.resolved"' 'made-up-lib' 'resolved'

# 13: the lockfile's own shape.
case_ lockfile-version-2 1 'edit "$BUMP l.lockfileVersion = 2"' 'lockfileVersion'
case_ lockfile-legacy-section 1 'edit "$BUMP l.dependencies = {}"' 'dependencies'
for key in ../x /opt/x node_modules/a/../../b; do
  case_ "entry-key-${key//[.\/]/_}" 1 'edit "$BUMP put(\"$key\", \"1.0.0\"); p[\"$key\"].resolved = tgz(\"$key\".split(\"/\").pop(), \"1.0.0\")"' 'key|path'
done

# 14: the two files agree, whichever of them was edited alone.
case_ root-entry-differs 1 'edit "$BUMP p[\"\"].devDependencies[\"made-up-lib\"] = \"^1.4.0\""' 'devDependencies|root'
case_ manifest-differs 1 'edit "$BUMP m.devDependencies[\"made-up-lib\"] = \"^1.4.0\""' 'devDependencies|root'

# 15: readable JSON in an ordinary file of a sane size.
for f in "$MAN" "$LOCK"; do
  t="${f##*/}"; t="${t%.json}"
  limit=262144; [ "$f" = "$MAN" ] || limit=8388608
  case_ "$t-not-json" 1 'edit "$BUMP"; echo "}" >>"$f"' 'JSON|parse'
  # The same bytes as bump-only: only the mode is wrong.
  MODE="120000 $f" case_ "$t-symlink" 1 'edit "$BUMP"' "$f" 'mode|regular|symlink'
  MODE="100755 $f" case_ "$t-executable" 1 'edit "$BUMP"' "$f" 'mode|regular|executable'
  case_ "$t-at-size-limit" 0 'edit "$BUMP"; pad "$f" "$limit"'
  case_ "$t-over-size-limit" 1 'edit "$BUMP"; pad "$f" "$((limit + 1))"' "$f" 'size|bytes|large|big|limit'
done

# 17: what is committed today passes.
set +e
out="$(node "$CHECK" "$ROOT/$MAN" "$ROOT/$MAN" "$ROOT/$LOCK" "$ROOT/$LOCK" 2>&1)"; rc=$?
set -e
if [ "$rc" = 0 ]; then echo "ok - this repository's own manifest and lockfile pass"; else
  echo "FAIL - this repository's own manifest and lockfile pass: got $rc (${out:0:300})"; fail=1
fi

# 18: everything on PATH but node. t-bump-only is accepted with it (above).
mkdir "$TMP/no-node"
IFS=: read -ra dirs <<<"$PATH"
for d in "${dirs[@]}"; do ln -s "$d"/* "$TMP/no-node/" 2>/dev/null || true; done
rm -f "$TMP/no-node/node" "$TMP/no-node/nodejs"
LABEL=node-absent GUARD_PATH="$TMP/no-node" judge bump-only 1 '\bnode\b'

if [ -e "$TMP/npm-calls" ]; then echo "FAIL - the guard started npm: $(cat "$TMP/npm-calls")"; fail=1; else echo "ok - the guard started no npm"; fi
exit "$fail"
