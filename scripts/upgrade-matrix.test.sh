#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for the upgrade matrix (#1580), written from the "Build specification"
# in docs/decisions/upgrade-matrix.md alone (33 numbered points). Each test's
# name starts with the point number(s) it proves, as "[n]". Nothing here
# contacts a registry, runs the real cosign or starts a container: `docker`,
# `cosign`, `curl`, `wget` and `gl` are recording stand-ins in a temporary
# folder placed first on PATH, and every case runs in a throwaway git repository.
#
# POINTS ONLY A REAL PIPELINE CAN PROVE (not tested here):
#   9   in part: the old side's volumes, folder or database survive the update
#       (needs a real daemon and real storage), and the real install.sh and the
#       real Compose replace a running container. Tested here, on a stand-in
#       that keeps count of containers, is that the cell leaves the old release
#       running for them, and fails when it did not run or is still there
#   12-24, 33  the checks after the update (start, upgraded-from, schema,
#       no-setup-code, sign-in, token, kept, history, certificate, key, ingest,
#       errors, config, snapshot): each needs a running MikroView, its API,
#       HTTPS and syslog. A fake docker cannot say whether the program stayed
#       up. Tested here is only how `errors` and `snapshot` read a log, and how
#       `kept` compares the seeded items, the audit log, the seen values, the
#       MACs, the rule use, the baseline and the setup steps. That an old release
#       writes a whole snapshot in the ten seconds the operator's step gives it,
#       that these seven survive on files and on Postgres, and that no field
#       `kept` compares moves by itself in a real update, only a real cell shows.
#   14  also: "the expected schema is read from the candidate, never written in
#       a file" is a property of real behaviour
#   11  in part: only "the second-factor secret is in no log line or artefact"
#       is tested (a stand-in session prints one); the placeholders themselves
#       are the session script's, tested in upgrade-fixture-session.test.sh
#   7   in part: only "never builds, loads image.tar" is tested
#   8   in part: only the order and source of install.sh is tested; the compose
#       file and the example config from the old tag are not (needs compose)
#   5   that an unpublished tag's image is looked for in the registry: tested in
#       release-readiness.test.sh, which has a stand-in for the GitLab API
#   20  see 12-24; 28 "interruptible"/"docker runner" are tested; 32 (releasing.md
#       changes only as the owner accepts) is a review matter, not a test
#   R1-R4 (bind mounts under dind, old releases verifying, the cleanup policy)
#
# CONTRACT (what the specification leaves open; chosen here, the build must meet it):
#   a. Cell:  `bash scripts/upgrade-cell.sh <slot> <shape>`, run from the
#      repository root. It reads ci/upgrade-matrix.yml, VERSION, image.tar and
#      docs/upgrades.md there, takes old files from `git show <tag>:<path>`
#      of that repository, runs `sh install.sh` for the install shape, and the
#      seed as `python3 scripts/upgrade-fixture-session.py ...`. Env:
#      CI_REGISTRY_IMAGE (the registry image), UPGRADE_CELL_TIMEOUT (seconds;
#      default 480, the eight-minute limit of point 27). It keeps its
#      temporary files under $TMPDIR and removes them on every exit.
#   b. ci/upgrade-matrix.yml:
#        window: 3
#        pins:   [{version: v0.9.0, digest: "sha256:<64 hex>"}, ...]
#        steps:  [{release: v0.9.5, shapes: [install], script: ci/s.sh,
#                  heading: "A heading in docs/upgrades.md"}, ...]
#        errors: [{release: v..., shapes: [...], pattern: "...", heading: "..."}]
#        unpublished: one line per tag whose image was never published or
#                signed, `  - {version: v0.9.0, reason: "why"}`
#      Versions are tags with the leading v, which is also what the image's
#      org.opencontainers.image.version label holds. A heading is a markdown
#      heading line `#`..`######` followed by the text exactly.
#   c. Pin script: `scripts/upgrade-matrix-pin.sh <tag> <sha256:digest>`, run
#      from the repository root with CI_REGISTRY_IMAGE set. It verifies with
#      scripts/verify-release-signature.sh (cosign via MV_COSIGN), pulls the
#      digest and reads labels with `docker inspect`, finds the tag's commit
#      with git, prints one YAML line `- {version: <tag>, digest: <digest>}`
#      on stdout and writes no file. On refusal: non-zero, nothing on stdout.
#   d. Readiness: release-readiness.py gains a check whose FAIL line, for a
#      missing pin, names the tag and the command `scripts/upgrade-matrix-pin.sh`.
#      The "newest stable tags" are the `vX.Y.Z` tags on the remote.
#   e. Jobs: gate:upgrade:<slot>-<shape> in .gitlab-ci.yml or a local include.
#   f. Reuse gate: those names are keys of JOB_INPUTS in ci-reuse-inputs.js.
#   g. The verdict's FAIL detail is on the same line or the next one; the
#      artefact's first line equals the verdict line.
#   h. A pin version of the old release shows as `from=<version>` with or
#      without the leading v.
#   i. Checks: scripts/upgrade-cell-checks.py is a module with one function per
#      check, listed in CHECKS, that takes the cell and raises Failed. The cell
#      has `log()`, `manifest`, `admin`, `item()` and `errors` (the patterns
#      listed for this update). `errors` and `snapshot` print each listed line
#      they let through. The manifest's `seeded` is an object with one whole
#      entry of the API for each of admin, viewer, token, entity, watchlist, flag,
#      coverage, host, router, and `memory` of /api/stats; the detail of a field
#      that changed names the field.
#      `audit` is the list of entries, `seenValues` the `fields`
#      object, `macs` and `setupWitnesses` lists, `ruleUse` and `baseline` whole
#      answers, as the API gives them (point 18). A baseline that is empty
#      because the date changed is refused with "the day changed" in the detail.
#   j. The old container (point 9): the cell reads its id and whether it runs
#      with `docker inspect` or `docker ps`. A detail that it did not run before
#      the update has the word "running" in it.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$HERE")"
TMP="$(mktemp -d)"
trap cleanup EXIT
SYSPATH="/usr/bin:/bin"
export GIT_CONFIG_GLOBAL="$TMP/gitconfig" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
git config --global user.name "Test Agent"
git config --global user.email "ta@example.org"
git config --global commit.gpgsign false
git config --global init.defaultBranch main
git config --global maintenance.auto false
git config --global gc.auto 0

fail=0
chk() { local n="$1"; shift
  if "$@"; then echo "ok - $n"
  else echo "FAIL - $n"; fail=1
    [ -n "${cout:-}" ] && printf '    last cell output (exit %s): %s\n' "${crc:-?}" "$(head -c 600 <<<"$cout" | tr '\n' '|')"
  fi; }
eq() { [ "$1" = "$2" ]; }
has() { grep -F -- "$2" <<<"$1" >/dev/null; }
hasnt() { ! grep -F -- "$2" <<<"$1" >/dev/null; }
matches() { grep -E -- "$2" <<<"$1" >/dev/null; }
nonzero() { [ "$1" != 0 ]; }

REG="registry.example.org/ai/mikroview"
hex() { printf "$1%.0s" $(seq 1 64); }
D9="sha256:$(hex a)"; D8="sha256:$(hex b)"; D7="sha256:$(hex c)"

# ------------------------------------------------------------- fake commands
BIN="$TMP/bin"; mkdir -p "$BIN"
# docker: records every call (one line, arguments joined by spaces) in
# $FAKE_LOG. Succeeds silently unless asked: FAKE_INFO_FAIL, FAKE_PULL_FAIL,
# FAKE_PULL_HANG (sleeps), FAKE_LABEL_VERSION (forces the version label).
# `inspect` answers labels: the version comes from $FAKE_DIGEST_MAP
# ("<digest> <tag>" lines) for a reference ending @<digest>, else from
# FAKE_LABEL_VERSION; a --format containing "version" or "revision" prints that
# value, one containing "json" prints the labels object, else a JSON array.
# Containers are folders in $FAKE_STATE, named by id, with the files `name` and
# `running`: `run -d --name`, stop, kill, rm, rename, inspect, ps and compose up
# keep to them, so a cell can ask what became of one. FAKE_STATE/gone makes the
# daemon stop answering.
cat >"$BIN/docker" <<'EOF'
#!/bin/sh
echo "docker $*" >>"${FAKE_LOG:?}"
S="${FAKE_STATE:-/nonexistent}"
[ -f "$S/gone" ] && { echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1; }
sub="$1"; case "$sub" in image|container) sub="$2" ;; esac
for last in "$@"; do :; done
find_it() {  # find_it <name or id>: sets id
  for id in "$S"/*/; do
    id="${id%/}"; id="${id##*/}"
    [ -f "$S/$id/name" ] || continue
    [ "$(cat "$S/$id/name")" = "$1" ] && return 0
    [ "${#1}" -ge 12 ] && case "$id" in "$1"*) return 0 ;; esac
  done
  return 1
}
is_run() { [ "$(cat "$S/$1/running")" = true ]; }
case "$sub" in
  logs) find_it "$last" && echo "no account exists yet -- create the first admin with setup code FAKE-CODE-FAKE-CODE (valid until an account exists or this process restarts)" ;;
  stop|kill)
    find_it "$last" || { echo "Error response from daemon: No such container: $last" >&2; exit 1; }
    echo false >"$S/$id/running" ;;
  rename)
    for from in "$@"; do [ "$from" = "$last" ] && break; old="$from"; done
    find_it "$old" || exit 1
    printf '%s' "$last" >"$S/$id/name" ;;
  rm)
    case " $* " in *" -f "*) force=1 ;; *) force="" ;; esac
    for a in "$@"; do case "$a" in rm|container|-*) continue ;; esac
      find_it "$a" || { [ -n "$force" ] && continue; echo "Error response from daemon: No such container: $a" >&2; exit 1; }
      [ -z "$force" ] && is_run "$id" && { echo "Error response from daemon: cannot remove container: container is running" >&2; exit 1; }
      rm -r "${S:?}/$id"
    done ;;
  ps|ls)
    case " $* " in *" -a"*|*" --all "*) all=1 ;; *) all="" ;; esac
    want=""; for a in "$@"; do case "$a" in *name=*|*id=*) want="${a##*=}" ;; esac; done
    for id in "$S"/*/; do
      id="${id%/}"; id="${id##*/}"; [ -f "$S/$id/name" ] || continue
      [ -n "$all" ] || is_run "$id" || continue
      name="$(cat "$S/$id/name")"
      case "$want" in "") ;; *) case "$name $id" in *"${want#^}"*) ;; *) continue ;; esac ;; esac
      case "$*" in *Names*) echo "$name" ;; *) echo "$id" ;; esac
    done ;;
  compose)
    case " $* " in
      *" config "*) echo '{"services":{"mikroview":{"ports":[{"target":8080},{"target":6514},{"target":47022}]}}}' ;;
      *" up "*)
        file=""; prev=""; for a in "$@"; do [ "$prev" = -f ] && file="$a"; prev="$a"; done
        echo "compose-up" >>"$MV_TEST_LOG"
        replace-container "$(sed -n 's/^ *container_name: *//p' "$file")" ;;
    esac ;;
  info|version) [ -n "${FAKE_INFO_FAIL:-}" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; } ;;
  pull) [ -n "${FAKE_PULL_HANG:-}" ] && sleep 20
        [ -n "${FAKE_PULL_FAIL:-}" ] && { echo "Error response from daemon: manifest unknown" >&2; exit 1; } ;;
  inspect)
    case "$last" in *[:@]*) ;; *)  # not an image
      [ -d "$S" ] && {
        find_it "$last" || { echo "Error response from daemon: No such object: $last" >&2; echo "[]"; exit 1; }
        run="$(cat "$S/$id/running")"; [ "$run" = true ] && status=running || status=exited
        case "$*" in
          *IPAddress*) echo 192.0.2.5 ;;
          *{{*) fmt=""; for a in "$@"; do case "$a" in *{{*) fmt="${a#--format=}" ;; esac; done
            printf '%s\n' "$fmt" | sed "s/{{ *\.Id *}}/$id/g;s/{{ *\.State\.Running *}}/$run/g;s/{{ *\.State\.Status *}}/$status/g;s/{{ *\.State\.ExitCode *}}/0/g;s/{{ *\.Name *}}/\/$last/g" ;;
          *) echo "[{\"Id\":\"$id\",\"State\":{\"Running\":$run,\"Status\":\"$status\",\"ExitCode\":0}}]" ;;
        esac
        exit 0; } ;;
    esac
    ver="${FAKE_LABEL_VERSION:-}"; rev="${FAKE_LABEL_REVISION:-}"; fmt=""; prev=""
    for a in "$@"; do
      case "$a" in *@sha256:*) d="${a##*@}"
        if [ -z "${FAKE_LABEL_VERSION:-}" ] && [ -f "${FAKE_DIGEST_MAP:-/nonexistent}" ]; then
          ver="$(while read -r dd tt; do [ "$dd" = "$d" ] && echo "$tt"; done <"$FAKE_DIGEST_MAP")"
        fi ;; esac
      [ "$prev" = "--format" ] || [ "$prev" = "-f" ] && fmt="$a"
      case "$a" in --format=*) fmt="${a#--format=}";; esac
      prev="$a"
    done
    labels="{\"org.opencontainers.image.version\":\"$ver\",\"org.opencontainers.image.revision\":\"$rev\"}"
    case "$fmt" in
      "") echo "[{\"Config\":{\"Labels\":$labels}}]" ;;
      *json*) echo "$labels" ;;
      *IPAddress*) echo 192.0.2.5 ;;
      *revision*) echo "$rev" ;;
      *version*) echo "$ver" ;;
      *) echo "$labels" ;;
    esac ;;
  run)  # what is written to a container's input has to be read
    case "$*" in *postgres-dsn*)
        [ "${FAKE_PG:-}" = dsn ] && { printf '%s' "${FAKE_PAD:-}" >&2; cat >&2; exit 1; } ;; esac
    case "$*" in *"cat /folder/mikroview/config.yaml"*) echo "example: old" ;; esac
    case " $* " in *" -i "*) cat >/dev/null ;; esac
    case " $* " in *" -d "*)
      name=""; prev=""; for a in "$@"; do [ "$prev" = --name ] && name="$a"; prev="$a"; done
      [ -d "$S" ] && [ -n "$name" ] && {
        find_it "$name" && { echo "docker: Error response from daemon: Conflict. The container name \"/$name\" is already in use" >&2; exit 125; }
        n="$(cat "$S/count" 2>/dev/null)"; n=$((${n:-0} + 1)); echo "$n" >"$S/count"
        id="$(printf 'c%011d%052d' "$n" 0)"; mkdir "$S/$id"; printf '%s' "$name" >"$S/$id/name"; echo true >"$S/$id/running"; echo "$id"; } ;;
    esac ;;
  exec)
    case "$*" in *createdb*)
      [ "${FAKE_PG:-}" = createdb ] && { echo "createdb: password $PGPASS_FAKE refused" >&2; exit 1; } ;; esac ;;
