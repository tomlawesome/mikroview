#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Pastes the wizard's whole block into a booted CHR in ONE console write,
# the way an operator's paste arrives (#1589), then checks within 3
# minutes that the router enrolled and its first push was accepted.
# Needs a live MikroView; run by hand against one, never from CI as is.
#
# Environment (nothing is hard-coded; credentials are never printed):
#   MV_URL            required  base URL of the running MikroView, as this
#                               script reaches it, e.g. https://127.0.0.1:8443
#   MV_ADMIN_USER     required  admin username
#   MV_ADMIN_PASSWORD required  that admin's password (login, and the
#                               re-proof token and enrolment minting ask for)
#   MV_COOKIE_JAR     optional  a cookie jar already holding a signed-in
#                               admin session, used instead of logging in.
#                               A local admin must hold a second factor, so
#                               a password login alone stops short of a
#                               session, and one from here is held as a
#                               new browser (#1446); scripts/live-env.sh up
#                               leaves a jar at $MV_DIR/admin.cookies.
#   MV_SETUP_ADDRESS  required  host:port the CHR reaches MikroView on
#                               (QEMU user networking: its host gateway)
#   MV_EXPECTED_ADDRESS required the source address MikroView will see the
#                               CHR's syslog arrive from
#   MV_SYSLOG_PORT    optional  syslog port (default: the instance's own)
#   MV_CURL_OPTS      optional  extra curl flags, e.g. "--cacert ca.pem"
#   MV_DEVICE_NAME    optional  device to create (default: chr-paste-<pid>)
#   MV_KEEP_DEVICE    optional  1 = do not delete the device afterwards
#   MV_WITHHOLD_ENROL optional  1 = paste the block without its enrol line,
#                               check nothing is enrolled or pushed 60s
#                               later (MikroView refusing each try), then
#                               send the enrol line alone: the background
#                               first run must still land its push inside
#                               the 3 minutes, which it can only do if a
#                               refused try counts as failed and is retried
#   CHR_VERSION       optional  RouterOS version to boot (boot script's own)
#   CHR_BOOT          optional  the boot script: scripts/routeros-chr-boot.sh
#                               (QEMU on this host) when qemu-system-x86_64
#                               is on PATH, else scripts/live-routeros.sh
#                               (QEMU in a rootless container)
#
# The block is joined exactly as frontend/src/lib/wizardRun.svelte.ts
# blockText does: "{", then "# N · title" and the section's commands for
# certificate, logging, push, backup, then "}".
#
# Why this is its own script rather than a step of the weekly
# scripts/routeros-chr-exercise.sh: that job has no MikroView to reach, so
# its certificate fetch fails by design, and in the wrapped block a failed
# fetch stops everything after it. Enrolling and an accepted first push
# need a live instance, which only a run by hand (or the live gate) has.
#
# Exit 0: enrolled and first push accepted. 1: not within 3 minutes, or
# RouterOS refused part of the block, or enrol/push seen with the enrol line
# withheld. 2: could not set up (login, API, boot) or the console never
# returned to a prompt after the paste or the enrol line.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$REPO"

log() { printf '%s\n' "$*" >&2; }
die() { log "routeros-chr-paste: $*"; exit 2; }

: "${MV_URL:?set MV_URL}"
: "${MV_ADMIN_USER:?set MV_ADMIN_USER}"
: "${MV_ADMIN_PASSWORD:?set MV_ADMIN_PASSWORD}"
: "${MV_SETUP_ADDRESS:?set MV_SETUP_ADDRESS}"
: "${MV_EXPECTED_ADDRESS:?set MV_EXPECTED_ADDRESS}"
command -v jq >/dev/null 2>&1 || die "jq is required"

DEVICE_NAME="${MV_DEVICE_NAME:-chr-paste-$$}"
WORK="$(mktemp -d)"
JAR="$WORK/cookies"
DEVICE_ID=""
BOOT_CALLED=0
if [ -z "${CHR_BOOT:-}" ]; then
  if command -v qemu-system-x86_64 >/dev/null 2>&1; then
    CHR_BOOT=scripts/routeros-chr-boot.sh
  else
    CHR_BOOT=scripts/live-routeros.sh
  fi
fi

# MV_CURL_OPTS is a word-split list of flags on purpose.
# shellcheck disable=SC2206
CURL_EXTRA=(${MV_CURL_OPTS:-})

# Secrets never go on a command line, where ps shows them: jq reads the
# password and tokens from its environment (env.X), api() hands curl the
# JSON on stdin, and the block reaches the console on stdin too.
export MV_ADMIN_PASSWORD

