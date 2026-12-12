# shellcheck shell=bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Enrolling an authenticator-app factor for the admin a live harness has just
# registered (#1253, #1335), as live-env.sh does inline. Sourced, never run;
# sourcing defines a function and nothing else.
#
# Every local account must hold a second factor: requireAuth's
# forced-enrolment door refuses an account without one everything but the
# four enrolment routes, so an admin with no factor cannot drive the app.

# mv_enrol_totp <base-url> <cookie-jar> <password> <counter-file> [curl-tls-flag...]
# Enrols and confirms the factor for the admin whose session is in the jar,
# and prints the secret on stdout (the browser phase needs it to finish
# sign-in). The password goes over stdin, never argv. The counter confirming
# enrolment spends is written to <counter-file>: VerifyTOTP's replay guard
# refuses it ever after, so the first sign-in has to know not to reuse it.
mv_enrol_totp() {
  local base="$1" jar="$2" pass="$3" counter_file="$4"
  shift 4
  local secret pair counter code confirm
  secret="$(printf '{"password":"%s"}' "$pass" |
    curl -fsS "$@" -b "$jar" -c "$jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      --data-binary @- \
      "$base/api/auth/totp/enrol" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["secret"])')"
  # RFC 6238: HMAC-SHA1 of the big-endian 30-second counter, dynamic
  # truncation, six digits.
  pair="$(python3 -c '
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
raw = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
counter = int(time.time()) // 30
mac = hmac.new(raw, struct.pack(">Q", counter), hashlib.sha1).digest()
o = mac[-1] & 0x0F
print(counter, "%06d" % ((struct.unpack(">I", mac[o:o + 4])[0] & 0x7FFFFFFF) % 1000000))
' "$secret")"
  counter="${pair%% *}"
  code="${pair##* }"
  confirm="$(curl -fsS "$@" -b "$jar" -c "$jar" -X POST \
    -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
    -d "{\"code\":\"$code\"}" \
    "$base/api/auth/totp/confirm")"
  # The first factor is held until its recovery codes are confirmed (#1202).
  if printf '%s' "$confirm" | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("pendingConfirmation") is True else 1)'; then
    curl -fsS "$@" -b "$jar" -c "$jar" -X POST \
      -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
      -d '{}' \
      "$base/api/auth/recovery-codes/confirm" >/dev/null
  fi
  echo "$counter" >"$counter_file"
  printf '%s\n' "$secret"
}
