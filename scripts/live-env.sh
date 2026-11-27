#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Stands up a real mikroview: real binary, real embedded UI, real syslog
# listeners, real admin account. Not a mock and not the test suite.
#
# This exists because nearly every defect worth finding this project has
# hit was found by running the thing, not by reading it or unit-testing
# it: recovery keys in the container log (a TTY check that a Docker pty
# satisfies), CLI commands writing files nothing read on a Postgres
# deployment, a rule pattern that became unevaluable only once matching
# events arrived. None were visible from the code or the suite.
#
# Usage:
#   eval "$(scripts/live-env.sh up)"   # exports MV_URL, MV_USER, MV_PASS, MV_DIR
#   MV_FIRST_RUN=1 scripts/live-env.sh up   # no account yet: the create-account screen
#   scripts/live-env.sh syslog 200     # feed N synthetic firewall events
#   scripts/live-env.sh down
#
# MV_BIND=<addr> moves the listener off loopback, which the RouterOS
# fixture needs: a rootless container cannot reach the host's 127.0.0.1,
# but it can reach the host's LAN address. Off loopback the instance runs
# with TLS on, because config.TLS.Enabled's own doc comment says plain
# HTTP is only defensible while the listener is provably unreachable from
# the LAN -- which is the exact property MV_BIND gives up.
set -euo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/live-stores.sh"
# The slot and every port derived from it live in one place since #660.
# They used to be computed here and hardcoded, differently, in the four
# standalone scripts -- two allocators handing out overlapping ranges,
# which collided by construction rather than by luck.
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/live-slot.sh"
# Stopping a server and waiting until it has really gone (#1562).
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/live-stop.sh"
# The first admin needs the setup code from the server's log (#1415).
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/setup-code.sh"

# Defaults are derived per checkout, not fixed, because two live checks
# running at once used to destroy each other rather than merely clash.
# `up` calls `down` and then `rm -rf "$MV_DIR"`, so a second run on the
# same defaults killed the first run's server and deleted its data
# directory mid-scenario -- surfacing as an unexplained scenario timeout
# in the run that got trampled, with nothing in its own log to explain
# it. Observed 2026-08-22 with several agents driving live-check from
# separate git worktrees at the same time.
#
# The slot is a hash of the checkout path, so each worktree gets its own
# directory and its own port block, stable across repeated runs in the
# same tree -- which keeps $MV_DIR/server.log and `down` predictable
# between invocations. An explicit MV_DIR or MV_*_PORT still wins.
#
# 64 slots is not a guarantee: two checkouts can hash to the same one.
# That is what the bind check in `up` is for -- it turns a residual
# collision into a named error instead of a silent trampling.
#
# MV_SLOT and the port bands come from live-slot.sh, sourced above.

# A shard (#1004) is one more instance of the same checkout, so it gets
# its own directory beside the slot's -- the ports come from live-slot.sh.
MV_DIR="${MV_DIR:-/tmp/mikroview-live-$MV_SLOT${MV_SHARD_INDEX:+-shard$MV_SHARD_INDEX}}"
MV_BIND="${MV_BIND:-127.0.0.1}"
HTTP_PORT="${MV_HTTP_PORT:-$MV_SLOT_HTTP_PORT}"
SYSLOG_TLS_PORT="${MV_SYSLOG_TLS_PORT:-$MV_SLOT_SYSLOG_TLS_PORT}"
MV_USER="live-admin"
MV_PASS="live-password-123"

if [ "$MV_BIND" = "127.0.0.1" ]; then
  MV_SCHEME=http
  # storePath even with enabled: false. The syslog-TLS listener loads a
  # certificate independently of the HTTPS one (main.go's
  # cfg.TLS.Enabled || cfg.Listen.SyslogTLS != ""), so a CA is still
  # generated here -- and without a path it lands on the
  # /var/lib/mikroview default that no developer machine can write.
  TLS_BLOCK="tls: {enabled: false, storePath: $MV_DIR/data/tls}"
  SECURE_COOKIE=false
  CURL_TLS=()
  # Syslog TLS runs even with tls.enabled=false, unlike httpRedirect:
  # mikroview loads a certificate when *either* the HTTPS listener or
  # syslogTls needs one, and starts this listener on syslogTls being
  # non-empty alone. It has to run here -- since #189 removed the
  # plaintext listeners this is mikroview's only syslog ingest, and
  # leaving it empty gave every browser scenario zero events.
  SYSLOG_TLS_ADDR="127.0.0.1:$SYSLOG_TLS_PORT"
  # A declared device, loopback mode only. Every feeder connects from
  # 127.0.0.1, so this stays the single device -- now with a stable id
  # -- which is what the token dialog's device pick-list (#326) and
  # every devices[0]-reading scenario get to rely on. NOT set in
  # $MV_BIND mode: the CHR's traffic arrives from a different address
  # there, so a second device would appear that no scenario declared.
  # devices[0] itself is no longer at risk from that: Registry.List
  # sorts configured devices first, then by id (#600), where it used to
  # return whatever order the map iterated in.
  DEVICES_BLOCK='devices: [{id: live-router, name: Live Router, sourceIp: 127.0.0.1}]'
