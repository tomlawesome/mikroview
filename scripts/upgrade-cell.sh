#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# One cell of the upgrade matrix (#1580): installs an old release the way its
# own documentation said to, uses it a little, updates it to the candidate on
# the same storage, and says in one line whether everything survived. The
# specification is docs/decisions/upgrade-matrix.md; its point numbers are
# quoted below.
#
#   scripts/upgrade-cell.sh latest|latest-1|latest-2 install|compose|postgres
#
# Run from the repository root, with the release tags fetched, the candidate
# image saved as image.tar, and docker logged in to the registry. By hand:
#
#   docker save -o image.tar <candidate image>
#   CI_REGISTRY_IMAGE=<registry image> scripts/upgrade-cell.sh latest install
#
# The last line is always `upgrade-cell PASS|FAIL from=... shape=... seconds=...`,
# also written to upgrade-cells/<slot>-<shape>.line, with a JUnit file beside
# it. Exit 0 on PASS, 1 on FAIL, 2 on wrong arguments. It removes every
# container, volume, network and folder it made (all named mv-upgrade-<id>);
# it leaves the images.
#
# Env: CI_REGISTRY_IMAGE (required), UPGRADE_CELL_TIMEOUT (seconds, default
# 480), CI_JOB_ID (names and ports; the process id otherwise), DOCKER_HOST.
#
# It must work with a Docker daemon that cannot see this checkout (CI's per-job
# daemon): nothing here is bind-mounted from the job, and the compose cell's
# folder is written and read through a helper container.
set -uo pipefail

SLOT="${1:-}" SHAPE="${2:-}"
case "$SLOT" in
  latest) BACK=0 ;;
  latest-[1-9]) BACK="${SLOT#latest-}" ;;
  *) echo "usage: $0 latest|latest-1|latest-2 install|compose|postgres" >&2; exit 2 ;;
esac
case "$SHAPE" in
  install | compose | postgres) ;;
  *) echo "usage: $0 latest|latest-1|latest-2 install|compose|postgres" >&2; exit 2 ;;
esac

MATRIX=ci/upgrade-matrix.yml
# The digests supply-chain/pins-policy.json records for these two;
# scripts/upgrade-matrix.test.sh fails when they differ.
HELPER=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
PG_IMAGE=postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71
LIMIT="${UPGRADE_CELL_TIMEOUT:-480}"
ID="${CI_JOB_ID:-$$}"
NAME="mv-upgrade-$ID"
FOLDER="/tmp/$NAME"                 # on the daemon's side
PORT=$((20000 + ID % 20000))
HTTPS_PORT=$PORT SYSLOG_PORT=$((PORT + 1)) BACKUP_PORT=$((PORT + 2))
case "${DOCKER_HOST:-}" in
  tcp://*) HOST="${DOCKER_HOST#tcp://}"; HOST="${HOST%%:*}" ;;
  *) HOST=127.0.0.1 ;;
esac
WORK="$(mktemp -d)" || exit 1
SECONDS=0

say() { echo "upgrade-cell: $*"; }

# Nothing that is printed or kept may carry a credential (point 11). The cell
# never prints one on purpose; this is for what a server or a tool might quote
# back: setup codes, base32 secrets, long tokens, the password in a database
# address, and that password alone (32 hex digits, see pg_start). Always before
# a text is cut to length: half a password is not recognised.
scrub() {
  sed -E \
    -e 's#(://[^:/@ ]*:)[^@ ]+@#\1[hidden]@#g' \
    -e 's/[0-9a-fA-F]{32,}/[hidden]/g' \
    -e 's/[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}/[hidden]/g' \
    -e 's/[A-Z2-7]{16,}/[hidden]/g' \
    -e 's/[A-Za-z0-9_-]{40,}/[hidden]/g'
}

# ---------------------------------------------------------------- the body
# Runs in its own process group, so the parent can end it on time. It reports
# by files in $WORK: step, check, detail, from.

blame() { printf '%s' "$1" >"$WORK/step"; }  # the step a failure is put down to
step() { blame "$1"; say "step $1 (${SECONDS}s)"; }
fail() { printf '%s' "$*" >"$WORK/detail"; exit 1; }