esac
exit 0
EOF
# replace-container <name>: what install.sh and `docker compose up -d` both do,
# start a container under that name in place of the one that is there. It says
# in $MV_TEST_LOG whether that one was running, and marks the place in $FAKE_LOG.
# UPDATE_FAULT: keeps (leaves the old one alone and reports success), renames
# (stops it but keeps it, under another name), daemon (then nothing answers).
cat >"$BIN/replace-container" <<'EOF'
#!/bin/sh
echo "# operator" >>"$FAKE_LOG"
if docker container inspect "$1" >/dev/null 2>&1; then
  echo "found the old one running=$(docker inspect --format '{{.State.Running}}' "$1")" >>"$MV_TEST_LOG"
  [ "${UPDATE_FAULT:-}" = keeps ] && exit 0
  docker stop "$1" >/dev/null
  if [ "${UPDATE_FAULT:-}" = renames ]; then docker rename "$1" "$1-before"; else docker rm "$1" >/dev/null; fi
  docker run -d --name "$1" image >/dev/null
  [ "${UPDATE_FAULT:-}" = daemon ] && : >"$FAKE_STATE/gone"
  exit 0
fi
docker run -d --name "$1" image >/dev/null
EOF
# openssl: the password it makes is known, so a test can look for it.
PGPASS_FAKE="$(printf 'c0de%.0s' 1 2 3 4 5 6 7 8)"  # made up; 32 hex digits, as the real one
printf '#!/bin/sh\ncase "$1 $2" in "rand -hex") echo %s ;; esac\nexit 0\n' "$PGPASS_FAKE" >"$BIN/openssl"
# cosign: FAKE_COSIGN = ok (default) | none | two | bad
cat >"$BIN/cosign" <<'EOF'
#!/bin/sh
echo "cosign $*" >>"${FAKE_LOG:?}"
S='{"critical":{"type":"https://sigstore.dev/cosign/sign/v1"}}'
case "${FAKE_COSIGN:-ok}" in
  ok) echo "[$S]" ;;
  two) echo "[$S,$S]" ;;
  none) echo "Error: no matching signatures" >&2; exit 1 ;;
  bad) echo "Error: invalid signature" >&2; exit 1 ;;
esac
EOF
for c in curl wget gl; do
  printf '#!/bin/sh\necho "%s $*" >>"${FAKE_LOG:?}"\necho "{}"\nexit 0\n' "$c" >"$BIN/$c"
done
chmod +x "$BIN"/*
export FAKE_LOG="$TMP/fake.log"
calls() { cat "$FAKE_LOG" 2>/dev/null; true; }

# =================================================== pin script (points 4)
PIN_SRC="$REPO/scripts/upgrade-matrix-pin.sh"
mk_pin_root() {  # mk_pin_root <dir>: repo with tag v0.9.0 on a known commit
  new_repo "$1"
  mkdir -p "$1/scripts" "$1/ci"
  cp "$REPO/scripts/verify-release-signature.sh" "$1/scripts/" 2>/dev/null
  [ -f "$PIN_SRC" ] && cp "$PIN_SRC" "$1/scripts/"
  echo "fake public key, not a key" >"$1/cosign.pub"
  printf 'window: 3\npins: []\nsteps: []\nerrors: []\n' >"$1/ci/upgrade-matrix.yml"
  echo one >"$1/f"; git -C "$1" add -A; git -C "$1" commit -q -m one
  git -C "$1" tag v0.9.0
  PIN_COMMIT="$(git -C "$1" rev-parse 'v0.9.0^{commit}')"
}
run_pin() {  # run_pin <root> <tag> <digest>; knobs: FAKE_*; sets pout perr prc
  : >"$FAKE_LOG"
  pout="$(cd "$1" && env -i PATH="$BIN:$SYSPATH" HOME="$TMP" FAKE_LOG="$FAKE_LOG" \
    CI_REGISTRY_IMAGE="$REG" MV_COSIGN="$BIN/cosign" \
    FAKE_COSIGN="${FAKE_COSIGN:-ok}" FAKE_LABEL_VERSION="${PL_VERSION-v0.9.0}" \
    FAKE_LABEL_REVISION="${PL_REV-$PIN_COMMIT}" \
    bash scripts/upgrade-matrix-pin.sh "$2" "$3" </dev/null 2>"$TMP/perr")"
  prc=$?
}
snapshot() { (cd "$1" && git status --porcelain; find . -path ./.git -prune -o -type f -exec cksum {} + | sort); }

PR="$TMP/pinroot"; mk_pin_root "$PR"
chk "[4] pin script scripts/upgrade-matrix-pin.sh exists" test -f "$PIN_SRC"
before="$(snapshot "$PR")"
run_pin "$PR" v0.9.0 "$D9"
chk "[4] good tag, digest, signature and labels: exit 0" eq "$prc" 0
chk "[4] prints exactly one line" eq "$(printf '%s\n' "$pout" | grep -c .)" 1
chk "[4] the line names the tag and the digest" bash -c '[[ "$1" == *v0.9.0* && "$1" == *"$2"* ]]' _ "$pout" "$D9"
chk "[4] changes nothing else: files and git status as before" bash -c '[ -n "$3" ] && [ "$1" = "$2" ]' _ "$(snapshot "$PR")" "$before" "$pout"
chk "[4] asks cosign about the digest reference, never the tag" bash -c '
  c="$1"; case "$c" in *"cosign verify"*"'"$REG"'@'"$D9"'"*) ;; *) exit 1;; esac
  case "$c" in *"'"$REG"':v0.9.0"*) exit 1;; esac' _ "$(calls)"
chk "[4] verifies with the key cosign.pub" has "$(calls)" "cosign.pub"

FAKE_COSIGN=none run_pin "$PR" v0.9.0 "$D9"
chk "[4] unsigned image: refused, non-zero" bash -c '[ -f "$1" ] && [ "$2" != 0 ]' _ "$PIN_SRC" "$prc"
chk "[4] unsigned image: no pin line on stdout, cosign was asked" bash -c '[ -f "$1" ] && [ -z "$2" ] && [[ "$3" == *cosign* ]]' _ "$PIN_SRC" "$pout" "$(calls)"
chk "[4] unsigned image: nothing changed" bash -c '[ -f "$1" ] && [ "$2" = "$3" ]' _ "$PIN_SRC" "$(snapshot "$PR")" "$before"
FAKE_COSIGN=bad run_pin "$PR" v0.9.0 "$D9"
chk "[4] signature that does not verify: refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
FAKE_COSIGN=two run_pin "$PR" v0.9.0 "$D9"
chk "[4] two signatures (not a single one): refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
PL_VERSION=v0.8.0 run_pin "$PR" v0.9.0 "$D9"
chk "[4] version label is not the tag: refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
PL_REV="$(hex 9 | cut -c1-40)" run_pin "$PR" v0.9.0 "$D9"
chk "[4] revision label is not the tag's commit: refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
run_pin "$PR" v0.9.9 "$D9"
chk "[4] a tag that does not exist in git: refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
run_pin "$PR" v0.9.0 "sha256:short"
chk "[4] a digest that is not sha256:<64 hex>: refused, nothing printed" bash -c '[ -f "$3" ] && [ "$1" != 0 ] && [ -z "$2" ]' _ "$prc" "$pout" "$PIN_SRC"
chk "[4] no pin run asks the network: fake curl, wget and gl never called" bash -c '[ -f "$1" ] && [ "$2" = 0 ]' _ "$PIN_SRC" "$(calls | grep -cE '^(curl|wget|gl) ')"

# ============================================= readiness for preview (point 5, 1)
RR="$REPO/scripts/release-readiness.py"
mk_rr() {  # mk_rr <name> <pinned versions...>: remote with tags, work repo
  local name="$1"; shift
  RRW="$TMP/$name/work"; local remote="$TMP/$name/remote.git"
  mkdir -p "$TMP/$name"; git init -q --bare "$remote"; new_repo "$RRW"
  git -C "$RRW" remote add origin "$remote"
  echo 0.9.0 >"$RRW/VERSION"; mkdir -p "$RRW/ci" "$RRW/docs"
  git -C "$RRW" add -A; git -C "$RRW" commit -q -m base
  for t in v0.6.0 v0.7.1 v0.8.0 v0.9.0 v0.9.1-rc1; do git -C "$RRW" tag "$t"; done
  git -C "$RRW" push -q origin HEAD:main HEAD:preview --tags
  git -C "$RRW" checkout -q -b dev
  echo 0.10.0 >"$RRW/VERSION"
  { echo "window: ${WINDOW:-3}"; echo "pins:"
    for v in "$@"; do echo "  - {version: $v, digest: \"sha256:$(hex d)\"}"; done
    [ $# = 0 ] && echo "  []"; [ -n "${UNPUB:-}" ] && printf 'unpublished:\n%s\n' "$UNPUB"
    echo "steps: []"; echo "errors: []"; } >"$RRW/ci/upgrade-matrix.yml"
  [ "${NOFILE:-}" = 1 ] && rm "$RRW/ci/upgrade-matrix.yml"
  git -C "$RRW" add -A; git -C "$RRW" commit -q -m batch; git -C "$RRW" push -q origin dev
}
run_rr() {
  rrout="$(cd "$RRW" && env -u GITLAB_TOKEN -u CI_REUSE_TOKEN PATH="$BIN:$SYSPATH" HOME="$TMP" \
    CI_API_V4_URL="http://127.0.0.1:9/api/v4" python3 "$RR" --target "${1:-preview}" --remote origin \
    </dev/null 2>/dev/null)"
  rrc=$?
  pinfails="$(grep '^FAIL: ' <<<"$rrout" | grep -F 'upgrade-matrix-pin.sh')"
  pinline="$(grep -E '^(ok|FAIL): upgrade-pins: ' <<<"$rrout")"
}
mk_rr rr1 v0.9.0 v0.8.0; run_rr
chk "[5] a newest-three tag with no pin fails readiness for preview" bash -c '[ "$1" = 1 ] && [ -n "$2" ]' _ "$rrc" "$pinfails"
chk "[5] the FAIL line names the tag v0.7.1" has "$pinfails" "v0.7.1"
chk "[5] the FAIL line gives the pin command scripts/upgrade-matrix-pin.sh" has "$pinfails" "scripts/upgrade-matrix-pin.sh"
chk "[5] pinned tags are not named in that FAIL line" bash -c '[ -n "$1" ] && [[ "$1" != *v0.9.0* && "$1" != *v0.8.0* ]]' _ "$pinfails"
chk "[5] pre-release and older stable tags are not demanded" bash -c '[ -n "$1" ] && [[ "$1" != *rc1* && "$1" != *v0.6.0* ]]' _ "$pinfails"
mk_rr rr2 v0.9.0 v0.8.0 v0.7.1; run_rr
chk "[5] all three newest stable tags pinned: no pin FAIL line and an ok line for the pins" bash -c '[ -z "$1" ] && grep -E "^ok: .*pin" <<<"$2" >/dev/null' _ "$pinfails" "$rrout"
NOFILE=1 mk_rr rr3; run_rr
chk "[5] no ci/upgrade-matrix.yml at all: fails naming every missing tag" bash -c '[[ "$1" == *v0.9.0* && "$1" == *v0.8.0* && "$1" == *v0.7.1* ]]' _ "$pinfails"
WINDOW=2 mk_rr rr4 v0.9.0 v0.8.0; run_rr
chk "[1] the window in the file decides: window 2, two pins, passes the pin check (ok line)" bash -c '[ -z "$1" ] && grep -E "^ok: .*pin" <<<"$2" >/dev/null' _ "$pinfails" "$rrout"
WINDOW=2 mk_rr rr5 v0.9.0; run_rr
chk "[1] window 2 with one pin: names v0.8.0 and not v0.7.1" bash -c '[[ "$1" == *v0.8.0* && "$1" != *v0.7.1* ]]' _ "$pinfails"

# A tag whose image was never published or signed has nothing to pin.
unpub() { printf '  - {version: %s, reason: "%s"}' "$1" "$2"; }
# Whether that is so is asked of the registry; there is none here, so nothing is
# accepted. What is, and the next older release that takes the place, is in
# release-readiness.test.sh.
UNPUB="$(unpub v0.9.0 "the release job failed before it signed")" mk_rr rr6 v0.8.0 v0.7.1 v0.6.0; run_rr
chk "[5] an unpublished tag is refused when the registry cannot be read" bash -c '[[ "$1" == "FAIL: upgrade-pins: could not run: "* ]]' _ "$pinline"
UNPUB="$(unpub v0.9.0 "")" mk_rr rr8 v0.8.0 v0.7.1 v0.6.0; run_rr
chk "[5] an empty reason is refused" bash -c '[[ "$1" == FAIL:*v0.9.0*reason* ]]' _ "$pinline"
UNPUB="$(unpub v0.9.0 "  ")" mk_rr rr9 v0.8.0 v0.7.1 v0.6.0; run_rr
chk "[5] a reason of spaces is refused" bash -c '[[ "$1" == FAIL:*v0.9.0*reason* ]]' _ "$pinline"
UNPUB="  - {version: v0.9.0}" mk_rr rr10 v0.8.0 v0.7.1 v0.6.0; run_rr
chk "[5] an entry without a reason is refused" bash -c '[[ "$1" == FAIL:*v0.9.0*reason* ]]' _ "$pinline"
UNPUB="$(unpub v0.9.0 "never signed")" mk_rr rr11 v0.9.0 v0.8.0 v0.7.1; run_rr
chk "[5] a tag both pinned and unpublished is refused, by name" bash -c '[[ "$1" == FAIL:*v0.9.0*both* ]]' _ "$pinline"
UNPUB="  # $(unpub v0.9.0 "never signed")" mk_rr rr12 v0.8.0 v0.7.1 v0.6.0; run_rr
chk "[5] an entry in a comment does not count" bash -c '[[ "$1" == FAIL:*"no pinned image for v0.9.0,"* ]]' _ "$pinline"

# ==================================================== the cell (points 3,6-8,10,11,25-27)
CELL_SRC="$REPO/scripts/upgrade-cell.sh"
CELLRE='^upgrade-cell (PASS|FAIL) from=[^ ]+ shape=(install|compose|postgres) seconds=[0-9]+'
mk_cell() {  # mk_cell <dir> [extra yaml appended to the matrix file]
  local d="$1"; new_repo "$d"; mkdir -p "$d/scripts" "$d/ci" "$d/deploy" "$d/docs"
  local v
  for v in v0.7.1 v0.8.0 v0.9.0; do
    printf '#!/bin/sh\necho "install-old %s" >>"$MV_TEST_LOG"\n[ "${OLD_INSTALL_RC:-0}" = 0 ] || exit 1\nreplace-container "$MIKROVIEW_CONTAINER"\n' "$v" >"$d/install.sh"
    printf 'services:\n  mikroview:\n    image: example\n# %s\n' "$v" >"$d/deploy/docker-compose.yml"
    echo "example: old" >"$d/deploy/config.example.yaml"
    git -C "$d" add -A; git -C "$d" commit -q -m "release $v"; git -C "$d" tag "$v"
  done
  printf '#!/bin/sh\necho "install-candidate" >>"$MV_TEST_LOG"\n[ "${NEW_INSTALL_RC:-0}" = 0 ] || exit 1\nreplace-container "$MIKROVIEW_CONTAINER"\n' >"$d/install.sh"
  echo 0.10.0 >"$d/VERSION"
  [ -f "$CELL_SRC" ] && cp "$CELL_SRC" "$d/scripts/"
  cat >"$d/scripts/upgrade-fixture-session.py" <<'EOF'
import glob, os, sys
print("session args:", " ".join(sys.argv[1:]))
if os.environ.get("SESSION_STOPS"):  # the old release ends by itself after the seed
    for name in glob.glob(os.environ["FAKE_STATE"] + "/*/name"):
        if not open(name).read().endswith("-pg"):
            open(os.path.join(os.path.dirname(name), "running"), "w").write("false")