else
  MV_SCHEME=https
  TLS_BLOCK="tls: {enabled: true, hosts: [\"$MV_BIND\", \"127.0.0.1\"], storePath: $MV_DIR/data/tls}"
  SECURE_COOKIE=true
  # The generated CA is trusted by nothing yet -- that is what
  # live-routeros.sh's `trust` step is for on the router side. Here the
  # harness is talking to a certificate it just watched get created.
  CURL_TLS=(-k)
  # On $MV_BIND, not loopback: the router fixture (#188) needs to reach
  # this listener the same way it reaches the HTTPS one above.
  SYSLOG_TLS_ADDR="$MV_BIND:$SYSLOG_TLS_PORT"
  DEVICES_BLOCK=''
fi

# MV_DEMO_DEVICES=1 declares the estate scripts/seed-demo.py feeds, which
# is the only way its pushed tables can ever be read back (#709). It also
# sets networks.home to the estate's inside blocks (#1481), below.
#
# A pushed rule/NAT/address table is keyed by *device id*. seed-demo.py
# mints its ingest tokens against the router names below and then streams
# syslog from one loopback address per router, so unless those addresses
# are declared here the registry invents a discovered device per source
# IP -- "127.0.0.1" and friends -- and the pushed tables sit under ids no
# device has. Both halves report success and never meet: the topography
# draws an unnamed waist card and boundary-derived zones, and the fall's
# bands read "not in a pushed rule table". seed-demo.py was written
# expecting this block to exist; its own comment calls guest-ap
# "declared in cfg.yaml", and nothing declared it.
#
# Opt-in, and set after both branches above deliberately: the gate's
# scenarios read devices[0], and internal/device.Registry.List is
# map-ordered, so declaring six devices unconditionally would make that
# nondeterministic. Unset, every existing caller behaves exactly as
# before.
#
# guest-ap is declared and never fed on purpose -- a router that has
# said nothing is part of the story the demo tells (#687).
#
# rb5009 and hap-ax3 are the city's own two boroughs (#870), added
# alongside the first four rather than replacing them. hap-ax3's uplink
# address is 10.0.10.9, inside rb5009's LAN -- but sourceIp here is where
# its *syslog* arrives from, which is a loopback address like every other
# router's, so the two are unrelated and 127.0.0.6 is not a typo.
if [ "${MV_DEMO_DEVICES:-}" = "1" ]; then
  DEVICES_BLOCK='devices: [{id: border-rb5009, name: border-rb5009, sourceIp: 127.0.0.1}, {id: office-hex, name: office-hex, sourceIp: 127.0.0.2}, {id: lab-crs, name: lab-crs, sourceIp: 127.0.0.3}, {id: guest-ap, name: guest-ap, sourceIp: 127.0.0.4}, {id: rb5009, name: rb5009, sourceIp: 127.0.0.5}, {id: hap-ax3, name: hap-ax3, sourceIp: 127.0.0.6}]'
  # networks.home (#1481): the seeded estate's inside lives on
  # documentation blocks (docs/design/sample-names.md), which read as
  # outside by address alone. The first /27 of 192.0.2.0/24 (router WANs,
  # design host) stays out: it is the outside part of the mixed block.
  # Demo only, like the devices: the gate's scenarios use 198.51.100.0/24
  # as outside sources (scanners, investigate targets), which this set
  # would turn inside.
  NETWORKS_BLOCK='networks:
  home: [198.51.100.0/24, 192.0.2.32/27, 192.0.2.64/27, 192.0.2.96/27, 192.0.2.128/27,
    192.0.2.160/27, 192.0.2.192/27, 192.0.2.224/28, 192.0.2.240/29, 192.0.2.248/29]'
fi

# The host half of SYSLOG_TLS_ADDR, for the feeders below to dial.
SYSLOG_TLS_HOST="${SYSLOG_TLS_ADDR%:*}"

