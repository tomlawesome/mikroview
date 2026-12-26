#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""The checks one upgrade cell makes after the update (#1580).

Run by scripts/upgrade-cell.sh only, with its work folder as the one argument
and the session's secrets as JSON on standard input. Each function below is
one check, named as in docs/decisions/upgrade-matrix.md, points 12 to 24 and 33. The
first that fails ends the run: its name goes to <work>/check and one line to
<work>/detail, neither ever holding a secret. Standard library only.
"""
import datetime
import hashlib
import importlib.util
import io
import json
import os
import re
import ssl
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request

START_WITHIN = 60  # seconds, point 12
STAYS_UP = 10

# What the server says in a WARN line when it could not read something it
# keeps, and runs on without it (point 23). A document store that does not
# open stops the server instead, which `start` sees. Literal text from the Go
# source: these are the phrases marked "fails" in the table of
# docs/decisions/upgrade-matrix.md, which says which file logs each and why.
# scripts/upgrade-matrix.test.sh fails when the three do not agree.
STORE_LOST = (
    "persist: ",  # every document store moving onto Postgres, by any logger
    "listing it stopped there and the rest is not read",
    "moving the JSON files onto Postgres did not finish",
    "holds data but",
    "history.keyFile is set but could not be used",
    "on-disk event history is off: ",
    "could not read what the on-disk event history holds",
    "stopped reading the retained history",
    "could not list the retained history",
    "reading snapshots in ",
    "no snapshot directory resolved",
    "nothing is written and the next restart starts cold",
    "skipping snapshot ",
    "that part starts cold",
    "could not restore its state from the snapshot",
    "dropping a droplist entry loaded from disk",
    "is a plaintext match log written before v0.7.0",
    "is not a match log this build can read",
    "will NOT be migrated into Postgres",
    "counting matches failed",
    "could not be moved onto Postgres",
    "could not be listed to move onto Postgres",
    "the retention key could not be used",
    "was missing at start-up: rebuilt it from backup files on disk",
    "to rebuild the vault index",
    "to check for unreferenced files",
    "repaired the vault index: ",
)

# The parts of a warm-restart snapshot every old release in the window writes
# when it stops (point 33).
SNAPSHOT_PARTS = {"store", "devices", "engine"}

spec = importlib.util.spec_from_file_location(
    "session", os.path.join(os.path.dirname(os.path.abspath(__file__)), "upgrade-fixture-session.py"))
session = importlib.util.module_from_spec(spec)
spec.loader.exec_module(session)


class Failed(Exception):
    """A check that did not hold; the message is the detail. Text of a server or
    a tool goes in whole: upgrade-cell.sh hides secrets in it and then cuts it,
    and would not recognise half a secret (point 11)."""


def docker(*args):
    r = subprocess.run(["docker", *args], capture_output=True, check=False)
    if r.returncode != 0:
        raise Failed(f"docker {args[0]} failed: {r.stderr.decode(errors='replace').strip()}")
    return r.stdout


def copied_file(container, path):
    """A file from a container that has no shell. `docker cp` sends a tar."""
    with tarfile.open(fileobj=io.BytesIO(docker("cp", f"{container}:{path}", "-"))) as tar:
        return tar.extractfile(tar.getmembers()[0]).read()


class Cell:
    def __init__(self, work, secrets):
        with open(os.path.join(work, "cell.json")) as f:
            self.__dict__.update(json.load(f))
        with open(os.path.join(work, "manifest.json")) as f:
            self.manifest = json.load(f)
        self.work = work
        self.secrets = secrets
        self.base = f"https://{self.host}:{self.httpsPort}"
        self.admin = session.API(self.base)

    def log(self):
        r = subprocess.run(["docker", "logs", self.name], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
        text = r.stdout.decode(errors="replace")
        if r.returncode != 0:  # half a log, or none, would pass every check that looks for a bad line
            raise Failed(f"docker logs failed: {text.strip()}")
        return text

    def state(self, container):
        return json.loads(docker("inspect", container))[0]

    def item(self, path, field, what, match):
        """The one entry of a list that satisfies match."""
        got = self.admin.get(path)
        for entry in (got[field] if field else got) or []:
            if match(entry):
                return entry
        raise Failed(f"{what} is not in {path}")


def start(c):
    deadline = time.monotonic() + START_WITHIN
    while True:
        try:
            if c.admin._req("GET", "/api/healthz")[0] == 200:
                break
        except OSError:
            pass
        if time.monotonic() > deadline:
            state = c.state(c.name)["State"]
            raise Failed(f"health did not answer within {START_WITHIN} seconds (container {state['Status']}, "
                         f"exit code {state['ExitCode']})")
        time.sleep(1)
    before = c.state(c.name)
    want = c.state(c.candidate)["Id"]
    if before["Image"] != want:
        raise Failed("the running container is not the candidate image")
    time.sleep(STAYS_UP)
    after = c.state(c.name)
    if not after["State"]["Running"] or after["RestartCount"] or after["State"]["StartedAt"] != before["State"]["StartedAt"]:
        raise Failed(f"it stopped or restarted within {STAYS_UP} seconds of answering")


def no_setup_code(c):
    # The code itself must not reach the detail.
    if "create the first admin with setup code" in c.log():
        raise Failed("the log offers a setup code, so it found no accounts")


def sign_in(c):
    # The same browser as before the update, signed out. A new one may be
    # refused: that is the sign-in policy for unusual sign-ins, not a loss.
    c.admin.cookies.update(c.secrets["browser"])
    login = {"username": session.FIXTURE_ADMIN, "password": session.FIXTURE_PASSWORD}
    asked = c.admin.post("/api/auth/login", login)
    if "totp" not in (asked.get("secondFactor") or []):
        raise Failed("the admin was not asked for the second factor that was enrolled")
    # A code works once, and the session spent one: wait for a later step.
    while time.time() // 30 <= c.secrets["totpStep"]:
        time.sleep(1)
    c.admin.post("/api/auth/login/factor", {"code": session.totp_code_now(c.secrets["totpSecret"])})
    c.admin.get("/api/stats")
    viewer = session.API(c.base)
    viewer.post("/api/auth/login", {"username": session.FIXTURE_VIEWER, "password": session.FIXTURE_PASSWORD})
    if not viewer.cookies:
        raise Failed("the viewer's sign-in opened no session")


def upgraded_from(c):
    new = docker("run", "--rm", "--entrypoint", "/mikroview", c.candidate, "-version").decode().strip()
    if not c.oldVersion or not new:
        raise Failed("could not read both versions")
    want = f"upgraded from {c.oldVersion} to {new}"
    if not re.search(re.escape(want) + r"\s*$", c.log(), re.MULTILINE):
        raise Failed(f"the log has no line '{want}'")
    previous = c.admin.get("/api/upgrade").get("previous")
    if previous != c.oldVersion:
        raise Failed(f"/api/upgrade names '{previous}' as the previous version, not {c.oldVersion}")


def schema(c):
    fresh = f"{c.name}-fresh"
    for _ in range(120):
        if subprocess.run(["docker", "exec", fresh, "/mikroview", "-healthcheck"], capture_output=True, check=False).returncode == 0:
            break
        time.sleep(0.5)
    else:
        raise Failed("the candidate never answered on empty storage")

    def stamped(container, database):
        if c.shape == "postgres":
            return int(docker("exec", f"{c.name}-pg", "psql", "-U", "mikroview", "-d", database, "-Atc",
                              "select max(version) from schema_version"))
        return json.loads(copied_file(container, "/var/lib/mikroview/schema.json"))["schema"]

    want, got = stamped(fresh, "fresh"), stamped(c.name, "mikroview")
    if got != want:
        raise Failed(f"the storage is at schema {got}; a new install is at {want}")


def token(c):
    req = urllib.request.Request(c.base + "/api/events", headers={"Authorization": f"Bearer {c.secrets['apiToken']}"})
    try:
        # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- the cell's own https address
        urllib.request.urlopen(req, context=session.ssl_ctx, timeout=15).close()
    except urllib.error.HTTPError as e:
        raise Failed(f"the API token made before the update is answered with {e.code}") from None


def same(got, want, what):
    if got != want:
        raise Failed(f"{what} is {got!r} now, and was {want!r}")


# What the session seeded, each item whole in the manifest's `seeded`: where the
# API lists it, the fields that find it there, and the fields that must stay
# ("The seeded items" in the decision record, which also says what may change).
# "in.side" is a field of an object in the item.
ACCOUNT = ("/api/auth/users", None, ("username",),
           "id username role createdAt hasLocalPassword sso hasTOTP passkeyCount")
SEEDED = {
    "admin": ACCOUNT,
    "viewer": ACCOUNT,
    "token": ("/api/tokens", "tokens", ("name",), "id name kind device createdAt expiresAt"),
    "entity": ("/api/entities", "entities", ("type", "key"), "type key label tags"),
    "watchlist": ("/api/definitions", "definitions", ("name",),
                  ("id name description intent kind enabled scope params provenance available family detection "
                   "expectation.id expectation.name expectation.source expectation.destIp expectation.ports "
                   "expectation.sourceList expectation.invert expectation.observing expectation.includeStructuralNoise "
                   "expectation.permitted expectation.window expectation.boundary expectation.createdAt")),
    "flag": ("/api/flags", "flags", ("type", "target"),
             ("id type target detail firstSeen cleared clearedAt confidence reputationFloor reputation country evidence "
              "provisional size expectedSize verdict verdictBy verdictAt note priorVerdict priorVerdictAt priorNote")),
    "coverage": ("/api/coverage/declarations", "declarations", ("key",), "key reason declaredBy declaredAt"),
    "host": ("/api/hosts", "hosts", ("key",), "key iface ip label firstSeen mark.kind mark.reason mark.by mark.at"),
    "router": ("/api/devices", "devices", ("id",), "id name configured acceptedIp enrolledAt registeredAt firstSeen"),
    "memory": ("/api/stats", "memory", (), "maxMemory stored"),
}
MAY_RISE = {"flag": "count", "host": "events", "router": "eventCount"}
# Of the router, these are in the warm-restart snapshot and nowhere else.
IN_SNAPSHOT = {"firstSeen", "eventCount"}
ABSENT = type("Absent", (), {"__repr__": lambda self: "absent"})()


def kept(c):
    before = c.manifest.get("seeded") or {}
    cold = cold_start_meant(log_lines(c), c.errors)
    for name, (path, field, found_by, stay) in SEEDED.items():
        recorded(before.get(name), f"seeded {name}")
        kept_item(c, name, before[name], path, field, found_by, [f for f in stay.split() if not (cold and name == "router" and f in IN_SNAPSHOT)],
                  None if cold and name == "router" else MAY_RISE.get(name))
    kept_audit(c)
    kept_seen_values(c)
    kept_macs(c)
    kept_rule_use(c)
    kept_baseline(c)
    kept_setup_steps(c)


def kept_item(c, name, before, path, field, found_by, stay, counted):
    what = f"the seeded {name}"
    if found_by:
        now = c.item(path, field, what, lambda e: all(e.get(f) == before[f] for f in found_by))
    else:
        now = c.admin.get(path)[field]
    for full in stay:
        inside, _, last = full.rpartition(".")
        held, holds = (before.get(inside), now.get(inside) or {}) if inside else (before, now)
        recorded(held, f"{inside} of {what}")
        # The API leaves out what is empty, so a field that appeared is a change.
        same(holds.get(last, ABSENT), held.get(last, ABSENT), f"the {' of the '.join(filter(None, (last, inside)))} of {what}")
    if counted:
        recorded(before.get(counted), f"{counted} of {what}")
        if (now.get(counted) or 0) < before[counted]:
            raise Failed(f"the {counted} of {what} is {now.get(counted, ABSENT)!r} now, and was {before[counted]!r}")


def recorded(there, what):
    if not there:
        raise Failed(f"the session recorded no {what}, so nothing shows that it was kept")


def survived(before, now, key, what, fields, counted=False):
    """Every entry of before is in now, found by its key, with the same fields
    and, when it is counted, a count no lower. Which fields must survive, and
    why not the others: "A store that could not be read" in the decision record."""
    now = {e.get(key): e for e in now or []}
    for entry in before:
        name = f"{what} {entry[key]!r} of before the update"
        after = now.get(entry[key])
        if after is None:
            raise Failed(f"the {name} is gone")
        for field in fields:
            same(after.get(field), entry[field], f"the {field} of the {name}")
        if counted and (after.get("count") or 0) < entry["count"]:
            raise Failed(f"the count of the {name} is {after.get('count')} now, and was {entry['count']}")


def kept_macs(c):
    before = c.manifest.get("macs")
    recorded(before, "MAC")
    survived(before, c.admin.get("/api/devices/macs")["macs"], "mac", "MAC", ("firstSeen", "lastIp"))


def kept_rule_use(c):
    before = c.manifest.get("ruleUse") or {}
    recorded(before.get("rules") and before.get("recordingSince"), "rule use")
    now = c.admin.get("/api/rules")
    same(now.get("recordingSince"), before["recordingSince"], "the start of the rule use")
    survived(before["rules"], now["rules"], "rule", "rule", ("firstSeen",), counted=True)


def kept_baseline(c):
    before = c.manifest.get("baseline") or {}
    recorded(before.get("lines"), "baseline line")
    now = c.admin.get("/api/baseline/off")
    try:
        survived(before["lines"], now["lines"], "key", "baseline line",
                 ("srcIp", "dstIp", "port", "proto", "firstSeenToday", "outcome"), counted=True)
    except Failed as e:
        # Only lines seen today are in the answer, by the server's date; the
        # image has no time zone, so that is UTC.
        days = [datetime.datetime.fromtimestamp(a["generatedAt"] / 1000, datetime.UTC).date() for a in (before, now)]
        if days[0] != days[1]:
            raise Failed(f"the day changed from {days[0]} to {days[1]} during the cell, so the baseline says nothing about "
                         f"the lines of before the update; run the cell again ({e})") from None
        raise


def kept_setup_steps(c):
    before = c.manifest.get("setupWitnesses")
    recorded(before, "finished setup step")
    survived(before, c.admin.get("/api/setup/status")["witnesses"], "step", "finished setup step", ("receipt", "at"))


def kept_audit(c):
    recorded(c.manifest.get("audit"), "audit entry")
    now = {e["id"]: e for e in c.admin.get(session.AUDIT_PATH)["entries"]}
    for before in c.manifest["audit"]:
        what = f"the audit entry {before['id']} ({before['action']}) of before the update"
        after = now.get(before["id"])
        if after is None:
            raise Failed(f"{what} is gone")
        for field, value in before.items():
            same(after.get(field), value, f"the {field} of {what}")


def kept_seen_values(c):
    before = c.manifest.get("seenValues") or {}
    recorded(any(before.values()), "seen value")
    now = c.admin.get("/api/seen-values")["fields"]
    for field, values in before.items():
        first = {v["value"]: v["firstSeen"] for v in now.get(field) or []}
        for v in values or []:
            if v["value"] not in first:
                raise Failed(f"the seen {field} {v['value']!r} of before the update is gone")
            # Not lastSeen, which may rightly move either way (the decision
            # record says why).
            same(first[v["value"]], v["firstSeen"], f"the first-seen time of the {field} {v['value']!r}")


def event(c, rule, source_port):
    for e in c.admin.get("/api/events")["events"]:
        if e.get("ruleLabel") == rule and e.get("srcPort") == source_port:
            same(e["srcIp"], session.HOST_IP, "the event's source")
            same(e["dstIp"], session.DEST_IP, "the event's destination")
            same(e["deviceId"], session.DECLARED_ROUTER_ID, "the event's router")
            return True
    return False


def certificate(c):
    der = session.served_certificate(c.host, int(c.httpsPort))
    same(hashlib.sha256(der).hexdigest(), c.manifest["certificate"], "the certificate's fingerprint")
    if c.shape == "compose":
        with open(os.path.join(c.work, "folder/mikroview/certs/tls.crt")) as f:
            if ssl.PEM_cert_to_DER_cert(f.read()) != der:
                raise Failed("the served certificate is not the one in certs/")


def key(c):
    now = copied_file(c.name, "/etc/mikroview/keys/history.key")
    if not now or hashlib.sha256(now).hexdigest() != c.keySum:
        raise Failed("the key file changed")


def send_and_wait(c, rule, source_port):
    session.send_syslog(c.host, int(c.syslogPort), "tls", session.firewall_line(rule, source_port))
    for _ in range(20):
        if event(c, rule, source_port):
            return
        time.sleep(0.5)
    raise Failed("a line sent after the update from the enrolled router never became an event")


def ingest(c):
    send_and_wait(c, "upgrade-after", 40001)


def history(c):
    # The live list is in memory and starts empty after every restart, by
    # design. The history on disk is read by one thing, replaying a definition
    # over it, which answers with the span and the number of the events it
    # read. It needs a minute's span, so: wait that long since the line sent
    # before the update, send one more, and the replay has to start at the old
    # line and count all three (that one, `ingest`'s and this one).
    sent = c.manifest["eventSentAt"]
    time.sleep(max(0.0, sent + 62 - time.time()))
    send_and_wait(c, "upgrade-replay", 40002)
    watch = c.item("/api/definitions", "definitions", "the watchlist entry",
                   lambda d: d["name"] == c.manifest["watchlist"]["name"])
    receipt = c.admin.post(f"/api/definitions/{watch['id']}/replay", {}).get("receipt")
    if not receipt:
        raise Failed("the event sent before the update is not in the event history: a replay finds too little to read")
    window = receipt["window"]
    first = datetime.datetime.fromisoformat(window["start"][:19] + "+00:00").timestamp()
    if abs(first - sent) > 15 or window["eventCount"] != 3:
        raise Failed(f"the event history holds {window['eventCount']} events from {window['start']}, "
                     "not 3 from the one sent before the update")


def log_lines(c):
    """The candidate's log without its colours."""
    return [re.sub(r"\x1b\[[0-9;]*m", "", line) for line in c.log().splitlines()]


