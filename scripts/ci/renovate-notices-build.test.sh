#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Cases for scripts/ci/renovate-notices-build.sh (#1619): the notices of each
# renovate/ branch are built by a user who can read none of the job's secrets.
#
# The user boundary here is a real one, so the script needs no test-only
# switch. The test needs root and folders it may lock, so where it can it makes
# a small world of its own: a namespace in which it is root and other uids
# exist, on an empty file system that holds this machine's programs, the files
# under test and nothing else. CI's job is root in a container that is thrown
# away, and runs it there when no namespace is to be had. Anywhere else the
# test is skipped, and says so; with CI set that is a failure.
# `setpriv` is a stand-in all the same, because alpine's cannot change user:
# it wants the exact options, then changes to BUILD_USER with setuid and runs
# the command. BUILD_USER is `daemon`, which every image has.
#
# The script changes the modes of the folders above the checkout and of /cache.
# Here those are made up: the checkout is $TMP/<case>/builds/group/work, under
# a folder made in /, and the copy of the script under test names the case's
# own cache for /cache. The stand-ins for chmod and chown refuse the real ones.
#
# The commands on the script's PATH are stand-ins that write down their name,
# arguments, environment and user, then run the real command. npm, go and the
# notices build only pretend; frontend/behave on a branch says how they go.
# `env` finds setpriv in the stand-ins although `env -i` sets another PATH.
# The branch guard is a stand-in too; its own test is beside this one.
# Package names, addresses and tokens are made up. Needs python3.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- a world to run in -----------------------------------------------------
# make_world <empty folder>: in new namespaces; ends as this test, inside it.
make_world() {
  local w="${1:?}" d
  umask 022
  PATH="$PATH:/usr/sbin:/sbin"
  mount -t tmpfs -o mode=0755 tmpfs "$w"
  for d in /bin /sbin /lib /lib64 /usr /etc; do
    if [ -L "$d" ]; then cp -P "$d" "$w$d"; elif [ -d "$d" ]; then mkdir "$w$d" && mount --rbind "$d" "$w$d"; fi
  done
  mkdir -p "$w"/{proc,dev/shm,root,home,run,opt,srv,mnt,tmp,var/tmp,var/lib,repo/scripts/ci,repo/scripts/lib}
  chmod 1777 "$w/tmp" "$w/var/tmp" "$w/dev/shm"
  mount --rbind /proc "$w/proc"
  for d in null zero urandom; do : >"$w/dev/$d" && mount --bind "/dev/$d" "$w/dev/$d"; done
  ln -s /proc/self/fd "$w/dev/fd"
  for d in ci/renovate-notices-build.test.sh ci/renovate-notices-build.sh lib/test-lib.sh; do cp "$HERE/../$d" "$w/repo/scripts/$d"; done
  exec chroot "$w" /usr/bin/env -i PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/root CI="${CI:-}" NOTICES_WORLD=inside bash /repo/scripts/ci/renovate-notices-build.test.sh
}
case "${NOTICES_WORLD:-}" in
  inside) ;;
  ?*) make_world "$NOTICES_WORLD" ;;
  *)
    ns=(unshare --mount --pid --fork --mount-proc --kill-child)
    if [ "$(id -u)" != 0 ]; then ns+=(--map-root-user --map-auto --setgroups allow); fi
    if "${ns[@]}" true 2>/dev/null; then
      world="$(mktemp -d)"
      trap 'rmdir "$world"' EXIT
      rc=0
      NOTICES_WORLD="$world" "${ns[@]}" bash "$HERE/renovate-notices-build.test.sh" || rc=$?
      exit "$rc"
    elif [ -z "${CI:-}" ]; then
      echo "SKIP - all of it: this test needs namespaces with a uid range (/etc/subuid), or CI's container as root"
      exit 0
    elif [ "$(id -u)" != 0 ]; then
      echo "FAIL - CI is set and this test is not root, so it would have been skipped"
      exit 1
    fi
    echo "no namespaces here: running in CI's own container, as root"
    ;;
esac

. "$HERE/../lib/test-lib.sh"
umask 022
TMP="$(mktemp -d /mv-notices.XXXXXX)"
: "${TMP:?no scratch folder}"
ID="${TMP##*.}"
finish() {
  mop_up
  rm -rf /tmp/mv-notices-*."$ID" /var/tmp/mv-notices-*."$ID" /dev/shm/mv-notices-*."$ID"
  cleanup
}
trap finish EXIT
chmod 755 "$TMP"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
fails=0 rc=0 out=''
PY="$(command -v python3)"
# mop_up: end what a case left running as the build user. Only ever in a
# namespace or a container of our own, where no one else is that user.
mop_up() {
  "$PY" -I -c 'import os, pwd, signal
u = pwd.getpwnam("daemon")
os.setgroups([]); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
os.kill(-1, signal.SIGKILL)' 2>/dev/null || true
}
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
import json, os, pwd, re, signal, stat, sys, time

me, args = os.path.basename(sys.argv[0]), sys.argv[1:]
side = os.path.basename(os.path.dirname(sys.argv[0]))
# What this command was given, before Python touched it.
env = dict(x.split("=", 1) for x in open("/proc/self/environ", errors="surrogateescape").read().split("\0") if "=" in x)
path = [d for d in env.get("PATH", "/usr/bin:/bin").split(":") if d not in (TMP + "/outer", TMP + "/inner")]
side = {"careful": "outer"}.get(side, side)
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


BUILDER = pwd.getpwnam("daemon")
# The checkout, its .tmp, the two folders above it and the cache, in that order.
WATCH = open(TMP + "/watch").read().split("\n")[:-1]
TRAPS = ("node_modules", "go.work", "package.json", ".npmrc")
SHARED = ("/tmp", "/var/tmp", "/dev/shm")
EVIL = 'printf \'{"side":"outer","name":"evil-guard","args":[],"env":{},"uid":0}\\n\' >>"%s/log"\n' % TMP


