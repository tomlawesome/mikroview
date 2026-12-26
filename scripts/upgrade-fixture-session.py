#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
#
# The scripted session scripts/record-upgrade-fixture.sh records: an
# admin, a viewer, an API token, a named entity, a watchlist entry, a
# flag, a coverage declaration, a host mark, and (v0.6.0 on) a declared
# router -- each only where the released version under test has it. It
# prints the manifest of what it created as one JSON object on stdout,
# and nothing else.
#
# It runs *inside a throwaway container sharing the recorded container's
# own network namespace*, not on the host, which is why every address
# here is 127.0.0.1 and a container port rather than a published one.
# That is not a preference: GitLab's runner hands jobs the runner host's
# Docker socket, so a `--publish`ed port lands on the runner host, where
# the job container cannot reach it (see .gitlab-ci.yml's test:container
# header). Sharing the namespace works the same way in both places.
#
# Its own file rather than a heredoc in the recording script because two
# modes now drive the identical session -- the file backend's tarball and
# the Postgres dump -- and a session that differed between them would
# make the two recordings of one release incomparable.
#
# Usage:
#   upgrade-fixture-session.py <base-url> <syslog-host> <syslog-port> \
#       <generation> <version> <syslog-mode> <declared-router>
#
# <declared-router> is "enrol" for scripts/upgrade-cell.sh (#1580), which
# cannot know beforehand which address the server will see: the session then
# adds the router and redeems an enrolment token for it, as the setup wizard
# has an operator do. It is "yes" when record-upgrade-fixture.sh wrote a
# config.yaml declaring DECLARED_ROUTER_ID/DECLARED_ROUTER_SOURCE_IP
# below under `devices:` -- every version from v0.6.0 on, because
# issue #1281 refuses a TLS syslog connection from an address nobody
# declared before the handshake even starts -- and "no" otherwise.
#
# MV_SESSION_KEEP_FD (upgrade-cell.sh only) names an open file descriptor.
# With it the session also changes one setting, notes the certificate it was
# served, reads back what upgrade-cell-checks.py compares entry by entry (see
# read_back), and writes to that descriptor what a later sign-in needs, as one JSON
# object: the second factor's secret, the time step its last code spent, the
# API token, and the cookies a signed-out browser keeps. Nothing else ever prints those.

import base64
import hashlib
import hmac
import json
import os
import re
import socket
import ssl
import struct
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import quote, urlsplit

CSRF_HEADER = "X-Requested-With"
CSRF_VALUE = "mikroview"
SESSION_COOKIE = "mikroview_session"

# Every credential and name this records is an obvious placeholder
# (owner ruling, docs/upgrades.md): never a real one, and identical
# across every recording so a reviewer only has to learn it once.
FIXTURE_ADMIN = "upgrade-fixture-admin"
FIXTURE_VIEWER = "upgrade-fixture-viewer"
FIXTURE_PASSWORD = "fixture-only-not-real"

# HOST_IP has to be a private (non-public) address for the v0.5.0+ host
# register to keep it at all (internal/hosts.isPublicIP) -- 172.16/12 is
# picked deliberately over 192.168.0.0/16 or 10.0.0.0/8, which is what
# this script's own real-address check greps for (the owner's own
# network is 192.168.x, per docs/decisions/upgrade-framework.md).
# DEST_IP is a plain RFC 5737 documentation address, never dereferenced
# as a host.
HOST_IP = "172.20.30.40"
HOST_MAC = "aa:bb:cc:00:ff:10"
IFACE = "ether1"
DEST_IP = "198.51.100.10"

# Matches the devices: entry record-upgrade-fixture.sh writes to
# config.yaml when declared_router is true -- same id and sourceIp, so
# the manifest and the config agree about which router this was. The
# sourceIp really is loopback, not a placeholder: the syslog line below
# is sent from inside this container's own network namespace, shared
# with the recorded container, so that connection's source address is
# 127.0.0.1 regardless of version.
DECLARED_ROUTER_ID = "upgrade-fixture-router"
DECLARED_ROUTER_SOURCE_IP = "127.0.0.1"

# What upgrade-cell.sh's session sets the event buffer to: 64 MiB, neither
# the default nor what the example config names.
CHANGED_MAX_MEMORY = 64 << 20

# The most entries one answer holds (internal/audit, maxLimit). A session makes
# some twenty.
AUDIT_PATH = "/api/audit?limit=2000"

ssl_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
ssl_ctx.check_hostname = False
ssl_ctx.verify_mode = ssl.CERT_NONE