# quiet <what> <command...>: the output goes to the log, and its end is the
# detail when the command fails.
quiet() {
  local what="$1"; shift
  if ! "$@" >"$WORK/out" 2>&1; then
    tail -n 30 "$WORK/out" | scrub | sed 's/^/upgrade-cell:   /'
    fail "$what: $(grep -v '^[[:space:]]*$' "$WORK/out" | tail -n 1)"
  fi
}

running() { [ "$(docker inspect --format '{{.State.Running}}' "$1" 2>/dev/null)" = true ]; }

# Reads the plan for this cell out of the matrix file (points 3 and 10):
# plan.json, with the pin, the steps and the expected errors that apply.
plan() {
  python3 - "$MATRIX" "$BACK" "$SHAPE" "$WORK" <<'PY'
import json, re, sys
import yaml

matrix, back, shape, work = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]


def stop(step, detail):
    open(f"{work}/step", "w").write(step)
    open(f"{work}/detail", "w").write(detail)
    sys.exit(1)


def number(tag):
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", str(tag))
    return tuple(map(int, m.groups())) if m else None


try:
    m = yaml.safe_load(open(matrix)) or {}
    candidate = number(open("VERSION").read().strip())
except (OSError, yaml.YAMLError) as e:
    stop("pin", f"cannot read the plan: {type(e).__name__}")
if candidate is None:
    stop("pin", "VERSION is not X.Y.Z")
older = sorted((p for p in m.get("pins") or [] if number(p.get("version")) and number(p["version"]) < candidate),
               key=lambda p: number(p["version"]), reverse=True)
if back >= int(m.get("window") or 0):
    stop("pin", f"the slot is outside the window of {m.get('window')} in {matrix}")
if back >= len(older):
    stop("pin", f"{matrix} has no pin for this slot; add one with scripts/upgrade-matrix-pin.sh")
pin = older[back]
open(f"{work}/from", "w").write(pin["version"])
if not re.fullmatch(r"sha256:[0-9a-f]{64}", str(pin.get("digest"))):
    stop("pin", f"the pin of {pin['version']} is not a sha256 digest")

try:
    doc = open("docs/upgrades.md").read().splitlines()
except OSError:
    doc = []
headings = {re.sub(r"^#{1,6}\s+", "", line).strip() for line in doc if re.match(r"#{1,6}\s", line)}
applies = {"steps": [], "errors": []}
for kind, needs in (("steps", "script"), ("errors", "pattern")):
    for entry in m.get(kind) or []:
        release = number(entry.get("release"))
        if release is None or not entry.get(needs) or not entry.get("shapes"):
            stop("steps", f"an entry under {kind} in {matrix} needs release, shapes, {needs} and heading")
        if entry.get("heading") not in headings:
            stop("steps", f"docs/upgrades.md has no heading \"{entry.get('heading')}\" ({kind}, {entry['release']})")
        if number(pin["version"]) < release <= candidate and shape in entry["shapes"]:
            applies[kind].append((release, entry[needs]))
json.dump({"digest": pin["digest"],
           "steps": [s for _, s in sorted(applies["steps"], key=lambda e: e[0])],
           "errors": [p for _, p in applies["errors"]]}, open(f"{work}/plan.json", "w"))
PY
}
planned() { python3 -c 'import json,sys; v=json.load(open(sys.argv[1]))[sys.argv[2]]; print(v if isinstance(v,str) else "\n".join(v))' "$WORK/plan.json" "$1"; }

# old_file <path> <to>: a file as the old release shipped it (point 8).
old_file() { git show "$FROM:$1" >"$2" 2>"$WORK/out" || fail "$FROM has no $1 in git: $(tail -n 1 "$WORK/out")"; }

# run_install <install.sh> <image>: the documented install line, which is also
# the upgrade line.
run_install() {
  quiet "${1#"$WORK/"} failed" env MIKROVIEW_IMAGE="$2" MIKROVIEW_CONTAINER="$NAME" \
    MIKROVIEW_HTTPS_PORT="$HTTPS_PORT" MIKROVIEW_SYSLOG_PORT="$SYSLOG_PORT" \
    MIKROVIEW_BACKUP_PORT="$BACKUP_PORT" sh "$1"
}

# --- postgres