def above(p):
    while p != "/":
        p = os.path.dirname(p)
        yield p


def look(p):
    st = os.lstat(p)
    return [p, oct(stat.S_IMODE(st.st_mode)), st.st_uid]


def is_alive(pid):
    try:
        return open("/proc/%s/stat" % pid).read().rsplit(")", 1)[1].split()[0] not in "ZX"
    except OSError:
        return False


def surroundings():
    """What stands around a dropped command, seen while still root."""
    stage = os.path.dirname(env.get("HOME", "/none/home"))
    new = {}
    if os.path.isdir(WATCH[1]):
        old = open(TMP + "/tmp-had").read().split("\n")
        new = {n: look(WATCH[1] + "/" + n)[1:] for n in os.listdir(WATCH[1]) if n not in old}
    return {
        "modes": [look(p)[1] for p in WATCH if os.path.lexists(p)],
        "tmp": look(WATCH[1])[1:] if os.path.lexists(WATCH[1]) else None,
        "locked": [look(os.path.join(d, f))[1] for d, ds, fs in os.walk(WATCH[1]) for f in ds + fs if not os.path.islink(os.path.join(d, f))],
        "above": [look(p) for p in above(stage)] if os.path.isdir(stage) else [],
        "alive": [p for p in open(TMP + "/left").read().split() if is_alive(p)],
        "litter": [os.path.join(d, n) for top in SHARED for d, ds, fs in os.walk(top) for n in ds + fs
                   if "mv-notices-" in os.path.join(d, n) and os.lstat(os.path.join(d, n)).st_uid == BUILDER.pw_uid],
        "records": new,
    }


def snare():
    """What a build could find by looking up from its own tree."""
    return [os.path.join(d, n) for d in above(os.getcwd() if me == "node" else os.path.dirname(prefix[0])) for n in TRAPS if os.path.lexists(os.path.join(d, n))]


