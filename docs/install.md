# Installing and running MikroView

The one-line install comes first; the rest of the page is the full form.

## The one-line install

```sh
curl -fsSL https://raw.githubusercontent.com/tomlawesome/mikroview/main/install.sh | sh
```

It pulls the image. It starts one container with two named volumes (your
data, and the app folder) and three ports (syslog, HTTPS and the
router-backup drop box). It prints the address to open.
Running it again is the upgrade line: same volumes, latest image. The
script is short enough to read before you run it --
[`install.sh`](https://github.com/tomlawesome/mikroview/blob/main/install.sh)
on GitHub.

Open `https://<docker-host>` and create the admin account. It asks for
a one-time setup code that MikroView prints to its log, so only someone
with access to the host can claim the admin role:
`docker logs mikroview | grep 'setup code'`
([more](configuration.md#the-setup-code)). Then the setup
wizard writes every RouterOS command with your values already filled in
-- syslog over TLS, RouterOS 7.23+. Paste it into the router once and the
picture builds itself. The browser warns about the self-signed
certificate on first visit, as any self-hosted admin interface does;
[docs/configuration.md](configuration.md#tls) covers bringing your
own.

`latest` is the most recent release. To pin one instead, pass its tag:
`sh -s -- v<version>`.

## Prebuilt image

```sh
docker pull ghcr.io/tomlawesome/mikroview:latest
```

### The no-script form

The one-line install above (`curl ... | sh`) is
[`install.sh`](https://github.com/tomlawesome/mikroview/blob/main/install.sh)
running this same `docker run`. After pulling, it prints the exact image
digest it just pulled (`ghcr.io/tomlawesome/mikroview@sha256:...`) --
check that digest before you trust it. Every image on GHCR carries
GitHub's provenance and SBOM attestations, and GitLab's key-based signature
(`cosign verify --key cosign.pub ...`, [SECURITY.md](../SECURITY.md)); a
release also carries the owner's keyless signature once it has been
countersigned:

```sh
# every image: provenance and SBOM
gh attestation verify oci://ghcr.io/tomlawesome/mikroview@sha256:... \
    --repo tomlawesome/mikroview

# a release, once countersigned
cosign verify ghcr.io/tomlawesome/mikroview@sha256:... \
    --certificate-identity https://github.com/tomlawesome/mikroview/.github/workflows/countersign.yml@refs/heads/main \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

To see which commit an image was built from, and for a release which version
(images after v0.9.0; needs `jq` and this repository's `cosign.pub`):

```sh
cosign verify-attestation --key cosign.pub --type slsaprovenance1 \
    ghcr.io/tomlawesome/mikroview@sha256:... |
  jq -r '.payload | @base64d | fromjson | .predicate.buildDefinition
    | "\(.resolvedDependencies[0].digest.gitCommit) \(.externalParameters.version // "preview")"'
```

It prints one line per commit that built this exact image, and an error if
there is none. A release's line must show the commit its tag points at.

Treat a release whose attestations or countersignature fail to verify, or
are missing, as a reason not to trust it. GitHub checks GitLab's
key-based signature on GHCR before it attests anything;
[SECURITY.md](../SECURITY.md) has the details. If you'd rather run it
yourself instead of fetching a script, make the key first (next section),
then:

```sh
docker run -d --name mikroview --restart unless-stopped \
    --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 \
    -p 6514:6514/tcp -p 443:8080 \
    -v mikroview-data:/var/lib/mikroview \
    -v mikroview-etc:/etc/mikroview:ro \
    ghcr.io/tomlawesome/mikroview:latest
```

This is the one `docker run` `install.sh` shows you before running, but not
the throwaway helper-container run it makes ahead of it to give a fresh
install a key. Running the line above yourself skips that, and **MikroView
refuses to start without a key** ([CFG-0083](configuration.md#cfg-0083)).
Make it first, as below.

### The key: make it once, before the first start

MikroView seals its accounts, API tokens, recovery keys and sign-in history
under one key, so that a copy of the data folder or a backup is unreadable
without it. (It also seals the on-disk event history, which is on by
default -- see
[docs/configuration.md](configuration.md#on-disk-event-history-on-by-default).)
There is no unencrypted mode, so there is no start without a key. For the
named volume the `docker run` line above uses, one command makes it:

```sh
docker run --rm -v mikroview-etc:/etc/mikroview alpine sh -c '
  set -e
  mkdir -p /etc/mikroview/keys
  (umask 077; set -C; head -c 32 /dev/urandom | base64 > /etc/mikroview/keys/history.key)
  chown 1000:1000 /etc/mikroview/keys/history.key
'
```

What each part does, so you are not pasting something you do not
understand:

- `docker run --rm -v mikroview-etc:/etc/mikroview alpine` starts a
  throwaway container that is deleted when it finishes, with the
  `mikroview-etc` volume mounted for writing. MikroView's own container
  mounts that volume read-only, so something else has to put the key in.
  Doing it in a helper container means the key is created inside the
  volume and never appears on your command line or screen.
- `mkdir -p .../keys` makes the folder MikroView looks in.
- `umask 077` makes the key file readable by its owner only, from the
  moment it exists.
- `set -C` refuses to write over a file that is already there. If you paste
  this twice, the second run stops with an error (`File exists`) and your
  key is left alone. The brackets keep both settings to this one line.
- `head -c 32 /dev/urandom | base64 > .../history.key` takes 32 random
  bytes from the operating system and writes them out as text. MikroView
  needs at least 32 bytes.
- `chown 1000:1000` hands the file to the account MikroView runs as. Without
  it MikroView cannot read the file and stops with `permission denied`.

**Keep a copy of the key somewhere safe, apart from your data** (a password
manager, or an encrypted backup). Without it nothing MikroView sealed can be
read -- not the event history, and not the accounts either -- and there is no
way to recover a lost key. To copy it out of the volume into the current
folder, then move that copy where you keep secrets:

```sh
docker run --rm -v mikroview-etc:/from:ro -v "$PWD:/to" alpine \
    cp /from/keys/history.key /to/history.key
```

Never put the key inside the data volume, and never commit it to anything.
`install.sh` does all of the above for you on a fresh install, and leaves a
key that is already there alone.

The `mikroview-etc` volume is the app folder #1243 introduced: an empty
folder is fine, and dropping a config file or
certificate pair into it is picked up at the next restart with no other
change. It is mounted read-only, as the Compose examples below have
always mounted it -- MikroView only ever reads it, and nothing that
breaks into the container gets to rewrite your config or your keys. So
put files in from outside the app's own container, with either a helper
container:

```sh
docker run --rm -v mikroview-etc:/etc/mikroview -v "$PWD:/from:ro" \
    alpine cp /from/config.yaml /etc/mikroview/config.yaml
```

or by swapping the named volume for a bind mount of a folder on the
host, which is what the Compose examples do. `docker cp` into the
running container does not work here, by design: Docker refuses it with
"mounted volume is marked read-only". That
relies on nothing naming a config path explicitly, which is true of the
`docker run` above but **not** of the Compose example below -- see the
note under it. See "Persistent data" below.

Or run it directly with Compose, without cloning the repo:

```yaml
services:
  mikroview:
    image: ghcr.io/tomlawesome/mikroview:latest
    restart: unless-stopped
    ports:
      # RouterOS remote-protocol=tls (RFC 5425's syslog-over-TLS port,
      # already unprivileged so no remap is needed). MikroView's only
      # syslog listener -- comment this out (and set
      # MIKROVIEW_LISTEN_SYSLOG_TLS= below) only if you want no syslog
      # ingest at all.
      - "6514:6514/tcp"
      # HTTPS by default, on the conventional port -- see the Quickstart
      # above and docs/configuration.md's "TLS" section.
      - "443:8080"
      # A plain-HTTP listener that only ever redirects to the HTTPS
      # port above -- never serves real content.
      - "80:8081"
    # Container hardening -- defense in depth on top of the image
    # already being distroless + non-root. MikroView binds only
    # unprivileged ports inside the container (which is why the
    # mappings above exist), so it needs no capabilities at all, and
    # every path it writes to is a mount -- see "Persistent data".
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    read_only: true
    healthcheck:
      test: ["CMD", "/mikroview", "-healthcheck"]
      interval: 30s
      timeout: 5s
      start_period: 10s
      retries: 3
    volumes:
      # One app folder on the host, two mounts: read-only for what you
      # own (config, keys, certs), read-write for what MikroView
      # owns. Layout and the ruling behind it: docs/decisions/app-folder.md.
      - ./mikroview:/etc/mikroview:ro
      - ./mikroview/data:/var/lib/mikroview
      # Mounting each file separately instead -- config.yaml,
      # a bind-mounted data/ of its own, or a
      # named volume for data -- is the old way and still works: a path
      # set in config.yaml or the environment always wins over the
      # folder default. See docs/configuration.md.
    # To set one of these, take the "# " off BOTH the `environment:` line
    # below and the setting you want. A setting alone is read as one more
    # volume above; `environment:` alone, with nothing under it, is refused.
    # environment:
      # Not needed: MikroView finds ./mikroview/config.yaml on its own
      # and works fine without it too (defaults alone are a working
      # deployment). Naming it here explicitly would make that file
      # mandatory instead of optional -- see docs/configuration.md.
      # - MIKROVIEW_CONFIG=/etc/mikroview/config.yaml
      # Only needed to move a store somewhere other than the default
      # /var/lib/mikroview/*.json -- see docs/configuration.md.
      # - MIKROVIEW_FLAGS_STORE_PATH=/var/lib/mikroview/flags.json
      # - MIKROVIEW_AUTH_STORE_PATH=/var/lib/mikroview/users.json
      # - MIKROVIEW_DEVICE_MAC_STORE_PATH=/var/lib/mikroview/mac-registry.json
      # TLS is on by default and needs no configuration to work -- these
      # are only for customizing it.
      # - MIKROVIEW_TLS_STORE_PATH=/var/lib/mikroview/tls
      # - MIKROVIEW_TLS_HOSTS=192.168.1.50,mikroview.local
      # Naming MIKROVIEW_TLS_CERT_FILE/MIKROVIEW_TLS_KEY_FILE explicitly
      # instead of dropping certs/tls.crt + certs/tls.key into mikroview/
      # is the old way and still works -- see docs/configuration.md.
      # Read docs/configuration.md's "TLS" section before using this --
      # only safe if this port is unreachable except from your own
      # isolated-network reverse proxy.
      # - MIKROVIEW_TLS_ENABLED=false
      # Disables the plain-HTTP redirect-only listener above -- only
      # needed if you've removed the "80:8081" port mapping too (e.g.
      # your reverse proxy handles the HTTP->HTTPS redirect itself).
      # - MIKROVIEW_LISTEN_HTTP_REDIRECT=
      # Disables syslog ingest entirely -- MikroView's only syslog
      # listener is RouterOS remote-protocol=tls, so only set this if
      # you don't want firewall events at all. Remove the "6514:6514/tcp"
      # port mapping above too if you do.
      # - MIKROVIEW_LISTEN_SYSLOG_TLS=
```

**Image tags**: `latest` is the tag intended for general use -- the most recent release, promoted from `preview` after passing CI and a container smoke test. Every release is also published under its own immutable tag (`ghcr.io/tomlawesome/mikroview:v0.5.1`, matching the `v*` git tag and the [CHANGELOG](../CHANGELOG.md)), if you would rather pin one. `preview-<7-char-sha>` tags exist for every build off the `preview` branch, if you ever want to pin to a specific one rather than track `latest`. There is deliberately no `dev` tag: pushing to the `dev` branch never triggers a build at all, so nothing publishes from it -- if you ever see one referenced anywhere (including in your own `docker images` history), treat it as stale rather than a live channel, since nothing keeps it current.

Create the `mikroview` folder next to the compose file first, with your config inside it (see [`deploy/config.example.yaml`](../deploy/config.example.yaml) for the full option reference):

```
mikroview/
  config.yaml                   optional -- defaults run without it
  keys/history.key              required -- MikroView does not start without it (make it first, below)
  certs/tls.crt, certs/tls.key  optional -- your own certificate instead of the self-signed one
  data/                         MikroView's store; you make it, owned by uid 1000 (next)
```

[The one-line install](#the-one-line-install) runs on defaults with named volumes and no folder of your own, and `install.sh` makes the key for you, so there is nothing to set up for a first try there. **The Compose form is no different about the config**: neither this example nor `deploy/docker-compose.yml` sets `MIKROVIEW_CONFIG`, so the app folder's own `config.yaml` is what decides, and a folder with no `config.yaml` starts on defaults just as the `docker run` above does. What it cannot start without is the key, and a `data/` folder that uid `1000` owns (next). Copy `deploy/config.example.yaml` in as `config.yaml` when you want to change something -- you do not need it to start. This follows the same shape as [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) -- same ports, hardening and app-folder mount, local `build:` swapped for the prebuilt `image:` -- but leaves out the RouterOS-backup port and the less commonly moved store-path variables; see that file itself for the complete, fully-commented version.

**Compose does not run `install.sh`, so nothing mints `keys/history.key` for you here -- and MikroView refuses to start without it** ([CFG-0083](configuration.md#cfg-0083)). It seals the accounts, API tokens, recovery keys and sign-in history under this key (and the on-disk event history, which is on by default). Make it once, before your first `up`, from the folder that holds the compose file. Make the `data` folder in the same step:

```sh
mkdir -p mikroview/keys mikroview/data
chmod 755 mikroview mikroview/keys
(umask 077; set -C; head -c 32 /dev/urandom | base64 > mikroview/keys/history.key)
sudo chown 1000:1000 mikroview/keys/history.key mikroview/data
```

No `sudo` on this host? Run this instead of the `sudo chown` line. A helper container does the same job:

```sh
docker run --rm -v "$PWD/mikroview:/m" alpine chown 1000:1000 /m/keys/history.key /m/data
```

Why each line:

- `mkdir -p mikroview/keys mikroview/data` makes the `keys` folder inside the app folder, and the `data` folder MikroView writes to. The compose file mounts the whole `mikroview/` folder at `/etc/mikroview`, and MikroView looks for `keys/history.key` there with nothing else set. If you leave `data` out, Docker makes it for you, owned by root, and MikroView refuses to start (see [Persistent data](#persistent-data)).
- `chmod 755 mikroview mikroview/keys` lets uid `1000` open the two folders to reach the key. Most hosts make them that way already; one with a stricter default does not, and MikroView would stop with `permission denied`. The key itself stays private.
- `umask 077` makes the key file readable by its owner only, from the moment it exists. `set -C` refuses to write over a key that is already there: pasted twice, the second run stops with an error and your key is left alone. The brackets keep both settings to this one line.
- `head -c 32 /dev/urandom | base64 > ...` writes 32 random bytes, as text, to the key file. The key stays on this machine; nothing prints it. MikroView needs at least 32 bytes.
- `sudo chown 1000:1000 ...` hands the key file and the `data` folder to the account the container runs as (uid `1000`). If you skip it and they are yours but not uid 1000's, MikroView cannot read the key or write to `data`, and stops with `permission denied`. If your own account is uid 1000 (the first account on most Linux hosts) they already are, and `sudo` is harmless. It is safe to run again.

**Keep a copy of the key somewhere safe, apart from `mikroview/data`** (a password manager, or an encrypted backup). Without the key the sealed accounts cannot be read, and a lost key cannot be recovered. Do not put it inside `mikroview/data`: a key kept beside the files it protects protects nothing.

See [docs/configuration.md](configuration.md#on-disk-event-history-on-by-default) for what the encryption does and doesn't protect against.

## Which ports to publish, and to whom

The examples above publish every port on every interface, which is the
right default for a first run on a LAN you trust. Two changes are worth
making once it is more than that, and neither can be made from inside
the container — a container cannot firewall its own host:

- **A reverse proxy in front? Publish the web port on loopback only.**
  `-p 127.0.0.1:443:8080` (or `"127.0.0.1:443:8080"` in the Compose
  `ports:` list) means the proxy is the only way in and nothing else on
  the network can go round it. Set `listen.trustedProxies` at the same
  time, so MikroView sees your users' real addresses instead of the
  proxy's — see
  [docs/configuration.md](configuration.md#running-behind-a-reverse-proxy).
- **Firewall the syslog port to your routers.** `6514/tcp` accepts a log
  line from anything that can reach it — TLS proves MikroView's identity
  to the router, not the router's to MikroView — so restrict it on the
  host to your routers' addresses.
- **The router-backup drop box's port (`47022/tcp`) is published but not
  listening yet.** `install.sh` and `deploy/docker-compose.yml` always map
  it (the `docker run` and Compose examples above leave it out, so add
  `-p 47022:47022/tcp` or a `"47022:47022/tcp"` line if you want the drop
  box), because a container's own port
  mapping can't be flipped on and off the way the switch that actually
  opens it can — see
  [docs/configuration.md](configuration.md#router-backups-over-sftp-issue-394).
  Nothing answers on it until an admin opens the drop box from
  Settings → router backups; firewall it to your routers' addresses the
  same way as the syslog port once it is on.

You can also limit which addresses reach the web UI from MikroView's own
side, with `ui.allow` in `config.yaml`; it is a file-only setting, and
[docs/configuration.md](configuration.md#limiting-which-addresses-can-reach-the-web-ui)
covers it, including how to get back in if you lock yourself out.
[SECURITY.md](../SECURITY.md) has the rest of the deployment hardening
advice.

## From source

```sh
mkdir -p deploy/mikroview/keys deploy/mikroview/data
chmod 755 deploy/mikroview deploy/mikroview/keys
cp -n deploy/config.example.yaml deploy/mikroview/config.yaml
# edit deploy/mikroview/config.yaml with your router(s)' names/IPs, then:
chmod 644 deploy/mikroview/config.yaml

# the encryption key, and the data folder for uid 1000 (explained below)
(umask 077; set -C; head -c 32 /dev/urandom | base64 > deploy/mikroview/keys/history.key)
sudo chown 1000:1000 deploy/mikroview/keys/history.key deploy/mikroview/data
docker compose -f deploy/docker-compose.yml up -d --build
```

MikroView **refuses to start without the key** ([CFG-0083](configuration.md#cfg-0083)), and cannot write to a `data` folder uid `1000` does not own. The key and `chown` lines above fix both, and are safe to run again: an existing key or `config.yaml` is never overwritten. The reasons, the `sudo`-free form (run it from `deploy/`) and keeping a copy of the key are in [the Compose steps](#prebuilt-image) and [the key](#the-key-make-it-once-before-the-first-start).

Then follow [docs/routeros-setup.md](routeros-setup.md) to point
your RouterOS device(s) at the container, and open
`https://<docker-host>` (port 443). A plain `http://<docker-host>`
request on port 80 redirects there automatically. MikroView serves TLS
by default with a
self-generated certificate (see [docs/configuration.md](configuration.md#tls)),
so your browser will show an untrusted-certificate warning on first
visit until you import that certificate -- expected for a self-hosted
admin interface with no external CA, same as Proxmox/TrueNAS/pfSense's
own web UIs.

## Persistent data

The bare `docker run` in [the no-script form](#the-no-script-form) mounts a **named volume** over
`/var/lib/mikroview` -- where flags, local accounts, detector on/off
toggles, the new-device detector's MAC registry, and the self-generated
TLS certificate all persist. That no-folder default is deliberate: once
you've set up authentication or have flags worth keeping, losing them
on every `docker compose down` or image update -- not just a plain
restart -- would be a bad surprise, not an edge case. Docker populates
a fresh named volume from the image's own `/var/lib/mikroview` on first
use, ownership included, so there's no setup step needed. The tradeoff
is that you can't `cat`/`cp`/back up the files directly from the host --
you'd go through `docker run --rm -v mikroview-data:/data ...` or
`docker cp` instead.

Both compose files above mount `mikroview/data/`, inside the app
folder, instead -- a plain bind mount, so you can browse and back the
files up directly from the host. It needs one extra step first:
MikroView runs as a fixed non-root user inside the container, **uid
`1000`, gid `1000`** (the same identity used by the `--chown` in the
Dockerfile, and the first account on most Linux hosts -- likely you),
which can't chown a host directory the way a root-run container could.
Pick one before starting:

```sh
# Preferred: exact uid/gid ownership, nothing broader
mkdir -p mikroview/data
sudo chown 1000:1000 mikroview/data
```

```sh
# No root available on the host: open it up to everyone instead
mkdir -p mikroview/data
chmod 777 mikroview/data
```

If you'd rather have the named volume's opaque, no-setup persistence
instead of the bind-mounted folder, swap
`./mikroview/data:/var/lib/mikroview` in the compose file for a named
volume of your own -- naming paths explicitly like this is the old way
and still works exactly as before; see docs/decisions/app-folder.md.

The same fix applies to any other host path you bind-mount over a
`/var/lib/mikroview/*` sub-path (e.g. `flags.storePath`, `auth.storePath`,
`tls.storePath` — see [docs/configuration.md](configuration.md)). Read-only mounts like `config.yaml` don't need either fix —
world-readable (`chmod 644`, as in the Quickstart above) is enough, since
the container only needs to read it, not own it.

If a bind mount is misconfigured (wrong ownership), MikroView refuses to
start rather than running on it: it logs which store and directory
failed, the uid/gid it is running as versus the directory's actual
owner, and the exact `chown` that fixes it, then exits. Under
`restart: unless-stopped` that means a restart loop, not silent data
loss -- fix the ownership and the next restart comes up clean.

## Running as a different account

MikroView needs no special support to run as an account other than the
image's own uid `1000` -- Docker's own override does the whole job.
Add a `user:` line to the compose file:

```yaml
    user: "2000:2000"
```

or pass `--user 2000:2000` to `docker run`. The binary has no notion of
its own uid; it just opens its files, so whichever account Docker hands
it works as long as that account owns the two mounted paths
(`/var/lib/mikroview` and `/etc/mikroview`).

**Bind mounts** (the `mikroview/` folder layout above) need nothing
extra beyond the ownership step in "Persistent data" -- `chown` the
folder to whichever uid/gid you put in `user:` instead of `1000:1000`,
and it works exactly as before.

**Named volumes are the trap.** A fresh named volume is filled in from
the image the first time a container is *created* against it, ownership
included -- so a new `mikroview-data` volume comes up owned by uid
`1000`, and `user: "2000:2000"` fails at the very first start:

```
the auth store at /var/lib/mikroview/users.json is not usable: permission denied
Refusing to start: continuing would appear to work while silently discarding
every change to that store on the next restart.

MikroView is running as uid 2000, gid 2000.
/var/lib/mikroview is owned by uid 1000, gid 1000 with mode 0755.

Fix it by giving MikroView ownership: sudo chown -R 2000:2000 /var/lib/mikroview
```

Fix it with a throwaway container against the named volume, the same
idea as the `chown` for a bind mount, just aimed at the volume instead
of a host path:

```sh
docker run --rm -v mikroview-data:/var/lib/mikroview alpine \
    chown 2000:2000 /var/lib/mikroview
```

One wrinkle: that volume is still completely empty (MikroView never got
far enough to write anything to it), and Docker repeats the same
image-owned copy-in on every *new* container it creates against an
empty volume. So chowning it and then running a fresh `docker run` or
recreating the container puts you right back at uid `1000`. What you
want instead is for the *existing, already-failed* container to come
back up -- under `restart: unless-stopped` (the shipped compose file's
default) it is already looping and picks the fix up on its own next
attempt, or start it by hand with `docker start <container>` /
`docker compose up -d` (which reuses the existing container rather than
recreating it). Either way, once the chown has happened, that same
container starts clean.
