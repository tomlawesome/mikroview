#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Cases for scripts/ci/renovate-notices-build.sh (#1619): the notices of each
# renovate/ branch are built by a user who can read none of the job's secrets.
#
# The user boundary here is a real one, so the script needs no test-only
# switch. The test runs as root: CI's job already does, and an ordinary user
# gets a namespace of their own in which they are root and other uids exist.
# `setpriv` is a stand-in all the same, because alpine's cannot change user:
# it wants the exact options, then changes to BUILD_USER with setuid and runs
# the command. BUILD_USER is `daemon`, which every image has.
#
# The commands on the script's PATH are stand-ins that write down their name,
# arguments, environment and user, then run the real command. npm, go and the
# notices build only pretend; frontend/behave on a branch says how they go.
# `env` finds setpriv in the stand-ins although `env -i` sets another PATH.
# The branch guard is a stand-in too; its own test is beside this one.
# Package names, addresses and tokens are made up. Needs python3.
set -euo pipefail
if [ "$(id -u)" != 0 ]; then
  ns=(unshare --map-root-user --map-auto --setgroups allow --pid --fork --mount-proc --kill-child)
  "${ns[@]}" true || { echo "FAIL - this test needs root, or a user namespace with a uid range (/etc/subuid)"; exit 1; }
  exec "${ns[@]}" bash "$0" "$@"
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$HERE/../lib/test-lib.sh"
umask 022
TMP="$(mktemp -d)"
trap cleanup EXIT
chmod 755 "$TMP"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
fails=0 rc=0 out=''
PY="$(command -v python3)"
AS_USER=daemon
JOB_TOKEN="not-a-real-token"
OTHER_TOKEN="not-a-real-token-either"
REGISTRY="https://made-up.example.invalid/npm/"
LIMIT=5242880

