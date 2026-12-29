# Configuration

## Precedence

`defaults < YAML file < environment variables < CLI flags` — each layer
overrides the one before it. The list of monitored devices only comes
from the YAML file (see below for why).

## Files you mount into the container

MikroView runs as **uid `1000`, gid `1000`** inside the container. On an
ordinary Linux host 1000 is the first account created, so it is probably
you: a file you own is readable by MikroView as it stands and there is
nothing to do.

Where a file belongs to some other account, MikroView cannot read it and
refuses to start with `permission denied`. Don't loosen the mode — hand
the file over instead:

```sh
sudo chown 1000:1000 the-file
chmod 600 the-file
```

That is the rule for **every** file you mount in: `config.yaml`, the
[Postgres DSN file](#postgres-optional),
[`history.keyFile`](#on-disk-event-history-on-by-default),
your own [TLS `certFile`/`keyFile`](#tls), and the
[secret files](#secrets-in-files) below. A file only MikroView
reads (the DSN, the history key, a TLS private key, a password) should
stay `600`; a certificate is not a secret and `644` is fine.

A whole *directory* you bind-mount — the data directory — is the same
idea with `-R`: `sudo chown -R 1000:1000 ./data`, described in
[docs/install.md](install.md#persistent-data)'s "Persistent data"
section.

1000 is not a number MikroView invented for itself: it is the uid in the
image's `USER` line, which `docker inspect` will show you. If you start
the container with `--user`, or your host remaps uids, chown to whatever
uid it is actually running as instead.

### Secrets in files

Give MikroView these secrets as files, not as values. A value in
`config.yaml` or in an environment variable is also in every backup,
process listing and support bundle that copies them.

| Secret | Setting | Environment variable |
|---|---|---|
| Mail server password | `notify.smtp.passwordFile` | `MIKROVIEW_NOTIFY_SMTP_PASSWORD_FILE` |
| Pushover application token | `notify.pushover.tokenFile` | `MIKROVIEW_NOTIFY_PUSHOVER_TOKEN_FILE` |
| Webhook headers, one file for each | `notify.webhook.headerFiles` | none, `config.yaml` only |
| Single sign-on client secret | `oidc.clientSecretFile` | `MIKROVIEW_OIDC_CLIENT_SECRET_FILE` |

Each setting holds the path of the file as the container sees it. To make
one, in the folder that holds `docker-compose.yml`:

```sh
(umask 077; cat > mikroview/smtp-password)   # paste the secret, press Enter, then Ctrl-D
sudo chown 1000:1000 mikroview/smtp-password
```

```yaml
notify:
  smtp:
    host: "smtp.example.com"
    passwordFile: /etc/mikroview/smtp-password
```

- **The file's content is the secret.** One line break at the end is
  dropped; everything else counts, spaces included. A header's file holds
  the whole value, such as `Bearer abc123`, on one line.
- **The file must be private.** MikroView does not start if the file is
  missing, empty, larger than 64 KiB, not a regular file, not readable by
  MikroView, or open to every account on the machine
  ([CFG-0111](#cfg-0111)). Mode `0600` and mode `0440` with the right group
  both work, and so does a link to such a file. Commands that run once and
  need none of these secrets do not open the files: `-healthcheck`, `-backup`,
  `-restore`, `-migrate-data` and the account recovery commands.
- **Give each secret once.** A value and a file for the same secret stop the
  start ([CFG-0110](#cfg-0110)), wherever each one is set. An empty value
  counts as not set. A path in the environment replaces one in
  `config.yaml`.
- **The secret is taken at start only.** Restart MikroView after you change one.
- **A plain value still works**, and MikroView says so in the log at every
  start ([CFG-0112](#cfg-0112)).

**Kubernetes** mounts secrets with mode `0644` by default, which MikroView
refuses. Set `defaultMode: 0440` on the volume and a matching `fsGroup` on
the pod:

```yaml
spec:
  securityContext:
    fsGroup: 1000
  volumes:
    - name: mikroview-secrets
      secret:
        secretName: mikroview
        defaultMode: 0440
```

**Docker Swarm** also mounts them readable by everyone. Set the mode, and the
uid or gid MikroView runs as:

```yaml
services:
  mikroview:
    secrets:
      - source: smtp-password
        target: smtp-password   # appears as /run/secrets/smtp-password
        uid: "1000"
        gid: "1000"
        mode: 0440
```

Docker Compose without Swarm mounts the file from the host as it is, so the
owner and mode it has on the host are what counts.

## config.yaml

Put the file at `mikroview/config.yaml` and restart: copy
`deploy/config.example.yaml` there and edit it.
[`docker-compose.yml`](../deploy/docker-compose.yml) mounts the whole
`mikroview/` folder read-only at `/etc/mikroview`, and with nothing
naming a config file MikroView reads `/etc/mikroview/config.yaml` from
it — so a bare `docker run` with the folder mounted needs no
`MIKROVIEW_CONFIG`. The file is optional: a fresh install runs on defaults. The one thing
the folder cannot be without is the key at `keys/history.key`
([CFG-0083](#cfg-0083)); MikroView does not start without it. See
[docs/decisions/app-folder.md](decisions/app-folder.md) for the folder
layout and why.

Naming a config file somewhere else — `MIKROVIEW_CONFIG` — is the older,
still-supported way, and wins over the folder. One difference between
them: a path you name and get wrong stops MikroView starting, because a
typo is a mistake rather than a choice, while the folder's own
`config.yaml` simply not being there is not an error at all.

```yaml
listen:
  syslogTls: ":6514"    # RouterOS remote-protocol=tls -- mikroview's only syslog listener
  http: ":8080"
  httpRedirect: ":8081"
  # Only set these if a reverse proxy fronts MikroView -- see
  # "Running behind a reverse proxy" below.
  # trustedProxies: ["private"]
  # clientIpHeader: "X-Forwarded-For"  # this is the default

# Optional. Leave it out and every address may reach the web UI -- see
# "Limiting which addresses can reach the web UI" below.
# ui:
#   allow: ["192.168.1.20", "10.0.0.0/24"]

store:
  retention: 24h
  maxMemory: 120MiB
  settingsStorePath: /var/lib/mikroview/settings.json

devices:
  - id: core-router
    name: "Core Router"
    sourceIp: 192.168.1.1
```

- `store.retention` — how far back `/api/events` and the UI will show,
  as a Go duration string (`24h`, `12h30m`, ...). A ceiling on what a
  query returns, not a promise that history exists — see
  [How events are stored](#how-events-are-stored) for why.
- `store.maxMemory` — the memory budget for MikroView's event buffer, a
  Go duration-string-style size such as `120MiB` or `500MB` rather than
  an event count. Same section as above explains why a count would not
  mean anything portable between deployments.
- `store.settingsStorePath` — where a size set from Settings' own memory
  control is kept. Once somebody moves that slider and applies it, the
  stored figure is the one that applies and `store.maxMemory` above is
  ignored — MikroView says which one it took at startup. Delete the file
  to go back to the config file's figure; there's no separate reset
  control, since moving the slider back is the same act. Optional
  persistence, same contract as `flags.storePath`: left empty, the
  control still works and still resizes the running buffer, the choice
  just doesn't survive a restart.
- `devices` — maps a syslog source IP to a friendly name. Routers
  sending logs from an IP *not* listed here still appear in the UI and
  `/api/devices`, labelled by their raw IP with `configured: false`, so
  you can identify and add them rather than silently losing their events.
  A `name` set here is the one everyone sees, and the app will not let
  anybody change it from the browser: the pencil on a device says the
  name comes from this file and that changing it here is the way to
  change it. A router you have not listed can be renamed in the app, and
  that name is stored on the server, so everyone signed in sees it.

  **Which identity wins, and why.** A device exists because you declared
  it under `devices` here, because an ingest token named it on a push,
  or because you added it from the Entities screen — either way it lands
  in the one list everything in MikroView counts from. What decides
  which device a syslog source address belongs to, strongest evidence
  first: (a) a `devices[].sourceIp` you set above — you said so, so that
  wins outright; (b) failing that, the address the router enrolled from
  — you minted it an ingest token (the setup wizard's **Mint the ingest token**
  step, or **Re-enrol…** on its card) and the token's line arrived from
  that address (#1281; see
  [routeros-setup.md](routeros-setup.md#the-wizards-enrol-rule-and-enrol-line)). There
  is no (c): an address that is neither is refused at the syslog port,
  its lines are not stored, and it is listed as a refused sender beside
  your routers on the Entities screen. A router's own pushed
  `/ip/address` table is still stored and shown, but it no longer counts
  as evidence of which address is the router's — a router is not a
  trustworthy witness to its own identity. One address belongs to one
  device: enrolling a router from an address another device already
  holds, declared or enrolled, is refused and the token stays unspent.
  A NAT'd syslog relay sitting in front of several routers shows one
  address for all of them, so nothing can tell which router sent a
  line; name the relay itself under `devices`. Mint one ingest token per
  router — two tokens for one physical router are two devices as far as
  MikroView is concerned.

### How events are stored

There is no database. Every event MikroView has seen lives in one
fixed-size block of memory (`internal/store/ring.go`) that holds the most
recent events and overwrites the oldest once it fills — `store.maxMemory`
is how big that block is, and `store.retention` is a ceiling applied when
a query runs, not a guarantee that events that old still exist. If the
buffer has already overwritten what a query asks for, you get whatever
is left, not an error — `windowStart` in the response says what the
actual lower bound turned out to be, so you can tell the difference
between "nothing happened" and "it isn't there any more."

**How long the buffer actually covers is set by your own traffic, and it
varies enormously.** MikroTik firewall rules do not log by default — `log`
is `no` unless you explicitly turn it on for a rule — so the rate
MikroView sees is entirely a product of which rules you have logging
enabled for, not of your link speed or how busy your network is. A router
logging only dropped traffic and one logging every accepted connection
can differ by four or more orders of magnitude. There is no default that
serves both, and no table of "typical" rates in this document would mean
anything without knowing which of those you have.

So: measure your own. `GET /api/stats` reports `capacity`, `count` and
`eventsPerSecond` for your own running instance — once `count` reaches
`capacity` the buffer is overwriting, and `capacity / eventsPerSecond` is
roughly how many seconds of history remain. The live view's toolbar shows
this directly (`n% of buffer used`, or `holding last Xm Ys` once full),
so you do not need to query the API by hand to find out.

**A typical retained event costs about 624 bytes**, so the default
`maxMemory: 120MiB` holds roughly 200,000 events. The stored copy of
the raw log line is capped at 2KiB, which is about five times the
longest line a real RouterOS device produces — so the figure above is a
ceiling rather than a typical case that a pathological line can exceed.
A row whose line was cut says so on hover, and in a CSV export. That figure is a budget
for the buffer itself, not what MikroView's process occupies on the host
— expect *resident* memory (what `docker stats` or `top` reports) to run
about 1.47x higher once the Go runtime and process overhead are counted,
so provisioning for the 120MiB default really means having roughly 175MiB
of RAM to spare. That figure is not a round number for a reason: it is
the measured ring-to-resident overhead (see #244), and it is the same
1.47 the CFG-0012 warning uses, so what you read here and what MikroView
prints at startup agree. The whole budget is reserved **immediately at startup**
(`store.New` allocates it all up front), not filled up gradually — a
value too large for the machine fails right away rather than degrading
over hours, which is why MikroView warns above 1GiB (see
[CFG-0012](#cfg-0012)) without silently shrinking it back down: a large
budget on a machine that genuinely has the memory is a legitimate choice,
and the warning only makes sure you're making it with the real cost in
front of you.

**Settings' memory control can override the config file.** Settings'
memory group carries a slider under the hours bar; dragging it
only proposes a figure, and nothing changes until you press apply. Once
you do, MikroView stores that figure and resizes the running buffer
immediately — growing it keeps every event already held, shrinking it
drops the oldest first. From then on, the stored figure is what applies
on every future restart too, and `store.maxMemory` in the config file is
ignored — MikroView names which one it took in the startup log. To go
back to the file's figure, delete the settings document
(`store.settingsStorePath`, `/var/lib/mikroview/settings.json` by
default); there's no separate reset control, since moving the slider
back is the same act. A viewer sees the bar and the figure but isn't
offered the drag.

The same change is available over the API: `PUT /api/settings/store`
(admin-only, audit-logged as `settings.store_max_memory`) takes
`{"maxMemory": <bytes>}` and does exactly what applying the slider does
-- stores the figure and resizes the ring to match. A figure outside the
allowed range is refused with a 400 rather than being clamped to the
nearest end.

**The allowed range.** The low end is a fixed 32MiB. The high end is
worked out once at startup, per host: MikroView takes the smallest of
the cgroup v2 `memory.max`, the cgroup v1 `memory.limit_in_bytes`, and
`/proc/meminfo`'s `MemTotal` (whichever actually bounds this process),
reserves headroom of whichever is larger — 256MiB or a quarter of that
total — and divides what's left by the same 1.47x resident overhead
quoted above, rounding down to a whole MiB. If none of those figures can
be read, the ceiling falls back to 1GiB. Whatever that works out to, the
ceiling is never computed below the figure your instance is already
running on, so a deliberately large budget set in `config.yaml` is never
reported as out of range.

`GET /api/stats` also reports all of this as a `memory` object --
`maxMemory`, `min`, `max`, `hostTotal` and `bytesPerEvent` (the range and
what it's a share of), `resident` (what the process is actually costing
the host right now) and `stored` (whether the figure came from Settings
rather than the config file). All of those are byte counts except
`stored`. Same access tier as the rest of `/api/stats` -- see
[API reference](#api-reference).

### Warm restart: what survives a restart

Everything in the section above lives in memory, so a restart used to
take all of it with it: the hourline went blank, every detector's
rolling window started from nothing, and every device's "first seen"
date silently became today. MikroView now writes a small snapshot of
that derived state every few minutes and puts it back on the next boot.

**On by default.** These are the values in effect if you set nothing:

```yaml
snapshot:
  interval: 5m                       # how often one is written; 30s minimum
  keep: 6                            # generations kept, oldest deleted first
  dir: /var/lib/mikroview/snapshots   # default: beside the data directory
```

- `snapshot.interval` — how often a snapshot is written, as a Go
  duration string. Anything shorter than `30s` is treated as a mistake
  and the 5m default applied (see [CFG-0070](#cfg-0070)): the write
  briefly borrows the same goroutine that evaluates events, so
  snapshotting every second costs more evaluation than the counters it
  saves are worth. One more is written at shutdown, so a planned restart
  loses nothing.
- `snapshot.keep` — how many generations to keep. Older ones are
  deleted after each write. Below 1 the default is applied (see
  [CFG-0071](#cfg-0071)), since keeping none would delete the file just
  written. More than one is kept because the newest file is the one a
  power cut mid-write can truncate; MikroView then falls through to the
  next-newest rather than starting cold.
- `snapshot.dir` — where the files go, as `snapshot-<UTC stamp>.json`,
  mode 0600 in a 0700 directory. Left empty, MikroView puts them beside
  its other state.

**What a snapshot holds:** counts, minute stamps, rule and log-prefix
labels, device ids and names with their first and last seen, and each
detector's per-source window counts keyed by address. **What it never
holds:** event lines, packet payloads, or the rule/NAT/DHCP tables your
routers push. Those stay in memory for the life of the process, which is
the promise SECURITY.md makes and this feature does not change.

**Always sealed under the key (#853, #1202).** Snapshots are sealed under
the same key and cipher as the on-disk event history below — one key, not
two. From v0.7.0 MikroView does not start without a key (see [the state
store](#the-state-store-sealed-under-the-key-853-1202)), so there is no
unencrypted mode and no keyless mode where snapshots are skipped.

**Snapshots are files even on Postgres.** A deployment that has moved
its stores to Postgres still writes snapshots to `snapshot.dir` on the
local disk. This is not an oversight: a snapshot is derived, ephemeral
counters, not custody data. Nothing in it is authoritative, nothing in
it is unrecoverable, and losing the whole directory costs exactly one
cold start — so there is no reason to spend a database round trip on it
every few minutes, and no reason to carry it in a backup.

**It never stops MikroView starting.** If `snapshot.dir` cannot be
created or written — a read-only mount, a wrong owner after a volume
move — MikroView says so once in the startup log and runs without
snapshots. You get the same monitoring, just a cold start after the next
restart.

**Seeing whether it worked.** `GET /api/stats` reports `liveSince` (when
this process started) and, only after a warm restart, `restoredTo` (when
the snapshot it loaded was taken). The UI reads the same pair: for the
hour after a restart the hourline and the docket say
`restored to 13:14 · live since 13:18`, or `counting since 13:18 —
nothing before` if it started cold.

### On-disk event history (on by default)

Everything described so far -- `store.retention`, `store.maxMemory` -- is
the in-memory ring: a fixed block of memory holding the most recent
events, gone on restart or once the ring wraps. `history:` is a
separate feature that writes the same events to one encrypted,
compressed file per day, so a threshold can be loosened against weeks
of real traffic instead of whatever the ring still holds. These are two
different settings answering two different questions: `store.retention`
is how far back a live query into memory can reach; `history.days` is
how many days of files exist on disk at all. Neither setting changes
the other.

**On by default (#1357), and staying off is still a real, supported
choice.** There is no unencrypted mode, so "on" needs a key -- and since
v0.7.0 MikroView needs one to start at all, history on or off, because it
seals its accounts under the same key (see [the state
store](#the-state-store-sealed-under-the-key-853-1202)).
[`install.sh`](../install.sh) generates one for a fresh install. With
Compose, or the bare `docker run` in [docs/install.md](install.md), make
one yourself (below) before the first start:

```yaml
history:
  enabled: true
  keyFile: ""     # empty: MikroView looks for mikroview/keys/history.key
  days: 30
  maxBytes: 1073741824   # 1 GiB
  dir: ""
```

**Three of these five are starting figures, not the last word.**
`history.enabled`, `history.days` and `history.maxBytes` are the values a
fresh instance comes up on; from then on they are editable in Settings,
beside the memory slider, and the figure set there wins on every future
restart — MikroView names which one it took in the startup log. To go
back to the file's figures, delete the settings document
(`store.settingsStorePath`), exactly as for `store.maxMemory` above.
`history.keyFile` and `history.dir` are **not** editable from the app and
never will be: one names a mounted secret and the other a filesystem
path, and neither belongs in the blast radius of a browser session. The
key is made on the host, before MikroView starts (below): the setup
wizard no longer offers to generate one, because MikroView does not start
without one, so the wizard is never reached keyless.

- `history.enabled` — the switch, and the initial position of the one in
  Settings. **On by default (#1357).** `false` in the file stops
  retaining; nothing in the config file ever deletes what was already
  retained. A missing `history:` block reads as `true` now, the same as
  the default -- so if a key is already mounted for some other reason
  (the state store's own key, #853, or one left from an earlier install)
  upgrading also turns the event log on, unless `history.enabled: false`
  is set explicitly. At startup with `enabled: false` MikroView keeps
  the files it finds, writes nothing new, and logs a warning naming the
  directory, and how to turn history back on (`history.enabled: true`
  with the `history.keyFile` they were written under). (A missing or
  unreadable key no longer reaches this point: MikroView refuses to
  start, [CFG-0083](#cfg-0083).) Turning it off
  from the control in Settings keeps the files too (#1354): it stops
  writing and deletes nothing.

  **Deleting retained history is a UI action, admin only, behind your
  password.** While history is off and files are still on disk, the
  admin sees a notice in the banner at the top of the app and a
  **Delete history files** action on the disk card in Settings. Click
  it once to arm it, again to confirm, then enter your password. The
  deletion is recorded in the audit log as `history.delete`. One that
  could not remove everything is recorded too, with what is still on
  disk. The notice stays until the files are deleted or history is turned
  back on. No config setting deletes history.
- `history.keyFile` — path to a master key file that you generate.
  **Required from v0.7.0:** without a usable key MikroView does not
  start ([CFG-0083](#cfg-0083)). It seals the event history, the state
  store and every account store under it. **Put it at
  `mikroview/keys/history.key` and restart** — MikroView finds it there
  with nothing else set:

  ```
  mkdir -p mikroview/keys
  chmod 755 mikroview mikroview/keys
  (umask 077; set -C; head -c 32 /dev/urandom | base64 > mikroview/keys/history.key)
  ```

  The `chmod` lets MikroView's account open the two folders. The last
  line makes the file readable by you alone from the start
  (`umask 077`) and refuses to replace a key that is already there
  (`set -C`). In a container MikroView runs as uid 1000: if yours is another
  (`id -u` says), also run
  `sudo chown 1000:1000 mikroview/keys/history.key`.

  `install.sh` makes a key for you on a fresh install, in a throwaway
  helper container so the key never touches its own command line or
  output, and never replaces one that is already there — see
  [docs/install.md](install.md). Installing with
  Compose, or with install.md's bare `docker run` line, skips that step;
  run the lines above yourself into `mikroview/keys/` first, or
  MikroView will refuse to start.

  Mounted files have to be readable by the user MikroView runs as, or it
  refuses to start with `permission denied` — see
  [Files you mount into the container](#files-you-mount-into-the-container).
  Generating the key as some other account is the usual way to get this
  wrong.

  Naming the path explicitly instead — `MIKROVIEW_HISTORY_KEY_FILE`, or
  `history.keyFile` pointing somewhere else — works and keeps working;
  it wins over the folder. The file must hold at least 32 bytes either
  way. This is a path, never the key itself — there is deliberately no
  environment variable carrying key material.

  **Keep a copy of the key somewhere safe, apart from the data.** Without
  it nothing it sealed can be read: not the event history, and now not
  the accounts either. There is no way to recover a lost key.

  **The key must not live inside the data store.** A key kept among the
  files it protects is decoration: whoever copies the directory copies
  both, and now has everything needed to read it. `mikroview/keys/`
  beside `mikroview/data/` satisfies that — nothing MikroView writes,
  and no backup of `data/` alone, ever carries the key. A copy of the
  *whole* `mikroview/` folder is a copy of the key too: back up `data/`
  on its own when the key must stay behind.

  **There is no unencrypted mode.** No usable key means MikroView does not
  start at all ([CFG-0083](#cfg-0083)). Separately, `history.enabled:
  true` in the config with no `history.keyFile` set is turned back off
  with a warning (see [CFG-0080](#cfg-0080)), and the control in Settings
  refuses the same request with a 409 and a sentence saying to mount a
  key.
- `history.days` — how many days of files to keep, initially. Below 1 the
  30-day default is applied (see [CFG-0081](#cfg-0081)): zero would drop
  the day just written on the very next flush, leaving history "on" and
  holding nothing. Settings sets at most 365; a larger figure here is
  kept as written, with a warning ([CFG-0084](#cfg-0084)), so upgrading
  deletes no history. Lowering it from Settings drops the surplus days
  straight away, not at the next flush.
- `history.maxBytes` — a second cap, applied alongside `days` — whichever
  is hit first drops the oldest day. Below 1 MiB the 1 GiB default is
  applied (see [CFG-0082](#cfg-0082)): below about a megabyte the cap is
  smaller than a single day at any realistic logging rate, so every
  flush would drop all but the day still being written. Also editable
  from Settings.
- `history.dir` — where the daily files live, mode 0600 in a 0700
  directory. Left empty, MikroView puts them beside the data directory.
  Config-file only.

**The setting is not the window.** `history.days` says how many days are
*allowed*; how many are actually on disk is whatever survived the byte
cap, and after a restart or a fresh install it is however many have been
collected so far. Settings states the window actually held — the days,
the oldest date, the bytes — separately from the setting, and
`GET /api/settings/history` reports both. Turning the history on takes
what the event buffer already holds as well as everything after it, so
the first day's file is not empty.

**What encryption buys, and what it doesn't.** Copying the data
directory, or restoring a backup of it, yields nothing readable without
the key file — and the key file lives outside that directory, so
copying one doesn't carry the other. It is not protection against
everything: root on the running host can still read whatever the
MikroView process itself can, because the process holds the key to do
its own reads and writes. The only way to avoid that is not retaining
history at all, which is why staying off is a real, supported choice
rather than a lesser one.

### Router backups over SFTP (issue #394)

Issue #394: a router's own scheduled script (the setup wizard's Back up the router
step prints it) pushes two files a night -- the binary `.backup` that
restores the router whole, and the plain-text `.rsc` export kept for
reading -- into a small SFTP server MikroView runs for exactly this.
**MikroView is the place you turn to when the router is gone**, so the
copies have to be usable with nothing else in hand.

**The switch is in Settings, not here (#1361).** The drop box's on/off
control is Settings → router backups' own "drop box: closed / open on
port N" row, admin-only: opening it re-checks the admin's password and
shows the trust caveat below, closing needs an admin but no password,
since closing is the safe direction. A fresh install starts closed. The
setup wizard's first step, The router, offers the same control (**Open it
now**) when you answer Yes to a nightly backup while the box is closed. Right under it, the **deliver by**
row (#1494) chooses how the wizard's script delivers: SFTP to the drop box or
the HTTPS slice push.

`backup.enabled` and the `MIKROVIEW_BACKUP_ENABLED` environment variable
are retired. An existing `config.yaml` that still carries
`backup.enabled: true` keeps loading: that value seeds the switch's
starting position exactly once, the first time this version runs with
nothing stored in Settings yet, logged when it does, and is never
consulted again after that. Delete the key whenever convenient; leaving
it in place is harmless.

```yaml
backup:
  listen: ":47022"
  vaultDir: ""
```

- `backup.listen` — the drop box's bind address. Defaults to `:47022`,
  a fixed, deliberately unconventional port (not 22 or 2222, which draw
  scanner traffic) — change it only if you need a different port
  mapped through a firewall or a container network. Config-file only:
  the switch above only opens or closes a listener on this address, it
  never changes what the address is.
- `backup.vaultDir` — where encrypted generations live on disk. Left
  empty, MikroView puts them beside the data directory. Config-file
  only, same as `history.dir`.

**The port is always published (#1361).** `install.sh` and
`deploy/docker-compose.yml` both publish `47022/tcp` unconditionally now
-- a container's own port mapping cannot be flipped on and off the way
the switch above can, at any moment, with no restart. While the drop box
is closed nothing is listening on it and a connecting router simply gets
"connection refused"; the setup wizard names the port next to the script
it hands over once the drop box is open.

**Every pair is sealed under the key.** Every pair is encrypted under
`history.keyFile` (above) — the same key as the rest of MikroView's
state. There is no separate key for this feature and no unencrypted
fallback. Since v0.7.0 MikroView does not start without a key
([CFG-0083](#cfg-0083)), so the drop box can never be running without
somewhere safe to keep what a router pushes. The setup wizard prints the
router script once the drop box is open.

**Login is the device, not a new credential.** Username is the router's
device name, password is that device's ingest token — the very token
already minted for pushing rule/NAT/address tables (see "Friendly
names" and the setup wizard). A login can only write into its own
folder, and cannot list, read, delete, rename or overwrite anything —
the vault (`internal/backupvault`) commits a generation only when the
SFTP client's own transfer finishes; an interrupted push commits
nothing and the router's script sees a failure, exactly as with any
other push. A token that is revoked or expires is refused at the next
file, and again before a file is stored, even on a connection already
open.

**What arrives is checked, not merely stored.** The first bytes of a
`.backup` upload are checked against RouterOS's own header: `88 ac a1
b1` (`dont-encrypt=yes`, the restore copy the wizard's script asks for)
or `ef a8 91 xx` (encrypted with the router's own password — accepted,
but the app can never open it without that password). Anything else is
refused and logged, not silently accepted. `.rsc` uploads are read as
text with no such check. A file over 16 MiB is refused the same way,
logged rather than silent.

**Retention: 10 generations a router, oldest dropped first.** A
generation is one script run's pair. The eleventh push does not grow
the history — it retires the oldest and takes its place. There is no
undo.

**When the disk runs low, the history shortens — nothing is refused.**
If free space on the filesystem holding the vault falls below its floor
(2 backups' worth, or 5% of the filesystem, whichever is larger),
MikroView stops growing the history and starts cycling it: each new
arrival replaces the oldest kept generation rather than adding one. So
you may see fewer than ten generations for a router while the disk is
low. Two copies are always kept for every router: the newest one from
before the trouble started, and whatever arrived last — a router's push
is never turned away for want of space, and the newest arrival always
lands. Settings shows a warning while this is on, and the audit log
records `router_backup.low_space` when it starts and
`router_backup.low_space_cleared` when free space recovers and normal
10-generation retention resumes. The fix is the ordinary one: free disk
space, or move the data directory to a larger disk.

**A missed push is said, not guessed.** Once a router has pushed at
least twice, MikroView learns its interval from the arrivals
themselves — not from the scheduler line the wizard printed, which an
operator could change on the router without MikroView knowing. One
missed interval is enough for the router's line in Settings to go
amber with a count of how many pushes have been missed since the last
one arrived. A router with a single push has no interval yet and shows
nothing.

**Reading a backup back is audited.** Downloading either file is
admin-only and session-gated, and every download writes an audit-log
entry with the admin's name — a download is the router's whole
configuration, credentials included. MikroView reads only the header,
for the label above; it never claims a backup restores, and it never
connects to a router to apply one. Restoring is the operator's own act
on the replacement router (`/system backup load`).

**A second lock, if you want one (optional, off by default).** An admin
can set a *vault passphrase* that MikroView itself does not keep. With
one set, the files already stored are re-encrypted so that MikroView
cannot read any of them until an admin types the passphrase, and backups
that arrive afterwards are sealed the same way. Backups keep arriving
while it is locked -- the router pushes on its own schedule, and nobody
is at the keyboard at 3am -- so the only thing the lock stops is reading.

Unlocking lasts for the session that did it: the admin's own other
sign-ins still see a locked vault. The key is dropped when that session
locks the vault or signs out, when anyone signs out everywhere, changes
a password or deletes an account, and fifteen minutes after the unlock
was last *used*. Downloading a backup counts as using it; a settings page
checking whether the vault is open does not, and MikroView drops the key
on time whether or not anything else is happening.

**If you lose the passphrase, you lose those backups.** There is no
recovery, deliberately: a way back in for you is a way back in for
whoever copies the disk, which is the whole point of setting one. It is
off by default; the controls live in Settings' router-backups group, and
the same operations are in the API table below. The passphrase must
be at least 12 characters, and it protects a file an attacker could
carry away and attack at their leisure, so pick accordingly.

**A generation can be kept, taking it out of the ten-generation cycle
above.** An admin marks one with a comment saying why (`before the
7.16 upgrade`) — required, one line, 1 to 120 characters — and it
moves into a pool of its own per router: it stops counting towards the
ten, ordinary retention never evicts it, and the low-space cycling
above never reaches it either. There is no limit on how many a router
keeps. Releasing one puts it back into the cycling ten, in its place
by age, where the oldest may then be dropped as normal — the only way
an admin can free vault space by hand. Kept generations download
through the same route as any other, and are re-sealed along with the
rest whenever the vault passphrase is set, changed or removed. The
comment lives in the vault's sealed index like the rest of the
metadata; it is never logged or written to an audit entry, only that a
generation was kept, released or had its comment changed (see [Audit
log](#audit-log-admin-action-accountability-optional)).

**Only on a network you trust.** RouterOS's SFTP client never verifies
this server's host key (measured on RouterOS 7.23.3) — an attacker on
the path between the router and MikroView could pose as MikroView and
receive the pair and the ingest token in plain sight. Run this push
over a LAN or a VPN you control, never across the open internet. See
[SECURITY.md](../SECURITY.md) for the full caveat. A router that cannot
reach an SFTP port can push its backup over the ordinary HTTPS ingest
channel instead, in slices -- see
[routeros-setup.md](routeros-setup.md) for that alternative. The host key itself is generated on first
start and kept beside the TLS material (`tls.storePath`) — excluded
from `-backup` for the same reason that directory already is (see
["Backing up and restoring"](#backing-up-and-restoring)); a restore
re-presents the CA-trust step ready to paste, and the SFTP host key
regenerates the same way.

`-backup`/`-restore` carry the vault along with everything else — see
["Backing up and restoring"](#backing-up-and-restoring).

### The state store: sealed under the key (#853, #1202)

`history.keyFile` does double duty. Everything above is about the event
*log* specifically, switched on by `history.enabled`. Separately, and
regardless of that switch, the same key file seals everything MikroView
persists to a JSON file: flags, entities, the MAC registry, rule usage,
detector settings, watchlist suggestions and definitions, and the
accounts and the other stores that hold sign-in data (below). "Sealed"
means encrypted and tamper-checked: a file that fails the check, or that
was sealed under a different key, is refused, never read as an empty
store.

**The watchlist match log is sealed too (#1470).** The match log is an
encrypted file, not text: open it only through MikroView, never by hand.
It is a log that grows by one entry at a time rather than one JSON
document, so each entry is sealed on its own and tied to its place in the
file, the way the event history's day files are. An entry moved, dropped from
the middle, copied from another file or opened with the wrong key is
refused, never skipped; an entry cut short by a crash at the end of the file is dropped on the next start, as
for the event history. The default name `matchlog.jsonl` is historical:
the file has not held JSON lines since v0.7.0. A plaintext match log left
by an earlier release is refused like any other plaintext store, and
MikroView will not start until it is moved aside, for example with
`mv /var/lib/mikroview/matchlog.jsonl /var/lib/mikroview/matchlog.jsonl.pre-0.7`.

**A key is required.** From v0.7.0 MikroView does not start without a
usable key. That covers the server, setup-only mode and the five
command-line tools that open the account stores
(`-recover-admin-account`, `-transfer-admin`, `-clear-second-factor`,
`-forget-browsers` and `-generate-recovery-keys`), and nothing is written
before it stops. It stops with [CFG-0083](#cfg-0083), which says how to make one. Before
v0.7.0 a missing key meant most stores stayed in memory and were lost on
restart; that keyless mode is gone, and so is the choice between "no
key" and "key".

**The auth stores are sealed too, on the file backend and on Postgres.**
Four stores hold sign-in data: the accounts (`auth.storePath`), API and
ingest tokens (`auth.tokensStorePath`), recovery-key digests
(`auth.recoveryKeysPath`) and the sign-in history
(`auth.signInsStorePath`). The drop list is sealed too on the file
backend. All of them used to be an exception to the rule (owner decision,
#853 rule 6, 2026-09-05, and the drop list's addendum of 2026-09-18):
they kept persisting as plain JSON with no key. That exception has ended.
The reason it was wrong for the accounts was never the password hashes,
which are safe to disclose. It is the **authenticator-app (TOTP) secret**
each account with that factor holds in the same file. A server has to be
able to read it back to check a code, so it cannot be hashed, and anyone
holding a copy of an unsealed accounts file could make valid codes for
those accounts. (An earlier version of this page said these files held
"only one-way hashes ... nothing that lets anyone in". That was
incomplete: see #1441.) The tokens file holds SHA-256 hashes of the
bearer values, the recovery-key file holds keyed digests, and the
sign-in history holds the record of each sign-in attempt.

On Postgres each of the four lives in its own row, sealed under the same
key with the store's name bound in: a row copied over another store's
row fails to open instead of reading as that store.

**Plaintext files are never sealed in place: the key has to be there
before you upgrade.** An install that ran keyless on an earlier release
has plaintext accounts, tokens, recovery-key digests and a plaintext drop
list. v0.7.0 refuses to start on any of them, whatever the stored schema,
on files and on Postgres rows alike: the message says it was written
without a key before v0.7.0, and to restore a sealed copy or move it
aside and start fresh. The file or row is left exactly as it was and no
setup code is printed. That refusal is deliberate. If MikroView sealed
plaintext it found, anyone who could write to the data folder without the
key could drop in an accounts file of their own with an admin they chose.
Setup-only mode refuses the same way. See [Upgrading](upgrades.md).

**Everything else is as it was under #853.** A document that fails to
decrypt (the wrong key, or one written with no key at all) is refused the
same way a corrupt document is — not silently treated as a fresh install.

**`-backup`/`-restore` still work.** Both run with the key available, so
the backup file itself carries plain, readable JSON either way; `-restore`
writes each store back encrypted under the key of the deployment it
restores into, and refuses, changing nothing, when that has no key.
Neither the key nor the retained event history travels
inside a backup — see the note under `history.keyFile` above.

**Postgres keeps the rest in the clear, and seals the four auth stores.**
A deployment on Postgres keeps whatever protection Postgres itself
provides at rest for the other stores, plus the `sslmode=verify-full`
connection this project already requires (see
[Postgres](#postgres-optional)). The accounts, tokens, recovery-key
digests and sign-in history are the exception: they are sealed under the
key in their rows as well, because the authenticator-app secrets are in
them. A key is therefore required on Postgres too. See
`docs/decisions/event-retention.md`'s addenda for the reasoning.

`GET /api/persistence` (admin-only) reports which of `file`, `postgres` or
`memory` this deployment's state store actually resolved to; Settings'
persistence row shows the same thing in plain words.

### Running behind a reverse proxy

MikroView rate-limits failed logins per source address as well as per
username. Behind a reverse proxy, every request arrives carrying the
*proxy's* address, so without configuration all your users share a
single rate-limit bucket and one attacker's failed attempts lock
everybody out.

`listen.trustedProxies` fixes that by telling MikroView which peers it
may believe a forwarding header from:

```yaml
listen:
  trustedProxies: ["private"] # or ["10.0.0.0/8", "172.20.0.5", ...]
  clientIpHeader: "X-Forwarded-For" # the default; set for proxies that use another
```

- **`trustedProxies`** — bare IPs, CIDRs, or the shorthand `"private"`
  (loopback, RFC1918, CGNAT, link-local and IPv6 ULA — which is where a
  proxy sharing your LAN or a Docker network lands). **Empty by
  default, and empty means forwarding headers are ignored entirely.**
  That default is not an oversight: a header is just text the client
  sent, so honouring one unconditionally would let anyone mint a fresh,
  empty rate-limit bucket for every request simply by varying it, which
  doesn't weaken the limiter so much as delete it. List only proxies you
  actually operate.
- **`clientIpHeader`** — which header to read, honoured only for peers
  matching `trustedProxies`. Defaults to `X-Forwarded-For`, which nginx,
  Caddy, Traefik, HAProxy, Cloudflare and the cloud load balancers all
  set without being asked. Point it at `X-Real-IP`, `CF-Connecting-IP`
  or anything else for a proxy that doesn't; single-value headers work
  unchanged.

The forwarded chain is walked **right to left**, skipping entries that
are themselves trusted proxies, and the first untrusted address wins.
That direction matters: entries are appended hop by hop, so the
rightmost was written by your own proxy while anything further left
could have been forged by the client before the request ever arrived.
If the chain is malformed, or every entry is a trusted proxy, MikroView
falls back to the directly-observed peer address rather than to
something the client chose.

A misconfigured entry here fails startup rather than being skipped —
silently ignoring it would leave you believing forwarded addresses were
being honoured when they weren't.

### Limiting which addresses can reach the web UI

`ui.allow` lists the addresses allowed to open MikroView in a browser.
Anything else gets a plain `403 Forbidden` — not the login page, so
there is nothing there to guess at.

```yaml
ui:
  allow: ["192.168.1.20", "10.0.0.0/24"]
```

- Bare IPs or CIDRs. There is no `"private"` shorthand here, unlike
  `trustedProxies` above: that setting describes where your own proxy
  sits, this one says who may administer MikroView, and "the whole LAN,
  plus CGNAT, plus link-local" is not what anyone means by that.
- **Leave the key out and every address may reach the UI.** That is the
  default, and it is what every deployment had before this setting
  existed, so upgrading changes nothing until you set it.
- A bad entry fails startup rather than being skipped, for the same
  reason as `trustedProxies` — and it matters more here, because a
  skipped entry is either a wall that isn't there or a lockout.

**Behind a reverse proxy, set `listen.trustedProxies` too.** The address
checked is the one MikroView resolved for the request, which is the
proxy's own address unless you have declared that proxy — so without it
the list admits everyone who comes through the proxy, or nobody. See
[Running behind a reverse proxy](#running-behind-a-reverse-proxy).

**Your routers are not affected.** The certificate download (`/ca.crt`),
the two push endpoints (`/api/ingest/routeros`,
`/api/ingest/router-backup`) and the drop-list feed (`/api/droplist.rsc`)
answer from any address, because a router cannot be listed in a file it
never reads, and each of those already has a tighter gate of its own —
a push is accepted only from the address that device enrolled from.
Enrolling a router is unaffected as well: the router enrols by logging a
marker line to the syslog port, not over the web port. The health probe
(`/api/healthz`) also answers from any address, so the container's own
health check — which runs from inside the container, at an address you
would not think to list — keeps passing.

This is not a replacement for signing in, and it does not change CSRF
protection: a cross-site request rides your own browser, at your own —
allowed — address.

Each address turned away is recorded in the audit log once an hour
(action `ui.address_refused`), not once per request: a scanner retrying
would otherwise push every other entry out of the log.

#### This setting is in the file only, and how to get back in

`ui.allow` cannot be edited from inside MikroView, on purpose: the list
governs the screen you would be editing it on, so one slip locks you out
with no way back. It is read once at startup, so a change needs a
restart.

If you have locked yourself out, edit the file on the volume and restart
the container. The image has no shell, so borrow one — this runs a
throwaway `alpine` container with the same volume mounted, edits the
file there, and exits:

```sh
docker run --rm -it -v mikroview-etc:/etc/mikroview alpine vi /etc/mikroview/config.yaml
docker restart mikroview
```

Fix the `allow:` list to include the address you are coming from, or
delete the whole `ui:` block to go back to admitting everyone. If you
are using a bind mount (`./mikroview:/etc/mikroview:ro`) rather than a
named volume, the file is just a file on the host — edit it there and
restart, no helper container needed.

Two things worth checking before you conclude the list is wrong:

- Run `mikroview -validate-config` (see below) — it reports a malformed
  entry with the key name and a corrected example.
- Check which address MikroView actually sees you arriving from. Behind
  a proxy that is the proxy's address unless `listen.trustedProxies`
  names it.

### Checking your config before you deploy

```
mikroview -validate-config
```

In Docker, use `docker run`, **not** `docker exec`. A configuration bad
enough to stop MikroView starting also means there is no running
container to exec into — `docker exec` answers "container is not
running", which looks like a second, unrelated problem:

```
docker run --rm \
  -e MIKROVIEW_CONFIG=/etc/mikroview/config.yaml \
  -v /path/to/config.yaml:/etc/mikroview/config.yaml:ro \
  ghcr.io/tomlawesome/mikroview:latest -validate-config
```

It reports anything wrong and exits `0` if all is well, `1` if it found
problems, and `2` if it couldn't read the config file at all — so you can
use it in a deployment script or CI.

It never touches the network. Nothing is dialled, nothing is written, and
no directories are created, so it's safe to run anywhere.

### What happens when a setting is wrong

MikroView treats two kinds of mistake differently.

**Some settings stop it starting.** These are ones where carrying on
would be unsafe or would mean MikroView isn't doing its job — an
unreadable listen address, a session that never expires, or session
cookies without the `Secure` flag while TLS is on. The error names the
setting so you know what to fix. MikroView then comes up in
[setup-only mode](#setup-only-mode-when-the-config-is-refused): you can
sign in and fix the file in the config editor, and nothing else runs.

**Everything else starts anyway, using a sensible default.** A negative
retention or a zero event limit would mean nothing is kept at all, so
MikroView substitutes the default rather than refusing — losing all your
monitoring over a typo would be worse. But it won't do that quietly: the
substitution appears in the log **and** as a banner across the top of the
web interface, naming the setting and the value actually in use.

That banner is only shown to admins, since the messages name file paths
and hostnames.

**File permissions**: the container runs as a fixed non-root user (uid
1000) — see
[Files you mount into the container](#files-you-mount-into-the-container).
If `config.yaml` isn't readable by that user, the container will fail to
start with a permission error. Don't loosen the mode: the file can hold
secrets, though [they belong in files of their own](#secrets-in-files). Hand it
over instead, as that section says: `sudo chown 1000:1000
mikroview/config.yaml`.

### The header: which version a config was written for

Every config file MikroView writes starts with four comment lines, and so
does `deploy/config.example.yaml`:

```
# MikroView configuration -- keep these four lines; MikroView reads them.
# schema: 9            (which settings this file should have; goes up when keys change)
# written-by: mikroview v0.10.0
# layout: 1            (the order and banners below)
```

- **schema** is the set of settings the file was written for. It goes up
  by one in any release that adds, removes or renames a setting:
  v0.1.0 is 1, v0.2.0 is 2, v0.3.x is 3, v0.4.0 is 4, v0.5.x is 5, v0.6.0
  is 6, v0.6.1 is 7, v0.7.0 to v0.9.0 are 8 and v0.10.0 is 9.
- **written-by** is the MikroView release that wrote the file.
- **layout** is the order the file is in: the header, the settings you
  must set, the optional features, then -- under a large banner --
  everything that only restates a default and only needs uncommenting to
  change.

They are comments, so a file carrying them still loads on every release,
including ones from before the header existed. Keep them: they are how
you (and MikroView) can tell at a glance which settings a file should
have. A file without them is read anyway; the config editor works out
which release it most likely came from by the settings it uses, and
shows you that guess.

### The config editor

**Settings ▸ Engine room ▸ Config** opens your running `config.yaml` in a full-screen
editor, with the same checks `-validate-config` runs shown beside it as
you type, each on its line. It is for admins only, and opening it asks
for your password again. That unlocks it for **15 minutes**; showing the
secrets, downloading, and opening a snapshot all need the unlock, and
after it lapses they ask for the password again.

**MikroView never writes your config file.** What the editor gives you
is a download, named after the release it is for --
`config.v0.6.1.yaml` -- and you put it on the host yourself. Keep your
previous file beside it rather than overwriting it: going back to the
previous release after a bad upgrade means starting that release with
that file.

- **The text is the file as it is on disk now**, comments and all. If it
  has changed since MikroView started, the editor says so: the running
  instance is still on the version it read at start-up until it is
  restarted.
- **Secrets are masked.** The fifteen settings that hold a secret or the
  path to one are listed in one place in the code
  (`internal/config/editor_secrets.go`). The six that hold the secret
  itself -- `reputation.abuseIPDBKey`, `notify.smtp.password`,
  `notify.pushover.token`, `notify.pushover.user`, every
  `notify.webhook.headers` value and `oidc.clientSecret` -- show as
  `<<secret:oidc.clientSecret@1a2b3c4d>>`. Leave a placeholder as it is
  and the download carries the real value; type over it and the download
  carries what you typed. The part after the `@` is different for every
  value, so a placeholder always means the value from the file or snapshot
  it came from, even when you copy it into another text. MikroView keeps
  the values of the last 64 texts you used while you are signed in; a
  placeholder older than that is refused at download, by name. **Show
  secrets** reveals them, within the unlock. The nine that
  hold a *path* to a secret file (`notify.smtp.passwordFile`,
  `notify.pushover.tokenFile`, every `notify.webhook.headerFiles` entry,
  `oidc.clientSecretFile`, `postgres.dsnFile`, `tls.keyFile`,
  `history.keyFile`, `auth.recoveryPepperPath`,
  `auth.recoveryKeysPath`) are not masked: a path is not the secret.
  MikroView never shows the content of those files here, not even with
  **Show secrets**, and never writes it into a download or a snapshot.
- **Sometimes the whole file is hidden.** When MikroView cannot tell for
  certain where the secrets are -- the file does not parse, or holds more
  than one document, for instance -- the editor shows a single
  `<<secret:file@1a2b3c4d>>` in place of the text, and a warning that says
  so. Press **Show secrets** to see the file and fix it. Once you have
  changed it, **Carry forward** hides the secrets one by one again as soon
  as the file reads cleanly.
- **Carry forward** rewrites the text for this release: settings a
  release removed are dropped (each with the reason, as the start-up
  refusal gives it), renamed ones get their new name, every section moves
  into its place in the layout, and the header is written. Your values
  and your comments stay, including a comment that was above a removed
  setting. Every change is listed beside the text, with the line it was
  on. Before it rewrites anything it keeps a snapshot of the text as it
  was.
- **Snapshots**: the last five copies are kept -- ones you take, and the
  one taken before each Carry forward -- with when, by whom, which
  schema and release the text was for, and a note. The newest
  before-Carry-forward snapshot is never the one pushed out by a new one,
  so the copy a rollback needs survives five more. Each can be downloaded
  or loaded back into the editor. They hold whole config files, secrets
  included, so they are only ever kept sealed under the retention key
  (`history.keyFile`), in `config-snapshots.json` beside the accounts
  store, and they travel in `-backup`. With no retention key there are no
  snapshots, and the editor says so; everything else still works.

Opening the editor, downloading, taking a snapshot and deleting one each
write an audit log entry (`config.editor.open`, `config.download`,
`config.snapshot`, `config.snapshot.delete`) -- never with a value in it.

### Setup-only mode: when the config is refused

When start-up refuses the config -- a setting it will not start with, a
setting it no longer knows, or a file that will not parse -- MikroView
no longer just exits. It logs why, then:

```
config refused (3 problems) -- serving the config editor only at https://mikroview.home.lan:8080; nothing else is running until the config is fixed and MikroView restarted
```

and serves only the web UI, sign-in (`/api/auth/*`), `/api/healthz`
(which reports `"mode": "setup-only"`) and the config editor. Nothing is
ingested, no syslog or backup listener starts, nothing runs in the
background, and every other API route answers `503` with
`MikroView is in setup-only mode: fix the config and restart`. After you
sign in the UI goes straight to the editor, with a banner saying why.
A file that does not parse opens hidden as a whole: press **Show secrets**
to see it. Fix the file, put it on the host, and restart.

- **Signing in**: local accounts always work. Single sign-on stays on
  when the `oidc` block itself is fine, and is off only when the problem
  is inside it.
- **Where it listens, and which accounts**: every section of the refused
  file that reads cleanly on its own is used; a section that does not
  falls back to its default. So a problem inside `auth:` means the
  default accounts store, `/var/lib/mikroview/users.json`.
- **It needs the key too.** Setup-only mode opens the sealed accounts, so
  with no usable key it refuses to start with the same
  [CFG-0083](#cfg-0083) as a normal start. If the refused part of the file
  is the `history:` section, where the key is named, it says so and
  points at `MIKROVIEW_HISTORY_KEY_FILE` and the app folder's
  `keys/history.key`, which work without that section.
- **The admin passkey rule is worked out as at a normal start** (from
  `auth.adminPasskey`, else `publicUrl`), with two fail-closed cases. If
  `publicUrl` or the `auth` section cannot be read and any admin already
  holds a passkey, it refuses to start and says to fix the file on disk,
  because the rule could not be told and might otherwise read as
  `optional` and let that admin in without the passkey. And if
  `auth.adminPasskey` is `required` but `publicUrl` is an IP address
  ([CFG-0023](#cfg-0023), which is what sent you here), no passkey can
  ever have been made at that address: when no admin holds one, setup-only
  mode treats the rule as `optional` for this session only, logs that it
  did, and the admin signs in with their password and second factor; when
  an admin does hold one, it refuses, as above.
- **It never seals anything.** A plaintext accounts file left by a release
  without a key is refused here, as at a normal start: restore a sealed
  copy, or move it aside and start fresh. The file is left as it is.
- **When it refuses to start at all**, as a refused config always did:
  the accounts store cannot be opened or holds no account (there would
  be nobody to sign in, and the first-run screen would hand the admin
  account to whoever reached the port first); `ui:` cannot be read or
  `ui.allow` is invalid (who may reach the editor could not be honoured);
  this deployment keeps its accounts in Postgres (only a file accounts
  store is read here); the data directory was written by a newer
  release; or a restore is part-way through. A bad command-line flag
  still stops it too -- that is not something the editor can fix.
- **Nothing is upgraded in this mode.** The data directory is checked,
  never migrated, so starting the previous release on it with the
  previous config still works.
- The container's `-healthcheck` still reports unhealthy while the
  config is refused -- truthfully: MikroView is not monitoring anything.

### Problem codes

Every problem MikroView reports carries a code. The message already
includes the fix and a snippet; this is the same information in one
place, for when you would rather read than re-run.

#### CFG-0001

A listen address is empty. MikroView would have nothing to bind.

```yaml
listen:
  http: ":8080"
```

#### CFG-0002

A listen address is not `host:port`. Use `:port` for every interface, or
`host:port` for one. `httpRedirect` is the exception — `""` disables it,
which is a supported choice rather than a mistake.

```yaml
listen:
  http: ":8080"                # every interface, port 8080
  # http: "192.168.1.10:8080"  # one interface only
  httpRedirect: ""             # "" disables the redirect listener
```

#### CFG-0003

`trustedProxies` has an entry that is not an IP, a CIDR, or the shorthand
`private`. Leaving it empty is fine and means forwarding headers are
ignored entirely.

```yaml
listen:
  trustedProxies: ["192.168.1.5", "10.0.0.0/8"]
  # trustedProxies: ["private"]   # a proxy on your LAN or docker network
```

#### CFG-0004

`ui.allow` has an entry that is not an IP or a CIDR. There is no
`private` shorthand for this key. Leaving the list out entirely is fine
and means every address may reach the web UI. See
[Limiting which addresses can reach the web UI](#limiting-which-addresses-can-reach-the-web-ui).

```yaml
ui:
  # only these may reach the web UI ...
  allow: ["192.168.1.20", "10.0.0.0/24"]
  # ... or leave the list out entirely, which admits every address
  # allow: []
```

#### CFG-0010

`store.retention` is zero or negative, which would keep nothing.
MikroView starts anyway on the default rather than leaving you with no
monitoring, and says so.

```yaml
store:
  retention: 24h
```

#### CFG-0011

`store.maxMemory` is zero, negative, or too small to be a usable memory
budget, which would keep nothing. Same treatment as CFG-0010.

```yaml
store:
  maxMemory: 120MiB
```

#### CFG-0012

`store.maxMemory` is set above 1GiB. Unlike CFG-0010/CFG-0011, this is
only a warning that leaves your configured value alone — a large budget
on a machine that genuinely has the memory to spare is a legitimate
choice, not a mistake to correct. It exists because the whole budget is
reserved immediately at startup (see
[How events are stored](#how-events-are-stored)), so a value that turns
out to be too large fails right away rather than degrading gradually, and
the warning states the real memory cost — including the 1.47x resident
overhead on top of the ring itself — so you have it in front of you
before that happens.

```yaml
store:
  maxMemory: 120MiB  # lower this, or confirm the machine has the larger amount to spare
```

#### CFG-0020

`auth.sessionTTL` is zero or negative, so sessions would never expire — a
credential with no end. Use a positive duration; anything above 1h is cut
down to 1h without a warning (see [Authentication](#authentication)).

```yaml
auth:
  sessionTTL: 1h
```

#### CFG-0021

`auth.secureCookie` is false while `tls.enabled` is true. Session cookies
would go out without the `Secure` flag, so they could be sent over a
plain connection this deployment has otherwise ruled out.

```yaml
# Serving TLS yourself -- the usual case:
tls:
  enabled: true
auth:
  secureCookie: true
```

Only set both to false if a reverse proxy terminates TLS **and**
MikroView's own listener is never reachable from the LAN:

```yaml
tls:
  enabled: false
auth:
  secureCookie: false
```

#### CFG-0022

`auth.adminPasskey` is set to something other than `required` or
`optional`. Leave it unset to let `publicUrl` decide.

```yaml
auth:
  adminPasskey: required   # or optional
```

#### CFG-0023

`auth.adminPasskey` is `required`, but `publicUrl` is not an https
address on a domain name, so no browser could make the passkey every
admin would be held to — the rule would lock the admin out rather than
protect the account. Set `publicUrl`, or make the rule optional.

```yaml
publicUrl: "https://mikroview.example.com:8443"
auth:
  adminPasskey: required   # or optional, while MikroView has no such address
```

#### CFG-0030

A `devices[].sourceIp` is not an IP address. It should be the address the
router sends syslog from.

```yaml
devices:
  - sourceIp: "192.168.1.1"
    name: "edge-router"
    # id is optional -- it defaults to sourceIp. Set it to a stable name
    # if you want one, but see CFG-0032: it is the device's identity for
    # pushed router state and ingest tokens, not just a label.
```

#### CFG-0031

Two devices share a `sourceIp`. One would silently shadow the other:
events land under whichever entry wins and the other never appears, which
looks like a quiet router rather than a config mistake.

```yaml
devices:
  - sourceIp: "192.168.1.1"
    name: "edge-router"
  - sourceIp: "192.168.2.1"   # must differ from every other sourceIp
    name: "branch-router"
```

#### CFG-0032

Two devices share an `id`. A device's `id` is its identity everywhere:
the `deviceId` on its events, the key its pushed router state is stored
under, and the scope of an ingest token. Two routers under one id is two
routers wearing one identity -- either can then supply host names for
the other's traffic.

An entry with no `id` takes its `sourceIp` as its id, so a collision is
always an explicit one.

```yaml
devices:
  - sourceIp: "192.168.1.1"
    id: "edge-router"
    name: "Edge"
  - sourceIp: "192.168.2.1"
    id: "branch-router"   # must differ from every other id
    name: "Branch"
```

#### CFG-0033

A device's `id` is an IP address that is not its own `sourceIp`. A
router discovered from that address takes it as its own id, so the two
would merge into one identity -- the same collision as CFG-0032 by a
longer route.

```yaml
devices:
  - sourceIp: "192.168.1.1"
    id: "edge-router"     # a name, or this device's own sourceIp
    name: "Edge"
```

#### CFG-0040

`watchlist.matchLogPath` is empty. Unlike every other `storePath` in this
file, the match log has no in-memory-only mode -- durability is the
entire reason it exists -- so an empty value is treated the same as an
unusable one rather than as a deliberate opt-out. The file is sealed
under `history.keyFile`, one encrypted frame per match (#1470); the
default's `.jsonl` name is kept for compatibility, not because it holds
JSON lines.

```yaml
watchlist:
  matchLogPath: /var/lib/mikroview/matchlog.jsonl
```

#### CFG-0041

`watchlist.matchLogCapacity` is zero or negative, which would keep
nothing. Same treatment as CFG-0011. File backend only -- see
[Watchlist](#watchlist-optional).

```yaml
watchlist:
  matchLogCapacity: 200000
```

#### CFG-0042

`watchlist.matchLogRetention` is zero or negative. Postgres backend
only -- see [Watchlist](#watchlist-optional) -- validated regardless of
which backend is active so a config that later adopts Postgres doesn't
discover a bad value for the first time at that point.

```yaml
watchlist:
  matchLogRetention: 168h  # 7 days
```

#### CFG-0050

`notify.webhook.url` is a plain `http://` URL and
`notify.webhook.headers` or `notify.webhook.headerFiles` is set, so
whatever credential those headers carry -- and every flag's contents with it -- crosses the network in
cleartext. See [Notifications](#notifications-optional).

MikroView sends anyway: the receiver may well be on a network you
control end to end, and refusing would be MikroView deciding that for
you.

```yaml
notify:
  webhook:
    url: "https://ntfy.example.com/mikroview"
```

#### CFG-0051

`notify.webhook.url` is a plain `http://` URL. No credential is at risk
(no headers are set), but every flag's contents -- source addresses,
rule labels, detector detail -- still cross the network in cleartext.
Same "sends anyway" reasoning as CFG-0050 above.

```yaml
notify:
  webhook:
    url: "https://ntfy.example.com/mikroview"
```

#### CFG-0060

`oidc.issuerUrl` is set but `oidc.publicBaseUrl` is not, so MikroView
cannot build the redirect URI the provider has to send users back to.
See [Single sign-on](#single-sign-on-oidcsso).

SSO login is unavailable; local login is unaffected. That is deliberate
-- an optional integration being half-configured should not take a
working deployment down -- but `-validate-config` still exits non-zero,
so a pipeline is told.

```yaml
oidc:
  issuerUrl: "https://id.example.com"
  publicBaseUrl: "https://mikroview.example.com"
```

#### CFG-0061

`oidc.issuerUrl` is set but `oidc.clientId` is empty, or there is no client
secret: neither `oidc.clientSecretFile` nor `oidc.clientSecret` is set.
Same outcome as CFG-0060: SSO off, local login unaffected.

Remove `oidc.issuerUrl` if you meant to turn SSO off -- that is the
deliberate way to say so, and it silences this.

```yaml
oidc:
  clientId: "mikroview"
  clientSecretFile: /run/secrets/mikroview-oidc   # holds the secret from your provider
```

#### CFG-0062

`oidc.issuerUrl` names a multi-tenant provider. MikroView only supports
self-hosted identity providers (Authentik, Keycloak, Zitadel) or a
single-tenant Entra issuer URL -- ones where the issuer itself restricts
who can sign in. See [Single sign-on](#single-sign-on-oidcsso) for the
full reasoning; it is a refusal, not a warning you can configure away.

```yaml
oidc:
  # a self-hosted provider, not a multi-tenant one
  issuerUrl: "https://id.example.com"
```

#### CFG-0070

`snapshot.interval` is shorter than the 30s minimum. The 5m default is
applied instead. A snapshot write briefly borrows the goroutine that
evaluates events, so a very short cadence spends the process's time
describing itself rather than watching traffic. See
[Warm restart](#warm-restart-what-survives-a-restart).

```yaml
snapshot:
  interval: 5m   # 30s or longer
```

#### CFG-0071

`snapshot.keep` is below 1, which would delete the snapshot just
written and silently turn warm restart off. The default of 6 is applied.

```yaml
snapshot:
  keep: 6
```

#### CFG-0080

`history.enabled` is on but `history.keyFile` is empty. There is no
unencrypted mode, so nothing would be retained — MikroView turns
retention back off rather than write anything unprotected. See
[On-disk event history](#on-disk-event-history-on-by-default).

```yaml
history:
  enabled: true
  keyFile: /run/secrets/mikroview-history.key   # outside the data directory
```

#### CFG-0081

`history.days` is below 1, which would drop the day just written on the
next flush — history would report itself as on while holding nothing.
The 30-day default is applied instead.

```yaml
history:
  days: 30
```

#### CFG-0082

`history.maxBytes` is below 1 MiB, the minimum. Below about a megabyte
the cap is smaller than a single day at any realistic logging rate, so
every flush would drop all but the day still open. The 1 GiB default is
applied instead.

```yaml
history:
  maxBytes: 1073741824   # 1 GiB
```

#### CFG-0083

No key is mounted (or the one `history.keyFile` names could not be
read). From v0.7.0 MikroView keeps its accounts, API tokens, recovery
keys and sign-in history sealed under this key and has no unencrypted
mode for them, so it does not start — not the server, not setup-only
mode, and not `-recover-admin-account`, `-transfer-admin`,
`-clear-second-factor`, `-forget-browsers` or `-generate-recovery-keys`.
Nothing is written before it stops.

**If the message says the key `is set to … but could not be used`, a key file already exists. Do not make a new one in its place: everything sealed under the old key — accounts, API tokens, recovery keys and retained history — would be lost for good.** Make the existing file readable by the account MikroView runs as instead (uid 1000 in the container: `sudo chown 1000:1000 mikroview/keys/history.key && chmod 600 mikroview/keys/history.key` on the host, as in [the install guide](install.md#the-key-make-it-once-before-the-first-start)), or point `history.keyFile` or `MIKROVIEW_HISTORY_KEY_FILE` at the right file. A file holding fewer than 32 bytes never sealed anything: delete it, then make a key. Only when no key exists yet, make one once and keep a copy somewhere safe (the command refuses to replace a file that is already there):

```sh
mkdir -p mikroview/keys
chmod 755 mikroview mikroview/keys
(umask 077; set -C; head -c 32 /dev/urandom | base64 > mikroview/keys/history.key)
```

In a container, if your own uid is not 1000 (`id -u` says), also run
`sudo chown 1000:1000 mikroview/keys/history.key`, or MikroView cannot read it.

MikroView finds it there (the app folder's `keys/history.key`, read from
`/etc/mikroview` in the container), or point `history.keyFile` — or
`MIKROVIEW_HISTORY_KEY_FILE` — at a key file kept outside the data
directory:

```yaml
history:
  keyFile: /etc/mikroview/keys/history.key   # outside the data directory
```

Upgrading an install that never had a key? v0.7.0 does not seal the
plaintext accounts and tokens it left: it refuses them, and you restore a
sealed copy or move them aside and start fresh; see
[Upgrading](upgrades.md) and [the state
store](#the-state-store-sealed-under-the-key-853-1202). Keep a copy of
the key somewhere safe, apart from the data: without it nothing sealed
can be read, so a lost key means the accounts are gone.

#### CFG-0084

`history.days` is more than 365, the most the Settings slider can set.
It is kept as written — nothing is clamped and no history is deleted —
and Settings shows the figure in a note beside the slider, which sits at
its right-hand end. Saving the byte cap or the on/off switch from
Settings keeps it; moving the slider sets a new figure of 365 or fewer.
Leave it if you mean to keep that many days, or set 365 or fewer to
manage it from Settings.

```yaml
history:
  days: 365   # the most Settings can set; a larger figure is kept as written
```

#### CFG-0090

`baseline.days` is zero, negative, or greater than `baseline.of`. A line
cannot be seen on more days than the window holds, and a threshold of
zero or less would make every line established the moment it appeared.
See [Baseline line register](#baseline-line-register-issue-1016-optional).
Clamped to the default of 3, or to `baseline.of` if that is smaller.

```yaml
baseline:
  days: 3
  of: 14
```

#### CFG-0091

`baseline.of` is zero, negative, or greater than 32. 32 is the width of
the per-line recurrence bitmap, so a longer window is refused rather
than silently truncated. See [Baseline line
register](#baseline-line-register-issue-1016-optional). Clamped to the
default of 14.

```yaml
baseline:
  days: 3
  of: 14  # at most 32: the per-line recurrence bitmap is 32 bits wide
```

#### CFG-0092

`baseline.hostQuietAfter` is zero or negative, which would draw every
host quiet the instant it was heard from, greying out a working
network. See [Baseline line
register](#baseline-line-register-issue-1016-optional). Clamped to the
default of 24h.

```yaml
baseline:
  hostQuietAfter: 24h
```

#### CFG-0093

`engine.decommissionCleanWindow` is below 1h or above 48h. Too short and
a retired range could be declared quiet before a straggler could
plausibly have spoken -- a router pushes its address table only every
15-30 minutes, so the map would report a clean decommission it never
actually observed. Too long and it stops being a matter of hours, as the
name promises. See [Network segment
decommissioning](#network-segment-decommissioning-issue-460-optional).
Clamped to the default of 6h.

```yaml
engine:
  decommissionCleanWindow: 6h
```

#### CFG-0100

`publicUrl` does not parse as an absolute URL -- a scheme and a host are
both required. Treated as though it were never set: passkeys are
unavailable, the same as if the key were absent. See [Public
URL](#public-url-publicurl-optional-for-passkeys).

```yaml
publicUrl: "https://mikroview.example.com:8443"
```

#### CFG-0101

`publicUrl`'s host is an IP address. WebAuthn refuses outright to bind a
passkey to one -- this is a browser rule, not a MikroView choice.
Passkeys are unavailable; everything else about the deployment is
unaffected. See [Public URL](#public-url-publicurl-optional-for-passkeys).

```yaml
publicUrl: "https://mikroview.example.com:8443"  # a hostname, not an IP address
```

#### CFG-0102

`publicUrl`'s scheme is not `https`, and it is not `http` on
`localhost` either -- `http` elsewhere is the case an operator actually
mistypes, but any other non-https scheme trips this the same way.
Browsers only offer passkeys over https. Passkeys are unavailable;
everything else is unaffected. See [Public
URL](#public-url-publicurl-optional-for-passkeys).

```yaml
publicUrl: "https://mikroview.example.com:8443"  # https, not http
```

#### CFG-0103

`publicUrl` carries a path, query or fragment. Only the origin (scheme,
host, port) matters to WebAuthn, so MikroView strips the rest and keeps
going -- unlike CFG-0100 through CFG-0102, this one does not cost you
passkeys.

```yaml
publicUrl: "https://mikroview.example.com:8443"  # scheme, host and port only
```

#### CFG-0104

`oidc.publicBaseUrl` is set but `publicUrl` is not. The two usually name
the same address, but MikroView never copies one into the other -- see
[Public URL](#public-url-publicurl-optional-for-passkeys) for why --
so this is only a nudge to set it yourself if that is what you meant.

```yaml
publicUrl: "https://mikroview.example.com:8443"  # match oidc.publicBaseUrl, unless they genuinely differ
```

#### CFG-0105

A `networks.home` entry is not a CIDR prefix, or it is a `/0`. MikroView
refuses to start rather than skip it: a skipped entry would leave inside
hosts reading as outside, and a `/0` would make every address inside and
switch off every outside-facing detection. See
[Home networks](#home-networks-optional).

```yaml
networks:
  home:
    - 198.51.100.0/24  # each inside network as a CIDR prefix, never /0
```

#### CFG-0110

The same secret is given twice: as a value and as a file, or two entries name
the same webhook header. MikroView does not start, because it cannot tell which
one you mean. It does not matter whether each is in `config.yaml` or the
environment, and header names are compared without regard to capitals.

Keep the file and remove the other.

```yaml
notify:
  smtp:
    passwordFile: /run/secrets/mikroview-smtp   # and no password:
```

#### CFG-0111

A file named for a secret cannot be used, and MikroView does not start. The
message gives the setting, the path and the reason: the file is missing, empty,
larger than 64 KiB, not a regular file, not readable by MikroView, or open to
every account on the machine. A webhook header's file must also hold one line
only. `-backup`, `-restore`, `-migrate-data`, `-healthcheck` and the account
recovery commands do not open these files, so they still run.

If the reason is the mode, hand the file to MikroView's account and close it to
others: `sudo chown 1000:1000 the-file && chmod 600 the-file`. On Kubernetes and
Docker Swarm the mode is set where the secret is mounted; see
[Secrets in files](#secrets-in-files).

```yaml
oidc:
  clientSecretFile: /run/secrets/mikroview-oidc
```

#### CFG-0112

A secret is given as a plain value. This is advice, not a problem: MikroView
starts and uses it, and `-validate-config` prints it without failing. It is
logged at every start, once for each secret. A plain webhook header is
mentioned only when its name suggests a credential: `Authorization`,
`Proxy-Authorization`, `Cookie`, or any name containing `token`, `secret`,
`password`, `key` or `auth`, in any capitals.

Put the secret in a file, name the file in the setting the message gives, and
remove the plain value. See [Secrets in files](#secrets-in-files).

```yaml
notify:
  webhook:
    headerFiles:
      Authorization: /run/secrets/mikroview-webhook
```

## Logging

MikroView's own server output (not event data -- see `store.retention`
above) is leveled and colorized, one line per entry:

```
18:43:44 INFO  auth        │ 1 account(s) registered -- authentication is active
18:43:45 WARN  flags       │ permission denied opening flags.json -- continuing in-memory-only
18:43:46 ERROR syslog-tls  │ listen tcp :6514: bind: address already in use
```

```yaml
log:
  level: info
```

**On boot**, before the leveled log lines start, MikroView prints its
ASCII wordmark once (plain text, not a log line -- always shown,
regardless of `level` or whether stdout is a terminal), followed by a
`version` line identifying which build is running -- the short commit
SHA it was built from (GitLab's `build:image` job, see
[docs/release-signing.md](release-signing.md)), the
practical stand-in for a registry digest since a binary can't know its
own digest at build time. If the persisted version marker
(`/var/lib/mikroview/version`) doesn't match the running build, that
line reads `upgraded from <old> to <new>` instead -- confirming a
`docker compose pull`/image update actually took effect, versus a
routine restart on the same build. This boot sequence doesn't apply to
the CLI recovery commands (`-healthcheck`, `-transfer-admin`, etc.) --
only the real server-start path.

- **`level`** — one of `debug`/`info`/`warn`/`error` (case-insensitive).
  Defaults to `info`. Anything unrecognized (a typo, an empty value)
  falls back to `info` silently, the same way every other malformed
  value in this app degrades rather than failing startup over a log
  setting.
- **Color** follows the [NO_COLOR](https://no-color.org) convention and
  auto-disables when stdout isn't a terminal -- piping to a file,
  `docker logs | grep`, or a log collector all see plain text, not raw
  ANSI escapes.
- The component column (`auth`, `tls`, `flags`, `syslog-tls`, `http`,
  ...) identifies which part of MikroView logged the line -- the same
  names used throughout this doc and SECURITY.md for the pieces they
  refer to.
- This does **not** apply to the CLI recovery commands' own output
  (`-transfer-admin`'s account list, `-recover-admin-account`'s password prompts and
  success message, etc.) -- those print directly to stdout/stderr for
  scripting/piping, not through this leveled path.

## GeoIP country flags (optional)

MikroView shows a country flag next to public source and destination
addresses, and -- with an IPinfo token -- the network that owns an
address ("AS13335 Cloudflare") in the IP popover, the host dossier and
the flag's tooltip. **Flags work with no setup.** Nothing ships in the
image: your instance downloads the data itself and keeps it at
`cachePath`.

```yaml
geoip:
  cachePath: /var/lib/mikroview/geoip
```

`cachePath` is a directory. MikroView writes one `.mmdb` file per source
there, plus a small `state.json` recording when each was fetched, all
`0600` in a `0700` directory. Empty keeps the databases in memory only,
so every start downloads them again. The cache is someone else's
public data, not MikroView's own state, so it is left out of backups and
of `-migrate-data` -- the next refresh fetches it back. Override with
`MIKROVIEW_GEOIP_CACHE_PATH`.

Three sources, used in a fixed order -- there is no picker:

| Source | Needs | Gives | Refresh |
|---|---|---|---|
| **IPinfo Lite** | a free [IPinfo](https://ipinfo.io/lite) token | country and network owner | daily |
| **MaxMind GeoLite2-Country** | a free [MaxMind](https://www.maxmind.com/en/geolite2/signup) account ID and licence key | country | daily |
| **DB-IP IP-to-Country Lite** | nothing | country | monthly |

IPinfo beats MaxMind, which beats DB-IP. DB-IP is what you get out of
the box. Enter a key and MikroView fetches that source straight away and
switches to it once the file has arrived; remove the key and it falls
back at once. Only the source in use answers: an address it has no
entry for gets no flag rather than one borrowed from a lower source.

**Keys are entered in the web UI only**, on the Engine Room's "Country
and network owner" card (admins only), never in `config.yaml` -- one
place to set them, no second source of truth. The card shows "key set"
and a Remove button, never the key again. Keys are stored sealed under
[`history.keyFile`](#on-disk-event-history-on-by-default), the same key
and scheme router backups use, and they travel in `-backup` files in
that sealed form -- so a backup restored onto an instance with a
different `history.keyFile` needs them entered again. **With no
`history.keyFile` mounted, key entry is refused**: MikroView will not
keep an API key in the clear, and DB-IP stays in use. Keys never appear
in logs; IPinfo's token travels in its download URL, so every error
MikroView records for that source has the URL's query string removed.

Every download goes through the same guard as the other feeds (no
connection to a private, loopback or reserved address, redirects
included), is capped at 128 MiB, uses a conditional request where the
provider allows it, and must open as a valid database before it
replaces the one in use. A failed refresh keeps the last good file and
tries again an hour later (a day later if the provider refused the key).
Data older than 45 days keeps being used, with a warning in the log.
DB-IP publishes a new file each month; early in a month, before it is
out, MikroView keeps last month's and checks again daily.

If no source has loaded yet -- the first minute after a fresh start, or
a host with no internet access -- flags are simply blank, never an
error. `GET /api/healthz` says so: `geoip` is whether flags are
available, `geoSource` which source is in use (`dbip`, `ipinfo`,
`maxmind`, or `null`).

Credits, because each source asks for one: IPinfo and MaxMind are
credited in About. DB-IP asks for a link on the page that shows its
results, so while DB-IP is the source in use a small "IP Geolocation by
DB-IP" link sits at the foot of the stream; it goes once IPinfo or
MaxMind is set up.

Earlier releases used `geoip.dbPath` instead: a MaxMind file you
downloaded and mounted yourself. That key, its `-geoip-db` flag,
`MIKROVIEW_GEOIP_DB_PATH` and the app folder's `GeoLite2-Country.mmdb`
are gone -- a config that still sets `dbPath` refuses to start and says
so. Enter the MaxMind account ID and licence key on the card instead.

**Settings ▸ country and network owner** (admins only) shows which source
the flags come from right now, and one row per source: DB-IP Lite needs no
key; IPinfo Lite takes a token; MaxMind GeoLite2 takes your account ID and
licence key. Each row shows when its data was last fetched, when it will
be fetched next, and the last download error, if any. A key is entered
once: afterwards the row reads "key set", who set it and when, and offers
remove (click twice to confirm). The key itself is never shown again.
Setting a key switches the source — IPinfo, then MaxMind, then DB-IP — and
removing one falls back to the next. IPinfo also knows who runs each
network, shown as "Network · AS13335 Cloudflare, Inc." in the address
popover, the host dossier and a flag's tooltip.

## IP reputation lookup (optional)

Clicking the "investigate" affordance next to a public source/destination
IP queries a threat-intel source and shows the result in a popover (open
ports, hostnames, known CVEs, abuse score). This proxies through the
backend so no key ever reaches the browser, and caches each IP briefly
to conserve free-tier quota.

It shows up next to a public IP in the live view, and (issue #213) on a
flag card next to any flag whose target is a real IP — a fresh check,
independent of the reputation snapshot frozen at the moment the flag
first raised (see [Behavioral flags](#behavioral-flags-optional-on-by-default)).
Raw events aren't persisted, so an old or cleared flag often has nothing
left in the live view to click into; this is the way to check what an IP
looks like now without leaving the Flags page.

- **Shodan InternetDB** — free, keyless, always used, no configuration
  needed.
- **AbuseIPDB** — optional, needs an API key (free tier: 1000 lookups/
  day). Set `reputation.abuseIPDBKey` in `config.yaml` or the
  `MIKROVIEW_ABUSEIPDB_KEY` env var. Adds abuse score, report count,
  country, and ISP to the result.

  GreyNoise was evaluated as a second live source (issue #113 Part A)
  and removed again: its Community API's free tier is 50 lookups/*week*,
  shared with the GreyNoise Visualizer web UI, not a usable quota for a
  live monitoring tool — no code from that integration remains.

Every behavioral flag's confidence floor is also informed by whichever
sources are configured (see "Behavioral flags" below) — an abuse score
or a Tor-exit/hosting-provider classification against the flag's source
IP raises (never lowers) that flag's confidence, the same way local
blocklist matches do (see "Local IP/CIDR blocklist matching" below).

Unconfigured, the feature still works with Shodan-only results; private/
loopback/link-local addresses are rejected server-side regardless of
configuration.

## Local IP/CIDR blocklist matching (optional, on by default)

Independent of the live reputation lookups above (which run on demand,
against public IPs a human clicks "investigate" on), MikroView also
maintains a small local cache of known-malicious CIDR ranges from a
vetted menu of free threat-intel feeds, and checks every ingested
event's source IP against it — raising a `known_bad_ip` flag directly on
a match, regardless of any behavioral threshold. It isn't listed under
`flags.detectors` above (see "Per-detector toggles"): there's no
threshold to tune and no scope narrower than "does this exact IP fall in
a range on the list," so it has no matching entry there, the same
precedent `new_device` already set. It *is* a definition the engine
evaluates like any other, with its own confidence as a tunable
parameter; it simply has no entry on the watchers station yet.

```yaml
blocklist:
  sources:
    - spamhaus_drop
    - emerging_threats_compromised
```

- **`sources`** — which feeds from the vetted menu to enable. This is
  deliberately *not* an arbitrary URL field: both the trust story (an
  operator ticking "Spamhaus DROP" is trusting MikroView's own vetting
  of that source, not whatever URL they happen to type) and the
  performance ceiling (every enabled list is consulted on the hot
  per-event ingest path — see below) depend on the menu staying small,
  fixed, and enumerable. An unrecognized entry is logged and skipped at
  startup, not fatal. Set to an empty list (`sources: []`) to disable
  local blocklist matching entirely.

  The menu today:
  - **`spamhaus_drop`** (on by default) —
    [Spamhaus's DROP list](https://www.spamhaus.org/drop/):
    small (documented at roughly 1-2k CIDR ranges combined), free, no
    registration, and deliberately conservative — Spamhaus only lists
    netblocks they're confident are entirely malicious-controlled
    (hijacked/stolen allocations, bulletproof hosting), which fits
    "safe to flag on sight, no behavioral corroboration needed" far
    better than a larger, noisier aggregated list would.
  - **`emerging_threats_compromised`** (on by default alongside
    Spamhaus DROP, owner decision 2026-09-25, #1359) — [Emerging
    Threats' compromised-IPs
    list](https://rules.emergingthreats.net/blockrules/compromised-ips.txt):
    also free and requiring no registration, but a much larger,
    faster-changing list of individual compromised hosts rather than
    curated netblocks. Licence checked 2026-09-26 against the ET Open
    ruleset distribution (the same one this file is served from):
    `rules/LICENSE` in
    [the tarball](https://rules.emergingthreats.net/open/suricata-5.0.0/emerging.rules.tar.gz)
    places `compromised-ips.txt` under a BSD-3-Clause grant ("Rules
    ... are from Emerging Threats and are covered under the BSD
    License ... Redistribution and use in source and binary forms,
    with or without modification, are permitted"), and the [download
    instructions page](https://rules.emergingthreats.net/OPEN_download_instructions.html)
    itself recommends unattended daily fetching ("ET is updated once
    daily on weekdays ... We recommend that you configure your
    updater to download the ruleset once daily") — exactly this
    package's fixed `RefreshInterval`. Nothing in either document
    restricts automated or every-install use.

**Refresh** is a fixed daily cycle, deliberately not configurable — an
explicit decision to avoid over-polling Spamhaus/Emerging Threats' free
infrastructure, not an oversight. The first fetch happens in the
background at startup (never blocking it); if a refresh fails for a
given feed (network issue, upstream outage), that feed keeps serving
whatever it last successfully fetched rather than going blind, and logs
a warning — see the `blocklist` component in server logs.

**Performance.** Matching is a per-feed binary search over that feed's
own sorted, non-overlapping address ranges — O(log n) per feed, never a
linear scan, regardless of list size, since this runs on every single
ingested event. Combined entries across every enabled feed are capped at
100,000 (`internal/blocklist`'s `maxTotalEntries`) — measured, not
estimated: today's real combined feed size (Spamhaus DROP +
Emerging Threats) is ~2.2k entries, and benchmarking this package's
actual lookup and daily-rebuild paths shows neither is remotely close to
a real ceiling until well past 100,000 (rebuild takes ~33ms and ~7.5MB
at that size; per-event lookup cost barely changes even at 5 million
entries). 100,000 is real headroom over current usage, not a number
chosen to avoid a performance cliff that's actually much further out. A
feed that would push the combined total over this cap has its excess
entries truncated (a partially-loaded list still catches most of what
it would have) rather than being rejected outright; a truncation is
logged. Multiple feeds may be enabled simultaneously — each is matched
independently, so enabling more than one only ever adds coverage, never
conflicts.

**Firing behavior.** A match raises `known_bad_ip` directly against the
source IP, with a fixed high confidence (Spamhaus's own curation policy
— only netblocks they're confident are entirely malicious-controlled —
makes this about as strong a signal as this app has). It also raises the
confidence floor (see `RaiseConfidenceFloor`) of any other currently
active, source-IP-keyed flag for that same address (`port_scan`,
`activity_spike`, `critical_port`, `outbound_anomaly`, `internal_recon`,
`low_slow_scan`, `off_hours_activity`) — the same reinforcement role the
live reputation lookups above already play for those flags, just
resolved synchronously (a local lookup needs no network round-trip)
instead of asynchronously.

## Drop list: operator-authored ranges to block (optional, #1223/#1224)

Separate from the fetched feeds above: the drop list is a small store of
ranges an admin has explicitly decided to block, typed in directly or
raised from a flag's drawer, never written automatically. #461's ratified
design shipped in three stages, all now in this release: the store and
its validation (#1223: public IPv4 only, no broader than /24, and never a
range the pushed router state shows as the router's own), the admin API
and the RouterOS feed (#1224), and the Settings group and router setup
card (#1225). Manage it from Settings ▸ Engine room's drop list group:
add and remove entries with who/when/why, one drift line per router,
mint or revoke the pull key, and copy the setup commands below already
filled in.

```yaml
droplist:
  # Where drop list entries are persisted, as a small JSON file. Same
  # optional-persistence contract as audit.storePath: left unset,
  # entries still work, they just don't survive a restart.
  storePath: "/var/lib/mikroview/droplist.json"
```

### How the router fetches it

A router pulls the current drop list itself, on its own schedule, with
its own pull-only key -- MikroView never connects to a router (see
[the observe-never-probe decision](decisions/observe-never-probe.md)). Minting
a key (`POST /api/droplist/key`, or Settings ▸ Engine room's drop list
group) prints four RouterOS commands, already filled in with the real
address and key, to paste into the router's terminal. Both are guarded
by a `find` check, so pasting them a second time -- after rotating the
key, say, which reprints the same block -- updates what is already there
rather than leaving the router with two schedulers and two rules:

```
:if ([:len [/system scheduler find name=mikroview-drop]] = 0) do={ /system scheduler add name=mikroview-drop interval=5m on-event="/tool fetch url=\"https://<mikroview>/api/droplist.rsc\" http-header-field=\"Authorization: Bearer <key>\" check-certificate=yes dst-path=mikroview-drop.rsc; /import file-name=mikroview-drop.rsc" } else={ /system scheduler set [find name=mikroview-drop] interval=5m on-event="/tool fetch url=\"https://<mikroview>/api/droplist.rsc\" http-header-field=\"Authorization: Bearer <key>\" check-certificate=yes dst-path=mikroview-drop.rsc; /import file-name=mikroview-drop.rsc" disabled=no }
:if ([:len [/ip firewall raw find comment="mikroview drop list"]] = 0) do={ :if ([:len [/ip firewall raw find]] = 0) do={ /ip firewall raw add chain=prerouting src-address-list=mikroview-drop action=drop comment="mikroview drop list" } else={ /ip firewall raw add chain=prerouting src-address-list=mikroview-drop action=drop comment="mikroview drop list" place-before=0 } } else={ /ip firewall raw set [find comment="mikroview drop list"] chain=prerouting src-address-list=mikroview-drop action=drop disabled=no }
```

The scheduler is what keeps the router current -- it re-runs the fetch
and import every 5 minutes, so an entry you add or remove reaches the
router on its own, with nothing to re-paste. The firewall rule is what
actually drops the traffic; without it the address list fills but
nothing is blocked. It goes first in the raw table (`place-before=0`),
except on a raw table with no rules yet, where RouterOS refuses that
placement and the rule is simply added (#1413). Two more commands are rendered alongside these, for
undoing either one without retyping: one disables the rule, the other
empties the address list. The fetch uses `check-certificate=yes`, so it
needs the same trust as the wizard's Trust the certificate step, and the
wizard's RouterOS upgrade warnings cover it.

The fetched script never rewrites the live `mikroview-drop` address list
directly. It builds the new generation entirely in a staging list
(`mikroview-drop-next`) first, and only swaps it onto the live list in
its last two lines -- because RouterOS's own `/import` aborts at the
first line that errors and leaves everything after it un-run, so a script
that cleared the live list up front and then hit a bad line partway
through would leave the router with an empty, wide-open drop list until
the next successful fetch. With the staging-list swap, a failed import
leaves the live list exactly as it was.

A fetch failure -- the router unreachable, a network blip, an expired
key -- imports nothing at all, so the last successfully-imported list
stays in force; nothing is ever left half-applied.

The key reads the drop list and nothing else: minting one (`POST
/api/droplist/key`, which asks for your password, #1447) mints a `droplist-pull` bearer token good for exactly
one route, `GET /api/droplist.rsc`, the same structural, separate-mux
guarantee the read-only and ingest tokens carry (see [API
tokens](#api-tokens-read-only)). Minting again **replaces** the existing
key rather than adding a second one -- every router that fetches the drop
list uses the same key, so there is only ever one to rotate. If the old key
cannot be revoked, the request fails and shows no new key: the old one may
still work, so try again, or delete the key.

## Block known-bad addresses on the router (optional, #1360)

The drop list above is ranges you choose. This is the other half: a
page that builds one RouterOS block making the router fetch published
known-bad lists **straight from their sources**, on its own schedule,
and drop what is on them in raw prerouting, before anything else.
MikroView prints the block and never runs it, never connects to the
router, and never serves, copies or keeps a list: the router fetches
each file itself. There is nothing to set in `config.yaml`.

Open it from Settings ▸ drop list ▸ **Block known-bad addresses…**, or,
on first run, from the wizard's **Where setup stands** (an optional
sixth row, offered once). It is admin-only. Pick the lists and their
choices, copy the block, and paste it once into the router's terminal
(WinBox ▸ New Terminal, or ssh). Pasting it again is safe: every add
is guarded, and a re-paste turns back on a rule or schedule that was
switched off.

The block, in order:

1. **The push, re-set** with two more kinds -- `raw-rule` (the drop
   rules and their counters) and `address-list-count` (how many entries
   each list holds) -- and with the blocklists left out of the
   entry-by-entry address-list page, which 15,000 entries would
   overflow. The push script carries a token minted for the page; the
   one it replaces stays valid until you revoke it under Settings ▸
   keys. See [RouterOS setup, 4c-iii](routeros-setup.md#4c-iii-blocklist-rules-and-counts).
2. **Per list**: a loader script and a scheduler entry named
   `mv-bl-<list>`, each list at its own time in the small hours so no
   two fetch together, and raw drop rules commented
   `mikroview blocklist: <list> (from)` (and `(to)` for "both ways"),
   logged with the prefix `D|bl-<list>|` -- a drop, labelled with the
   list.
3. **Run now**, so the lists load at once rather than at their first
   scheduled time.

The loader fetches the file, reads it in 32 KiB pieces, and builds
`mv-bl-<list>-next` before swapping it in -- only when at least one
entry loaded, so a failed fetch or an empty file leaves yesterday's
list standing. It never runs anything a list contains as a command,
and it refuses a line that is not an address or prefix, anything wider
than /8 (IPv6 /16), and anything overlapping private, loopback,
link-local, CGNAT or multicast space: dropped first in raw, such an
entry would cut you off your own router. It fetches
with `check-certificate=yes` against the router's built-in root store.

The lists, with what each source says about using it:

| List | Default | Terms |
|---|---|---|
| Spamhaus DROP (and DROPv6) | on, from them, IPv6 too, daily | free, credit required -- each entry's comment keeps its SBL id and "© The Spamhaus Project"; never fetched more than once an hour |
| Emerging Threats compromised IPs | on, both ways, weekdays (daily before 7.24) | BSD-3-Clause |
| CINS Army | off; from them, every 6 h | free, "use in any way you see fit" |
| blocklist.de strongips | off; from them, every 6 h | **no licence stated** |
| GreenSnow | off; from them, daily | **no licence stated** |
| DShield top 20 | off; from them, daily | **not for business use** (CC BY-NC-SA) |
| Binary Defense banlist | off; from them, daily | **not for business use** |

The two labels are facts on the cards, not warnings MikroView acts on:
it cannot tell whether your router belongs to a business, or whether
"no licence stated" is enough for you. Refresh choices never go below
what a source asks: Spamhaus 6 h, daily or weekly; Emerging Threats
daily, weekdays or weekly; CINS and blocklist.de hourly, 6 h or daily;
the rest 6 h or daily or weekly as their cards offer. Ten more lists
were considered and left out, each with its reason, under the cards.

What the router holds comes back in its own push (every 20 minutes):
"Where it stands" shows each list's count, when it last loaded, how
often its rules fired today, and -- for the two lists MikroView itself
flags from -- how many flags that list raised in the last 24 hours.

**Undo.** Each held list has its own Undo: lines removing its rules,
schedule, script, lists and any fetched file. **Undo everything** in the
foot removes everything the block made, by the `mv-bl-` and
`mikroview blocklist:` names; it never touches the push script or the
drop list's own rule. To stop dropping without removing anything,
disable the rules, IPv4 and IPv6: `/ip firewall raw disable [find comment~"^mikroview blocklist"]; /ipv6 firewall raw disable [find comment~"^mikroview blocklist"]`;
pasting the block again turns them back on.

**RouterOS 7.23 and later only.** Below it the page refuses and shows the
upgrade instead -- older releases refuse the setup block.
The page writes for the version the router's push reported, so the
choices shown (and the block) follow that version.

## Preferences: settings live on the server, per user (#1283)

Every preference a user's browser used to keep in `localStorage` --
saved filter presets, top-talker widgets, accent colour, column widths
and visibility, and the rest -- is now one versioned JSON record per
account on the server, read on sign-in and written on change. Signing
out and signing in as someone else on the same browser shows that
person's own settings, not the last one's, and a user's settings follow
them to any browser they sign into. The record is cleared when the
account itself is deleted; if that write fails or is cut short, the next
start clears it. Each start removes every record whose account no longer
exists, unless there are no accounts at all (a first run, or an accounts
file that was moved aside). So if you swap the accounts file for a
different one that does hold accounts, the records of accounts not in it
are removed, as their API tokens are. See `GET`/`PATCH /api/me/preferences` in the
[API reference](#api-reference); this package never interprets what is
inside a record, so the frontend modules that own each key are the
source of truth for its shape.

`PATCH` merges rather than replaces: only the keys present in the
request body are changed, so two browser tabs saving different keys
around the same time can't clobber one another's. A key is left alone
by leaving it out of the body; it is cleared by sending it with a JSON
`null` value, which is stored as-is (not removed from the record) --
the frontend module that owns that key then falls back to its own
default the same way it does for a key that was never set.

```yaml
prefs:
  # Where preferences are persisted, as a small JSON file. Same
  # optional-persistence contract as droplist.storePath: left unset,
  # preferences still work for the running process, they just don't
  # survive a restart.
  storePath: "/var/lib/mikroview/preferences.json"
```

### Your own background image (#1684)

A signed-in user may keep one background image on their account (a theme pack may show it).
It is not in the preferences record (that keeps its 256 KiB cap). Each
account's image is its own record: a file `<account id>.json` in the
directory `account-backgrounds/` beside `prefs.storePath`, with no key of
its own, or on Postgres a `store_blob` row `account_backgrounds/<account
id>`. It follows that key: unset, or with no `history.keyFile`, the
images are memory-only. Each file is sealed under `history.keyFile`,
bound to its account; the files move onto Postgres one by one with the
rest, and `-backup` and `-restore` carry them as one bundle. Deleting an
account removes its image, and each start removes any image whose
account no longer exists, by the same sweep as the preferences.

The server treats the upload as untrusted: at most 4 MiB, JPEG or PNG by
its first bytes, at most 32 scans in a JPEG, 16 to 2560 pixels a side
read from the header before anything is decoded, one decode at a time
across the server and at most 3 seconds for it. It stores a new baseline
JPEG at quality 85 with transparent areas filled with one fixed near-black colour (#06080e), the same in every theme, so nothing
of the uploaded file (metadata, location tags, trailing data) is kept.
Two uploads are taken in at once; another is told to retry (503), and an
account's second upload while its first is running gets 429.

A damaged image (it does not unseal under the key, or is not a stored
JPEG) is not served and not deleted: the account sees no image until it
uploads again, the file stays where it is for the operator, and the log
says so once per account. `-backup` leaves a damaged image out with a
warning naming the account and still succeeds. If the directory cannot
be listed at start, the server starts anyway without the feature (the
image routes answer 503) and logs one error. The log records only the
account id and the outcome. See `/api/me/background` in the
[API reference](#api-reference).

## Network attribution (optional, on by default)

When you click "investigate" on an IP, MikroView also labels it with the
kind of network it belongs to — a Tor exit, a commercial VPN, cloud or
datacenter space, or a privacy relay (Apple iCloud Private Relay,
Cloudflare WARP). It shows up as a **Network** row in the lookup popover,
alongside the reputation data.

**Attribution itself is display-only** for every category, always. A
network-class match by itself never raises a flag. The reason is
measured, not cautious: the broad datacenter/cloud lists cover more than
one in ten routable IPv4 addresses — Google Public DNS, Akamai edge, and
every Apple Private Relay user included — so treating a datacenter match
as suspicion would fire constantly on ordinary traffic.

**Two categories additionally reinforce an already-raised flag's
confidence: Tor and commercial VPN** — the two high-precision categories,
covering well under 1% of IPv4 combined. This only happens when a source
address in one of those categories is reaching *into* your network (a
LAN destination); a device on your own network reaching *out* to a VPN
or Tor address (Private Relay, WARP, ordinary browsing through a VPN you
run yourself) never contributes anything, in either direction of the
check. A match on its own, with no behavioral detection already
triggered, never creates a flag — the same "absence of evidence is not
evidence, but a mild match by itself is not evidence of anything either"
floor-only contract every other reputation signal in MikroView follows.
Datacenter and privacy-relay matches never affect a score, only the
display. To suppress attribution/reinforcement for a specific address
you trust (your own VPN, a VPS you run), use the existing flag exclusion
or entity-tagging tools — there's no separate allow-list for this.

```yaml
netClass:
  sources:
    - tor
    - apple_private_relay
    - x4b_vpn
```

The default is deliberately the **high-precision lists**, not the broad
ones, so the feature is quiet the day you enable it.

| Source | What it covers | Notes |
|---|---|---|
| `tor` | Tor exit nodes | The Tor Project's own list — tiny, first-party, highest precision |
| `apple_private_relay` | Apple iCloud Private Relay egress ranges | Official `egress-ip-ranges.csv`, fetched from Apple directly. On by default alongside `x4b_vpn` — not a separate opt-in — because `x4b_vpn`'s own upstream data includes these same ranges, so an address that both lists carry is labelled a VPN exit (VPN is checked first) |
| `x4b_vpn` | Commercial VPN exits | [X4BNet](https://github.com/X4BNet/lists_vpn) (MIT); ~0.08% of IPv4, precise |
| `x4b_datacenter` | Cloud / hosting / datacenter | Broad — ~10% of IPv4. Useful as a label, noisy as a signal. Opt-in |
| `aws` | AWS ranges, with region | Official `ip-ranges.json`. Opt-in |
| `gcp` | Google Cloud ranges | Official `cloud.json`. Opt-in |

Set `sources` to an empty list to turn attribution (and the Tor/VPN
confidence reinforcement) off entirely.

**No range data ships in MikroView.** Every list is fetched at runtime,
from the operator's own device, on a fixed daily cycle with a small
random offset per install (so thousands of self-hosted instances don't
refresh in lockstep). A release therefore can never ship stale security
data. Until the first fetch completes, the popover simply shows no
Network row. Azure is deliberately not on the menu: it publishes no
stable range URL (the file is date-stamped and deleted within a fortnight),
and its space is already covered by `x4b_datacenter`.

Refresh cadence is not configurable, for the same over-polling reason as
the blocklist.

## Home networks (optional)

MikroView decides whether an address is inside or outside from the
address alone: private (RFC 1918, IPv6 ULA), loopback, link-local and
unspecified addresses are inside, everything else is outside. That is
wrong for an inside network that is not private -- a routed public block
on your LAN, an IPv6 global prefix. List those under `networks.home`,
the way an IDS's `HOME_NET` works:

```yaml
networks:
  home:
    - 198.51.100.0/24
    - 2001:db8:1::/48
```

An address in a listed prefix is inside everywhere MikroView classifies:
the internal/external event filters, the detections that look at
internal or external addresses, the WAN chosen for each router, and which
addresses are geolocated or sent to reputation lookups (home addresses
are not). The list only ever adds inside networks: it cannot make a
private address outside, and it never widens which addresses MikroView
itself connects to. Each entry must be a CIDR prefix; a `/0` is refused
([CFG-0105](#cfg-0105)). Empty, the default, changes nothing. Read at
start-up; restart after changing it. The browser applies the same list,
IPv4 and IPv6 entries alike.

Settings ▸ inside and outside shows the list, each network beside the
router interfaces that carry it, as far as the routers have pushed their
addresses. Routers push IPv4 addresses only, so an IPv6 entry always
reads "no router reports it"; it still counts as inside. The list is not
editable there: change it in `config.yaml`.

## MAC vendor lookups (optional, on by default)

Every event from a LAN host carries that host's hardware address, and the
first three octets of one are an *OUI* -- a block IEEE assigned to a
named organisation. Looking it up turns `dc:a6:32:...` into "Raspberry Pi
Trading Ltd", which is usually the single most useful thing you can learn
about a host you don't recognise. It backs the [device dossier](#device-dossier-issue-410).

```yaml
oui:
  enabled: true
  cachePath: /var/lib/mikroview/oui-registry.json
```

**No vendor data ships in MikroView.** Your instance fetches IEEE's MA-L
registry itself, once a day, and caches the parsed result at `cachePath`
so vendor names are there the moment it restarts rather than a minute
later. The daily poll is conditional (`If-None-Match`), so an unchanged
registry costs a few hundred bytes instead of the file's ~4 MB.

On the licensing, because it is the reason for that arrangement: IEEE
publishes the MA-L listing for direct download, free, without
registration, and with no licence or usage conditions attached -- so
fetching it and looking addresses up in it is plainly fine. What nobody
is granted is permission to *redistribute* it, so shipping a copy inside
MikroView would be passing on someone else's data without the right to.
Your own copy, fetched from IEEE, avoids that question entirely and has
the side benefit of being current rather than as old as your release.

Until the first fetch completes, a dossier says vendor data is not
available yet -- it never guesses, and it never presents "we haven't
downloaded the registry" as "this device has no vendor". A registry
older than 30 days keeps being used and is *labelled* stale rather than
quietly trusted; a fetch that fails leaves the previous data in place.

Three answers are deliberately not vendor names:

- **Locally administered addresses.** The second-lowest bit of the first
  octet says "this address was made up locally". No vendor ever
  registered it, so there is nothing to look up -- and that is the
  finding, not a failure: it means a virtual machine, a container, or a
  phone randomising its Wi-Fi address. `02:42:...` is Docker,
  `52:54:00:...` is KVM/QEMU.
- **Sub-delegated blocks.** A few hundred OUIs are held by IEEE itself,
  because they are carved into smaller MA-M/MA-S assignments listed in
  files MikroView does not fetch. Reporting those devices as made by
  "IEEE Registration Authority" would be nonsense, so they are reported
  as sub-delegated with the vendor unknown.
- **Private listings.** Some assignees pay to have their name withheld.
  The block is registered; IEEE just won't say to whom.

Set `enabled: false` to switch the feed off entirely -- no fetch, no
refresh goroutine, and dossiers report vendor lookups as unavailable.
There is deliberately no source setting: IEEE is the only publisher of
this registry, and the two feeds above take a vetted menu rather than an
arbitrary URL for the same reason. Refresh cadence is not configurable
either, for the same over-polling reason as the blocklist.

## Port lookup

Clicking the "i" affordance next to a source/destination port shows what
that port is commonly used for (`frontend/src/lib/commonPorts.ts`) --
standard/well-known services, common databases, common self-hosted apps,
remote access, VPN, messaging, and a few ports historically associated
with malware/backdoors. Unlike the IP lookup above, this is pure local
static data with no network call: only shown for ports with a known
entry, and there's no way to configure or disable it.

It's a curated reference, not an exhaustive IANA registry dump -- if a
port you care about is missing, add an entry to `commonPorts.ts`.

**`tools/docker-ports/list-exposed-ports.sh`** is a separate, standalone
companion script (not part of the running app) for self-hosters: run it
directly on a Docker host to list every running container's published
ports, flagging which are bound to a public interface (`0.0.0.0`/`::`)
versus loopback-only (`127.0.0.1`/`::1`) -- useful for cross-referencing
"what does MikroView say this port usually is" against "what's actually
listening on it, on this host."

## Friendly names (optional)

RouterOS auto-generates a rule identifier (e.g. `r13`) in the log line
when a firewall rule has no `comment=` set, and every host only ever
shows up as a raw IP. `config.yaml`'s `ruleNames`/`hostNames` maps let
you give either a friendly display name, shown in place of the raw value
everywhere it appears (live table, CSV export) -- the raw value (rule
label, IP) is always still what filtering, grouping, and the hover
tooltip use, this is display-only.

```yaml
ruleNames:
  r13: "Block known scanners"
hostNames:
  192.168.1.50: "Living room NAS"
```

Both are YAML-only (like `devices`) rather than env-var-configurable --
a map doesn't translate cleanly to an env var without an awkward
numbered-key scheme, the same reasoning `devices` already follows. A
rule or host not listed still displays exactly as it does today (the
raw label/IP), so this is purely additive.

Setting a `comment=` on the rule in RouterOS itself is the more durable
fix for rule names specifically, if you're able to -- `ruleNames` is for
when you can't or don't want to edit RouterOS config directly, or want a
different name in MikroView than the RouterOS comment.

## Entities: UI-managed host/rule/port labels and tags (optional)

`ruleNames`/`hostNames` above are YAML-only: a label survives a restart,
but changing one means editing `config.yaml` and restarting the
container. **Entities** are the same idea (a label attached to a rule
label, host IP, or -- issue #109 -- a port number), plus open-ended
tags, managed live from the UI (**Admin ▸ Entities**, admin-only) with no
restart needed -- the shared foundation two features build on (a
mail-sender allowlist, and this IP/port/rule aliasing UI), so the record
shape is deliberately generic (`type`, `key`, `label`, `tags`) rather
than shaped around either one specifically. `type` is a free-form
string, not a closed set -- `host`, `rule`, and `port` are just the
values MikroView's own display sites (the live table, CSV export,
`internal/naming.Resolver`) know to look up, not a validation allowlist.

```yaml
entities:
  # Where entity records are persisted, as a small JSON file. Same
  # optional-persistence contract as flags.storePath: left unset,
  # entities still work, they just don't survive a restart. If you set
  # this in the container, mount a volume for its parent directory --
  # see deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/entities.json"
```

**One-time migration**: the very first time MikroView boots against a
given entities store, if `ruleNames`/`hostNames` are non-empty it
imports each entry as an entity (`type: rule`/`type: host`, `key` = the
map key, `label` = the map value) so an existing deployment's aliases
become UI-editable instead of disappearing on upgrade. This is tracked
with a marker persisted alongside the entities themselves, not by
"is the store currently empty" -- so it really is one-time: deleting
every entity later (one at a time, from the UI) does not cause them to
reappear on the next restart. `ruleNames`/`hostNames` stay supported
afterward as a YAML-only fallback for a rule/host with no matching
entity. Ports have no `config.yaml`-level equivalent -- entities are the
only way a port ever gets a friendly name.

Entities are managed via `GET`/`POST`/`DELETE /api/entities`
(admin-gated the same way `POST /api/auth/users` is -- see
[API reference](#api-reference)), **Admin ▸ Entities**, or
the pencil on any address, port or rule token in the live view -- which
is usually where you want it, since it puts the naming at the moment you
recognised what the row was.

That pencil will not offer you a field for a host RouterOS already
names. Router-pushed names win over anything set here, so a label saved
for such a host would be stored and never displayed; instead the editor
says which pushed table supplies the name -- a DHCP lease, a DNS static
entry, a WireGuard peer comment -- and names the router to go and change
it on. Rule and port labels have no router layer at all, so they are
always editable.

The Entities panel is also where you'd go to name something *without*
already knowing its raw IP/rule label/port number: a **Discovered** section
lists hosts, rules, and ports seen in live traffic that don't have a
label yet (mirroring the auto-discovered-device pattern the **Fleet**
view already uses for RouterOS sources), each with a one-click "Name it"
action. Discovered rules come from MikroView's own unbounded-time
per-rule usage record (`GET /api/rules`); discovered hosts/ports are
derived from the events currently loaded in your browser tab, so that
list is only as complete as what's been seen there so far -- the entity
itself, once named, is fully persisted regardless.

## Coverage-gap declarations (issue #630/#392, optional)

A "coverage gap" is a boundary-direction pair -- e.g. traffic from
`ether1` to `bridge1` -- that no detector or expectation has anything to
say about, because nothing pushed or configured actually watches it.
Silence there is ambiguous on its own: it might mean "nothing is
happening," or it might mean "nobody ever pointed a detector at this."
**Coverage-gap declarations** let an admin say, on the record, which of
those it is -- a deliberate note that a given pair is *intentionally*
quiet (a link that legitimately carries nothing worth watching), not an
unexplained hole.

```yaml
coverage:
  # Where declarations are persisted, as a small JSON file. Same
  # optional-persistence contract as entities.storePath: left unset,
  # declarations still work, they just don't survive a restart. If you
  # set this in the container, mount a volume for its parent directory --
  # see deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/coverage.json"
```

Declarations are managed via `GET`/`PUT`/`DELETE
/api/coverage/declarations/{key}` (see [API reference](#api-reference)):
`GET` is open to any signed-in user, same as `GET /api/definitions` --
reading why a gap is explained is a viewer-tier read -- while `PUT` and
`DELETE` are admin-only, since authoring or retracting that explanation
carries the same weight as an entity label or a definition suppression.
`key` is the boundary-direction pair itself, an opaque string this store
does not parse or validate the shape of; `PUT`'s JSON body carries just
`{"reason": "..."}`, capped at 400 characters, with `declaredBy` and
`declaredAt` set server-side from the session and the clock rather than
the request.

## Host presence register (issue #1016, optional)

The map draws the hosts your router's log has actually shown. On its own
that makes a host's presence a property of the last few thousand events:
a host that stops talking scrolls out of the buffer and disappears, with
nothing left to say it was ever there.

The **host presence register** keeps that record. Every event arriving on
an internal interface from a private address registers that host, with
when it was first and last seen and how many events it accounts for. A
host that stops talking is not removed -- it goes quiet, and you can say
which kind of quiet it is:

- **intended** -- quiet on purpose (a machine powered on twice a month, a
  spare printer). Needs a reason, and the reason stays said: it survives
  the host reappearing, the same promise a coverage-gap declaration makes
  about a quiet boundary.
- **dismissed** -- take it off the map. No reason needed. Cleared
  automatically the next time an event from that host arrives, because a
  host that is back is not dismissed.

MikroView learns all of this from the feed alone. It never probes a host
to find out whether it is still there -- see the "observes, never scans"
rule in [observe-never-probe](decisions/observe-never-probe.md).

```yaml
hosts:
  # Where the register is persisted, as a small JSON file. Same
  # optional-persistence contract as coverage.storePath above: left
  # unset, the register still works, it just rebuilds itself from the
  # feed after a restart and your marks are not kept. If you set this in
  # the container, mount a volume for its parent directory -- see
  # deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/hosts.json"
```

The register is bounded at **10,000 hosts**. A source address is
something an attacker can forge one field at a time, so an unbounded
list keyed by it would be a way to grow MikroView's memory from the
outside. At the cap, the host with the oldest last-seen time *that
carries no mark* is dropped -- your own decisions are the one thing here
that cannot be rebuilt from the feed, so they are the last thing to go.

Writes go to disk behind the scenes and at most once a second, never on
the path an event takes through the app: this is updated on every single
ingested event, unlike the coverage declarations above, which are written
straight through because they are rare and interactive.

Hosts are read and marked via `GET /api/hosts` and
`PUT`/`DELETE /api/hosts/{key}/mark` (see [API
reference](#api-reference)). `key` is the interface and address joined
with a pipe, e.g. `bridge-lan|10.0.10.5` -- the same key style as a
coverage declaration. `GET` is open to any signed-in user; the two writes
are user tier and audit-logged, since saying a silence is deliberate
carries the same weight as any other authored explanation.

## Seen filter values (issue #1226, optional)

Every filter on the live view is a picker over something known -- except
two. `Proto` and `Interface` had no list behind them anywhere in the app,
so both were free-text boxes: you typed `tcp`, or your best guess at an
interface name, and hoped.

MikroView now keeps the list itself. Every event that arrives records its
protocol and its in and out interface names, with when each value was
first and last seen, and the filter strip offers those as menus. Nothing
is guessed and nothing is asked of your network: a value is in the menu
only because a log line carrying it arrived.

**Typing still works.** The menus are suggestions, not a closed set -- you
can type a value MikroView has never seen, which is what lets you set a
filter up *before* the traffic you are waiting for appears.

There is one interface list, not one for inbound and one for outbound,
because there is one interface filter: it matches an event whose in *or*
out interface is the value you picked.

```yaml
seen:
  # Where the list is persisted, as a small JSON file. Same
  # optional-persistence contract as hosts.storePath above: left unset,
  # the list still works, it just starts empty after a restart and
  # refills as traffic arrives -- so a protocol or interface that has
  # been quiet since the restart is missing from the menu until it is
  # seen again. Typing an unlisted value is unaffected. If you set this
  # in the container, mount a volume for its parent directory -- see
  # deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/seen-values.json"
```

### How long a value stays in the menu

**A value is kept while it has been seen in the last 90 days, and each
field keeps at most 200 values -- when it is full, the one seen longest
ago is dropped.**

Neither figure is a setting. Both are fixed in MikroView.

Three months is the line because a menu's whole usefulness is that
everything in it is worth picking. Something that has arrived at all this
quarter is traffic you may still want to filter on; something that has
not is a stale entry between you and the one you wanted. The 200 cap is
the safety half: protocol and interface names both arrive inside a log
line, so a misconfigured or hostile feed could otherwise invent new
interface names indefinitely and grow the list without bound.

Ageing-out happens when a new value is recorded, not on a timer. An
instance that stops receiving events stops expiring values, which is the
honest behaviour -- nothing was observed, so nothing changed.

Writes go to disk behind the scenes, never on the path an event takes
through the app, the same way the host presence register above is
written.

The list is read via `GET /api/seen-values` (see [API
reference](#api-reference)), and is carried in `-backup` envelopes with
every other store.

## Device dossier (issue #410)

`GET /api/hosts/{ip}/dossier` answers "what is this thing?" for one
address, by assembling what MikroView already holds rather than by going
and looking. It needs no configuration and is on whenever MikroView is,
though several of its blocks are only as good as what your routers push
(see [RouterOS setup](routeros-setup.md)).

What it puts in front of you:

- **Traffic fingerprint** -- which hosts it reached, which reached it,
  the ports involved with their known names, and the cadence: regular,
  bursty or occasional.
- **MAC, vendor, and the locally-administered bit.** The vendor comes
  from [MAC vendor lookups](#mac-vendor-lookups-optional-on-by-default).
  The bit is called out on its own because it is the most useful single
  line on the card when it is set: no vendor exists, so you are looking
  at a VM, a container, or a device randomising its address, and the
  question changes from "what gadget is this" to "which host made it".
- **Names and where each came from** -- a static DNS entry, a lease
  hostname, a WireGuard peer comment, your own saved label or a config
  alias, said in words rather than as a code.
- **Lease or fixed**, first and last seen, and **which firewall rules
  its traffic matched**, with the rule's own comment when the router has
  pushed its rule table.
- **A suggested identity** with the evidence behind it and a confidence
  in words: weak, fair or strong.

The suggestion comes from a small explicit table -- MQTT plus a clock
check plus a couple of fixed endpoints outside the LAN reads IoT-ish;
SMB with RDP reads Windows-ish; raw printing reads printer, and so on.
It is a table you can read (`internal/dossier/heuristics.go`), every row
says what would rule it out, and no row may claim more than its ceiling.
Evidence drawn from a handful of events over a few minutes lowers the
confidence a step and the card says why.

**Absence is reported, never filled in.** Each block says what it does
not know and why, and the card ends with a list of everything it could
not answer. The sharpest case is lease-versus-fixed: an address is only
called fixed when a router has actually pushed a DHCP table that does
not list it. A router that has never pushed one leaves the answer
unknown, because silence is not evidence. An address nobody has ever
seen answers 200 with an honest empty card, not a 404 -- "never seen" is
an answer, and often the one you needed.

**MikroView never touches the host.** The card may print an `nmap`
command or a browser URL for you to run yourself, built from the ports
something has actually been seen reaching on that host. MikroView does
not run it and connects to nothing on your network: an observer that
starts probing changes character, and starts appearing in other tools'
logs as a scanner.

The endpoint is open to any signed-in user, and is deliberately not
reachable with a read-only API token -- it puts one host's traffic,
peers, ports and hardware address in a single response.

## Baseline line register (issue #1016, optional)

The map draws every **line** the router's log has shown -- a source IP
→ destination IP · port · protocol combination. On its own that's
every conversation drawn the same way, so one genuinely unusual line is
lost among the routes and ports your network talks on every day.

The **baseline line register** tells the two apart by recurrence. A line
seen on `days` distinct days out of the last `of` is **established**: the
map draws it thin, dim and without flow. A line off that pattern is
**off-baseline**: full width, bright, with flow dashes -- the thing worth
your eye. Nothing is hidden either way; established traffic just recedes
so off-baseline traffic stands out. You can also mark a line **expected**
from its card on the map, with a reason: from then on it counts as
established regardless of how often it recurs, the same kind of
permanent statement a coverage-gap declaration or a host's "intended"
mark makes.

MikroView learns all of this from the feed alone -- it never probes a
line to find out whether it still exists; see the "observes, never
scans" rule in [observe-never-probe](decisions/observe-never-probe.md).

```yaml
baseline:
  # Where the register is persisted, as a small JSON file. Unlike every
  # other storePath in this file, leaving this unset is genuinely lossy,
  # not just less convenient: recurrence is counted in *days*, not
  # events, so a register that rebuilds from the feed after a restart
  # sees every line as first seen today, and the map lights up
  # everything as off-baseline for the first `days` days all over again.
  # It still works, but it is the wrong picture -- set a path. If you set
  # this in the container, mount a volume for its parent directory -- see
  # deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/baseline.json"
  # How many distinct days a line must be seen on before it counts as
  # established.
  days: 3
  # The window `days` is counted within, in days. Capped at 32, the width
  # of the per-line recurrence bitmap.
  of: 14
  # How long a host may go silent before the map draws it as quiet.
  # Owner-ratified at 24h (2026-09-07): a host silent for ten minutes
  # means nothing -- a laptop with its lid shut over lunch has not gone
  # away.
  hostQuietAfter: 24h
```

The register is bounded at **50,000 lines**. A line's key is four
attacker-influenced fields (source, destination, port, protocol) rather
than the host register's address alone, so the ceiling matters more, not
less. At the cap, the line with the oldest last-seen time *that carries
no expected mark* is evicted -- your own statement that a line is
expected is the one thing here that cannot be rebuilt from the feed, so
it is the last thing to go.

Off-baseline lines are read via `GET /api/baseline/off` and marked via
`PUT`/`DELETE /api/baseline/{key}/expected` (see [API
reference](#api-reference)). `key` is the four-part line itself, the same
opaque-string style as a host or coverage key. `GET` is open to any
signed-in user, same as `GET /api/hosts`; the two writes are user tier
and audit-logged, since saying a line is expected carries the same
weight as any other authored explanation.

## Network segment decommissioning (issue #460, optional)

Deleting a subnet from the router does not remove it from MikroView's map
the moment the config changes -- it is decommissioned when the traffic
stops, not when the config is deleted. A retiring range enters a
**draining** watch, and the watch only clears after a **clean window** --
measured in hours, not days -- during which nothing at all was seen to or
from the range. Any traffic to or from the range during that window
restarts the clock.

```yaml
engine:
  # Where the decommission watches are persisted: each retiring range,
  # its clean-window clock, and the names the router last knew inside it.
  # Same optional-persistence contract as engine.definitionsStorePath
  # above: left unset, watches still work, they just do not survive a
  # restart. If you set this in the container, mount a volume for its
  # parent directory -- see deploy/docker-compose.yml.
  decommissionStorePath: "/var/lib/mikroview/decommission.json"
  # How long a retired range must stay completely silent before it
  # leaves the map. This is the default offered when a watch is
  # created -- a watch already under way keeps the window it started
  # with, so changing this does not retune a decommission in progress.
  # Must be between 1h and 48h (CFG-0093 warns and clamps outside that
  # range): shorter and a range could be declared quiet before a
  # straggler had a chance to speak, since a router only pushes its
  # address table every 15-30 minutes; longer and it stops being a
  # matter of hours.
  decommissionCleanWindow: 6h
```

## Audit log: admin action accountability (optional)

Every admin-privileged mutation -- creating a user, changing a detector's
enabled/scope settings, upserting or deleting an entity, creating or
revoking an API token, or removing a permanent flag exclusion -- is
recorded to a persisted, admin-only audit log (issue #112), so there's a
record of *who* made each of those changes and *when*. This is
deliberately narrower than a full request/access log: only mutations are
recorded, never reads (viewing a page, listing users) -- matching what
"audit log" conventionally means and what's actually useful for
accountability.

```yaml
audit:
  # Where audit log entries are persisted, as a small JSON file. Same
  # optional-persistence contract as entities.storePath: left unset, the
  # log still works, entries just don't survive a restart. If you set
  # this in the container, mount a volume for its parent directory --
  # see deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/audit.json"
```

Flag actions are logged even though they are not admin-only, which is a
deliberate exception to the "log admin actions" rule above:

- **A verdict** (`POST /api/flags/{id}/verdict`) is logged, carrying the
  verdict itself as the entry's detail, and **undoing one**
  (`DELETE /api/flags/verdict/{id}`) is logged too. An `expected`
  verdict suppresses detection for that (detector, target) pair while
  it stays within the recorded size, and "who decided this stopped being
  flagged" has to stay answerable. The admin-only "clear and never flag
  this again" this replaced was logged for the same reason. A verdict
  given with a note says so -- "checked, with note" -- and **editing a
  note** (`PUT /api/flags/{id}/note`) is logged as its own entry. Neither
  carries the note's text: the flag is the only place the words live, so
  undoing a verdict can discard them without an audit entry being
  deleted or left quoting something that has gone.
- **What that verdict wrote to the watchlist** is logged as though you
  had done it by hand: `definition.create` for an observing entry it
  created, `definition.promote` for the destinations it permitted, and
  `definition.unpermit` (plus `definition.delete`) when the verdict is
  undone. Each names the flag it came from.
- **Clear all** (`POST /api/flags/clear-all`) is logged once per call --
  "cleared N flags", not one entry per flag. It records no judgement and
  no expectation, so a cleared flag raises again on the next matching
  event.

Router-backup custody is logged too, admin-only actions and one
device-attributed exception:

- Downloading a stored generation (`GET
  /api/router-backups/{device}/{generation}/{kind}`) is `router_backup.download`,
  naming the router, generation and which half of the pair -- a
  router's whole configuration, credentials included, is never an
  unaccountable read.
- Keeping a generation (`POST
  /api/router-backups/{device}/{generation}/protect`) is
  `router_backup.protected`; releasing one (`DELETE
  /api/router-backups/{device}/{generation}/protect`) is
  `router_backup.unprotected`; rewriting its comment (`PATCH
  /api/router-backups/{device}/{generation}/protect`) is
  `router_backup.comment_changed`. Each names the router and
  generation; the comment itself is never in the detail -- like a
  flag's note above, it lives only where it was written, in the
  vault's sealed index.
- The optional vault passphrase lock (see [Router backups over
  SFTP](#router-backups-over-sftp-issue-394)) logs each of
  its own changes: `router_backup.locked`, `router_backup.unlocked`,
  `router_backup.unlock_failed` (a wrong passphrase, whether unlocking
  or removing), `router_backup.passphrase_set`,
  `router_backup.passphrase_removed`,
  `router_backup.passphrase_remove_failed` (a removal whose re-seal did
  not finish), and `router_backup.passphrase_changed`.
- The vault running low on disk space logs `router_backup.low_space`,
  and `router_backup.low_space_cleared` when free space recovers. Both
  are attributed to `system` against the vault: no admin asked for
  either, and while the first is in force the history is being cycled
  rather than grown (see [Router backups over
  SFTP](#router-backups-over-sftp-issue-394)). The detail
  carries the free, floor and total byte counts that made the decision.
- A backup arriving over the HTTPS ingest channel (`POST
  /api/ingest/router-backup`) is `ingest.router_backup`; a refused push
  is `ingest.router_backup.refused`; a storage fault on MikroView's own
  side is `ingest.router_backup.failed`. These three are attributed to
  the pushing device (`device:<name>`), or to `system` for a fault that
  was MikroView's own rather than the router's.

- Adding or removing a drop list entry (issue #1223) is `droplist.add` /
  `droplist.remove`, naming the range as its target and carrying the
  entry's reason as detail (plus which flag raised it, when one did).
  Minting or revoking the pull key a router fetches the feed with (#1224)
  is `droplist.key_minted` (detail says "replaced the previous key" when
  minting rotated an existing one rather than creating the first) and
  `droplist.key_revoked`. Settings ▸ Engine room's drop list group (#1225)
  is what actually writes these.

Reviewed from **Investigate ▸ Audit log** (admin-only, matching Entities' own
gate). Backed by `GET /api/audit`, a windowed query over the
persisted log (see [API reference](#api-reference)) -- the same
`since`/`until`/`limit` convention `GET /api/events` already uses, minus
that endpoint's event-specific filters.

## Setup wizard ledger (optional)

The guided setup wizard (**Admin ▸ Run setup…**) shows a ledger of
what stands. Most of what it shows is not stored anywhere: MikroView
never connects to your router, so each step's check is simply an
observation of what arrived here -- a certificate fetch, a syslog
connection, events carrying a decoded log-prefix, a pushed table -- and
those are re-made from arriving traffic every time MikroView starts.

What *is* stored is the other half: decisions rather than observations
-- the steps someone **skipped** or **forced past**, each with who
decided it and when, as older versions of the wizard recorded them (the
current wizard writes only one: the **not now** on its optional
blocklist offer. Its other skips, such as Skip this step on Tag
firewall rules, are not stored). What is stored is what lets the rest of the interface explain
itself -- an empty live view can say which setup step accounts
for the silence instead of just being empty. That explanation is most
wanted right after a restart, which is when an upgrade happens, so it
has to survive one.

```yaml
setup:
  # Where the wizard's skipped/forced-past decisions are persisted, as a
  # small JSON file. Same optional-persistence contract as
  # audit.storePath: left unset, the wizard still works, the decisions
  # just don't survive a restart. If you set this in the container,
  # mount a volume for its parent directory -- see
  # deploy/docker-compose.yml.
  storePath: "/var/lib/mikroview/setup.json"
```

Each decision is also written to the [audit log](#audit-log-admin-action-accountability-optional)
as `setup.step_skipped` or `setup.step_forced`. The two are not
duplicates and neither replaces the other: the audit entry is history
and stays there even after the evidence eventually arrives and the step
turns green, while the ledger holds current state and clears itself the
moment evidence outranks the decision.

## Upgrade notice (issue #1218, optional)

On the first boot after an upgrade (the version stamped into the binary
differs from the one recorded in the data directory's `version` marker
file), MikroView checks which settings this build understands that your
`config.yaml` does not set at all, and logs how many it found:

```
5 new setting(s) are available -- see Settings ▸ Upgrade to review and copy them in
```

**Settings ▸ Upgrade** lists them, one line each: the key, what it
does, what MikroView does while it is left out, and a link to its entry
here (#1587). Tick the ones you want and it builds one block from them --
each setting's own YAML from `deploy/config.example.yaml`, comments and
all, in the file's order -- ready to paste into `config.yaml` at the top
level. The block arrives commented out, so pasting it changes nothing
until you take the `#` off a line. With more than five new settings the
list is grouped, and the settings that only move a file out of
`/var/lib/mikroview` are folded behind **show**. It never rewrites
`config.yaml` itself: the compose file mounts it read-only, and even
writably, reordering an operator's keys and dropping their own comments
was rejected as worse than leaving the file alone (see the issue's
ruling). The list is worked out fresh every time the page is opened, not
just on the boot that logged it, so it stays reachable for as long as
something is genuinely missing.

It has a plain close button, nothing more: closing it puts it away for
this visit and nothing is saved. The owner's ruling was verbatim "Just
have a close button. It's simple." Navigate away from Settings and
back, or restart MikroView, and it shows again for as long as something
is genuinely missing.

The reverse direction -- a key your config sets that this version no
longer understands -- is issue #1207's unknown-key check: it refuses to
start rather than silently ignoring the key, naming what replaced it
when something did. That happens before this notice could ever show it;
MikroView comes up in
[setup-only mode](#setup-only-mode-when-the-config-is-refused) instead,
where the config editor's Carry forward drops or renames those keys for
you.

### New settings at a glance

The one-line descriptions Settings ▸ Upgrade shows. "Left out" is what
MikroView does while the setting is not in `config.yaml`.

<!-- BEGIN upgrade notes: generated from internal/config/upgradenotes.go -->

**Access and sign-in**

| Setting | What it does | Left out |
|---|---|---|
| [`ui`](#limiting-which-addresses-can-reach-the-web-ui) | Limit which addresses may open the web UI. | every address may |
| [`publicUrl`](#public-url-publicurl-optional-for-passkeys) | The address people reach MikroView on. Passkeys need it. | no passkeys |
| [`oidc`](#single-sign-on-oidcsso) | Sign in through your own identity provider (SSO). | local accounts only |
| [`auth`](#authentication) | Session length, the secure cookie and the passkey rule for admins. | 1h sessions, 24h at most |
| [`tls`](#tls) | Use your own certificate instead of the one MikroView makes. | its own certificate |

**Lookups and names**

| Setting | What it does | Left out |
|---|---|---|
| [`geoip`](#geoip-country-flags-optional) | Where the country-flag databases are cached between restarts. | flags on, cached in the data directory |
| [`reputation`](#ip-reputation-lookup-optional) | Add AbuseIPDB's abuse score to the IP lookup. Needs a free key. | Shodan InternetDB only |
| [`blocklist`](#local-ipcidr-blocklist-matching-optional-on-by-default) | Which known-bad address feeds raise a flag on a match. | both feeds on |
| [`netClass`](#network-attribution-optional-on-by-default) | Label an address as Tor, VPN, cloud or privacy relay. | Tor, Private Relay, VPN |
| [`networks`](#home-networks-optional) | Public ranges that are inside your network. | private ranges only |
| [`oui`](#mac-vendor-lookups-optional-on-by-default) | Name a device's maker from its hardware address. | on |
| [`ruleNames`](#friendly-names-optional) | Friendly names in place of rule labels and host addresses. | raw labels and addresses |

**Detection**

| Setting | What it does | Left out |
|---|---|---|
| [`notify`](#notifications-optional) | Send new flags by email, Pushover or webhook. | no alerts sent |
| [`watchlist`](#watchlist-optional) | Where watchlist matches are logged, and how many are kept. | 200,000 matches |
| [`flags`](#behavioral-flags-optional-on-by-default) | Thresholds and time windows for every detector. | shipped thresholds |
| [`engine`](#network-segment-decommissioning-issue-460-optional) | Detector state files, and how long a retired range must stay silent. | 6h silent |
| [`baseline`](#baseline-line-register-issue-1016-optional) | How many days make a line on the map count as established. | 3 days of 14 |

**Keeping and recovery**

| Setting | What it does | Left out |
|---|---|---|
| [`history`](#on-disk-event-history-on-by-default) | How long events are kept on disk, how much, and the key they are sealed with. | on, 30 days, 1 GiB |
| [`backup`](#router-backups-over-sftp-issue-394) | Address and folder of the drop box routers push backups to. | port 47022 |
| [`postgres`](#postgres-optional) | Keep accounts, flags and tokens in Postgres, off this host. One-way. | JSON files on this host |
| [`log`](#logging) | How much the server log says: debug, info, warn or error. | info |
| [`snapshot`](#warm-restart-what-survives-a-restart) | How often the warm-restart snapshot is written, and how many are kept. | every 5m, 6 kept |

**Where files are kept**

| Setting | What it does | Left out |
|---|---|---|
| [`deviceMac`](#new-device-detection-optional-on-by-default) | The register of every device MikroView has seen. | mac-registry.json |
| `deviceRegistry` | Enrolled routers, and devices declared through the API. | device-registry.json |
| [`droplist`](#drop-list-operator-authored-ranges-to-block-optional-12231224) | The ranges you have chosen to block. | droplist.json |
| [`prefs`](#preferences-settings-live-on-the-server-per-user-1283) | Each person's presets, widgets and layout. | preferences.json |
| [`entities`](#entities-ui-managed-hostruleport-labels-and-tags-optional) | Labels and tags set under Admin, Entities. | entities.json |
| [`coverage`](#coverage-gap-declarations-issue-630392-optional) | Boundaries you have declared quiet on purpose. | coverage.json |
| [`hosts`](#host-presence-register-issue-1016-optional) | Every host seen, and your marks on the quiet ones. | hosts.json |
| [`seen`](#seen-filter-values-issue-1226-optional) | Protocols and interfaces seen, for the filter menus. | seen-values.json |
| [`audit`](#audit-log-admin-action-accountability-optional) | The log of who changed what, and when. | audit.json |
| [`setup`](#setup-wizard-ledger-optional) | Which setup steps were skipped or forced past. | setup.json |

<!-- END upgrade notes -->

### The config editor (issue #1347)

**Settings ▸ config** shows the file MikroView was started with, which
version wrote it and how many snapshots are kept. **Open the editor**
asks for your password again, then shows the file full-screen. As you
type, MikroView checks the text and lists any problems on the right,
each with its line; click one to jump to it. **Carry forward** rewrites
the file for this version: removed settings are dropped, renamed ones
are moved, and your values and comments are kept, with every change
listed. Secrets are hidden until you press **Show secrets**.
**Download** (or Ctrl+S) gives you the finished file to put in place
yourself -- MikroView never changes the file on disk -- and asks for
your password again if it has been more than 15 minutes. Keep your
previous file beside the new one rather than overwriting it. **Snapshot**
keeps a copy of the text (the last five are kept); Carry forward keeps
one of the old file before it changes anything.

## Watchlist (optional)

Issue #243 grew the old Control Ports tab into a user-tuned watchlist:
instead of one flat list of "interesting" ports shared by everyone, an
operator defines entries scoped by source device, destination and port
set. Matches are persisted so they survive both the in-memory event ring
wrapping and a MikroView restart -- unlike Control Ports before it, which
only ever saw whatever was still in the browser's own capped, volatile
event buffer.

Two kinds of entry, chosen per entry, not globally:

- **Record** (non-inverted) -- "watch attempts against these ports,"
  optionally scoped to a source device and/or destination. This is the
  direct generalisation of what Control Ports did: a device or the
  whole network reaching for SSH, RDP, or whatever ports you name, with
  every match recorded rather than only ever visible in the live view
  while it's on screen.
- **Invert** -- "this device should only ever reach these destinations,"
  the other direction: instead of naming ports to watch for, you name a
  device and let MikroView tell you what it actually does. A new
  inverted entry starts **observing**: nothing fires while observing --
  every distinct destination the device touches gets recorded as a
  candidate for review, not treated as a violation. You look at what it
  actually reached, **promote** the destinations that are expected
  (a known NTP server, a vendor's telemetry endpoint), then turn
  observing off. From that point, anything the device reaches that
  wasn't promoted is a real match: either it's genuinely unexpected, or
  you missed promoting something and should add it. Broadcast,
  multicast and link-local traffic is exempt from this by default
  (`includeStructuralNoise` opts back in) since it's rarely what anyone
  means by "did this device misbehave."

Managed from **Expect ▸ Watchlist** (admin-only, matching Entities/Audit's
gate). Add,
edit and remove entries there; for an inverted entry, the same page
shows what's been promoted, what's waiting for review, and a toggle to
resume or stop observing. An entry with a scoped source can also show
its own recent matches inline, pulled from the match log below.

Entries also arrive from the flags inbox, without being typed here: an
`expected` verdict permits what a flag saw on the device's inverted
entry, creating that entry (observing) if there is none, and a
`resolved` verdict offers to open this page's own entry form prefilled.
See [What a verdict writes to the watchlist](#what-a-verdict-writes-to-the-watchlist).

Entries themselves are definitions and live in the definitions store
(`engine.definitionsStorePath`), alongside every detector.

```yaml
watchlist:
  # Where matches are recorded, append-only, sealed under
  # history.keyFile -- one encrypted frame per match or repeat (#1470).
  # The .jsonl name is kept for compatibility; the file is not JSON.
  # This has NO in-memory-only mode: durability is the entire reason
  # this store exists (a match must survive a restart), so an empty
  # value is treated as unusable rather than as an opt-out (CFG-0040).
  matchLogPath: "/var/lib/mikroview/matchlog.jsonl"

  # The match log's hard ceiling on distinct records -- once reached, a
  # genuinely new match is refused rather than silently overwriting the
  # oldest, unlike the in-memory event ring. A repeat of an
  # already-recorded match still collapses into it at no cost even once
  # full. 100k-500k is the realistic range for the file backend; 200,000
  # is the default (CFG-0041 warns below zero). File backend only.
  matchLogCapacity: 200000

  # How long a match is kept, on the Postgres backend only, once its
  # last activity ages past it -- Postgres has no record-count ceiling
  # (matchLogCapacity above doesn't apply there), so this is what bounds
  # it instead. Purged hourly, not instantly on expiry. 7 days is the
  # default (CFG-0042 warns below zero).
  matchLogRetention: 168h

  # Where suggested watchlist entries (below) are persisted. Same
  # optional-persistence contract as storePath above: left unset,
  # suggestions still work, they just regenerate from scratch on
  # restart rather than remembering what you already accepted or hid.
  suggestionsStorePath: "/var/lib/mikroview/suggestions.json"
```

The match log is a third store, distinct from the in-memory event ring
(all events, volatile, capacity-bound by `store.maxMemory`) and the
behavioral-flags store below (aggregate judgements with deliberately
capped evidence): a match is a discrete fact that matters individually,
so it's kept at full fidelity -- the whole matched event, not a summary.
A repeated identical match collapses into a count with first-seen/
last-seen timestamps rather than being stored again, so a noisy entry
cannot consume the capacity a genuinely novel match needs. Queried via
`GET /api/matches` (see [API reference](#api-reference)) --
open to any signed-in user and reachable via a read-only API token, the
same tier as `/api/events`/`/api/flags`/`/api/stats`/`/api/devices`,
since correlating a device against its recorded matches from an external
tool is exactly what that log is for. That query asks about one device,
by `mac` or `ip`; `entries=all` asks the other question -- the most
recent matches across every entry, newest first -- for when you want to
know what has broken recently without already knowing where to look. It
is capped at 100 results by default and 5000 at most, so it is always a
page of recent history rather than the whole log.

**On the file backend the match log is sealed under `history.keyFile`**
(#1470), one encrypted frame per match or repeat, so the file is not
readable JSON lines whatever its name says; see
[the state store](#the-state-store-sealed-under-the-key-853-1202) for the
format and for what happens to a plaintext log from an earlier release.

**On Postgres** (see [Postgres](#postgres-optional) below), the match
log is a dedicated, indexed table rather than a row in the shared
document table everything else there uses -- it's the one store whose
data doesn't fit that shape, needing a real range query rather than a
whole-document load (see `docs/decisions/postgres-backend.md` §1a for
why that's a deliberate, scoped exception, not a reopened decision).
There's no record-count ceiling on Postgres -- `matchLogCapacity` is a
file-backend-only concept -- so it's bounded by age instead:
`matchLogRetention` (7 days by default), enforced by a background purge
that runs hourly.

Watchlist coverage is bounded by the same thing every detector in this
app is bounded by: MikroView only ever sees what RouterOS actually
logs. An entry watching a port the router's own rules don't log traffic
for, or a device whose traffic never crosses a logged rule, will never
produce a match -- not because the entry is wrong, but because there's
nothing here for MikroView to observe. Tuning entries, like tuning
detector thresholds below, is an expected, ongoing part of running this
against a real network, not a one-time setup step.

### Suggested watchlist entries (issue #243)

Building a watchlist from a blank page means already knowing what to
watch. MikroView instead suggests entries from data your router has
already pushed (see [RouterOS setup](routeros-setup.md)) -- named
devices from your DHCP leases, and ports an existing firewall rule
already drops or rejects -- so you have something to react to rather
than something to invent.

Managed from **Expect ▸ Watchlist ▸ Suggestions** (admin-only, same gate as the
watchlist itself). Every suggestion is one of three states, never a
plain accept/reject:

- **Undecided** -- generated, not yet acted on. Every new suggestion
  starts here, and this is the default view.
- **Accepted** -- you accepted it; a real watchlist entry now exists
  for it, editable from the Watchlist page like any other entry.
- **Hidden** -- you declined it. Reversible, but only by deliberately
  switching to the Hidden view and undoing it -- a hidden suggestion
  never reappears on its own, no matter how much time passes.

New router data is checked for automatically in the background every
few minutes; there is no manual refresh button, since a periodic check
already does everything one would. Checking finds new suggestions and
refreshes existing ones' display details -- it never changes a
suggestion's state: an already-accepted or hidden suggestion stays
exactly where you left it. If an accepted suggestion's original reason
disappears (the firewall rule it came from was changed or removed, or
the device's lease expired), it's flagged **stale** with an
unmissable highlight rather than being silently un-accepted -- the
watchlist entry itself keeps working either way, this is only a
prompt to go take a look.

Accepting a device suggestion creates an inverted watchlist entry that
starts observing with nothing pre-approved, the same safe default as
creating one by hand -- see the section above. A device suggestion
watches every port a device touches, not one in particular.

**Reset everything** wipes the entire watchlist -- not just suggestion
state, every entry you've hand-tuned too -- and immediately regenerates
a fresh set of undecided suggestions from your router's current data.
It cannot be undone, and requires confirming that explicitly; reach for
it only if you genuinely want a clean slate.

Suggestions are only as complete as what RouterOS pushes: a rule with
no destination port set (most default-deny "drop everything" rules) is
too broad to suggest a specific port from, and a device with no DHCP
lease name never gets a device suggestion since there'd be nothing
meaningful to call it.

## Behavioral flags (optional, on by default)

MikroView watches the ingested event stream for a small set of patterns
worth a human's attention, and raises a **flag** (visible in the UI, in
`GET /api/flags`) for each one -- never an automatic action. This is an
"interrogation helper," not an intrusion-prevention system: nothing here
blocks, drops, or reports traffic anywhere. If you're running a proper
IPS alongside MikroView (e.g. CrowdSec), this is meant to complement it,
not duplicate it -- see the detector descriptions below for what each one
is actually good at spotting.

Detection itself is always on and needs no configuration; every
threshold below has a sensible default and is only worth changing for an
unusually quiet or unusually busy network.

The port-scan, activity-spike, critical-port, distributed-brute-force,
internal-recon, outbound-anomaly, low-and-slow-port-scan, and
off-hours-activity detectors only count events whose
RouterOS-reported connection state is `new` (or absent, for setups that
don't log connection state at all) -- if your ruleset logs both
directions of an established connection on the same rule, a busy host's
ordinary return traffic would otherwise look identical to new connection
attempts and trigger false positives purely from being legitimately
busy.

```yaml
flags:
  storePath: "/var/lib/mikroview/flags.json"
  portScanThreshold: 15
  portScanWindow: 60s
  activitySpikeThreshold: 200
  activitySpikeWindow: 60s
  criticalPorts: [21, 22, 23, 445, 3389, 5900, 8291, 8728, 8729]
  criticalPortThreshold: 5
  criticalPortWindow: 5m
  globalSpikeMultiplier: 4
  globalSpikeMinEPS: 5
  globalSpikeWarmupSamples: 20
  distributedBruteForceThreshold: 10
  distributedBruteForceWindow: 5m
  outboundAnomalyThreshold: 25
  outboundAnomalyWindow: 5m
  internalReconThreshold: 10
  internalReconWindow: 60s
  ruleSpikeMultiplier: 5
  ruleSpikeMinRate: 0.2
  ruleSpikeWindow: 60s
  ruleSpikeWarmupSamples: 20
  repeatedDropsThreshold: 10
  repeatedDropsWindow: 15m
  hostActivityMultiplier: 3
  hostActivityWarmupSamples: 20
  lowSlowScanWindow: 3h
  lowSlowScanPortThreshold: 8
  lowSlowScanHostThreshold: 5
  lowSlowScanMinObservation: 45m
  lowSlowScanDropRatio: 0.8
  lowSlowScanBaselineMultiplier: 3
  offHoursStartHour: 23
  offHoursEndHour: 6
  offHoursMinSampleDays: 14
  offHoursMinCount: 5
  deviceStaleAfter: 15m
  ruleUsageStorePath: "/var/lib/mikroview/rule-usage.json"
  staleRuleDays: 30
  staleRuleCheckInterval: 1h
  vpnInterfaces: []
  vpnConfidenceMultiplier: 1.5
```

- **`storePath`** — where raised/cleared flags are persisted, as a small
  JSON file. This is the one deliberate exception to MikroView's
  otherwise in-memory-only design (see [SECURITY.md](../SECURITY.md)): a
  flag is meant to stay visible until a human clears it, so unlike
  everything else it survives a restart. The default is the path
  shown above; set it empty and flags still work, they just reset like
  everything else does. In the container, mount a volume for its parent
  directory — see `deploy/docker-compose.yml`.
- **Port scan** — one source touching `portScanThreshold`+ distinct
  destination ports within `portScanWindow`. Applies to any source,
  internal or external.
- **Activity spike** — one source's own event rate vs. a slow-moving
  baseline *of that specific host* (same EMA technique the global-spike
  and rule-spike detectors use, just scoped per source), at
  `hostActivityMultiplier`× or more, and still gated by an absolute
  floor of `activitySpikeThreshold`+ events within `activitySpikeWindow`
  so a nearly-idle host doesn't "spike" from one extra event. A host
  that's always busy is judged against its own normal rather than one
  number applied to every host equally — fixes the false-positive
  pattern where a legitimately busy server (e.g. a database with many
  clients) got flagged just for being itself. `hostActivityWarmupSamples`
  is how many observations a host needs before a flag can reach full
  confidence (see below) — a brand-new source with almost no history
  can't produce a high-confidence flag no matter how extreme its first
  few readings look. It also keeps a separate baseline for each hour of
  the day once a host has at least one full prior day's history at that
  hour (the same per-hour idea off-hours activity uses, below), and that
  per-hour baseline survives a restart — resuming from what an earlier
  run had already learned, so the very first event at that hour
  afterward is judged against it rather than the detector waiting up to
  a day to notice it again.
- **Critical-port attempts** — `criticalPortThreshold`+ attempts against
  one of `criticalPorts` within `criticalPortWindow`, from an *external*
  source only (a LAN device reaching your own router's Winbox port is
  normal; the same from the internet usually isn't). The default port
  list covers SSH/Telnet/FTP/SMB/RDP/VNC and RouterOS's own
  Winbox/API ports (8291/8728/8729) — worth watching precisely because
  they're MikroTik-specific and a common target once a scanner has
  fingerprinted a device as RouterOS. The count is per *source*, summed
  across the whole critical-port list (an internet scanner hitting five
  different well-known ports once each is one incident, not five), so
  the alert names every critical port that source touched within the
  window and carries them as evidence — not just the one port that
  happened to trip the threshold. It also carries, separately, exactly
  which (destination host, port) combinations were actually seen
  together — not every port crossed with every host it touched, which
  would overstate what happened whenever the source reached more than
  one internal destination.
- **Global volume spike** — current events/sec vs. a slow-moving
  baseline of itself (an exponential moving average, not a fixed
  number), so it adapts to your network's real traffic level over time
  rather than needing to be hand-tuned. `globalSpikeMinEPS` is a floor
  below which a "spike" isn't worth flagging (e.g. 2 events/s against a
  0.5 events/s baseline is technically 4x, but not meaningfully busy).
  Flags carry a confidence score (same z-score-against-baseline approach
  as activity spike) rather than firing on the multiplier alone;
  `globalSpikeWarmupSamples` is how many `Check()` cycles the baseline
  needs before a flag can reach full confidence -- this only affects the
  confidence number, never whether or when a flag fires.
- **Distributed brute-force** — `distributedBruteForceThreshold`+
  *distinct* external source IPs hitting the *same* critical port within
  `distributedBruteForceWindow`. The inverse of critical-port attempts
  (which is one source hitting a port repeatedly): this is many
  different sources hammering one port, the signature of a
  botnet/credential-stuffing campaign rather than a single noisy
  scanner.
- **Outbound anomaly** — a LAN source contacting
  `outboundAnomalyThreshold`+ distinct *external* destinations within
  `outboundAnomalyWindow`. One of the strongest signals of a
  compromised/malware-infected device (C2 beaconing, botnet
  participation) available without a separate security product —
  nothing else notices "this device just started talking to 30 IPs it's
  never touched before."
- **Internal reconnaissance** — a LAN source contacting
  `internalReconThreshold`+ distinct *internal* destinations within
  `internalReconWindow`. A network sweep: the classic lateral-movement
  signature of an attacker who already has a foothold on the LAN,
  probing for what else is reachable.
- **Rule hit-rate spike** — a firewall rule's own hit rate vs. a
  slow-moving baseline of *that rule specifically* (same EMA technique
  as the global spike, just scoped per rule), at `ruleSpikeMultiplier`×
  or more. Catches a normally-quiet rule suddenly lighting up even when
  it's nowhere near large enough to move the network-wide total —
  `ruleSpikeMinRate` (events/sec) is the same kind of noise floor as
  `globalSpikeMinEPS`. Flags carry a confidence score the same way
  global volume spike does; `ruleSpikeWarmupSamples` plays the same role
  as `globalSpikeWarmupSamples` -- how many observations this specific
  rule's baseline needs before a flag can reach full confidence, not a
  factor in whether or when it fires.
- **Repeated drops on a port** — the same (source, destination port)
  pair getting dropped/rejected `repeatedDropsThreshold`+ times within
  `repeatedDropsWindow`, against a *locally-hosted* service (unlike
  critical-port attempts, not restricted to a curated port list or to
  external sources). Aimed at self-hosters: this is very often a
  misconfigured port-forward or firewall rule — the real client keeps
  retrying a port that isn't actually open the way you think — rather
  than necessarily an attack, so treat it as "worth a look," not
  "critical." The count is keyed on source *and port only*, never on the
  destination address, so the same source retrying one port across
  several internal hosts is one incident. The alert therefore names only
  the port, and lists every internal destination that was actually
  attempted as evidence, rather than naming whichever host happened to
  receive the attempt that crossed the threshold.
- **Low-and-slow port scan** — a scan deliberately paced to stay under
  the fast port-scan detector's short `portScanWindow`. Judged over the
  much longer `lowSlowScanWindow` (hours, not seconds), and deliberately
  *not* a single "distinct ports per hour" threshold — that alone is
  exactly the kind of thing container orchestration, health checks, and
  browsers legitimately trip. Instead, all of the following must hold at
  once before anything fires:
  - **Destination breadth on both axes** — `lowSlowScanPortThreshold`+
    distinct destination ports *and* `lowSlowScanHostThreshold`+ distinct
    destination hosts within the window. A real scan spans many
    host:port pairs, not many ports probed against one already-known
    host (that's the fast port-scan detector's job) or one port probed
    against many known hosts.
  - **A source's own destination-breadth rate vs. its own baseline** —
    same per-source EMA technique as activity-spike, at
    `lowSlowScanBaselineMultiplier`× or more, so a source that always
    talks to many destinations isn't flagged just for continuing to do
    what it always does.
  - **A high drop/reject ratio** — at least `lowSlowScanDropRatio` of the
    source's tracked attempts within the window must have been refused.
    Paced scan traffic against a target mostly gets dropped/rejected;
    legitimate low-rate access to real services mostly gets accepted.
  - **A minimum observation floor** — a source must have been under
    observation for at least `lowSlowScanMinObservation` before it's
    eligible to fire at all, so a source only seen briefly can't produce
    a flag no matter how its first few readings look.

  Confidence is the *minimum* of four sub-scores (port overshoot, host
  overshoot, drop-ratio strength, baseline deviation) — the
  weakest-clearing signal bounds the overall score, consistent with
  requiring several independent signals rather than trusting the
  strongest one alone.
- **Device silence (issue #98)** — a *configured* device (`devices` in
  this file, `Configured: true` in `GET /api/devices`) whose `lastSeen`
  hasn't advanced in `deviceStaleAfter`. Unlike every other detector
  above, this isn't a per-event pattern — it's the *absence* of events —
  so it's checked periodically (same ticker-based shape as global volume
  spike) rather than as events arrive. Only devices that have sent at
  least one event are eligible: a freshly configured device that hasn't
  said anything yet is "never seen," a distinct state `GET /api/devices`
  also reports, not "gone silent." Auto-discovered sources (seen on the
  wire but not listed in `devices`) are never eligible either — there's
  no expected cadence to fall silent from. Set `deviceStaleAfter: 0` to
  disable this detector entirely; the default (15m) sits well above
  RouterOS's normal bursty syslog gaps so an ordinarily quiet stretch
  never false-positives. The flag's target is the device's configured
  `id`, not an IP.

- **Stale rule (issue #102)** — a firewall rule that hasn't fired in
  `staleRuleDays`+ days, either dead weight or, worse, an unnecessary
  hole — flagging it for review closes attack surface at essentially no
  cost. Unlike every other detector above, this one doesn't watch the
  live event stream: it reads a separate, long-lived per-rule
  `firstSeen`/`lastSeen`/`count` record (persisted to
  `ruleUsageStorePath`, same optional-persistence contract as
  `flags.storePath`) that's updated on every ingested event alongside
  `internal/store`'s own in-memory rule counters, then periodically
  swept every `staleRuleCheckInterval` for anything past the threshold.
  That separate record exists specifically because `internal/store`'s
  counters are windowed to `store.retention` (24h by default) — nowhere
  near long enough to notice "hasn't fired in a month." **Accepted
  trade-off:** MikroView only sees a rule when it fires in syslog, with
  no visibility into the router's actual configured rule set (it's
  passive-syslog-only) — so a rule you've already removed will keep
  surfacing as stale until you manually clear the flag. Harmless: the
  implied suggestion ("consider removing this") is a no-op if it's
  already gone, and the alternative failure mode — a genuinely
  forgotten, still-open rule going unflagged — is worse. Unlike every
  other detector, stale-rule doesn't currently support the live
  enable/scope toggle described in [Per-detector
  toggles](#per-detector-toggles-and-scope-restrictions-optional), and
  doesn't attach a confidence score (see below) — set `staleRuleDays`
  high enough (or clear flags as they come up) if it's too noisy for
  your ruleset.

- **Unexpected mail sender (issue #108)** — a LAN source originating an
  outbound connection to an external destination on an SMTP port (25,
  465, or 587) that isn't tagged `trusted-mail-sender` on its host entity
  (see [Entities](#entities-ui-managed-hostruleport-labels-and-tags-optional)
  above). Deterministic, like new-device and stale-rule detection — no
  threshold or window to tune, it fires the first time a given untagged
  source does this at all. Distinct from **Outbound anomaly** above,
  which only fires on distinct-*destination-count* spread over a window
  — a single new SMTP connection to one destination wouldn't trip that.
  If you self-host your own outbound mail server, tag its host entity
  `trusted-mail-sender` once (**Admin ▸ Entities**, admin-only, or `POST
  /api/entities`) and MikroView never flags it for this again. Like
  stale-rule, this doesn't currently support the live enable/scope
  toggle described in [Per-detector
  toggles](#per-detector-toggles-and-scope-restrictions-optional), and
  doesn't attach a confidence score (see below).

- **Off-hours activity** — a source active during a fixed clock window
  (`offHoursStartHour`-`offHoursEndHour`, wrapping past midnight, 23:00-
  06:00 by default) it has no established history of being active in.
  Extends the same per-host EMA baseline technique activity-spike uses,
  but tracked 24 times over — one independent baseline per hour of the
  day — rather than once per host, so "usual for this host at 3am" and
  "usual for this host at 3pm" are judged separately. Deliberately
  *not* "any activity inside the configured window": that alone fires
  on trivial noise (a phone syncing, a scheduled job, a clock-skewed
  IoT device) with nothing to judge it against. Two independent floors
  gate every flag, both required:
  - **`offHoursMinSampleDays`** — that specific hour must have been
    observed on at least this many distinct *prior days* before a flag
    can fire for it at all, no matter how extreme the count. A single
    busy night isn't a baseline; this is what makes firing on one
    impossible rather than just unlikely.
  - **`offHoursMinCount`** — an absolute floor on top of the z-score
    check. A host never before seen at some hour has a near-zero
    baseline for it, so even a handful of events there would look like
    a huge deviation by z-score alone — this is the same role
    `activitySpikeThreshold` plays alongside `hostActivityMultiplier`
    for activity-spike.

  Every hour's baseline is tracked continuously regardless of the
  configured window — only whether a flag can *fire* is restricted to
  hours inside it, so widening or narrowing the window later doesn't
  discard history already being collected. "Off-hours" here is a fixed,
  operator-set window rather than a per-host-learned quiet period — an
  explicit design choice (the issue that scoped this feature left it
  open): a learned window has its own bootstrapping problem (deciding
  which hours are "quiet" needs the same history this detector is
  already gated on) and is harder for a human reviewing a flag to
  sanity-check than a plain clock range. Revisit if real-world use shows
  a fixed window doesn't fit typical deployments well.

**VPN interface confidence boost (issue #105, optional).** `vpnInterfaces`
identifies which of RouterOS's `InInterface` values correspond to a
configured VPN tunnel (e.g. a WireGuard interface such as `wireguard1`)
-- each entry is matched with glob syntax (`*`, `?`, `[...]`), so an
exact name (`wireguard1`) or a prefix pattern (`wireguard*`, for a
router with several tunnel interfaces) both work through the same
mechanism. RouterOS firewall log lines already see a WireGuard tunnel's
*inner*, already-decrypted traffic -- the peer's tunnel IP as `SrcIP`,
arriving on whatever interface name RouterOS assigns the WireGuard
interface -- which is exactly what `InInterface` captures, no RouterOS
API access required.

When **activity-spike**, **outbound-anomaly**, or **internal-recon**
raises a flag whose triggering event arrived via a matching interface,
its confidence score is boosted by `vpnConfidenceMultiplier` (a flat
multiplier on the already-computed score, clamped to 100 -- never a
change to whether or when the detector fires, only how urgently an
already-firing flag reads). The reasoning: a remote peer that already
had to pass WireGuard's own key-based authentication to reach the
network at all suddenly beaconing out, scanning the LAN, or generating
unusual volume is a stronger signal than an ordinary LAN device doing
the same. Left empty (the default), `vpnInterfaces` matches nothing, so
every existing deployment's confidence scoring is completely unchanged
until this is explicitly configured -- a safe, backward-compatible
default. A `vpnConfidenceMultiplier` of `0` or less is treated as `1`
(no boost) rather than zeroing or inverting a score, and the boost is
never allowed to end up *lower* than the unboosted value either -- a
misconfigured multiplier should never make a VPN-sourced anomaly read
as less alarming than an identical LAN-sourced one.

**Deliberately out of scope**, for now: tracking the WireGuard peer's
*outer* UDP endpoint (their real internet source IP) or handshake state.
Firewall logs never see that -- it only exists in
`/interface/wireguard/peers` on the router itself, which MikroView has
no access to today (passive syslog only, no RouterOS API client). That
data is what would let MikroView tell "this peer roamed to a new IP"
(normal for a mobile client) apart from "this peer's private key was
stolen and is now being used from somewhere else" (a real compromise
signal) -- arguably the more interesting half of "VPN peer anomaly,"
but it's blocked on issue #21 deciding whether/how MikroView talks to
the RouterOS API at all.

**Confidence score.** Every detector except global-volume-spike and
rule-hit-rate-spike attaches a `confidence` percentage (0-100) to each
flag it raises, shown in the UI as e.g. "73% confidence" — but not all
of them mean the same thing by it, and it's worth knowing which kind
you're looking at:

- **Statistical (activity-spike, off-hours activity).** These two make a
  real statistical judgment call rather than a deterministic threshold
  crossing: each combines (1) how much history backs the relevant
  baseline and (2) how far the current reading deviates from it (a
  z-score). Off-hours activity applies this per hour-of-day rather than
  once per host — "how much history" is that specific hour's distinct
  prior days (`offHoursMinSampleDays`), not overall event count. Both
  flags' own detail text spells out the actual baseline value, observed
  value, and sample count behind the score.
- **Overshoot-based (port-scan, critical-port, distributed
  brute-force, outbound anomaly, internal reconnaissance, repeated
  drops, device silence).** These seven are plain threshold crossings
  with no history or baseline behind them, so their confidence instead
  measures *how far past the threshold* the observed count is: just
  crossed reads low, three times the threshold or more reads 100%. For
  device silence specifically, the "count" is how long the device has
  gone quiet relative to `deviceStaleAfter`. This is a materially
  weaker claim than activity-spike's statistical score — it says
  nothing about whether the pattern is unusual for that specific
  source, only how large it is relative to the configured line. Treat a
  95% overshoot-based flag as "well past the configured threshold," not
  "95% likely to be malicious."
- **Composite (low-and-slow port scan only).** The minimum of four
  sub-scores — port overshoot, host overshoot, drop-ratio strength, and
  baseline deviation (the last computed the same way as activity-spike's
  statistical score). Reflects "how convincingly did the *weakest*
  required signal clear," not an average or the strongest signal alone —
  deliberately conservative, since this detector already requires
  several independent things to be true before it fires at all.
- **Not yet scored (global volume spike, rule hit-rate spike).** Both
  already track a slow-moving EMA baseline internally (same technique
  activity-spike uses), just without a confidence score attached yet —
  a known gap, filed separately.
- **Not scored (stale rule, unexpected mail sender).** Both are
  deterministic "has this happened at all" checks — stale rule's "has
  this rule's `lastSeen` crossed `staleRuleDays`," unexpected mail
  sender's "has this untagged source ever done this before" — with no
  baseline or overshoot concept behind either one, so there's nothing to
  score.

`confidence` is `null` in `GET /api/flags` for a detector that doesn't
score at all, never an implied 100%.

**Reputation-informed floor (optional, requires an AbuseIPDB key).**
When `reputation.abuseIPDBKey` is configured (see
[IP reputation lookup](#ip-reputation-lookup-optional)), `critical_port`,
`port_scan`, `activity_spike`, `repeated_drops`, `low_slow_scan`, and
`off_hours_activity`
additionally get an
async, best-effort AbuseIPDB lookup against the flag's source IP the
first time it's raised (not on every re-fire). If the IP has a known
abuse score, that score becomes a *floor* on the flag's confidence —
`finalConfidence = max(existingConfidence, abuseScore)` — never a
replacement and never a reduction: a clean or unavailable reputation
result is absence of evidence, not evidence of innocence, so it's never
allowed to pull an already-higher score down. `distributed_brute_force`
and `outbound_anomaly` get the same treatment, but against a *sampled
group* rather than one IP (they're keyed by many distinct source IPs or
destinations, not a single one) — up to 10 members are sampled, and at
least 3 of them must actually return reputation data before the
aggregate (their mean score, discounted by how much of the sample was
actually filled) is trusted enough to apply. `internal_recon` is
excluded because its destinations are internal LAN IPs and reputation
data doesn't exist for private ranges at all; `rule_spike` is excluded
because its target is a rule label, not an IP. This reuses the same
`internal/reputation.Client` and 15-minute cache the on-demand IP-lookup
popover already uses, so a manual lookup you've just done and an async
detector check for the same IP share results rather than double-querying
AbuseIPDB.

The same lookup also captures a **reputation snapshot** on the flag
(abuse score, report count, ISP, Shodan ports/hostnames/vulns where
available) *as of when it resolved* -- not fetched live later, since the
point is what the target looked like when it fired, not what it looks
like now. It's stored regardless of whether AbuseIPDB is configured
(the keyless Shodan source alone is still worth capturing) -- only the
confidence floor specifically needs an AbuseIPDB score. Only ever set
for the six single-IP detectors above; the sampled-group detectors
have no single coherent snapshot to attach. Expandable in the UI
alongside the target's country (from the same GeoIP lookup already
applied to the underlying event) and, for `port_scan`,
`distributed_brute_force`, `outbound_anomaly`, `internal_recon`, and
`low_slow_scan`, the specific ports/hosts actually involved -- and for any detector, NAT
translation info when the triggering event had one. `GET /api/flags`
exposes all of this as `reputation`, `country`, and `evidence` fields.

**Tor/hosting-provider signal (issue #58).** AbuseIPDB's response
already includes an `isTor` flag and a `usageType` classification (e.g.
"Data Center/Web Hosting/Transit") that MikroView now captures alongside
the abuse score. Either one also contributes to the confidence floor,
using the same floor-raise-only reasoning as the abuse score itself,
with the *strongest* of the two independent signals applied: a Tor exit
node raises the floor to 60, a hosting/data-center address to 30 --
deliberately smaller than a real abuse score, since neither is proof of
malice on its own (Tor use isn't illegal, and plenty of legitimate
scanners/CDNs/bots run from hosting providers too). Both are starting
points, not calibrated values. Shown in the expanded reputation detail
alongside ISP/country whenever present.

A flag is raised once per (detector, source) pair and updated in place
on re-firing (count/last-seen bumped, not duplicated) until a human
judges it. Judging an already-active-again source re-raises it as a
fresh entry rather than silently resurrecting the old one.

### Verdicts: how a flag ends

Every flag ends one of two ways: either the firewall is improved so the
traffic you do not want stops arriving, or MikroView is told this
traffic is acceptable, at these characteristics. There is no third bin
-- nothing is dismissed without a judgement. The row offers **expected ·
checked · investigate**, and once something is being investigated,
**expected · resolved**. All four are available to any signed-in user
(not a viewer), through `POST /api/flags/{id}/verdict`.

| Verdict | What it means | What it does |
|---|---|---|
| `expected` | Normal for this host, at this size | Clears the flag and records an expectation: further firings of that detector on that host are absorbed silently while their size stays within **1.5x** the size of the firing you judged. Above that the flag returns, reading "expected up to 30, saw 120"; saying expected again raises the recorded size |
| `checked` | Looked suspicious, checked, fine this time | Clears the flag. Suppresses nothing, but is remembered: a later firing of the same pair says "you checked this on 2 Sept and found it fine" |
| `investigate` | Of concern, being looked at | Leaves the flag open, and switches its row to expected · resolved |
| `resolved` | Dealt with, normally by a firewall change | Clears the flag, and deliberately does **not** suppress. A line only reaches MikroView if the firewall let it get that far, so a correct fix makes the lines stop; if the same circumstances recur the flag returns, reading "resolved on 2 Sept -- it's back". If what you want is to keep logging those drops, that is an expected verdict at that rate, not a resolved one |

Each detector declares what its "size" is -- usually the measure it
compares against its threshold (distinct ports for `port_scan`, events
in the window for `activity_spike`). Six declare none, because they have
no count to be normal at: `device_silence` (an absence has no
magnitude), `known_bad_ip`, `unexpected_mail_sender` and `stale_rule`
(deterministic, no threshold), and `global_spike`/`rule_spike` (a rate
against a moving baseline). An expected verdict on one of those means
"ignore this host on this detector" outright.

**Undo** is offered beside the stamp for as long as the flag carries the
verdict. Undoing an expected verdict withdraws the expectation it
recorded -- removing it, or putting a raised size back where it was --
and takes back the permitted destinations it wrote, below.

### Notes: why you called it that

The drawer has a box across the bottom, above the verdict buttons. Write
in it whatever you want about the flag -- what you checked, what you
found, what you decided to leave alone -- and then click Expected,
Checked or Investigate. What you wrote is kept with the verdict you
chose, and read back in full the next time that flag returns, under the
line that already says when you last looked at it.

Four things about it are worth knowing:

- **It is always optional.** No verdict ever needs one.
- **You can change it afterwards.** Reopen the flag and edit the box;
  it saves when you click away. Emptying it takes the note back.
- **Undoing the verdict discards the note.** The note is the reason for
  a decision, so withdrawing the decision withdraws the reason. There is
  no second copy anywhere to go back to.
- **The audit log records the event, never the words.** It says a
  verdict was given with a note attached, and that a note was later
  edited, so who wrote and changed things stays answerable without the
  text living in two places that could disagree.

A note written before the verdict travels with it on
`POST /api/flags/{id}/verdict`, as an optional `note` alongside the
verdict. Editing one afterwards is `PUT /api/flags/{id}/note` with
`{"note": "..."}`, available to any signed-in user (not a viewer), same
as the verdict itself. It answers 404 for a flag MikroView does not
know, and 409 for one carrying no verdict for the note to belong to.

### What a verdict writes to the watchlist

An `expected` verdict also records what the device was actually seen
doing, as **permitted destinations** on its own
[watchlist](#watchlist-optional) entry: each destination the flag saw, with
the port it was reached on. If the device has no inverted entry, one is
created **observing** -- it lists where the device goes and fires
nothing -- so this automatic step can never start a fence firing on its
own. Undoing the verdict, or changing it to something else, removes
exactly what that verdict permitted, and removes an entry that existed
only to hold it. Anything you permitted yourself is left alone.

Only detectors that record destination *pairs* can do this:
`critical_port`, `outbound_anomaly` and `internal_recon`. A flag's ports
and hosts are otherwise two separate lists, and permitting every
combination of them would allow connections the device never made. A
flag without pairs permits nothing.

A `resolved` verdict offers rather than acts. Its line reads
**resolved — undo · watch for this**, and taking the offer opens the
watchlist's own entry form, prefilled with the host (by MAC where the
evidence carries one, otherwise by address) and the ports it was seen
reaching. The form says where those values came from: the last firing
window, how many of how many pairs, and whether the watch is MAC- or
IP-bound (an IP-bound watch stops matching if the device's lease
changes). Saving or discarding takes you back to the flags inbox, so
declining costs nothing -- and the flag stays resolved either way.

Why offer this at all: after a block, the first packet that gets through
matters more than the detector's threshold being crossed again. The
detector brings a resolved flag back only when the host re-crosses its
threshold; a watch fires on the first line that reappears. Where the
pairs name several destinations, the draft watches those ports toward
any destination, because one watch scopes one destination -- broader
than what the flag saw, never narrower, and stated in the form before
you save it.

A **Clear all** button above the active list (issue #198) clears every
active flag in one request (`POST /api/flags/clear-all`) -- a click-again
red "Confirm" is the safeguard against an accidental single click, not a
modal. It records no judgement and no expectation, so everything it
clears raises again on the next matching event; there is no bulk variant
that suppresses anything.

> **Not on screen yet.** The expectations an `expected` verdict records
> are not listed anywhere in the UI at the moment, so one made by
> mistake cannot be reviewed or removed from the interface -- only
> withdrawn by undoing the verdict that made it, while the row is still
> in front of you. The ledger that lists every expectation with its
> recorded size, how many firings it has absorbed and since when, and
> lets you prune them, is the remaining part of issue #640.

### The expectations ledger

Every expectation MikroView has been given -- "this much of this, from
this host, is normal here" -- is listed on the watchers station, under
the detector bench (**Settings ▸ detection ▸ tune…**), headed *What it
has been told to expect*. Each row names the detector and the host, the
size recorded when the expectation was made ("up to 30", or "any size"
for a detector that declares no size), how many firings it has absorbed
since, and when it was made. **Forget** on a row removes it, and that
(detector, host) pair raises again from its next firing.

The absorbed count is the point of the list: an expectation that has
absorbed nothing for months is visibly not earning its place.

Backed by `GET /api/flags/expectations` (any signed-in user -- an
expectation is the reason a flag you would otherwise see is absent) and
`DELETE /api/flags/expectations/{id}` (user tier, and recorded in the
audit log as `flag.expectation_forget`: the operator who can call a flag
expected can take it back). See [API reference](#api-reference).

## New-device detection (optional, on by default)

Raises a `new_device` flag the first time MikroView ever sees a given
LAN client MAC address (`store.Event.SrcMAC`). Unlike every detector
above, this isn't a threshold-crossing or a statistical judgment -- it's
a deterministic "have I ever seen this MAC before," so there's nothing
to tune: it fires exactly once per genuinely-new MAC, the moment it's
first observed, and never again for that same MAC.

```yaml
deviceMac:
  storePath: "/var/lib/mikroview/mac-registry.json"
```

- **`storePath`** — where the registry of every MAC address MikroView
  has ever seen (just a MAC plus first/last-seen timestamps) is
  persisted, as a small JSON file. This needs its own store, separate
  from `flags.storePath` above: it must survive a restart for "new" to
  mean anything at all -- the 24h event-retention window alone is
  nowhere near long enough. Left empty (not the default), detection
  still runs, it just starts with an empty registry -- and so treats
  every MAC as new again -- on every restart. Same optional-persistence
  contract as `flags.storePath`; if you set this in the container, mount
  a volume for its parent directory -- see `deploy/docker-compose.yml`.

**Coverage.** `SrcMAC` is only present on RouterOS log lines from
LAN-side/bridge-aware firewall rules -- by the time traffic reaches a
WAN-side rule, its Layer 2 source-MAC information is already gone
(that's how routing works, not a MikroView limitation). If your
firewall ruleset only logs WAN-side traffic, this detector simply never
fires; that's a data-availability gap, not a bug.

**No confidence score.** "Is this MAC new" is a deterministic yes/no,
but a brand-new device on your network is very often entirely benign (a
phone joining the Wi-Fi) -- there's no meaningful numeric judgment call
to attach on top of the deterministic fact. `confidence` is always
`null` for `new_device` flags in `GET /api/flags`, same as the two "not
yet scored" detectors above.

## Notifications (optional)

Flags are only visible if someone has the MikroView UI open. `notify`
sends an alert through one or more external channels whenever a new
flag *episode* is raised (a first-ever raise, or a revival after a human
clears an already-cleared flag -- never a plain re-fire of an
already-active one, so a noisy detector doesn't re-alert on every
event). Each channel below is independently enabled by its own
identifying field being set (`smtp.host`, `pushover.tokenFile`,
`webhook.url`) -- configure any combination of zero, one, two, or all
three; every enabled channel shares one `batchWindow`.

```yaml
notify:
  # batchWindow: how often pending flags are flushed to every enabled
  # channel -- a fixed interval, not a quiet-period debounce, so a
  # sustained flood of flags during a real incident still gets a
  # bounded max delay before alerting rather than the window
  # continuously resetting.
  batchWindow: 60s
  smtp:
    host: "smtp.example.com"
    port: 587
    # username left empty means no AUTH is attempted, for an open local
    # relay (e.g. a Postfix instance on the same host/network).
    username: "alerts@example.com"
    # The path of a file holding the password. See "Secrets in files".
    passwordFile: /etc/mikroview/smtp-password
    # "" (plaintext, local relay only), "starttls" (upgrade after
    # connecting, typically port 587), or "implicit" (TLS from the
    # first byte, typically port 465).
    tlsMode: "starttls"
    from: "mikroview@example.com"
    to: ["ops@example.com", "oncall@example.com"]
  pushover:
    # From your Pushover application (https://pushover.net/apps) and
    # account/group, respectively -- no VAPID keys, no service worker,
    # no per-browser subscription management, just this pair. The token
    # goes in a file.
    tokenFile: /etc/mikroview/pushover-token
    user: "your-user-or-group-key"
  webhook:
    # Any HTTPS endpoint that accepts a JSON POST -- ntfy, Discord
    # (via a webhook URL's own payload adapter or a receiving proxy),
    # Slack (same), Home Assistant's webhook trigger, n8n, or a
    # bespoke receiver of your own. No bespoke per-service integration
    # here on purpose -- this is the "everything else" channel.
    url: "https://ntfy.example.com/mikroview-alerts"
    # headerFiles: arbitrary extra headers sent with every POST -- most
    # commonly auth, since ntfy/Home Assistant/n8n-style receivers each
    # expect it in a different header rather than agreeing on one
    # convention. Each names a file holding that header's value. Optional;
    # omit entirely for a receiver that needs no auth (e.g. an
    # unauthenticated local ntfy topic).
    headerFiles:
      Authorization: /etc/mikroview/webhook-authorization   # holds: Bearer <token>
    # headers: the same, with the value written here. Only for a header
    # that is not a secret.
    # headers:
    #   X-Custom-Header: "some-receiver-specific-value"
```

**Put the secrets in files:** `notify.smtp.passwordFile`,
`notify.pushover.tokenFile` and `notify.webhook.headerFiles`, as
[Secrets in files](#secrets-in-files) explains. `password`, `token` and
`headers` take the plain value instead. They still work, with a line in the
log at every start for each one that looks like a secret
([CFG-0112](#cfg-0112)).

Left with an empty `smtp.host`/`pushover.token`/`webhook.url` (the
default), that channel is simply never dispatched to -- no relay, app,
or endpoint is assumed. `smtp.passwordFile`/`pushover.tokenFile`/`pushover.user`/
`webhook.url` can also be set via env vars instead of the config file
(see the table below); `webhook.headerFiles` and `webhook.headers` are
YAML-only (a map doesn't
map cleanly onto one env var, same reasoning `flags.detectors` and the
device/naming maps already give).

One notification covers every flag raised within a `batchWindow`: title/
subject `mikroview: N new flag(s)`, one line per flag (type, target,
detail, confidence, first-seen) -- Pushover's message additionally caps
at 10 lines with a "...and N more" trailer, since its message field is
much smaller than an email body. The webhook channel instead POSTs a
JSON body shaped `{"title": "...", "count": N, "flags": [...]}`, where
each entry in `flags` is the same flag record the UI itself renders
(type, target, detail, count, first/last seen, confidence) -- a generic
consumer gets the full structured batch to template off of, rather than
a pre-rendered string. Built around a shared
`internal/notify.Notifier`/`Dispatcher` so every channel reuses the same
batching rather than each implementing their own; true device push (web
push API, VAPID keys, service worker) is a separate, not-yet-built
target scoped alongside PWA feasibility, since a lot of that plumbing
overlaps with making the frontend a PWA at all.

## Per-detector toggles and scope restrictions (optional)

Every detector above defaults to enabled and unscoped -- this section
lets you turn one off entirely, or narrow where it applies, without
touching its thresholds. Settings live in two places that layer
together:

- **`config.yaml`** sets the *starting point* on boot (`flags.detectors`
  below).
- **The watchers station** -- part of Settings -- lets an admin override
  that starting point. Any signed-in user can open Settings and see the
  watchers station,
  with a READ-ONLY marker in the header; the on/off switches and scope
  fields simply aren't there unless you're the admin. A change persists
  to the definitions store (`engine.definitionsStorePath`) and is what
  future restarts read -- `config.yaml`'s values are only ever consulted
  for a detector the definitions store does not already hold.

  **Takes effect on the very next ingested event, not on restart.** Every
  detector is a definition evaluated by the engine now; changing one
  re-registers it immediately, and every other definition carries on with
  whatever it had already accumulated (a half-full counting window is not
  reset by an unrelated edit).

```yaml
flags:
  detectors:
    critical_port:
      enabled: true
      scope:
        hosts: ["203.0.113.0/24"]
        hostsMode: deny
        ports: [22, 3389]
        portsMode: allow
        classification: external
    rule_spike:
      enabled: false
```

Each detector under `detectors` is optional -- an omitted detector keeps
today's default (enabled, unscoped). Within one detector's `scope`, every
field is also optional and independently combines with the others by
**AND**: an event only counts toward that detector if it satisfies every
restriction you've actually set. Within one field (`hosts`, `ports`, or
`rules`), `*Mode` is either `allow` (only listed entries are admitted) or
`deny` (listed entries are excluded) -- never both directions on the same
field at once. `hosts` entries accept a bare IP or a CIDR.

The last five rows below are definitions that had no toggle at all
before v0.3.0: they ran as always-on passes with no name, no switch and
no scope. Giving every evaluated thing the same envelope made them
configurable for the first time, and they appear on the watchers
station alongside the original twelve.

Not every field means something to every detector -- a detector only
consults the axes relevant to how it's keyed:

| Detector | `hosts` + `classification` restrict | `ports` restrict | `rules` restrict |
|---|---|---|---|
| `port_scan` | which source IPs are tracked at all | which distinct ports *count* toward the scan total (not which events are tracked) | -- |
| `activity_spike` | which source IPs are tracked at all | -- | -- |
| `critical_port` | source IP | the effective subset of `criticalPorts` this instance reacts to | -- |
| `distributed_brute_force` | which source IPs count toward a port's distinct-source total | the effective subset of `criticalPorts` | -- |
| `outbound_anomaly` | which source (LAN) IPs are watched | -- | -- |
| `internal_recon` | which source (LAN) IPs are watched | -- | -- |
| `rule_spike` | -- | -- | which rule labels this detector reacts to |
| `repeated_drops` | source IP | destination port | -- |
| `global_spike` | -- (network-wide, not keyed by anything per-source) | -- | -- |
| `low_slow_scan` | which source IPs are tracked at all | which distinct ports *count* toward its own breadth total | -- |
| `off_hours_activity` | which source IPs are tracked at all | -- | -- |
| `device_silence` | -- (a per-configured-device sweep, not keyed by host/port/rule) | -- | -- |
| `unexpected_mail_sender` | which source (LAN) IPs are watched | -- | -- |
| `known_bad_ip` | which source IPs are looked up at all | -- | -- |
| `netclass` | which source IPs are classified at all | -- | -- |
| `reputation` | -- (lookup policy, not a per-event detector) | -- | -- |
| `stale_rule` | -- (a periodic sweep over rule usage) | -- | -- |

`global_spike` and `device_silence` only ever consult `enabled` -- the
former is a single network-wide aggregate, the latter a periodic sweep
over the whole configured device list, neither tied to any particular
host, port, or rule, so scoping either wouldn't mean anything.

## Authentication

The first time MikroView loads with no accounts and no prior decision,
it shows a one-time choice screen instead of the live view: **create
the admin account**. That is the only option -- running without
authentication was removed, and creating an account is the floor. It is
a username and a password, plus the **setup code** from MikroView's own
log (below); the username can't be an email address, and SSO is never
offered in its place. What happens next -- the second step, then
connecting SSO if you use it -- is under [SSO is additive: keep a local
admin](#sso-is-additive-keep-a-local-admin). See
[SECURITY.md](../SECURITY.md) for the full threat-model writeup; this
section is the configuration reference.

```yaml
auth:
  storePath: "/var/lib/mikroview/users.json"
  secureCookie: true
  sessionTTL: 1h
  sessionMaxLifetime: 24h
  tokensStorePath: "/var/lib/mikroview/tokens.json"
  signInsStorePath: "/var/lib/mikroview/signins.json"
  recoveryKeysPath: "/var/lib/mikroview/recovery-keys.json"
  recoveryPepperPath: "/var/lib/mikroview/recovery-pepper.key"
  adminPasskey: required   # or optional; leave it out to let publicUrl decide
```

Since v0.7.0 sign-in is handled by the [gauntlet](https://github.com/tomlawesome/gauntlet)
library, which MikroView shares with the author's other projects. Most of
what follows is its behaviour, described here as MikroView uses it.

- **`storePath`** — where accounts are persisted, as a small file
  (usernames, Argon2id password hashes, hashed recovery codes and each
  account's authenticator-app secret). Defaults to
  `/var/lib/mikroview/users.json`, which the Dockerfile creates and owns
  -- no configuration needed for the zero-config case. Mount a volume
  over `/var/lib/mikroview` if you want the decision (and any accounts)
  to survive container recreation, not just process restarts -- see
  `deploy/docker-compose.yml`.

  **Sealed under `history.keyFile`, and a key is required (#853 rule 6
  ended, #1202).** From v0.7.0 this file is encrypted and tamper-checked
  with the same key as the event history, on the file backend and on
  Postgres alike, and MikroView does not start without a key
  ([CFG-0083](#cfg-0083)). It is not plain JSON any more, so do not edit
  it by hand: change accounts from the web interface or the
  command-line tools, and keep a copy of the key with your backups of the
  data (never inside the data directory). Passwords and recovery
  codes are kept only as one-way hashes, but the authenticator-app secret
  cannot be: MikroView has to read it back to check a code. That is why
  the file is sealed (see [SECURITY.md](../SECURITY.md#data-handling)). A file sealed under a
  different key, or damaged, stops MikroView starting; it is never read
  as "no accounts", so the create-account screen does not reappear.
  A plaintext file from an earlier keyless release is refused, never
  sealed in place -- see [the state
  store](#the-state-store-sealed-under-the-key-853-1202).
- **`secureCookie`** — sets the session cookie's `Secure` flag. On by
  default, matching [TLS](#tls) being on by default -- there's no other
  kind of connection to have a session on. Only turn this off if you've
  also set `tls.enabled: false`, or sessions won't work at all.

  With it on, the cookie is named `__Host-mikroview_session`. The
  `__Host-` prefix tells a browser to accept the cookie only if it is
  `Secure`, has no `Domain` attribute and covers the whole site, so a
  neighbouring subdomain cannot overwrite it. It is also `HttpOnly` and
  `SameSite=Lax`. With it off the name is `mikroview_session`. The env var is `MIKROVIEW_AUTH_SECURE_COOKIE`.

  Setting it to `false` while `tls.enabled` is `true` stops MikroView
  starting, with [CFG-0021](#cfg-0021) — the cookie would be sendable
  over a plain connection the deployment has otherwise ruled out.
- **`sessionTTL`** — the idle timeout: a session's expiry slides forward
  on each authenticated request, so this is "how long you can go without
  activity before needing to log in again," not a fixed session
  lifetime. **One hour by default, and one hour at most.**
- **`sessionMaxLifetime`** — the longest a session can live from the
  moment you signed in, however often you use it. **24 hours by default,
  and 24 hours at most.** The env vars are `MIKROVIEW_AUTH_SESSION_TTL`
  and `MIKROVIEW_AUTH_SESSION_MAX_LIFETIME`.

  **A longer setting is cut down to the limit, silently.** Before v0.7.0
  the defaults were 24 hours idle and 7 days in total, and a config file
  written then still says so. MikroView starts anyway, with no warning,
  and uses 1 hour and 24 hours. A `sessionMaxLifetime` of `0`, which used
  to mean no ceiling, is cut to 24 hours as well. The limits are the
  ones NIST SP 800-63B-4 sets for a session protected by two factors, and
  the sign-in library will not exceed them. In practice everyone signs in
  at least once a day. A zero or negative `sessionTTL` is still refused
  ([CFG-0020](#cfg-0020)).
- **`tokensStorePath`** — where [API tokens](#api-tokens-read-only) are
  persisted, as a small file (names + SHA-256 hashes, never the raw
  bearer values), sealed under the key like the accounts. Defaults to
  `/var/lib/mikroview/tokens.json`. Unlike `storePath`, this really is
  optional: a deployment that never creates a token doesn't need it.
- **`signInsStorePath`** — the sign-in history: every sign-in attempt,
  sealed under `history.keyFile` like the accounts. It is recorded from
  v0.7.0; a page to read it is planned (#1442). Defaults to
  `/var/lib/mikroview/signins.json`. The env var is
  `MIKROVIEW_AUTH_SIGN_INS_STORE_PATH`.
- **`recoveryKeysPath`** and **`recoveryPepperPath`** — the hashed
  [recovery keys](#recovery-keys) and the secret mixed into them. The
  keys file is sealed under the key like the other stores. The pepper
  file is deliberately kept apart from it; see
  [SECURITY.md](../SECURITY.md#authentication).
- **`adminPasskey`** — whether every admin must hold a passkey.
  `required` holds an admin who has none at a passkey enrolment screen
  (every other request is refused with a 403 until they have registered
  one); `optional` lets an admin use any second factor. A user or viewer
  is never held by this rule. Left unset, MikroView works it out:
  **`required` when `publicUrl` is an https address on a domain name**,
  `optional` otherwise, because a browser can only make a passkey for a
  domain name (see [Public URL](#public-url-publicurl-optional-for-passkeys)).
  `required` without such a `publicUrl` stops MikroView starting
  ([CFG-0023](#cfg-0023)); an unknown value does too
  ([CFG-0022](#cfg-0022)). `required` with a host that is not a full
  domain name, such as `https://nas`, stops it as well, with an error that
  carries no CFG code. While the rule is `required`, an admin cannot
  remove their last working passkey. The env var is
  `MIKROVIEW_AUTH_ADMIN_PASSKEY`. **If you set `publicUrl` to a domain
  name and have not set this, an admin without a passkey meets the
  enrolment screen at their next request after upgrading to v0.7.0.**

### The setup code

Creating the first account needs a one-time **setup code** that
MikroView prints to its own log when it starts with no accounts (#1415).
Knowing MikroView's address is not enough to become its admin: you also
need to be able to read its log, which means access to the machine or
container it runs on. It is one warning line from the `auth` component:

```
18:43:44 WARN  auth        │ no account exists yet -- create the first admin with setup code ABCD-EFGH-JKLM-NPQR (valid until an account exists or this process restarts)
```

For a container started by `install.sh` (named `mikroview` unless you
set `MIKROVIEW_CONTAINER`):

```sh
docker logs mikroview | grep 'setup code'
```

With the bundled `deploy/docker-compose.yml`, from the directory
holding it:

```sh
docker compose logs mikroview | grep 'setup code'
```

Running the binary directly, it is on standard output. Type the code
into the create-account screen -- with or without the dashes, in either
case.

- **It works once.** As soon as any account exists the code stops
  working, and the screen goes away.
- **It lasts until MikroView restarts.** The code is held in memory
  only, never written to disk, and MikroView never prints it again. Lost
  it? Restart MikroView and read the new one -- the old one is dead.
- **Wrong guesses count against the sign-in limit.** Guesses come from
  the same per-address budget as sign-in attempts, so after a handful
  the address has to wait before trying again, and each wrong code puts
  a warning in the log naming the address it came from.
- **It needs `log.level` at `warn` or below** (the default is `info`).
  At `error` the line is not printed, and nobody can create the first
  account until you lower it and restart.
- **SSO can't create the first account.** While no account exists the
  SSO sign-in routes answer "setup required"; create the local admin
  with the code first, add its second step, then connect SSO from the
  account menu's **Use single sign-on** -- see [SSO is additive: keep a
  local admin](#sso-is-additive-keep-a-local-admin).

**A setup code when you weren't expecting one means MikroView has no
accounts.** On a deployment that already had them, that is not a fresh
install: a deleted or emptied accounts file, a wrong `auth.storePath`
(or a volume that didn't mount, so the default path is empty), a
Postgres DSN pointing at the wrong database, or a restore that left the
accounts out. Don't create a new admin over it -- stop MikroView, find
out where the accounts went, put them back (from a [backup](#backing-up-and-restoring)
if you need to), and restart. The code only matters to someone who can
read the log; it does not open anything by itself.

**Once you create the account**, every request except `GET /api/healthz`
and the login/session endpoints requires a valid session, permanently,
from then on. Whoever completes the form, with the setup code, becomes
the admin.

**Until then, MikroView serves nothing else.** There is no "run it
without a login" option. An earlier version had one, and it was removed:
an open MikroView shows anyone who can reach it which of your hosts are
being scanned, which rules are firing, which ports are under pressure,
and which accounts exist. That is a map of your network, and "it's only
for five minutes while I try it out" is exactly how a deployment ends up
open for a year. Creating an account is one form.

> Upgrading from a version that let you run without a login? See
> [CHANGELOG.md](../CHANGELOG.md) for what to do.

### Too many wrong guesses: lockout, address bans and the unlock code

Repeated failures are met in stages. Each stage counts wrong passwords
and wrong second-factor codes alike.

- **5 failed attempts within 5 minutes lock the account for 5
  minutes.** Each further lockout lasts three times as long as the one
  before (5, then 15, then 45 minutes) up to an hour. While it lasts,
  even the right password is refused with a 429. A lockout is written to
  the account, so it survives a restart. A browser the account already
  uses (it carries a `gate_known_browser` cookie, kept 45 days) has a
  budget of its own, so a stranger guessing cannot lock the owner out of
  their usual browser.
- **5 wrong second-factor codes in a row** (after the right password)
  make the account choose a new password at its next sign-in, since
  someone who got that far knew the password.
- **50 failed attempts in a row, with no successful sign-in between,
  disable the account's sign-in for 24 hours.** It lifts itself after
  that, or another admin can lift it sooner: in Settings, under people,
  press **unlock** on that person's row and enter your own password. The
  same button ends a lockout early. Choosing a new password does
  not lift it; an admin resetting the password does, and so does
  `mikroview -recover-admin-account` for the admin.
- **100 failed attempts from one address within 24 hours ban that
  address for 24 hours.** This count is kept in memory only, so a restart
  clears it.

**If the disabled account is the only admin,** nobody is left to lift it.
So when MikroView starts and finds the admin disabled with no other admin
able to help, it prints a one-time **unlock code** as a warning line from
the `auth` component, the same place the [setup code](#the-setup-code)
appears:

```
18:51:20 WARN  auth        │ sign-in for the admin account "alice" is disabled after 50 failed attempts in a row, and no other admin can unlock it -- lift the disable with unlock code ABCD-EFGH-JKLM-NPQR (valid until the account is unlocked or this process restarts; the admin then signs in with their existing password and second factor). Without it the disable lifts itself 24h0m0s after it began
```

Find it the same way as the setup code, with `grep 'unlock code'`. There
is no screen for it in the web interface; send it to the API, using the
username and code from the log line (the `X-Requested-With` header is
the same CSRF guard every write request carries):

```sh
curl -X POST https://mikroview.example.com/api/auth/unlock \
  -H 'Content-Type: application/json' \
  -H 'X-Requested-With: mikroview' \
  -d '{"username": "alice", "unlockCode": "ABCD-EFGH-JKLM-NPQR"}'
```

- **It only lifts the disable.** It does not sign anyone in or change the
  password or second factor: the admin then signs in as normal, and the
  count of lockouts starts again from zero.
- **It works once, and only until MikroView restarts.** It is held in
  memory, never written to disk, and stops working the moment the
  disable is lifted by any means. It is made only when MikroView starts,
  so if there is no code in the log, restart MikroView to get one.
- **Wrong guesses count** against the sign-in limit for the address they
  come from, as for the setup code. Every refusal looks the same.
- Like the setup code, it needs `log.level` at `warn` or below.

### Sign-ins from a new browser or country

When someone signs in from a browser or a country their account has not
used before, MikroView **holds** the sign-in, even if the password and the
code were right. A stolen password is then not enough on its own. There is
no setting to turn this off.

MikroView remembers the last three browsers each account signed in from,
each for 45 days after its last sign-in, and the last three countries, each
for 90 days. A browser is recognised by a cookie, so these count as new:

- a private window, or a browser whose cookies were cleared;
- the same browser on a different address for MikroView, such as its IP
  address instead of its name;
- a browser not used to sign in for 45 days, or pushed out by three newer
  ones.

The country comes from [MikroView's country data](#geoip-country-flags-optional).
Addresses on your own network have none, so there only the browser counts.

**An account with nothing remembered is not held.** That is a new account,
or one whose password an admin has just reset, or one that has just signed
out everywhere. After `-restore` or `-forget-browsers`, it is every account.

#### Getting past it

- **A passkey.** Signing in with a passkey as the second step is never held.
  If you used an authenticator code and also have a passkey, MikroView asks
  for the passkey and then lets you in.
- **An admin.** In Settings, under people, the person's row says **sign-in
  held**, with the time, the browser and the country if it is known. Check
  with the person that it was them. Then press **allow next sign-in** and
  enter your own password. The person signs in again within ten minutes,
  from any browser or place. It works once.
- **A browser you have used before.** Sign in from there as usual.
- **An escape code, if you are the only admin who could act.** MikroView
  writes a one-time code to its log when it holds you, as a warning line
  from the `gate` component:

  ```
  18:51:20 WARN  gate        │ sign-in for the admin account "alice" from 192.0.2.10 was stopped by the unusual-sign-in policy (refused, or held for a code or passkey), and no other admin can act -- let that attempt through with escape code ABCD-EFGH-JKLM-NPQR (valid 15 minutes, in the browser that was refused; it then signs in with the password and second factor it already proved)
  ```

  Find it with `grep 'escape code'`, then choose **Have an escape code from
  MikroView's log?** on the sign-in screen you were held at. The code works
  once, for 15 minutes, and only in that browser. Restarting MikroView ends
  it. Wrong codes count as failed second steps. Like the setup code, it
  needs `log.level` at `warn` or below.

#### With single sign-on

Sign-ins through your identity provider are held in the same way, and a
passkey or an admin lets them through. MikroView never writes an escape code
for one: an admin who also has a MikroView password should sign in with that
instead, and gets a code if that is held too.

#### The first sign-in after updating

Updating restarts MikroView, so everyone signs in again. Use a browser you
already use for MikroView and nothing changes: versions from v0.7.0 on have
been remembering them. Coming straight from v0.6 or older, nothing is
remembered yet, so the first sign-in is not held.

#### If no one can let you in

Two commands make MikroView forget the browsers and countries it remembers
for an account, so its next sign-in is not held. Both need access to the
machine MikroView runs on and a [recovery key](#recovery-keys):

- `mikroview -recover-admin-account`, which also sets a new admin password;
- `mikroview -clear-second-factor <username>`, which also removes the
  account's second step. Use this one for an admin who signs in through SSO
  only.

A third, `mikroview -forget-browsers`, does it for every account at once.
Three things under way end with it, on any account: a second step that was started
but not confirmed, an admin's **allow next sign-in**, and the hold on a sign-in
that was stopped earlier. Nothing else changes.
It needs access to the machine but no recovery key:
everyone still signs in with their password and second step. It is for
[going back to an older copy of the data](upgrades.md#signing-in-after-going-back).

### Choosing a password: what is refused, and the password-list fetch

A new password (at sign-up, on a change, or after a reset) is refused if
it is on a list of the 10,000 most common passwords, or if it is the
username, or "mikroview", with different capitals, punctuation or digits
around it. Existing passwords are not re-checked until they change.

MikroView checks this against a list of **hashes** of those passwords (SHA-1,
built from [Have I Been Pwned](https://haveibeenpwned.com)'s public
Pwned Passwords data, which carries no licence terms). It never sends a
password, or any part of one, to Have I Been Pwned or to anyone else: that
online check is switched off.

**This is an outbound fetch MikroView makes by itself.** The list is
refreshed so a password that becomes common after your release was built
is still caught. In plain terms:

- **What:** a signed list of about 410 KB. First MikroView asks for the
  list's small checksum file; if it has not changed since the last
  check, nothing else is downloaded. Otherwise it downloads the list and
  its signature.
- **From where:** the public GitHub release `pwned-top10k-current` of the
  gauntlet library
  (`https://github.com/tomlawesome/gauntlet/releases/download/pwned-top10k-current/top10k.txt`,
  with `.sha256` and `.sig` beside it). GitHub answers file requests by
  redirecting to its own download host; MikroView follows https
  redirects only.
- **How often:** once at start-up and then about once a day.
- **What it sends:** an ordinary https request, and nothing of yours in
  it: no password, no username, no installation identifier. As with any
  web request, GitHub sees your server's public address.
- **What it accepts:** a new list only if its checksum matches, its
  signature verifies against a key compiled into MikroView, and it is
  newer than the one in use. Anything else is ignored.
- **Where it is kept:** the newest verified copy is kept in
  `password-list/` inside the data directory (not sealed: the list is
  public), and read again at the next start before any fetch.
- **Offline:** if the fetch fails -- no outbound access, GitHub
  unreachable, a bad signature -- MikroView logs one warning from the
  `passwordlist` component, and carries on with the list it has, which is
  at least the one built into the release. Start-up never waits for it
  and never fails because of it. A data directory MikroView cannot create
  `password-list/` in does stop start-up, naming the directory.
- **Switching it off:** there is no setting for it. To stop the request,
  block outbound https from MikroView to `github.com` at your firewall.

### Backing up and restoring

```sh
mikroview -backup /secure/place/mikroview-backup.json.gz
mikroview -restore /secure/place/mikroview-backup.json.gz
```

Neither command needs the [files holding notification and sign-in
secrets](#secrets-in-files), so you can restore on a new machine before you
put them back. MikroView itself does not start without them.

One gzipped file holding every store: accounts, API tokens, recovery-key
digests, flags, rule usage, detector settings, entities, the MAC
registry, the audit log, the event-buffer size an admin set from
Settings (`store.settingsStorePath`), the watchlist, watchlist
suggestions, the watchlist match log, the data directory's schema
number (`schema.json`, #1238 / #1244) — so a restore comes back stamped
at the schema it was actually taken at, rather than reading as a fresh,
unmigrated install and re-running migrations that already landed — and
the router-backup vault (`backup.vaultDir`, #394) — every generation
still encrypted exactly as it sits on disk, so a restore never needs the
retention key to move it.

The match log travels as plain JSON lines in the backup, like every other
store's plain JSON, and is sealed again under the restoring deployment's
key (#1452, #1470), so a v0.6 backup still restores; a torn line left by
a crash under v0.6 is left out and reported in the log, as v0.6 itself
skipped it. Both `-backup` of an
install with a match log and `-restore` of a backup carrying one need
`history.keyFile`, and stop with nothing changed without it.

`-restore` needs the key for every other store too: they are only ever
written sealed. Without `history.keyFile` it stops with nothing changed,
`-force` or not; mount the key and run the same command again. Only a
backup holding nothing but the router-backup vault (already encrypted) or
the schema number restores without one.

Three things are deliberately left out:

- **The TLS certificate and key material** (`tls.storePath`) — a
  directory of generated key material, not a single document like every
  store above, and restoring it onto a different host is more likely to
  be wrong than right (different hostname/IP SANs, a CA nothing there
  has trusted yet). It regenerates on its own the next time MikroView
  starts without it.
- **The recovery pepper** (`auth.recoveryPepperPath`) — the secret mixed
  into every recovery-key digest. Keeping it out means a stolen backup
  carries the digests and nothing able to verify them against.
- **The country data cache** (`geoip.cachePath`) — somebody else's
  public databases, which the next refresh downloads again. The API
  keys that fetch them are in the backup, inside the settings store and
  still sealed under `history.keyFile`.

**It contains your credentials.** That is deliberate — a backup that
leaves them out cannot restore a working system, and you would find that
out during a disaster. So treat the file exactly as you would the data
directory. MikroView writes it `0600`, refuses to overwrite an existing
file, and refuses to write into a world-readable directory unless you
pass `-force`.

With `-force`, the earlier backup is replaced only once the new one is
complete, so a failure leaves the earlier one as it was. If the name
you give is a link, the backup goes into the file the link points at
and the link stays a link; if that file does not exist yet it is
created, as long as its folder exists. A link made by a different user,
other than root, is refused: check where it points, then give that
file's name instead. Replacing a backup needs a temporary file in the
same folder, so a single file mounted into a container on its own
cannot be replaced: mount the folder that holds it, or choose another
name.

**Restoring never half-happens.** The file is fully parsed and checked
before anything on disk is touched, and each store is written to a temp
file and renamed into place. A corrupt or truncated backup leaves your
existing state exactly as it was — which matters most for the accounts
file, where the alternative to "unchanged" is "locked out".

`-restore` refuses to overwrite stores that already exist unless you pass
`-force`. Copy the data directory somewhere safe first if you want a way
back to what's on it now — `-restore` does not do that for you.

If the backup holds accounts, `-restore` also makes MikroView forget the
browsers and countries they remember, so that nobody is
[held as a new browser](#sign-ins-from-a-new-browser-or-country) at their
first sign-in afterwards. That first sign-in is not checked for a new browser
or country.

**Peak memory tracks the backup you actually have, not a worst case you
don't.** A restore holds the decompressed envelope in memory before
writing anything to disk, so peak memory is roughly the envelope's
decompressed size — for a handful of routers with real RouterOS exports,
that's tens of MiB. Anything claiming to decompress to more than
`internal/backup.MaxDecompressed` (~6.5 GiB) is refused outright; that
figure is a ceiling on what a hostile file may claim, sized for far more
routers and generations than this product targets, not a memory budget
real restores approach.

> **Using Postgres?** These commands refuse, on purpose. Back up the
> database with `pg_dump` or your provider's snapshots — see
> [CHANGELOG.md](../CHANGELOG.md) and the migration section above.

### Moving the data directory

**Changed your mind about a bind mount versus a named Docker volume?**
`-migrate-data` copies the data directory to wherever you point it —
bind mount to volume, or volume to bind mount — so you don't hand-copy
files and risk getting the ownership wrong.

```sh
mikroview -migrate-data <destination-directory> [-force]
```

**Stop MikroView first.** Then run the image with the old location
mounted where it always is, the new one mounted at
`/var/lib/mikroview-migrate`, and your whole `mikroview/` folder mounted
read-only at `/etc/mikroview`, as Compose does. That folder holds
`config.yaml` and the history key (`keys/history.key`), and the copy cannot
open the sealed stores without the key. If your key is somewhere else
(`history.keyFile`), mount that file too (never inside the data directory).

```sh
# Named volume -> bind mount. /path/on/host/new-data must exist and be
# owned by uid 1000 first -- see "Ownership" below.
docker run --rm \
  -v mikroview-data:/var/lib/mikroview \
  -v /path/on/host/new-data:/var/lib/mikroview-migrate \
  -v /path/to/mikroview:/etc/mikroview:ro \
  ghcr.io/tomlawesome/mikroview:latest \
  -migrate-data /var/lib/mikroview-migrate

# Bind mount -> named volume, the other direction. mikroview-data-new
# does not exist yet; Docker creates it, already owned correctly.
docker run --rm \
  -v /path/on/host/data:/var/lib/mikroview \
  -v mikroview-data-new:/var/lib/mikroview-migrate \
  -v /path/to/mikroview:/etc/mikroview:ro \
  ghcr.io/tomlawesome/mikroview:latest \
  -migrate-data /var/lib/mikroview-migrate
```

**Use `/var/lib/mikroview-migrate`, not a path of your own choosing.**
The image ships that directory owned by uid 1000 for exactly this job.
Docker copies a fresh named volume's ownership from whatever the image
has at the mount point, so a new volume mounted anywhere else — `/mnt`,
`/data`, anything the image never created — arrives owned by root, and
MikroView cannot write a single byte into it.

Once the copy is done, the destination becomes the deployment's normal
`/var/lib/mikroview` mount: change the `volumes:` line in your compose
file to name the new volume or host directory, and start MikroView
again. Nothing in the running deployment ever mounts
`/var/lib/mikroview-migrate`.

**The new path does not have to match the old one.** Each sealed store
file is bound to its store's name, not to where it sits (#1450), so a
data directory copied to a different path -- a bare-metal install, or a
config naming a new directory -- starts there, as long as the config
names the new paths and the same `history.keyFile` key is in place.
What is still refused at start-up, naming the store: a file not made
with your key (forged, edited or plaintext), and one store's file put
in another store's place. A file written by a release before v0.7.0 is
bound to its old configured path: start v0.7.0 once at the old path first
(each such file is re-sealed the new way when MikroView opens it, and
the log says so once per file), then move it.

**What moves.** Everything under the data directory — the same list as
[backing up](#backing-up-and-restoring) — plus three things that section
deliberately leaves out:

- **The TLS store** (`tls.storePath`) — this is the same host keeping
  the same identity, so there's no reason to make every browser and
  every router re-trust a new certificate, the way there would be if the
  data were landing on a different host.
- **The recovery pepper** (`auth.recoveryPepperPath`) — leaving it
  behind would silently invalidate every recovery key you've handed out.
- **The Postgres adoption marker** — without it, a Postgres deployment
  would come back up reading the empty JSON files and show a first-run
  setup screen to whoever gets there first.

Backing up excludes these because a backup travels to a different host,
where the same certificate and pepper are the wrong thing to restore. A
migration never leaves the host, so carrying them across is exactly
right.

**Ownership.** MikroView creates every file on the destination itself,
so the copy ends up owned by the user MikroView runs as (uid `1000` in
the shipped image) with no `chown` step afterwards. A named volume needs
nothing — Docker hands it to the container on first use. A bind-mount
destination on the host has to be writable by that uid *before* you run
the command, or it refuses before copying anything, naming the uid, the
directory's current owner, and the exact `chown` to run.

**Nothing is deleted.** This is a copy — the source is untouched until
you remove it yourself:

1. Check the summary it prints.
2. Stop MikroView.
3. Point the deployment's mount at the new location.
4. Start it, and sign in.
5. Once you're satisfied, delete the old directory.

The old directory still holds your accounts and recovery-key digests, so
delete it once the move is confirmed rather than leaving it lying
around.

**Verification.** Every file is hashed as it's written, then re-read and
re-hashed off the destination, and each store is opened to prove
MikroView can actually read and write it there — not just that the bytes
match. A failure at any point leaves the source untouched.

`-migrate-data` refuses:

- a destination that isn't empty, unless you pass `-force`
- a destination inside the source directory, or the source inside the
  destination
- a symlink or other special file anywhere in the data directory
- (a warning, not a refusal) a store configured outside the data
  directory — it's on a different mount, so it is **not** moved, and the
  new deployment needs it mounted there too

> **Using Postgres?** Unlike `-backup`/`-restore`, this one doesn't
> refuse. Most of what moves is unused on a Postgres deployment, but
> it's still worth running for the TLS store, the recovery pepper and
> the adoption marker, which live on the data directory whatever the
> backend — the database itself is untouched.

### Adding and removing people

Open **Settings** and its
**"who may look in"** door. Only the admin sees this door -- it's
absent entirely for anyone else, not shown read-only.

![Settings' people door, showing the admin account and one ordinary user](screenshots/engine-room-people-door.png)

Press **+ Let someone in**, type a username and password, press **Let
them in**, and the account appears in the list. The username can't be an
email address — see [SSO is additive: keep a local
admin](#sso-is-additive-keep-a-local-admin) for why MikroView keeps its
own names clear of the ones identity providers send. Everyone added here gets an ordinary account: admin-only
pages are simply absent from their navigation, with one exception --
they can open Settings and read it, but every control there is
missing rather than greyed out, so they still can't change settings,
manage accounts, or create API tokens.

**Remove** deletes an account. That person is signed out straight away,
on any device, and any API tokens they created stop working at the same
moment.

The admin account has no Remove button -- it is marked **console-only**
instead. The first account you create is the admin, and handing that
role on is a command-line step (see below). An admin can also make
further admins through the API, but that needs their password and a
current second factor, and this screen does not offer it — so nobody
who gets hold of an admin's browser session can take ownership of your
deployment or lock you out of it.

A row also carries an **authenticator app** tag once that person has
turned one on, and a **passkeys** tag counting how many they have
registered. Beside each sits a **clear authenticator app** or **clear
passkeys** button, for when the phone or the key is lost and they still
have their password -- never on your own row, since that would let a
signed-in admin remove their own second step with nothing to stop them.
Clearing one kind leaves the other standing. See
[docs/authenticator-app.md](authenticator-app.md) for setting one up and
every way to recover from a lost phone, including the console command
for an admin locked out of their own.

When someone cannot sign in, their row says why and has the button that
lets them back in. Each button asks for your own password:

| Tag | What happened | Button |
|---|---|---|
| **locked** | too many failed sign-ins; lifts itself at the time shown | **unlock** |
| **sign-in disabled** | 50 failed sign-ins in a row; lifts itself after 24 hours | **unlock** |
| **sign-in held** | everything entered was right, but the browser or country is new | **allow next sign-in** |
| **allowed until** 14:47 | you allowed their next sign-in, and they have not used it yet | none needed |

Unlocking does not allow a held sign-in, and allowing one does not unlock.
Your own row shows its tags but has neither button. See
[Too many wrong guesses](#too-many-wrong-guesses-lockout-address-bans-and-the-unlock-code)
and [Sign-ins from a new browser or country](#sign-ins-from-a-new-browser-or-country).

### Connecting your account to SSO

If your deployment has SSO set up, you can switch your own account over
to it: open the account menu at the bottom of the rail (click your
username) and choose **Use single sign-on**. You'll be sent to your identity provider
to sign in, and when you come back the account uses SSO from then on.

**Unless you are the admin, this deletes your MikroView password and
second factor, and can't be undone from MikroView.** After connecting:

- You sign in through your identity provider only.
- If you lose access to that provider, MikroView can't recover the
  account for you.

**The admin is the exception: it keeps its password and its second
factor.** The admin is the break-glass account: a provider outage with
no local way in locks everybody out rather than one person — so for
that account SSO is an extra way in rather than a replacement, and the
dialog says so instead of warning about a deletion that does not
happen. See [SSO is additive: keep a local
admin](#sso-is-additive-keep-a-local-admin).

- You stay signed in on the browser you did it from. Anywhere else
  you're signed in gets signed out.

There's deliberately no halfway state where both your old password and
SSO work. Keeping the password alive would leave the weaker way in
open on an account that was supposed to have moved past it.

If that SSO identity is already connected to someone else's account,
the attempt is refused and nothing changes.

### Handing admin to someone else

Only from the command line, and only with a recovery key:

```sh
mikroview -transfer-admin
```

It tells you who currently holds admin and asks for a recovery key.
Then it lists the other accounts, numbered, and you pick one:

```
Admin is currently "alice".
Recovery key: ····

Transfer admin to:

   1) bob
   2) carol   (signs in via SSO -- mikroview cannot recover this account)

Choose 1-2, or anything else to cancel:
```

You don't need to know the exact username in advance, which matters
because the usual reason to run this is that you can't sign in to look
it up.

**Backing out here costs nothing.** Your recovery key isn't spent until
the transfer actually happens, so cancelling at the list — or at the
SSO warning — leaves your existing keys working. That's deliberate: a
key that got used up by a cancelled command, or by a mistyped one, would
mean three false starts locks you out for good.

It's safe to leave the key valid because typing it doesn't expose it.
It isn't echoed as you type, isn't accepted as a command-line argument,
and is never written to the log — so a key you presented and then didn't
use hasn't been left lying anywhere.

If you already know the username, pass it and skip the list:
`mikroview -transfer-admin bob`.

Once it's done you get a replacement set of keys, handed over the same
way as `-generate-recovery-keys` below. The previous admin becomes an
ordinary user — their account isn't deleted.

If the person you're handing it to signs in through SSO, you're warned
before the key is asked for: MikroView won't be able to recover that
account itself if they ever lose access, because it holds no password
for them.

### Recovery keys

Recovery keys are the second thing — besides access to the machine
itself — needed to recover or transfer the admin account. They're
created once, handed over once, and stored hashed:

```sh
mikroview -generate-recovery-keys
```

You get three. Any one of them works, and using one replaces all three,
so treat them as one key with two spares — they're there in case a
printout smudges or a paste goes wrong, not as three separate uses.
Keep them somewhere safe, such as a password manager.

**Run this with `docker compose exec`, not `docker compose run`:**

```sh
docker compose exec mikroview /mikroview -generate-recovery-keys
```

The reason is that in a container, whatever the main process prints goes
into the container log — kept on disk, and usually shipped off to a
central log system. A recovery key sitting there is an admin takeover
for anyone who can read your logs. `docker exec` runs inside the
container that's already going, and its output isn't logged; it goes to
your terminal and nowhere else.

MikroView checks which one you used and refuses to print if it's the
wrong one, so you can't get this wrong by accident. The same applies to
`-recover-admin-account` and `-transfer-admin`, which also show you a
fresh set when they finish.

Not using containers? Then your terminal is just a terminal and the
command works as-is.

The keys are never written to a file. You are shown them once, and that
is the only copy — get them into a password manager before you type
`saved`.

You can't regenerate them while a set exists — that would let anyone
with access to the machine mint themselves a fresh key and walk straight
through the gate. They rotate automatically after each use instead.

### Resetting someone's password

Somebody has forgotten their password, or you think someone else has
learned it. You reset it from the web interface, and MikroView gives you
a one-time code to hand over. **MikroView never sends email** — it holds
no address for anyone, so there is no reset link and nothing to send one
to. You are the delivery mechanism.

Settings → **people** → **reset password** on their row. Clicking it
once arms it, clicking again does it, and a dialog then shows a code
like `K7RM-4TQD-9WXF-3HJP`. Copy it, or read it out: the alphabet has no
`0`, `O`, `1` or `I` in it, so there is nothing ambiguous to dictate.

Give it to them **in person or over a call you trust**. It is a password
for the next 24 hours, so a chat message that sits in someone's history
is the wrong channel.

What the reset does the moment you confirm it:

- their old password stops working — you do not wait for them to act;
- they are signed out everywhere, on every device;
- the code works once, or for 24 hours, whichever comes first;
- **the code is shown once.** MikroView stores only a hash of it and
  cannot show it again. Lost it? Reset again — that mints a new code and
  kills the old one.

They then type their own account name and the code where the password
normally goes. MikroView lets them in, shows them **Set a new password**
and nothing else until they have chosen one — no part of the app is
reachable in between. Once they do, the code is finished with and they
carry on as normal.

Two accounts you cannot do this to:

- **your own.** Change it from the account menu if you still know it, or
  use `mikroview -recover-admin-account` from the console if you do not
  (see below). That keeps the admin account out of this path
  entirely — no one can mint themselves a credential for it.
- **an account that signs in through SSO only.** Its password belongs to
  your identity provider; reset it there.

The reset is recorded in the [audit log](#audit-log-admin-action-accountability-optional)
— who reset whom, and when the code expires. The code itself is never
written down anywhere: not the audit log, not MikroView's own logs, not
the accounts file.

### Recovering the admin account

If you can't sign in as the admin, you get back in from the command
line, not from the web interface -- so being locked out of MikroView
doesn't stop you fixing it. You need two things: access to the machine
(or container) MikroView runs on, and one of your recovery keys.

```sh
mikroview -recover-admin-account   # asks for a recovery key, then a new password
```

It asks for the recovery key first. If the key is wrong, nothing
changes and no key is used up. If it's right, you're asked for a new
password twice (it isn't shown as you type, and it's never passed as a
command-line argument, so it stays out of your shell history).

Once the password is set, you get a **new set of recovery keys**, shown
the same way as above. The old
ones stop working as soon as you confirm you've saved the new ones -- so
save them before typing `saved`. If anything goes wrong at that point,
your original keys stay valid.

Changing the password signs out that account everywhere immediately,
including on an already-running server. You don't need to restart
MikroView.

The command also forgets the browsers and countries MikroView remembers
for the admin, so the sign-in that follows is not
[held as a new browser](#sign-ins-from-a-new-browser-or-country).

Two things this command deliberately won't do:

- **It only recovers the admin account.** Other people's accounts are
  managed by the admin from the web interface.
- **It can't help if the admin signs in through SSO only.** There's no
  password for MikroView to reset -- reset it at your identity
  provider, or use `-transfer-admin` to move the admin role to an
  account that does have a MikroView password. If it is MikroView that
  holds their sign-in, `mikroview -clear-second-factor <username>` forgets
  the remembered browsers.

If you have no recovery keys yet (your deployment predates them), run
`mikroview -generate-recovery-keys` once, on a terminal, and store what
it prints.

**A corrupt or unreadable accounts file refuses to boot, rather than
silently reopening.** If `auth.storePath` points at a file that exists
but can't be loaded, MikroView exits immediately with an error rather
than falling back to an empty, zero-account state -- the same state a
genuine fresh install starts from, which would otherwise mean a lost or
corrupted accounts file silently presents the first-run setup screen to
whoever loads MikroView next, indistinguishable from a real fresh
install in both behavior and the logs. A missing file (no persistence
configured, or a genuine first-ever boot) is unaffected and boots
normally either way -- only a file that exists but won't open triggers
this: damaged, or sealed under a different key than the one mounted now
(the accounts file is sealed under `history.keyFile`, so the usual cause
of the second is a key that was replaced or lost; put the right key back). The startup error names the exact path; restore it from a backup
if you have one, or move/delete it and restart to consciously re-arm
the first-run setup screen -- container/host access is the trust
anchor here, the same as the recovery commands above, so there's no
separate CLI mode for what `mv`/`rm` already does.

## API tokens (read-only)

For a separate service to pull MikroView's data over the network with
no browser involved -- e.g. a companion OpenCanary-dashboard project
cross-referencing incidents against MikroView's event/flag history -- a
session cookie doesn't work: there's no login flow to hold one. API
tokens are a long-lived bearer credential for exactly that case,
admin-created from Settings' **"which machines may speak"**
door, or directly via the API
below. **Creating one asks for the admin's own password** (v0.7.0): a
token outlives the session that made it, so a stolen session cookie
alone cannot mint one. A token's value starts `gnt_`, so a secret
scanner can recognise a leaked one; tokens made before v0.7.0 keep
working with the value they have, which has no prefix.

**Scope is deliberately narrow: read-only, five endpoints, nothing
else.** A valid token grants `Authorization: Bearer <token>` access to:

- `GET /api/events`
- `GET /api/flags`
- `GET /api/stats`
- `GET /api/devices`
- `GET /api/matches`

and *nothing* else -- no clearing a flag, no changing a definition, no
managing users or other tokens, regardless of the method or path
requested. This isn't a per-request permission check that a future
handler could accidentally bypass: a bearer-authenticated request is
routed to a completely separate, minimal internal router that simply
has no other handler registered on it, so there is no code path from a
valid token to anything else, structurally rather than by convention.

A token's raw value is shown exactly once, at creation, and is not
recoverable afterward -- only the SHA-256 hash of it is ever persisted
(not Argon2id: that cost exists to slow down guessing a low-entropy,
human-chosen password, and a token's value is already a long random
string, well outside brute-forceable range). Losing the value means
issuing a new token; there's no way to view an existing one again.

**An API token expires after one year.** From v0.7.0 a read-only token
made from the door stops working a year after it was made, and the list
shows its `expiresAt`; an expired token is refused with a 401 and stays
listed until you revoke it. Make a new one before then. Tokens made before
v0.7.0 have no expiry date and stay valid until revoked (or unused for a
year, below). Over the API,
`POST /api/tokens` takes `{"name", "kind", "password"}` and an optional
`"expiresAt"`, either an RFC 3339 time in the future or `"never"`;
leaving it out means one year.

**A token nobody uses is removed.** A daily clean-up deletes any token --
API, ingest or the drop list's key -- that has not been used for a year
(counted from its creation if it was never used), and records each in the
audit log as `token.removed_unused`. A token still in use is kept however
old it is. Revoke it from the same door (or `DELETE /api/tokens/{id}`)
whenever you like.

```sh
curl -H "Authorization: Bearer <token>" https://mikroview.example.com/api/events
```

### Ingest tokens (RouterOS push)

`POST /api/tokens` also accepts `"kind": "ingest"` alongside `"device":
"<name>"` -- a second, entirely separate credential for the RouterOS
push-ingest integration (issue #186), scoped to exactly one router. It
grants the opposite access to a read-only API token above: nothing can
be read with it, and it can only be used at `POST
/api/ingest/routeros`, which an API token in turn cannot reach -- the
same structural, separate-router guarantee, just pointed the other way.
One token per router is deliberate: any RouterOS user holding the
`read` policy can print a script's source, ingest token included, so a
leaked one must only ever be able to speak for the single router it was
issued for. **An ingest token never expires** (a router that stopped
reporting on an anniversary would be a quiet failure); the web interface
asks for that when it makes one, and over the API you send `"expiresAt":
"never"` with the `"kind": "ingest"` request, because leaving it out
gives the one-year default. Like an API token, it needs the admin's
password to create.

What a push feeds, today: host names (a DNS static entry, DHCP lease
hostname, or WireGuard peer comment pushed by the router names that
address everywhere MikroView shows one -- and **RouterOS always wins**
over a label set in MikroView for the same address, so manage
router-known hosts in RouterOS; labels for anything the router doesn't
name are untouched), the pushed firewall rule and NAT tables, served
read-only at `GET /api/routeros/{device}/rules` and `.../nat` in
RouterOS's own display order, and the pushed `/ip address` table at
`.../addresses`, sorted by address. Pushed state is held in memory only
--
never written to disk, never in a backup -- and re-arrives with the
router's next scheduled push, so a MikroView restart costs at most one
push interval of naming/table enrichment and nothing else. Pushed data
never raises, lowers, clears or suppresses a detection: that boundary
is a build-failing test, not a convention.

See [routeros-setup.md](routeros-setup.md#4-push-router-state-for-names-and-rule-lookups-optional)
for the router-side walkthrough -- minting the token, importing
MikroView's certificate, and the script itself, explained line by line.

## Single sign-on (OIDC/SSO)

Optional, additive on top of [local authentication](#authentication) above
-- local login keeps working unmodified whether or not this is
configured. Tested against [Authentik](https://goauthentik.io/), and
works with any standard **self-hosted** OIDC provider (generic
discovery, no Authentik-specific behavior). Multi-tenant public
providers are not supported -- see [Supported providers](#supported-providers).

```yaml
oidc:
  issuerUrl: "https://authentik.example.com/application/o/mikroview/"
  clientId: "mikroview"
  clientSecretFile: /etc/mikroview/oidc-client-secret
  publicBaseUrl: "https://mikroview.example.com"
  scopes: ["openid", "profile", "email"] # this is the default if omitted

  # Which accounts in your directory may sign in. All optional, all
  # default to empty (anyone the issuer vouches for). Every field you
  # set adds a condition, and all set conditions must hold. See
  # "Restricting which accounts in your directory can sign in" below.
  #
  # allowedGroups: ["mikroview-admins", "netops"]
  # groupsClaim: "groups"          # default; Azure often needs "roles"
  # allowedEmails: ["you@example.com"]
  # allowedEmailDomains: ["example.com"]
  # requiredClaims:                # the general form the above are sugar over
  #   some_claim: ["expected-value"]
```

- **`issuerUrl`** — the provider's issuer URL (Authentik: your
  application's **OpenID Configuration Issuer**, found on the
  provider's overview page -- it ends in `/application/o/<slug>/`, not
  just your Authentik host). Empty (the default) means SSO is not
  configured at all -- no separate `enabled` flag, since there's no
  scenario where a fully-populated block should be silently inert.
- **`clientId`/`clientSecretFile`** — from the provider's confidential
  OAuth2/OIDC client registration (see the Authentik walkthrough
  below). `oidc.clientSecretFile` is the path of a file holding the client
  secret; see [Secrets in files](#secrets-in-files). `clientSecret` takes
  the plain value instead, and still works, with a line in the log at every
  start ([CFG-0112](#cfg-0112)). Both can be set in the environment.
- **`publicBaseUrl`** — MikroView's own externally-reachable origin,
  used to build the `redirect_uri` registered at the provider
  (`publicBaseUrl` + `/api/auth/oidc/callback`). Required whenever
  `issuerUrl` is set. Deliberately never inferred from a request's
  `Host` header -- doing so is a known `redirect_uri`-confusion
  vulnerability class. Covers either deployment mode this app
  supports: MikroView's own self-signed TLS on a LAN IP/hostname
  (`https://192.168.1.10:8443`), or fronted by a reverse proxy
  terminating a real domain (`https://mikroview.example.com`).
- **`scopes`** — defaults to `openid`, `profile`, `email` if omitted.
  `openid` is always required regardless of what's listed.

### SSO is additive: keep a local admin

**Your admin account keeps its MikroView password and its second
factor, whether or not you connect it to SSO.** That password-and-factor
pair is the way back in on the day your identity provider is down,
misconfigured after an upgrade, or has lost the admin's directory entry.
MikroView never signs in to your provider on its own behalf, so if the
provider cannot answer, SSO cannot let anybody in.

**A second factor is required on every local account, not just the
admin's.** Once you've set a local password, MikroView won't let a
signed-in session go anywhere except enrolling a second factor (an
authenticator app or a passkey) until one is active — see
[docs/authenticator-app.md](authenticator-app.md). This applies whether the
account is brand new or has existed for a while: an account that somehow
reaches sign-in without a factor is sent straight to enrolment and can't
reach anything else until it has one. The one account this never applies
to is one that signs in through SSO only — your identity provider
already handles that step.

What this means in practice:

- **First run always creates a local admin**, with a username, a
  password and the [setup code](#the-setup-code) from MikroView's log.
  MikroView never offers SSO instead of that, even when SSO is
  configured — the local account is step one either way, and SSO
  sign-in is refused until it exists.
- **Then MikroView asks for a second step.** Every new local account,
  the admin's included, is held at the second-step screen (an
  authenticator app or a passkey) before it can reach anything else —
  see [docs/authenticator-app.md](authenticator-app.md). Once that is
  done, if your OIDC details are already in the config file, open the
  account menu and choose **Use single sign-on**: you are sent to your
  provider, and the identity you sign in with is connected to the admin
  account. It is the same browser and the same signed-in session
  throughout, and MikroView asks for the admin's password again before
  sending you — it compares no email address, and stores none. If the
  details are not there, MikroView says so when the account is created;
  add them, restart, and connect the account from the account menu
  whenever you like.
- **Connecting the admin to SSO keeps its password and its second
  factor.** Afterwards you can sign in either way: through your provider
  normally, or the break-glass path — username, password, and second
  factor — when the provider is unreachable.
- **Everybody else loses both their password and their second factor
  when they connect.** A user or viewer who connects their account
  signs in through your provider from then on, and MikroView cannot
  recover that account for them. That is unchanged, and it costs the
  deployment nothing — the admin still has a password and a factor.
- **A MikroView username can't be an email address.** Identity
  providers send an email as the username, so keeping local names clear
  of them means the two can never be the same name and MikroView never
  has to compare addresses — which is how it goes on holding no email
  for anyone. Only new accounts are checked: one created before this
  rule keeps its name and still signs in.
- If your admin signs in through SSO only — which happens when the admin
  role is handed to an account that signs in through your provider (SSO
  never creates the first admin, as above) — MikroView says so in its log
  at every start. Nothing breaks while the provider is up; the warning
  is about the day it isn't.

If you end up locked out — the provider is unreachable and the admin
has no password — the way back in is the command line, on the machine
MikroView runs on:

```bash
mikroview -transfer-admin <username>
```

It moves the admin role onto an account that does have a password, and
asks for a [recovery key](#recovery-keys) first. Its sibling
`mikroview -recover-admin-account` resets the admin's own password, and
deliberately refuses an admin who signs in through SSO only — there is
no password there to reset, which is why `-transfer-admin` is the one
that helps. See [Handing admin to someone
else](#handing-admin-to-someone-else) and [Recovering the admin
account](#recovering-the-admin-account).

### Supported providers

**MikroView supports self-hosted identity providers only** — Authentik,
Keycloak, Zitadel, or a Microsoft Entra **single-tenant** issuer URL
(`https://login.microsoftonline.com/<tenant-guid>/v2.0`).

Multi-tenant providers are **refused at startup**: Google
(`accounts.google.com`), Apple, and Microsoft's shared `/common`,
`/organizations` and `/consumers` endpoints. SSO stays disabled and the
reason is logged; local login is unaffected.

The reason is that MikroView's OIDC support rests on the issuer URL
*being* the access control. Every ID token is verified against that
issuer's own signing keys and your client ID, so pointing `issuerUrl` at
a directory you run means only accounts in that directory can sign in.
That isn't true of a public provider — every Google account on earth
produces a valid token against `accounts.google.com` — so such a
deployment would let anyone with an account there sign in. (SSO never
creates the admin: the first account is a local one made with the
[setup code](#the-setup-code). Before that rule, a public provider
would have handed admin to whoever reached the login page first.)

A safe configuration for a public provider is possible (pin a claim
identifying the organisation), and MikroView deliberately does not offer
it: it would make every deployment's safety depend on an operator
getting an extra restriction exactly right, where the failure is silent
and indistinguishable from working correctly. See
[docs/decisions/multi-tenant-oidc.md](decisions/multi-tenant-oidc.md)
for the full reasoning and the exact change to reverse it.

### Restricting which accounts in your directory can sign in

Configuring `issuerUrl` already restricts login to your directory. These
optional fields narrow it further, which is worth doing if your IdP also
serves other people or other applications — an Authentik account created
for a housemate to reach Jellyfin has no business reading firewall logs.

All of them default to empty, which permits anyone the issuer vouches
for. Each one you set adds a condition, and **all** set conditions must
hold.

- **`allowedGroups`** — permit an account carrying at least one of these
  in its groups claim. Your provider must actually be configured to
  release that claim; if it isn't, **every login is refused**, not
  permitted. That direction is deliberate — an allowlist that opens up
  when a claim goes missing isn't one.
- **`groupsClaim`** — which claim holds the groups. Defaults to
  `groups` (Authentik, Keycloak, most Okta setups); Azure commonly uses
  `roles`.
- **`allowedEmails`** — exact addresses, compared case-insensitively.
- **`allowedEmailDomains`** — permit any address at these domains.
  Compared as whole domains, not string suffixes, so listing
  `example.com` does not admit `attacker@notexample.com`. Subdomains are
  not implied — list `mail.example.com` separately if you want it.
- **`requiredClaims`** — the general mechanism the three fields above are
  conveniences over: a map of claim name to permitted values, where the
  account must carry at least one permitted value for every claim named.

Both email fields additionally require the provider to have marked the
address `email_verified`. At a provider that lets users set their own
unverified address, an email allowlist without that check is decorative.

Restrictions are re-evaluated on **every** sign-in, before any account is
created, so removing someone from a group at your IdP locks them out at
their next login rather than whenever their session happens to expire,
and a refused account never gets provisioned as a side effect of being
refused. A refused user is told plainly that they aren't permitted, but
never *which* condition they failed — that goes to the server log, since
the specifics would map out your allowlist for an outsider.

```yaml
# Scope MikroView to one Authentik group
oidc:
  issuerUrl: "https://authentik.example.com/application/o/mikroview/"
  clientId: "mikroview"
  clientSecretFile: /etc/mikroview/oidc-client-secret
  publicBaseUrl: "https://mikroview.example.com"
  allowedGroups: ["mikroview-admins"]
```

**Identity**: an account is matched by the immutable `(issuer, subject)`
pair from the verified ID token, never by email or username -- an
identity provider reassigning someone's email must never silently
inherit a different MikroView account. A first-ever login via SSO
just-in-time creates a local account (no pre-registration step), using
the ID token's `preferred_username`/`email` claim as a display name
only if it's free; otherwise a stable synthetic username is generated.
Every account SSO creates is a regular user. SSO never creates the very
first account: until the local admin exists (made with the [setup
code](#the-setup-code)), SSO sign-in is refused.

**Security**: only asymmetric-signed ID tokens are ever accepted
(RS256/ES256/PS256) -- HS256 and `none` are rejected outright,
regardless of what the provider's discovery document claims to
support. The Authorization Code flow always uses PKCE. A misconfigured
or unreachable provider degrades to "SSO unavailable" (logged, once,
at startup) rather than affecting local login in any way.

**Authentik setup walkthrough**:

1. **Applications → Providers → Create**, type **OAuth2/OpenID
   Provider**.
   - **Client type**: Confidential.
   - **Redirect URIs**: strict match, your `publicBaseUrl` followed by `/api/auth/oidc/callback` (for
     `https://mikroview.example.com` that is
     `https://mikroview.example.com/api/auth/oidc/callback`).
   - **Signing Key**: pick a certificate (Authentik ships a self-signed
     one out of the box) -- **do not leave this unset**. Authentik's
     `id_token_signing_alg_values_supported` in its discovery document
     depends entirely on this being assigned; without it, token signing
     may not use an algorithm MikroView's allowlist accepts.
   - Note the generated **Client ID**/**Client Secret**.
2. **Applications → Applications → Create**, bind it to the provider
   above. Its slug is what appears in the issuer URL
   (`/application/o/<slug>/`).
3. Under the provider's **Property mappings**, make sure the standard
   `openid`, `profile`, and `email` scope mappings are attached (they
   usually are by default) -- these are what put `email`/
   `preferred_username` in the ID token for MikroView's username hint.
4. Set MikroView's `oidc.issuerUrl` to
   `https://<your-authentik-host>/application/o/<slug>/` (the exact
   value shown as **OpenID Configuration Issuer** on the provider's
   overview page -- confirm by fetching
   `<issuerUrl>/.well-known/openid-configuration` and checking
   `id_token_signing_alg_values_supported` includes `RS256`).

Verified end-to-end against a real, freshly bootstrapped Authentik
instance (provider + application configured via Authentik's own API):
the full redirect → real Authentik login form → PKCE code exchange →
RS256 ID token verification → JIT account provisioning → MikroView
session flow, including a second login correctly reusing the same
account rather than creating a duplicate.

## TLS

MikroView serves TLS by default on its main listener -- the
application itself is never served over plain HTTP. See
[SECURITY.md](../SECURITY.md#tls) for the full reasoning; this section
is the configuration reference.

**Typing the address into a browser works.** A browser given
`mikroview-host:8080` tries `http://` first, which arrives as plaintext
on the HTTPS listener. MikroView answers that with a redirect to
`https://` on the same host and port, rather than the bare error a TLS
server would normally return -- so one published port is all a
deployment needs (issue #325). The redirect target is validated against
`tls.hosts` the same way the port-80 listener below is, so an arbitrary
`Host` header is never echoed back.

A second listener, `listen.httpRedirect` (default `:8081`, mapped to
host port 80 by `deploy/docker-compose.yml`), covers the other case: a
bare hostname with no port, which a browser sends to port 80 where
nothing above can see it. It never serves the application itself.
It's only started while `tls.enabled` is true (nothing to redirect to
otherwise), and only started at all if non-empty -- set it to `""` to
disable it, e.g. if your own reverse proxy already handles the
HTTP->HTTPS redirect. The redirect target is built by stripping any
port off the request's `Host` header and assuming HTTPS is reachable on
the browser-default 443, which holds for the default compose port
mapping (host `443` -> this listener); if you've remapped the HTTPS
port to something else externally, either disable this listener and
redirect at your reverse proxy instead, or accept that the `Location`
header will still point at `:443`. If `tls.hosts` is set, the `Host`
header is validated against it (falling back to the first configured
host on a mismatch) rather than echoed unconditionally -- only
relevant if something other than a real browser navigation reaches
this listener directly.

A third listener, `listen.syslogTls` (default `:6514`, RFC 5425's
syslog-over-TLS port), accepts RouterOS's `remote-protocol=tls` logging
action -- MikroView's only syslog listener. Confidentiality for log
traffic on the wire, and MikroView authenticating itself to the router
with a certificate: the same one the main HTTPS listener presents when
`tls.enabled` is true (the router already imports MikroView's
generated CA to verify HTTPS ingest, so this is that same trust step,
not a second one), or a self-generated one on its own if `tls.enabled`
is false -- unlike `httpRedirect`, this listener is started whenever it's
non-empty regardless of `tls.enabled`, since the router connects to it
directly and needs a certificate to trust either way. Set it to `""`
to disable syslog ingest entirely.

This listener does **not** authenticate the sender: RouterOS's logging
action has no client-certificate option (only `check-certificate`,
verifying the router trusts MikroView, not the reverse), so anything
able to reach the port can still connect and inject log lines. Point
RouterOS at it with:

```
/system logging action set 0 target=remote remote=<mikroview-host> remote-port=6514 remote-protocol=tls remote-log-format=syslog
```

and import MikroView's CA (`GET /ca.crt`) under
`/certificate import` first, or the router will refuse the connection
with `SSL: ssl: no trusted CA certificate found`.

`remote-log-format=syslog` puts a standard header (timestamp and topic)
on every message, which is how MikroView tells one firewall log line
from the next when several arrive close together -- see
[routeros-setup.md](routeros-setup.md#1-point-routeros-at-the-container-over-tls)
for the full reasoning.

```yaml
tls:
  enabled: true
  # Your own cert (a real domain + ACME, a corporate CA, etc) -- takes
  # priority over the self-generated one below if both are set.
  certFile: ""
  keyFile: ""
  # Hostnames/IPs a generated certificate should cover (SANs) --
  # whatever you'll actually use to reach MikroView. Defaults to
  # localhost/127.0.0.1 if empty -- still fully encrypted either way,
  # just only strictly verifiable under those names unless you add your
  # own.
  hosts: []
  # Persists the self-generated CA + certificate across restarts, so
  # the trust step only happens once. Unlike flags.storePath, this one
  # is not optional: MikroView refuses to start if it cannot read or
  # write here.
  storePath: "/var/lib/mikroview/tls"
```

- **`enabled`** — on by default. The one supported reason to set this
  `false` is a deployment where MikroView's listener is *provably* only
  reachable from your own reverse proxy over an isolated docker network
  -- never published to a LAN or the internet at all. In that specific
  topology the RP already owns TLS termination for real clients, and
  there's no bypass surface for MikroView to additionally protect on
  that internal hop. Never set this `false` if MikroView's port is
  reachable from a LAN or the internet in any other way -- doing so
  serves the app, credentials included, in cleartext. Logged clearly at
  startup whenever it's off, so it's never a silent state. Syslog
  ingest is unaffected either way: `listen.syslogTls` loads its own
  certificate independently of this setting, since RouterOS connects to
  it directly rather than through your reverse proxy.
- **`certFile`/`keyFile`** — your own certificate, instead of the
  self-generated one. **Put the files at `mikroview/certs/tls.crt` and
  `mikroview/certs/tls.key` and restart** — MikroView finds them there
  with nothing else set, and skips local-CA generation entirely. Both
  are mounted files, so both have to be readable by the user MikroView
  runs as — see
  [Files you mount into the container](#files-you-mount-into-the-container);
  the private key should stay `600`, the certificate can be `644`. See
  "Renewing your own certificate" below if something renews it for you.

  **Both or neither.** One of the two in the folder without the other is
  a startup error naming the file that is missing. The alternative would
  be to start on MikroView's own certificate instead, which is the
  failure an operator half-way through installing their own would notice
  last — the name they expected their certificate to serve, served by a
  different one.

  Naming `certFile`/`keyFile` explicitly elsewhere, or the
  `MIKROVIEW_TLS_CERT_FILE`/`MIKROVIEW_TLS_KEY_FILE` env vars, works and
  keeps working; either wins over the folder, and setting just one of
  them behaves exactly as it always has.
- **`hosts`** — SANs for a self-generated certificate. Left empty, the
  generated cert only covers `localhost`/`127.0.0.1` -- connections from
  any other name/IP are still fully encrypted, just not strictly
  verifiable against that name without adding it here.
- **`storePath`** — where the generated CA + certificate persist across
  restarts. **MikroView refuses to start if this directory cannot be
  read or written**, which is the one place it deliberately differs from
  every other `storePath` in this file.

  The reason is who else is affected. The other stores hold MikroView's
  own data, and losing an unsaved entry is annoying but visible. The CA
  is a *trust anchor*: your router is configured to trust that specific
  CA before it will send logs over TLS. Replace it and the router stops
  delivering, MikroView goes quiet, and nothing looks broken from the
  inside -- so a silent regeneration costs you the log stream, not just
  a setting.

  Two failures stop startup, both naming the file and what to do:

  - the directory cannot be written, so a newly generated CA could not
    be saved and would be replaced again on the next restart;
  - CA files are present but cannot be read or parsed -- typically
    ownership, since the container runs as uid `1000`. MikroView will
    not overwrite them, because those files may be the only copy of the
    anchor everything currently trusts.

  An empty directory is a normal first run and generates silently. To
  deliberately start over with a new CA -- accepting that every browser,
  reverse proxy and router must trust it again -- delete the files and
  restart.

### Renewing your own certificate

Send MikroView `SIGHUP` after the new files are in place and it picks
them up — on the HTTPS listener **and** the syslog listener — without a
restart:

```sh
docker kill --signal=HUP mikroview
```

Certbot and cert-manager both have a hook for exactly this, so nothing
needs scheduling separately:

```sh
certbot renew --deploy-hook 'docker kill --signal=HUP mikroview'
```

Without it MikroView keeps serving the certificate it loaded at startup.
Renewal is automatic and a restart is not, so the failure turns up
silently, weeks later, as an expired certificate — and a router
configured with `check-certificate=yes` stops sending its logs at that
point, which is the outage you would least want to discover late.

MikroView does not watch the files and renew on its own, deliberately:
it cannot tell a finished renewal from one still being written, and half
a certificate is worse than an old one. The signal is you (or your
renewal tool) saying the new files are complete.

**A failed reload changes nothing.** If the files are unreadable or
half-written, MikroView logs an error and carries on with the
certificate it already has, rather than dropping to none — you sent the
signal expecting an improvement, and an outage is not one.

**Zero-config default**: with no `certFile`/`keyFile`, MikroView
generates its own local certificate authority and a leaf certificate on
first start (`internal/servertls`). This CA is trust-on-first-use, not a
globally trusted root -- your browser will show an untrusted-certificate
warning on first visit until you import it, the same one-time step
Proxmox/TrueNAS/pfSense's own self-signed admin UIs already ask for. The
CA is served at `GET /ca.crt`, unauthenticated (only when one was
actually generated), specifically so a browser or reverse proxy can
fetch it to establish trust; its fingerprint is also logged at startup
if you'd rather verify it out-of-band than trust-on-first-use blindly.

**One thing the click-through does not cover.** Clicking past the
warning gets you a fully working MikroView, with one exception:
installing it as an app, and its offline behaviour, both need a service
worker, and browsers refuse to register one over a certificate outside
their trust store — click-through or not. So until you import the CA
above, "Install app" either does not appear or does nothing, and the
browser console shows `Failed to register a ServiceWorker ... An SSL
certificate error occurred`. Nothing else is affected, and importing the
CA (or supplying your own certificate via `tls.certFile`/`tls.keyFile`)
resolves it. Found by the containerised end-to-end harness (#273), which
runs against TLS as shipped rather than plain HTTP on loopback.

**Reverse proxy in front, with your own single ingress**: point your
RP's *upstream/backend* target at `https://mikroview:PORT` instead of
`http://mikroview:PORT` -- same host, same port, no new port opened
anywhere. Your RP's client-facing side is completely untouched. Every
mainstream reverse proxy supports backend/upstream TLS (Caddy's
`reverse_proxy https://...`, Traefik's backend TLS transport, nginx's
`proxy_pass https://...`), typically via either skipping strict
verification for that specific upstream (reasonable here, since you
configured that upstream address yourself) or trusting MikroView's
local CA explicitly (more correct, and what `/ca.crt` is for).

## Public URL (`publicUrl`, optional, for passkeys)

The address people actually reach MikroView on, e.g.
`https://mikroview.home.lan:8443` (issue #1250, passkeys as a second
factor). WebAuthn binds a passkey to the domain the browser saw when it
was created, and refuses outright to create one for a bare IP address --
this is the one place MikroView learns what that domain is, since it
never infers it from a request's `Host` header (the same
`redirect_uri`-confusion reasoning `oidc.publicBaseUrl` above is guarded
against).

```yaml
publicUrl: "https://mikroview.home.lan:8443"
```

Left unset -- the default -- MikroView starts and runs exactly as it
always has; passkeys are simply unavailable. They are also unavailable when
the host is not a full domain name: `https://nas` does not work,
`https://nas.home.lan` does. The log then says `passkeys off: host-refused`
with the reason. Most problems here are a
warning, not a startup refusal: a security monitor that will not boot
has cost you all visibility, which is worse than one login method
staying off. The one exception is an install where an account already
holds a passkey: if `publicUrl` is unset, an IP address, not a full domain
name, or anything other than `https://` (aside from `http://localhost`), MikroView
refuses to start rather than boot with that passkey silently unable to
sign anyone in, since the account would otherwise lose its second
factor without warning. It logs:

```
passkeys are off (<status>) but at least one account already holds a
passkey -- set publicUrl in the configuration to the https address
people reach MikroView on, or run `mikroview -clear-second-factor
<username>` for each affected account to remove them
```

When `publicUrl` is a single word such as `https://nas`, the line asks for
"an https address with a full domain name, such as
https://mikroview.example.com" instead.

An install where nobody has registered a passkey yet still only gets
the warning. See [CFG-0100](#cfg-0100) through [CFG-0104](#cfg-0104)
above for exactly what each one catches and what happens as a result.

**Not `oidc.publicBaseUrl`, and no fallback between them.** The two
usually hold the same address, but changing one for its own reason --
rotating an OIDC redirect, moving where passkeys are registered -- must
never silently move the other, so MikroView never reuses one to fill in
the other. If `oidc.publicBaseUrl` is set and this isn't, CFG-0104 says
so; it does not set it for you.

`MIKROVIEW_PUBLIC_URL` overrides it from the environment.

## Environment variables

Override individual scalar settings without a mounted file:

| Variable | Overrides |
|---|---|
| `MIKROVIEW_CONFIG` | path to the YAML config file to load |
| `MIKROVIEW_LISTEN_SYSLOG_TLS` | `listen.syslogTls` (see [TLS](#tls)) |
| `MIKROVIEW_LISTEN_HTTP` | `listen.http` |
| `MIKROVIEW_LISTEN_HTTP_REDIRECT` | `listen.httpRedirect` |
| `MIKROVIEW_TRUSTED_PROXIES` | `listen.trustedProxies` (comma-separated; see [Running behind a reverse proxy](#running-behind-a-reverse-proxy)) |
| `MIKROVIEW_CLIENT_IP_HEADER` | `listen.clientIpHeader` |
| `MIKROVIEW_STORE_RETENTION` | `store.retention` |
| `MIKROVIEW_STORE_MAX_MEMORY` | `store.maxMemory` |
| `MIKROVIEW_LOG_LEVEL` | `log.level` (see [Logging](#logging)) |
| `MIKROVIEW_GEOIP_CACHE_PATH` | `geoip.cachePath` (see [GeoIP country flags](#geoip-country-flags-optional)) |
| `MIKROVIEW_ABUSEIPDB_KEY` | `reputation.abuseIPDBKey` (see [IP reputation lookup](#ip-reputation-lookup-optional)) |
| `MIKROVIEW_FLAGS_STORE_PATH` | `flags.storePath` |
| `MIKROVIEW_FLAGS_PORT_SCAN_THRESHOLD` | `flags.portScanThreshold` |
| `MIKROVIEW_FLAGS_PORT_SCAN_WINDOW` | `flags.portScanWindow` |
| `MIKROVIEW_FLAGS_ACTIVITY_SPIKE_THRESHOLD` | `flags.activitySpikeThreshold` |
| `MIKROVIEW_FLAGS_ACTIVITY_SPIKE_WINDOW` | `flags.activitySpikeWindow` |
| `MIKROVIEW_FLAGS_CRITICAL_PORTS` | `flags.criticalPorts` (comma-separated, e.g. `22,3389,8291`) |
| `MIKROVIEW_FLAGS_CRITICAL_PORT_THRESHOLD` | `flags.criticalPortThreshold` |
| `MIKROVIEW_FLAGS_CRITICAL_PORT_WINDOW` | `flags.criticalPortWindow` |
| `MIKROVIEW_FLAGS_GLOBAL_SPIKE_MULTIPLIER` | `flags.globalSpikeMultiplier` |
| `MIKROVIEW_FLAGS_GLOBAL_SPIKE_MIN_EPS` | `flags.globalSpikeMinEPS` |
| `MIKROVIEW_FLAGS_GLOBAL_SPIKE_WARMUP_SAMPLES` | `flags.globalSpikeWarmupSamples` |
| `MIKROVIEW_FLAGS_DISTRIBUTED_BRUTE_FORCE_THRESHOLD` | `flags.distributedBruteForceThreshold` |
| `MIKROVIEW_FLAGS_DISTRIBUTED_BRUTE_FORCE_WINDOW` | `flags.distributedBruteForceWindow` |
| `MIKROVIEW_FLAGS_OUTBOUND_ANOMALY_THRESHOLD` | `flags.outboundAnomalyThreshold` |
| `MIKROVIEW_FLAGS_OUTBOUND_ANOMALY_WINDOW` | `flags.outboundAnomalyWindow` |
| `MIKROVIEW_FLAGS_INTERNAL_RECON_THRESHOLD` | `flags.internalReconThreshold` |
| `MIKROVIEW_FLAGS_INTERNAL_RECON_WINDOW` | `flags.internalReconWindow` |
| `MIKROVIEW_FLAGS_RULE_SPIKE_MULTIPLIER` | `flags.ruleSpikeMultiplier` |
| `MIKROVIEW_FLAGS_RULE_SPIKE_MIN_RATE` | `flags.ruleSpikeMinRate` |
| `MIKROVIEW_FLAGS_RULE_SPIKE_WINDOW` | `flags.ruleSpikeWindow` |
| `MIKROVIEW_FLAGS_RULE_SPIKE_WARMUP_SAMPLES` | `flags.ruleSpikeWarmupSamples` |
| `MIKROVIEW_FLAGS_REPEATED_DROPS_THRESHOLD` | `flags.repeatedDropsThreshold` |
| `MIKROVIEW_FLAGS_REPEATED_DROPS_WINDOW` | `flags.repeatedDropsWindow` |
| `MIKROVIEW_FLAGS_HOST_ACTIVITY_MULTIPLIER` | `flags.hostActivityMultiplier` |
| `MIKROVIEW_FLAGS_HOST_ACTIVITY_WARMUP_SAMPLES` | `flags.hostActivityWarmupSamples` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_WINDOW` | `flags.lowSlowScanWindow` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_PORT_THRESHOLD` | `flags.lowSlowScanPortThreshold` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_HOST_THRESHOLD` | `flags.lowSlowScanHostThreshold` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_MIN_OBSERVATION` | `flags.lowSlowScanMinObservation` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_DROP_RATIO` | `flags.lowSlowScanDropRatio` |
| `MIKROVIEW_FLAGS_LOW_SLOW_SCAN_BASELINE_MULTIPLIER` | `flags.lowSlowScanBaselineMultiplier` |
| `MIKROVIEW_FLAGS_OFF_HOURS_START_HOUR` | `flags.offHoursStartHour` |
| `MIKROVIEW_FLAGS_OFF_HOURS_END_HOUR` | `flags.offHoursEndHour` |
| `MIKROVIEW_FLAGS_OFF_HOURS_MIN_SAMPLE_DAYS` | `flags.offHoursMinSampleDays` |
| `MIKROVIEW_FLAGS_OFF_HOURS_MIN_COUNT` | `flags.offHoursMinCount` |
| `MIKROVIEW_FLAGS_DEVICE_STALE_AFTER` | `flags.deviceStaleAfter` |
| `MIKROVIEW_FLAGS_RULE_USAGE_STORE_PATH` | `flags.ruleUsageStorePath` |
| `MIKROVIEW_FLAGS_STALE_RULE_DAYS` | `flags.staleRuleDays` |
| `MIKROVIEW_FLAGS_STALE_RULE_CHECK_INTERVAL` | `flags.staleRuleCheckInterval` |
| `MIKROVIEW_FLAGS_VPN_INTERFACES` | `flags.vpnInterfaces` (comma-separated, e.g. `wireguard1,wireguard2`) |
| `MIKROVIEW_FLAGS_VPN_CONFIDENCE_MULTIPLIER` | `flags.vpnConfidenceMultiplier` |
| `MIKROVIEW_AUTH_STORE_PATH` | `auth.storePath` (see [Authentication](#authentication)) |
| `MIKROVIEW_AUTH_SECURE_COOKIE` | `auth.secureCookie` |
| `MIKROVIEW_AUTH_SESSION_TTL` | `auth.sessionTTL` |
| `MIKROVIEW_ENTITIES_STORE_PATH` | `entities.storePath` (see [Entities](#entities-ui-managed-hostruleport-labels-and-tags-optional)) |
| `MIKROVIEW_COVERAGE_STORE_PATH` | `coverage.storePath` (see [Coverage-gap declarations](#coverage-gap-declarations-issue-630392-optional)) |
| `MIKROVIEW_HOSTS_STORE_PATH` | `hosts.storePath` (see [Host presence register](#host-presence-register-issue-1016-optional)) |
| `MIKROVIEW_SEEN_STORE_PATH` | `seen.storePath` (see [Seen filter values](#seen-filter-values-issue-1226-optional)) |
| `MIKROVIEW_BASELINE_STORE_PATH` | `baseline.storePath` (see [Baseline line register](#baseline-line-register-issue-1016-optional)) |
| `MIKROVIEW_AUDIT_STORE_PATH` | `audit.storePath` (see [Audit log](#audit-log-admin-action-accountability-optional)) |
| `MIKROVIEW_SETUP_STORE_PATH` | `setup.storePath` (see [Setup wizard ledger](#setup-wizard-ledger-optional)) |
| `MIKROVIEW_WATCHLIST_MATCH_LOG_PATH` | `watchlist.matchLogPath` |
| `MIKROVIEW_WATCHLIST_MATCH_LOG_CAPACITY` | `watchlist.matchLogCapacity` |
| `MIKROVIEW_WATCHLIST_MATCH_LOG_RETENTION` | `watchlist.matchLogRetention` |
| `MIKROVIEW_WATCHLIST_SUGGESTIONS_STORE_PATH` | `watchlist.suggestionsStorePath` (see [Suggested watchlist entries](#suggested-watchlist-entries-issue-243)) |
| `MIKROVIEW_AUTH_TOKENS_STORE_PATH` | `auth.tokensStorePath` (see [API tokens](#api-tokens-read-only)) |
| `MIKROVIEW_AUTH_SIGN_INS_STORE_PATH` | `auth.signInsStorePath` |
| `MIKROVIEW_AUTH_ADMIN_PASSKEY` | `auth.adminPasskey` (`required` or `optional`) |
| `MIKROVIEW_TLS_ENABLED` | `tls.enabled` (see [TLS](#tls)) |
| `MIKROVIEW_TLS_CERT_FILE` | `tls.certFile` |
| `MIKROVIEW_TLS_KEY_FILE` | `tls.keyFile` |
| `MIKROVIEW_TLS_HOSTS` | `tls.hosts` (comma-separated) |
| `MIKROVIEW_TLS_STORE_PATH` | `tls.storePath` |
| `MIKROVIEW_PUBLIC_URL` | `publicUrl` (see [Public URL](#public-url-publicurl-optional-for-passkeys)) -- not `MV_PUBLIC_URL`, the name issue #1250 first proposed; every env var in this codebase is `MIKROVIEW_*` |
| `MIKROVIEW_OIDC_ISSUER_URL` | `oidc.issuerUrl` (see [Single sign-on](#single-sign-on-oidcsso)) |
| `MIKROVIEW_OIDC_CLIENT_ID` | `oidc.clientId` |
| `MIKROVIEW_OIDC_CLIENT_SECRET_FILE` | `oidc.clientSecretFile` (see [Secrets in files](#secrets-in-files)) |
| `MIKROVIEW_OIDC_CLIENT_SECRET` | `oidc.clientSecret` -- the plain value; use the file |
| `MIKROVIEW_OIDC_PUBLIC_BASE_URL` | `oidc.publicBaseUrl` |
| `MIKROVIEW_OIDC_SCOPES` | `oidc.scopes` (comma-separated) |
| `MIKROVIEW_AUTH_SESSION_MAX_LIFETIME` | `auth.sessionMaxLifetime` |
| `MIKROVIEW_OIDC_ALLOWED_GROUPS` | `oidc.allowedGroups` (comma-separated) |
| `MIKROVIEW_OIDC_GROUPS_CLAIM` | `oidc.groupsClaim` |
| `MIKROVIEW_OIDC_ALLOWED_EMAILS` | `oidc.allowedEmails` (comma-separated) |
| `MIKROVIEW_OIDC_ALLOWED_EMAIL_DOMAINS` | `oidc.allowedEmailDomains` (comma-separated) |
| `MIKROVIEW_RECOVERY_PEPPER_FILE` | `auth.recoveryPepperPath` -- for keeping the pepper off the data volume entirely, so a stolen copy of that volume does not carry the one value the recovery-key hashes are useless without |
| `MIKROVIEW_NOTIFY_BATCH_WINDOW` | `notify.batchWindow` (see [Notifications](#notifications-optional)) |
| `MIKROVIEW_NOTIFY_SMTP_HOST` | `notify.smtp.host` |
| `MIKROVIEW_NOTIFY_SMTP_PORT` | `notify.smtp.port` |
| `MIKROVIEW_NOTIFY_SMTP_USERNAME` | `notify.smtp.username` |
| `MIKROVIEW_NOTIFY_SMTP_PASSWORD_FILE` | `notify.smtp.passwordFile` (see [Secrets in files](#secrets-in-files)) |
| `MIKROVIEW_NOTIFY_SMTP_PASSWORD` | `notify.smtp.password` -- the plain value; use the file |
| `MIKROVIEW_NOTIFY_SMTP_TLS_MODE` | `notify.smtp.tlsMode` |
| `MIKROVIEW_NOTIFY_SMTP_FROM` | `notify.smtp.from` |
| `MIKROVIEW_NOTIFY_SMTP_TO` | `notify.smtp.to` (comma-separated) |
| `MIKROVIEW_NOTIFY_PUSHOVER_TOKEN_FILE` | `notify.pushover.tokenFile` (see [Secrets in files](#secrets-in-files)) |
| `MIKROVIEW_NOTIFY_PUSHOVER_TOKEN` | `notify.pushover.token` -- the plain value; use the file |
| `MIKROVIEW_NOTIFY_PUSHOVER_USER` | `notify.pushover.user` |
| `MIKROVIEW_DEVICE_MAC_STORE_PATH` | `deviceMac.storePath` (see [New-device detection](#new-device-detection-optional-on-by-default)) |
| `MIKROVIEW_NOTIFY_WEBHOOK_URL` | `notify.webhook.url` |
| `MIKROVIEW_BLOCKLIST_SOURCES` | `blocklist.sources` (comma-separated, see [Local IP/CIDR blocklist matching](#local-ipcidr-blocklist-matching-optional-on-by-default)) -- note an empty env var value is treated as unset, same as every other list env var here, so *disabling* the feature (`sources: []`) needs the YAML file, not this variable |
| `MIKROVIEW_DROPLIST_STORE_PATH` | `droplist.storePath` (see [Drop list: operator-authored ranges to block](#drop-list-operator-authored-ranges-to-block-optional-12231224)) -- unrelated to `blocklist.sources` above: this is where drop list entries (issue #1223) persist, not the fetched feeds |
| `MIKROVIEW_PREFS_STORE_PATH` | `prefs.storePath` (see [Preferences: settings live on the server, per user](#preferences-settings-live-on-the-server-per-user-1283)) -- where per-user preferences records persist |
| `MIKROVIEW_OUI_ENABLED` | `oui.enabled` -- the IEEE MAC-vendor registry feed (see [MAC vendor lookups](#mac-vendor-lookups-optional-on-by-default)) |
| `MIKROVIEW_OUI_CACHE_PATH` | `oui.cachePath` -- where the parsed registry is kept between restarts |
| `MIKROVIEW_ENGINE_STORE_PATH` | `engine.storePath` -- where `internal/engine`'s persisted per-definition baseline state lives. Nothing registers a definition against it yet, so this only matters once one does |
| `MIKROVIEW_ENGINE_DEFINITIONS_STORE_PATH` | `engine.definitionsStorePath` -- where the definitions store (issue #404) lives: shipped detectors, migrated watchlist expectations, and eventually builder-authored custom definitions, all in one document |
| `MIKROVIEW_ENGINE_DECOMMISSION_STORE_PATH` | `engine.decommissionStorePath` (see [Network segment decommissioning](#network-segment-decommissioning-issue-460-optional)) |
| `MIKROVIEW_ENGINE_DECOMMISSION_CLEAN_WINDOW` | `engine.decommissionCleanWindow` (see [Network segment decommissioning](#network-segment-decommissioning-issue-460-optional)) |
| `MIKROVIEW_SNAPSHOT_INTERVAL` | `snapshot.interval` -- how often a warm-restart snapshot is written (see [Warm restart](#warm-restart-what-survives-a-restart)); anything under 30s falls back to the default |
| `MIKROVIEW_SNAPSHOT_KEEP` | `snapshot.keep` -- how many snapshot generations to keep; anything under 1 falls back to the default |
| `MIKROVIEW_SNAPSHOT_DIR` | `snapshot.dir` -- where the snapshot files live. A file path even on a Postgres deployment: a snapshot is derived counters, not custody data |
| `MIKROVIEW_HISTORY_KEY_FILE` | `history.keyFile` -- path to the master key file, mounted outside the data directory (see [On-disk event history](#on-disk-event-history-on-by-default)); no variable carries the key itself. Also gates the state store and warm-restart snapshots (#853) regardless of `history.enabled` — see [The state store](#the-state-store-sealed-under-the-key-853-1202) below |
| `MIKROVIEW_HISTORY_ENABLED` | `history.enabled` |
| `MIKROVIEW_HISTORY_DAYS` | `history.days` -- below 1 the 30-day default is applied |
| `MIKROVIEW_HISTORY_MAX_BYTES` | `history.maxBytes` -- below 1 MiB the 1 GiB default is applied |
| `MIKROVIEW_HISTORY_DIR` | `history.dir` -- where the daily history files live. Left empty, they sit beside the data directory |
| `MIKROVIEW_BACKUP_ENABLED` | `backup.enabled` -- retired (#1361): read once, only to seed the drop box switch's starting position on an instance with nothing stored in Settings yet (see [Router backups over SFTP](#router-backups-over-sftp-issue-394)) |
| `MIKROVIEW_BACKUP_LISTEN` | `backup.listen` -- the drop box's bind address, default `:47022` |
| `MIKROVIEW_BACKUP_VAULT_DIR` | `backup.vaultDir` -- where encrypted generations live. Left empty, they sit beside the data directory |

## Checking your version

What you see depends on which image you are running, because there are
two kinds, both built once by GitLab's `build:image` job and copied to
GHCR unchanged (see [docs/release-signing.md](release-signing.md);
pushing to `dev` deliberately publishes no image at all):

- **A release build** -- `latest`, or an explicit `v0.1.0`-style tag --
  reports that semantic version, e.g. `v0.1.0`. The version comes from
  the `VERSION` file in the repository, and pushing a `v<VERSION>` tag
  is what cuts the release; merging to `main` does not.
- **A preview build** -- `preview`, or `preview-<sha>` -- reports the
  short git commit SHA it was built from.

Either way it is checkable three ways, all showing the same value:

- `docker exec <container> mikroview -version` -- prints the bare SHA
  and nothing else, easy to capture in a script.
- `GET /api/healthz`'s `version` field -- reachable with no auth and no
  session regardless of deployment state, same as the rest of that
  endpoint.
- The account menu in the UI (bottom, below Sign out/appearance) --
  small, muted text, always visible regardless of auth state.

A plain local `go run .`/`go build .` (no `-ldflags`) shows `dev`
instead of a commit SHA.

## Postgres (optional)

By default MikroView keeps its accounts, flags and settings in JSON
files next to itself. You can move that state into Postgres instead.

**There is exactly one reason to do this: getting your data off the
machine MikroView runs on.** If someone compromises that host, the
accounts file goes with it. A database on a *separate* machine, reachable
only over a restricted network path, means they'd also have to reach and
break into a second system.

> **A Postgres on the same host — including a container next to
> MikroView — gives you none of that.** The connection password sits
> right there beside the data it protects, inside the same compromise.
> It's worse than the JSON files: same exposure, more to go wrong. This
> is why `deploy/docker-compose.yml` ships no Postgres service, not even
> commented out.

### Setting it up

Put the connection string in its own file. Not in `config.yaml`, and
there's no command-line flag for it — it contains a password, and
passwords in config files end up in backups, while passwords in
command-line arguments are visible to every process on the box and to
`docker inspect`.

```sh
umask 077
echo 'postgres://mikroview:PASSWORD@db.internal:5432/mikroview?sslmode=verify-full' \
  > mikroview/postgres-dsn
```

Run that on the host, in the folder that holds `docker-compose.yml`, so the
file lands in your `mikroview/` folder. Compose mounts that folder read-only
at `/etc/mikroview` inside the container, so the container sees the file as
`/etc/mikroview/postgres-dsn`. If the file is not owned by uid 1000, hand it
over as [Files you mount into the
container](#files-you-mount-into-the-container) describes.

Then point MikroView at it. The path below is the path inside the container:

```yaml
postgres:
  # Path to the file above. Empty (the default) means "use JSON files".
  dsnFile: /etc/mikroview/postgres-dsn
```

or `MIKROVIEW_POSTGRES_DSN_FILE=/etc/mikroview/postgres-dsn`.

**A key is still required on Postgres.** The accounts, tokens,
recovery-key digests and sign-in history are sealed under
`history.keyFile` in their database rows too (see [the state
store](#the-state-store-sealed-under-the-key-853-1202)), so MikroView
does not start on Postgres without one ([CFG-0083](#cfg-0083)). Keep the
key apart from the database, or sealing buys you nothing.

**The file has to be readable by the container's user** — the same rule
as every other mounted file, see
[Files you mount into the container](#files-you-mount-into-the-container).
MikroView runs as uid `1000`, so on a single-user host it is you and a
`0600` file you own already works. Where the file belongs to some other
account, `0600` leaves it unreadable inside the container and MikroView
refuses to start:

```
ERROR storage │ postgres: reading DSN file /etc/mikroview/postgres-dsn: permission denied
```

Keep the tight mode and hand it to that user:

```sh
sudo chown 1000:1000 mikroview/postgres-dsn
sudo chmod 600 mikroview/postgres-dsn
```

(Found by the containerised end-to-end harness in #273 — following these
instructions exactly, with the obvious `chmod 600`, produced a MikroView
that would not start.)

The database user needs permission to create tables in its own database
the first time it starts; MikroView creates what it needs and records
what it has done, so restarts are fine.

### The connection must be encrypted

`sslmode` has to be `require`, `verify-ca` or `verify-full`. Anything
weaker is **refused at startup** rather than quietly upgraded — if the
setting doesn't do what you asked, you should hear about it.

Use `verify-full` if you can. `require` encrypts the connection but
doesn't check *who* answered, so it doesn't stop someone who can
intercept traffic between MikroView and the database.

### Which schema the tables go in

`public`, unless you say otherwise. To keep MikroView's tables in a
schema of their own, create it and name it in the connection string:

```
postgres://mikroview:PASSWORD@db.internal:5432/mikroview?sslmode=verify-full&search_path=mikroview
```

MikroView always sets this on its connections rather than inheriting
whatever the role or the database defaults to. That is deliberate:
MikroView names its tables without a schema prefix, so if the default
search path were used, anyone able to create a table in a schema listed
ahead of yours could put their own `store_blob` or `match_log` there,
and MikroView would read and write theirs while reporting success.

### Your existing data moves automatically

On the first start with `dsnFile` set, MikroView copies each existing
JSON file into the database and says so:

```
storage │ migrated /var/lib/mikroview/users.json (362 bytes) into
          postgres db.internal/mikroview store "auth" -- that file is no
          longer read, and can be deleted once you are satisfied the move
          worked
```

Things worth knowing:

- **This is a one-way door.** Once MikroView has started with Postgres
  configured, it records that, and removing `dsnFile` later will *not*
  bring you back on the JSON files — it refuses to start, and tells you
  why and where the marker is. It records it only once every file has
  moved: if one fails to move (a damaged file, say), start-up stops, and
  the next start, once the file is put right, finishes the move.

  That refusal is deliberate. Your JSON files stopped being current the
  moment you migrated, so quietly falling back to them would serve stale
  accounts — possibly a stale admin, possibly a password you had already
  changed — and nothing would look wrong. Decide before you migrate: use
  Postgres, or don't. Staying on the JSON files is always the reversible
  choice.

- **The old files are left alone.** Nothing is deleted or renamed — they
  simply stop being read. Delete them once you're satisfied the move
  worked.

- **Back up the database from then on.** The JSON files are frozen at
  the moment of migration, so backing those up protects nothing. This is
  the expectation that comes with choosing Postgres.

- **The JSON-file account commands stop working.** They would be editing
  files nothing reads. They refuse, and say so.
- **It only ever copies into an empty store.** Once the database holds
  data, the old file is ignored permanently. A stale file left on disk
  can't roll live data back on a later restart.
- **If the database is configured but unreachable, MikroView refuses to
  start.** It does not silently fall back to the JSON files — that would
  quietly run your deployment on stale local accounts, possibly with a
  different admin, and nothing would look wrong.
- **One exception: the watchlist match log is not migrated.** Every
  other store's JSON document round-trips byte-identically into
  Postgres (the sealed account stores are opened from their files and
  sealed again under their row's own label on the way in); the match log's append-only sealed log doesn't fit that
  path, and it starts empty on Postgres instead — said in the startup
  log, not left to be discovered as missing history. A sealed
  `matchlog.jsonl` (from a v0.7.0 install on the file backend) is
  untouched, and readable again with the key if you revert
  `postgres.dsnFile`. A plaintext one, written before v0.7.0, is not read
  either, but it still holds matched events in the clear; the start-up
  warning names it, and you should move it off the data volume or delete
  it, for example with
  `mv /var/lib/mikroview/matchlog.jsonl /var/lib/mikroview/matchlog.jsonl.pre-0.7`. See [Watchlist](#watchlist-optional).

### Watching for schema changes on upgrade

A new MikroView image can bring a database schema change with it. That
happens automatically on start, and it is always announced:

```
schema │ database schema is up to date at version 3 (postgres db.internal/mikroview)
```

When an upgrade does change something, each step is named before it runs
and again once it finishes, so a migration that stalls or crashes is
identifiable from the last line written:

```
schema │ database schema is at version 3, 1 migration(s) to apply -- updating postgres db.internal/mikroview
schema │ applying 0004_add_widget.sql (version 4)
schema │ applied 0004_add_widget.sql in 11ms
schema │ database schema updated from version 3 to version 4 -- an older mikroview image may
         no longer read this database correctly
```

That last line is a warning for a reason: **rolling back to an older
image after a schema change is not guaranteed to work.** Take a database
backup before upgrading if that matters to you.

**From v0.7.0, an older build is refused.** If the database records a
schema version this build does not contain, MikroView stops at start-up,
names the stored and the known versions, and says to run the newer
release or restore the copy you took before upgrading. Nothing is
migrated or written, and no setup code is printed. The same refusal
applies to the command-line tools that open the stores. (Builds before
v0.7.0 skipped such a record and carried on, which is why a v0.6 build
pointed at a v0.7 database is stopped only by the sealed tokens row it
cannot parse, not by a version check.) See [Upgrading](upgrades.md).

If a migration fails, MikroView refuses to start and the database is
left exactly as it was — each migration runs in its own transaction, so
there is no half-applied state to clean up:

```
schema  │ migration 0004_add_widget.sql (version 4) failed and was rolled back --
          the schema is unchanged, still at version 3
storage │ postgres: applying schema: ... ERROR: syntax error at or near "..."
```

### What isn't stored there

The live event stream stays in memory and is never persisted, on any
backend. TLS certificates also stay on disk — MikroView needs them
before it could reach a database at all.

## CLI flags (local development)

`-version`, `-syslog-tls`, `-http`,
`-http-redirect`, `-retention`, `-max-memory` — see
`go run . -h`. Devices,
rule/host names, and auth config can only be set via YAML/env, not
flags.

`-version`, `-healthcheck`, `-validate-config`,
`-recover-admin-account`, `-generate-recovery-keys`,
`-transfer-admin <username>`, `-clear-second-factor <username>`,
`-forget-browsers`, `-backup`, `-restore` and `-migrate-data`
are standalone modes -- each does its one job and exits, rather than
starting the server. `mikroview -h` lists them too. See
[Authentication](#authentication) for the account ones.

## API reference

The routes are also described as OpenAPI 3.1 in [api/openapi.yaml](api/openapi.yaml), which a test keeps in step with the route table (#1501).

**Versioning.** The web interface and the server ship in one binary, so they always match and the API carries no version number. A change to the API (a route added, removed or reshaped) is recorded in the release notes of [CHANGELOG.md](../CHANGELOG.md), under that release; read it before upgrading a script that calls the API.

A JSON request body may carry only the fields its route reads. A field the
route doesn't know, such as a misspelt name, is refused with 400, the same
answer as malformed JSON, rather than silently ignored (#1500). Objects a
route keeps as-is, such as the preferences document, accept any keys.

| Endpoint | Description |
|---|---|
| `GET /api/healthz` | liveness/uptime/version check; carries `"mode": "setup-only"` when the config was refused (see [Setup-only mode](#setup-only-mode-when-the-config-is-refused)) |
| `GET /ca.crt` | MikroView's self-generated CA certificate, unauthenticated -- present whenever MikroView generated its own CA, which it does if `tls.enabled` is true **or** `listen.syslogTls` is non-empty, and never for an operator-supplied cert. With `tls.enabled: false` it is served over plain HTTP, which is the case the reverse-proxy deployment needs; see [TLS](#tls) |
| `GET /api/events` | filtered, windowed historical query (see below) |
| `GET /api/devices` | known devices (configured + auto-discovered), each with a `status` of `live`/`stale`/`never_seen` (issue #98, see [Behavioral flags](#behavioral-flags-optional-on-by-default)'s "Device silence" entry) -- feeds the Fleet view |
| `POST /api/devices` | admin-only (#1281): declare a syslog-only router by name, with no address yet -- the same thing the Entities screen's "+ add router" does. It exists so a router with no ingest token and no `devices[].sourceIp` can still be enrolled |
| `DELETE /api/devices/{id}` | admin-only: remove a device that was declared through `POST /api/devices`, along with its enrolled address and any pending token, and revoke the router's ingest token(s); if a revoke cannot be saved, the response says so. A device declared in `config.yaml` refuses with 400 -- it would only come back at the next restart |
| `POST /api/devices/{id}/enrolment` | admin-only, and re-checks your password (#1291): mint (or reroll) the device's one-time enrolment token, 15-minute life, bound to the address you name. The response is the token and its expiry; `POST /api/setup/commands` renders it into the `/log info "mikroview-enrol …"` line the wizard shows |
| `DELETE /api/devices/{id}/enrolment` | admin-only: revoke a pending enrolment token before it is redeemed |
| `POST /api/devices/{id}/enrolment/address` | admin-only (#1291): point a pending token at a different address without rerolling it -- the way back when the address you named was wrong and the router was turned away. Only an address already in the refused-senders list is accepted |
| `GET /api/devices/refused` | admin-only (#1281): every syslog source address the listener has refused a line from -- `ip`, `firstSeen`, `lastSeen` and a `lines` count. These addresses have proven nothing about themselves, so this sits at the audit-log tier rather than the fleet's own |
| `GET /api/devices/macs` | the persisted MAC-registry history (issue #675): every MAC MikroView has seen, its first/last-seen times, and the IP it was last paired with -- backs the Entities panel's named-host join, same tier as `GET /api/devices` |
| `GET /api/networks` | open to any signed-in user: the configured home networks (`networks.home`, #1481; see [Home networks](#home-networks-optional)), so the browser sorts addresses into inside and outside the same way the server does |
| `GET /api/rules` | every rule label MikroView has ever seen fire, with first/last-seen time and count (`internal/rules.Store`) -- the "discovered but unnamed rules" source for the Entities panel (see [Entities](#entities-ui-managed-hostruleport-labels-and-tags-optional)), open to any signed-in user, not admin-gated. Also carries `recordingSince`: when this store started recording, so a client computing "rules seen firing in the last 7 days" can bound that window by what MikroView actually covered instead of claiming a fixed seven days it may not have seen (issue #701) |
| `GET /api/stats` | totals, per-action counts, rolling events/sec, and a `memory` object naming the event buffer's current budget, the range it may be moved within, and what it's actually costing the host (see [How events are stored](#how-events-are-stored)). Also `liveSince` (RFC 3339 UTC, when this process started observing) and, only after a warm restart, `restoredTo` (when the snapshot it loaded was taken) -- absent rather than null on a cold start, see [Warm restart](#warm-restart-what-survives-a-restart) |
| `GET /api/stats/tops` | per-minute top-port/top-talker breakdown of the last hour, same tier as `GET /api/stats` -- feeds the Metrics page |
| `POST /api/syslog/loss/clear` | user tier: zeroes the five monotonic ingest-loss counters `GET /api/stats`' `syslog.loss` field is built from -- `dropped`, `rejectedConfigured`, `rejected`, `oversized`, and `duplicateSightings` (added by #1234) -- so a transient loss the operator has already seen stops permanently marking the instance (issue #1015). Audit-logged once per call, carrying the totals cleared. Same tier as `POST /api/flags/clear-all` |
| `GET /api/ws` | live-tail WebSocket feed |
| `GET /api/lookup/ip/{ip}` | on-demand reputation/threat-intel lookup for one public IP (see [IP reputation lookup](#ip-reputation-lookup-optional)) |
| `GET /api/geo/lookup` | open to any signed-in user (#1352): the country and network owner (ASN and name) for one public address, `?ip=`, read on demand for the IP popover and host dossier and never attached to every event. A field is `null` when unknown (see [GeoIP country flags](#geoip-country-flags-optional)) |
| `GET /api/routeros/{device}/rules` | the pushed firewall filter table for one router, in RouterOS's own display order (#186) -- read from MikroView's own stored state, never a live call to the router. Each rule carries `id`, RouterOS's own id for it, `""` from a setup block that does not send it (#1627). When a table has been pushed the response also carries `prefixes` (ordinal, as a string key, to the per-rule log-prefix MikroView would give that rule -- the same one Log every rule writes; `""` for a rule it cannot tag, such as tarpit) and `renames` (the ordinals of enabled, logging rules still wearing the setup guide's one name per action, such as `D|drop|`), which the wizard's tune step reads (#1529); both are absent when `available` is false |
| `GET /api/routeros/{device}/nat` | the pushed NAT table for one router, same shape and tier as the rules table above |
| `GET /api/routeros/{device}/addresses` | the pushed `/ip/address` table for one router (#627) -- an interface's own configured address, distinct from the ARP/DHCP tables' observed-elsewhere addresses |
| `GET /api/routeros/{device}/wireguard` | the pushed WireGuard interface and peer tables for one router, with per-tunnel up/down state derived from each peer's last handshake (issue #874) -- same tier and read-only shape as the three routeros routes above |
| `GET /api/routeros/{device}/ppp-active` | the pushed `/ppp/active` table for one router -- the state source for L2TP, PPTP, SSTP and OVPN tunnels alike, all surfaced through the same RouterOS menu (issue #874). Same tier and read-only shape as the routeros routes above |
| `GET /api/routeros/{device}/services` | the pushed `/ip/service` table for one router (#1329) -- the router's own management services. Same tier and read-only shape as the rules, NAT and addresses routes above |
| `GET /api/flags` | active + cleared behavioral flags, plus the last hour of newly-raised-episode counts by type at 1-minute resolution (issue #100, feeds the dashboard's flags-over-time chart), plus `baselinesWarming`: whether any enabled detector is still warming up, which the learning shelf turns into words. The field is omitted altogether when this server cannot say (see [Behavioral flags](#behavioral-flags-optional-on-by-default)) |
| `POST /api/flags/clear-all` | user tier: clear every currently-active flag in one request -- records no judgement and no expectation. Audit-logged once per call. Tightened from viewer tier by #653 |
| `GET /api/flags/expectations` | open to any signed-in user: every expectation recorded on this instance -- (detector, target) plus the recorded size, how many firings it has absorbed and when it was made (see [The expectations ledger](#the-expectations-ledger)) |
| `DELETE /api/flags/expectations/{id}` | user tier: forget one expectation, so that pair raises again from its next firing. 204 on success, 404 if no expectation has that id. Audit-logged |
| `POST /api/flags/{id}/verdict` | user tier: judge one flag: `expected`, `checked`, `investigate` or `resolved` (see [Verdicts](#verdicts-how-a-flag-ends)). Everything but `investigate` clears it; `expected` also records the sized expectation, and permits the flag's own destination pairs on the device's inverted watchlist entry (see [What a verdict writes to the watchlist](#what-a-verdict-writes-to-the-watchlist)). Audit-logged. Tightened from viewer tier by #653 |
| `PUT /api/flags/{id}/note` | user tier (#1232): replace the note on a flag that already carries a verdict. An empty note takes it back. Same tier as the verdict it explains (see [Verdicts](#verdicts-how-a-flag-ends)) |
| `DELETE /api/flags/verdict/{id}` | user tier: undo a verdict: re-opens the flag if that verdict is what cleared it, withdraws the expectation an `expected` verdict recorded, and takes back the destinations it permitted. Audit-logged. Tightened from viewer tier by #653, same reasoning as judging in the first place |
| `GET /api/definitions` | open to any signed-in user, not admin-gated (#490 -- the engine room's watchers station reads it, and a non-admin can read the room): every definition the engine evaluates -- shipped detectors and your own watchlist expectations alike -- each with its enabled state, scope, tuned params, param schema, provenance, replayability, and (for an expectation) its coverage answer. Replaced `GET /api/detectors` and `GET /api/watchlist/entries` in v0.3.0 |
| `POST /api/definitions` | user tier: create a custom definition, either an expectation or (#502) a custom detection, chosen by `intent`. Declarative only -- `kind: "programmatic"` is refused, because programmatic logic is Go compiled into the binary rather than data. An `intent: "detection"` request's `detection` block carries the detector's structure: `conditions` (the match language), `key`/`counting`/`distinctField` (the aggregation around them), and `detailTemplate` (the flag's rendered sentence); `threshold` and `window` ride alongside it but land as ordinary tunable params, not part of the stored block |
| `GET /api/definitions/schema` | user tier: every definition's param schema, keyed by id, so a UI renders tuning controls from the server's own declaration |
| `GET /api/definitions/{id}` | user tier: one definition |
| `PUT /api/definitions/{id}` | user tier: change any of `enabled`, `scope`, `params`, `name`/`expectation` (expectations only). An absent field is left alone; a param outside its declared bounds is a 400, never a stored zero. Takes effect on the next ingested event |
| `DELETE /api/definitions/{id}` | user tier: remove a custom definition. A shipped one is refused with a 409 -- shipped definitions are disabled, never deleted |
| `POST /api/definitions/{id}/clone` | user tier: copy a definition that is data all the way down -- an expectation, or a detector you authored (its conditions, aggregation and tuning) -- into a new definition with its own id. A copied detector is created paused, so a half-edited one never runs. Refused for a shipped detector, whose logic is keyed by its own id and would evaluate nothing in a copy (#810) |
| `POST /api/definitions/{id}/reset` | user tier: discard every param override, putting a shipped definition back to what it shipped with |
| `POST /api/definitions/{id}/replay` | user tier: re-run one definition over the stored event corpus with candidate params, returning a receipt (emission count, evidence sample, and the window it actually covered) or a stated decline -- a definition that can never answer honestly declines with its reason rather than reporting a misleading zero. When the request carries a candidate, the response also carries a `current` receipt: the same replay run again with the definition's live params, so the candidate's count has something to be compared against |
| `POST /api/definitions/{id}/promote` | user tier: move one or more observed destinations into an inverted expectation's permitted set |
| `POST /api/definitions/{id}/observing` | user tier: turn an inverted expectation's observe mode on or off |
| `GET /api/entities` | user tier (see [Entities](#entities-ui-managed-hostruleport-labels-and-tags-optional)): every persisted entity. Widened from admin by #653's "watchers" bench ruling |
| `POST /api/entities` | user tier: create or replace (upsert) one entity, identified by `(type, key)` in the JSON body. Widened from admin by #653 |
| `DELETE /api/entities` | user tier: remove the entity identified by `(type, key)` in the JSON body. Widened from admin by #653 |
| `GET /api/coverage/declarations` | open to any signed-in user (see [Coverage-gap declarations](#coverage-gap-declarations-issue-630392-optional)): every persisted coverage-gap declaration |
| `PUT /api/coverage/declarations/{key}` | user tier: create or replace (upsert) the declaration at `key`, taking `{"reason": "..."}` in the JSON body. `declaredBy`/`declaredAt` are set server-side. 400 on an empty/oversized key or reason. Widened from admin by #653, following the entity labels it reasons alongside |
| `DELETE /api/coverage/declarations/{key}` | user tier: remove the declaration at `key`. 404 if none exists there. Widened from admin by #653 |
| `GET /api/hosts` | open to any signed-in user (see [Host presence register](#host-presence-register-issue-1016-optional)): every host the feed has shown, each with its interface, address, last-seen hostname, first/last seen times, event count and any mark on it. Not reachable with a read-only API token: it is a partial inventory of your private address space |
| `PUT /api/hosts/{key}/mark` | user tier: say what a quiet host is, taking `{"kind": "intended"\|"dismissed", "reason": "..."}` in the JSON body. `reason` is required for `intended` and optional for `dismissed`; `by`/`at` are set server-side. 400 on an unknown kind or an empty/oversized/control-character key or reason, 404 if no event has ever registered that key. Audit-logged as `hosts.mark` |
| `DELETE /api/hosts/{key}/mark` | user tier: take the mark off the host at `key`, putting it back to whatever its own last-seen time says it is. 404 if there is no mark there. Audit-logged as `hosts.unmark` |
| `GET /api/hosts/{ip}/dossier` | open to any signed-in user (see [Device dossier](#device-dossier-issue-410)): everything already known about one address, assembled -- traffic fingerprint, MAC with its vendor and the locally-administered bit, names with their provenance, lease-versus-fixed, first/last seen, matched firewall rules, and a suggested identity with its evidence and a confidence in words. Accepts a bare address or a host-register key (`bridge-lan|10.0.10.5`). 200 with an honest empty card for an address nothing is known about, 400 for something that is not an address. May include a `suggestedProbe` -- a command for *you* to run; MikroView never connects to a host on your network. Not reachable with a read-only API token: it is one host's traffic, peers and hardware address in a single response |
| `GET /api/baseline/off` | open to any signed-in user (see [Baseline line register](#baseline-line-register-issue-1016-optional)): today's off-baseline lines, the establishment threshold that judged them, and the configured host-quiet window. Not reachable with a read-only API token: it is a partial inventory of your private address space, with destinations and ports attached |
| `PUT /api/baseline/{key}/expected` | user tier: say the line at `key` is meant to be there, taking `{"reason": "..."}` in the JSON body. `reason` is required; empty is refused. 400 on an invalid key, 404 if no event has ever registered it. Audit-logged as `baseline.expected` |
| `DELETE /api/baseline/{key}/expected` | user tier: take the mark off the line at `key`, putting it back to whatever its own recurrence says it is. 404 if there is no mark there. Audit-logged as `baseline.unexpected` |
| `GET /api/seen-values` | open to any signed-in user (see [Seen filter values](#seen-filter-values-issue-1226-optional)): the values this instance has actually observed for the two filter fields that have no list anywhere else. Answers `{"fields": {"proto": [...], "interface": [...]}}`, each entry carrying `value`, `firstSeen` and `lastSeen`, most recently seen first. One call serves both menus. Anything past the 90-day retention is already left out. Not reachable with a read-only API token: the interface list is a partial inventory of your network's shape |
| `GET /api/decommission` | viewer tier: every pending segment-retirement offer and every live watch over one (see [Network segment decommissioning](#network-segment-decommissioning-issue-460-optional)) -- one response for both, since an offer and a ghost on the map are the same object one decision apart |
| `POST /api/decommission/watches` | user tier: answer a pending offer with yes, creating a watch that keeps the retiring segment on the map as a ghost until its clean window elapses. Only reachable against a departure MikroView actually observed, never an arbitrary range. Audit-logged |
| `POST /api/decommission/dismiss` | user tier: answer a pending offer with no -- the segment leaves the map at once and no watch is created. Audit-logged |
| `POST /api/decommission/watches/{id}/force` | user tier: force-remove a still-active watch from the map immediately while the watch itself keeps running to the same clean window. Requires `{"reason": "..."}` in the body -- a recorded override, never a silent one. Audit-logged |
| `POST /api/decommission/watches/{id}/undo` | user tier: take a retirement back within the hour after it happened, putting the ghost back on the map. Refused as a conflict if the watch never retired or the window has passed. Audit-logged |
| `DELETE /api/decommission/watches/{id}` | user tier: abandon a watch outright, forgetting it rather than waiting for it to retire or force-removing it. Optional `{"reason": "..."}` in the body. Audit-logged |
| `GET /api/ports` | open to any signed-in user: the port filter on the topography map (#1018). Takes `port` (a comma-separated list of ports and ranges, at most 64 once expanded), `proto` (`tcp`/`udp`), `device` and `since` (RFC 3339); answers the ports the window carried or a pushed rule names, and -- once ports are selected -- the boundary directions and hosts that carried them, the counts, and every enabled pushed filter rule whose `dst-port` names them. A malformed `port` or `proto` is a 400, never a silently unfiltered answer. Not reachable with a read-only API token, for the same reason as `GET /api/baseline/off` above |
| `GET /api/trace` | open to any signed-in user: one logged line's single hop through the router (#1018). Names the line either by `event` (an event id) or by any of `in`/`out`/`port`/`proto`/`src`/`dst`, plus optional `device` and `since`; answers that event, whether the router accepted or refused it, how many more lines like it the window holds, and how many of them were accepted. Answers `{"found": false}` when nothing matches rather than an empty path. Not reachable with a read-only API token |
| `GET /api/ports/serving` | open to any signed-in user: the "seen serving" lens (#1320) -- every host the window saw actually answer, and on what. Built from logged traffic only, with no rule or door information; same tier as `GET /api/ports` |
| `GET /api/doors/internet` | open to any signed-in user: the doors panel (#1319) -- every pushed rule that lets the internet reach the router itself or a host behind it, plus the pushed `/ip/service` rows, each marked "allowed through" (a pushed rule names it) and "seen arriving" (traffic was logged). The two marks are never judged against each other |
| `GET /api/naming/provenance` | user tier: where the name currently shown for one token comes from, given `type` (`host`/`rule`/`port`), `key` (the raw value) and, for a host, `device`. Answers `source` (`none`, `entity`, `config`, or one of `router-dns-static`/`router-dhcp-lease`/`router-wireguard-peer`), the `name` in use, your own saved `label` if any, and `editable` -- false when a router-pushed name would shadow anything saved here, which is what the live view's inline editor checks before offering a field. Widened from admin to user tier by #653, alongside `GET /api/entities` it serves |
| `GET /api/audit` | admin-only: a windowed slice of the admin action audit log (see [Audit log](#audit-log-admin-action-accountability-optional)), newest activity last, accepting `since`/`until`/`limit` query params like `GET /api/events` |
| `GET /api/matches` | a windowed query over the persisted match log, in one of two modes -- by device, with `mac` and/or `ip` (at least one required), or across every watchlist entry with `entries=all`, which returns the most recent matches anywhere in the log, newest first. `entries=all` may not be combined with `mac`/`ip`. Both modes take `since`/`until` (RFC 3339) and `limit`, and both are bounded: `limit` defaults to 100 and is capped at 5000 whatever the caller asks for. Open to any signed-in user and reachable via a read-only API token, same tier as `/api/events`/`/api/flags`/`/api/stats`/`/api/devices` |
| `GET /api/suggestions` | user tier: every suggested watchlist entry (see [Suggested watchlist entries](#suggested-watchlist-entries-issue-243)), optionally filtered with `?status=off\|on\|hide`. Widened from admin by #653, same as the definitions surface |
| `POST /api/suggestions/{id}/accept` | user tier: accept an undecided suggestion, creating a real expectation definition. Widened from admin by #653 |
| `POST /api/suggestions/{id}/hide` | user tier: decline an undecided suggestion. Widened from admin by #653 |
| `POST /api/suggestions/{id}/unhide` | user tier: return a hidden suggestion to undecided. Widened from admin by #653 |
| `POST /api/suggestions/reset` | user tier, destructive: wipes the entire watchlist and regenerates suggestions from scratch -- requires `{"confirm": true}` in the request body. Widened from admin by #653; the confirm body, not the role gate, is the safeguard against an accidental call |
| `GET /api/auth/session` | current auth state (setup-required / authenticated / not) -- always 200, never gated |
| `POST /api/auth/register` | create the first (admin) account -- only while zero accounts exist. Body `{username, password, setupCode}`; `setupCode` is the one-time code from the server's log ([The setup code](#the-setup-code)). 401 for a wrong or missing code, 429 once the address has spent the sign-in limit, 409 once an account exists |
| `POST /api/auth/login` | sign in, sets the session cookie. An account with a second factor gets `200 {"secondFactor": [...]}` and a short-lived pending cookie instead; `POST /api/auth/login/factor` finishes it. Either route can answer `403` with a problem type ending `#sign-in-refused`: everything was right, but the browser or country is new to the account ([Sign-ins from a new browser or country](#sign-ins-from-a-new-browser-or-country)) |
| `POST /api/auth/login/prove/begin`, `POST /api/auth/login/prove` | not session-gated: finish a held sign-in with a passkey. Offered when `POST /api/auth/login/factor` answers `200 {"prove": "passkey"}`, or SSO returns to `/?prove=1`. `begin` takes no body; `prove` takes `{"assertion": ...}`. The cookie set when the sign-in was held says which one it is |
| `POST /api/auth/login/escape` | not session-gated: finish a held sign-in with the one-time escape code from the log, body `{"code"}`. Works only from the browser that was held, for 15 minutes |
| `POST /api/auth/logout` | sign out, clears the session cookie |
| `POST /api/auth/password` | open to any signed-in user, not admin-gated: changes the caller's own password and ends every other session on the account, issuing a fresh one for this browser. After an admin reset it takes only `newPassword` -- there is no current one -- and it is the only route that session can reach until it does |
| `POST /api/auth/logout-all` | open to any signed-in user, not admin-gated: ends every session the caller holds everywhere, then re-establishes this one -- the settings page's "sign out everywhere" |
| `DELETE /api/auth/sessions/{ref}` | open to any signed-in user, not admin-gated: end one of the caller's own sessions, named by its `ref`. Answers `{ended, signedOut}`; `signedOut` is true when it was the session making the request |
| `GET /api/third-party-notices` | open to any signed-in user: the licence/copyright texts of everything statically linked into this binary -- session-gated rather than public so an unauthenticated caller can't use it as a precise dependency-and-version inventory, though the same file already ships in the public repo and image |
| `GET /api/me/background` | open to any signed-in user, not admin-gated: the caller's own background image (#1684), always their own (no id). 200 `image/jpeg` with `Cache-Control: private, no-cache`, an `ETag` and `Cross-Origin-Resource-Policy: same-origin`; 304 to a matching `If-None-Match`; 204 with no body when there is none -- see [Your own background image](#your-own-background-image-1684) |
| `PUT /api/me/background` | open to any signed-in user, not admin-gated, CSRF header required: replaces the caller's image whole with the request body, re-encoded by the server. 204 on success. 413 for a body over 4 MiB (declared or sent), 415 for bytes that are not JPEG or PNG whatever `Content-Type` says, 422 for a width or height outside 16 to 2560, an image that does not decode, an image that takes over 3 seconds to read, or one that is too large to store once re-encoded, 429 when the account already has an upload running, 503 when the server is busy with other images or its image store is not open (`Retry-After` says when to retry); a refused upload leaves the stored image as it was |
| `DELETE /api/me/background` | open to any signed-in user, not admin-gated, CSRF header required: removes the caller's image. 204 whether or not there was one |
| `GET /api/me/preferences` | open to any signed-in user, not admin-gated: the caller's own preferences record (#1283), as `{"version": 1, "prefs": {...}}`. A user with no stored record yet gets `{"version": 1, "prefs": {}}`, not a 404 -- see [Preferences](#preferences-settings-live-on-the-server-per-user-1283) |
| `PATCH /api/me/preferences` | open to any signed-in user, not admin-gated: merges the given `{"version": 1, "prefs": {...}}` into the caller's stored record -- only the keys present in `prefs` are changed, everything else stored is left alone; a key is cleared by sending it as `null`, which is stored as-is rather than removed. 204 on success. 400 for a wrong `version`, a `prefs` that isn't a JSON object, malformed JSON, or a body over the shared 64 KiB cap; 413 if the merged record would exceed 256 KiB per user, in which case nothing is saved (a record already over that size, from an older install, still loads and still reads back -- only growth is refused) |
| `GET /api/auth/users` | admin-only: list accounts. Each row carries `heldForPasskey` (the admin passkey rule is holding that account at the enrolment screen), and, only while they hold, `lockedUntil`, `disabledUntil`, `allowedUntil` and `heldSignIn` (`{at, outcome, userAgent?, country?}`) |
| `POST /api/auth/users` | admin-only: create an additional account. Body `{username, password, role}`; a `role` of `admin` also needs the caller's password and a current second factor, and the web interface does not offer it |
| `DELETE /api/auth/users/{id}` | admin-only: remove an account. Takes the calling admin's own `password` in the body |
| `POST /api/auth/users/{id}/reset-password` | admin-only: issue a one-time code for somebody who has lost their password -- returns the code once, kills that account's old password and every session it holds, and forces a new password at their next sign-in. Takes the calling admin's own `password` in the body. Refused (409) on your own account and on an SSO-only one. See [Resetting someone's password](#resetting-someones-password) |
| `PUT /api/auth/users/{id}/role` | admin-only: change an account's role, `{"role": "..."}`. Making someone an admin also needs the caller's password and a current second factor. A downgrade ends that account's sessions |
| `POST /api/auth/users/{id}/logout-all` | admin-only: end every session an account holds, with an optional `{"reason": "..."}` of at most 200 plain characters. Answers how many ended |
| `POST /api/auth/users/{id}/unlock` | admin-only: lift a lockout or a disabled sign-in on an account. Takes the calling admin's own `password` in the body; your own account also needs a current second factor (`code` or `assertion`). Answers `{username, wasDisabled, wasLockedOut}`. Leaves a held sign-in held |
| `POST /api/auth/users/{id}/allow-sign-in` | admin-only: let an account's next sign-in through from any browser or country, once, within ten minutes. Takes the same body as `unlock`. Answers `{username, allowedUntil}`. Lifts no lockout |
| `POST /api/auth/unlock` | not session-gated: lifts a disabled sign-in with the one-time unlock code from the log, body `{username, unlockCode}` -- see [Too many wrong guesses](#too-many-wrong-guesses-lockout-address-bans-and-the-unlock-code) |
| `POST /api/auth/recovery-codes/confirm` | open to the account's own session: says the person has saved the ten recovery codes shown when they added their first second factor. Until it is called that factor is not live (the enrol response carries `pendingConfirmation: true`), and an enrolment not confirmed within ten minutes is dropped |
| `POST /api/tokens` | admin-only: create an API or ingest token (see [API tokens](#api-tokens-read-only)) -- returns the raw value once, starting `gnt_`. Takes the calling admin's own `password` in the body, and an optional `expiresAt` |
| `GET /api/tokens` | admin-only: list tokens (name/created/last-used, never the value or hash -- a token's raw value appears in the response that mints it and nowhere else). Narrowed back from user tier by #657: the viewer-readable settings page it was widened for (#490) is gone, and issuing keys is treated as a setup task rather than day-to-day product use |
| `DELETE /api/tokens/{id}` | admin-only: revoke a token |
| `GET /api/auth/oidc/login` | start the SSO flow -- a top-level browser redirect to the configured provider, only present when [OIDC](#single-sign-on-oidcsso) is configured |
| `GET /api/auth/oidc/callback` | the provider's redirect target completing the SSO flow -- see [Single sign-on](#single-sign-on-oidcsso) |
| `POST /api/auth/oidc/link` | connect the signed-in account to an SSO identity, which deletes that account's password -- except for the admin, which keeps it, so SSO becomes a second way into that one account rather than a replacement. Takes no parameters: the account is the session's. See [Connecting your account to SSO](#connecting-your-account-to-sso) and [SSO is additive](#sso-is-additive-keep-a-local-admin) |
| `GET /api/setup/status` (optional `?address=`: the setup address to judge certificate coverage for; an address the setup address validator refuses is treated as none) | open to any signed-in user, not admin-gated (#490): what MikroView has observed of each router's setup -- CA fetches, syslog connections, decoded log-prefixes, pushed tables -- plus the setup wizard's ledger marks (#487), so a surface with a silence to explain can name the step that was skipped or forced past. `instance` also carries the certificate-coverage answer (#1507): `effectiveHosts` (the names the certificate is issued for), `addressHost` (the judged address without its port) and `certificateCoversAddress` (case-insensitive, true when no certificate is in play); `addressHost` and `certificateCoversAddress` are for the `address` given in the query, or the stored setup address when none is given |
| `POST /api/setup/commands` | same tier as `GET /api/setup/status` beside it, not admin-gated (#436): renders the RouterOS commands the setup wizard shows -- the dialect table's own bounds, what an operator-picked RouterOS version resolves to, every router whose version is known and where it stands against the table, and the five command blocks themselves |
| `POST /api/setup/mark` | admin-only: record that a setup step was skipped or forced past, from the setup wizard's footer. Writes the ledger mark and one audit entry (`setup.step_skipped` / `setup.step_forced`) |
| `POST /api/setup/address` | admin-only (#1213): the address your routers reach this instance on, as typed into the setup ledger's header field; persisted beside the ledger's own marks and rendered into every router command the ledger shows |
| `PUT /api/setup/backup-transport` | admin-only (#955): how the backup part of the wizard's Paste once script delivers its backup, set from Settings → router backups' deliver by row (#1494) -- `{"transport":"sftp"}` for the drop box in [7c](routeros-setup.md#7c-the-script), `{"transport":"https"}` for the slice push an HTTPS-only deployment needs. Stored beside the wizard's address answer, so it is the deployment's choice rather than one browser's, and `POST /api/setup/commands` renders whichever is stored. Writes one audit entry (`setup.backup_transport_set`) |
| `POST /api/tune-logging/analyse` | user tier: reads an uploaded RouterOS `/export hide-sensitive`, refuses it if it carries a secret-shaped value (not truly hide-sensitive output), and -- once the device has been observed for 24 hours -- lists the filter rules that cross a dark boundary, with their packet/byte counters from the latest push where they can be matched (#435; the page is "Log every rule" since #1134, the endpoint path is not). Body capped at 2 MiB, its own limit above the shared 64 KiB JSON cap. Nothing about the upload is logged, persisted, or stored |
| `POST /api/tune-logging/render` | user tier: switches logging on for the selected rules from an uploaded export and returns the edited file plus one `set` command per rule. The output is mechanically checked to differ from the input only in logging attributes before it is ever returned; a check failure answers 500 rather than an edited file (#435). A selected rule with no log-prefix of its own whose action has no code MikroView can read back (tarpit) answers 400 `{"rejected":{"reason":...}}` naming the rule (#1546). So does a selected rule that has no comment of its own when MikroView cannot be certain of its id on the router: no filter-rule push held, a push without `dynamic` or `id` (an older setup block), or a push that does not match the export (#1602, #1627) -- nothing is rendered then. Same body cap as analyse above, and the same never-stored guarantee |
| `GET /api/persistence` | admin-only: which backend this deployment's persisted state actually uses -- `file` (with its directory), `postgres`, or `memory` (#853: no `history.keyFile` configured, so the JSON-file state store refuses to persist at all -- a state MikroView no longer starts in, since v0.7.0 needs a key) -- gated the same as `GET /api/config/problems` below, since a filesystem path is the same infrastructure-map disclosure |
| `GET /api/config/problems` | admin-only: the same configuration warnings `-validate-config` reports, as the UI shows them -- see [Problem codes](#problem-codes) |
| `GET /api/config/upgrade` | admin-only (#1218): the "N new settings are available" notice and its ready-to-paste YAML (see [Upgrade notice](#upgrade-notice-issue-1218-optional)) |
| `GET /api/upgrade` | open to any signed-in user (#1240): the version this data directory last ran, the running one, whether an admin has said `done`, and how many declared routers are still on the old setup. Two version strings and a count, so a tier below `GET /api/config/upgrade` |
| `POST /api/upgrade/acknowledge` | admin-only (#1240): the upgrade notice's `done` -- an instance-wide, persisted statement that the routers have been dealt with. Audit-logged |
| `POST /api/config/editor/open` | admin-only (#1347): given `{"password": "..."}`, re-checks it and unlocks the config editor for this session for 15 minutes. Returns `{text, path, changedSinceStart, header, schemaGuess, runningVersion, runningSchema}` -- `text` is the running config file as it is on disk now, with each secret value masked as `<<secret:<key>@<id>>>`, or the whole text as one `<<secret:file@<id>>>` when the secrets cannot be told apart (`<id>` is eight hex digits, new for every value; a placeholder is put back only as the whole value of the setting it names; moved anywhere else -- a comment, another setting -- it stays as that literal text); `header` is `{schema, writtenBy, layout}` or `null`. 400 for a missing body, 401 for a wrong password, 429 after repeated wrong ones. Audited as `config.editor.open` |
| `GET /api/config/editor/summary` | admin-only, no password or unlock (nothing secret in it): `{path, header, schemaGuess, runningVersion, runningSchema, snapshotCount, changedSinceStart}` for the Engine Room's Config card -- facts about the running config file, never its text |
| `GET /api/config/editor/reveal` | admin-only, within the unlock: `{"secrets": {"<key>@<id>": "<value>"}}`, one for every placeholder this session still holds a value for (those of the last 64 texts used), each value exactly as written in the file, quotes included, so it can replace its placeholder. 401 with an `X-Config-Reauth` header (plain-text body) once the unlock has lapsed |
| `POST /api/config/validate` | admin-only: given `{"text": "..."}`, the same checks start-up runs -- `{"problems": [{line, key, severity, message}]}`, `severity` `fatal` or `warning`, `line` 0 when a problem is not about one line |
| `POST /api/config/carry-forward` | admin-only: given `{"text": "..."}`, rewrites it for this release -- `{text, changes: [{kind, key, to, line, note}], problems}`. `kind` is `header`, `removed`, `renamed`, `moved` or `snapshot` (the snapshot taken of the text before the rewrite, or why none could be) |
| `POST /api/config/download` | admin-only, within the unlock: given `{"text": "..."}`, returns the file with secrets put back and the header written, as an attachment named `config.v<release>.yaml`. 400 when a placeholder has no value to put back; 401 with an `X-Config-Reauth` header (plain-text body) once the unlock has lapsed. Audited as `config.download` |
| `GET /api/config/snapshots` | admin-only: `{available, reason, keep, snapshots: [{id, when, by, schema, version, why, note}]}`, newest first, `why` `manual` or `before-carry-forward`, `note` null when there is none; `available` is false with no retention key, and `reason` (otherwise null) says why |
| `POST /api/config/snapshots` | admin-only: given `{"text": "...", "note": "..."}`, keeps a snapshot (secrets put back) and returns its metadata (the list's shape), 201. 503 with no retention key. Audited as `config.snapshot` |
| `GET /api/config/snapshots/{id}` | admin-only, within the unlock: one snapshot in the list's shape plus its `text`, secrets masked behind placeholders of their own, so texts already in the editor keep the values theirs stand for. 404 for an unknown id; 401 with an `X-Config-Reauth` header (plain-text body) once the unlock has lapsed |
| `DELETE /api/config/snapshots/{id}` | admin-only: deletes one snapshot, 204. Audited as `config.snapshot.delete` |
| `GET /api/router-backups` | admin-only: Settings' router-backups group -- every router's held generations (arrival times, sizes, `.backup` header), a `protected` array of the ones kept by hand (id, arrival times, sizes, comment, `protectedAt`, `protectedBy`), the SFTP drop box's own port, a missed-push count derived from the learned interval, `lowSpace` -- true when the disk is nearly full and the vault is replacing the oldest generation with each new arrival rather than adding one, never refusing a backup -- and `lock`, the optional vault passphrase's status (`passphraseSet`, `locked`, `unlockedForYou`, `minPassphraseLength`, `maxCommentLength` (the longest kept-backup comment, in characters), `idleTimeoutSeconds`), always present even when no passphrase is set (see [Router backups over SFTP](#router-backups-over-sftp-issue-394)) |
| `GET /api/router-backups/{device}/{generation}/{kind}` | admin-only: streams one generation's file back decrypted -- `kind` is `backup` or `rsc`. Audit-logged with who, which router, which generation and which half of the pair, since a router's whole configuration (credentials included) is never an unaccountable download |
| `GET /api/router-backups/{device}/{generation}/text` | admin-only (#895): read one generation's redacted text export on screen. Same tier and the same vault passphrase gate as the download above (see [Router backups over SFTP](#router-backups-over-sftp-issue-394)) |
| `GET /api/router-backups/{device}/diff` | admin-only (#895): compare two of a router's stored exports, `?from=&to=` naming the two generations. Opens both, so it is gated like the read above; one audit entry names the pair |
| `POST /api/router-backups/{device}/{generation}/protect` | admin-only: mark a generation kept, given `{"comment": "..."}` -- required, one line, 1 to 120 characters, control characters refused. Moves it out of the ten-generation cycle into a pool of its own for that router, with no limit on how many it holds. 400 for a missing or over-length comment, 404 if the vault holds no such router or generation, 409 if it is already kept. Answers with the router's whole block (both lists), so the screen renders what the vault now holds. Audited as `router_backup.protected` |
| `DELETE /api/router-backups/{device}/{generation}/protect` | admin-only: release a kept generation back into the cycling ten, in its place by age -- the one way to free vault space by hand. 404 if it is not kept. Same response shape as keeping it above. Audited as `router_backup.unprotected` |
| `PATCH /api/router-backups/{device}/{generation}/protect` | admin-only: rewrite a kept generation's comment, given `{"comment": "..."}` -- same 400/404 as keeping it above. Same response shape. Audited as `router_backup.comment_changed` |
| `POST /api/router-backups/unlock` | admin-only: opens the vault passphrase lock for the calling session, given `{"passphrase": "..."}` -- the unlock belongs to this session/tab, not the account, and lasts until it is locked, the session ends, or fifteen minutes pass with no download. Rate-limited through the same limiter as login. A wrong passphrase is a 403, audited as `router_backup.unlock_failed`; success is audited as `router_backup.unlocked` |
| `POST /api/router-backups/lock` | admin-only: closes the vault again, from any admin session regardless of who opened it. Audited as `router_backup.locked`; a 409 if no passphrase is set |
| `POST /api/router-backups/passphrase` | admin-only: turns the lock on, given `{"passphrase": "..."}` (at least 12 characters) -- generates an X25519 key pair, re-seals every stored backup to the public half, and leaves the vault open for the session that set it. Audited as `router_backup.passphrase_set`; a 500 if a file could not be re-sealed, which is still audited and named in the response |
| `DELETE /api/router-backups/passphrase` | admin-only: turns the lock off, given the current `{"passphrase": "..."}` -- re-seals every backup back to the retention key MikroView holds itself. Rate-limited like unlock. A wrong passphrase is a 403 audited as `router_backup.unlock_failed`; success as `router_backup.passphrase_removed`; a partial re-seal failure as `router_backup.passphrase_remove_failed` |
| `PUT /api/router-backups/passphrase` | admin-only: changes the passphrase, given `{"current": "...", "passphrase": "..."}` -- re-wraps the vault's existing key pair under the new passphrase and a fresh salt in one atomic write; no stored backup is touched, so this cannot be interrupted half-way. Rate-limited like unlock. A wrong current passphrase is a 403 audited as `router_backup.unlock_failed`; success as `router_backup.passphrase_changed` |
| `PUT /api/settings/router-backups` | admin-only (#1361): open or close the router-backup SFTP drop box, `{"open": true\|false}`. Opening re-checks the caller's `password` in the body; closing needs none. A change that cannot be saved is refused with a 500 and nothing changes; asking for the position it is already in does nothing (see [Router backups over SFTP](#router-backups-over-sftp-issue-394)) |
| `GET /api/droplist` | admin-only: every drop-list entry (`cidr`, `addedBy`, `addedAt`, `reason`, `flagID` if raised from a flag) plus the pull key's own status (`key.present`, and when present `createdAt`/`createdBy`/`lastUsedAt`); `ownRangesKnown` (#1224); and, for #1225, `routers` (one `{device, held, total, confirmedAt}` per device that has ever pushed an address-list snapshot, `held` being how many of the drop list's entries that snapshot actually holds) plus `setup` (the four RouterOS commands rendered for the `address` query parameter, falling back to the request's own Host, with the key placeholder `<DROP-LIST-KEY>`) (see [Drop list](#drop-list-operator-authored-ranges-to-block-optional-12231224)) |
| `POST /api/droplist` | admin-only: add an entry, given `{"cidr": "...", "reason": "...", "flagID": "..."}` (`flagID` optional). 201 with the stored entry, plus a `warning` string when no router has ever reported its own addresses yet -- the range still could not be checked against the router's own ranges, so the entry is stored anyway (refusing would break first-time setup) but the operator is told the check did not actually run. 400 for a range `internal/droplist.Validate` refuses (too broad, not public, or the router's own range), naming the specific rule in the response body; 400 if `flagID` names no flag; 409 for a duplicate of an existing entry |
| `DELETE /api/droplist/{cidr}` | admin-only: remove the entry for `cidr` (e.g. `DELETE /api/droplist/203.0.113.0/24`). 204 on success, 404 if no entry matches |
| `POST /api/droplist/key` | admin-only, and re-checks your password (#1447): mint the droplist-pull key a router's scheduled fetch presents at `GET /api/droplist.rsc`. Body `{"password": "...", "address": "..."}`: `password` is your own, checked in the same per-account re-check budget as `POST /api/devices/{id}/enrolment` -- missing or wrong is 401 (429 once the budget is spent) and leaves any existing key working; an account that signs in only through an identity provider gets 409. `address` is optional, same fallback to Host as `GET /api/droplist`'s `address` parameter, and sets what the returned `scheduler` command fetches from. Returns `{"key": "...", "createdAt": ..., "scheduler": "..."}`, the raw key and the filled-in scheduler command both shown exactly once (#1225). Minting again **replaces** any existing key rather than adding a second one, since every router fetches the same feed with the same credential; audited as `droplist.key_minted`. If the previous key cannot be revoked, it is a 500 with no new key issued, and the previous one may still work: try again |
| `DELETE /api/droplist/key` | admin-only: revoke the droplist-pull key. 204 on success, 404 if none exists. Audited as `droplist.key_revoked` |
| `GET /api/blocklist/builder` | admin-only (#1360): what the blocklist builder page draws for one router, `?device=` -- the catalogue of known-bad lists, the router's version and what it already holds of each |
| `POST /api/blocklist/builder/commands` | admin-only (#1360): render the RouterOS block for the lists switched on. It re-sets the router's push script with an ingest token and adds raw drop rules, so it is a setup task at the drop list key's tier |
| `GET /api/droplist.rsc` | droplist-pull-token-only, not session-gated and not reachable with any other token kind (#1224) -- the RouterOS-importable script a router's own scheduled `/tool fetch` pulls: a staging-list build followed by a live-list swap, so a fetch or import failure never leaves the live list empty (see [Drop list](#drop-list-operator-authored-ranges-to-block-optional-12231224)). `Cache-Control: no-store`; 401 (carrying `WWW-Authenticate: Bearer realm="mikroview"`, RFC 9110 §15.5.2, so RouterOS's own `/tool fetch` can parse the refusal instead of erroring on the missing header) with no key or an invalid/revoked one, 429 over the same per-token rate limit ingest pushes use. Never audited per pull -- the key's own `lastUsedAt` (visible on `GET /api/droplist`) is the record |
| `POST /api/ingest/routeros` | ingest-token-only, not session-gated (#186): the router's scheduled push of its own state, one kind per payload -- firewall filter, NAT and raw rules, address lists and their sizes, IP addresses, DNS static entries, DHCP leases, ARP, WireGuard interfaces and peers, active PPP sessions, logging rules and `/ip/service` rows. Accepted only from the address that device enrolled from, rate-limited per token, body capped at 64KiB; unknown fields are refused. No other token kind reaches it |
| `POST /api/ingest/router-backup` | ingest-token-only, not session-gated -- the sliced HTTPS alternative to the SFTP drop box (see [Router backups over SFTP](#router-backups-over-sftp-issue-394) and [routeros-setup.md](routeros-setup.md#7c-ii-https-only-alternative-for-a-deployment-with-no-open-sftp-port)). `{"op":"begin",...}` declares a transfer's kind, total size and slice count; `{"op":"slice",...}` posts each piece, up to 32KiB, up to the vault's 16MiB-per-file cap, one transfer per device at a time. One ingest-limiter reservation is spent per whole transfer (at `begin`), not per slice. Refused with 400 (a malformed or out-of-spec request), 404 (an unrecognised transfer id, or another device's), 429 (too many devices already in flight, or this device's ingest allowance spent), or 503 (the vault is not enabled, or MikroView itself could not store the finished file). A completed transfer is audited as `ingest.router_backup`; a refusal as `ingest.router_backup.refused`; a storage fault as `ingest.router_backup.failed` |
| `PUT /api/settings/store` | admin-only: set `store.maxMemory` on the running instance -- stores the figure and resizes the event ring to match, growing keeps everything held, shrinking drops the oldest events first. Body `{"maxMemory": <bytes>}`. Refused with 400 if outside the allowed range, rather than clamped (see [How events are stored](#how-events-are-stored)). Audit-logged as `settings.store_max_memory` |
| `GET /api/settings/history` | admin-only: the on-disk event history's state -- `keyed` (a usable key file is mounted), `enabled`, the two caps, `held` (the window actually on disk: days, oldest, newest, bytes -- `null` when nothing is), `capped` (the byte cap rather than the day count is what last dropped a day), `bytesPerDay` (the newest complete day's file size, 0 if there isn't one), and the bounds a new figure must sit within: `minDays` (1), `maxDays` (365) and `minBytes` (1 MiB). `days` can be above `maxDays` when a larger figure was already in force; it is kept, never clamped. Admin for the read as well as the write, unlike the memory group: it names how much custody data this deployment keeps and how far back it reaches |
| `PUT /api/settings/history` | admin-only: turn the on-disk event history on or off and set its two caps. Body `{"enabled": <bool>, "days": <int>, "maxBytes": <bytes>}`, answering with the same shape `GET` returns. Turning it on takes what the event buffer already holds and everything after; turning it off stops writing and keeps every retained file (#1354) -- deleting them is the route below. `days` below 1 or `maxBytes` below 1 MiB is refused with a 400, and so is `days` above 365 unless it is the figure already in force (so an install that kept more can still change the byte cap or the switch); a request to turn it on with no key file mounted is refused with a 409. Audit-logged as `settings.history` |
| `DELETE /api/settings/history/files` | admin-only: delete every retained history file while history is off (#1354) -- the only way retained history is deleted wholesale. Body `{"password": "<your password>"}`, re-checked like the other password prompts and rate-limited with them: a wrong one is a 401 (`incorrect password`). Refused with a 409 while history is on. Answers with the same shape `GET` returns. Audit-logged as `history.delete`, with the days, bytes and date range deleted. If not everything could be removed the answer is a 500, and the entry also says what is still on disk |
| `GET /api/settings/geo` | admin-only (#1352): the Engine Room's "Country and network owner" card -- which country source is live, each source's fetch state, and whether an IPinfo or MaxMind key is set and by whom. Never the key itself (see [GeoIP country flags](#geoip-country-flags-optional)) |
| `PUT /api/settings/geo/ipinfo` | admin-only (#1352): store an IPinfo Lite token, `{"token": "..."}`, sealed under the history key. Needs a mounted `history.keyFile` |
| `DELETE /api/settings/geo/ipinfo` | admin-only (#1352): remove the stored IPinfo token |
| `PUT /api/settings/geo/maxmind` | admin-only (#1352): store a MaxMind account ID and licence key, `{"accountId": "...", "licenseKey": "..."}`, sealed under the history key. Needs a mounted `history.keyFile` |
| `DELETE /api/settings/geo/maxmind` | admin-only (#1352): remove the stored MaxMind credentials |

Every route above `/api/auth/session`/`/register`/`/login`/`/logout` and
`/api/healthz` requires a valid session once an account exists -- see
[Authentication](#authentication). `GET /api/events`, `/flags`, `/stats`,
`/devices`, and `/matches` additionally accept a valid `Authorization:
Bearer <token>` header instead of a session (see [API tokens](#api-tokens-read-only));
no other route accepts one.
Every mutating (`POST`/`PUT`/`PATCH`/`DELETE`) request also requires an
`X-Requested-With: mikroview` header once an account exists (a CSRF
mitigation, see SECURITY.md); without it the answer is a 403.

**Every API error is Problem Details** (RFC 9457): JSON with
`Content-Type: application/problem+json` and the fields `type`, `title`,
`status` and `detail`. Refusals by the authentication layer have been this
shape since v0.7.0; MikroView's own handlers answer it too since #1502. On
every route, before any handler runs, a 401 (no or invalid credentials) or a
403 (a missing CSRF header, or a sign-in step still owed) comes from the
authentication layer, and its `type` is a link ending in a fixed name such as
`#invalid-credentials`, `#rate-limited`, `#csrf-required` or
`#sign-in-required`, and a script should branch on that rather than on
`detail`, which is wording that may change. The errors from `/api/auth/*` and
`/api/tokens` use these link-style types too, including the refusal of a
request body with a field they do not know. That 401 carries `WWW-Authenticate: Bearer realm="gate"`. **Any
request, to any route, with an `Authorization` header that is not
`Bearer` is refused** -- a reverse proxy that adds basic auth in front of
MikroView will break sign-in unless it keeps that header to itself. The header that tells
the browser a sign-in step is owed is `X-Auth-Gate` (it was
`X-Mikroview-Auth-Gate`), with the values `must-change-password`,
`must-enrol-factor` and `must-enrol-passkey`. **Errors from MikroView's own
handlers** (a role too low, a bad parameter, a refused body) have `type`
`about:blank`, the status phrase as `title` (such as `Bad Request`), and the
message as `detail`, the same words they used to send as plain text. A 401 a
handler itself answers also carries `WWW-Authenticate: Bearer
realm="mikroview"`. Branch on the status code, and on `type` where it is a
link, not on `detail`.

`/api/events` query parameters: `device`, `action` (`accept`/`drop`/
`reject`/`log`/`marked`/`natted`/`unknown` -- see
[RouterOS setup](routeros-setup.md#3-tag-your-firewall-rules) for which
kind of rule produces each), `protocol`, `chain`, `interface`, `ip` (exact
or CIDR, matches source or destination), `port` (matches source or
destination), `srcScope`/`dstScope` (`internal` or `external`, restricts
that side of the connection to a private/LAN or public address
respectively -- an address that can't be parsed satisfies neither),
`rule` (substring match), `since` (RFC3339), `until` (RFC3339, an
optional upper bound -- paired with `since` this gives a bounded
before/after window instead of an open-ended tail to now), `sinceId`
(cursor), `limit` (default 500, max 5000).

**Bounded before/after lookback (issue #29).** `around` (RFC3339) +
`window` (a duration, e.g. `5m`, default `5m`) is sugar for `since`/
`until` centered on a timestamp -- overrides them if both forms are
given. Meant for pulling "what was this IP doing right before/after X"
from an external signal (a honeypot hit, a manual investigation
trigger), combined with `ip`:

```
GET /api/events?ip=203.0.113.9&around=2026-01-15T14:32:00Z&window=10m
```

"Before" context is inherently capped by the in-memory retention window
(`store.retention`) -- older history simply doesn't exist. Rather than
silently truncating, the response's `windowStart` field always reports
the *actual* applied lower bound, so a caller comparing it against the
`since` (or `around`-`window`) it requested can tell whether it got
truncated by retention.

## Live updates: server vs. client filtering

The initial page load and any "load older" request go through
`GET /api/events`, filtered **server-side** against the full retained
buffer (up to `store.maxMemory` / `store.retention`) — this keeps the
browser from ever having to download more than it needs.

The WebSocket at `/api/ws`, by contrast, pushes **every** new event to
every connected client, unfiltered, batched into one frame every ~50ms.
The frontend applies the active filters client-side against its own
capped in-memory buffer. This is deliberate: it means changing a filter
in the UI is instant, with no round-trip to the server, and it keeps the
server-side WebSocket handling simple (one fan-out list, no per-connection
filter state to maintain).