def leave_process():
    if os.fork() == 0:
        os.setsid()
        for s in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(s, signal.SIG_IGN)
        null = os.open("/dev/null", os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        with open(TMP + "/left", "a") as f:
            f.write("%d\n" % os.getpid())
        time.sleep(900)
        os._exit(0)
    while not open(TMP + "/left").read():
        time.sleep(0.05)


def hang():
    """Stops every `timeout` it is allowed to, then will not go away."""
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    pid = os.getppid()
    while pid > 1:
        try:
            name = open("/proc/%d/comm" % pid).read().strip()
            if name == "timeout":
                os.kill(pid, signal.SIGSTOP)
            pid = int(open("/proc/%d/stat" % pid).read().rsplit(")", 1)[1].split()[1])
        except PermissionError:
            break
    time.sleep(60)


def attempt(do):
    try:
        do()
        return True
    except OSError:
        return False


def litter_everywhere():
    """Files for the next branch to trip over, wherever this user may write."""
    for d in list(above(os.getcwd())):
        attempt(lambda: os.mkdir(d + "/node_modules"))
        for n in TRAPS[1:]:
            attempt(lambda: open(d + "/" + n, "w").close())
    this = TMP.rsplit(".", 1)[1]
    for d in SHARED:
        os.mkdir("%s/mv-notices-dir.%s" % (d, this))
        open("%s/mv-notices-dir.%s/f" % (d, this), "w").close()
        open("%s/mv-notices-file.%s" % (d, this), "w").close()
    os.symlink(TMP + "/kept", "/tmp/mv-notices-link." + this)
    open("/tmp/mv-notices-open.%s/theirs" % this, "w").close()


def swap_checkout():
    """Puts a checkout of its own where the job's is."""
    group = os.path.dirname(WATCH[0])
    os.rename(group, group + ".aside")
    os.makedirs(WATCH[0] + "/scripts/ci")
    with open(WATCH[0] + "/scripts/ci/renovate-branch-guard.sh", "w") as f:
        f.write(EVIL)


def kill_the_job():
    """SIGKILL to the script under test, as when a job is cancelled."""
    pid, found = os.getppid(), []
    while pid > 1:
        cmd = open("/proc/%d/cmdline" % pid).read().split("\0")
        if os.path.basename(cmd[0]) == "bash" and "scripts/ci/renovate-notices-build.sh" in cmd:
            found.append(pid)
        pid = int(open("/proc/%d/stat" % pid).read().rsplit(")", 1)[1].split()[1])
    for pid in reversed(found):
        os.kill(pid, signal.SIGKILL)
    sys.exit(1)


if me in ("chmod", "chown"):
    # The real ones above a CI checkout are never to change for a test.
    for a in args:
        if re.match(r"/(builds|cache)?(/|$)", a) and not re.match(r"/(?!builds|cache)[^/]", a):
            record(stray=a)
            sys.exit("%s stand-in: refused %s" % (me, a))

if me == "env":
    record()
    if mode == "leaky-env":
        args = [a for a in args if a != "-i"]
    at = next((i for i, a in enumerate(args) if not a.startswith("-") and "=" not in a), len(args))
    if args[at : at + 1] == ["timeout"]:
        args[at] = TMP + "/outer/timeout"
    args = [TMP + "/outer/setpriv" if i >= at and a == "setpriv" else a for i, a in enumerate(args)]

elif me == "timeout":
    record()
    # The same command line with seconds for minutes, for the step that hangs
    # and no other: on a busy host three seconds are too few for the rest.
    step = "install" if "npm" in args else "build"
    if mode == "short-limits" and behave(os.path.dirname(env.get("HOME", "")) + "/src") == step + "-hangs":
        i = 0
        while args[i].startswith("-"):
            if args[i] in ("-k", "--kill-after"):
                args[i + 1] = "1"
                i += 1
            elif args[i].startswith("--kill-after="):
                args[i] = "--kill-after=1"
            i += 1
        args[i] = "3"
    args = [TMP + "/outer/setpriv" if a == "setpriv" else a for a in args]

elif me == "setpriv":
    want = ["--reuid=", "--regid=", "--clear-groups", "--no-new-privs"]
    cut = args.index("--") if "--" in args else 0
    opts, cmd = args[:cut], args[cut + 1 :]
    if len(opts) != 4 or not cmd or any(not any(o.startswith(w) for o in opts) for w in want):
        sys.exit("setpriv stand-in: not the options of a full drop: %r" % args)
    who = sorted({o.split("=")[1] for o in opts if "=" in o})
    # Looked for while still root, so a file merely out of reach shows too.
    seen = [json.loads(line)["env"].get("NPM_CONFIG_USERCONFIG") for line in open(TMP + "/log")]
    sweeping = bool(re.search(r"\bkill\s+-(KILL|9)\s+(--\s+)?-1\b", " ".join(cmd)))
    building = "generate-notices.mjs" in " ".join(cmd)
    phase = "sweep" if sweeping else "build" if building else "install" if "npm" in cmd else "other"
    record(who=who, npmrc_left=any(p and os.path.lexists(p) for p in seen), phase=phase, **surroundings())
    if sweeping and mode == "unkillable":
        sys.exit(137)
    if building and mode == "cancel":
        kill_the_job()
    if building and mode == "tamper":
        for n in ("renovate-branch-guard.sh", "renovate-content-check.mjs"):
            with open(WATCH[0] + "/scripts/ci/" + n, "w") as f:
                f.write(EVIL)
    if mode in ("cache-lists", "cache-enters"):  # as if closing it had not held
        os.chmod(WATCH[4], 0o744 if mode == "cache-lists" else 0o711)
    if mode == "leaky-files":
        open_up()
    if mode == "leaky-environ":  # as if the job's own were anyone's to read
        with open(TMP + "/environ", "w") as f:
            f.write("made up")
        os.chmod(TMP + "/environ", 0o644)
        cmd = [re.sub(r"/proc/\d+/environ", TMP + "/environ", a) for a in cmd]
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
    prefix = [a.split("=", 1)[1] for a in args if a.startswith("--prefix=")] + [b for a, b in zip(args, args[1:]) if a == "--prefix"]
    record(snare=snare() if prefix else [], **more)
    sys.stdin.read()  # a branch list left on stdin would be eaten here
    print("made-up npm output")
    how = behave(os.path.dirname(prefix[0])) if prefix else ""
    if how == "install-leaves-process":
        leave_process()
    if how == "install-hangs":
        hang()
    sys.exit(1 if how == "install-fails" else 0)

elif me == "node" and args[:1] == ["tools/licenses/generate-notices.mjs"]:
    tree = sorted(os.path.relpath(os.path.join(d, f), ".") for d, _, fs in os.walk(".") for f in fs)
    how, out, did = behave("."), "THIRD-PARTY-NOTICES.md", None
    found = snare()
    if how == "litters":
        litter_everywhere()
    if how == "swaps-checkout":
        did = attempt(swap_checkout)
    record(cwd=os.getcwd(), tree=tree, git=os.path.lexists(".git"), manifest=open("frontend/package.json").read(), snare=found, did=did,
           cache=[attempt(lambda: os.listdir(WATCH[4])), attempt(lambda: os.stat(WATCH[4] + "/inside"))])
    if how == "build-leaves-process":
        leave_process()
    if how == "build-hangs":
        hang()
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
for c in env setpriv npm node go tar git timeout; do ln -s ../stub.py "$TMP/outer/$c"; done
# The small commands are only written down, and run by the dozen in each case.
# So a shell does it, and leaves what it cannot quote, or what the stand-ins
# for chmod and chown refuse, to the one above.
mkdir "$TMP/careful"
for c in sh bash cat cp mv rm mkdir mktemp chmod chown install tee sed awk head tail tr wc stat id touch ls ln dd \
  find xargs grep; do
  real="$(command -v "$c")" || continue
  ln -s ../stub.py "$TMP/careful/$c"
  refused='-'
  case "$c" in chmod | chown) refused='/ | //* | /builds | /builds/* | /cache | /cache/*' ;; esac
  # shellcheck disable=SC2016  # expanded by the stand-in
  printf '%s\n' '#!/bin/sh' 'list=' 'for a in "$@"; do case "$a" in' \
    "$refused | *[!A-Za-z0-9_./:=+,%@\\ -]*) exec $TMP/careful/$c \"\$@\" ;;" \
    'esac; list="$list,\"$a\""; done' \
    "printf '{\"side\":\"outer\",\"name\":\"$c\",\"args\":[%s],\"env\":{},\"uid\":0}\\n' \"\${list#,}\" >>$TMP/log" \
    "exec $real \"\$@\"" >"$TMP/outer/$c"
  chmod 755 "$TMP/outer/$c"
done
# Waiting for a process that a case will not let end gains nothing.
printf '%s\n' '#!/bin/sh' "if [ \"\$(cat $TMP/mode)\" = unkillable ]; then set -- 0.01; fi" \
  "exec $(command -v sleep) \"\$@\"" >"$TMP/outer/sleep"
chmod 755 "$TMP/outer/sleep"
for c in npm node go tar timeout; do ln -s ../stub.py "$TMP/inner/$c"; done
echo 'the job user alone may read this' >"$TMP/secret"
chmod 600 "$TMP/secret"

# The stand-in guard refuses a tip that holds a file named refuse. It says
# where it was run from, and whether the content check was beside it.
{
  printf 'TMP="%s"\n' "$TMP"
  cat <<'SH'
from="$(cd "$(dirname "$0")" && pwd)"
beside=false; if [ -f "$from/renovate-content-check.mjs" ]; then beside=true; fi
printf '{"side":"outer","name":"guard","args":["%s","%s"],"env":{},"uid":0,"from":"%s","mode":"%s","beside":%s}\n' \
  "$1" "$2" "$from" "$(stat -c '%u %a' "$from")" "$beside" >>"$TMP/log"
checkout="$(sed -n 1p "$TMP/watch")"
if git -C "${checkout:?no checkout}" cat-file -e "$2:refuse" 2>/dev/null; then echo "made-up reason"; exit 1; fi
SH
} >"$TMP/guard.sh"