# --- the stand-ins ---------------------------------------------------------
# outer/ is on the script's PATH, inner/ on that of what setpriv starts.
mkdir "$TMP/outer" "$TMP/inner"
{
  printf '#!%s -IS\nTMP = "%s"\nLIMIT = %s\n' "$PY" "$TMP" "$LIMIT"
  cat <<'PYTHON'
import json, os, pwd, re, signal, stat, sys

me, args = os.path.basename(sys.argv[0]), sys.argv[1:]
side = os.path.basename(os.path.dirname(sys.argv[0]))
# What this command was given, before Python touched it.
env = dict(x.split("=", 1) for x in open("/proc/self/environ", errors="surrogateescape").read().split("\0") if "=" in x)
path = [d for d in env.get("PATH", "/usr/bin:/bin").split(":") if d not in (TMP + "/outer", TMP + "/inner")]
mode = open(TMP + "/mode").read().strip()


def record(**more):
    shown = {**env, "PATH": ":".join(path)}
    with open(TMP + "/log", "a") as f:
        f.write(json.dumps({"side": side, "name": me, "args": args, "env": shown, "uid": os.getuid(), **more}) + "\n")


def become(cmd, argv):
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # Python ignores it, and that is inherited
    os.execve(cmd, argv, env)


def find(name, dirs):
    if "/" in name:
        return name
    for d in dirs:
        if os.access(os.path.join(d, name), os.X_OK):
            return os.path.join(d, name)
    sys.exit(127)


def behave(top):
    try:
        return open(top + "/frontend/behave").read().strip()
    except OSError:
        return ""


def open_up():
    """A boundary that hides .git and nothing else the script made."""
    for top in open(TMP + "/tops").read().split():
        for d, dirs, files in os.walk(top):
            if ".git" in dirs:
                os.chmod(d + "/.git", 0o700)
                dirs.remove(".git")
            for p in [d] + [os.path.join(d, f) for f in files]:
                if not os.path.islink(p):
                    os.chmod(p, stat.S_IMODE(os.stat(p).st_mode) | (0o555 if os.path.isdir(p) else 0o444))


if me == "env":
    record()
    if mode == "leaky-env":
        args = [a for a in args if a != "-i"]
    at = next((i for i, a in enumerate(args) if not a.startswith("-") and "=" not in a), len(args))
    if args[at : at + 1] == ["setpriv"]:
        args[at] = TMP + "/outer/setpriv"

elif me == "setpriv":
    want = ["--reuid=", "--regid=", "--clear-groups", "--no-new-privs"]
    cut = args.index("--") if "--" in args else 0
    opts, cmd = args[:cut], args[cut + 1 :]
    if len(opts) != 4 or not cmd or any(not any(o.startswith(w) for o in opts) for w in want):
        sys.exit("setpriv stand-in: not the options of a full drop: %r" % args)
    who = sorted({o.split("=")[1] for o in opts if "=" in o})
    # Looked for while still root, so a file merely out of reach shows too.
    seen = [json.loads(line)["env"].get("NPM_CONFIG_USERCONFIG") for line in open(TMP + "/log")]
    record(who=who, npmrc_left=any(p and os.path.lexists(p) for p in seen))
    if re.search(r"\bkill\s+-(KILL|9)\s+(--\s+)?-1\b", " ".join(cmd)):
        sys.exit(137)  # never for real; the sweep kills its own shell as well
    if mode == "leaky-files":
        open_up()
    if mode != "no-drop":
        u = pwd.getpwnam(who[0])
        os.setgroups([])
        os.setgid(u.pw_gid)
        os.setuid(u.pw_uid)
    env["PATH"] = TMP + "/inner:" + env.get("PATH", "/usr/bin:/bin")
    become(find(cmd[0], env["PATH"].split(":")), cmd)

elif me == "npm":
    rc, more = env.get("NPM_CONFIG_USERCONFIG"), {}
    if rc and os.path.exists(rc):
        more = {"rc_text": open(rc).read(), "rc_mode": oct(os.stat(rc).st_mode & 0o777)}
    record(**more)
    sys.stdin.read()  # a branch list left on stdin would be eaten here
    prefix = [a.split("=", 1)[1] for a in args if a.startswith("--prefix=")] + [b for a, b in zip(args, args[1:]) if a == "--prefix"]
    print("made-up npm output")
    sys.exit(1 if prefix and behave(os.path.dirname(prefix[0])) == "install-fails" else 0)

elif me == "node" and args[:1] == ["tools/licenses/generate-notices.mjs"]:
    tree = sorted(os.path.relpath(os.path.join(d, f), ".") for d, _, fs in os.walk(".") for f in fs)
    record(cwd=os.getcwd(), tree=tree, git=os.path.lexists(".git"), manifest=open("frontend/package.json").read())
    how, out = behave("."), "THIRD-PARTY-NOTICES.md"
    if os.path.lexists(out):
        os.remove(out)
    print("made-up build output")
    if how == "build-fails":
        sys.exit(1)
    if how == "symlink":
        os.symlink(TMP + "/secret", out)
    else:
        size = {"at-limit": LIMIT, "over-limit": LIMIT + 1, "empty": 0}.get(how)
        with open(out, "w") as f:
            f.write("notices from the build\n" if size is None else "n" * size)
    sys.exit(0)

else:
    record()
    if me == "go":
        sys.exit(0)

become(find(me, path), [me] + args)
PYTHON
} >"$TMP/stub.py"
chmod 755 "$TMP/stub.py"
for c in env setpriv npm node go tar git timeout sh bash cat cp mv rm mkdir mktemp chmod chown install \
  tee sed awk head tail tr wc stat id touch ls ln dd find xargs grep; do
  ln -s ../stub.py "$TMP/outer/$c"
done
for c in npm node go tar; do ln -s ../stub.py "$TMP/inner/$c"; done
echo 'the job user alone may read this' >"$TMP/secret"
chmod 600 "$TMP/secret"

# The stand-in guard refuses a tip that holds a file named refuse.
{
  printf 'TMP="%s"\n' "$TMP"
  cat <<'SH'
printf '{"side":"outer","name":"guard","args":["%s","%s"],"env":{},"uid":0}\n' "$1" "$2" >>"$TMP/log"
if git cat-file -e "$2:refuse" 2>/dev/null; then echo "made-up reason"; exit 1; fi
SH
} >"$TMP/guard.sh"

