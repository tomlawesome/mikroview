#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# The blocklist builder's real-RouterOS check (#1360, BUILD.md part 4).
# Run by hand and recorded, like docs/routeros-chr-exercise.md's run:
#
#   scripts/live-blocklist-chr.sh 7.24.4
#
# boots a CHR at that version (scripts/live-routeros.sh), renders the
# block from the same generator the builder's API calls
# (scripts/routeroscommands -step=blocklist: all seven lists on, each
# with its defaults, part 1's push with a placeholder address and token)
# and pastes it command by command, as an operator's terminal reads a
# pasted block. Then, asserting each step on the router's own console:
#
#   1. the lists loaded -- mv-bl-spamhaus >= 1,000 and mv-bl-et >= 100,
#      every count recorded -- the raw rules sit ahead of the drop list's
#      own rule, every scheduler and script is there, no fetched file is
#      left behind;
#   2. pasting the block again (without its run-now line) leaves the
#      count of scripts, schedulers and rules unchanged, and turns back
#      on a rule and a scheduler that were switched off in between;
#   3. one list's undo removes that list and nothing else;
#   4. the undo for everything leaves nothing named mv-bl, and leaves
#      the drop list's rule and the push script alone;
#   5. a loader fed a hostile file -- private space, over-wide prefixes,
#      a host name, junk -- loads only the public addresses in it. The
#      file is served from a throwaway nginx container on the Docker
#      network, never from a list's source;
#   6. a weekdays schedule fires on weekdays (where the version has one);
#   7. (#1547) what the loader's swap rests on: an address a list already
#      holds is refused by set as it is by add, and set keeps an entry's
#      creation-time;
#   8. (#1547) the VM killed part-way through swapping one 15,000-entry
#      list for another, three times: the list holds the whole old list or
#      the whole new one, and the next run leaves exactly the new one;
#   9. (#1547) 15,001 entries, and a file a byte over 1 MiB, are refused
#      with the list in place left standing;
#  10. (#1547) a push block whose table loses a row while the block runs
#      sends the other rows; one that cannot read a row still there sends
#      nothing; the count block says when a list last loaded.
#
# The transcript goes to docs/routeros-verification-logs/<version>-blocklist.log
# (or $2). The lists' own addresses appear in it: they are the lists'
# public data, not ours. Each run fetches every list once (step 1's
# run-now); Spamhaus asks for no automated fetch more than once an hour,
# so never loop this.
#
# Needs: Docker (the CHR and the probe's nginx run in containers), Go,
# and outbound HTTPS from the CHR to the seven sources. A source the
# host cannot reach shows up as a "the fetch failed" line in the log and
# a failed count assertion, never as a silent skip.
set -euo pipefail

VERSION="${1:?usage: scripts/live-blocklist-chr.sh <routeros version> [log]}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOG="${2:-$REPO/docs/routeros-verification-logs/$VERSION-blocklist.log}"

export CHR_VERSION="$VERSION"
# Its own scratch directory: chr-image.sh's default is shared with every other
# CHR script, whose run-$VERSION.img this run would overwrite and remove.
CHR_DIR="${CHR_DIR:-/tmp/mikroview-chr-blocklist}"
# shellcheck source=lib/chr-image.sh
source "$REPO/scripts/lib/chr-image.sh"
export CHR_DIR
export MVCHR_CONTAINER="${MVCHR_CONTAINER:-mikroview-chr-blocklist}"
export MVCHR_SERIAL_PORT="${MVCHR_SERIAL_PORT:-15921}"
export MVCHR_INPUT_PORT="${MVCHR_INPUT_PORT:-15922}"
export MVCHR_FORWARD_PORT="${MVCHR_FORWARD_PORT:-15923}"
PROBE_CONTAINER="${MVCHR_CONTAINER}-probe"

cleanup() {
  "$REPO/scripts/live-routeros.sh" down >/dev/null 2>&1 || true
  docker rm -f "$PROBE_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "${PROBE_DIR:-}" "${PUSH_DIR:-}"
}
trap cleanup EXIT