# pg_config <volume> <database>: config.yaml and the DSN file, as an operator
# lays them out, in a volume that will be mounted at /etc/mikroview.
pg_config() {
  printf 'postgres://mikroview:%s@%s:5432/%s?sslmode=require\n' "$PG_PASSWORD" "$PG_IP" "$2" |
    docker run -i --rm -v "$1:/etc/mikroview" "$HELPER" sh -c '
      umask 077 && cat >/etc/mikroview/postgres-dsn &&
      printf "postgres:\n  dsnFile: /etc/mikroview/postgres-dsn\n" >/etc/mikroview/config.yaml &&
      chmod 644 /etc/mikroview/config.yaml && chown 1000:1000 /etc/mikroview/*' >"$WORK/out" 2>&1 ||
    fail "could not write the Postgres settings: $(tail -n 1 "$WORK/out")"
}

pg_start() {
  mkdir "$WORK/pg"
  PG_PASSWORD="$(openssl rand -hex 16)"
  printf '%s' "$PG_PASSWORD" >"$WORK/pg/password"
  quiet "openssl failed" openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -days 2 -subj /CN=postgres -keyout "$WORK/pg/tls.key" -out "$WORK/pg/tls.crt"
  tar -C "$WORK/pg" -cf - . | docker run -i --rm -v "$NAME-pg-conf:/conf" "$PG_IMAGE" \
    sh -c 'tar -C /conf -xf - && chown -R postgres:postgres /conf && chmod 600 /conf/tls.key /conf/password' \
    >"$WORK/out" 2>&1 || fail "could not prepare Postgres: $(tail -n 1 "$WORK/out")"
  quiet "Postgres did not start" docker run -d --name "$NAME-pg" -v "$NAME-pg-conf:/conf:ro" \
    -e POSTGRES_USER=mikroview -e POSTGRES_DB=mikroview -e POSTGRES_PASSWORD_FILE=/conf/password \
    "$PG_IMAGE" -c ssl=on -c ssl_cert_file=/conf/tls.crt -c ssl_key_file=/conf/tls.key
  # Over TCP: while it initialises, the server answers on its socket only.
  local _
  for _ in $(seq 1 120); do
    docker exec "$NAME-pg" pg_isready -q -h 127.0.0.1 -U mikroview && break
    running "$NAME-pg" || fail "Postgres stopped while starting"
    sleep 0.5
  done
  PG_IP="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NAME-pg")"
  # The second, empty database is for the schema check (point 14).
  quiet "could not create the empty database" docker exec "$NAME-pg" createdb -U mikroview fresh
  pg_config "$NAME-etc" mikroview
}

# --- compose

folder() { docker run -i --rm -v "$FOLDER:/folder" "$HELPER" sh -c "$1"; }

# The app folder docs/install.md describes: config, key, certificate pair and
# a data directory, all for uid 1000, beside where the compose file would be.
compose_folder() {
  local lay="$WORK/folder/mikroview"
  mkdir -p "$lay/keys" "$lay/certs" "$lay/data"
  old_file deploy/config.example.yaml "$lay/config.yaml"
  (umask 077 && openssl rand -base64 32 >"$lay/keys/history.key") || fail "could not make a key"
  quiet "openssl failed" openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -days 30 -subj /CN=mikroview.example.org -addext "subjectAltName=DNS:mikroview.example.org" \
    -keyout "$lay/certs/tls.key" -out "$lay/certs/tls.crt"
  chmod 644 "$lay/certs/tls.crt" "$lay/config.yaml" && chmod 600 "$lay/certs/tls.key"
  tar -C "$WORK/folder" -cf - . |
    folder 'tar -C /folder -xf - && chown -R 1000:1000 /folder/mikroview && chmod 755 /folder' \
      >"$WORK/out" 2>&1 || fail "could not write the app folder: $(tail -n 1 "$WORK/out")"
  # A second container must see it, or bind mounts do not work on this daemon.
  [ "$(folder 'cat /folder/mikroview/config.yaml' 2>/dev/null)" = "$(cat "$lay/config.yaml")" ] ||
    fail "the Docker daemon does not keep a bind-mounted folder between containers"
}

# compose_up <compose file> <image>: that file as shipped, with only the image,
# the container's name and the host's ports overridden.
compose_up() {
  local dc=(docker compose -p "$NAME" --project-directory "$FOLDER" -f "$1")
  "${dc[@]}" config --format json >"$WORK/compose.json" 2>"$WORK/out" ||
    fail "docker compose does not accept ${1#"$WORK/"}: $(tail -n 1 "$WORK/out")"
  python3 - "$WORK/compose.json" "$2" "$NAME" "$PORT" >"$WORK/override.yml" 2>"$WORK/out" <<'PY' ||
import json, sys
path, image, name, port = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
host = {"8080": port, "6514": port + 1, "47022": port + 2}
spare = port + 3
print(f"services:\n  mikroview:\n    image: {image}\n    container_name: {name}\n    ports: !override")
for p in json.load(open(path))["services"]["mikroview"]["ports"]:
    target = str(p["target"])
    if target not in host:
        host[target], spare = spare, spare + 1
    print(f'      - "{host[target]}:{target}"')
PY
    fail "could not read the compose file's ports: $(tail -n 1 "$WORK/out")"
  quiet "docker compose up failed" "${dc[@]}" -f "$WORK/override.yml" up -d --no-build
}

# --- both sides

# side <old|new> <image>: install or update, by the documented way.
side() {
  local dir="$WORK/old"
  [ "$1" = old ] || dir=.
  case "$SHAPE" in
    compose) compose_up "$dir/deploy/docker-compose.yml" "$2" ;;
    *) run_install "$dir/install.sh" "$2" ;;
  esac
}

key_sum() { docker cp "$1:/etc/mikroview/keys/history.key" - 2>/dev/null | tar -xOf - 2>/dev/null | sha256sum | cut -d' ' -f1; }

seed() {
  local code="" keep _
  # The first admin needs the code the server logs once (#1415).
  for _ in $(seq 1 120); do
    code="$(docker logs "$NAME" 2>&1 |
      sed -n 's/.*create the first admin with setup code \([A-Za-z0-9][A-Za-z0-9-]*\).*/\1/p' | tail -n 1)"
    if [ -n "$code" ] || ! running "$NAME"; then break; fi
    sleep 0.5
  done
  # What the later sign-in needs comes back on descriptor 3 and stays in this
  # shell's memory; the manifest, which holds no secret, goes to a file.
  if ! keep="$(MV_SESSION_KEEP_FD=3 MV_SETUP_CODE="$code" python3 scripts/upgrade-fixture-session.py \
    "https://$HOST:$HTTPS_PORT" "$HOST" "$SYSLOG_PORT" C "$FROM" tls enrol \
    3>&1 >"$WORK/manifest.json" 2>"$WORK/out" </dev/null)"; then
    docker logs --tail 30 "$NAME" 2>&1 | scrub | sed 's/^/upgrade-cell:   /'
    fail "the session against $FROM failed: $(tail -n 1 "$WORK/out")"
  fi
  KEEP="$keep"
}