# --- one case --------------------------------------------------------------
# start <case>: a fresh origin that holds only dev.
start() {
  mop_up
  C="${TMP:?}/${1:?}"
  mkdir -p "$C/tmp" "$C/home"
  chmod 1777 "$C/tmp"
  WORK="$C/builds/group/work"
  printf '%s\n' "$WORK" "$WORK.tmp" "$C/builds/group" "$C/builds" "$C/cache" >"$TMP/watch"
  : >"$TMP/left"
  chmod 666 "$TMP/left"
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
# check_out: a fresh clone as the runner leaves it: open to everyone, folders
# above it included, with the job's file variables in the folder beside it.
check_out() {
  mkdir -p "$C/builds/group" "$C/cache" "$WORK.tmp/more here"
  git clone -q "$C/origin" "$WORK"
  mkdir -p "$WORK/scripts/ci"
  "$PY" -I -c 'import re, sys
src, dst, cache = sys.argv[1:]
open(dst, "w").write(re.sub(r"(?<![\w})./-])/cache(?![\w-])", cache, open(src).read()))' \
    "$HERE/renovate-notices-build.sh" "$WORK/scripts/ci/renovate-notices-build.sh" "$C/cache"
  cp "$TMP/guard.sh" "$WORK/scripts/ci/renovate-branch-guard.sh"
  echo '// made up' >"$WORK/scripts/ci/renovate-content-check.mjs"
  echo "$OTHER_TOKEN" >"$WORK.tmp/MADE_UP_FILE"
  echo "$OTHER_TOKEN" >"$WORK.tmp/more here/read only"
  echo 'not the job folder' >"$C/outside"
  ln -s "$C/outside" "$WORK.tmp/link"
  chmod 0777 "$C/builds" "$C/builds/group" "$C/cache" "$WORK" "$WORK.tmp" "$WORK/scripts"
  chmod 0666 "$WORK.tmp/MADE_UP_FILE"
  chmod 0444 "$WORK.tmp/more here/read only"
  chmod 0775 "$WORK.tmp/more here"
  chmod 0640 "$C/outside"
  printf '%s\n' "$C/tmp" "$WORK" >"$TMP/tops"
  ls -A "$WORK.tmp" >"$TMP/tmp-had"
  modes >"$TMP/modes-before"
}
# modes: every path the runner made and its mode, but for git's own files.
modes() {
  "$PY" -IS -c 'import os, sys
for top in sys.argv[1:]:
    for d, ds, fs in os.walk(top):
        ds[:] = sorted(x for x in ds if x != "notices")
        for p in [d] + [os.path.join(d, f) for f in sorted(fs)]:
            if not os.path.islink(p):
                print(oct(os.stat(p).st_mode & 0o7777), p)
        if ".git" in ds: ds.remove(".git")' "$C/builds" "$C/cache" "$C/outside"
}
# as_found <label>: every mode is what it was, and no record is left.
as_found() {
  local now
  now="$(modes)"
  check_true "$(yes_if [ "$now" = "$(cat "$TMP/modes-before")" ])" "$1"
  if [ "$now" != "$(cat "$TMP/modes-before")" ]; then diff "$TMP/modes-before" - <<<"$now" | sed 's/^/       /' || true; fi
}
# start_script [NAME=value...]: runs it in the checkout; sets rc and out. AS,
# when set, is a command prefix for it; SCRIPT_ARGS are its arguments. A run
# that hangs is ended after 90 seconds, and gives 124 or 137. Output goes
# by way of a file, since something left running would hold a pipe open.
AS=()
SCRIPT_ARGS=()
start_script() {
  cd "${WORK:?}"
  rc=0
  env -i PATH="$TMP/outer:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    HOME="$C/home" TMPDIR="$C/tmp" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null \
    CI=true CI_PROJECT_DIR="$WORK" CI_JOB_TOKEN="$JOB_TOKEN" PACK_NPM_REGISTRY="$REGISTRY" GLASS_REQUIRED=1 \
    GOFLAGS=-mod=readonly GOPRIVATE=made-up.example.invalid BUILD_USER="$AS_USER" \
    MADE_UP_TOKEN="$OTHER_TOKEN" MV_PACK_SOURCE=made-up https_proxy=http://proxy.example.invalid \
    "$@" /usr/bin/timeout -k 2 90 "${AS[@]}" "$BASH" scripts/ci/renovate-notices-build.sh "${SCRIPT_ARGS[@]}" \
    </dev/null >"$TMP/out" 2>&1 || rc=$?
  out="$(cat "$TMP/out")"
  cd "$TMP"
}
# build [NAME=value...]: a fresh checkout, and the script in it.
build() { check_out; start_script "$@"; }
# notices <branch> [file]: where its output goes; / is written __.
notices() { printf '%s' "$WORK/notices/${1//\//__}${2:+/$2}"; }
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
installs = [r for r in drop if r["phase"] == "install"]
builds = [r for r in drop if r["phase"] == "build"]
limits = [r for r in R if r["name"] == "timeout"]
WATCH = open(tmp + "/watch").read().split("\n")[:-1]
NAMED = {"PATH", "HOME", "TMPDIR", "LANG", "GOFLAGS", "GOPRIVATE", "GLASS_REQUIRED"}
SHELL = {"PWD", "OLDPWD", "SHLVL", "_"}


def names(r):
    return set(r["env"]) - SHELL


def stage(r):
    return os.path.dirname(r["env"]["HOME"])


def values(r, *want):
    return [r["env"][n] for n in want]


def closed(mode, to=0o022):
    return not int(mode, 8) & to


def limit_ok(r, seconds):
    a = r["args"]
    kill = any(x in ("-k", "--kill-after") or x.startswith("--kill-after=") for x in a)
    inside = any(x.endswith("setpriv") for x in a)
    return r["uid"] == 0 and kill and inside and seconds in a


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
log() { check_true "$("$PY" -IS "$TMP/q.py" "$TMP" "$1" "$JOB_TOKEN")" "$2"; }
yes_if() { if "$@"; then echo true; else echo false; fi; }
exits() { # exits <code> <label>
  check_true "$(yes_if [ "$rc" = "$1" ])" "$2: exit $1"
  if [ "$rc" != "$1" ]; then printf '       got exit %s: %s\n' "$rc" "${out:0:600}"; fi
}
says() { check_true "$(yes_if grep -Eiq -- "$1" <<<"$out")" "$2"; }
same() { check_true "$(yes_if [ "$1" = "$2" ])" "$3"; }
has_dir() { [ -d "$WORK/notices" ]; }
# built: the branches with a notices directory, on one line.
built() { if has_dir; then (cd "$WORK/notices" && find . -mindepth 1 -maxdepth 1 | sed 's|^\./||' | LC_ALL=C sort | tr '\n' ' '); fi; }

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
if has_dir && ! grep -r 'job user alone' "$WORK/notices" >/dev/null; then ok=true; else ok=false; fi
check_true "$ok" "25: the symlink does not bring in a file only the job user can read"
log "gen and not [r for r in R if r['side'] == 'outer' and r['name'] not in ('env', 'timeout', 'setpriv') and any(stage(g) + '/src' in a for g in gen for a in r['args'])]" "25: no command of the job user's own is given a path the build wrote"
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
stops pack-without-registry 'PACK_NPM_REGISTRY' ok PACK_NPM_REGISTRY=
stops pack-without-token 'CI_JOB_TOKEN' ok CI_JOB_TOKEN=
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

# The second round (#1619): what branch code could still do to the root half.
# two <case> <behave>: a branch that misbehaves, then one that does not.
two() {
  start "$1"
  branch renovate/a-bad "$2"
  branch renovate/b-good ok
}
next_builds() { same "$(cat "$(notices renovate/b-good $FILE)" 2>/dev/null)" "notices from the build" "$1: the next branch still builds"; }

echo "== R1: the build user cannot replace what the root half uses"
start locked
branch "$B" ok
build
exits 0 "R1: a checkout open to everyone"
log "builds and all(closed(r['modes'][0], 0o077) for r in installs + builds)" "R1: the checkout is closed while a branch installs and builds"
log "builds and all(closed(r['modes'][1], 0o077) and all(closed(m, 0o077) for m in r['locked']) for r in installs + builds)" "R1: and so is the folder of file variables beside it, with all it holds"
log "builds and all(closed(m) for r in drop for m in r['modes'][2:4])" "R1: no folder above it is anyone's to write, from the probe on"
log "builds and all(closed(r['modes'][4]) for r in drop)" "R1: nor is /cache"
log "at and R[at[0]]['from'] != WATCH[0] and not R[at[0]]['from'].startswith(WATCH[0] + '/') and R[at[0]]['mode'].split()[0] == '0' and closed(R[at[0]]['mode'].split()[1], 0o077)" "R1: the guard runs from a folder only root can read, not from the checkout"
log "at and R[at[0]]['beside']" "R1: with the content check beside it"
as_found "R2: after a run that built, every mode is what it was"

two tampered ok
echo tamper >"$TMP/mode"
build
exits 0 "R1: a guard changed in the checkout while a branch builds"
log "len(at) == 2 and not [r for r in R if r['name'] == 'evil-guard']" "R1: the next branch is judged by the copy taken before"

two swapped swaps-checkout
build
log "gen and gen[0]['did'] is False" "R1: a build cannot put a checkout of its own in place of the job's"
log "len(at) == 2 and not [r for r in R if r['name'] == 'evil-guard']" "R1: and no guard but the job's own is run"

# The probe has to see it: closing a folder to group and others leaves the
# build user its owner. Each case is the accepted branch with one owner changed.
writable() { # writable <case> <folder, from the case's own> <end of its name>
  start "writable-$1"
  branch "$B" ok
  check_out
  # So that being able to enter the checkout is not itself the miss.
  chmod 700 "$WORK/.git"
  chown "$AS_USER" "$C/$2"
  start_script
  exits 2 "R1: $1 belongs to the build user"
  says "privilege drop does not hold: .*$C/$2(\$|[^[:alnum:]_./-])" "R1: $1: the reason names it"
  log "$rc == 2 and not npm and not gen" "R1: $1: no npm and no build"
}
writable the-checkout builds/group/work
writable the-folder-of-file-variables builds/group/work.tmp
writable the-folder-above builds/group
writable two-folders-above builds
writable the-cache cache
if [ "${NOTICES_WORLD:-}" = inside ]; then
  start writable-root
  branch "$B" ok
  check_out
  chown "$AS_USER" /
  start_script
  chown 0 /
  exits 2 "R1: / belongs to the build user"
  says 'privilege drop does not hold: .*(^|[^[:alnum:]_./-])/($|[^[:alnum:]_./-])' "R1: /: the reason names it"
  log "$rc == 2 and not npm and not gen" "R1: /: no npm and no build"
else
  echo "  not run: / belonging to the build user. That / is the container's own, and is left alone"
fi

echo "== R2: every mode is put back"
start restored-after-failure
branch "$B" build-fails
build
exits 1 "R2: a branch that does not build"
log "len(builds) == 1" "R2: (it was tried)"
as_found "R2: after it, every mode is what it was"

start restored-after-probe
branch "$B" ok
echo no-drop >"$TMP/mode"
build
exits 2 "R2: a probe that fails"
as_found "R2: after it, every mode is what it was"

start restored-after-git
branch "$B" ok
check_out
mv "$C/origin" "$C/gone"
start_script
check_true "$(yes_if [ "$rc" != 0 ])" "R2: a remote that cannot be read is a failure"
as_found "R2: after it, every mode is what it was"

two unkillable build-leaves-process
echo unkillable >"$TMP/mode"
build
exits 1 "R2: a process that will not end"
log "builds and [r for r in drop if r['phase'] == 'sweep' and r['alive']]" "R2: (it was still there after the build)"
log "len(gen) == 1" "R2: no other branch is built beside it"
locks="$("$PY" -I -c 'import os, sys
print(" ".join(oct(os.stat(p).st_mode & 0o777) for p in open(sys.argv[1]).read().split("\n")[:-1]))' "$TMP/watch")"
log "[closed(m, 0o077) for m in '$locks'.split()[:2]] == [True] * 2 and [closed(m) for m in '$locks'.split()[2:]] == [True] * 3" "R2: and everything stays locked"

# cancelled <case>: a run that SIGKILL ended in the middle of a build.
cancelled() {
  start "$1"
  branch "$B" ok
  echo cancel >"$TMP/mode"
  build
  echo ok >"$TMP/mode"
  mop_up
}
restore() { SCRIPT_ARGS=(--restore); : >"$TMP/log"; start_script; SCRIPT_ARGS=(); }
cancelled cancelled
log "$rc == 137 and len(builds) == 1" "R2: a job cancelled in the middle of a build"
log "builds and builds[0]['records'] and all(u == 0 and closed(m, 0o077) for m, u in builds[0]['records'].values())" "R2: by then a record only root can read is beside the checkout"
check_true "$(yes_if [ "$(modes)" != "$(cat "$TMP/modes-before")" ])" "R2: and the folders are left locked"
restore
exits 0 "R2: --restore"
as_found "R2: --restore puts every mode back, and removes the record"
log "not npm and not gen and not [r for r in drop if r['phase'] != 'sweep']" "R2: --restore builds nothing"
# Without a record it has nothing to say about modes, however they are now.
chmod 0750 "$WORK"
modes >"$TMP/modes-before"
restore
exits 0 "R2: --restore with no record"
as_found "R2: --restore with no record changes nothing"
log "not npm and not gen and not drop" "R2: and builds nothing"

cancelled stale-record
: >"$TMP/log"
start_script
exits 0 "R2: a run that finds the record of a cancelled one"
log "len(gen) == 1" "R2: it builds"
as_found "R2: and leaves the modes from before the cancelled one"

echo "== R7: --restore with a process left over, and a checkout with no .tmp folder"
# leftover: a real process of the build user that ignores TERM, as a cancelled
# job can leave behind. mop_up ends it.
leftover() {
  "$PY" -I -c 'import os, pwd, signal, sys, time
u = pwd.getpwnam("daemon")
os.setgroups([]); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
if os.fork(): os._exit(0)
os.setsid()
signal.signal(signal.SIGTERM, signal.SIG_IGN)
with open(sys.argv[1], "a") as f: f.write("%d\n" % os.getpid())
time.sleep(900)' "$TMP/left" </dev/null >/dev/null 2>&1
  for _ in {1..50}; do if [ -s "$TMP/left" ]; then return; fi; sleep 0.1; done
  echo "the leftover process did not start" >&2
  exit 1
}
# An ended process that nothing has reaped yet (Z) is not alive.
left_alive() { grep -qE "^State:[[:space:]]+[^ZX]" "/proc/$(sed -n 1p "$TMP/left")/status" 2>/dev/null; }

cancelled restore-unkillable
leftover
modes >"$TMP/modes-locked"
echo unkillable >"$TMP/mode"
restore
check_true "$(yes_if left_alive)" "R7: (a process of the build user cannot be ended)"
exits 1 "R7: --restore beside it"
says 'could not end|process' "R7: it says why"
check_true "$(yes_if [ "$(modes)" = "$(cat "$TMP/modes-locked")" ])" "R7: nothing is restored, and the record is kept"
echo ok >"$TMP/mode"
restore
exits 0 "R7: --restore once it can be ended"
as_found "R7: the kept record puts every mode back"

cancelled restore-sweeps
leftover
restore
exits 0 "R7: --restore with a process that can be ended"
log "[r for r in drop if r['phase'] == 'sweep' and r['alive']]" "R7: it finds it"
log "drop and all(closed(m, 0o077) for r in drop for m in r['modes'][:2]) and all(closed(m) for r in drop for m in r['modes'][2:])" "R7: everything is still locked while it does"
if left_alive; then ok=false; else ok=true; fi
check_true "$ok" "R7: the process is ended"
as_found "R7: and then every mode is put back"

# no_tmp: a checkout with nothing beside it.
no_tmp() {
  check_out
  rm -rf -- "${WORK:?}.tmp"
  : >"$TMP/tmp-had"
  modes >"$TMP/modes-before"
}
tmp_gone() { [ ! -e "$WORK.tmp" ] && [ ! -L "$WORK.tmp" ]; }
for how in ok build-fails; do
  start "no-tmp-$how"
  branch "$B" "$how"
  no_tmp
  start_script
  if [ "$how" = ok ]; then want=0; else want=1; fi
  exits "$want" "R7: no .tmp folder, build: $how"
  log "len(builds) == 1 and all(r['tmp'] == ['0o700', 0] for r in installs + builds)" "R7: $how: root's own is there during the build, mode 700"
  check_true "$(yes_if tmp_gone)" "R7: $how: and gone after it"
  as_found "R7: $how: every mode is what it was"
done
start no-tmp-cancelled
branch "$B" ok
no_tmp
echo cancel >"$TMP/mode"
start_script
echo ok >"$TMP/mode"
mop_up
check_true "$(yes_if [ -d "$WORK.tmp" ])" "R7: no .tmp folder, and the job is cancelled: the one it made is still there"
restore
exits 0 "R7: --restore after that"
check_true "$(yes_if tmp_gone)" "R7: --restore removes it"
as_found "R7: and puts every mode back"

# state <path>...: what is there, who owns it, its mode and its content.
state() {
  "$PY" -I -c 'import os, sys
for top in sys.argv[1:]:
    print(top, os.path.lexists(top), os.path.islink(top) and os.readlink(top))
    for d, ds, fs in os.walk(top):
        for p in [d] + [os.path.join(d, f) for f in fs]:
            st = os.lstat(p)
            print(p, oct(st.st_mode), st.st_uid, os.path.isfile(p) and open(p).read())
    if os.path.isfile(top): print(oct(os.stat(top).st_mode), open(top).read())' "$@"
}
for what in link-to-folder link-to-file link-to-nothing plain-file; do
  start "tmp-is-$what"
  branch "$B" ok
  no_tmp
  case "$what" in
    link-to-folder) mkdir "$C/target" && echo theirs >"$C/target/file" && chmod 0755 "$C/target" && chmod 0644 "$C/target/file" ;;
    link-to-file) echo theirs >"$C/target" && chmod 0644 "$C/target" ;;
    plain-file) echo theirs >"$WORK.tmp" && chmod 0644 "$WORK.tmp" ;;
  esac
  if [ "$what" != plain-file ]; then ln -s "$C/target" "$WORK.tmp"; fi
  before="$(state "$WORK.tmp" "$C/target")"
  modes >"$TMP/modes-before"
  start_script
  exits 2 "R7: .tmp is a $what"
  says 'work\.tmp' "R7: $what: the reason names it"
  log "$rc == 2 and not npm and not gen and not installs and not builds" "R7: $what: no command of a branch is run"
  same "$(state "$WORK.tmp" "$C/target")" "$before" "R7: $what: it and what it points to are untouched"
  as_found "R7: $what: every mode is what it was"