cd "$REPO"
go build -o /dev/null ./scripts/routeroscommands
BLOCK="$(mktemp)"
UNDO_ET="$(mktemp)"
UNDO_ALL="$(mktemp)"
trap 'cleanup; rm -f "$BLOCK" "$UNDO_ET" "$UNDO_ALL"' EXIT
go run ./scripts/routeroscommands -step=blocklist -version="$VERSION" -nul >"$BLOCK"
go run ./scripts/routeroscommands -step=blocklist -undo=et -nul >"$UNDO_ET"
go run ./scripts/routeroscommands -step=blocklist -undo=all -nul >"$UNDO_ALL"

# The push blocks section 10 runs, one file per table.
PUSH_DIR="$(mktemp -d)"
for kind in filter-rule raw-rule address-list address-list-count; do
  MV_INGEST_TOKEN=mv-placeholder-token go run ./scripts/routeroscommands -step=push \
    -address=mikroview.invalid:8443 -kinds="$kind" >"$PUSH_DIR/$kind"
done

# The probe: a hostile list served on the Docker network.
PROBE_DIR="$(mktemp -d)"
cat >"$PROBE_DIR/hostile.txt" <<'EOF'
# a list gone bad: only the four public documentation addresses below may load
192.0.2.10
198.51.100.0/24
203.0.113.7/32
  8.8.4.4 trailing words after a blank
192.168.88.0/24
10.20.30.40
172.0.0.0/8
172.16.5.5
100.64.1.1
127.0.0.1
169.254.10.10
0.0.0.0/0
8.0.0.0/7
224.0.0.1
evil.example
192.0.2.4/33
not an address
; a comment line
198.51.100.0/24
EOF
chmod 0755 "$PROBE_DIR"
chmod 0644 "$PROBE_DIR/hostile.txt"
docker rm -f "$PROBE_CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$PROBE_CONTAINER" -v "$PROBE_DIR:/usr/share/nginx/html:ro" nginx:alpine >/dev/null
PROBE_ADDR="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$PROBE_CONTAINER")"

eval "$("$REPO/scripts/live-routeros.sh" up)"

mkdir -p "$(dirname "$LOG")"
PYTHONDONTWRITEBYTECODE=1 MVBL_MIRROR="${MVBL_MIRROR:-}" BLOCK="$BLOCK" UNDO_ET="$UNDO_ET" UNDO_ALL="$UNDO_ALL" LOG="$LOG" VERSION="$VERSION" \
  PROBE_URL="http://$PROBE_ADDR/hostile.txt" PROBE_FILE="$PROBE_DIR/hostile.txt" PUSH_DIR="$PUSH_DIR" REPO="$REPO" python3 - <<'PY'
import importlib.util, os, re, subprocess, sys, time, datetime

spec = importlib.util.spec_from_file_location('console', os.path.join(os.environ['REPO'], 'scripts/live-routeros-console.py'))
console = importlib.util.module_from_spec(spec)
spec.loader.exec_module(console)

def steps(path):
    return [s for s in open(path).read().split('\0') if s.strip()]

block, undo_et, undo_all = steps(os.environ['BLOCK']), steps(os.environ['UNDO_ET']), steps(os.environ['UNDO_ALL'])
# MVBL_MIRROR=<host> is for working on this script: every list URL points
# at http://<host>/<file> instead of its source, so a re-run fetches
# nothing from the lists' owners. A mirrored run is not a record.
mirror = os.environ.get('MVBL_MIRROR', '')
if mirror:
    block = [re.sub(r'https://[^"\\]*/([^/"\\]+\.(?:txt|json))', lambda m: f'http://{mirror}/{m.group(1)}', c).replace(' check-certificate=yes output=file', ' output=file') for c in block]
version = os.environ['VERSION']
log = open(os.environ['LOG'], 'w')
con = console.Console(port=int(os.environ['MVCHR_SERIAL_PORT']), timeout=2400)
con.login()
failures = []

def out(line=''):
    log.write(line + '\n')
    log.flush()
    print(line)

def shown(cmd):
    # A loader's add is ~10 KB on one line; the log keeps its head and
    # its size, which is enough to say which command it was. The full
    # text is what routeroscommands prints for this version.
    return cmd if len(cmd) <= 400 else cmd[:300] + f' … [{len(cmd)} bytes; the whole command is routeroscommands -step=blocklist -version={version}]'