# old_runs: the old release has to be running when the update begins (point 9).
# The cell never stops it: the operator's own step does, install.sh or `docker
# compose up -d`, with the ten seconds Docker gives, and what is lost in that
# is lost for an operator too.
old_runs() {
  local state
  state="$(docker inspect --format '{{.Id}} {{.State.Running}}' "$NAME" 2>"$WORK/out")" ||
    fail "$FROM is not running just before the update: $(tail -n 1 "$WORK/out")"
  OLD_ID="${state% *}"
  printf '%s' "$OLD_ID" >"$WORK/old-id"  # for clean_up, should it be left under another name
  [ -n "$OLD_ID" ] && [ "${state##* }" = true ] || fail "$FROM is not running just before the update"
}

# old_gone: and after it that container no longer exists, under any name. The
# list has to be read whole: a daemon that does not answer proves nothing.
old_gone() {
  docker ps -a --no-trunc --format '{{.ID}}' >"$WORK/containers" 2>"$WORK/out" && [ -s "$WORK/containers" ] ||
    fail "cannot tell whether the container of $FROM is gone: $(tail -n 1 "$WORK/out")"
  if grep -F "$OLD_ID" "$WORK/containers" >/dev/null; then
    fail "the update left the container of $FROM in place"
  fi
}

# fresh <image>: the candidate on empty storage, for the schema number it
# stamps there (point 14).
fresh() {
  # Its own key; the volumes are new, so there is nothing to lose.
  docker run --rm -v "$NAME-fresh-etc:/etc/mikroview" "$HELPER" sh -c '
    mkdir -p /etc/mikroview/keys && umask 077 &&
    head -c 32 /dev/urandom | base64 >/etc/mikroview/keys/history.key &&
    chown 1000:1000 /etc/mikroview/keys/history.key' >"$WORK/out" 2>&1 ||
    fail "could not prepare an empty install: $(tail -n 1 "$WORK/out")"
  [ "$SHAPE" != postgres ] || pg_config "$NAME-fresh-etc" fresh
  quiet "the candidate did not start on empty storage" docker run -d --name "$NAME-fresh" \
    --read-only --cap-drop ALL --security-opt no-new-privileges \
    -v "$NAME-fresh-data:/var/lib/mikroview" -v "$NAME-fresh-etc:/etc/mikroview:ro" "$1"
}