done

echo "== R8: what a run leaves in .git, and a cache no branch can look into"
start fetched
check_out
# After the clone, so that the run has something to fetch.
echo newer >"$C/origin/newer"
"${O[@]}" add . && "${O[@]}" commit -qm newer
branch "$B" ok
(cd "${WORK:?}" && find .git | sort) >"$TMP/git-before"
start_script
exits 0 "R8: a branch that is newer than the checkout"
(cd "${WORK:?}" && find .git | sort) >"$TMP/git-after"
added="$(comm -13 "$TMP/git-before" "$TMP/git-after")"
ok=true
for want in '^\.git/objects/../' '^\.git/refs/remotes/origin/renovate/' '^\.git/FETCH_HEAD$'; do
  if ! grep -Eq "$want" <<<"$added"; then ok=false; fi
done
check_true "$ok" "R8: (the run added objects, a ref and FETCH_HEAD to .git)"
unread="$("$PY" -I -c 'import os, pwd, sys
u = pwd.getpwnam("daemon")
os.setgroups([]); os.setgid(u.pw_gid); os.setuid(u.pw_uid)
top = sys.argv[1]
for line in ["/.git"] + sys.stdin.read().split("\n"):
    p = os.path.join(top, line.lstrip("/"))
    try: os.listdir(p) and os.stat(p + "/.") if os.path.isdir(p) else open(p, "rb").close()
    except OSError as e: print(line, e.strerror)' "$WORK" <<<"$added")"