# send_tls [source-ip] -- read complete syslog lines on stdin and deliver
# them over the TLS listener, mikroview's only syslog ingest since #189.
# Lines are newline-delimited: the listener splits a read on newlines when
# they are present and takes it whole when they are not, so this shape and
# RouterOS's unterminated one both land as one event per message.
#
# source-ip binds the client end of the connection, so the events arrive
# stamped with that address and internal/device.Registry files them under
# a different device (#600 needs a router config.yaml has *not* declared,
# and the harness declares the only loopback source it feeds from).
# Anything in 127.0.0.0/8 is local, so no interface has to be configured
# for it. Empty (the default) lets the kernel choose, which is 127.0.0.1
# and the declared router.
send_tls() {
  python3 -c '
import socket, ssl, sys, time
host, port = sys.argv[1], int(sys.argv[2])
src = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
lines = [l for l in sys.stdin.buffer.read().split(b"\n") if l]
# The certificate is self-signed and was generated seconds ago by the
# server under test. There is no chain to verify against, and verifying
# one is not what these scenarios exercise -- live-routeros.sh trust is
# where the real trust step is covered.
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE
with socket.create_connection((host, port), timeout=10, source_address=(src, 0) if src else None) as sock:
    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    with ctx.wrap_socket(sock, server_hostname=host) as tls:
        # One message per write, paced. The listener hands each parsed
        # line to a buffered channel with a non-blocking send and drops
        # on a full channel, so a single bulk write outruns the consumer
        # and silently loses events -- measured at 575 of 900 before this
        # pacing, 900 of 900 after. One write per message is also what a
        # real RouterOS router does, so this matches the shape the
        # listener was measured against.
        for i, line in enumerate(lines):
            tls.sendall(line + b"\n")
            if i % 25 == 24:
                time.sleep(0.01)
        # Close cleanly, and only once the server has acknowledged the
        # shutdown. Without this the last write is followed straight by
        # the socket close and the tail of the burst is lost -- measured
        # at 9 of 20, 11 of 24 and 46 of 49, with the listener reporting
        # dropped=0 throughout, because the lines never reached it at
        # all. It was intermittent rather than constant, and invisible
        # for any burst that happened to be a multiple of 25: those got
        # a pause from the pacing above after their final line, and
        # delivered 100 percent every time. That is what made this look
        # like detector flakiness for so long (issue #450) -- scenarios
        # send a 20-port scan, port_scan needs 15 distinct ports, and
        # the tail going missing put it either side of the threshold
        # from one run to the next.
        #
        # unwrap() sends TLS close_notify and waits for the reply, so
        # the server has read to EOF before the socket goes away. The
        # sleep covers the parse the listener still has to do after
        # that read.
        time.sleep(0.05)
        try:
            tls.unwrap()
        except OSError:
            pass
' "$SYSLOG_TLS_HOST" "$SYSLOG_TLS_PORT" "${1:-}"
}

build() {
  # #1363: computed here, before the frontend build below, and exported
  # as VERSION so vite.config.ts's `define` bakes the exact same string
  # into the bundle that the Go binary is stamped with a few lines down.
  # Without this the frontend always built as "dev:local" (its own
  # un-stamped default) while the server carried this real, unique-per-
  # build stamp -- a permanent mismatch that would have made every live
  # scenario either reload or show the freshness banner the instant it
  # opened a page, having nothing to do with what that scenario was
  # trying to check.
  #
  # -buildvcs=false further down stays: it is what stops `go build`
  # dying in a linked worktree (#348), and the sha below is read from git
  # explicitly instead.
  mv_sha="$(git rev-parse --short HEAD 2>/dev/null || echo nogit)"
  mv_dirty=""
  git diff --quiet HEAD 2>/dev/null || mv_dirty="-dirty"
  mv_stamp="$(cat VERSION 2>/dev/null || echo 0.0.0)+g${mv_sha}${mv_dirty}.$(date -u +%Y%m%dT%H%M%SZ)"
  export VERSION="$mv_stamp"

  # No /dev/null here, and the exit code is checked explicitly. `set -e`
  # alone already aborted `up` here on a fresh checkout (no
  # frontend/node_modules) -- but silently, because npm's own error was
  # being thrown away with it, and because `up` is meant to be run as
  # `eval "$(scripts/live-env.sh up)"` (the Makefile's live-check target):
  # `eval "$(cmd)"` only ever sees cmd's captured *stdout*, so a cmd that
  # dies before printing any `export ...` line leaves eval nothing to run
  # but an empty string -- which eval treats as success, whatever cmd's
  # real exit code was. The Makefile's own live-routeros-container comment
  # names this same trap (#613); this was its second bite (#617). A
  # message on stderr, printed here before returning control to a caller
  # that can no longer see the exit code, is what survives it.
  #
  # 1>&2 on the subshell, not a bare call: npm's own build banner and
  # vite's asset listing print to stdout, and stdout is exactly the
  # stream `eval "$(scripts/live-env.sh up)"` captures and executes. Left
  # unredirected that output becomes shell input the moment a build
  # succeeds too -- "> vite build" read as a redirection into a command
  # named "build" is how this was actually caught, as "eval: build: not
  # found" once npm's own text stopped going to /dev/null with the error.
  # MV_DEMO_BUILD=1 ships a self-destroying service worker, so a browser
  # holding an earlier build's precached shell drops it instead of
  # serving it back (#713). Without it a fix can be in the tree, in the
  # bundle and served correctly, and still be invisible to whoever is
  # reviewing the demo.
  #
  # Not set here: the live-check gate needs a real worker so
  # live-sw-navigation.mjs can prove a typed /api/* navigation reaches the
  # server (#753); a demo sets MV_DEMO_BUILD=1 itself (docs/demos.md,
  # "Seed it").
  if ! ( cd frontend && npm run build ) 1>&2; then
    echo "live-env: npm run build failed in frontend/ -- see the output above." >&2
    if [ ! -d frontend/node_modules ]; then
      echo "live-env: frontend/node_modules is missing -- run 'npm ci' in frontend/ first." >&2
    fi
    exit 1
  fi
  # touch .gitkeep for the same reason the Makefile's frontend target
  # does: rm -rf takes the only tracked file in here with it, and a live
  # check should not leave the tree dirty (#353).
  #
  # Each step says which one failed rather than being chained with `&&`.
  # As one chain this was silent: on the `big` runner `rm` was refused
  # ("cannot remove 'web/dist/.gitkeep': Permission denied", #1003), the
  # rest of the chain never ran, and the build below still succeeded --
  # an empty dist/ is a legal build, because API-only is a supported
  # product and web/embed.go's .gitkeep exists precisely so `go build`
  # works without a UI. The failure only surfaced 30 seconds later as a
  # probe timing out looking for a login field, and three perf runs were
  # measured against a binary with no app in it before anyone noticed.
  if ! rm -rf web/dist; then
    echo "live-env: could not clear web/dist -- the checkout is not writable by $(id -un) (uid $(id -u))." >&2
    echo "live-env: $(ls -ld web/dist 2>/dev/null || echo 'web/dist is missing')" >&2
    exit 1
  fi
  mkdir -p web/dist || { echo "live-env: could not create web/dist." >&2; exit 1; }
  cp -r frontend/dist/. web/dist/ || { echo "live-env: could not copy frontend/dist into web/dist." >&2; exit 1; }
  touch web/dist/.gitkeep || { echo "live-env: could not touch web/dist/.gitkeep." >&2; exit 1; }

  # And then prove it, rather than trusting that the four steps above
  # did what they said. This is what makes a UI-less live binary
  # impossible rather than merely unlikely: every live check, every
  # scenario and the perf probe alike is built through this function, so
  # one assertion here covers all of them. web/embed.go's HasUI() answers
  # the same question at runtime, but by then the binary exists and the
  # answer arrives as a page of prose in a browser 30 seconds later.
  scripts/assert-ui-built.sh web/dist || exit 1

  # -buildvcs=false: this binary is a throwaway built into a temp dir,
  # run by the scenarios and deleted, so nothing ever reads its VCS
  # stamp. Stamping it also fails outright in a linked git worktree --
  # "error obtaining VCS status: exit status 128" -- which took the whole
  # live check down for anyone not working in a plain clone (#348).
  # Stamp the binary so the running instance can say which build it is.
  # Without this every demo called itself "dev:local" (main.go's no-ldflags
  # fallback), so an instance built before a fix was indistinguishable in
  # the browser from one built after it -- which is how round 30 lost a
  # day to the owner reviewing a stale build and finding faults that were
  # already fixed in the tree. docs/demos.md carries the rule; this is what
  # makes it true. Same $mv_stamp the frontend build above was given, not
  # recomputed -- see this function's own top.
  go build -buildvcs=false -ldflags "-X main.version=$mv_stamp" -o "${1:-$MV_DIR/mikroview}" .
  echo "live-env: built $mv_stamp" >&2
}