open(os.environ["FAKE_LOG"], "a").write("# seeded\n")
print("second factor secret: FAKESECRETJBSWY3DPEHPK3PXP")
sys.exit(int(os.environ.get("SESSION_RC", "0")))
EOF
  printf '# Upgrading\n\n## Documented step heading\n\n## How this is tested\n' >"$d/docs/upgrades.md"
  : >"$d/image.tar"
  { printf 'window: 3\npins:\n'
    printf '  - {version: v0.9.0, digest: "%s"}\n  - {version: v0.8.0, digest: "%s"}\n  - {version: v0.7.1, digest: "%s"}\n' "$D9" "$D8" "$D7"
    printf '  - {version: v0.9.1-rc1, digest: "sha256:%s"}\n  - {version: v0.10.0, digest: "sha256:%s"}\n  - {version: v0.11.0, digest: "sha256:%s"}\n' "$(hex 1)" "$(hex 2)" "$(hex 3)"
    printf 'steps: []\nerrors: []\n'
    [ -n "${2:-}" ] && printf '%s\n' "$2"; } >"$d/ci/upgrade-matrix.yml"
  [ -n "${2:-}" ] && sed -i '/^steps: \[\]$/d;/^errors: \[\]$/d' "$d/ci/upgrade-matrix.yml"
  printf '%s %s\n%s %s\n%s %s\n' "$D9" v0.9.0 "$D8" v0.8.0 "$D7" v0.7.1 >"$d/digest-map"
  git -C "$d" add -A; git -C "$d" commit -q -m candidate
}
run_cell() {  # run_cell <root> <slot> <shape>; sets cout crc; keeps $TMP/tmpdir
  local d="$1"; : >"$FAKE_LOG"; : >"$TMP/mv.log"
  rm -rf "$TMP/tmpdir" "$TMP/state" "$d/upgrade-cells"; mkdir -p "$TMP/tmpdir" "$TMP/state"
  (cd "$d" && env -i PATH="$BIN:$SYSPATH" HOME="$TMP" TMPDIR="$TMP/tmpdir" \
    FAKE_LOG="$FAKE_LOG" MV_TEST_LOG="$TMP/mv.log" FAKE_DIGEST_MAP="$d/digest-map" FAKE_STATE="$TMP/state" \
    SESSION_STOPS="${SESSION_STOPS:-}" UPDATE_FAULT="${UPDATE_FAULT:-}" \
    CI_REGISTRY_IMAGE="$REG" UPGRADE_CELL_TIMEOUT="${CELL_TIMEOUT:-60}" \
    FAKE_INFO_FAIL="${FAKE_INFO_FAIL:-}" FAKE_PULL_FAIL="${FAKE_PULL_FAIL:-}" FAKE_PULL_HANG="${FAKE_PULL_HANG:-}" \
    FAKE_LABEL_VERSION="${FAKE_LABEL_VERSION:-}" SESSION_RC="${SESSION_RC:-0}" \
    OLD_INSTALL_RC="${OLD_INSTALL_RC:-0}" NEW_INSTALL_RC="${NEW_INSTALL_RC:-0}" \
    FAKE_PG="${FAKE_PG:-}" FAKE_PAD="${FAKE_PAD:-}" PGPASS_FAKE="$PGPASS_FAKE" \
    timeout 90 bash scripts/upgrade-cell.sh "$2" "$3" </dev/null >"$TMP/cell.out" 2>&1)
  crc=$?; cout="$(cat "$TMP/cell.out")"
  verdicts="$(grep -E '^upgrade-cell (PASS|FAIL)' <<<"$cout")"
  LINEFILE="$d/upgrade-cells/$2-$3.line"
}
failed_any() { one_verdict && matches "$verdicts" "^upgrade-cell FAIL " && nonzero "$crc"; }
one_verdict() { [ "$(grep -c . <<<"$verdicts")" = 1 ] && matches "$verdicts" "$CELLRE"; }
failed_at() { one_verdict && matches "$verdicts" "^upgrade-cell FAIL " && nonzero "$crc" && has "$verdicts" "step=$1"; }
tmpclean() { one_verdict && [ -z "$(ls -A "$TMP/tmpdir")" ]; }
nolog() { one_verdict && ! grep -F -- "$1" "$TMP/mv.log" >/dev/null; }
log_has() { grep -F -- "$1" "$TMP/mv.log" >/dev/null; }

C="$TMP/cell"; mk_cell "$C"
chk "[25] scripts/upgrade-cell.sh exists" test -f "$CELL_SRC"

# 3: slots resolve to the n-th newest pinned stable version below VERSION
for pair in "latest:v0.9.0:$D9" "latest-1:v0.8.0:$D8" "latest-2:v0.7.1:$D7"; do
  slot="${pair%%:*}"; rest="${pair#*:}"; ver="${rest%%:*}"; dig="${rest#*:}"
  run_cell "$C" "$slot" install
  chk "[3] slot $slot is $ver: the verdict says from=$ver" matches "$verdicts" "from=v?${ver#v} "
  chk "[3,6] slot $slot pulls $REG@$dig" has "$(calls)" "$REG@$dig"
  chk "[3] slot $slot: pre-release, same and newer pins are never pulled" bash -c '
    case "$1" in *"docker pull"*) ;; *) exit 1;; esac
    for x in 1 2 3; do d=sha256:$(printf "$x%.0s" $(seq 1 64)); case "$1" in *"$d"*) exit 1;; esac; done' _ "$(calls)"
done
run_cell "$C" latest install
# 6: by digest only, never a tag, no cosign in a cell
chk "[6] the old image is pulled by digest" has "$(calls)" "docker pull $REG@$D9"
chk "[6] no docker call names the registry image by tag" bash -c '
  case "$1" in *"docker pull"*) ;; *) exit 1;; esac
  while read -r l; do case "$l" in *"'"$REG"':"*) exit 1;; esac; done <<<"$1"' _ "$(calls)"
chk "[6] a cell needs no cosign: never called" bash -c '[ "$1" = 1 ] && [ "$2" = 0 ]' _ "$(grep -c . <<<"$verdicts")" "$(calls | grep -c '^cosign ')"
chk "[6] a cell uses no outside network tool: wget/gl never called" bash -c '[ "$1" = 1 ] && [ "$2" = 0 ]' _ "$(grep -c . <<<"$verdicts")" "$(calls | grep -cE '^(wget|gl) ')"
FAKE_LABEL_VERSION=v0.1.0 run_cell "$C" latest install
chk "[6] old image whose version label is not the pinned version: FAIL" failed_at pull
chk "[6] ... and the candidate is never installed" nolog install-candidate

# 7, 8: candidate image.tar, old files from the old tag
run_cell "$C" latest install
chk "[7] the candidate is loaded from image.tar" bash -c 'case "$1" in *"docker load"*image.tar*|*"docker image load"*image.tar*) ;; *) exit 1;; esac' _ "$(calls)"
chk "[7] a cell never builds: no docker build or buildx" bash -c '[ "$1" = 1 ] && [ "$2" = 0 ]' _ "$(grep -c . <<<"$verdicts")" "$(calls | grep -cE '^docker (build|buildx|image build)')"
chk "[8] the old install.sh (from tag v0.9.0) runs first, the candidate's after it" bash -c '
  [ "$(sed -n 1p "$1")" = "install-old v0.9.0" ] && grep -F install-candidate "$1" >/dev/null && [ "$(grep -n install-candidate "$1" | head -1 | cut -d: -f1)" -gt 1 ]' _ "$TMP/mv.log"
chk "[8] the old side never uses another release's install.sh" bash -c '[ -s "$1" ] && ! grep -E "install-old v0\.(7\.1|8\.0)" "$1" >/dev/null' _ "$TMP/mv.log"
run_cell "$C" latest-2 install
chk "[8] slot latest-2 runs the install.sh of v0.7.1" bash -c '[ "$(sed -n 1p "$1")" = "install-old v0.7.1" ]' _ "$TMP/mv.log"

# 25-27: the verdict, the artefact, the exit code
run_cell "$C" latest install
chk "[25,27] exactly one verdict line, whatever the outcome" one_verdict
chk "[27] a verdict of FAIL exits non-zero, PASS exits zero" bash -c '
  case "$1" in "upgrade-cell PASS"*) [ "$2" = 0 ];; "upgrade-cell FAIL"*) [ "$2" != 0 ];; *) exit 1;; esac' _ "$verdicts" "$crc"
chk "[25] a FAIL line carries a step= from the allowed list" bash -c '
  case "$1" in "upgrade-cell PASS"*) exit 0;; esac
  [[ "$1" =~ step=(pin|pull|install|seed|steps|update|check|timeout)( |$) ]]' _ "$verdicts"
chk "[25] check= appears only with step=check, and then holds a name" bash -c '
  v="$1"; [ -n "$v" ] || exit 1; if [[ "$v" == *step=check* ]]; then [[ "$v" =~ check=[a-z-]+ ]]; else [[ "$v" != *check=* ]]; fi' _ "$verdicts"
chk "[26] upgrade-cells/latest-install.line exists" test -f "$LINEFILE"
chk "[26] its first line is the verdict line" bash -c '[ -n "$2" ] && [ "$1" = "$2" ]' _ "$(sed -n 1p "$LINEFILE" 2>/dev/null)" "$(grep -E '^upgrade-cell (PASS|FAIL)' <<<"$verdicts" | head -1)"