def listed(line, patterns):
    return any(re.search(p, line) for p in patterns)


def let_through(line):
    """An exception is seen each time it is used. The line goes out whole, and
    upgrade-cell.sh hides secrets in it."""
    print(f"upgrade-cell: let through, as listed under errors: {line.strip()}", flush=True)


def errors(c):
    for plain in log_lines(c):
        level = re.match(r"(?:\S+\s+)?(ERROR|WARN)\b", plain)
        if not level:
            continue
        if listed(plain, c.errors):
            let_through(plain)
        elif level[1] == "ERROR" or any(phrase in plain for phrase in STORE_LOST):
            raise Failed(f"unexpected line in the log: {plain.strip()}")


def cold_start_meant(lines, patterns):
    """The warnings that excuse a cold start, or nothing when it is not excused:
    every snapshot passed over was of another version, and each warning is
    listed. The words "no snapshot -- cold start" give no reason ("A cold start
    that is meant" in the decision record)."""
    if not any("no snapshot -- cold start" in line for line in lines):
        return []
    skipped = [line for line in lines if "skipping snapshot" in line]
    by_version = re.compile(r"skipping snapshot [^:\s]+: schema version \d+, this build reads version \d+\s*$")
    return skipped if all(by_version.search(line) and listed(line, patterns) for line in skipped) else []