# stage_binary -- put the binary the instance will run at $MV_DIR/mikroview.
#
# Normally that is a build. With MV_BINARY set it is a copy of a binary
# built once already: a sharded run (#1004) brings up several instances of
# the same checkout at once, and N concurrent build()s would all write
# web/dist and frontend/dist under each other. `make live-check-sharded`
# builds once with `live-env.sh build <path>` and hands every shard the
# result, so the shards run the same bytes and none of them races the
# tree. A CI shard is its own checkout and just builds.
stage_binary() {
  if [ -n "${MV_BINARY:-}" ]; then
    if [ ! -x "$MV_BINARY" ]; then
      echo "live-env: MV_BINARY=$MV_BINARY is not an executable file" >&2
      exit 1
    fi
    cp "$MV_BINARY" "$MV_DIR/mikroview"
    echo "live-env: using prebuilt $MV_BINARY" >&2
    return
  fi
  build
}

# True if anything is listening on the given TCP port on this host.
# Prefers ss; falls back to a bash /dev/tcp connect probe where it is
# absent (the container images used by live-container have no iproute2).
up() {
  # Always start from nothing. Without this an earlier instance keeps the
  # port, the new binary fails to bind, and the admin registration lands
  # on the *old* server -- which answers 409 and looks like a bug in the
  # thing under test rather than in the harness.
  down >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    # --max-time, because this loop waits for our *own* previous instance
    # to stop answering. A foreign process on the port that accepts a
    # connection and never replies would otherwise hang each iteration on
    # curl's default (effectively unbounded) timeout, turning a 5-second
    # wait into minutes -- found while testing the bind check below.
    if ! curl -fsS --max-time 2 "${CURL_TLS[@]+"${CURL_TLS[@]}"}" "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/healthz" >/dev/null 2>&1; then break; fi
    sleep 0.25
  done
  # Refuse to proceed if something still holds a port after our own
  # teardown, rather than deleting $MV_DIR and racing it. Whatever is
  # listening is not ours -- `down` above already stopped anything this
  # slot started -- so it is another checkout that hashed to the same
  # slot, or an unrelated process. Both cases need a human choice, and
  # the destructive step is the very next line.
  for port in "$HTTP_PORT" "$SYSLOG_TLS_PORT"; do
    if mv_port_in_use "$port"; then
      echo "live-env: port $port is still in use after teardown." >&2
      echo "live-env: another live check is probably running from a different checkout." >&2
      echo "live-env: set MV_DIR and MV_HTTP_PORT/MV_SYSLOG_TLS_PORT to run alongside it." >&2
      exit 1
    fi
  done
  rm -rf "$MV_DIR"; mkdir -p "$MV_DIR/data"
  stage_binary
  # ADDING A PERSISTED STORE TO MIKROVIEW? IT NEEDS A LINE IN THE CONFIG
  # BELOW. Every store gets an explicit path under $MV_DIR/data, because
  # a store left at its /var/lib/mikroview default cannot be written by
  # this account -- and checkStoresUsable (storage_preflight.go) walks
  # backedUpStores and refuses to start on the first unusable path
  # (#536). So the moment a new store joins that list, this config has to
  # name it or nothing boots here.
  #
  # That failure is invisible to every unit test, and it does not look
  # like what it is. What you see is every scenario header followed by no
  # RESULT: line at all, each one printing "MV_URL unset -- run: eval
  # ..." -- because up() never got far enough to export MV_URL. #487's
  # setup store landed exactly that way. When up() times out, read
  # $MV_DIR/server.log first: the refusal names the store and the path.
  # The on-disk event history (#856) is on here, and its key sits beside
  # the data directory rather than inside it -- which is the rule the
  # feature exists to keep, so the harness has to model it rather than
  # take the shortcut. Retention is off by default everywhere else; the
  # gate turns it on so the write path is exercised on every run rather
  # than only by unit tests. live-history.mjs reads $MV_DIR to check it.
  head -c 32 /dev/urandom | base64 > "$MV_DIR/history.key"
  chmod 600 "$MV_DIR/history.key"

  cat > "$MV_DIR/cfg.yaml" <<EOF
listen: {syslogTls: "$SYSLOG_TLS_ADDR", http: "$MV_BIND:$HTTP_PORT", httpRedirect: ""}
$TLS_BLOCK
$(mv_store_block "$MV_DIR/data" "$SECURE_COOKIE")
history: {enabled: true, keyFile: "$MV_DIR/history.key", dir: "$MV_DIR/data/history"}
publicUrl: "$MV_SCHEME://localhost:$HTTP_PORT"
${NETWORKS_BLOCK:-}
$DEVICES_BLOCK
EOF
  # MV_TEST_HOOKS=1 registers POST /api/test/clock and POST /api/test/reset
  # (#1063, #1064) -- the clock a watch-window scenario moves forward
  # instead of waiting real minutes for a window to close, and the reset
  # session() calls so each scenario starts on an instance that has seen
  # nothing. Deliberately an environment variable rather than a config
  # key: it is not an operator setting and does not appear in
  # docs/configuration.md. It is set here and only here, so the routes
  # exist on a harness instance and nowhere else. The server logs a
  # warning naming both routes when it sees it.
  #
  # MV_TEST_PASSWORDLIST_URL (honoured only alongside MV_TEST_HOOKS=1)
  # points the common-password list's daily fetch at a closed local port,
  # so the run makes no outbound request and downloads nothing (#1202).
  MV_TEST_HOOKS=1 MV_TEST_PASSWORDLIST_URL="$MV_PASSWORDLIST_OFFLINE_URL" \
    MIKROVIEW_CONFIG="$MV_DIR/cfg.yaml" "$MV_DIR/mikroview" > "$MV_DIR/server.log" 2>&1 &
  echo $! > "$MV_DIR/pid"
  # From here to the last thing that can fail (TOTP confirm below), a
  # curl/python hiccup would otherwise trip set -e and exit with the
  # server already running -- Makefile's `live-check` only arms its own
  # `down` trap *after* `up` returns, precisely so `up`'s "port already in
  # use" refusal (which happens before the server is spawned) isn't undone
  # by a spurious `down`. That reasoning does not cover a failure here,
  # after spawn, so this instance would otherwise leak until the next
  # `up`'s own `down >/dev/null 2>&1 || true` reclaims it (R6B-F1).
  # Cleared once up() has nothing left that can fail.
  trap 'down >/dev/null 2>&1 || true' EXIT

  for _ in $(seq 1 40); do
    if curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/healthz" >/dev/null 2>&1; then break; fi
    sleep 0.25
  done

  # MV_FIRST_RUN=1 leaves the instance as a fresh install is: no account,
  # so the browser lands on the create-account screen and the setup code
  # is still waiting in server.log. Only scripts/live-setup-code.sh asks
  # for this -- every other check wants the admin below. MV_USER and
  # MV_PASS are still exported, as the account the check should create.
  if [ "${MV_FIRST_RUN:-}" = "1" ]; then
    trap - EXIT
    echo "export MV_URL=$MV_SCHEME://$MV_BIND:$HTTP_PORT"
    echo "export MV_USER=$MV_USER"
    echo "export MV_PASS=$MV_PASS"
    echo "export MV_DIR=$MV_DIR"
    echo "export MV_SYSLOG_TLS_PORT=$SYSLOG_TLS_PORT"
    return 0
  fi

  # The first admin, with the setup code the server just logged (#1415)
  # -- read from server.log the way an operator reads it, and sent over
  # stdin so it never sits in a process listing. Nothing prints it: this
  # function's stdout is eval'd by the caller.
  local setup_code
  setup_code="$(mv_wait_setup_code 40 cat "$MV_DIR/server.log")" || {
    echo "live-env: no setup code in $MV_DIR/server.log -- the server did not log the first-run line" >&2
    exit 1
  }
  jar="$MV_DIR/admin.cookies"
  printf '{"username":"%s","password":"%s","setupCode":"%s"}' "$MV_USER" "$MV_PASS" "$setup_code" |
    curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" -c "$jar" -X POST -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      --data-binary @- \
      "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/auth/register" >/dev/null

  # Enrol an authenticator-app factor for the admin (#1253, #1335).
  #
  # Every local account must hold a second factor -- requireAuth's
  # forced-enrolment door refuses an account without one everything but
  # the four enrolment routes. The admin this harness registers is
  # exactly such an account, so without this every scenario dies on its
  # first ordinary request: POST /api/test/reset answers 403 and
  # session() throws before a single check runs.
  #
  # Done here rather than in live-browser.mjs so the standalone shell
  # phase is covered by the same fix, and because it only has to happen
  # once: POST /api/test/reset clears events, flags, router state,
  # definitions and matches, but never accounts, so the factor survives
  # every scenario's reset.
  #
  # The secret is exported rather than kept, because enrolling a factor
  # also puts a second step in front of every sign-in: live-browser.mjs
  # needs it to finish the login it starts with MV_PASS.
  # #1418/#1422: totp/enrol now needs the account's own password in the
  # body, re-checked server-side on the same budget handleTOTPDelete
  # uses -- sent over stdin, same as the register call above, so it
  # never sits in this process's argv.
  totp_secret="$(printf '{"password":"%s"}' "$MV_PASS" |
    curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" -b "$jar" -c "$jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      --data-binary @- \
      "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/auth/totp/enrol" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])')"

  # RFC 6238 over the standard library: HMAC-SHA1 of the big-endian
  # 30-second counter, dynamic truncation, six digits -- the same thing
  # gauntlet's totp.go does, checked against GenerateTOTPCode for
  # matching secrets and counters rather than assumed compatible.
  # Prints the counter alongside the code, because confirming enrolment
  # spends that counter: VerifyTOTP's replay guard refuses it ever after,
  # so the first scenario to sign in has to know not to try it. The
  # counter is left in $MV_DIR for live-browser.mjs to read (see
  # freshTotpCode there).
  totp_pair="$(python3 -c '
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
raw = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
counter = int(time.time()) // 30
mac = hmac.new(raw, struct.pack(">Q", counter), hashlib.sha1).digest()
o = mac[-1] & 0x0F
print(counter, "%06d" % ((struct.unpack(">I", mac[o:o + 4])[0] & 0x7FFFFFFF) % 1000000))
' "$totp_secret")"
  totp_counter="${totp_pair%% *}"
  totp_code="${totp_pair##* }"

  totp_confirm="$(curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" -b "$jar" -c "$jar" -X POST \
    -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
    -d "{\"code\":\"$totp_code\"}" \
    "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/auth/totp/confirm")"
  # The first second factor is held until its recovery codes are
  # confirmed (#1202): the answer says pendingConfirmation: true and the
  # door stays shut until POST /api/auth/recovery-codes/confirm (empty
  # object body). The codes themselves are not kept. The cookie jar
  # carries the session, and the confirm hands this browser a fresh one.
  if printf '%s' "$totp_confirm" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("pendingConfirmation") is True else 1)'; then
    curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" -b "$jar" -c "$jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      -d '{}' \
      "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/auth/recovery-codes/confirm" >/dev/null
  fi
  echo "$totp_counter" > "$MV_DIR/totp-last-counter"
  trap - EXIT

  echo "export MV_URL=$MV_SCHEME://$MV_BIND:$HTTP_PORT"
  # The same instance under the name passkeys need (#1250). A WebAuthn
  # credential is bound to the publicUrl the relying party was built
  # from, and NewRelyingParty (internal/api/webauthn.go) refuses an IP
  # literal outright -- PasskeyStatusIP -- so MV_URL's 127.0.0.1 form
  # cannot register one however the browser reaches it. "localhost" is
  # the one hostname a browser treats as a secure context over plain
  # http, which is what makes passkeys testable here without TLS.
  # MV_URL stays as it is: every other scenario is happier on the
  # literal address than on a name that may resolve to ::1 first.
  echo "export MV_PUBLIC_URL=$MV_SCHEME://localhost:$HTTP_PORT"
  echo "export MV_TOTP_SECRET=$totp_secret"
  echo "export MV_USER=$MV_USER"
  echo "export MV_PASS=$MV_PASS"
  echo "export MV_DIR=$MV_DIR"
  # No MV_SYSLOG_PORT: there is no plaintext listener to point it at any
  # more, and exporting a dead port invites scenarios to hand-roll a UDP
  # feed that silently delivers nothing (which is exactly what happened).
  echo "export MV_SYSLOG_TLS_PORT=$SYSLOG_TLS_PORT"
}

