#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# live-container.sh -- stand up mikroview as the *container it ships as*,
# and hand back the same environment scripts/live-env.sh does, so every
# frontend/scripts/live-*.mjs scenario runs against it unchanged.
#
# Why this exists alongside live-env.sh rather than replacing it
# (#273 slice 1): live-env.sh builds and runs a local binary, so it never
# exercises the image, the hardening it runs under, or Postgres. All
# three are places behaviour can differ from a `go build`:
#
#   - the image is distroless with no shell, so anything shelling out
#     fails there and nowhere else;
#   - it runs read-only with ALL capabilities dropped, so a path that
#     writes outside its volume fails there and nowhere else;
#   - #262 made Postgres a genuine fork in behaviour rather than a
#     config detail, and live-env.sh only ever exercises JSON files.
#
# Usage, identical in shape to live-env.sh:
#
#   eval "$(scripts/live-container.sh up)"   # MV_URL, MV_USER, MV_PASS, MV_DIR
#   scripts/live-container.sh syslog 200 my-rule
#   scripts/live-container.sh logs
#   scripts/live-container.sh down
#
# MV_BACKEND=postgres selects the Postgres backend; anything else (the
# default) uses the JSON-file stores. MV_IMAGE overrides the image, so
# the same harness can validate a *published* preview image rather than
# a locally built one -- which is what #273 slice 3 needs.
set -eu

# The first admin needs the setup code from the server's log (#1415).
. "$(cd "$(dirname "$0")" && pwd -P)/setup-code.sh"
# MV_PASSWORDLIST_OFFLINE_URL: keeps the common-password list's fetch off
# the network (#1202).
. "$(cd "$(dirname "$0")" && pwd -P)/live-stores.sh"
# mv_enrol_totp: the admin's second factor.
# shellcheck source=lib/live-totp.sh
. "$(cd "$(dirname "$0")" && pwd -P)/lib/live-totp.sh"

MV_IMAGE="${MV_IMAGE:-mikroview:e2e}"
MV_BACKEND="${MV_BACKEND:-file}"
MV_DIR="${MV_DIR:-/tmp/mikroview-container}"
MV_USER="${MV_USER:-admin}"
MV_PASS="${MV_PASS:-live-check-password}"

# Fixed names so `down` cleans up even after an interrupted run.
APP_NAME="mv-e2e-app"
PG_NAME="mv-e2e-pg"
NET_NAME="mv-e2e-net"
PG_IMAGE="mv-e2e-pg-tls"

HTTP_PORT="${MV_HTTP_PORT:-18443}"
SYSLOG_TLS_PORT="${MV_SYSLOG_TLS_PORT:-16514}"

# Published on loopback by default. The container is the thing under
# test, not something to expose -- and binding the published ports to
# 127.0.0.1 keeps that true even on a machine with a LAN address.
#
# MV_BIND moves them onto a real address, which the RouterOS fixture
# needs and nothing else does: the CHR reaches this host through QEMU's
# user-mode networking, which forwards to the *QEMU container's* stack,
# and that container has no route to this host's loopback. The host's
# LAN address is the one address that means this host from the VM, from
# the QEMU container, and from here. Same reasoning and same variable
# name as live-env.sh, so the two harnesses are driven identically.
BIND="${MV_BIND:-127.0.0.1}"
# Where the shared feeders dial (SYSLOG_TLS_PORT is set above).
# shellcheck disable=SC2034  # read by the feeders in lib/live-feed.sh
SYSLOG_TLS_HOST="$BIND"

CURL_TLS="-k"

log() { echo "live-container: $*" >&2; }

# build_image builds the image under test unless MV_IMAGE was supplied,
# in which case it is taken as given (a published tag, for slice 3).
build_image() {
  if [ -n "${MV_IMAGE_PREBUILT:-}" ]; then
    log "using prebuilt image $MV_IMAGE"
    return 0
  fi
  # --network=host: rootless docker's default bridge cannot reach the
  # network from a build step, so module and npm downloads fail without
  # it. Documented here because the failure it prevents looks like a
  # transient network problem rather than a configuration one.
  log "building $MV_IMAGE"
  docker build --network=host -t "$MV_IMAGE" . >"$MV_DIR/build.log" 2>&1 || {
    log "image build failed; see $MV_DIR/build.log"
    tail -20 "$MV_DIR/build.log" >&2
    return 1
  }
}