# --- one case --------------------------------------------------------------
# start <case>: a fresh origin that holds only dev.
start() {
  C="$TMP/$1"
  mkdir -p "$C/tmp" "$C/home"
  chmod 1777 "$C/tmp"
  new_repo "$C/origin"
  O=(git -C "$C/origin")
  "${O[@]}" checkout -q -b dev
  mkdir -p "$C/origin/frontend" "$C/origin/tools/licenses"
  echo '{"name":"base"}' >"$C/origin/frontend/package.json"
  echo '{}' >"$C/origin/frontend/package-lock.json"
  echo 'made up' >"$C/origin/tools/licenses/generate-notices.mjs"
  echo 'old notices' >"$C/origin/THIRD-PARTY-NOTICES.md"
  "${O[@]}" add . && "${O[@]}" commit -qm base
  echo ok >"$TMP/mode"
  : >"$TMP/log"
  chmod 666 "$TMP/log"
}
# branch <name> <behave> [refuse]
branch() {
  "${O[@]}" checkout -q -B "$1" dev
  echo "$2" >"$C/origin/frontend/behave"
  echo "{\"name\":\"$1\"}" >"$C/origin/frontend/package.json"
  if [ "${3:-}" = refuse ]; then echo r >"$C/origin/refuse"; fi
  "${O[@]}" add . && "${O[@]}" commit -qm "$1"
  "${O[@]}" checkout -q dev
}
tip() { "${O[@]}" rev-parse "$1"; }
# build [NAME=value...]: runs the script in a fresh clone; sets rc and out.
# AS, when set, is a command prefix for it.
AS=()
build() {
  git clone -q "$C/origin" "$C/work"
  mkdir -p "$C/work/scripts/ci"
  if [ -e "$HERE/renovate-notices-build.sh" ]; then cp "$HERE/renovate-notices-build.sh" "$C/work/scripts/ci/"; fi
  cp "$TMP/guard.sh" "$C/work/scripts/ci/renovate-branch-guard.sh"
  printf '%s\n' "$C/tmp" "$C/work" >"$TMP/tops"
  cd "$C/work"
  run env -i PATH="$TMP/outer:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    HOME="$C/home" TMPDIR="$C/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null \
    CI=true CI_PROJECT_DIR="$C/work" CI_JOB_TOKEN="$JOB_TOKEN" PACK_NPM_REGISTRY="$REGISTRY" GLASS_REQUIRED=1 \
    GOFLAGS=-mod=readonly GOPRIVATE=made-up.example.invalid BUILD_USER="$AS_USER" \
    MADE_UP_TOKEN="$OTHER_TOKEN" MV_PACK_SOURCE=made-up https_proxy=http://proxy.example.invalid \
    "$@" "${AS[@]}" "$BASH" scripts/ci/renovate-notices-build.sh </dev/null
  cd "$TMP"
}
# notices <branch> [file]: where its output goes; / is written __.
notices() { printf '%s' "$C/work/notices/${1//\//__}${2:+/$2}"; }
FILE=THIRD-PARTY-NOTICES.md

# log <python expression> <label>: over what the stand-ins wrote down.
cat >"$TMP/q.py" <<'PYTHON'
import json, os, sys

tmp, expr, token = sys.argv[1:4]
R = [json.loads(line) for line in open(tmp + "/log")]
at = [i for i, r in enumerate(R) if r["name"] == "guard"]
after = R[at[0] + 1 :] if at else []
# From the branch listing on, which is after the probe's own drops.
lists = [i for i, r in enumerate(R) if r["name"] == "git" and "ls-remote" in r["args"]]
listed = R[lists[0] :] if lists else []
npm = [r for r in R if r["name"] == "npm"]
gen = [r for r in R if r["name"] == "node" and "tools/licenses/generate-notices.mjs" in " ".join(r["args"])]
drop = [r for r in R if r["name"] == "setpriv"]
# The variables the drop sets, and those a shell on the way adds by itself.
NAMED = {"PATH", "HOME", "TMPDIR", "LANG", "GOFLAGS", "GOPRIVATE", "GLASS_REQUIRED"}
SHELL = {"PWD", "OLDPWD", "SHLVL", "_"}


def names(r):
    return set(r["env"]) - SHELL


def stage(r):
    return os.path.dirname(r["env"]["HOME"])


def values(r, *want):
    return [r["env"][n] for n in want]


def npm_args_ok(r):
    a = list(r["args"])
    if "--prefix" in a:
        i = a.index("--prefix")
        a[i : i + 2] = ["--prefix=" + a[i + 1]]
    return sorted(a) == sorted(["ci", "--ignore-scripts", "--prefix=" + stage(r) + "/src/frontend"])


try:
    print("true" if eval(expr) else "false")
except Exception as e:
    print("false")
    print("       (%r)" % e, file=sys.stderr)