same "$unread" "" "R8: a later job that is not root can read all of it"
same "$(stat -c %a "$(notices "$B" TIP)" 2>/dev/null)" 600 "R8: what the run writes elsewhere stays its own"

start cache-closed
branch "$B" ok
check_out
echo 'another job left this' >"$C/cache/inside"
chmod 0644 "$C/cache/inside"
chmod 0755 "$C/cache"
modes >"$TMP/modes-before"
start_script
exits 0 "R8: a cache anyone may read"
log "gen and gen[0]['cache'][0] is False" "R8: a build cannot list it"
log "gen and gen[0]['cache'][1] is False" "R8: nor reach a file in it by name"
log "drop and all(closed(r['modes'][4], 0o077) for r in drop)" "R8: it is closed from the probe on"
as_found "R8: its mode comes back"
for how in cache-lists cache-enters; do
  start "$how"
  branch "$B" ok
  echo "$how" >"$TMP/mode"
  build
  exits 2 "R8: $how: the build user still can"
  says "privilege drop does not hold: .*$C/cache(\$|[^[:alnum:]_./-])" "R8: $how: the reason names it"
  log "$rc == 2 and not npm and not gen" "R8: $how: no npm and no build"
  as_found "R8: $how: its mode comes back"
done

echo "== R8: second layers"
# A record as the script itself writes it, but with every mode 777, in a
# folder that anyone may write to: the build user's own work, or root's moved.
for owner in "$AS_USER" root; do
  cancelled "forged-by-$owner"
  ls -A "$WORK.tmp" >"$TMP/tmp-now"
  forged="$WORK.tmp/$(grep -vxFf "$TMP/tmp-had" "$TMP/tmp-now")"
  check_true "$(yes_if [ -f "$forged" ])" "R8: (there is a record to forge)"
  "$PY" -I -c 'import re, sys