body() {
  local old new loaded script line

  step pin
  plan || { [ -s "$WORK/detail" ] || fail "could not read $MATRIX"; exit 1; }
  FROM="$(cat "$WORK/from")"

  blame pull
  [ -n "${CI_REGISTRY_IMAGE:-}" ] || fail "CI_REGISTRY_IMAGE is not set"
  docker info >"$WORK/out" 2>&1 || fail "the Docker daemon does not answer: $(tail -n 1 "$WORK/out")"

  # Everything that must be there is looked for before anything is started.
  blame install
  mkdir -p "$WORK/old/deploy"
  if [ "$SHAPE" = compose ]; then
    docker compose version >"$WORK/out" 2>&1 || fail "docker compose is not installed"
    old_file deploy/docker-compose.yml "$WORK/old/deploy/docker-compose.yml"
    # The files of v0.7.1 to v0.9.0 (at least) end in an `environment:` with
    # nothing but comments under it, which Compose refuses ("must be a
    # mapping"), so whoever runs one of those releases took that line out.
    # Only the old file gets this; the candidate's is used as it is shipped.
    python3 - "$WORK/old/deploy/docker-compose.yml" <<'PY' || fail "could not read $FROM's compose file"
import re, sys
import yaml
text = open(sys.argv[1]).read()
if yaml.safe_load(text)["services"]["mikroview"].get("environment", "") is None:
    print("upgrade-cell: taking the empty environment: line out of the old compose file")
    open(sys.argv[1], "w").write(re.sub(r"(?m)^ +environment:[ \t]*\n", "", text))
PY
  else
    old_file install.sh "$WORK/old/install.sh"
  fi
  blame update
  [ -f image.tar ] || fail "there is no image.tar; it is build:image's artefact, or docker save by hand"

  step pull
  old="$CI_REGISTRY_IMAGE@$(planned digest)"
  quiet "could not pull $FROM" docker pull "$old"
  loaded="$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$old" 2>/dev/null)"
  [ "$loaded" = "$FROM" ] || fail "the image pinned as $FROM calls itself '$loaded'"

  step install
  case "$SHAPE" in
    compose) compose_folder ;;
    postgres) pg_start ;;
  esac
  side old "$old"

  step seed
  seed
  printf '%s' "$(key_sum "$NAME")" >"$WORK/key.before"
  OLD_VERSION="$(docker run --rm --entrypoint /mikroview "$old" -version 2>/dev/null)"

  step steps
  planned steps >"$WORK/steps"
  while IFS= read -r script; do
    [ -n "$script" ] || continue
    say "operator step $script"
    quiet "the operator step $script failed" env UPGRADE_SHAPE="$SHAPE" UPGRADE_FOLDER="$FOLDER" \
      MIKROVIEW_CONTAINER="$NAME" sh "$script" </dev/null  # its input is the list
  done <"$WORK/steps"

  step update
  quiet "could not load image.tar" docker load -i image.tar
  new="$(sed -n 's/^Loaded image: //p' "$WORK/out" | tail -n 1)"
  new="${new:-mikroview-ci:${CI_COMMIT_SHA:-local}}"
  old_runs
  side new "$new"
  old_gone

  step check
  fresh "$new"
  python3 - "$WORK/cell.json" "$WORK/plan.json" "$SHAPE" "$NAME" "$HOST" "$HTTPS_PORT" "$SYSLOG_PORT" \
    "$OLD_VERSION" "$new" "$(cat "$WORK/key.before")" <<'PY' || fail "could not hand over to the checks"