PYTHON
log() { check_true "$("$PY" -I "$TMP/q.py" "$TMP" "$1" "$JOB_TOKEN")" "$2"; }
yes_if() { if "$@"; then echo true; else echo false; fi; }
exits() { # exits <code> <label>
  check_true "$(yes_if [ "$rc" = "$1" ])" "$2: exit $1"
  if [ "$rc" != "$1" ]; then printf '       got exit %s: %s\n' "$rc" "${out:0:600}"; fi
}
says() { check_true "$(yes_if grep -Eiq -- "$1" <<<"$out")" "$2"; }
same() { check_true "$(yes_if [ "$1" = "$2" ])" "$3"; }
has_dir() { [ -d "$C/work/notices" ]; }
# built: the branches with a notices directory, on one line.
built() { if has_dir; then (cd "$C/work/notices" && find . -mindepth 1 -maxdepth 1 | sed 's|^\./||' | LC_ALL=C sort | tr '\n' ' '); fi; }

echo "== 19 to 24: one branch the guard accepts, and one it refuses"
B=renovate/made-up-lib
start accepted
branch "$B" ok
build
exits 0 "an accepted branch"
same "$(built)" "renovate__made-up-lib " "it has a notices directory"
same "$(cat "$(notices "$B" $FILE)" 2>/dev/null)" "notices from the build" "which holds what the build wrote"
tip="$(tip "$B")"
log "[r['args'] for r in R if r['name'] == 'guard'] == [['refs/remotes/origin/dev', '$tip']]" "19: the guard judged the tip against dev"
log "len(npm) == 1 and len(gen) == 1 and all(r in after for r in npm + gen)" "19: npm and the notices build run once each, after the guard"
log "{'tar', 'setpriv'} <= {r['name'] for r in after} and not [r for r in listed if r not in after and r['name'] in ('tar', 'setpriv')]" "19: so do tar and setpriv, and not before it"
log "npm and gen and all(r['side'] == 'inner' and r['uid'] == $(id -u "$AS_USER") for r in npm + gen)" "20: npm and the notices build are started through the drop"
log "drop and all(r['who'] == ['$AS_USER'] for r in drop)" "20: every drop is to BUILD_USER"
log "gen and names(gen[0]) == NAMED" "21: the notices build has the named environment and nothing else"
log "npm and names(npm[0]) == NAMED | {'NPM_CONFIG_USERCONFIG'}" "21: npm has that and NPM_CONFIG_USERCONFIG"
log "drop and all(names(r) - {'NPM_CONFIG_USERCONFIG'} == NAMED for r in drop) and sum('NPM_CONFIG_USERCONFIG' in r['env'] for r in drop) == 1" "21: so has every dropped command, NPM_CONFIG_USERCONFIG only once"
log "npm and all(values(r, 'PATH', 'LANG', 'GOFLAGS', 'GOPRIVATE', 'GLASS_REQUIRED') == ['/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin', 'C.UTF-8', '-mod=readonly', 'made-up.example.invalid', '1'] for r in npm + gen)" "21: with the values the job set"
log "npm and all(values(r, 'HOME', 'TMPDIR') == [stage(r) + '/home', stage(r) + '/tmp'] for r in npm + gen)" "21: and a home and temporary directory of the branch's own"
log "npm and not any(token in v for r in npm + gen + drop for v in r['env'].values())" "21: no token is in any value"
log "len(npm) == 1 and npm_args_ok(npm[0])" "22: npm is called as ci --ignore-scripts, with the build directory as --prefix"
log "npm[0]['rc_text'].splitlines() == ['@glass:registry=$REGISTRY', '//${REGISTRY#*://}:_authToken=' + token]" "23: while npm ci runs, its config holds the registry and token lines"
log "npm[0]['rc_mode'] == '0o600'" "23: and is mode 600"
log "[r['npmrc_left'] for r in drop if 'generate-notices.mjs' in ' '.join(r['args'])] == [False]" "23: it is gone when the notices build starts"
log "npm and not any(token in a for r in R for a in r['args'])" "23: no command has the token among its arguments"
tree="$("${O[@]}" ls-tree -r --name-only "$tip" | LC_ALL=C sort | tr '\n' ' ')"
log "' '.join(gen[0]['tree']) == '${tree% }' and gen[0]['manifest'].strip() == '{\"name\":\"$B\"}'" "24: the build directory holds the tip's files"
log "gen[0]['cwd'] == stage(gen[0]) + '/src' and gen[0]['git'] is False" "24: and no .git"

start refused
branch "$B" ok refuse
build
exits 0 "19: a refused branch alone"
says "^$B: not built: made-up reason\$" "19: it says why it was not built"
log "at and not [r for r in listed if r['name'] in ('npm', 'tar', 'setpriv') or r in gen]" "19: nothing is unpacked, installed or built for it"
check_true "$(yes_if [ "$rc$(built)" = 0 ])" "19: and it has no notices directory"

