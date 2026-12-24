# shellcheck shell=sh
# SPDX-License-Identifier: AGPL-3.0-only
#
# Enrolling an authenticator-app factor for the admin a live harness has
# just registered (#1253, #1335, #1547). Sourced by live-env.sh (bash)
# and live-container.sh (sh); sourcing defines a function and nothing else.
#
# Every local account must hold a second factor: requireAuth's
# forced-enrolment door refuses an account without one everything but the
# enrolment routes, so an admin with no factor cannot drive the app.

# mv_enrol_totp <base-url> <cookie-jar> <password> <counter-file> [curl-tls-flag...]
# Enrols and confirms the factor for the admin whose session is in the jar,
# and prints the secret on stdout (the browser phase needs it to finish
# sign-in). The password goes over stdin, never argv. The counter that
# confirming spends is written to <counter-file>: VerifyTOTP's replay guard
# refuses it ever after, so the first sign-in has to know not to reuse it.
#
# Every step returns 1 by hand: a caller writing `mv_enrol_totp ... || ...`
# switches set -e off in here.
mv_enrol_totp() {
  _mv_base="$1" _mv_jar="$2" _mv_pass="$3" _mv_counter_file="$4"
  shift 4
  _mv_secret="$(printf '{"password":"%s"}' "$_mv_pass" |
    curl -fsS "$@" -b "$_mv_jar" -c "$_mv_jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      --data-binary @- \
      "$_mv_base/api/auth/totp/enrol" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])')" || return 1
  # RFC 6238: HMAC-SHA1 of the big-endian 30-second counter, dynamic
  # truncation, six digits. Prints the counter, then the code.
  _mv_pair="$(python3 -c '
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
raw = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
counter = int(time.time()) // 30
mac = hmac.new(raw, struct.pack(">Q", counter), hashlib.sha1).digest()
o = mac[-1] & 0x0F
print(counter, "%06d" % ((struct.unpack(">I", mac[o:o + 4])[0] & 0x7FFFFFFF) % 1000000))
' "$_mv_secret")" || return 1
  _mv_confirm="$(curl -fsS "$@" -b "$_mv_jar" -c "$_mv_jar" -X POST \
    -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
    -d "{\"code\":\"${_mv_pair##* }\"}" \
    "$_mv_base/api/auth/totp/confirm")" || return 1
  # The first factor is held until its recovery codes are confirmed (#1202).
  if printf '%s' "$_mv_confirm" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("pendingConfirmation") is True else 1)'; then
    curl -fsS "$@" -b "$_mv_jar" -c "$_mv_jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      -d '{}' \
      "$_mv_base/api/auth/recovery-codes/confirm" >/dev/null || return 1
  fi
  echo "${_mv_pair%% *}" >"$_mv_counter_file" || return 1
  printf '%s\n' "$_mv_secret"
}