import json, sys
out, plan, *values = sys.argv[1:]
names = ["shape", "name", "host", "httpsPort", "syslogPort", "oldVersion", "candidate", "keySum"]
json.dump(dict(zip(names, values), errors=json.load(open(plan))["errors"]), open(out, "w"))
PY
  # The secrets go by standard input, never by argument or file. What the checks
  # print has lines of the server's log in it, so it is scrubbed, line by line:
  # a cell that is ended on time still shows how far it came.
  printf '%s' "$KEEP" | python3 scripts/upgrade-cell-checks.py "$WORK" |
    while IFS= read -r line; do printf '%s\n' "$line" | scrub; done || {
    say "the end of the candidate's log:"
    docker logs --tail 40 "$NAME" 2>&1 | scrub | sed 's/^/upgrade-cell:   /'
    [ -s "$WORK/check" ] || printf start >"$WORK/check"
    [ -s "$WORK/detail" ] || fail "the checks did not finish"
    exit 1
  }
  printf pass >"$WORK/passed"
}

# -------------------------------------------------------------- the parent

clean_up() {
  say "cleaning up"
  timeout 60 docker rm -f -v "$NAME" "$NAME-fresh" "$NAME-pg" >/dev/null 2>&1
  [ ! -s "$WORK/old-id" ] || timeout 60 docker rm -f -v "$(cat "$WORK/old-id")" >/dev/null 2>&1
  timeout 60 docker volume rm -f "$NAME-data" "$NAME-etc" "$NAME-fresh-data" "$NAME-fresh-etc" "$NAME-pg-conf" >/dev/null 2>&1
  if [ "$SHAPE" = compose ]; then
    timeout 60 docker network rm "${NAME}_default" >/dev/null 2>&1
    # As root in a container: part of it belongs to uid 1000 by now.
    timeout 60 docker run --rm -v /tmp:/host-tmp "$HELPER" rm -rf "/host-tmp/$NAME" >/dev/null 2>&1
  fi
}

BODY=""
# The one way out (points 25 to 27).
finish() {
  local rc=1 step from detail line
  trap - EXIT INT TERM
  if [ -n "$BODY" ] && kill -0 "$BODY" 2>/dev/null; then
    kill -TERM -- "-$BODY" 2>/dev/null
    sleep 1
    kill -KILL -- "-$BODY" 2>/dev/null
  fi
  [ -z "$BODY" ] || wait "$BODY" 2>/dev/null
  from="$(cat "$WORK/from" 2>/dev/null)"
  line="from=${from:-none} shape=$SHAPE seconds=$SECONDS"
  if [ -f "$WORK/passed" ] && [ -z "${1:-}" ]; then
    rc=0 line="upgrade-cell PASS $line"
  else
    step="${1:-$(cat "$WORK/step" 2>/dev/null)}"
    line="upgrade-cell FAIL $line step=${step:-pin}"
    [ "$step" != check ] || line="$line check=$(cat "$WORK/check" 2>/dev/null || echo start)"
    detail="$(tr '\n\r\t' '   ' <"$WORK/detail" 2>/dev/null)"
    [ "$step" != timeout ] || detail="gave up after $LIMIT seconds, at step $(cat "$WORK/step" 2>/dev/null)"
    line="$line -- $(printf '%s' "${detail:-ended without saying why}" | scrub | cut -c1-400)"
  fi
  clean_up
  mkdir -p upgrade-cells
  printf '%s\n' "$line" >"upgrade-cells/$SLOT-$SHAPE.line"
  python3 - "upgrade-cells/$SLOT-$SHAPE.xml" "$SLOT-$SHAPE" "$SECONDS" "$rc" "$line" <<'PY'
import sys
from xml.sax.saxutils import quoteattr
path, name, seconds, rc, line = sys.argv[1:]
line = "".join(c for c in line if c >= " ")
failure = "" if rc == "0" else f"<failure message={quoteattr(line)}/>"
# A line cut in the middle of a character must not cost the file.
open(path, "w", encoding="utf-8", errors="replace").write(
    f'<testsuite name="upgrade-cell" tests="1" failures="{int(rc != "0")}">'
    f'<testcase classname="upgrade-cell" name={quoteattr(name)} time="{seconds}">{failure}</testcase></testsuite>\n')
PY
  rm -rf "$WORK"
  printf '%s\n' "$line"
  exit "$rc"
}
trap 'finish' EXIT
trap 'printf "%s" "stopped by a signal" >"$WORK/detail"; finish' INT TERM

set -m
body </dev/null &
BODY=$!
set +m
while kill -0 "$BODY" 2>/dev/null; do
  [ "$SECONDS" -lt "$LIMIT" ] || finish timeout
  sleep 0.5
done
finish