# syslog N [label] -- N synthetic RouterOS firewall lines over syslog TLS.
syslog() {
  python3 - "${1:-100}" "${2:-live-test-rule}" <<'PY' | send_tls
import sys
n, label = int(sys.argv[1]), sys.argv[2]
for i in range(n):
    print(f"firewall,info D|{label}| forward: in:ether1 out:bridge1, "
          f"connection-state:new, proto TCP (SYN), "
          f"203.0.113.{i%250}:{5000+i%1000}->192.168.1.10:443, len 60")
PY
  echo "sent ${1:-100} events labelled ${2:-live-test-rule}" >&2
}

# perfseed [SCANS] [EVENTS] -- the seed the perf probe measures against
# (#1100). Two halves down one connection: EVENTS bulk stream lines for
# the live view, and SCANS port scans so the docket the probe scrolls
# actually holds flag cards.
#
# `syslog N perf-seed` alone sent every line to port 443, so no detector
# ever fired: the probe printed "0 flag cards in the DOM" on every run,
# including the one that recorded the baseline, and its docket-scroll
# phase measured scrolling an empty list. Each scan here is 16 distinct
# destination ports from one source, well clear of port_scan's shipped
# threshold of 15 distinct ports in 60 seconds. 20, not 16, for the
# margin live-flags-clearing and live-docket-sort-filter already take:
# the threshold is a floor on *delivered* events, and the listener drops
# on a full channel, so a scan sized at the threshold stops raising a
# flag the moment one event is lost.
#
# Sources stay inside the documentation ranges: 203.0.113.0/24 for the
# stream lines, 198.51.100.0/24 then 192.0.2.0/24 for the scanners. That
# is what caps SCANS at 508 -- raising it needs a range to put them in,
# not a bigger number here.
perfseed() {
  local scans="${1:-500}" events="${2:-3000}"
  if [ "$scans" -gt 508 ]; then
    echo "perfseed: SCANS is capped at 508 -- one source per address in the two documentation ranges" >&2
    exit 2
  fi

  python3 - "$events" <<'PY' | send_tls
import sys
events = int(sys.argv[1])
for i in range(events):
    print(f"firewall,info D|perf-seed| forward: in:ether1 out:bridge1, "
          f"connection-state:new, proto TCP (SYN), "
          f"203.0.113.{i%250}:{5000+i%1000}->192.168.1.10:443, len 60")
PY

  # All scans in one burst, deliberately. Until #1109 the engine read
  # events from its own 4096-slot queue and dropped the rest of a burst
  # from *detection* while the listener stored every line: 500 sources
  # sent at once raised no flags at all (2026-09-10, #1107), and this
  # seed had to pace itself in chunks of 50 to stay under it. The engine
  # now checks every event straight from the store by cursor, so the
  # burst is the proof: SCANS sources sent at once must raise SCANS
  # port_scan flags.
  python3 - "$scans" <<'PY' | send_tls
import sys
scans = int(sys.argv[1])
nets = ("198.51.100", "192.0.2")
for s in range(scans):
    src = f"{nets[s // 254]}.{1 + s % 254}"
    for p in range(20):
        print(f"firewall,info D|perf-seed-scan| forward: in:ether1 out:bridge1, "
              f"connection-state:new, proto TCP (SYN), "
              f"{src}:{40000 + p}->192.168.1.10:{1000 + p}, len 60")
PY

  echo "sent ${events} stream events and ${scans} port scans" >&2
}

