# shellcheck shell=bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# The syslog-over-TLS feeders shared by live-env.sh and live-container.sh
# (#1523). Sourced, never run; sourcing defines functions and nothing else.
# Same pattern as lib/chr-image.sh: a sourced shell library.
#
# Every feeder dials "$SYSLOG_TLS_HOST":"$SYSLOG_TLS_PORT", read when the
# feeder is called, so the sourcing harness sets both before feeding.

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