def run(cmd, quiet=False):
    started = time.time()
    text = con.cmd(cmd)
    took = time.time() - started
    lines = text.split('\n')
    # Drop the console's echo of the command (it wraps at 200 columns).
    echo = re.sub(r'\s', '', cmd)
    body, seen = [], ''
    for l in lines:
        squeezed = re.sub(r'\s', '', l)
        if len(seen) < len(echo) and squeezed and echo.startswith(seen + squeezed):
            seen += squeezed
            continue
        if l.startswith('-- [written to'):
            continue
        body.append(l)
    reply = '\n'.join(body).rstrip()
    if not quiet:
        out('== ' + shown(cmd) + (f'   ({took:.0f}s)' if took >= 5 else ''))
        if reply:
            out(reply)
    return reply

def value(expr):
    reply = run(':put ' + expr, quiet=True)
    got = [l for l in reply.split('\n') if l and not l.startswith('[') and not l.startswith(':put')]
    v = got[-1].strip() if got else ''
    out(f'== :put {expr}\n{v}')
    return v

def check(ok, what):
    out(('PASS  ' if ok else 'FAIL  ') + what)
    if not ok:
        failures.append(what)

def counts():
    c = {}
    c['scripts'] = int(value('[:len [/system script find where name~"^mv-bl-"]]'))
    c['schedulers'] = int(value('[:len [/system scheduler find where name~"^mv-bl-"]]'))
    c['raw4'] = int(value('[:len [/ip firewall raw find where comment~"^mikroview blocklist: "]]'))
    c['raw6'] = int(value('[:len [/ipv6 firewall raw find where comment~"^mikroview blocklist: "]]'))
    return c

out(f'# #1360 part 4: the blocklist builder\'s block on a real CHR {version}, {datetime.date.today()}.')
out('# Rendered by scripts/routeroscommands -step=blocklist (all seven lists on, catalogue')
out('# defaults, push re-set with a placeholder address and token) and pasted one console')
out('# command at a time by scripts/live-blocklist-chr.sh. The push itself fails at its')
out('# fetch (mikroview.invalid): that is the placeholder, not the block. Each list was')
out('# fetched once, from its source, by the router.')
if mirror:
    out(f'# MIRRORED RUN: every list was served from http://{mirror}/, not its source. Not a record.')
out()
run(':put [/system resource get version]')
# The drop list's own rule, as its setup card leaves it, so placement and
# undo have something of the operator's to keep clear of.
run('/ip firewall raw add chain=prerouting src-address-list=mikroview-drop action=drop comment="mikroview drop list"')
run(':put [/certificate settings print as-value]')

out('\n## 1. Paste the block, run every loader, read what the router holds\n')
for cmd in block:
    run(cmd)
lists = ['mv-bl-spamhaus', 'mv-bl-et', 'mv-bl-cins', 'mv-bl-blde', 'mv-bl-greensnow', 'mv-bl-dshield', 'mv-bl-bindef']
held = {n: int(value(f'[:len [/ip firewall address-list find where list={n}]]')) for n in lists}
held['mv-bl-spamhaus6'] = int(value('[:len [/ipv6 firewall address-list find where list=mv-bl-spamhaus6]]'))
run('/log print without-paging where message~"^mikroview blocklist"')
check(held['mv-bl-spamhaus'] >= 1000, f"mv-bl-spamhaus holds {held['mv-bl-spamhaus']} (>= 1,000)")
check(held['mv-bl-et'] >= 100, f"mv-bl-et holds {held['mv-bl-et']} (>= 100)")
for n in lists[2:] + ['mv-bl-spamhaus6']:
    check(held[n] > 0, f'{n} holds {held[n]}')
# A list's scheduler can fire while this runs (its next start time is
# whenever the CHR's clock says): wait for every script job to end before
# asking what the loaders left behind.
waited = time.time()
for _ in range(180):
    # Only the loaders' jobs: the console command asking is a job itself.
    jobs = run(':put [:len [/system script job find where script~"^mv-bl-"]]', quiet=True).split('\n')
    if any(l.strip() == '0' for l in jobs):
        break
    time.sleep(10)