# raw LINE... -- deliver exact syslog lines over one connection, for
# scenarios needing a specific shape (a control-port hit, say) rather
# than the bulk generators. Scenarios must use this rather than opening
# their own socket: there is no plaintext listener left for them to
# talk to.
raw() {
  printf '%s\n' "$@" | send_tls
}

# rawfrom SOURCE-IP LINE... -- the same, appearing to come from
# source-ip, and so landing under that device -- see send_tls. Use raw
# for the declared router.
rawfrom() {
  local src="$1"; shift
  printf '%s\n' "$@" | send_tls "$src"
}

# portscan N [source-ip] -- N distinct destination ports from one source
# IP, inside the default port-scan window, so a real port_scan flag gets
# raised rather than synthesized -- for scenarios (live-verdicts.mjs,
# live-flags-expectations.mjs) that need an actual flag to judge, not
# just events in the table. source-ip defaults to 198.51.100.77;
# pass a different one to raise a second, independent flag.
portscan() {
  python3 - "${1:-20}" "${2:-198.51.100.77}" <<'PY' | send_tls
import sys
n, src = int(sys.argv[1]), sys.argv[2]
for i in range(n):
    print(f"firewall,info D|scan-src| forward: in:ether1 out:bridge1, "
          f"connection-state:new, proto TCP (SYN), "
          f"{src}:{40000+i}->192.168.1.10:{1000+i}, len 60")
PY
  echo "sent a ${1:-20}-port scan from ${2:-198.51.100.77}" >&2
}