# start_postgres brings up a Postgres that actually speaks TLS.
#
# Not a plain `docker run postgres`: internal/persist refuses any
# connection that could fall back to plaintext (see its requireTLS), so a
# server with no certificate is refused at boot and the harness would be
# testing the refusal rather than the backend. Same one-line derived
# image ci.yml's postgres job builds, for the same reason.
start_postgres() {
  mkdir -p "$MV_DIR/pgtls"
  openssl req -new -x509 -days 1 -nodes -subj "/CN=$PG_NAME" \
    -keyout "$MV_DIR/pgtls/server.key" -out "$MV_DIR/pgtls/server.crt" >/dev/null 2>&1
  cat > "$MV_DIR/pgtls/Dockerfile" <<'EOF'
FROM postgres:18-alpine
COPY server.crt /certs/server.crt
COPY server.key /certs/server.key
RUN chown postgres:postgres /certs/server.crt /certs/server.key \
 && chmod 600 /certs/server.key && chmod 644 /certs/server.crt
EOF
  docker build --network=host -t "$PG_IMAGE" "$MV_DIR/pgtls" >>"$MV_DIR/build.log" 2>&1

  docker run -d --name "$PG_NAME" --network "$NET_NAME" \
    -e POSTGRES_PASSWORD=e2e -e POSTGRES_DB=mikroview \
    "$PG_IMAGE" -c ssl=on \
    -c ssl_cert_file=/certs/server.crt -c ssl_key_file=/certs/server.key >/dev/null

  for _ in $(seq 1 60); do
    if docker exec "$PG_NAME" pg_isready -U postgres -d mikroview >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  log "postgres did not become ready"
  docker logs "$PG_NAME" >&2
  return 1
}

