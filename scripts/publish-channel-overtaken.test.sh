#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1578: publish:channel must not fail a preview pipeline that a newer push
# has overtaken, because publish:ghcr needs it and scripts/publish-ghcr.sh
# has a path for exactly that case (publish preview-<short7>, leave the
# floating tag alone). Extracts publish:channel's real script block from
# .gitlab-ci.yml and runs it under plain sh with stub docker, git, python3,
# ensure-cosign.sh and verify-release-signature.sh. No registry, no network.
# ok and bad always succeed, so A && ok || bad is a real if/else here.
# shellcheck disable=SC2015
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CI="${1:-$ROOT/.gitlab-ci.yml}"
fail=0
ok() { echo "ok - $1"; }
bad() { echo "FAIL - $1"; fail=1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The job's own script block: the one that reads the branch head.
python3 -I - "$CI" "$TMP/job.sh" <<'PY'
import sys
import yaml

class L(yaml.SafeLoader):
    pass
L.add_constructor("!reference", lambda l, n: l.construct_sequence(n))
jobs = yaml.load(open(sys.argv[1]), Loader=L)
blocks = [s for s in jobs["publish:channel"]["script"]
          if isinstance(s, str) and "ls-remote" in s]
if len(blocks) != 1:
    sys.exit("expected one publish:channel script block with ls-remote, got %d" % len(blocks))
open(sys.argv[2], "w").write(blocks[0] + "\n")
PY
[ -s "$TMP/job.sh" ] || { echo "FAIL - could not extract publish:channel's script"; exit 1; }

FULL=0123456789abcdef0123456789abcdef01234567
NEWER=fedcba9876543210fedcba9876543210fedcba98
SIGNED=sha256:1111111111111111111111111111111111111111111111111111111111111111
OTHER=sha256:2222222222222222222222222222222222222222222222222222222222222222

mkdir -p "$TMP/bin" "$TMP/work/scripts" "$TMP/work/.mv-supply-chain"
# Stubs record every call in $LOG.
cat >"$TMP/bin/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >>"$LOG"
case "$*" in
  *"imagetools inspect"*":sha-"*) echo "$SHA_DIGEST" ;;
  *"imagetools inspect"*) echo "$READBACK_DIGEST" ;;
esac
exit 0
STUB
cat >"$TMP/bin/git" <<'STUB'
#!/bin/sh
echo "git $*" >>"$LOG"
case "$LS_MODE" in
  fail) exit 128 ;;
  empty) exit 0 ;;
  garbage) echo "notahash	refs/heads/$CI_COMMIT_BRANCH" ;;
  short) echo "0123456	refs/heads/$CI_COMMIT_BRANCH" ;;
  *) printf '%s\trefs/heads/%s\n' "$LS_HEAD" "$CI_COMMIT_BRANCH" ;;
esac
STUB
cat >"$TMP/bin/python3" <<'STUB'
#!/bin/sh
echo "python3 $*" >>"$LOG"
echo "$SIGNED_DIGEST"
STUB
cat >"$TMP/work/scripts/ensure-cosign.sh" <<'STUB'
#!/bin/sh
echo "ensure-cosign" >>"$LOG"
echo /nonexistent/cosign
STUB
cat >"$TMP/work/scripts/verify-release-signature.sh" <<'STUB'
#!/bin/sh
echo "verify-release-signature $*" >>"$LOG"
[ "${VERIFY_FAIL:-0}" = 0 ]
STUB
chmod +x "$TMP/bin/"* "$TMP/work/scripts/"*