echo "== 25, 26: what a build may leave behind"
start symlink
branch renovate/a-link symlink
branch renovate/b-good ok
build
log "len(gen) == 2" "25: a build that leaves a symlink, and the next one, both ran"
if has_dir && ! grep -r 'job user alone' "$C/work/notices" >/dev/null; then ok=true; else ok=false; fi
check_true "$ok" "25: the symlink does not bring in a file only the job user can read"
log "gen and not [r for r in R if r['side'] == 'outer' and r['name'] not in ('env', 'setpriv') and any(stage(g) + '/src' in a for g in gen for a in r['args'])]" "25: no command of the job user's own is given a path the build wrote"
same "$(cat "$(notices renovate/b-good $FILE)" 2>/dev/null)" "notices from the build" "25: the next branch still builds"

start at-limit
branch "$B" at-limit
build
exits 0 "26: a notices file of exactly $LIMIT bytes"
same "$(if [ -e "$(notices "$B" $FILE)" ]; then wc -c <"$(notices "$B" $FILE)" | tr -d ' '; fi)" "$LIMIT" "26: it is kept whole"
for how in over-limit empty; do
  start "$how"
  branch renovate/a-bad "$how"
  branch renovate/b-good ok
  build
  exits 1 "26: a notices file that is $how"
  says '^renovate/a-bad: notices could not be built$' "26: $how: it says so"
  if has_dir && [ ! -e "$(notices renovate/a-bad $FILE)" ]; then ok=true; else ok=false; fi
  check_true "$ok" "26: $how: that branch has no notices file"
  same "$(cat "$(notices renovate/b-good $FILE)" 2>/dev/null)" "notices from the build" "26: $how: the next branch still builds"
done

echo "== 27: nothing is built when the fence does not hold"
# stops <case> <words> <mode> [NAME=value...]: the accepted branch above, with
# one thing changed.
stops() {
  local name="$1" words="$2"
  start "stops-$name"
  branch "$B" ok
  echo "$3" >"$TMP/mode"
  build "${@:4}"
  exits 2 "27: $name"
  says "$words" "27: $name: it says why"
  log "$rc == 2 and not npm and not gen" "27: $name: no npm and no build"
}
HELD='privilege drop does not hold: .*'
stops canary-file-readable "$HELD(canary|file)" leaky-files
stops canary-variable-seen "$HELD(env|variable)" leaky-env
stops still-uid-0 "$HELD(uid|root)" no-drop
stops no-such-build-user 'made-up-user' ok BUILD_USER=made-up-user
stops glass-without-registry 'PACK_NPM_REGISTRY' ok PACK_NPM_REGISTRY=
stops glass-without-token 'CI_JOB_TOKEN' ok CI_JOB_TOKEN=
AS=("$PY" -I -c 'import os, pwd, sys
u = pwd.getpwnam(sys.argv[1])
os.setgroups([]); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
os.execvp(sys.argv[2], sys.argv[2:])' "$AS_USER")
stops not-started-as-root '\b(uid|root)\b' ok
AS=()
# The default build user, on a machine that has none of that name.
if ! id node >/dev/null 2>&1; then
  AS=(/usr/bin/env -u BUILD_USER)
  stops default-build-user-missing '\bnode\b' ok
  AS=()
fi

start no-pack
branch "$B" ok
build GLASS_REQUIRED= PACK_NPM_REGISTRY= CI_JOB_TOKEN=
exits 0 "27: no registry and no token, with GLASS_REQUIRED empty as well"
log "names(npm[0]) == NAMED" "21: npm then has no NPM_CONFIG_USERCONFIG"

echo "== 28: one builds, one fails, one is refused"
for how in install-fails build-fails; do
  start "mixed-$how"
  branch renovate/a-refused ok refuse
  branch renovate/b-fails "$how"
  branch renovate/c-good ok
  build
  exits 1 "28: $how"
  says '^renovate/b-fails: notices could not be built$' "28: $how: it names the failed branch"
  says '^renovate/a-refused: not built: made-up reason$' "28: $how: and the refused one"
  same "$(built)" "renovate__c-good " "28: $how: only the good branch has a directory"
  same "$(find "$(notices renovate/c-good)" -type f 2>/dev/null | sed 's|.*/||' | LC_ALL=C sort | tr '\n' ' ')" "$FILE TIP " "28: $how: with the notices file and a TIP"
  same "$(cat "$(notices renovate/c-good TIP)" 2>/dev/null)" "$(tip renovate/c-good)" "28: $how: which is the tip"
done

[ "$fails" -eq 0 ]