# recon N [source-ip] [dest-port] -- N distinct *internal* destinations
# from one LAN source inside internal_recon's default 60s window, each
# reached on a stated port, so a real internal_recon flag is raised
# carrying evidence pairs (#641) rather than the test synthesizing them.
# source-ip defaults to 192.168.1.60 and the port to 445; pass a
# different source to raise a second, independent flag.
recon() {
  python3 - "${1:-12}" "${2:-192.168.1.60}" "${3:-445}" <<'PY' | send_tls
import sys
n, src, port = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
for i in range(n):
    print(f"firewall,info D|recon-src| forward: in:ether1 out:bridge1, "
          f"connection-state:new, proto TCP (SYN), "
          f"{src}:{40000+i}->192.168.1.{100+i}:{port}, len 60")
PY
  echo "sent a ${1:-12}-destination internal sweep from ${2:-192.168.1.60} on port ${3:-445}" >&2
}

down() {
  if [ -f "$MV_DIR/pid" ]; then live_stop_pid "$(cat "$MV_DIR/pid")"; fi
  # Belt and braces: a run killed mid-way leaves no pid file but may leave
  # the process, and the next `up` would then silently talk to it.
  live_stop_matching "$MV_DIR/mikroview"
  rm -rf "$MV_DIR"
}