out(f'# waited {time.time() - waited:.0f}s for any loader a scheduler started to end')
run('/system script job print without-paging')
check(value('[:len [/ip firewall address-list find where list~"-next\\$"]]') == '0', 'no staging list left behind')
check(value('[:len [/file find where name~"^mv-bl-"]]') == '0', 'no fetched file left behind')
run('/ip firewall raw print without-paging')
run('/ipv6 firewall raw print without-paging')
order = value('[:len [/ip firewall raw find where comment~"^mikroview blocklist: "]]')
first_drop = value('[:pick [/ip firewall raw find] [:len [/ip firewall raw find where comment~"^mikroview blocklist: "]]]')
drop_rule = value('[/ip firewall raw find where comment="mikroview drop list"]')
check(first_drop == drop_rule and order == '8', f'the 8 blocklist rules sit ahead of the drop list\'s rule')
check(value('[/ipv6 firewall raw get ([find]->0) comment]') == 'mikroview blocklist: spamhaus (from)', 'the IPv6 rule went into an empty IPv6 raw table')
run('/system scheduler print detail without-paging where name~"^mv-bl-"')
before = counts()
check(before == {'scripts': 7, 'schedulers': 7, 'raw4': 8, 'raw6': 1}, f'7 scripts, 7 schedulers, 8 IPv4 rules and 1 IPv6 rule: {before}')
check(value('[:len [/system scheduler find where name~"^mv-bl-" and comment~"not supported"]]') == '0', 'no scheduler carries a RouterOS warning')

out('\n## 2. Switch a rule and a scheduler off, paste the block again (not its run-now line)\n')
run('/ip firewall raw disable [find comment="mikroview blocklist: et (from)"]')
run('/system scheduler disable [find name=mv-bl-et]')
for cmd in block[:-1]:
    run(cmd)
after = counts()
check(after == before, f'pasting twice changed nothing: {after}')
check(value('[/ip firewall raw get [find comment="mikroview blocklist: et (from)"] disabled]') == 'false', 'the re-paste turned the rule back on')
check(value('[/system scheduler get [find name=mv-bl-et] disabled]') == 'false', 'the re-paste turned the scheduler back on')

out('\n## 3. One list\'s undo\n')
for cmd in undo_et:
    run(cmd)
check(value('[:len [/ip firewall address-list find where list~"^mv-bl-et"]]') == '0', 'mv-bl-et is gone')
check(value('[:len [/ip firewall raw find where comment~"^mikroview blocklist: et "]]') == '0', "et's rules are gone")
check(value('[:len [/system script find where name=mv-bl-et]]') == '0' and value('[:len [/system scheduler find where name=mv-bl-et]]') == '0', "et's script and scheduler are gone")
check(int(value('[:len [/ip firewall address-list find where list=mv-bl-spamhaus]]')) == held['mv-bl-spamhaus'], 'mv-bl-spamhaus is untouched')

out('\n## 4. Undo everything\n')
for cmd in undo_all:
    run(cmd)
check(counts() == {'scripts': 0, 'schedulers': 0, 'raw4': 0, 'raw6': 0}, 'no mv-bl script, scheduler or rule is left')
check(value('[:len [/ip firewall address-list find where list~"^mv-bl-"]]') == '0' and value('[:len [/ipv6 firewall address-list find where list~"^mv-bl-"]]') == '0', 'no mv-bl list is left')
check(value('[:len [/file find where name~"^mv-bl-"]]') == '0', 'no mv-bl file is left')
check(value('[:len [/ip firewall raw find where comment="mikroview drop list"]]') == '1', "the drop list's rule is untouched")
check(value('[:len [/system script find where name=mv-push]]') == '1' and value('[:len [/system scheduler find where name=mv-push]]') == '1', 'the push script and its scheduler are untouched')

out('\n## 5. A loader fed a hostile file\n')
et_loader = next(c for c in block if c.startswith(':if ([:len [/system script find name=mv-bl-et]]'))
probe = re.sub(r'https?://[^"\\]*/compromised-ips\.txt', os.environ['PROBE_URL'], et_loader)
probe = probe.replace(' check-certificate=yes output=file', ' output=file')
out('# The ET loader as generated, its URL pointed at ' + os.environ['PROBE_URL'] + ', served by a throwaway nginx container:')
for l in open(os.environ['PROBE_FILE']).read().rstrip('\n').split('\n'):
    out('#   ' + l)