# failures, each with its step; all with one verdict line, a non-zero exit and an artefact
fail_case() {  # fail_case <label> <step>
  chk "[25,27] $1: FAIL at step=$2, one verdict, non-zero" failed_at "$2"
  chk "[26] $1: the .line artefact is written on failure" test -s "$LINEFILE"
  chk "[11] $1: the second-factor secret is in no output and no artefact" bash -c '
    [ -d "$2" ] && ! grep -rF FAKESECRET "$2" >/dev/null 2>&1 && [[ "$1" != *FAKESECRET* ]]' _ "$cout" "$C/upgrade-cells"
  chk "[27] $1: nothing left in TMPDIR" tmpclean
}
mk_cell "$C"
sed -i '/v0.9.0, digest/d' "$C/ci/upgrade-matrix.yml"; sed -i '/v0.8.0, digest/d' "$C/ci/upgrade-matrix.yml"
sed -i '/v0.7.1, digest/d' "$C/ci/upgrade-matrix.yml"
run_cell "$C" latest install; fail_case "no pin for the slot" pin
chk "[27] no pin: nothing was pulled" bash -c '[ "$1" = 1 ] && [ "$2" = 0 ]' _ "$(grep -c . <<<"$verdicts")" "$(calls | grep -c '^docker pull')"
mk_cell "$C"; FAKE_PULL_FAIL=1 run_cell "$C" latest install; fail_case "failed pull" pull
chk "[27] failed pull: nothing was installed" nolog install
mk_cell "$C"; FAKE_INFO_FAIL=1 run_cell "$C" latest install
chk "[27] unreachable daemon: FAIL, one verdict, non-zero" failed_any
chk "[27] unreachable daemon: verdict is FAIL and single" one_verdict
chk "[27] unreachable daemon: nothing left in TMPDIR" tmpclean 
mk_cell "$C"; git -C "$C" tag -d v0.9.0 >/dev/null
run_cell "$C" latest install
chk "[27] a pinned release whose tag is missing from git: FAIL, one verdict, non-zero" bash -c '[ "$2" != 0 ] && [ "$(grep -c . <<<"$1")" = 1 ] && [[ "$1" == "upgrade-cell FAIL"* ]]' _ "$verdicts" "$crc"
mk_cell "$C"; rm "$C/image.tar"; run_cell "$C" latest install
chk "[7] no image.tar: FAIL, one verdict, non-zero (the cell never builds instead)" bash -c '[ "$2" != 0 ] && [ "$(grep -c . <<<"$1")" = 1 ]' _ "$verdicts" "$crc"
chk "[7] no image.tar: still no docker build" bash -c '[ "$1" = 1 ] && [ "$2" = 0 ]' _ "$(grep -c . <<<"$verdicts")" "$(calls | grep -cE '^docker (build|buildx)')"
mk_cell "$C"; OLD_INSTALL_RC=1 run_cell "$C" latest install; fail_case "old install.sh fails" install
chk "[27] a failed old install: the candidate is never installed" bash -c "[ -s \"$TMP/mv.log\" ]" ; chk "[27] ... (candidate)" nolog install-candidate
mk_cell "$C"; SESSION_RC=1 run_cell "$C" latest install; fail_case "seed fails halfway" seed
chk "[9,27] a failed seed: the candidate's install.sh never runs (old one did)" bash -c "grep -F install-old \"$TMP/mv.log\" >/dev/null"; chk "[9,27] ... (candidate)" nolog install-candidate
mk_cell "$C"; NEW_INSTALL_RC=1 run_cell "$C" latest install; fail_case "the update fails" update
mk_cell "$C"; CELL_TIMEOUT=2 FAKE_PULL_HANG=1 run_cell "$C" latest install; fail_case "eight-minute limit (2 s here, UPGRADE_CELL_TIMEOUT)" timeout
pkill -f "$BIN/docker" 2>/dev/null; true

# 9: the old release runs until the operator's own step replaces it, and then
# it is gone. What the cell itself asked of docker is what $FAKE_LOG holds
# between the seed and that step.
own_calls() { sed -n '/^# seeded$/,/^# operator$/p' "$FAKE_LOG"; }
left_alone() {
  own_calls | grep '^# operator$' >/dev/null || return 1  # the step was never reached
  ! own_calls | grep -E '^docker (container )?(stop|kill|rm|rename|pause|restart|update) |^docker compose .* (stop|down|rm|kill|pause|restart)( |$)' >/dev/null
}
not_updated() { ! own_calls | grep '^# operator$' >/dev/null; }
past_update() { one_verdict && has "$verdicts" "step=check"; }
for shape in install postgres compose; do
  mk_cell "$C"; run_cell "$C" latest "$shape"
  chk "[9] $shape: an old release that runs and is replaced gets the cell to its checks" past_update
  chk "[9] $shape: the cell does not stop, kill or remove the old release itself" left_alone
  chk "[9] $shape: the operator's step finds the old release running" log_has "found the old one running=true"
  SESSION_STOPS=1 run_cell "$C" latest "$shape"
  chk "[9] $shape: an old release that no longer runs just before the update: FAIL at step=update, which says so" bash -c '[[ "$1" == *step=update*running* ]]' _ "$verdicts"
  chk "[9] ... and the update is not begun" not_updated
  UPDATE_FAULT=keeps run_cell "$C" latest "$shape"
  chk "[9] $shape: an update that leaves the old container in place: FAIL at step=update" failed_at update
  UPDATE_FAULT=renames run_cell "$C" latest "$shape"
  chk "[9] $shape: an old container that is stopped but kept under another name: FAIL at step=update" failed_at update
  UPDATE_FAULT=daemon run_cell "$C" latest "$shape"
  chk "[9] $shape: a daemon that no longer answers is no proof that the old container is gone: FAIL at step=update" failed_at update
done

# 11: the database password of the postgres cell, quoted back by a tool
pg_hidden() { [ -s "$LINEFILE" ] && hasnt "$cout" c0dec0de && ! grep -r c0dec0de "$C/upgrade-cells" >/dev/null; }
mk_cell "$C"; FAKE_PG=dsn run_cell "$C" latest postgres
chk "[11] a tool quotes the address of the database: FAIL at step=install, with that text" bash -c '[[ "$1" == *step=install*postgres://mikroview:* ]]' _ "$verdicts"
chk "[11] ... and its password is in no output and no artefact" pg_hidden
# 39 characters of the cell's own and 21 of the address come before the
# password: this puts its first half before character 400 and the rest after.
FAKE_PAD="$(printf 'pad %.0s' $(seq 1 81))"; FAKE_PG=dsn run_cell "$C" latest postgres; FAKE_PAD=""
chk "[11] a long text is still cut to 400 characters" bash -c 'd="${1#* -- }"; [[ "$d" == *"pad pad"* ]] && [ "${#d}" -le 400 ]' _ "$verdicts"
chk "[11] a password the cut would halve is hidden first: no half of it is left" pg_hidden
FAKE_PG=createdb run_cell "$C" latest postgres
chk "[11] a tool that fails on Postgres quotes the password: FAIL, with that text" bash -c '[[ "$1" == *step=install*createdb:* ]]' _ "$verdicts"
chk "[11] ... and it is hidden in the printed log and the artefacts" pg_hidden

# 10: operator steps
step_yaml() {  # step_yaml <release> <shapes> <heading>
  printf 'steps:\n  - {release: %s, shapes: [%s], script: ci/step.sh, heading: "%s"}\nerrors: []' "$1" "$2" "$3"
}
mk_step_cell() {  # mk_step_cell <release> <shapes> <heading>
  mk_cell "$C" "$(step_yaml "$1" "$2" "$3")"
  printf '#!/bin/sh\necho "operator-step" >>"$MV_TEST_LOG"\n' >"$C/ci/step.sh"
  git -C "$C" add -A; git -C "$C" commit -q -m step
}
mk_step_cell v0.9.5 install "Documented step heading"; run_cell "$C" latest install
chk "[10] a listed step (release after the old one, up to the candidate, this shape) runs" log_has operator-step
chk "[10] the step runs before the candidate's install.sh" bash -c '
  a="$(grep -n operator-step "$1" | head -1 | cut -d: -f1)"; b="$(grep -n install-candidate "$1" | head -1 | cut -d: -f1)"
  [ -n "$a" ] && { [ -z "$b" ] || [ "$a" -lt "$b" ]; }' _ "$TMP/mv.log"
mk_step_cell v0.10.0 install "Documented step heading"; run_cell "$C" latest install
chk "[10] a step for the candidate's own release runs (up to and including)" log_has operator-step
mk_step_cell v0.9.0 install "Documented step heading"; run_cell "$C" latest install
chk "[10] a step for the old release itself does not run (only releases after it)" nolog operator-step
mk_step_cell v0.11.0 install "Documented step heading"; run_cell "$C" latest install
chk "[10] a step for a release newer than the candidate does not run" nolog operator-step
mk_step_cell v0.9.5 compose "Documented step heading"; run_cell "$C" latest install
chk "[10] a step listed only for another shape does not run" nolog operator-step
mk_step_cell v0.9.5 install "A heading nobody wrote"; run_cell "$C" latest install
chk "[10] a listed step whose heading is not in docs/upgrades.md: FAIL at step=steps" failed_at steps
chk "[10] ... one verdict, and the .line artefact is written" test -s "$LINEFILE"
mk_cell "$C" "$(printf 'steps:\n  - {release: v0.9.5, shapes: [install], script: ci/step.sh, heading: "Documented step heading"}\n  - {release: v0.9.6, shapes: [install], script: ci/step2.sh, heading: "Documented step heading"}\nerrors: []')"
printf '#!/bin/sh\ncat >"$MV_TEST_LOG.stdin"\necho "operator-step" >>"$MV_TEST_LOG"\n' >"$C/ci/step.sh"
printf '#!/bin/sh\necho "second-step" >>"$MV_TEST_LOG"\n' >"$C/ci/step2.sh"
git -C "$C" add -A; git -C "$C" commit -q -m steps; run_cell "$C" latest install
chk "[10] a step that reads its input does not swallow the steps after it" bash -c '
  [ "$(grep -E "operator-step|second-step" "$1" | tr "\n" " ")" = "operator-step second-step " ]' _ "$TMP/mv.log"
chk "[10] ... and it is given nothing to read" bash -c '[ -f "$1" ] && [ ! -s "$1" ]' _ "$TMP/mv.log.stdin"
mk_cell "$C" "$(printf 'steps: []\nerrors:\n  - {release: v0.9.5, shapes: [install], pattern: "boom", heading: "No such heading"}')"
run_cell "$C" latest install
chk "[10] an expected ERROR line whose heading does not exist: FAIL at step=steps" failed_at steps

# 6: the images a cell runs beside MikroView are pinned, as the project pins
# others: the digest the policy file records, so the two cannot drift apart.
node - "$REPO" <<'JS' || fail=1
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2];
let bad = 0;
const chk = (ok, l) => { console.log((ok ? 'ok - ' : 'FAIL - ') + l); if (!ok) bad++; };
const cell = fs.readFileSync(path.join(root, 'scripts/upgrade-cell.sh'), 'utf8');
const policy = JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'supply-chain/pins-policy.json'), 'utf8')));
for (const name of ['HELPER', 'PG_IMAGE']) {
  const ref = (cell.match(new RegExp(`^${name}=(\\S+)`, 'm')) || [])[1] || '';
  chk(/^[a-z]+:[\w.-]+@sha256:[0-9a-f]{64}$/.test(ref), `[6] ${name} is pinned by digest (${ref})`);
  chk(ref !== '' && policy.includes(`"${ref}"`), `[6] ${name} is the reference supply-chain/pins-policy.json records`);
}
process.exit(bad ? 1 : 0);
JS

# 4, 11, 18, 23, 33: the checks that read the log or the seeded data, on a
# made-up cell. The real log and the real data are a real cell's to show. The
# log lines are not typed here: they are taken out of the Go source, so they
# are always what the server says.
python3 -I - "$REPO" <<'PY' || fail=1
import contextlib, copy, importlib.util, io, json, os, re, sys, tempfile, types
sys.dont_write_bytecode = True
root = sys.argv[1]
def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, os.path.join(root, rel))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
checks = load("checks", "scripts/upgrade-cell-checks.py")
bad = 0
def chk(ok, label):
    global bad
    print(("ok - " if ok else "FAIL - ") + label)
    bad += 0 if ok else 1
def why(check, cell):
    """What the check refused the cell for; empty when it passed."""
    out = io.StringIO()
    cell.said = out
    try:
        with contextlib.redirect_stdout(out):
            check(cell)
    except checks.Failed as e:
        return str(e) or "refused"
    return ""

# ---- what the server says, read out of its source
TOKEN = re.compile(r'"(?:\\.|[^"\\])*"|`[^`]*`|\'(?:\\.|[^\'\\])*\'|//[^\n]*|/\*.*?\*/|[(),]|[^"`\'/(),]+|/', re.S)
def literal(tokens):
    """The text of a call's first argument, and what it is when not a text."""
    depth, text, other = 0, "", ""
    for i, t in enumerate(tokens):
        if t == "(":
            depth += 1
        elif t == ")":
            depth -= 1
            if depth == 0:
                break
        elif t == "," and depth == 1:
            break
        elif depth == 1 and t.strip() == "fmt.Sprintf" and not text:
            return literal(tokens[i + 1:])
        elif depth == 1 and t[0] in "\"`":
            text += t[1:-1].replace('\\"', '"') if t[0] == '"' else t[1:-1]
        elif depth == 1 and not t.startswith(("//", "/*")):
            other += t.strip()
    return text, other