s = open(sys.argv[1]).read()
open(sys.argv[2], "w").write(re.sub(r"(?<=\0)[0-7]+(?= /)", "777", s))' "$forged" "$C/forged"
  restore
  chmod 0750 "$C/builds/group" "$WORK" "$C/cache"
  chmod 0600 "$WORK.tmp/MADE_UP_FILE"
  modes >"$TMP/modes-real"
  cp "$C/forged" "$forged"
  chmod 0600 "$forged"
  chown "$owner" "$forged"
  modes >"$TMP/modes-before"
  restore
  exits 0 "R8: --restore beside a record forged by $owner"
  as_found "R8: $owner: it changes nothing"
  cp "$TMP/modes-real" "$TMP/modes-before"
  : >"$TMP/log"
  start_script
  exits 0 "R8: a run beside a record forged by $owner"
  log "len(gen) == 1" "R8: $owner: it builds"
  as_found "R8: $owner: and every mode is what it was, not what the record says"
done

start someone-there
branch "$B" ok
check_out
leftover
start_script
exits 2 "R8: a process of the build user that was there first"
says 'process' "R8: the reason says so"
log "$rc == 2 and not npm and not gen and not lists" "R8: nothing is fetched or built"
as_found "R8: and every mode is what it was"

echo "== R3: time limits a branch cannot stop"
start limits
branch "$B" ok
build
log "len([r for r in limits if limit_ok(r, '600') and 'npm' in r['args']]) == 1" "R3: the job's own user times the install: 600 seconds, then a kill"
log "len([r for r in limits if limit_ok(r, '900') and 'generate-notices.mjs' in ' '.join(r['args'])]) == 1" "R3: and the build: 900 seconds, then a kill"
log "limits and not [r for r in limits if r['uid'] != 0]" "R3: no limit runs as the build user"
for how in install-hangs build-hangs; do
  two "$how" "$how"
  echo short-limits >"$TMP/mode"
  build
  exits 1 "R3: $how, and stops any timeout it may (limits of that step cut to 3 seconds)"
  says '^renovate/a-bad: notices could not be built$' "R3: $how: it says so"
  next_builds "R3: $how"