run(probe)
run('/system script run mv-bl-et')
run('/ip firewall address-list print without-paging where list=mv-bl-et')
run('/log print without-paging where message~"^mikroview blocklist: et"')
got = sorted(l.split()[-1] for l in run(':foreach i in=[/ip firewall address-list find where list=mv-bl-et] do={ :put [/ip firewall address-list get $i address] }', quiet=True).split('\n') if re.match(r'^\d', l.strip()))
check(got == sorted(['192.0.2.10', '198.51.100.0/24', '203.0.113.7', '8.8.4.4']), f'only the public addresses loaded: {got}')
for cmd in undo_all:
    run(cmd, quiet=True)

if 'days=mon,tue,wed,thu,fri' in ''.join(block):
    out('\n## 6. Weekdays: a day schedule fires on each listed day and skips the rest\n')
    out('# A probe scheduler shaped like the ET weekdays schedule, logging instead of fetching.')
    out('# The CHR clock is set to just before 04:31 on Thursday 2026-10-01 before the probe is')
    out('# added (a probe added at the real time and then overtaken by a clock jump forward does')
    out('# not fire), then moved to Friday and to Saturday.')
    run('/system clock set date=2026-10-01 time=04:30:50')
    run('/system scheduler add name=probe-weekdays interval=0s days=mon,tue,wed,thu,fri start-time=04:31:00 on-event=":log info probe-weekdays fired"')
    run(':delay 15s')
    thursday = value('[/system scheduler get [find name=probe-weekdays] run-count]')
    run('/system clock set date=2026-10-02 time=04:30:50')
    run(':delay 15s')
    friday = value('[/system scheduler get [find name=probe-weekdays] run-count]')
    run('/system clock set date=2026-10-03 time=04:30:50')
    run(':delay 15s')
    saturday = value('[/system scheduler get [find name=probe-weekdays] run-count]')
    run('/system scheduler print detail without-paging where name=probe-weekdays')
    # The scheduler's own run-count, not the log: the router's memory log
    # rotates the line out under the block's own entries (7.24.4).
    check((thursday, friday, saturday) == ('1', '2', '2'), f'it fired on Thursday and Friday and not on Saturday (run-count {thursday}, {friday}, {saturday})')
    check(value('[/system scheduler get [find name=probe-weekdays] next-run]').startswith('2026-10-05'), 'the next run is Monday')
    check(value('[:len [/system scheduler find where name=probe-weekdays and comment~"not supported"]]') == '0', 'no RouterOS warning on interval=0s with days=')

out('\n## 7. What the swap rests on: set and an address the list already holds (#1547)\n')
for menu, addr in (('/ip firewall address-list', '192.0.2.1'), ('/ipv6 firewall address-list', '2001:db8::1')):
    run(f'{menu} add list=mv-probe-a address={addr}')
    run(f'{menu} add list=mv-probe-b address={addr}')
    run(':delay 2s')
    born = value(f'[{menu} get [find where list=mv-probe-b] creation-time]')
    run(':onerror mvE in={ ' + menu + ' set [find where list=mv-probe-b] list=mv-probe-a; :put "moved" } do={ :put ("refused: " . $mvE) }')
    check(value(f'[:len [{menu} find where list=mv-probe-a]]') == '1' and value(f'[:len [{menu} find where list=mv-probe-b]]') == '1', f'{menu}: set refuses a second {addr} in one list, and both entries stay as they were')
    run(f'{menu} set [find where list=mv-probe-b] list=mv-probe-c')
    check(value(f'[{menu} get [find where list=mv-probe-c] creation-time]') == born, f'{menu}: an entry set into another list keeps its creation-time')
    run(f'{menu} remove [find where list~"^mv-probe-"]')

out('\n## 8. The VM killed part-way through a swap (#1547)\n')
out('# docker kill on the VM, not /system reboot: a reboot lets RouterOS finish writing, a')
out('# power cut does not. List A is 7,500 addresses of its own and 7,500 shared with B; B is')
out('# those 7,500 and 7,500 of its own. The kill lands 0, 1 and 3 seconds after the live')
out("# list's count first moves.")
probe_dir = os.path.dirname(os.environ['PROBE_FILE'])
def serve(name, text):
    path = os.path.join(probe_dir, name)
    with open(path, 'w') as f:
        f.write(text)
    os.chmod(path, 0o644)