def said(source, call=r"\.Warn"):
    """The format of every line the source logs with that call."""
    found = []
    tokens = [(m.start(), m[0]) for m in TOKEN.finditer(source)]
    for i, (at, t) in enumerate(tokens):
        if t != "(" or i == 0 or not re.search(call + "$", tokens[i - 1][1]):
            continue
        text, other = literal([u for _, u in tokens[i:]])
        if not text and re.fullmatch(r"\w+", other):
            # The line was put together in a variable first, in the same function.
            made = source.rfind(f"{other} := ", source.rfind("\nfunc ", 0, at) + 1, at)
            text = "".join(u[1:-1].replace('\\"', '"') for p, u in tokens if made < p < at and u[0] in "\"`") if made >= 0 else ""
        if text:
            found.append(text)
    return found
def line(text, level="WARN ", coloured=False):
    text = re.sub(r"%[-+#0-9.]*[a-zA-Z]", "x", text)
    if coloured:
        return f"\x1b[2m20:00:00\x1b[0m \x1b[33m{level}\x1b[0m storage      │ {text}"
    return f"20:00:00 {level} storage      │ {text}"
def source(rel):
    p = os.path.join(root, rel)
    return open(p, encoding="utf-8").read() if os.path.isfile(p) else ""
def server_says(rel, start, call=r"\.Warn"):
    for text in said(source(rel), call):
        if start in text:
            return text
    chk(False, f"[23] this test finds '{start}' in a log call of {rel}")
    return start

# ---- the table of warnings in the decision record
doc = source("docs/decisions/upgrade-matrix.md")
rows = re.findall(r"^\| `([^`]+\.go)` \| `([^`]+)` \| (\d+) \| (fails|harmless) \| ([^|]*?) \|$", doc, re.M)
files = sorted({r[0] for r in rows})
written = len(re.findall(r"^\| `[^`]+\.go` \|", doc, re.M))
chk(len(rows) > 20 and len(rows) == written, f"[23] every row of the table of warnings can be read ({len(rows)} of {written})")
chk(all(r[4] for r in rows), "[23] every row gives its reason")
# An error `backendFor` made is logged as it is, so its text is not in a Warn.
MADE_BY = {"internal/persist/migrate.go": r"(fmt\.Errorf|\.Warn)"}
for rel in ("main.go", "store_settings.go"):
    chk(".Warn(err.Error())" in source(rel), f"[23] {rel} logs a store's own error as a warning")
chk("persist: " in "".join(said(source("internal/persist/migrate.go"), r"fmt\.Errorf")), "[23] ... whose text begins 'persist: '")

def errors_cell(text, expected=()):
    return types.SimpleNamespace(errors=list(expected), log=lambda: "20:00:00 INFO  mikroview    │ up\n" + text + "\n")
def refused(text, expected=()):
    return why(checks.errors, errors_cell(text, expected))
phrases = tuple(getattr(checks, "STORE_LOST", ()))
fails = {r[1] for r in rows if r[3] == "fails"}
for p in sorted(fails - set(phrases)):
    chk(False, f"[23] STORE_LOST has '{p}', which the table says fails")
chk(not set(phrases) - fails, f"[23] STORE_LOST has nothing the table does not list as 'fails' ({sorted(set(phrases) - fails)})")
def lines_with(rel, phrase, text=None):
    return [t for t in said(source(rel) if text is None else text, MADE_BY.get(rel, r"\.Warn")) if phrase in t]
for rel, phrase, count, verdict, _ in rows:
    real = lines_with(rel, phrase)
    chk(len(real) == int(count), f"[23] {rel} says '{phrase}' in {count} log call(s) (found {len(real)})")
    for text in real:
        if verdict == "fails":
            chk(refused(line(text)) and refused(line(text, coloured=True)), f"[23] '{phrase}' ({rel}) fails, plain and coloured")
        else:
            chk(not refused(line(text)), f"[23] '{phrase}' ({rel}) is harmless and passes")

# The guard: a warning in those files that reads like lost data is in the table.
LOST = re.compile(r"(could not|cannot|did not|will not|not) (be )?(read|open|load|restor|import|decod|decrypt|unseal|pars|mov|migrat|adopt|list|recover|finish|used?\b)"
                  r"|unreadable|\bcold\b|\bskipping\b|\bdropp(ed|ing)\b|\blost\b|\bmissing\b|holds data but", re.I)
def unlisted(rel, text=None):
    known = [r[1] for r in rows if r[0] == rel]
    return [t for t in said(source(rel) if text is None else text, MADE_BY.get(rel, r"\.Warn"))
            if LOST.search(t) and not any(p in t for p in known)]
for rel in files:
    new = unlisted(rel)
    chk(not new, f"[23] {rel}: every warning about data that was not read, restored or moved is in the table"
        + "".join(f"\n    not listed: {t[:160]}" for t in new))
# ... and that these two tests can fail:
for rel in files:
    text = source(rel)
    chk(len(unlisted(rel, text + '\nfunc f() { log.Warn(fmt.Sprintf("the beacon list %s could not be restored: %v", p, err)) }\n')) == 1,
        f"[23] a new warning in {rel} is noticed")
vault = source("internal/backupvault/vault.go")
phrase = "was missing at start-up: rebuilt it from backup files on disk"
chk(not lines_with("internal/backupvault/vault.go", phrase, vault.replace("was missing at start-up: rebuilt", "was gone at start-up: rebuilt") + f"\n// {phrase}\n"),
    "[23] a log line that was reworded is noticed, though a comment still has the old words")

chk(refused(line(server_says("main.go", "invalid configuration:", r"\.Error"), "ERROR")), "[23] an ERROR line fails")
version = server_says("internal/snapshot/load.go", "schema version")
chk(not refused(line(version), ["skipping snapshot .* schema version"]), "[23] a listed line passes, a warning as much as an error")
def let_through(check, text, expected):
    """Which of the lines the check printed, when it passed."""
    cell = errors_cell("\n".join(text), expected)
    got = why(check, cell)
    out = "" if got else cell.said.getvalue()
    return [l for l in text if l.split("│ ")[1] in out]
stopped = line(server_says("main.go", "invalid configuration:", r"\.Error"), "ERROR")
ordinary = line(server_says("storage.go", "this only separates your data from this host"))
for text, pattern, what in ((stopped, "invalid configuration", "an ERROR line"), (line(version), "skipping snapshot .* schema version", "a warning about lost data"),
                            (ordinary, "separates your data", "an ordinary warning")):
    chk(let_through(checks.errors, [text], [pattern]) == [text], f"[23] {what} that an exception lets through is printed")
chk(let_through(checks.errors, [stopped, line(version), ordinary], ["invalid configuration", "schema version"]) == [stopped, line(version)],
    "[23] ... each of them, and not a warning that no exception names")
for rel, start in (("storage.go", "this only separates your data from this host"), ("internal/blocklist/blocklist.go", "initial fetch failed")):
    chk(not refused(line(server_says(rel, start))), f"[23] an ordinary warning passes ('{start}')")

# ---- 33: the warm-restart snapshot
warm = server_says("snapshot.go", "warm start from", r"\.Info")
none = server_says("snapshot.go", "no snapshot -- cold start", r"\.Info")
off = server_says("snapshot.go", "warm-restart snapshots are off: no history.keyFile", r"\.Info")
chk(warm.endswith("restored %s, cold %s") and re.search(r'strings\.Join\(names, "\+"\)', source("snapshot.go")) and 'return "nothing"' in source("snapshot.go"),
    "[33] this test knows how the server writes the parts it restored")
parts = [re.search(r'(?:snapshotPartName = |Name\(\) string \{ return )"(\w+)"', source(f))[1]
         for f in ("internal/store/snapshot.go", "internal/device/snapshot.go", "snapshot.go")]
chk(parts == ["store", "devices", "engine"], f"[33] the server's snapshot parts are store, devices and engine ({parts})")
def started(restored, cold):
    return line(warm.replace("restored %s, cold %s", f"restored {restored}, cold {cold}"), "INFO ")
snapshot = getattr(checks, "snapshot", None)
chk(snapshot is not None and snapshot in checks.CHECKS, "[33] upgrade-cell-checks.py has the check `snapshot` and runs it")
def came_back(text, expected=()):
    cell = errors_cell(text, expected)
    return (why(snapshot, cell) if snapshot else None), cell
NOT_BUILT = "there is no such check"
def cold(text, label, expected=()):
    got = came_back(text, expected)[0]
    chk(bool(got), f"[33] {label} fails" + (f" ({NOT_BUILT})" if got is None else ""))
def fine(text, label, expected=()):
    got, cell = came_back(text, expected)
    chk(got == "", f"[33] {label} passes" + (f" ({NOT_BUILT})" if got is None else f" ({got})" if got else ""))
    return cell
fine(started("store+devices+engine", "nothing"), "a warm start with all three parts")
fine(re.sub("INFO ", "\x1b[32mINFO \x1b[0m", started("store+devices+engine", "nothing")), "... in a coloured log")
cold(line(none, "INFO "), "'no snapshot -- cold start'")
cold(started("nothing", "store+devices+engine"), "a warm start that restored nothing")
for gone in ("store", "devices", "engine"):
    cold(started("+".join(p for p in ("store", "devices", "engine") if p != gone), gone), f"a warm start with {gone} left cold")
cold(line(off, "INFO "), "'warm-restart snapshots are off'")
cold("20:00:00 INFO  mikroview    │ up", "a log that says nothing about a snapshot")
# The line as the server prints it: each verb of the format gets a value.
def filled(text, *values):
    values = list(values)
    done = re.sub(r"%[-+#0-9.]*([a-zA-Z])", lambda m: f'"{values.pop(0)}"' if m[1] == "q" else str(values.pop(0)), text)
    assert not values, text
    return done
name = lambda what: re.search(rf'{what}\s*= "([^"]+)"', source("internal/snapshot/snapshot.go"))[1]
FILE, OLDER = (f"{name('filePrefix')}{stamp}{name('fileSuffix')}" for stamp in ("20260101T100000Z", "20260101T090000Z"))
START = line(filled(none, "/var/lib/mikroview/snapshots"), "INFO ")
def version_of(file, was=1): return line(filled(version, file, was, 2))
FORMAT = version_of(FILE)
def reason(start, *values): return line(filled(server_says("internal/snapshot/load.go", start), FILE, *values))
open_error = re.search(r'"(retention: did not decrypt[^"]*?)(?:: %w)?"', source("internal/retention/seal.go"))[1]
envelope = re.search(r'"(retention: unsupported sealed-document version %d)"', source("internal/retention/seal.go"))[1]
raw = [text for text in said(source("internal/snapshot/load.go")) if text == "skipping snapshot %s: %v"]
chk(len(raw) == 2, f"[33] the server gives a read error and a decrypt error as they are (found {len(raw)} of 2)")
OTHER = {
    "that could not be read from disk": line(filled(raw[0], FILE, f"open /var/lib/mikroview/snapshots/{FILE}: permission denied")),
    "that did not decrypt": line(filled(raw[1], FILE, open_error)),
    "sealed in another version": line(filled(raw[1], FILE, filled(envelope, 2))),
    "that is damaged": reason("not readable as a snapshot", "unexpected end of JSON input"),
    "without a time": reason("no taken time"),
    "from the future": reason("ahead of this host's clock", "2026-01-02T10:00:00Z"),
    "that expired": reason("starting those counters cold", "25h0m0s")}
# What the plan file tells the next author to write.
plan = source("ci/upgrade-matrix.yml")
def advised(start):
    found = re.search(rf'^# +"({start}[^"]*)"', plan, re.M)
    chk(bool(found), f"[33] ci/upgrade-matrix.yml shows a pattern that begins '{start}'")
    return found[1] if found else "^$"
BY_VERSION, BY_ID, WIDE = advised("skipping snapshot"), advised("holds state for"), "skipping snapshot|no snapshot -- cold start|warm start from|restoring "
def passes_through(text, label, expected):
    got, cell = came_back("\n".join(text), expected)
    chk(got == "", f"[33] {label} passes" + (f" ({got})" if got else ""))
    out = cell.said.getvalue()
    chk(got == "" and all(l.split("│ ")[1] in out for l in text), f"[33] ... and each line let through is printed ({label})")
passes_through([FORMAT, START], "a cold start whose reason, another snapshot version, is listed", [BY_VERSION])
passes_through([FORMAT, version_of(OLDER), START], "... with two old snapshots passed over", [BY_VERSION])
cold("\n".join([FORMAT, START]), "a cold start for the version that nothing lists")
cold("\n".join([FORMAT, START]), "... for which only 'no snapshot -- cold start' is listed", ["no snapshot -- cold start"])
cold("\n".join([FORMAT, version_of(OLDER, 0), START]), "... with a second snapshot whose version the pattern does not match", [BY_VERSION])
for pattern in ("no snapshot -- cold start", "skipping snapshot .* schema version|no snapshot -- cold start", WIDE):
    cold(START, f"a cold start without a reason in the log, with '{pattern}' listed", [pattern])
for what, warned in OTHER.items():
    cold("\n".join([warned, START]), f"a cold start for a snapshot {what}, with every line listed", [WIDE])
    cold("\n".join([FORMAT, warned, START]), f"... beside one of another version, with every line listed ({what})", [WIDE])
cold(started("nothing", "store+devices+engine"), "a warm start that restored nothing, with every line listed", [WIDE])
part = server_says("internal/snapshot/load.go", "that part starts cold")
for gone in ("store", "devices", "engine"):
    left = started("+".join(p for p in ("store", "devices", "engine") if p != gone), gone)
    cold(left, f"a warm start with {gone} left cold without a word, with every line listed", [WIDE])
    cold("\n".join([line(filled(part, gone, FILE, "unexpected end of JSON input")), left]), f"a warm start whose {gone} refused its data, with every line listed", [WIDE])

