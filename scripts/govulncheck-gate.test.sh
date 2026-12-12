#!/usr/bin/env bash
# shellcheck disable=SC2154  # rc and out are set by run() in lib/test-lib.sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/govulncheck-gate.py (#1558): the govulncheck JSON stream
# is gated against a reviewed not-affected list. Reachable ids must be
# listed; listed ids must still be reachable (no stale entries); every entry
# needs id, reason and issue.
set -u
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/govulncheck-gate.py"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
ok() { echo "ok - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

# Pretty-printed objects, concatenated, with noise objects around them.
header='{
  "config": {"protocol_version": "v1.0.0", "scanner_name": "govulncheck"}
}
{
  "progress": {"message": "Scanning your code"}
}
{
  "osv": {"id": "GO-2026-6278", "summary": "x"}
}
{
  "SBOM": {"modules": []}
}
'
reach() {  # reach <osv> -- a reachable finding
  printf '{\n  "finding": {\n    "osv": "%s",\n    "fixed_version": "v1.5.4",\n    "trace": [\n      {"module": "github.com/gorilla/websocket", "version": "v1.5.3", "package": "github.com/gorilla/websocket", "function": "WriteMessage", "receiver": "*Conn"},\n      {"module": "github.com/tomlawesome/mikroview", "package": "github.com/tomlawesome/mikroview/internal/web", "function": "handleWS"}\n    ]\n  }\n}\n' "$1"
}
modonly() {  # modonly <osv> -- module-level finding, not reachable
  printf '{\n  "finding": {\n    "osv": "%s",\n    "fixed_version": "v1.5.4",\n    "trace": [\n      {"module": "github.com/gorilla/websocket", "version": "v1.5.3"}\n    ]\n  }\n}\n' "$1"
}
pkgonly() {
  printf '{\n  "finding": {\n    "osv": "%s",\n    "trace": [\n      {"module": "example.com/m", "version": "v1.0.0", "package": "example.com/m/p"}\n    ]\n  }\n}\n' "$1"
}
entry() { printf '[{"id":"%s","reason":"%s","issue":"#1"}]' "$1" "$2"; }

run_gate() {  # run_gate <findings-file> <list-file>; sets rc and out
  run python3 "$SCRIPT" "$1" "$2"
}
expect_rc() {  # expect_rc <want> <name>
  if [ "$rc" = "$1" ]; then ok "$2 exits $1"; else bad "$2: expected exit $1 got $rc: $out"; fi
}
expect_out() {  # expect_out <fixed-string> <name>
  if grep -qF -- "$1" <<< "$out"; then ok "$2"; else bad "$2: output lacks [$1]: $out"; fi
}
expect_no_out() {
  if grep -qF -- "$1" <<< "$out"; then bad "$2: output unexpectedly has [$1]: $out"; else ok "$2"; fi
}

# 1. Reachable and listed: pass, reason printed.
{ printf '%s' "$header"; reach GO-2026-6278; } > "$TMP/f1.json"
entry GO-2026-6278 "frame never reaches the vulnerable path" > "$TMP/l1.json"
run_gate "$TMP/f1.json" "$TMP/l1.json"
expect_rc 0 "reachable listed"
expect_out "GO-2026-6278" "reachable listed prints id"
expect_out "frame never reaches the vulnerable path" "reachable listed prints reason"

# 2. Reachable and unlisted: fail, names id.
echo '[]' > "$TMP/empty.json"
run_gate "$TMP/f1.json" "$TMP/empty.json"
expect_rc 1 "reachable unlisted"
expect_out "GO-2026-6278" "reachable unlisted names id"

# 3. Module-level-only (and package-only) findings unlisted: pass.
{ printf '%s' "$header"; modonly GO-2026-1111; pkgonly GO-2026-2222; } > "$TMP/f3.json"
run_gate "$TMP/f3.json" "$TMP/empty.json"
expect_rc 0 "non-reachable findings unlisted"
expect_no_out "GO-2026-1111" "module-only id not reported"

# 4. Stale listed id with no findings: fail, names id.
{ printf '%s' "$header"; } > "$TMP/f4.json"
entry GO-2026-9999 "was reviewed once" > "$TMP/l4.json"
run_gate "$TMP/f4.json" "$TMP/l4.json"
expect_rc 1 "stale entry"
expect_out "GO-2026-9999" "stale entry names id"