def block_of(prefix, first):
    return [f'{prefix}.{first + i // 250}.{i % 250}' for i in range(7500)]
only_a, shared, only_b = block_of('198.18', 0), block_of('198.18', 100), block_of('198.19', 0)
serve('a.txt', '\n'.join(only_a + shared) + '\n')
serve('b.txt', '\n'.join(shared + only_b) + '\n')
serve('over-entries.txt', '\n'.join(only_a + shared + ['192.0.2.9']) + '\n')
serve('over-size.txt', '#' + 'x' * (1048577 - 12) + '\n192.0.2.9\n')
assert os.path.getsize(os.path.join(probe_dir, 'over-size.txt')) == 1048577

def point_et_at(name):
    run(probe.replace(os.environ['PROBE_URL'], os.environ['PROBE_URL'].replace('hostile.txt', name)), quiet=True)
    out(f'# the ET loader now reads {name}')

def held_ab():
    n = lambda rx: int(value(f'[:len [/ip firewall address-list find where list=mv-bl-et and address~"{rx}"]]'))
    both = n('^198.18.1[0-9][0-9][.]')
    return {'a': n('^198.18.') - both, 'both': both, 'b': n('^198.19.')}

def pull_the_plug():
    global con
    name = os.environ['MVCHR_CONTAINER']
    subprocess.run(['docker', 'kill', name], check=True, stdout=subprocess.DEVNULL)
    con.s.close()
    subprocess.run(['docker', 'start', name], check=True, stdout=subprocess.DEVNULL)
    deadline = time.time() + 900
    while True:
        try:
            con = console.Console(port=int(os.environ['MVCHR_SERIAL_PORT']), timeout=2400)
            con.login()
            break
        except (OSError, EOFError, TimeoutError):
            if time.time() > deadline:
                raise
            time.sleep(5)
    out('# killed and started again')

point_et_at('a.txt')
run('/system script run mv-bl-et')
check(held_ab() == {'a': 7500, 'both': 7500, 'b': 0}, 'a 15,000-entry list loads whole')
run('/system resource print')
on, caught = 'a', 0
for wait in (0, 1, 3):
    off = 'b' if on == 'a' else 'a'
    point_et_at(off + '.txt')
    run(':execute script="/system script run mv-bl-et"')
    run(':local was [/ip firewall address-list print count-only where list=mv-bl-et]; :local t 0; :while (([/ip firewall address-list print count-only where list=mv-bl-et] = $was) && ($t < 12000)) do={ :set t ($t + 1); :delay 100ms }; :put ("the live list moved after " . $t . " tenths of a second")')
    time.sleep(wait)
    pull_the_plug()
    now = held_ab()
    staged = int(value('[:len [/ip firewall address-list find where list=mv-bl-et-next]]'))
    if staged or (now[on] and now[off]):
        caught += 1
    check(now['both'] == 7500 and 7500 in (now['a'], now['b']), f'killed {wait}s into the swap, the list holds all of one list or the other: {now}, {staged} staged')
    run('/system script run mv-bl-et')
    check(held_ab() == {on: 0, 'both': 7500, off: 7500}, f'the next run leaves exactly list {off}')
    check(value('[:len [/ip firewall address-list find where list=mv-bl-et-next]]') == '0', 'and nothing staged')
    on = off
check(caught > 0, f'{caught} of 3 kills landed inside the swap (none would make this section prove nothing)')

out('\n## 9. A list over a limit (#1547)\n')
standing = held_ab()
for name, said in (('over-entries.txt', 'the file holds over 15,000 entries'), ('over-size.txt', 'the file is over 1 MiB (1048577 bytes)')):
    point_et_at(name)
    run('/system script run mv-bl-et')
    check(held_ab() == standing, f'{name}: the list in place stands: {standing}')
    check(value(f'[:len [/log find where message="mikroview blocklist: et: {said}; the list stands as it was"]]') == '1', f'{name}: the log says so')
    check(value('[:len [/ip firewall address-list find where list=mv-bl-et-next]]') == '0' and value('[:len [/file find where name~"^mv-bl-"]]') == '0', f'{name}: nothing staged and no file left')