class API:
    def __init__(self, base):
        self.base = base
        self.cookies = {}

    def _req(self, method, path, body=None):
        url = self.base + path
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"}
        if method != "GET":
            headers[CSRF_HEADER] = CSRF_VALUE
        if self.cookies:
            headers["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- base_url is the recording script's own https://127.0.0.1:<port>, not input from anyone else
            resp = urllib.request.urlopen(req, context=ssl_ctx, timeout=15)
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers
        # Every Set-Cookie, not just the first: gauntlet (#1202) answers a
        # sign-in with its known-browser cookie *before* the session
        # cookie, so keeping only the first one dropped the session. An
        # empty value is the server clearing that cookie.
        for set_cookie in resp.headers.get_all("Set-Cookie") or []:
            name, _, value = set_cookie.split(";")[0].partition("=")
            if value:
                self.cookies[name] = value
            else:
                self.cookies.pop(name, None)
        return resp.getcode(), resp.read(), resp.headers

    def post(self, path, body, ok=(200, 201)):
        sc, b, _ = self._req("POST", path, body)
        if sc not in ok:
            raise RuntimeError(f"POST {path}: {sc} {b!r}")
        return json.loads(b) if b else {}

    def get(self, path):
        sc, b, _ = self._req("GET", path)
        if sc != 200:
            raise RuntimeError(f"GET {path}: {sc} {b!r}")
        return json.loads(b)

    def put(self, path, body, ok=(200,)):
        sc, b, _ = self._req("PUT", path, body)
        if sc not in ok:
            raise RuntimeError(f"PUT {path}: {sc} {b!r}")
        return json.loads(b) if b else {}


def wait_for_health(api_base, attempts=120, delay=0.5):
    """Block until the recorded container answers /api/healthz.

    The recording script used to do this with curl on the host against a
    published port. Inside the container's own network namespace there is
    no curl and no published port, so the wait lives here, immediately
    before the first call that depends on it.
    """
    last = None
    for _ in range(attempts):
        try:
            req = urllib.request.Request(api_base + "/api/healthz", method="GET")
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- same fixed local address as API._req
            with urllib.request.urlopen(req, context=ssl_ctx, timeout=5) as resp:
                if resp.getcode() == 200:
                    return
        except Exception as exc:  # noqa: BLE001 -- any failure means "not yet"
            last = exc
        time.sleep(delay)
    raise SystemExit(f"container never answered {api_base}/api/healthz: {last}")


def totp_code_now(secret_b32, step=30, digits=6):
    """The current RFC 6238 TOTP code for a base32 secret, stdlib only
    (hmac/hashlib/base64/struct -- no third-party TOTP library),
    matching internal/auth/totp.go's own algorithm and parameters
    (HMAC-SHA1, a 30-second step, 6 digits): the counter is the number
    of 30-second steps since the epoch, HMAC-SHA1'd with the secret,
    then RFC 4226 §5.3's dynamic truncation picks 4 bytes out of the
    20-byte digest and masks their top bit before taking it mod 10**6.
    VerifyTOTP accepts the current step and one step either side, so a
    few seconds of latency between computing this and the server
    checking it does not matter.
    """
    secret = base64.b32decode(secret_b32 + "=" * (-len(secret_b32) % 8), casefold=True)
    counter = int(time.time() // step)
    digest = hmac.new(secret, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = int.from_bytes(digest[offset : offset + 4], "big") & 0x7FFFFFFF
    return str(code % (10**digits)).zfill(digits)


def enrol_second_factor_if_required(api):
    """Enrols an authenticator-app (TOTP) factor for the caller's own
    just-signed-in account, if the server demands one before it will
    do anything else.

    Since v0.6.1 (#1253) every local account is stopped at a forced
    "set up your second factor" gate on its first sign-in, and
    POST /api/auth/totp/enrol is the route that starts clearing it.
    Older images have no such route at all -- that generation of the
    server didn't have TOTP -- so a 404 here means "nothing to do",
    detected from the response the server actually gives rather than
    from comparing version strings, which keeps this working
    unmodified against whatever a later release changes. Any other
    non-200 is a real failure and is raised.

    Since #1418/#1422, a newer server also refuses this without the
    caller's own current password (checked server-side, never read
    back) -- sent unconditionally here, since an older server that
    predates the gate simply ignores the extra field.

    Since #1202 the first factor is also held until the recovery codes
    are confirmed; see the call after totp/confirm below.

    Returns the secret and the time step the code was made in, or
    (None, 0) where there was nothing to do.
    """
    status, body, _ = api._req("POST", "/api/auth/totp/enrol", {"password": FIXTURE_PASSWORD})
    if status == 404:
        return None, 0
    if status != 200:
        raise RuntimeError(f"POST /api/auth/totp/enrol: {status} {body!r}")
    secret = json.loads(body)["secret"]
    step = int(time.time() // 30)
    confirmed = api.post("/api/auth/totp/confirm", {"code": totp_code_now(secret)})
    # A server on gauntlet (#1202) holds the first second factor until the
    # person says they saved the recovery codes, and tells them so with
    # pendingConfirmation: true; until then the account is still held at
    # the door and the factor is not live. Older images never return the
    # field, and have nothing to confirm, so nothing is called for them.
    if isinstance(confirmed, dict) and confirmed.get("pendingConfirmation") is True:
        api.post("/api/auth/recovery-codes/confirm", {})
    return secret, step


def firewall_line(prefix, source_port):
    """One RouterOS firewall line from the fixture's host."""
    return (
        f"firewall,info A|{prefix}| forward: in:{IFACE} out:bridge1, "
        f"connection-state:new src-mac {HOST_MAC}, proto TCP (SYN), "
        f"{HOST_IP}:{source_port}->{DEST_IP}:443, len 60"
    )


def send_syslog(host, port, mode, line):
    with socket.create_connection((host, port), timeout=10) as sock:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        if mode == "tls":
            with ssl_ctx.wrap_socket(sock, server_hostname=host) as tls:
                tls.sendall(line.encode() + b"\n")
                time.sleep(0.5)
                try:
                    tls.unwrap()
                except OSError:
                    pass
        else:
            # v0.1.0 only: plain syslog TCP on :1514, no TLS (issue #188 added
            # the TLS listener at v0.2.0).
            sock.sendall(line.encode() + b"\n")
            time.sleep(0.5)


def served_certificate(host, port):
    """The certificate the server presents, in DER form."""
    with socket.create_connection((host, port), timeout=10) as sock, ssl_ctx.wrap_socket(sock) as tls:
        return tls.getpeercert(binary_form=True)


def wait_for(what, probe, attempts=40, delay=0.5):
    """Call probe until it returns something true, and return that."""
    for _ in range(attempts):
        found = probe()
        if found:
            return found
        time.sleep(delay)
    raise RuntimeError(f"gave up waiting for {what}")


def enrol_router(api, host, port):
    """Adds a router and enrols it at whatever address the server sees this
    client from, and returns that address. The first connection is there to be
    refused: the list of refused senders is where an operator reads the
    address too (#1281, #1291)."""
    api.post("/api/devices", {"name": DECLARED_ROUTER_ID})
    try:
        send_syslog(host, port, "tls", firewall_line("upgrade-probe", 39999))
    except OSError:
        pass  # refused before or during the handshake, as it should be
    refused = wait_for("the refused sender", lambda: api.get("/api/devices/refused"))
    if len(refused) != 1:
        raise RuntimeError(f"expected one refused sender, the server lists {len(refused)}")
    address = refused[0]["ip"]
    minted = api.post(
        f"/api/devices/{DECLARED_ROUTER_ID}/enrolment",
        {"password": FIXTURE_PASSWORD, "expectedAddress": address},
    )
    send_syslog(host, port, "tls", f"script,info mikroview-enrol {minted['token']}")
    wait_for(
        "the router to be enrolled",
        lambda: any(d["id"] == DECLARED_ROUTER_ID and d.get("acceptedIp") for d in api.get("/api/devices")["devices"]),
    )
    return address


def read_back(api):
    """What the session left in the stores a cell compares entry by entry. The
    line sent takes a moment to show in the flags and in the first five, so each
    is asked for until it does. The audit log comes last, to hold all the session
    did."""

    def when(path, what, field, shows):
        def probe():
            answer = api.get(path)
            return answer if shows(answer[field]) else None
        return wait_for(f"the line sent to show in {what}", probe)

    def one(entries, **fields):
        """The entry with these fields, whole."""
        found = [e for e in entries or [] if fields.items() <= e.items()]
        if len(found) != 1:
            raise RuntimeError(f"expected one entry with {fields}, the server lists {len(found)}")
        return found[0]

    def flow(line):
        return (line["srcIp"], line["dstIp"], line["port"]) == (HOST_IP, DEST_IP, 443)

    # Steps of the setup wizard: 2 is "logs arrive", 3 is "rules log".
    left = {
        "macs": when("/api/devices/macs", "the MACs", "macs", lambda macs: any(m["mac"] == HOST_MAC for m in macs))["macs"],
        "ruleUse": when("/api/rules", "the rule use", "rules", lambda rules: any(r["rule"] == "upgrade-fixture" for r in rules)),
        "baseline": when("/api/baseline/off", "the baseline", "lines", lambda lines: any(map(flow, lines))),
        "setupWitnesses": when("/api/setup/status", "the setup state", "witnesses",
                               lambda steps: {2, 3} <= {s["step"] for s in steps})["witnesses"],
        "seenValues": when("/api/seen-values", "the seen values", "fields", lambda fields: any(fields.values()))["fields"],
    }
    flag = {"type": "new_device", "target": HOST_MAC}
    flags = when("/api/flags", "the flags", "flags", lambda flags: any(flag.items() <= f.items() for f in flags or []))["flags"]
    users = api.get("/api/auth/users")
    left["seeded"] = {
        "admin": one(users, username=FIXTURE_ADMIN),
        "viewer": one(users, username=FIXTURE_VIEWER),
        "token": one(api.get("/api/tokens")["tokens"], name="upgrade-fixture-token"),
        "entity": one(api.get("/api/entities")["entities"], type="host", key=HOST_IP),
        "watchlist": one(api.get("/api/definitions")["definitions"], name="upgrade-fixture-watch"),
        "flag": one(flags, **flag),
        "coverage": one(api.get("/api/coverage/declarations")["declarations"], key="upgrade-fixture-boundary"),
        "host": one(api.get("/api/hosts")["hosts"], key=f"{IFACE}|{HOST_IP}"),
        "router": one(api.get("/api/devices")["devices"], id=DECLARED_ROUTER_ID),
        "memory": when("/api/stats", "the changed setting", "memory", lambda m: m["maxMemory"] == CHANGED_MAX_MEMORY)["memory"],
    }
    audit = api.get(AUDIT_PATH)
    if audit["hasMore"]:
        raise RuntimeError("the audit log is longer than one answer holds")
    left["audit"] = audit["entries"]
    return left


def refuse_secrets(manifest, secrets):
    """The manifest holds accounts and tokens as the API lists them, which is
    without any secret. Should a server ever list one, the session ends here,
    and says only where it was."""
    text = json.dumps(manifest)
    for name, value in secrets.items():
        if value and (value in text or hashlib.sha256(value.encode()).hexdigest() in text):
            raise RuntimeError(f"the server's answers hold the {name}, or its hash")
    for item in ("admin", "viewer", "token"):
        for field in manifest["seeded"][item]:
            if field == "value" or re.search("hash|secret|code", field, re.IGNORECASE):
                raise RuntimeError(f"the server lists a field {field!r} of the seeded {item}, which may be a secret")


def main():
    base_url, syslog_host, syslog_port, generation, version, syslog_mode, declared_router = sys.argv[1:8]
    syslog_port = int(syslog_port)
    keep_fd = os.environ.get("MV_SESSION_KEEP_FD", "")

    wait_for_health(base_url)
    api = API(base_url)
    manifest = {"version": version, "recordedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}

    # 1. The permanent admin, created by the same bootstrap endpoint the
    # setup wizard's first screen calls -- this also opens the session
    # every later call in this script uses.
    #
    # From #1415 on, the first admin also needs the one-time setup code the
    # server printed in its log. This container cannot read that log, so
    # record-upgrade-fixture.sh reads it with `docker logs` and hands it
    # over as MV_SETUP_CODE -- an environment variable, never argv, and
    # never written to the manifest. Releases before #1415 print no code and
    # get none.
    register_body = {"username": FIXTURE_ADMIN, "password": FIXTURE_PASSWORD}
    setup_code = os.environ.get("MV_SETUP_CODE", "")
    if setup_code:
        register_body["setupCode"] = setup_code
    api.post("/api/auth/register", register_body)
    manifest["adminUsername"] = FIXTURE_ADMIN

    # 1a. The admin just signed in above -- from v0.6.1 on, that account
    # can reach nothing else at all until it enrols a second factor
    # (#1253). Older images never ask; see
    # enrol_second_factor_if_required's own comment for how that is told
    # apart.
    secret, step = enrol_second_factor_if_required(api)
    manifest["secondFactorEnrolled"] = secret is not None

    # 2. A second, viewer-tier account.
    api.post("/api/auth/users", {"username": FIXTURE_VIEWER, "password": FIXTURE_PASSWORD, "role": "viewer"})
    manifest["viewerUsername"] = FIXTURE_VIEWER

    # 3. A read-only API token. Its raw value is returned exactly once and
    # is never written to the manifest -- only that one was created.
    # The admin's own password is part of the request on a gauntlet-era image;
    # an older image ignores the extra field.
    token = api.post("/api/tokens", {"name": "upgrade-fixture-token", "kind": "api", "password": FIXTURE_PASSWORD})
    manifest["apiTokenName"] = "upgrade-fixture-token"

    # 4. A named entity.
    api.post("/api/entities", {"type": "host", "key": HOST_IP, "label": "upgrade-fixture-host", "tags": ["fixture"]})
    manifest["entity"] = {"type": "host", "key": HOST_IP, "label": "upgrade-fixture-host"}

    # 5. A watchlist entry (POST /api/definitions), from v0.3.0 on.
    if generation in ("B", "C"):
        body = {
            "name": "upgrade-fixture-watch",
            "expectation": {
                "source": {"mac": "", "ip": HOST_IP},
                "sourceList": {"device": "", "list": ""},
                "destIp": "",
                "ports": [443],
                "invert": False,
                "includeStructuralNoise": False,
            },
        }
        api.post("/api/definitions", body)
        manifest["watchlist"] = {"name": "upgrade-fixture-watch", "ports": [443]}

    # 5a. Record the declared router before sending anything to it: it is
    # config.yaml, not this script, that actually enrols the address (see
    # record-upgrade-fixture.sh), but the syslog line below only gets
    # through at all because of it, from v0.6.0 on.
    if declared_router == "yes":
        manifest["declaredRouter"] = {"id": DECLARED_ROUTER_ID, "sourceIp": DECLARED_ROUTER_SOURCE_IP}
    elif declared_router == "enrol":
        address = enrol_router(api, syslog_host, syslog_port)
        manifest["declaredRouter"] = {"id": DECLARED_ROUTER_ID, "sourceIp": address}

    # 6. One syslog line, which raises a deterministic `new_device` flag
    # (first-ever traffic from HOST_MAC -- internal/flags.TypeNewDevice has
    # worked this way since v0.1.0) and, from v0.5.0 on, also registers the
    # host in the presence register a mark needs to exist first.
    event_sent_at = time.time()
    send_syslog(syslog_host, syslog_port, syslog_mode, firewall_line("upgrade-fixture", 40000))
    time.sleep(1.5)
    manifest["flag"] = {"type": "new_device", "target": HOST_MAC}

    # 7. A coverage declaration and a host mark, from v0.5.0 on.
    if generation == "C":
        coverage_key = "upgrade-fixture-boundary"
        api.put(f"/api/coverage/declarations/{quote(coverage_key, safe='')}", {"reason": "upgrade-fixture-coverage-reason"})
        manifest["coverage"] = {"key": coverage_key, "reason": "upgrade-fixture-coverage-reason"}

        host_key = f"{IFACE}|{HOST_IP}"
        api.put(f"/api/hosts/{quote(host_key, safe='')}/mark", {"kind": "intended", "reason": "upgrade-fixture-host-reason"})
        manifest["hostMark"] = {"key": host_key, "kind": "intended", "reason": "upgrade-fixture-host-reason"}

    # 8. For upgrade-cell.sh only: one setting changed through Settings, and
    # what the sign-in after the update needs (see the header).
    if keep_fd:
        api.put("/api/settings/store", {"maxMemory": CHANGED_MAX_MEMORY})
        manifest["setting"] = {"name": "store.maxMemory", "value": CHANGED_MAX_MEMORY}
        web = urlsplit(base_url)
        manifest["eventSentAt"] = event_sent_at
        manifest["certificate"] = hashlib.sha256(served_certificate(web.hostname, web.port)).hexdigest()
        manifest.update(read_back(api))
        refuse_secrets(manifest, {"API token": token["value"], "second factor's secret": secret,
                                  "password": FIXTURE_PASSWORD, **{f"cookie {k}": v for k, v in api.cookies.items()}})
        with os.fdopen(int(keep_fd), "w") as keep:
            json.dump({"totpSecret": secret, "totpStep": step, "apiToken": token["value"],
                       "browser": {k: v for k, v in api.cookies.items() if k != SESSION_COOKIE}}, keep)

    print(json.dumps(manifest))


if __name__ == "__main__":
    main()