# ... and a definition's state that was dropped, though `engine` came back
WARM = started("store+devices+engine", "nothing")
DROPPED = [server_says("internal/engine/engine_export.go", start, r"\.Info") for start in ("which is not registered", "which no longer carries state")]
chk(len([l for l in said(source("internal/engine/engine_export.go"), r"\.Info") if "skipping" in l]) == 2
    and not said(source("internal/store/snapshot.go"), r"\.Info") + said(source("internal/device/snapshot.go"), r"\.Info"),
    "[33] these two are the only lines at INFO that say part of a snapshot was dropped")
chk("port_scan" in BY_ID and re.search(r'TypePortScan\s+Type = "port_scan"', source("internal/flags/store.go")), "[33] the pattern the plan file shows names a real detector")
OWN = "3f2a9c1e5b7d4860"
for text in DROPPED:
    short = text.split("definition %q, ")[1].split(" -- ")[0]
    lost, other, own = (line(filled(text, i), "INFO ") for i in ("port_scan", "rule_spike", OWN))
    pattern = f"holds state for definition .port_scan., {short}"
    cold("\n".join([lost, WARM]), f"a definition '{short}'")
    cold("\n".join([lost.replace("INFO ", "\x1b[32mINFO \x1b[0m"), WARM]), "... in a coloured log")
    got, cell = came_back("\n".join([lost, WARM]), [pattern])
    chk(got == "", f"[33] a definition '{short}', listed by its id, passes" + (f" ({got})" if got else ""))
    chk(got == "" and lost.split("│ ")[1] in cell.said.getvalue(), f"[33] ... and the line let through is printed ('{short}')")
    cold("\n".join([other, WARM]), f"a definition '{short}' where another one is listed", [pattern])
    cold("\n".join([lost, other, WARM]), f"two definitions '{short}' of which one is listed", [pattern])
    cold("\n".join([own, WARM]), f"an operator's own definition '{short}', with a pattern that names none", ["engine state snapshot holds state"])
    cold("\n".join([lost, WARM]), f"a shipped definition '{short}', with a pattern that names none", ["engine state snapshot holds state"])
cold("\n".join([line(filled(DROPPED[1], "port_scan"), "INFO "), WARM]), "a definition that no longer keeps state, listed as one that is not registered", [BY_ID])

# ---- 23, 11: a `docker logs` that failed, and text cut before it is scrubbed
with tempfile.TemporaryDirectory() as tmp:
    with open(os.path.join(tmp, "docker"), "w") as f:
        f.write('#!/bin/sh\necho "20:00:00 INFO  mikroview    | up"\necho "$FAKE_STDERR" >&2\nexit "$FAKE_RC"\n')
    os.chmod(f.name, 0o755)
    os.environ.update(PATH=tmp + ":" + os.environ["PATH"], FAKE_RC="1", FAKE_STDERR="Error response from daemon: can not get logs from container")
    cell = types.SimpleNamespace(name="mv-x", errors=[], oldVersion="v0.9.0", candidate="x")
    cell.log = lambda: checks.Cell.log(cell)
    for check in (checks.no_setup_code, checks.errors, snapshot):
        got = why(check, cell) if check else ""
        chk("logs" in got, f"[23] {check.__name__ if check else 'snapshot'} fails when Docker does not hand over the log ({' '.join(got.split()) or 'it passed'})")
    os.environ["FAKE_RC"] = "0"
    chk("INFO" in cell.log() and "daemon" in cell.log(), "[23] a log Docker hands over is read whole, both streams")
    # A made-up password that begins before the last 200 characters.
    secret = "c0de" * 8
    os.environ.update(FAKE_RC="1", FAKE_STDERR=f"cannot connect to postgres://mikroview:{secret}@192.0.2.10:5432/db " + "x " * 80)
    try:
        checks.docker("exec")
        got = ""
    except checks.Failed as e:
        got = str(e)
    chk(secret in got, "[11] the checks hand over a tool's error whole, for the cell to scrub: half a password is not recognised")

# ---- 18: the records `kept` compares entry by entry
S = checks.session
def entry(n, action, target, **more):
    return {"id": n, "timestamp": f"2026-01-01T10:00:{n:02d}.123456789Z", "actor": S.FIXTURE_ADMIN, "action": action, "target": target, **more}
AUDIT = [entry(1, "entity.upsert", "host " + S.HOST_IP, detail="upgrade-fixture-host"), entry(2, "definition.create", "upgrade-fixture-watch"),
         entry(3, "device.created", S.DECLARED_ROUTER_ID), entry(4, "hosts.mark", f"{S.IFACE}|{S.HOST_IP}")]
def value(name, first="2026-01-01T10:00:02.5Z", last="2026-01-01T10:00:02.5Z"):
    return {"value": name, "firstSeen": first, "lastSeen": last}
SEEN = {"proto": [value("tcp")], "interface": [value("bridge1"), value("ether1")]}
BEFORE, MOVED, LATE = "2026-01-01T10:00:02.5Z", "2026-01-01T10:59:59Z", "2026-01-01T11:00:00Z"
# The answers as internal/api gives them: the seed's own entry, and one more, so
# that a short list is not an empty one.
def mac(address, ip, **more): return {"mac": address, "firstSeen": BEFORE, "lastSeen": BEFORE, "lastIp": ip, **more}
def rule(label, **more): return {"rule": label, "firstSeen": BEFORE, "lastSeen": BEFORE, "count": 2, **more}
def flow(port, **more):
    return {"key": f"{S.HOST_IP}|{S.DEST_IP}|{port}|TCP", "srcIp": S.HOST_IP, "dstIp": S.DEST_IP, "port": port, "proto": "TCP",
            "count": 2, "firstSeenToday": 1767261602500, "outcome": "accept", **more}
def off(*lines, at=1767261603000):  # 2026-01-01T10:00:03Z
    return {"config": {"days": 3, "of": 14}, "generatedAt": at, "count": len(lines), "lines": list(lines), "hostQuietAfterMs": 86400000}
def use(*rules, since="2026-01-01T09:59:00.25Z"): return {"rules": list(rules), "recordingSince": since}
MACS = [mac(S.HOST_MAC, S.HOST_IP), mac("aa:bb:cc:00:ff:11", "192.0.2.41")]
RULES = use(rule("upgrade-fixture"), rule("other"))
BASELINE = off(flow(443), flow(444))
STEPS = [{"step": 2, "receipt": "enrolled at 192.0.2.10", "at": BEFORE}, {"step": 3, "receipt": "1 of 1 events carried a decoded action", "at": BEFORE}]
# The seeded items, with the fields internal/api gives them at the seed.
EARLY = "2026-01-01T09:59:30.25Z"
ACCEPTED = "192.0.2.10"
def account(n, username, role, **more):
    return {"id": f"user-{n}", "username": username, "role": role, "createdAt": EARLY, "lastLogin": EARLY, "hasLocalPassword": True, "sso": False,
            "hasTOTP": role == "admin", "passkeyCount": 0, "heldForPasskey": False, **more}
SEEDED = {
    "admin": account(1, S.FIXTURE_ADMIN, "admin"), "viewer": account(2, S.FIXTURE_VIEWER, "viewer"),
    "token": {"id": "tok-1", "name": "upgrade-fixture-token", "kind": "api", "createdAt": EARLY},
    "entity": {"type": "host", "key": S.HOST_IP, "label": "upgrade-fixture-host", "tags": ["fixture"]},
    "watchlist": {"id": "watch-1", "name": "upgrade-fixture-watch", "intent": "expectation", "kind": "declarative", "enabled": True,
                  "params": {"sourceIp": S.HOST_IP, "ports": [443], "createdAt": EARLY}, "paramSchema": [{"name": "ports"}], "provenance": {"origin": "custom"},
                  "available": True, "replay": {"known": True, "replayable": True}, "coverage": "unknown",
                  "expectation": {"id": "watch-1", "name": "upgrade-fixture-watch", "source": {"ip": S.HOST_IP}, "ports": [443], "createdAt": EARLY}},
    "flag": {"id": f"new_device:{S.HOST_MAC}", "type": "new_device", "target": S.HOST_MAC, "detail": f"first traffic seen from MAC {S.HOST_MAC} (source IP {S.HOST_IP})", "count": 2,
             "firstSeen": BEFORE, "lastSeen": BEFORE, "cleared": False},
    "coverage": {"key": "upgrade-fixture-boundary", "reason": "upgrade-fixture-coverage-reason", "declaredBy": S.FIXTURE_ADMIN, "declaredAt": BEFORE},
    "host": {"key": f"{S.IFACE}|{S.HOST_IP}", "iface": S.IFACE, "ip": S.HOST_IP, "firstSeen": BEFORE, "lastSeen": BEFORE, "events": 2,
             "mark": {"kind": "intended", "reason": "upgrade-fixture-host-reason", "by": S.FIXTURE_ADMIN, "at": BEFORE}},
    "router": {"id": S.DECLARED_ROUTER_ID, "name": S.DECLARED_ROUTER_ID, "sourceIp": ACCEPTED, "configured": False, "firstSeen": BEFORE, "lastSeen": BEFORE,
               "eventCount": 2, "acceptedIp": ACCEPTED, "enrolledAt": EARLY, "registeredAt": EARLY, "status": "live", "nameSource": "config",
               "enrolment": {"pending": False}},
    "memory": {"maxMemory": S.CHANGED_MAX_MEMORY, "min": 1, "max": 2, "hostTotal": 3, "bytesPerEvent": 4, "resident": 5, "stored": True}}
MANIFEST = {
    "adminUsername": S.FIXTURE_ADMIN, "viewerUsername": S.FIXTURE_VIEWER, "apiTokenName": "upgrade-fixture-token",
    "entity": {k: SEEDED["entity"][k] for k in ("type", "key", "label")}, "watchlist": {"name": "upgrade-fixture-watch", "ports": [443]},
    "flag": {"type": "new_device", "target": S.HOST_MAC}, "coverage": {k: SEEDED["coverage"][k] for k in ("key", "reason")},
    "hostMark": {"key": SEEDED["host"]["key"], "kind": "intended", "reason": "upgrade-fixture-host-reason"},
    "declaredRouter": {"id": S.DECLARED_ROUTER_ID, "sourceIp": ACCEPTED}, "setting": {"name": "store.maxMemory", "value": S.CHANGED_MAX_MEMORY},
    "seeded": SEEDED, "audit": AUDIT, "seenValues": SEEN,
    "macs": MACS, "ruleUse": RULES, "baseline": BASELINE, "setupWitnesses": STEPS}
def lists(items):
    """Each list the API answers with; one more entry stands before the seed's."""
    some = lambda item, **other: [e for e in ({**SEEDED[item], **other}, items[item]) if e is not None]
    return {
        "/api/auth/users": [u for u in (items["admin"], items["viewer"]) if u is not None],
        "/api/tokens": {"tokens": some("token", id="tok-0", name="other")}, "/api/entities": {"entities": some("entity", key="192.0.2.77", label="other")},
        "/api/definitions": {"definitions": some("watchlist", id="watch-0", name="other")},
        "/api/flags": {"flags": some("flag", id="new_device:other", target="aa:bb:cc:00:ff:11")},
        "/api/coverage/declarations": {"declarations": some("coverage", key="other")}, "/api/hosts": {"hosts": some("host", key="ether1|192.0.2.77")},
        "/api/devices": {"devices": some("router", id="core-router", acceptedIp="")}, "/api/stats": {"memory": items["memory"] or {}}}
def kept(audit=AUDIT, seen=SEEN, macs=MACS, rules=RULES, baseline=BASELINE, steps=STEPS, now=None, log=WARM, expected=()):
    answers = {
        **lists({**SEEDED, **(now or {})}), "/api/audit": {"entries": audit, "hasMore": False}, "/api/seen-values": {"fields": seen},
        "/api/devices/macs": {"macs": macs}, "/api/rules": rules, "/api/baseline/off": baseline,
        "/api/setup/status": {"instance": {}, "sources": [], "devices": [], "pushKinds": [], "marks": [], "witnesses": steps}}
    m = {k: v for k, v in MANIFEST.items() if v is not None}
    cell = types.SimpleNamespace(manifest=m, admin=types.SimpleNamespace(get=lambda path: copy.deepcopy(answers[path.partition("?")[0]])),
                                 errors=list(expected), log=lambda: log + "\n")
    cell.item = types.MethodType(checks.Cell.item, cell)
    try:
        return why(checks.kept, cell)
    except KeyError as e:  # the cell fails on this too, with this detail
        return f"KeyError: {e}"
later = entry(9, "auth.login", "a", actor="a", timestamp="2026-01-01T11:00:00Z")
def loses(label, **case):
    got = kept(**case)
    chk(bool(got), f"[18] {label} fails" + ("" if got else " (it passed)"))
def keeps(label, **case):
    got = kept(**case)
    chk(not got, f"[18] {label} passes" + (f" ({got})" if got else ""))
keeps("an update that kept everything")
loses("an audit log that opened empty", audit=[])
loses("an audit log that opened empty and has entries of after the update", audit=[later])
loses("one audit entry gone", audit=AUDIT[:1] + AUDIT[2:])
for field, other in (("target", "x"), ("actor", "x"), ("action", "x"), ("timestamp", "2026-01-01T10:59:59Z"), ("detail", "x")):
    loses(f"an audit entry whose {field} changed", audit=[{**AUDIT[0], field: other}] + AUDIT[1:])