# run NAME EXPECT(zero|nonzero) -- env assignments...; sets OUT, LOG.
run() {
  name="$1"; want="$2"; shift 3
  LOG="$TMP/log"; : >"$LOG"
  (
    cd "$TMP/work" || exit 99
    env -i PATH="$TMP/bin:$PATH" HOME="$TMP" LOG="$LOG" \
      CI_REGISTRY_IMAGE=registry.example.test/ai/app CI_COMMIT_SHA="$FULL" \
      CI_COMMIT_BRANCH=preview CI_REPOSITORY_URL=https://example.test/ai/app.git \
      SIGNED_DIGEST="$SIGNED" SHA_DIGEST="$SIGNED" READBACK_DIGEST="$SIGNED" \
      LS_MODE=ok LS_HEAD="$FULL" "$@" sh "$TMP/job.sh"
  ) >"$TMP/out" 2>&1
  rc=$?
  OUT="$(cat "$TMP/out")"
  case "$want" in
    zero) [ "$rc" -eq 0 ] && ok "$name: exits 0" || bad "$name: expected exit 0, got $rc" ;;
    *) [ "$rc" -ne 0 ] && ok "$name: exits non-zero" || bad "$name: expected non-zero exit, got 0" ;;
  esac
}
retagged() { grep -q 'imagetools create' "$LOG"; }
no_retag() { retagged && bad "$1: retagged" || ok "$1: retags nothing"; }
says() { printf '%s' "$OUT" | grep -i -- "$2" >/dev/null && ok "$1: says '$2'" || bad "$1: output lacks '$2'"; }
order() { # a check ran before the head check (git ls-remote)
  n="$(grep -n "$2" "$LOG" | head -1 | cut -d: -f1)"
  g="$(grep -n 'git ls-remote' "$LOG" | head -1 | cut -d: -f1)"
  { [ -n "$n" ] && { [ -z "$g" ] || [ "$n" -lt "$g" ]; }; } && ok "$1: $3 runs before the head check" || bad "$1: $3 did not run before the head check"
}

# Overtaken: a newer push owns :preview; succeed so publish:ghcr runs.
run overtaken zero -- LS_HEAD="$NEWER"
no_retag overtaken
says overtaken "newer pipeline"
order overtaken verify-release-signature "signature check"

# Head cannot be read, in each way. ls-remote sits in a pipeline, so its
# own failure is invisible to `set -e` unless the script handles it.
for mode in fail empty garbage short; do
  run "head-$mode" nonzero -- LS_MODE="$mode"
  no_retag "head-$mode"
  says "head-$mode" "could not be read"
done

# Head is this commit: retag :preview as before.
run current zero -- LS_HEAD="$FULL"
retagged && ok "current: retags" || bad "current: no retag"
grep -q "imagetools create.* -t registry.example.test/ai/app:preview " "$LOG" && ok "current: retags :preview" || bad "current: not :preview"

# Tag pipeline: no head check, retags the tag.
run tag zero -- CI_COMMIT_TAG=v1.2.3 CI_COMMIT_BRANCH= LS_MODE=fail
grep -q 'git ls-remote' "$LOG" && bad "tag: ran the head check" || ok "tag: no head check"
grep -q "imagetools create.* -t registry.example.test/ai/app:v1.2.3 " "$LOG" && ok "tag: retags :v1.2.3" || bad "tag: not :v1.2.3"

# The signature and sha-<commit> checks come first, overtaken or not.
for head in "$FULL" "$NEWER"; do
  run "badsig-$head" nonzero -- LS_HEAD="$head" VERIFY_FAIL=1
  no_retag "badsig-$head"
  run "shamismatch-$head" nonzero -- LS_HEAD="$head" SHA_DIGEST="$OTHER"
  no_retag "shamismatch-$head"
  says "shamismatch-$head" "now names"
done

# Read-back mismatch after the retag still fails.
run readback nonzero -- READBACK_DIGEST="$OTHER"
says readback "retag moved the digest"

# publish:ghcr still needs publish:channel.
python3 -I - "$CI" <<'PY' && ok "publish:ghcr needs publish:channel" || bad "publish:ghcr no longer needs publish:channel"
import sys
import yaml

class L(yaml.SafeLoader):
    pass
L.add_constructor("!reference", lambda l, n: l.construct_sequence(n))
needs = yaml.load(open(sys.argv[1]), Loader=L)["publish:ghcr"]["needs"]
names = [n if isinstance(n, str) else n.get("job") for n in needs]
sys.exit(0 if "publish:channel" in names else 1)
PY

exit "$fail"
