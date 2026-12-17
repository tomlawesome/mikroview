#!/usr/bin/env python3
"""Round 9 (#1587): build the two directions and the index from one data set.

Run from anywhere:  python3 docs/design/screens/settings/round-9/build.py

The two directions share the data story, the brief descriptions, the row
wording and almost all the CSS; only the arrangement differs. Each output
file is self-contained (no build step to view it). The YAML shown in the
copy block is deploy/config.example.yaml's own text, read at build time,
because that is exactly what the panel hands over today.
"""
import json
import pathlib
import re

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parents[4]
EXAMPLE = (REPO / "deploy" / "config.example.yaml").read_text().splitlines()

# Mock-ups use documentation ranges only: private-range examples in the
# file are redrawn in RFC 5737 ranges, keeping the last octet.
SWAP = [
    (re.compile(r"\b192\.168\.\d+\.(\d+)"), r"192.0.2.\1"),
    (re.compile(r"\b10\.\d+\.\d+\.(\d+)"), r"203.0.113.\1"),
]

# key, name shown, one-line description, default, reference section in
# docs/configuration.md ("" = it has no entry of its own, so no link).
GROUPS = [
    ("Access and sign-in", "", [
        ("ui", "ui", "Limit which addresses may open the web UI.",
         "every address may", "Limiting which addresses can reach the web UI"),
        ("publicUrl", "publicUrl", "The address people reach MikroView on. Passkeys need it.",
         "no passkeys", "Public URL"),
        ("oidc", "oidc", "Sign in through your own identity provider (SSO).",
         "local accounts only", "Single sign-on (OIDC/SSO)"),
        ("auth", "auth", "Session length, the secure cookie and the passkey rule for admins.",
         "1h sessions, 24h at most", "Authentication"),
        ("tls", "tls", "Use your own certificate instead of the one MikroView makes.",
         "its own certificate", "TLS"),
    ]),
    ("Lookups and names", "", [
        ("reputation", "reputation", "Add AbuseIPDB's abuse score to the IP lookup. Needs a free key.",
         "Shodan InternetDB only", "IP reputation lookup"),
        ("blocklist", "blocklist", "Which known-bad address feeds raise a flag on a match.",
         "both feeds on", "Local IP/CIDR blocklist matching"),
        ("netClass", "netClass", "Label an address as Tor, VPN, cloud or privacy relay.",
         "Tor, Private Relay, VPN", "Network attribution"),
        ("oui", "oui", "Name a device's maker from its hardware address.",
         "on", "MAC vendor lookups"),
        ("networks", "networks", "Public ranges that are inside your network.",
         "private ranges only", "Home networks"),
        ("ruleNames", "ruleNames · hostNames", "Friendly names in place of rule labels and host addresses.",
         "raw labels and addresses", "Friendly names"),
    ]),
    ("Detection", "", [
        ("flags", "flags", "Thresholds and time windows for every detector.",
         "shipped thresholds", "Behavioral flags"),
        ("watchlist", "watchlist", "Where watchlist matches are logged, and how many are kept.",
         "200,000 matches", "Watchlist"),
        ("baseline", "baseline", "How many days make a line on the map count as established.",
         "3 days of 14", "Baseline line register"),
        ("engine", "engine", "Detector state files, and how long a retired range must stay silent.",
         "6h silent", "Network segment decommissioning"),
    ]),
    ("Keeping and recovery", "", [
        ("backup", "backup", "Address and folder of the drop box routers push backups to.",
         "port 47022", "Router backups over SFTP"),
        ("snapshot", "snapshot", "How often the warm-restart snapshot is written, and how many are kept.",
         "every 5m, 6 kept", "Warm restart"),
        ("postgres", "postgres", "Keep accounts, flags and tokens in Postgres, off this host. One-way.",
         "JSON files on this host", "Postgres"),
        ("log", "log", "How much the server log says: debug, info, warn or error.",
         "info", "Logging"),
    ]),
    ("Where files are kept", "each only moves one file out of /var/lib/mikroview", [
        ("deviceMac", "deviceMac", "The register of every device MikroView has seen.",
         "mac-registry.json", "New-device detection"),
        ("deviceRegistry", "deviceRegistry", "Enrolled routers, and devices declared through the API.",
         "device-registry.json", ""),
        ("droplist", "droplist", "The ranges you have chosen to block.",
         "droplist.json", "Drop list"),
        ("prefs", "prefs", "Each person's presets, widgets and layout.",
         "preferences.json", "Preferences"),
        ("entities", "entities", "Labels and tags set under Admin, Entities.",
         "entities.json", "Entities"),
        ("coverage", "coverage", "Boundaries you have declared quiet on purpose.",
         "coverage.json", "Coverage-gap declarations"),
        ("hosts", "hosts", "Every host seen, and your marks on the quiet ones.",
         "hosts.json", "Host presence register"),
        ("seen", "seen", "Protocols and interfaces seen, for the filter menus.",
         "seen-values.json", "Seen filter values"),
        ("audit", "audit", "The log of who changed what, and when.",
         "audit.json", "Audit log"),
        ("setup", "setup", "Which setup steps were skipped or forced past.",
         "setup.json", "Setup wizard ledger"),
    ]),
]


def block(key):
    """The example file's own section for key: [[kind, text], ...]."""
    at = next(i for i, l in enumerate(EXAMPLE) if re.match(rf"# {key}:", l))
    start = at
    while start > 0 and EXAMPLE[start - 1].startswith("#") and not EXAMPLE[start - 1].startswith("# ==="):
        start -= 1
    end = at
    while end + 1 < len(EXAMPLE) and EXAMPLE[end + 1].startswith("#"):
        end += 1
    out = []
    for i in range(start, end + 1):
        text = EXAMPLE[i]
        for pat, to in SWAP:
            text = pat.sub(to, text)
        body = text[1:].strip()
        kind = "c" if i < at or body == "" or body.startswith("#") else "y"
        out.append([kind, text])
    return out


def data():
    groups = []
    for name, cap, rows in GROUPS:
        groups.append({
            "name": name, "cap": cap,
            "rows": [{"k": k, "n": n, "d": d, "u": u, "r": r, "b": block(k)} for k, n, d, u, r in rows],
        })
    return groups


def main():
    shared_css = (HERE / "src" / "shared.css").read_text()
    shared_js = (HERE / "src" / "panel.js").read_text()
    blob = json.dumps(data(), ensure_ascii=False).replace("</", "<\\/")
    for name in ("ar-list-then-block", "as-list-beside-block"):
        page = (HERE / "src" / f"{name}.html").read_text()
        page = page.replace("/*SHARED_CSS*/", shared_css)
        page = page.replace("/*SHARED_JS*/", shared_js)
        page = page.replace("/*DATA*/", blob)
        (HERE / f"{name}.html").write_text(page)
        print(f"{name}.html")
    n = sum(len(g["rows"]) for g in data())
    assert n == 29, n


if __name__ == "__main__":
    main()