keeps("a new audit entry, and a field a new release added", audit=[{**e, "origin": "web"} for e in AUDIT] + [later])
loses("seen values that opened empty", seen={"proto": [], "interface": []})
loses("a seen field gone", seen={"proto": SEEN["proto"]})
loses("one seen value gone", seen={**SEEN, "interface": SEEN["interface"][:1]})
loses("a seen value first seen after the update", seen={**SEEN, "proto": [value("tcp", first="2026-01-01T11:00:00Z")]})
keeps("a last-seen time that moved, either way", seen={"proto": [value("tcp", last="2026-01-01T11:00:00Z")],
      "interface": [value("bridge1", last="2026-01-01T09:59:30Z"), value("ether1")]})
keeps("a new seen value and a new seen field", seen={"proto": [value("udp")] + SEEN["proto"], "interface": SEEN["interface"], "service": [value("https")]})

def with_(entry, **more): return {**entry, **more}
def without(entry, field): return {k: v for k, v in entry.items() if k != field}
def each_changed(what, argument, whole, entry, others, fields):
    for field, other in fields:
        for state, now in ((f"whose {field} changed", with_(entry, **{field: other})), (f"without its {field}", without(entry, field))):
            loses(f"a {what} {state}", **{argument: whole(now, *others)})
some = lambda *entries: list(entries)
loses("a MAC registry that opened empty", macs=[])
loses("one MAC gone", macs=MACS[1:])
loses("a MAC registry that opened empty and has a MAC of after the update", macs=[mac("aa:bb:cc:00:ff:12", "192.0.2.42")])
each_changed("MAC", "macs", some, MACS[0], MACS[1:], (("firstSeen", LATE), ("lastIp", "192.0.2.99")))
keeps("a MAC that was seen again, a new MAC and a new field", macs=[with_(m, lastSeen=LATE, vendor="x") for m in MACS] + [mac("aa:bb:cc:00:ff:12", "192.0.2.42")])
R = RULES["rules"]
loses("rule use that opened empty", rules=use(since=LATE))
loses("rule use that lost its rules but not its start", rules=use())
loses("one rule gone", rules=use(R[0]))
loses("rule use that says it began after the update", rules=use(*R, since=LATE))
loses("rule use that no longer says since when", rules=use(*R, since=None))
loses("a rule counted again from the start", rules=use(rule("upgrade-fixture", count=1), R[1]))
each_changed("rule", "rules", use, R[0], R[1:], (("firstSeen", LATE),))
loses("a rule without its count", rules=use(without(R[0], "count"), R[1]))
keeps("a rule that logged again, a new rule and a new field", rules=use(*[with_(r, count=3, lastSeen=LATE, chain="x") for r in R], rule("new")))
B = BASELINE["lines"]
loses("a baseline that opened empty", baseline=off())
loses("one baseline line gone", baseline=off(B[1]))
loses("a baseline line counted again from the start", baseline=off(flow(443, count=1), B[1]))
loses("a baseline line without its count", baseline=off(without(B[0], "count"), B[1]))
each_changed("baseline line", "baseline", off, B[0], B[1:], (("srcIp", "192.0.2.99"), ("dstIp", "198.51.100.99"), ("port", 445), ("proto", "UDP"),
             ("firstSeenToday", 1767265200000), ("outcome", "drop")))
keeps("a baseline line seen again, a new line, a new field and another setting", baseline={**off(*[with_(l, count=3, iface="x") for l in B], flow(445), at=1767261700000),
      "config": {"days": 4, "of": 20}, "hostQuietAfterMs": 1})
chk("the day changed" not in kept(baseline=off()), "[18] a baseline lost on the same day is not put down to midnight")
midnight = kept(baseline=off(at=1767312001000))  # 2026-01-02T00:00:01Z
chk("the day changed" in midnight, f"[18] a baseline that is empty because it is past midnight fails, and says that the day changed ({midnight or 'it passed'})")
loses("setup state that opened empty", steps=[])
loses("one finished setup step gone", steps=STEPS[:1])
loses("setup steps the server noted again after a loss", steps=[with_(s, at=LATE) for s in STEPS])
each_changed("setup step", "steps", some, STEPS[0], STEPS[1:], (("receipt", "enrolled at 192.0.2.99"), ("at", MOVED)))
keeps("a new finished setup step and a new field", steps=[with_(s, by="x") for s in STEPS] + [{"step": 4, "receipt": "arrived: x", "at": LATE}])
# The seeded items (the table "The seeded items"): what must be the same, with
# another value for each, and what may move. A field the seed does not have must
# not appear.
EXPECTATION = {"id": "watch-9", "name": "x", "source": {"ip": "192.0.2.99"}, "destIp": "192.0.2.99", "ports": [443, 444], "sourceList": {"device": "d", "list": "l"},
               "invert": True, "observing": True, "includeStructuralNoise": True, "permitted": [{"destIp": "192.0.2.99", "port": 1}],
               "window": {"from": "22:00", "to": "06:00"}, "boundary": {"chain": "forward"}, "createdAt": LATE}
ACCOUNT = {"id": "user-9", "username": "x", "role": "x", "createdAt": LATE, "hasLocalPassword": False, "sso": True, "hasTOTP": None, "passkeyCount": 1}
SAME = {
    "admin": ACCOUNT, "viewer": ACCOUNT,
    "token": {"id": "tok-9", "name": "x", "kind": "ingest", "device": "x", "createdAt": LATE, "expiresAt": LATE},
    "entity": {"type": "x", "key": "x", "label": "x", "tags": []},
    "watchlist": {"id": "watch-9", "name": "x", "description": "x", "intent": "detection", "kind": "programmatic", "enabled": False, "scope": {"ports": [1]},
                  "params": {"ports": [443], "createdAt": EARLY}, "provenance": {"origin": "shipped"}, "available": False, "family": "scan", "detection": {"window": "1m"},
                  "expectation": None},
    "flag": {"id": "x", "type": "x", "target": "x", "detail": "", "firstSeen": LATE, "cleared": True, "clearedAt": LATE, "confidence": 0, "reputationFloor": 1,
             "reputation": {"abuseScore": 1}, "country": "XX", "evidence": {"ports": [443]}, "provisional": True, "size": 1, "expectedSize": 1, "verdict": "expected",
             "verdictBy": "x", "verdictAt": LATE, "note": "x", "priorVerdict": "expected", "priorVerdictAt": LATE, "priorNote": "x"},
    "coverage": {"key": "x", "reason": "x", "declaredBy": "x", "declaredAt": LATE},
    "host": {"key": "x", "iface": "x", "ip": "192.0.2.99", "label": "x", "firstSeen": LATE, "mark": None},
    "router": {"id": "x", "name": "x", "configured": True, "acceptedIp": "192.0.2.99", "enrolledAt": LATE, "registeredAt": LATE, "firstSeen": LATE},
    "memory": {"maxMemory": 1, "stored": False}}
IN_ITEM = {("watchlist", "expectation"): EXPECTATION, ("host", "mark"): {"kind": "dismissed", "reason": "x", "by": "x", "at": LATE}}
SAID_AS = {"acceptedIp": "address", "maxMemory": "setting"}
FOUND_BY = {"username", "name", "type", "key", "target"}  # the check may look for the item by these, and then says that it is not there
def item_loses(item, field, label, now):
    got = kept(now={item: now})
    chk(bool(got) and (field in got or SAID_AS.get(field, field) in got or field in FOUND_BY or (item, field) == ("router", "id")),
        f"[18] the seeded {item} {label} fails and names the field" + ("" if not got else f" ({got})") + ("" if got else " (it passed)"))
def every_field(item, held, others, whole, inside=""):
    for field, other in others.items():
        if field not in held:
            item_loses(item, field, f"with {inside}{field}, which it did not have,", whole({**held, field: other}))
            continue
        if other is None and isinstance(held[field], bool):
            other = not held[field]
        if other is not None:
            item_loses(item, field, f"whose {inside}{field} changed", whole({**held, field: other}))
        if inside or not (field in FOUND_BY or (item, field) == ("router", "id")):  # the API always gives those
            item_loses(item, field, f"without its {inside}{field}", whole(without(held, field)))
for item, others in SAME.items():
    if item != "memory":
        loses(f"the seeded {item} gone", now={item: None})
    every_field(item, SEEDED[item], others, lambda now: now)
for (item, field), others in IN_ITEM.items():
    every_field(item, SEEDED[item][field], others, lambda now: {**SEEDED[item], field: now}, f"{field}'s ")
for item, field in (("flag", "count"), ("host", "events"), ("router", "eventCount")):
    item_loses(item, field, f"whose {field} began again", {**SEEDED[item], field: 1})
    item_loses(item, field, f"without its {field}", without(SEEDED[item], field))
W, F = SEEDED["watchlist"], SEEDED["flag"]
loses("a watchlist entry without its source address, inverted and switched off",
      now={"watchlist": {**W, "enabled": False, "expectation": {**without(W["expectation"], "source"), "invert": True}}})
loses("a flag that was cleared, without its detail and first seen after the update",
      now={"flag": {**F, "cleared": True, "clearedAt": LATE, "detail": "", "firstSeen": LATE}})
MOVES = {
    "admin": {"lastLogin": LATE, "heldForPasskey": True, "holds": ["x"]}, "viewer": {"lastLogin": LATE}, "token": {"lastUsedAt": LATE}, "entity": {},
    "watchlist": {"paramSchema": [], "replay": {"known": False}, "structure": {"window": "1m"}, "dispatch": {"alwaysConsulted": True}, "distance": {"x": {}},
                  "coverage": "covered", "learning": {"keys": 1},
                  "expectation": {**W["expectation"], "observed": [{"port": 1}], "nights": [{}], "ring": {"at": 1}, "silentOccurrences": [LATE]}},
    "flag": {"lastSeen": LATE, "count": 3}, "coverage": {}, "host": {"lastSeen": LATE, "events": 3},
    "router": {"lastSeen": LATE, "eventCount": 3, "sourceIp": "", "status": "stale", "nameSource": "entity", "setup": {"x": 1}, "loggingLeftovers": [{}],
               "multihomedCandidates": ["x"], "routerosVersion": "7.20", "routerosStanding": "current", "enrolment": {"pending": True, "expiresAt": LATE}},
    "memory": {"min": 9, "max": 9, "hostTotal": 9, "bytesPerEvent": 9, "resident": 9}}
for item, moved in MOVES.items():
    keeps(f"the seeded {item} with only what may change, and a field a new release added", now={item: {**SEEDED[item], **moved, "addedLater": "x"}})
# The router's first line and count live in the snapshot alone.
ZERO = "0001-01-01T00:00:00Z"
fresh = {**SEEDED["router"], "sourceIp": "", "firstSeen": ZERO, "lastSeen": ZERO, "eventCount": 0, "status": "never_seen"}
CAUSE = FORMAT + "\n" + START
loses("a router first seen after the update, though the snapshot came back", now={"router": fresh})
loses("... after a cold start that nothing lists", now={"router": fresh}, log=CAUSE)
loses("... after a cold start without a reason, with every line listed", now={"router": fresh}, log=START, expected=[WIDE])
loses("... after a warm start without `devices`, with every line listed", now={"router": fresh}, log=started("store+engine", "devices"), expected=[WIDE])
keeps("a router first seen after the update, after a cold start that is listed with its reason", now={"router": fresh}, log=CAUSE, expected=[BY_VERSION])
loses("a router that lost its address, after a cold start that is listed with its reason", now={"router": {**fresh, "acceptedIp": ""}}, log=CAUSE, expected=[BY_VERSION])
def manifest_loses(label, **other):
    global MANIFEST
    saved, MANIFEST = MANIFEST, {**MANIFEST, **other}
    loses(label)
    MANIFEST = saved
manifest_loses("a session that recorded no seeded items", seeded=None)
manifest_loses("a session that recorded an empty list of seeded items", seeded={})
for item in SEEDED:
    manifest_loses(f"a session that did not record the seeded {item}", seeded=without(SEEDED, item))
    manifest_loses(f"a session that recorded an empty {item}", seeded={**SEEDED, item: {}})
for what, name in (("audit log", "audit"), ("seen values", "seenValues"), ("MACs", "macs"), ("rule use", "ruleUse"), ("baseline", "baseline"), ("setup steps", "setupWitnesses")):
    states = [("no", None), ("an empty", type(MANIFEST[name])())]
    states += {"ruleUse": [("a start time but no", use())], "baseline": [("no line in its", off())]}.get(name, [])
    for state, held in states:
        m = {**MANIFEST, name: held}
        saved, MANIFEST = MANIFEST, m
        loses(f"a session that recorded {state} {what}")
        MANIFEST = saved