out('\n## 10. A push while its tables change (#1547)\n')
out('# Each block as generated, with its fetch replaced by a :global holding the payload, and')
out('# one line added at the top of each read loop: remove the row commented "mv-probe 1".')
def push_probe(kind, change):
    src = open(os.path.join(os.environ['PUSH_DIR'], kind)).read().strip()
    src, n = re.subn(r'/tool fetch url=.* http-data=(\$\w+) .*', r':global mvProbe; :set mvProbe \1', src)
    assert n == 1, f'{kind}: no fetch line to replace'
    src = change(src)
    source = src.replace('\\', '\\\\').replace('"', '\\"').replace('$', '\\$').replace('\n', '\\n')
    run('/system script remove [find name=mv-probe-push]', quiet=True)
    run(f'/system script add name=mv-probe-push source="{source}"')
    run(':global mvProbe; :set mvProbe "unset"')
    run('/system script run mv-probe-push')
def dropping(src):
    src, n = re.subn(r'(:foreach i,v in=\[(\S+) print as-value[^\n]*do=\{)\n', r'\1\n  :if (($v->"comment") = "mv-probe 1") do={ \2 remove ($v->".id") }' + '\n', src)
    assert n, 'no read loop to change'
    return src
def unreadable(src):
    src, n = re.subn(r'(get \(\$v->"\.id"\)) \w+\]', r'\1 mv-no-such]', src)
    assert n, 'no get to break'
    return src
def sent(text):
    return value(f'[:typeof [:find $mvProbe "{text}"]]') == 'num'
tables = {
    'filter-rule': [('/ip firewall filter', 'chain=forward action=passthrough')],
    'raw-rule': [('/ip firewall raw', 'chain=prerouting action=passthrough'), ('/ipv6 firewall raw', 'chain=prerouting action=passthrough')],
    'address-list': [('/ip firewall address-list', 'list=mv-probe address=203.0.113.{i}')],
}
for kind, menus in tables.items():
    for menu, props in menus:
        for i in range(3):
            run(f'{menu} add {props.format(i=i)} comment="mv-probe {i}"')
    push_probe(kind, dropping)
    for menu, _ in menus:
        check(value(f'[:len [{menu} find where comment="mv-probe 1"]]') == '0', f'{kind}: the row went while the block ran ({menu})')
    check(sent('mv-probe 0') and sent('mv-probe 2') and not sent('mv-probe 1'), f'{kind}: the other rows were sent without it')
    push_probe(kind, unreadable)
    check(value('$mvProbe') == 'unset', f'{kind}: a row that is there and cannot be read stops the block, and nothing is sent')
    for menu, _ in menus:
        run(f'{menu} remove [find where comment~"^mv-probe "]')

def loaded_at():
    push_probe('address-list-count', lambda src: src)
    reply = run(':foreach r in=([:deserialize from=json value=$mvProbe]->"records") do={ :if ((($r->"list") = "mv-bl-et") && (($r->"family") = "ip")) do={ :put ("loadedAt " . [:tostr ($r->"loadedAt")]) } }')
    got = [l for l in reply.split('\n') if l.startswith('loadedAt ')]
    return got[-1][len('loadedAt '):].strip() if got else ''
point_et_at(on + '.txt')
earlier = loaded_at()
run(':delay 2s')
run('/system script run mv-bl-et')
later = loaded_at()
check(earlier != '' and later != '' and later != earlier, f'an unchanged refresh moves loadedAt: {earlier!r} then {later!r}')
point_et_at('no-such-file.txt')
run('/system script run mv-bl-et')
check(loaded_at() == later, 'a failed fetch leaves loadedAt alone')
run('/system script remove [find name=mv-probe-push]')
for cmd in undo_all:
    run(cmd, quiet=True)
check(value('[:len [/ip firewall address-list find where list~"^mv-"]]') == '0', 'the undo leaves no entry behind')

out()
out('RESULT: ' + ('PASS' if not failures else 'FAIL -- ' + '; '.join(failures)))
sys.exit(1 if failures else 0)
PY