def snapshot(c):
    lines = log_lines(c)
    # A dropped part of `engine`, which still counts as restored.
    for line in lines:
        if "engine state snapshot holds state for definition" not in line:
            continue
        name = re.search(r'holds state for definition "(.+)", which ', line)
        if not name or not any(name[1] in p and re.search(p, line) for p in c.errors):
            raise Failed(f"part of the warm-restart snapshot was dropped: {line.strip()}")
        let_through(line)
    # The server says once, at INFO, how it came back, and says something else
    # when snapshots are off: that is why a missing line fails.
    said = [line for line in lines if "warm start from " in line or "no snapshot -- cold start" in line]
    if not said:
        raise Failed("the log does not say that a warm-restart snapshot was read")
    reasons = cold_start_meant(lines, c.errors)
    for line in said:
        restored = re.search(r"warm start from .*, restored (\S+), cold \S+\s*$", line)
        if restored and SNAPSHOT_PARTS <= set(restored[1].split("+")):
            continue
        if "warm start from " in line or not reasons:
            raise Failed(f"the warm-restart snapshot did not come back whole: {line.strip()}")
        for through in (*reasons, line):
            let_through(through)


def config(c):
    with open(os.path.join(c.work, "folder/mikroview/config.yaml"), "rb") as f:
        if copied_file(c.name, "/etc/mikroview/config.yaml") != f.read():
            raise Failed("the update changed config.yaml")
    c.admin.get("/api/config/upgrade")
    # Declared in the old release's example, so it shows the file was read.
    c.item("/api/devices", "devices", "the example config's router", lambda d: d["id"] == "core-router")


CHECKS = [start, no_setup_code, sign_in, upgraded_from, schema, token, kept, certificate, key, ingest, history, errors, snapshot]


def main():
    work = sys.argv[1]
    name = "start"
    try:
        c = Cell(work, json.load(sys.stdin))
        for check in CHECKS + ([config] if c.shape == "compose" else []):
            name = check.__name__.replace("_", "-")
            check(c)
            print(f"upgrade-cell: ok {name}", flush=True)
    except Exception as e:  # noqa: BLE001 -- whatever went wrong, this check did not hold
        detail = str(e) if isinstance(e, (Failed, RuntimeError, OSError)) else f"{type(e).__name__}: {e}"
        for path, text in (("check", name), ("detail", detail)):
            with open(os.path.join(work, path), "w") as f:
                f.write(text)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