# upgrade -- rebuild and restart the running instance *in place*: same
# $MV_DIR data, same cfg.yaml, same admin session cookies, only a new
# VERSION and the binary/frontend bundle it stamps. `up` always boots a
# fresh instance, which cannot exercise #1363 at all -- the whole defect
# is what an *already-open tab* does when the server behind it changes
# out from under it, #1362's own case. This is what lets
# live-freshness-reload.mjs watch that happen for real, with a real
# service worker, rather than asserting on freshness.svelte.ts in
# isolation the way the vitest suite already does.
#
# Requires `up` to have stood one up already -- refuses rather than
# silently starting a fresh instance nothing has signed into yet.
upgrade() {
  if [ ! -f "$MV_DIR/pid" ]; then
    echo "live-env: no running instance in $MV_DIR -- run 'up' first." >&2
    exit 1
  fi
  local old_pid
  old_pid="$(cat "$MV_DIR/pid")"
  kill "$old_pid" 2>/dev/null || true
  for _ in $(seq 1 40); do
    kill -0 "$old_pid" 2>/dev/null || break
    sleep 0.25
  done
  # build()'s own $mv_stamp is timestamped to the second
  # (date -u +%Y%m%dT%H%M%SZ) -- sleep past the second the instance's
  # first build landed in, so a rebuild moments later is provably a
  # different VERSION rather than betting on the rebuild itself (npm
  # plus go, normally several seconds) taking that long on every host.
  sleep 1.1
  build "$MV_DIR/mikroview"
  MV_TEST_HOOKS=1 MV_TEST_PASSWORDLIST_URL="$MV_PASSWORDLIST_OFFLINE_URL" \
    MIKROVIEW_CONFIG="$MV_DIR/cfg.yaml" "$MV_DIR/mikroview" > "$MV_DIR/server.log" 2>&1 &
  echo $! > "$MV_DIR/pid"
  for _ in $(seq 1 40); do
    if curl -fsS "${CURL_TLS[@]+"${CURL_TLS[@]}"}" "$MV_SCHEME://$MV_BIND:$HTTP_PORT/api/healthz" >/dev/null 2>&1; then break; fi
    sleep 0.25
  done
}

case "${1:-}" in
  up) up ;;
  # build PATH -- build the binary (and the UI it embeds) to PATH without
  # standing anything up, for MV_BINARY above.
  build) shift; [ -n "${1:-}" ] || { echo "usage: $0 build PATH" >&2; exit 2; }; mkdir -p "$(dirname "$1")"; build "$1" ;;
  syslog) shift; syslog "$@" ;;
  raw) shift; raw "$@" ;;
  rawfrom) shift; rawfrom "$@" ;;
  perfseed) shift; perfseed "$@" ;;
  portscan) shift; portscan "$@" ;;
  recon) shift; recon "$@" ;;
  upgrade) upgrade ;;
  down) down ;;
  *) echo "usage: $0 {up|build PATH|syslog N [label]|perfseed [SCANS] [EVENTS]|raw LINE...|rawfrom SRC-IP LINE...|portscan N [src-ip]|recon N [src-ip] [port]|upgrade|down}" >&2; exit 2 ;;
esac