up() {
  down >/dev/null 2>&1 || true
  rm -rf "$MV_DIR"
  mkdir -p "$MV_DIR"

  build_image || return 1

  docker network create "$NET_NAME" >/dev/null 2>&1 || true

  # The config lives on the host and is mounted read-only, exactly as
  # deploy/docker-compose.yml does it -- so the harness exercises the
  # same shape an operator deploys rather than an env-var-only variant
  # nothing ships.
  #
  # httpRedirect is off: the redirect listener is covered by its own unit
  # tests, and leaving it on would mean publishing a third port for
  # something no scenario drives.
  # Since #1202 MikroView refuses to start without a key: the accounts,
  # tokens, recovery keys and sign-in history are sealed under it. A fresh
  # random one per run, mounted read-only from outside the data volume as
  # an operator mounts theirs (deploy/docker-compose.yml). 0644, not 0600,
  # for the reason pg.dsn gives below: the image runs as uid 1000, which
  # need not be the user running this harness. Throwaway, never committed.
  head -c 32 /dev/urandom | base64 > "$MV_DIR/history.key"
  chmod 644 "$MV_DIR/history.key"

  # A declared router, on loopback only, as live-env.sh does it: with none
  # the setup wizard opens over every screen. Docker's published ports make
  # every feeder arrive from the network's own gateway address.
  devices=""
  if [ "$BIND" = "127.0.0.1" ]; then
    gateway="$(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "$NET_NAME")" || return 1
    devices="devices: [{id: live-router, name: Live Router, sourceIp: $gateway}]"
  fi

  # adminPasskey is optional because the harness has no passkey to
  # register; the rule's default would hold the admin at must-enrol-passkey
  # wherever publicUrl is an https address.
  cat > "$MV_DIR/config.yaml" <<EOF
listen:
  http: "0.0.0.0:8080"
  httpRedirect: ""
  syslogTls: "0.0.0.0:6514"
tls:
  enabled: true
  hosts: ["$BIND", "127.0.0.1", "localhost"]
  storePath: /var/lib/mikroview/tls
auth:
  storePath: /var/lib/mikroview/users.json
  recoveryKeysPath: /var/lib/mikroview/recovery.json
  recoveryPepperPath: /var/lib/mikroview/pepper
  tokensStorePath: /var/lib/mikroview/tokens.json
  secureCookie: true
  adminPasskey: optional
history: {keyFile: /etc/mikroview/history.key}
flags: {storePath: /var/lib/mikroview/flags.json}
entities: {storePath: /var/lib/mikroview/entities.json}
audit: {storePath: /var/lib/mikroview/audit.json}
setup: {storePath: /var/lib/mikroview/setup.json}
watchlist:
  matchLogPath: /var/lib/mikroview/matchlog.jsonl
$devices
EOF

  PG_ENV=""
  if [ "$MV_BACKEND" = "postgres" ]; then
    start_postgres || return 1
    # The DSN is read from a file, never argv or a config field, so it
    # never appears in `docker inspect` or a process list -- which is
    # the property internal/persist documents and this harness must not
    # quietly bypass.
    printf 'postgres://postgres:e2e@%s:5432/mikroview?sslmode=require' "$PG_NAME" > "$MV_DIR/pg.dsn"
    # 0644, not 0600 -- and this is worth explaining rather than just
    # doing, because getting it wrong is how this harness first failed:
    #
    #   ERROR storage │ postgres: reading DSN file /etc/mikroview/pg.dsn:
    #                   open /etc/mikroview/pg.dsn: permission denied
    #
    # The image runs as uid 1000 (#1210), which is the operator on most
    # hosts but need not be the user running this harness, so a 0600 file
    # mounted in can be unreadable to it and mikroview then refuses to
    # start. A real deployment keeps 0600 and chowns the file to 1000
    # (documented in docs/configuration.md). Here the credential is
    # "e2e", against a throwaway container on a private network, deleted
    # when the run ends -- so widening the mode is the simpler of the two
    # and costs nothing.
    chmod 644 "$MV_DIR/pg.dsn"
    PG_ENV="-e MIKROVIEW_POSTGRES_DSN_FILE=/etc/mikroview/pg.dsn"
  fi

  # Hardening deliberately matches ci.yml's container smoke test, plus
  # the read-only root and dropped capabilities compose ships. A
  # scenario that only passes with these relaxed is a real finding about
  # the shipped deployment, not a harness problem.
  # shellcheck disable=SC2086
  docker run -d --name "$APP_NAME" --network "$NET_NAME" \
    --read-only \
    --cap-drop ALL --security-opt no-new-privileges \
    --pids-limit 128 --memory 512m --cpus 1.0 \
    -v "$MV_DIR/config.yaml:/etc/mikroview/config.yaml:ro" \
    -v "$MV_DIR/history.key:/etc/mikroview/history.key:ro" \
    -v "$MV_DIR/pg.dsn:/etc/mikroview/pg.dsn:ro" \
    -v "$APP_NAME-data:/var/lib/mikroview" \
    -e MIKROVIEW_CONFIG=/etc/mikroview/config.yaml \
    -e MV_TEST_HOOKS=1 \
    -e MV_TEST_PASSWORDLIST_URL="$MV_PASSWORDLIST_OFFLINE_URL" \
    $PG_ENV \
    -p "$BIND:$HTTP_PORT:8080" \
    -p "$BIND:$SYSLOG_TLS_PORT:6514" \
    "$MV_IMAGE" >/dev/null 2>&1 || {
      # The pg.dsn mount fails when the file does not exist (file
      # backend). Retry without it rather than requiring two near-
      # identical run lines.
      docker rm -f "$APP_NAME" >/dev/null 2>&1 || true
      docker run -d --name "$APP_NAME" --network "$NET_NAME" \
        --read-only \
        --cap-drop ALL --security-opt no-new-privileges \
        --pids-limit 128 --memory 512m --cpus 1.0 \
        -v "$MV_DIR/config.yaml:/etc/mikroview/config.yaml:ro" \
        -v "$MV_DIR/history.key:/etc/mikroview/history.key:ro" \
        -v "$APP_NAME-data:/var/lib/mikroview" \
        -e MIKROVIEW_CONFIG=/etc/mikroview/config.yaml \
        -e MV_TEST_HOOKS=1 \
        -e MV_TEST_PASSWORDLIST_URL="$MV_PASSWORDLIST_OFFLINE_URL" \
        -p "$BIND:$HTTP_PORT:8080" \
        -p "$BIND:$SYSLOG_TLS_PORT:6514" \
        "$MV_IMAGE" >/dev/null
    }

  for _ in $(seq 1 60); do
    if curl -fsS $CURL_TLS "https://$BIND:$HTTP_PORT/api/healthz" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
  if ! curl -fsS $CURL_TLS "https://$BIND:$HTTP_PORT/api/healthz" >/dev/null 2>&1; then
    log "container did not become healthy"
    docker logs "$APP_NAME" >&2
    return 1
  fi

  # The first admin, with the setup code the container just logged
  # (#1415) -- read from `docker logs` as an operator would, and sent
  # over stdin so it never sits in a process listing. Never printed:
  # this function's stdout is eval'd by the caller. The jar keeps the
  # browser the account now remembers: a sign-in without it is held
  # (#1446), and live-browser.mjs reads it there. `up` starts from an
  # emptied volume, so no code means the server never logged one.
  setup_code="$(mv_wait_setup_code 40 docker logs "$APP_NAME")" || {
    log "no setup code in the container's log -- the server did not log the first-run line"
    docker logs "$APP_NAME" 2>&1 | tail -20 >&2
    return 1
  }
  printf '{"username":"%s","password":"%s","setupCode":"%s"}' "$MV_USER" "$MV_PASS" "$setup_code" |
    curl -fsS $CURL_TLS -c "$MV_DIR/admin.cookies" -X POST -H 'Content-Type: application/json' \
      -H 'X-Requested-With: mikroview' \
      --data-binary @- \
      "https://$BIND:$HTTP_PORT/api/auth/register" >/dev/null

  # Without a second factor the server refuses this admin everything but
  # enrolling one, so no scenario could start (#1547 T-F1).
  # shellcheck disable=SC2086
  totp_secret="$(mv_enrol_totp "https://$BIND:$HTTP_PORT" "$MV_DIR/admin.cookies" "$MV_PASS" \
    "$MV_DIR/totp-last-counter" $CURL_TLS)" || {
    log "could not give the admin a second factor"
    docker logs "$APP_NAME" 2>&1 | tail -20 >&2
    return 1
  }

  echo "export MV_TOTP_SECRET=$totp_secret"
  echo "export MV_URL=https://$BIND:$HTTP_PORT"
  echo "export MV_USER=$MV_USER"
  echo "export MV_PASS=$MV_PASS"
  echo "export MV_DIR=$MV_DIR"
  echo "export MV_SYSLOG_TLS_PORT=$SYSLOG_TLS_PORT"
}