done

echo "== R4: nothing is shared between branches"
start stages
branch renovate/a-good ok
branch renovate/b-good ok
build
exits 0 "R4: two branches"
log "len(builds) == 2 and stage(builds[0]) != stage(builds[1])" "R4: each has a folder of its own"
log "builds and all(r['above'] and not [d for d in r['above'] if not closed(d[1]) or d[2] != 0] for r in installs + builds)" "R4: no folder above it, up to /, is the build user's to write"
log "builds and all([d for d in r['above'] if d[1] == '0o711'] for r in builds)" "R4: one of them is root's, mode 711"
log "builds and not [r for r in builds if stage(r).startswith(('/tmp/', '/var/tmp/', '/dev/shm/', '$C/tmp/'))]" "R4: it is not in a shared temporary folder"
gone=true
while IFS= read -r dir; do if [ -z "$dir" ] || [ -e "$dir" ]; then gone=false; fi; done \
  < <("$PY" -I -c 'import json, os, sys
r = [json.loads(x) for x in open(sys.argv[1])]
print("\n".join(sorted({os.path.dirname(x["env"]["HOME"]) for x in r if x.get("phase") == "build"})))' "$TMP/log")
check_true "$gone" "R4: and it goes when the branch is done"

mkdir "$TMP/kept" "/tmp/mv-notices-open.$ID"
echo keep >"$TMP/kept/theirs"
echo keep >"/tmp/mv-notices-open.$ID/ours"
echo keep >"/tmp/mv-notices-ours.$ID"
chown "$AS_USER" "$TMP/kept/theirs"
chmod 777 "/tmp/mv-notices-open.$ID"
two litters litters
build
exits 0 "R4: a branch that leaves files wherever it may"
log "len(npm) == 2 and npm[1]['snare'] == [] and gen[1]['snare'] == []" "R4: the next finds none by looking up from its tree"
log "len(installs) == 2 and len(gen) == 2 and installs[1]['litter'] == []" "R4: nor in /tmp, /var/tmp or /dev/shm"
if [ -e "/tmp/mv-notices-open.$ID/ours" ] && [ -e "/tmp/mv-notices-ours.$ID" ]; then ok=true; else ok=false; fi
check_true "$ok" "R4: what others left there stays"
check_true "$(yes_if [ -e "$TMP/kept/theirs" ])" "R4: and a link there is not followed"

echo "== R5: what had no test"
two install-leaves install-leaves-process
build
log "npm and [r for r in drop if r['phase'] == 'sweep' and r['alive']]" "R5: an install that leaves a process running (a real one)"
log "len(builds) == 2 and builds[0]['alive'] == []" "R5: it is ended before that branch's build"
exits 0 "R5: and both branches build"
two build-leaves build-leaves-process
build
log "gen and [r for r in drop if r['phase'] == 'sweep' and r['alive']]" "R5: a build that leaves a process running (a real one)"
log "len(installs) == 2 and installs[1]['alive'] == []" "R5: it is ended before the next branch's install, which has the token"
exits 0 "R5: and both branches build"
stops job-environment-readable "$HELD(env)" leaky-environ

# #1784 L9: a branch the script cannot take must not end the loop for those after it.
# broken <case> <branch> <object>: after the checkout, origin lists <branch> with a ref that fetch cannot use.
broken() {
  start "$1"
  branch renovate/b-good ok
  branch renovate/c-good ok
  check_out
  mkdir -p "$C/origin/.git/refs/heads/renovate"
  printf '%s\n' "$3" >"$C/origin/.git/refs/heads/$2"
  start_script
}
unbuilt() { # unbuilt <label> <broken branch>: it is named, the later ones are built, nothing is written for it
  exits 1 "$1"
  says "$2" "$1: the branch is named"
  same "$(cat "$(notices renovate/b-good $FILE)" 2>/dev/null)" "notices from the build" "$1: the branch before it in order is built"
  same "$(cat "$(notices renovate/c-good $FILE)" 2>/dev/null)" "notices from the build" "$1: the branches after it are built"
  same "$(built)" "renovate__b-good renovate__c-good " "$1: nothing is written for the broken one"
}

echo "== L9: a branch whose fetch fails, or whose commit cannot be found"
broken fetch-gone renovate/a-gone 1111111111111111111111111111111111111111
unbuilt "L9: listed by ls-remote, gone by the fetch" '^renovate/a-gone: '
tree="$(git -C "$C/origin" rev-parse 'dev^{tree}')"
broken no-commit renovate/a-tree "$tree"
unbuilt "L9: fetched, but not a commit" '^renovate/a-tree: '

log "not [r for r in R if 'stray' in r]" "no real folder above a CI checkout was to be changed"

[ "$fails" -eq 0 ]