# 4b. Listed id only found module-level: still stale.
run_gate "$TMP/f3.json" <(entry GO-2026-1111 "r")
expect_rc 1 "listed id only module-level is stale"
expect_out "GO-2026-1111" "listed module-level id named as stale"

# 5. Entry missing reason (also id, issue, non-list): fail.
printf '[{"id":"GO-2026-6278","issue":"#1"}]' > "$TMP/l5.json"
run_gate "$TMP/f1.json" "$TMP/l5.json"
expect_rc 1 "entry missing reason"
printf '[{"id":"GO-2026-6278","reason":"r"}]' > "$TMP/l5b.json"
run_gate "$TMP/f1.json" "$TMP/l5b.json"
expect_rc 1 "entry missing issue"
printf '[{"reason":"r","issue":"#1"}]' > "$TMP/l5c.json"
run_gate "$TMP/f1.json" "$TMP/l5c.json"
expect_rc 1 "entry missing id"
printf '[{"id":"GO-2026-6278","reason":"","issue":"#1"}]' > "$TMP/l5d.json"
run_gate "$TMP/f1.json" "$TMP/l5d.json"
expect_rc 1 "entry with empty reason"
printf '{"id":"GO-2026-6278","reason":"r","issue":"#1"}' > "$TMP/l5e.json"
run_gate "$TMP/f1.json" "$TMP/l5e.json"
expect_rc 1 "list file not a list"

# 6. One reachable listed + another reachable unlisted: fail, names unlisted.
{ printf '%s' "$header"; reach GO-2026-6278; reach GO-2026-7777; } > "$TMP/f6.json"
run_gate "$TMP/f6.json" "$TMP/l1.json"
expect_rc 1 "mixed listed and unlisted"
expect_out "GO-2026-7777" "mixed names the unlisted id"

# 7. Several findings with the same listed id: pass.
{ printf '%s' "$header"; reach GO-2026-6278; reach GO-2026-6278; reach GO-2026-6278; } > "$TMP/f7.json"
run_gate "$TMP/f7.json" "$TMP/l1.json"
expect_rc 0 "repeated findings for one listed id"

# 8. Empty list and no findings: pass.
run_gate "$TMP/f4.json" "$TMP/empty.json"
expect_rc 0 "empty list, no findings"

# 9. Input with no config object (empty or truncated govulncheck output) must
# not pass as "nothing found" (#1559, review note on #1558).
: > "$TMP/f9a.json"
run_gate "$TMP/f9a.json" "$TMP/empty.json"
if [ "$rc" != 0 ]; then ok "empty govulncheck output fails"; else bad "empty govulncheck output passed the gate: $out"; fi
printf '{\n  "progress": {"message": "Scanning your code"}\n}\n' > "$TMP/f9b.json"
run_gate "$TMP/f9b.json" "$TMP/empty.json"
if [ "$rc" != 0 ]; then ok "output with no config object fails"; else bad "output with no config object passed the gate: $out"; fi
{ reach GO-2026-6278; } > "$TMP/f9c.json"
run_gate "$TMP/f9c.json" "$TMP/l1.json"
if [ "$rc" != 0 ]; then ok "findings with no config object fail even when listed"; else bad "listed findings with no config object passed: $out"; fi

# 10. Repository guards (#1559): gorilla/websocket is replaced by
# coder/websocket, so it must be gone from go.mod and its advisory's
# not-affected entry must be gone with it.
ROOT="$(cd "$HERE/.." && pwd)"
if grep -q 'github.com/gorilla/websocket' "$ROOT/go.mod"; then bad "go.mod still requires github.com/gorilla/websocket"; else ok "go.mod does not require gorilla/websocket"; fi
if grep -q 'GO-2026-6278' "$ROOT/security/govulncheck-not-affected.json"; then bad "security/govulncheck-not-affected.json still has a GO-2026-6278 entry"; else ok "no GO-2026-6278 not-affected entry"; fi
if grep -q 'github.com/coder/websocket v1.8.16' "$ROOT/go.mod"; then ok "go.mod requires coder/websocket v1.8.16"; else bad "go.mod lacks github.com/coder/websocket v1.8.16"; fi

exit "$fail"