# The feeders (send_tls, syslog, raw, rawfrom, portscan, recon) are shared
# with live-env.sh (#1523) and dial "$SYSLOG_TLS_HOST":"$SYSLOG_TLS_PORT".
# shellcheck source=lib/live-feed.sh
. "$(cd "$(dirname "$0")" && pwd -P)/lib/live-feed.sh"

logs() { docker logs "$APP_NAME" 2>&1; }

down() {
  docker rm -f "$APP_NAME" >/dev/null 2>&1 || true
  docker rm -f "$PG_NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$APP_NAME-data" >/dev/null 2>&1 || true
  docker network rm "$NET_NAME" >/dev/null 2>&1 || true
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  syslog) shift; syslog "$@" ;;
  raw) shift; raw "$@" ;;
  # Weaker here than in live-env.sh: that harness binds a real host
  # loopback alias per device, while this one's traffic reaches a
  # *published* container port. A connection from this host to its own
  # published port is a hairpin path, and Docker's masquerade rule for it
  # can replace the bound source address before the container sees it.
  # rawfrom is fine for scenarios that only need the CLI shape; don't
  # trust it for a test that depends on which device an event lands under.
  rawfrom) shift; rawfrom "$@" ;;
  portscan) shift; portscan "$@" ;;
  recon) shift; recon "$@" ;;
  logs) logs ;;
  *) echo "usage: $0 {up|down|syslog N [label]|raw LINE...|rawfrom SRC-IP LINE...|portscan N [src-ip]|recon N [src-ip] [port]|logs}" >&2; exit 2 ;;
esac