# ... and what the session records of them, against a stand-in server
MADE_UP = "made-up-token-value"
def session_run(router, keep):
    s = load("session_under_test", "scripts/upgrade-fixture-session.py")
    log, asked = [], []
    # The line sent takes a moment to show: each of these answers without it first.
    status = lambda steps: {"instance": {}, "sources": [], "devices": [], "pushKinds": [], "marks": [], "witnesses": steps}
    slow = {"/api/devices/macs": [{"macs": MACS[1:]}, {"macs": MACS}], "/api/rules": [use(R[1]), RULES],
            "/api/baseline/off": [off(), BASELINE], "/api/setup/status": [status([]), status(STEPS[:1]), status(STEPS)]}
    # The setting and the mark are the seed's last changes: before them the answers lack them.
    def seeded(path):
        done = {e["target"] for e in log}
        items = {**SEEDED, "memory": SEEDED["memory"] if "/api/settings/store" in done else {**SEEDED["memory"], "maxMemory": 1, "stored": False},
                 "host": SEEDED["host"] if any(p.endswith("/mark") for p in done) else without(SEEDED["host"], "mark")}
        return lists(items)[path]
    slow["/api/flags"] = [lists({**SEEDED, "flag": None})["/api/flags"], lists(SEEDED)["/api/flags"]]
    class API:
        def __init__(self, base): self.cookies = {}
        def did(self, method, path): log.append(entry(len(log) + 1, method, path))
        def _req(self, method, path, body=None): return 200, json.dumps({"secret": "A" * 16}).encode(), {}
        def post(self, path, body, ok=()):
            self.did("POST", path)
            return {"token": "x", "value": MADE_UP}
        def put(self, path, body, ok=()):
            self.did("PUT", path)
            return {}
        def get(self, path):
            path = path.partition("?")[0]
            asked.append(path)
            if path in slow:
                return copy.deepcopy(slow[path].pop(0) if len(slow[path]) > 1 else slow[path][0])
            own = {"/api/devices/refused": [{"ip": ACCEPTED}], "/api/audit": {"entries": log, "hasMore": False}, "/api/seen-values": {"fields": SEEN}}
            return copy.deepcopy(own[path] if path in own else seeded(path))
    s.API, s.wait_for_health, s.send_syslog = API, (lambda *a: None), (lambda *a: None)
    s.served_certificate = lambda *a: b"der"
    s.time = types.SimpleNamespace(**{k: getattr(s.time, k) for k in ("time", "strftime", "gmtime")}, sleep=lambda *_: None)
    os.environ.pop("MV_SESSION_KEEP_FD", None)
    r = w = None
    if keep:
        r, w = os.pipe()
        os.environ["MV_SESSION_KEEP_FD"] = str(w)
    sys.argv = ["session", "https://192.0.2.1:1", "192.0.2.1", "2", "C", "v0.9.0", "tls", router]
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        s.main()
    os.environ.pop("MV_SESSION_KEEP_FD", None)
    if keep:
        os.close(r)
    return json.loads(out.getvalue()), log, asked
got, log, asked = session_run("enrol", True)
chk(got.get("audit") == log and "/api/settings/store" in log[-1]["target"],
    f"[18] the session records the whole audit log, after its last change ({len(got.get('audit') or [])} of {len(log)} entries)")
chk(got.get("seenValues") == SEEN, "[18] the session records the seen values")
for name in ("macs", "ruleUse", "baseline", "setupWitnesses"):
    chk(got.get(name) == MANIFEST[name], f"[18] the session records `{name}`, once the line it sent shows there ({'not recorded' if name not in got else 'recorded'})")
for item in SEEDED:
    held = (got.get("seeded") or {}).get(item)
    chk(held == SEEDED[item], f"[18] the session records the seeded `{item}` whole ({'not recorded' if held is None else 'recorded'})")
chk(MADE_UP not in json.dumps(got), "[11] the token's value is not in the manifest")
chk(asked[-1] == "/api/audit", "[18] ... and reads the audit log last of all")
got, _, asked = session_run("yes", False)
own = {"seeded", "audit", "seenValues", "macs", "ruleUse", "baseline", "setupWitnesses"}
chk(not own & set(got) and not {*lists(SEEDED), "/api/audit", "/api/seen-values", "/api/devices/macs", "/api/rules", "/api/baseline/off", "/api/setup/status"} & set(asked),
    "[18] a recording asks for none of the seven and records none: old releases have no such list")
sys.exit(1 if bad else 0)
PY

# =================================================== CI jobs (points 1, 28, 29, 30, 31)
python3 -I - "$REPO" <<'PY' || fail=1
import os, re, sys
import yaml

root = sys.argv[1]
class L(yaml.SafeLoader): pass
L.add_constructor("!reference", lambda l, n: {"__ref__": l.construct_sequence(n)})
bad = 0
def chk(ok, label):
    global bad
    print(("ok - " if ok else "FAIL - ") + label)
    bad += 0 if ok else 1

def load(rel):
    p = os.path.join(root, rel)
    return yaml.load(open(p), L) or {}
def merged(rel="gitlab-ci"):
    d = load(".gitlab-ci.yml")
    inc = d.get("include", [])
    inc = [inc] if isinstance(inc, (str, dict)) else inc
    for i in inc:
        loc = i if isinstance(i, str) else (i or {}).get("local")
        if loc and os.path.exists(os.path.join(root, loc.lstrip("/"))):
            for k, v in load(loc.lstrip("/")).items():
                d.setdefault(k, v)
    return d
D = merged()
def deref(v):
    if isinstance(v, dict) and "__ref__" in v:
        cur = D
        for k in v["__ref__"]:
            cur = cur[k]
        return deref(cur)
    if isinstance(v, list):
        out = []
        for x in v:
            r = deref(x)
            if isinstance(x, dict) and "__ref__" in x and isinstance(r, list): out += r
            else: out.append(r)
        return out
    if isinstance(v, dict):
        return {k: deref(x) for k, x in v.items()}
    return v
def job(name):
    j = D.get(name)
    if j is None: return None
    ext = j.get("extends", [])
    ext = [ext] if isinstance(ext, str) else ext
    base = {}
    for e in ext:
        base.update(job(e) or {})
    base.update(j)
    return deref(base)

CELLS = ["latest-install", "latest-1-install", "latest-2-install", "latest-compose", "latest-postgres"]
names = [f"gate:upgrade:{c}" for c in CELLS]
found = sorted(n for n in D if isinstance(n, str) and n.startswith("gate:upgrade:"))
chk(found == sorted(names), "[2] the CI job list is exactly install x3 slots, compose and postgres for latest (%s)" % found)
M = os.path.join(root, "ci/upgrade-matrix.yml")
chk(os.path.exists(M), "[1] ci/upgrade-matrix.yml exists")
if os.path.exists(M):
    m = yaml.safe_load(open(M))
    chk(m.get("window") == 3, "[1] the window size 3 is in ci/upgrade-matrix.yml")
    chk(all(k in m for k in ("pins", "unpublished", "steps", "errors")), "[1] it holds pins, unpublished, steps and errors")
    pins = m.get("pins") or []
    chk(len(pins) >= 3 and all(re.fullmatch(r"sha256:[0-9a-f]{64}", str(p.get("digest", ""))) and re.fullmatch(r"v\d+\.\d+\.\d+", str(p.get("version", ""))) for p in pins),
        "[1] at least three pins, each a stable v-tag with a sha256 digest")
    chk(len({p.get("version") for p in pins}) == len(pins), "[1] no version is pinned twice")
for f in ("scripts/upgrade-cell.sh", "scripts/release-readiness.py", "scripts/upgrade-matrix-pin.sh"):
    p = os.path.join(root, f)
    t = open(p).read() if os.path.exists(p) else None
    chk(t is not None and (f.endswith("release-readiness.py") is False or "upgrade-matrix" in t) and not re.search(r"(?<![\w.$-])window\s*[=:]\s*3\b|\bslots?\s*=\s*3\b|range\(3\)|\[:3\]|-gt 3|-ge 3", t),
        f"[1] {f} carries no second copy of the window size 3")

# scenarios: (name, variables, runs?)
MR = "merge_request_event"
def mr(src, tgt): return {"CI_PIPELINE_SOURCE": MR, "CI_MERGE_REQUEST_SOURCE_BRANCH_NAME": src, "CI_MERGE_REQUEST_TARGET_BRANCH_NAME": tgt}
SC = [
    ("MR dev into preview", mr("dev", "preview"), True),
    ("MR feature into preview", mr("feature/x", "preview"), True),
    ("MR into dev", mr("feature/x", "dev"), False),
    ("MR into batch-a", mr("feature/x", "batch-a"), False),
    ("MR into batch-b", mr("feature/x", "batch-b"), False),
    ("MR into main", mr("preview", "main"), False),
    ("push to dev", {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "dev"}, False),
    ("push to preview", {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "preview"}, False),
    ("push to main", {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_BRANCH": "main"}, False),
    ("tag pipeline", {"CI_PIPELINE_SOURCE": "push", "CI_COMMIT_TAG": "v0.10.0"}, False),
    ("schedule", {"CI_PIPELINE_SOURCE": "schedule", "CI_COMMIT_BRANCH": "dev"}, False),
]
def ev(cond, V):
    e = re.sub(r"\$(\w+)", lambda m: 'V.get("%s")' % m.group(1), cond)
    e = re.sub(r'(V\.get\("\w+"\)) =~ /([^/]*)/', r'bool(re.search(r"\2", \1 or ""))', e)
    e = re.sub(r'(V\.get\("\w+"\)) !~ /([^/]*)/', r'(not re.search(r"\2", \1 or ""))', e)
    e = e.replace("== null", "is None").replace("!= null", "is not None").replace("&&", " and ").replace("||", " or ")
    try:
        return bool(eval(e, {"V": V, "re": re}))
    except Exception:
        return None
def runs(j, V):
    for r in j.get("rules", []):
        if "if" in r and ev(r["if"], V) is not True:
            continue
        return r.get("when", "on_success") != "never"
    return False

for n in names:
    j = job(n)
    if j is None:
        chk(False, f"[28] job {n} exists")
        continue
    mark = n.split(":", 2)[2]
    s = j.get("script") or []
    s = " ".join(x if isinstance(x, str) else "" for x in (s if isinstance(s, list) else [s]))
    slot, shape = mark.rsplit("-", 1)
    chk(f"scripts/upgrade-cell.sh {slot} {shape}" in re.sub(r"\s+", " ", s), f"[2] {n} runs scripts/upgrade-cell.sh {slot} {shape}")
    af = j.get("allow_failure")
    chk(af in (None, False), f"[28] {n}: no allow_failure")
    chk(j.get("retry") in (None, 0, {"max": 0}), f"[28] {n}: no retry")
    chk(j.get("interruptible") is True, f"[28] {n}: interruptible")
    chk("docker" in (j.get("tags") or []), f"[28] {n}: on the docker runner")
    chk(str(j.get("timeout", "")).replace(" ", "") in ("10m", "10minutes", "600", "600s", "10minute", "10min"), f"[28] {n}: ten-minute timeout (got {j.get('timeout')})")
    chk(j.get("stage") == "gate", f"[28] {n}: stage gate")
    nd = j.get("needs") or []
    chk(any((x == "build:image") or (isinstance(x, dict) and x.get("job") == "build:image" and x.get("artifacts", True)) for x in nd), f"[7] {n}: needs build:image with its artefacts (image.tar)")
    art = j.get("artifacts") or {}
    chk(art.get("when") == "always" and any("upgrade-cells" in str(p) for p in art.get("paths", [])) and "junit" in (art.get("reports") or {}),
        f"[26] {n}: keeps upgrade-cells/ as an artefact when passed or failed, and reports JUnit")
    for sn, V, want in SC:
        got = runs(j, V)
        chk(got == want, f"[29] {n}: {sn} -> {'runs' if want else 'does not run'}")
groups = {job(n).get("resource_group") for n in names if job(n)}
chk(len(groups) == 1 and None not in groups, f"[28] all five cells share one resource_group ({groups})")
sys.exit(1 if bad else 0)
PY

# 30: the reuse gate's inputs
node - "$REPO" <<'JS' || fail=1
const path = require('node:path');
const root = process.argv[2];
let bad = 0;
const chk = (ok, l) => { console.log((ok ? 'ok - ' : 'FAIL - ') + l); if (!ok) bad++; };
const m = require(path.join(root, 'scripts/ci-reuse-inputs.js'));
const cells = ['latest-install', 'latest-1-install', 'latest-2-install', 'latest-compose', 'latest-postgres'];
const covers = (globs, p) => globs.some((g) => g === p ||
  (g.endsWith('/**') && p.startsWith(g.slice(0, -2))) ||
  (g.startsWith('**/*.') && p.endsWith(g.slice(4))) ||
  (g === '**' || g === '**/*'));
for (const c of cells) {
  const name = 'gate:upgrade:' + c;
  const globs = m.JOB_INPUTS[name];
  chk(Array.isArray(globs), `[30] ${name} is a key of JOB_INPUTS`);
  if (!Array.isArray(globs)) continue;
  for (const p of ['install.sh', 'deploy/docker-compose.yml', 'scripts/upgrade-cell.sh', 'scripts/upgrade-fixture-session.py',
                   'ci/upgrade-matrix.yml', 'docs/upgrades.md', 'Dockerfile', 'internal/app/main.go']) {
    chk(covers(globs, p), `[30] ${name}: a change to ${p} reruns the cell`);
  }
  for (const g of m.JOB_INPUTS['test:install-line']) chk(globs.includes(g), `[30] ${name}: keeps image input ${g}`);
}
process.exit(bad ? 1 : 0);
JS

# 31: docs
sect="$(awk '/^## How this is tested/{f=1;next} /^## /{f=0} f' "$REPO/docs/upgrades.md")"
chk "[31] \"How this is tested\" mentions the upgrade matrix" matches "$sect" '[Uu]pgrade[ -][Mm]atrix'
chk "[31] \"How this is tested\" no longer says the gate never boots an old image" bash -c 'grep -iE "upgrade[ -]matrix" <<<"$1" >/dev/null && ! grep -iE "never boots an old image|never boot an old image" <<<"$1" >/dev/null' _ "$sect"

exit "$fail"