# api METHOD PATH [JSON]: prints the body; fails on an HTTP error status,
# or after 30 seconds. The JSON goes through stdin (printf is a builtin).
api() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    printf '%s' "$body" | curl -fsS --max-time 30 "${CURL_EXTRA[@]}" -b "$JAR" -c "$JAR" -X "$method" \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      --data-binary @- "$MV_URL$path"
  else
    curl -fsS --max-time 30 "${CURL_EXTRA[@]}" -b "$JAR" -c "$JAR" -X "$method" \
      -H 'X-Requested-With: mikroview' "$MV_URL$path"
  fi
}

# shellcheck disable=SC2317,SC2329  # only invoked indirectly, via 'trap cleanup EXIT'
cleanup() {
  # Only a run that called "up" stops the CHR: an earlier stop (bad login,
  # API error) must not take down one somebody else started.
  if [ "$BOOT_CALLED" = 1 ]; then
    "$CHR_BOOT" down >/dev/null 2>&1 || true
  fi
  if [ -n "$DEVICE_ID" ] && [ "${MV_KEEP_DEVICE:-0}" != 1 ]; then
    api DELETE "/api/devices/$DEVICE_ID" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

if [ -n "${MV_COOKIE_JAR:-}" ]; then
  cp "$MV_COOKIE_JAR" "$JAR" || die "cannot read MV_COOKIE_JAR"
else
  log "routeros-chr-paste: logging in"
  api POST /api/auth/login "$(jq -n --arg u "$MV_ADMIN_USER" '{username:$u,password:env.MV_ADMIN_PASSWORD}')" >/dev/null ||
    die "login failed"
fi

DEVICE_ID="$(api POST /api/devices "$(jq -n --arg n "$DEVICE_NAME" '{name:$n}')" | jq -r '.id')" ||
  die "could not create the device"
[ -n "$DEVICE_ID" ] && [ "$DEVICE_ID" != null ] || die "device creation returned no id"

INGEST_TOKEN="$(api POST /api/tokens "$(jq -n --arg n "chr-paste-$$" --arg d "$DEVICE_ID" \
  '{name:$n,kind:"ingest",device:$d,password:env.MV_ADMIN_PASSWORD,expiresAt:"never"}')" | jq -r '.value')" ||
  die "could not mint the ingest token"
ENROL_TOKEN="$(api POST "/api/devices/$DEVICE_ID/enrolment" "$(jq -n --arg a "$MV_EXPECTED_ADDRESS" \
  '{password:env.MV_ADMIN_PASSWORD,expectedAddress:$a}')" | jq -r '.token')" ||
  die "could not mint the enrolment token"
[ -n "$INGEST_TOKEN" ] && [ "$INGEST_TOKEN" != null ] || die "no ingest token in the response"
[ -n "$ENROL_TOKEN" ] && [ "$ENROL_TOKEN" != null ] || die "no enrolment token in the response"
export INGEST_TOKEN ENROL_TOKEN

KINDS="$(api GET /api/setup/status | jq -c '.pushKinds // []')"
REQ="$(jq -n --arg a "$MV_SETUP_ADDRESS" --arg sp "${MV_SYSLOG_PORT:-}" \
  --arg d "$DEVICE_ID" --argjson k "$KINDS" \
  '{address:$a,token:env.INGEST_TOKEN,kinds:$k,device:$d,enrolToken:env.ENROL_TOKEN} + (if $sp != "" then {syslogPort:$sp} else {} end)')"
COMMANDS="$(api POST /api/setup/commands "$REQ")" || die "POST /api/setup/commands failed"

# Join exactly as blockText: sections certificate, logging, push, backup;
# a section with no commands is left out; headings numbered after that.
BLOCK="$(printf '%s' "$COMMANDS" | jq -r '
  [ {t: "Trust the certificate", c: .steps.caTrust.commands},
    {t: "Send logs",             c: .steps.syslog.commands},
    {t: "Push router state",     c: .steps.schedule.commands},
    {t: "Back up the router",    c: ([.steps.backup.commands, .steps.backupSchedule.commands] | map(select(. != "")) | join("\n"))}
  ] | map(select(.c != "")) | to_entries
  | map("# \(.key + 1) · \(.value.t)\n\(.value.c)") | join("\n")
  | "{\n" + . + "\n}"')"
[ -n "$BLOCK" ] || die "the server returned no commands"
if [ "${MV_WITHHOLD_ENROL:-0}" = 1 ]; then
  printf '%s\n' "$BLOCK" | grep '^/log info "mikroview-enrol ' >/dev/null || die "the block has no enrol line to withhold"
  BLOCK="$(printf '%s\n' "$BLOCK" | grep -v '^/log info "mikroview-enrol ')"
fi

log "routeros-chr-paste: booting CHR"
BOOT_CALLED=1
up_output="$("$CHR_BOOT" up)" || die "CHR would not boot"
eval "$up_output"

# holds_token_piece LINE: true if LINE holds any 8-character run of either
# token (a whole token, or a piece of one the console wrapped or redrew).
holds_token_piece() {
  local tok i
  for tok in "$INGEST_TOKEN" "$ENROL_TOKEN"; do
    for ((i = 0; i + 8 <= ${#tok}; i++)); do
      case "$1" in *"${tok:i:8}"*) return 0 ;; esac
    done
  done
  return 1
}

# redacted logs only the RouterOS error lines of the console's output, never
# its echo of the pasted block (which carries both tokens, wrapped and
# redrawn with terminal sequences). Escapes are stripped, a line holding a
# piece of a token is dropped, and the rest is masked as a last resort.
redacted() {
  local line shown=0
  while IFS= read -r line; do
    line="${line//$'\r'/}"
    printf '%s\n' "$line" | grep -iE 'bad command name|syntax error|expected end of command|unknown parameter|invalid value for|failure:' >/dev/null || continue
    holds_token_piece "$line" && continue
    line="${line//"$INGEST_TOKEN"/<ingest-token>}"
    log "${line//"$ENROL_TOKEN"/<enrol-token>}"
    shown=1
  done < <(printf '%s\n' "$paste_out" | tr '\r' '\n' | sed -E $'s/\x1b\\[[0-9;?]*[A-Za-z]//g')
  [ "$shown" = 1 ] || log "routeros-chr-paste: no RouterOS error line to show (the console echo is withheld: it holds the tokens)"
}

log "routeros-chr-paste: pasting $(printf '%s\n' "$BLOCK" | wc -l) lines in one write"
# --stdin reads the whole block as one command = one console write
# (live-routeros-console.py sends a command with a single sendall), its
# line breaks sent as CR the way a terminal sends a paste; that is what
# makes it a paste. Stdin, not an argument: the block carries both tokens.
paste_start=$(date +%s)
paste_out="$(printf '%s' "$BLOCK" | "$CHR_BOOT" run --timeout 300 --stdin 2>&1)" || {
  redacted
  die "the console never returned to a prompt after the paste"
}
if printf '%s\n' "$paste_out" | grep -iE 'bad command name|syntax error|expected end of command|unknown parameter|invalid value for' >/dev/null; then
  redacted
  log "routeros-chr-paste: RouterOS refused part of the block"
  exit 1
fi

log "routeros-chr-paste: the block ran in $(( $(date +%s) - paste_start ))s"

# progress prints how many of the device's enrol and first push MikroView
# has seen (1 = yes) as "enrolled pushed".
progress() {
  local status
  status="$(api GET /api/setup/status)" || die "GET /api/setup/status failed"
  printf '%s' "$status" | jq -r --arg d "$DEVICE_ID" '
    [.devices[]? | select(.device == $d)] as $m
    | "\([$m[] | select((.acceptedIp // "") != "")] | length) \([$m[] | select(((.pushedKinds // {}) | length) > 0)] | length)"'
}

if [ "${MV_WITHHOLD_ENROL:-0}" = 1 ]; then
  # Up to 60s after the paste the router is not enrolled, so MikroView
  # refuses every try the background first run makes.
  while [ "$(date +%s)" -lt $(( paste_start + 60 )) ]; do
    read -r enrolled pushed <<<"$(progress)"
    [ -n "${pushed:-}" ] || die "GET /api/setup/status failed"
    if [ "$enrolled" -gt 0 ] || [ "$pushed" -gt 0 ]; then
      log "routeros-chr-paste: enrolled=$enrolled pushed=$pushed with the enrol line withheld"
      exit 1
    fi
    sleep 5
  done
  log "routeros-chr-paste: 60s after the paste, enrol line withheld: not enrolled, nothing pushed"
  enrol_out="$(printf '/log info "mikroview-enrol %s"' "$ENROL_TOKEN" | "$CHR_BOOT" run --stdin 2>&1)" || {
    paste_out="$enrol_out"
    redacted
    die "the console never returned after the enrol line"
  }
  log "routeros-chr-paste: sent the enrol line alone $(( $(date +%s) - paste_start ))s after the paste"
fi

# The 3 minutes count from the moment the paste was sent, not from when
# the console came back, so the time the block itself took is inside it.
deadline=$(( paste_start + 180 ))
enrolled=0
pushed=0
enrolled_at=""
while [ "$(date +%s)" -lt "$deadline" ]; do
  read -r enrolled pushed <<<"$(progress)"
  [ -n "${pushed:-}" ] || die "GET /api/setup/status failed"
  if [ "$enrolled" -gt 0 ] && [ -z "$enrolled_at" ]; then
    enrolled_at=$(( $(date +%s) - paste_start ))
    log "routeros-chr-paste: enrolled ${enrolled_at}s after the paste"
  fi
  if [ "$enrolled" -gt 0 ] && [ "$pushed" -gt 0 ]; then
    log "routeros-chr-paste: first push accepted $(( $(date +%s) - paste_start ))s after the paste"
    exit 0
  fi
  sleep 5
done

redacted
log "routeros-chr-paste: after 3 minutes enrolled=$enrolled pushed=$pushed (1 = yes)"
exit 1
