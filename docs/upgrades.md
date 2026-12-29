# Upgrading MikroView

What you can expect when you replace a running MikroView with a newer
build, and what MikroView does for you at that moment. The reasoning
behind these rules is in `docs/decisions/upgrade-framework.md`; the
issues that implement them are linked from there.

## The promise

**Any released version upgrades to the current one in a single step.**
Stop the old build, start the new one on the same data, and it brings
the data up to date itself. You never have to install an in-between
version.

A "released version" is any `v*` tag: `v0.1.0` onwards. An install that
predates the first release is treated as the oldest state MikroView
knows how to read, and upgrades the same way.

## Upgrading to 0.6.0: chown your bind mount first

0.6.0 changes the container's user from uid/gid `65532` to `1000`
(#1210) — 1000 is the first account on most Linux hosts, so a file you
mount in is now readable as it stands, where `65532` needed a `chown`
first. This is the one step the single-step promise above does not
cover by itself: a data directory or a secret file (the Postgres DSN,
`history.keyFile`, a TLS key) written by the old image is owned by
`65532`, and the new container cannot write to it until you hand it
over.

Stop MikroView, then hand it over:

```sh
# bind mount
sudo chown -R 1000:1000 /path/on/host/data
```

```sh
# named volume
docker run --rm -v mikroview-data:/data alpine:3.22 chown -R 1000:1000 /data
```

Mounted secret files want the same treatment — `sudo chown 1000:1000
postgres-dsn` and so on — unless you already own them as uid 1000. Skip
this and MikroView's own startup check refuses to start rather than
silently losing data (see [docs/install.md](install.md#persistent-data)'s
"Persistent data" section for what that refusal looks like); chown the
directory it names and restart.

## Upgrading to 0.6.0: the compose file mounts one app folder, not a named volume

If you run `deploy/docker-compose.yml` as shipped (or copied it), 0.6.0
changes what it mounts. Before, your config was one file
(`./config.yaml:/etc/mikroview/config.yaml:ro`) and your data lived in a
Docker-managed named volume (`mikroview-data`). Now it mounts one app
folder, `./mikroview` — read-only for config, and `./mikroview/data`
underneath it read-write for data — and the file no longer declares the
`mikroview-data` volume at all.

**What you'll see if you just pull and run `docker compose up -d`:**
Docker creates an empty, root-owned `./mikroview` because nothing is
there yet. Your old named volume is untouched, but nothing in the new
file mounts it any more. A missing `config.yaml` is not itself fatal —
defaults cover it — but `./mikroview/data` is root-owned along with the
rest of that new folder, so it is not writable by the container's uid
1000, and the startup check refuses to start rather than silently
discard your writes: it exits at boot instead of starting on your old
data.

**What to do first, before `docker compose up -d`:**

1. Create the folder and put your config where the container now looks
   for it: `mkdir mikroview && cp config.yaml mikroview/config.yaml`.
2. Bring your data across, either way:
   - **Move it into the new bind mount** (matches the shipped file): use
     `mikroview -migrate-data` to copy the named volume's contents into
     `./mikroview/data` — the full command and the ownership it needs
     first are in
     [docs/configuration.md](configuration.md#moving-the-data-directory)'s
     "Moving the data directory" section — then do the chown above.
   - **Keep the named volume**: uncomment the `volumes:` block at the
     end of `deploy/docker-compose.yml` and swap the data line above it
     back to `mikroview-data:/var/lib/mikroview`, exactly as the comment
     there says. Nothing else about your setup changes — you're only
     re-pointing the compose file — but the volume itself still holds
     files owned by `65532`, so you still need the chown above, in its
     named-volume form: `docker run --rm -v mikroview-data:/data
     alpine:3.22 chown -R 1000:1000 /data`.
3. Run `docker compose up -d`.

This only affects the shipped compose file. If you mount config and data
separately yourself — the old way, still supported, see
docs/configuration.md — nothing here changes for you.

## Upgrading to 0.6.0: routers must be enrolled

0.6.0 stops trusting a router's own pushed configuration to say which
address its syslog comes from (#1281). From this version on, a syslog
source is accepted only once it is the address you declared under
`devices:` in config.yaml (`sourceIp`), or once it has redeemed a
one-time ingest token you mint for it from the Entities screen. Until
then, its lines are refused and shown under "Refused senders" rather
than counted at all.

**Plainly: if a router was only ever sending logs, and you never gave it
a `sourceIp` in config.yaml, its logs stop being accepted the moment you
upgrade, and stay refused until you enrol it.** A router you declared
with `sourceIp` needs nothing — it keeps working exactly as it did.

Enrol it by hand:

1. Open the Entities screen and find the router beside your others (or
   press **+ add a router** first if it has never pushed anything at all
   — routers that only send logs, never a push, have no entry to enrol
   until you add one by name).
2. Press **Re-enrol…** to open the setup wizard at **Mint the ingest token**.
3. Give your password. MikroView opens
   the syslog port for that one address while the token is pending, and
   asks who you are because minting the token is what opens it — holding
   an admin session is not enough on its own.
4. Paste the block the wizard shows, whose last line is the enrol line,
   and let the router run it once.
5. The router's next log line carrying that token is what enrols it;
   everything after that is accepted normally.

If you gave the wrong address, the router is turned away and its real
address is listed on the Paste once step, in the refused-sender box.
Press **enrol at <address> instead** there to point the enrolment
window at it — the token you already pasted stays as it
is, so there is nothing to paste into the router again.

Until you do this, that router's traffic is refused, not silently
dropped: it is listed under "Refused senders" beside your routers on the
Entities screen so you can see exactly which addresses are waiting on
you. The syslog port itself now refuses the connection outright from an
address it does not recognise, except for the one address an enrolment
token is currently pending for — that window is what lets the router's
own enrol line reach the port in the first place.

### Routers you enrolled before this release

Registering was a separate wizard step in the release that added it.
The current wizard has no Register step: a router is registered the
moment its enrol line is accepted, dated when it enrolled, and that is
what the earlier release's registration now means as well. A router
that was already enrolled when you upgraded to that release was treated
as registered, dated when it enrolled.

## Upgrading to 0.6.1: every local account needs a second factor

0.6.1 makes a second factor mandatory on every local account — the
admin's and everyone else's — not just something you could choose to
turn on. SSO-only accounts are unaffected: your identity provider
already does this job for them. See
[docs/authenticator-app.md](authenticator-app.md) for how the two kinds
work.

**What you'll see:** the first time each local account signs in after
the upgrade, MikroView stops it at a "set up your second factor" screen
and won't let it go anywhere else until one is active. An account that
already had a factor before the upgrade sees nothing different — this
only affects an account with none. You'll need either an authenticator
app on a phone (Google Authenticator, 1Password, Bitwarden, or similar)
or a device that can hold a passkey (a fingerprint, face or screen-lock
PIN, or a physical security key).

**If someone gets stuck partway through:** the ten recovery codes
MikroView shows the moment the first factor is confirmed are the normal
way back in if a phone or passkey later goes missing — see "Save your
recovery codes" in docs/authenticator-app.md. Short of that, an admin
can clear a stuck user's factor from Settings → **people** → their row
(they don't need that user's password to do it), and an admin locked
out of their own factor uses `mikroview -clear-second-factor
<username>` at the console instead, since the admin can't clear their
own factor from the web interface. Both are covered in full under "If
you lose access to your second factor" in docs/authenticator-app.md.

**If an account already holds a passkey:** MikroView now refuses to
start unless `publicUrl` is set to an `https://` address it reaches
(or `http://localhost`) — booting anyway would leave that passkey
unable to sign anyone in, silently. Set `publicUrl` in the
configuration, or run `mikroview -clear-second-factor <username>` for
each affected account, then start again. An install where nobody has
registered a passkey is unaffected. See "Public URL" in
docs/configuration.md.

## Upgrading to 0.7.0: mount a key first, and take a copy

0.7.0 moves sign-in onto the gauntlet library (#1202) and stamps the
data **schema 4**. Your accounts, API tokens and recovery keys are read
where they are; nothing is copied or converted. Two things are on you
before you start the new build.

**1. Mount a key.** From 0.7.0 MikroView seals its accounts, API tokens,
recovery keys and sign-in history under `history.keyFile`, and **refuses
to start without one** ([CFG-0083](configuration.md#cfg-0083)). It stops
before writing anything, so a missing key costs you a failed start and
nothing else. If you installed with `install.sh`, you already have one
(and running it again keeps it). If you installed with Compose, or by hand,
you may not -- before 0.7.0 a key was optional. Make one first, following
[docs/install.md](install.md#the-key-make-it-once-before-the-first-start),
and keep a copy of it somewhere safe, apart from the data: a lost key
cannot be recovered, and without it the sealed accounts cannot be read.
This applies on Postgres too.

**The key has to be in place before you upgrade.** 0.7.0 does not seal
plaintext data in place. An install that ran without a key has its
accounts, tokens, recovery-key digests and drop list in the clear, and
0.7.0 refuses to start on any of them: the account stores on files or on
Postgres, the drop list as a file, including when this start would move
it onto Postgres. It says the data was written without a key before
v0.7.0, leaves it exactly as it is and prints no setup code. Restore a
sealed copy (one taken while a key was mounted), or move the plaintext
file aside and start fresh, which means creating the admin account again.
A drop list that is already in Postgres is left as it is: like every
store there apart from the account stores, it is not sealed. The schema
moves to 4 only once every one of those stores has opened sealed and
every file has moved onto Postgres, so a refused start, or one where a
file did not move, leaves it at 3 and the release you came from can
still read the data. If the schema stamp itself cannot be written, 0.7.0
refuses to start rather than run without it.

**2. Take a copy of your data.** Stop MikroView, then copy the data
directory (or run `pg_dump` for Postgres). MikroView does not take one
for you. This is the only way back, for the reason in "Going back"
below. For a bind mount:

```sh
cp -a mikroview/data mikroview-data-before-0.7.0
```

or for a named volume:

```sh
docker run --rm -v mikroview-data:/from:ro -v "$PWD:/to" alpine \
    cp -a /from /to/mikroview-data-before-0.7.0
```

The copy holds your accounts exactly as they are now, readable without the
key, so keep it as private as the data directory itself and delete it once
you are sure you will not go back.

**What you will notice afterwards:**

- Everyone signs in again at least once a day, and after an hour idle.
  Sessions are now 1 hour idle and 24 hours in total at most; a longer
  `sessionTTL` or `sessionMaxLifetime` in your config is cut down to
  those, with no warning.
- With `publicUrl` set to an https domain name and no `auth.adminPasskey`
  set, an admin who has no passkey is held at a passkey enrolment screen
  at their next request.
- New API tokens expire after a year; making any token asks for the
  admin's password. Scripts that read errors from `/api/auth/*` or
  `/api/tokens` meet Problem Details instead of plain text, and a reverse
  proxy that adds basic auth to MikroView breaks sign-in. The
  [CHANGELOG](../CHANGELOG.md) has the full list.
- MikroView now fetches a list of common passwords from GitHub about once
  a day; see [Choosing a
  password](configuration.md#choosing-a-password-what-is-refused-and-the-password-list-fetch).

## What happens at start

1. MikroView reads the schema version its data was last written by.
   No version on disk reads as the oldest schema.
2. If the data is **newer** than the build — you have started an older
   MikroView on data a newer one wrote — it **refuses to start** and
   says so: which version wrote the data, and that you need that build
   or a newer one. It never writes an older shape over newer data.
   On Postgres, builds from 0.7.0 on refuse the same way when the
   `schema_version` table holds a migration they do not contain; they
   name the stored and the known versions and say to run the newer
   release or restore the copy you took before upgrading. Nothing is
   migrated or written, and no setup code is printed.
3. If the data is older, it runs each pending migration in order, one at
   a time, stamping the schema version after each one lands. A
   migration writes a new document beside the old and swaps it in only
   when it is complete, so an upgrade interrupted part-way leaves the
   old document as it was and resumes from that migration next start.
4. It records the build version it is now running, so the next start
   can tell whether it was an upgrade.

On the Postgres backend the migrations are SQL, each in its own
transaction, with the same effect: a migration either lands whole or
not at all.

## Where the schema version is kept

On a file-backed install it is `schema.json` in the data directory, next
to the stores — a number and the build that wrote it, in plain JSON. It
holds no data of yours, so it is readable without a key: MikroView has to
read it before it knows whether it may open anything else.

A data directory with no `schema.json` is schema 0, which is every
install from before this existed. Nothing to do: MikroView stamps it on
the next start.

On Postgres it is the `schema_version` table, as it has always been. The
migration numbers are the same list for both, so "schema 4" means the
same thing either way, even though some migrations only have work to do
on one of them. Schema 4 (0.7.0, "accounts and tokens on gauntlet") has no
data change of its own: it is a stamp, written once the auth stores and the
drop list have been sealed.

`-backup` and `-restore` (see docs/configuration.md, "Backing up and
restoring") carry `schema.json` along with every other store, so a
restore comes back stamped at the schema it was actually taken at rather
than reading as a fresh, unmigrated install and repeating migrations
that already landed. A backup taken by a build from before this existed
has no `schema.json` to carry, and restores as schema 0 — correct for
data that old.

The refusal in step 2 above looks like this, with the paths and versions
of your install:

```
schema │ the data in /var/lib/mikroview is at schema version 4, but this build of MikroView
         only knows schema version 3 -- it was last written by MikroView v0.7.0, so you need
         that build or a newer one. Refusing to start rather than writing: an older build
         would overwrite newer data in shapes it does not understand, and there is no way
         back from that
```

Start the version it names (or anything later) and it comes up on the
same data.

## Interrupting an upgrade is safe

Each migration publishes its new document by writing it alongside the old
one and renaming it into place, and the schema version is stamped only
once that has happened. So a MikroView killed mid-upgrade — a power cut,
`docker kill`, an OOM — is always in one of two states per migration:
finished and stamped, or not started as far as anything on disk can tell.
The next start picks up at the first migration that did not finish. There
is nothing to repair by hand, and no half-written document to find.

A migration that fails (rather than being killed) stops the start, names
itself, and leaves the data at the last version that did land.

## A note for the curious: migrations carry their own copy of old shapes

A migration that reads a document written by an older MikroView keeps its
own frozen copy of what that document looked like, rather than reusing
the store's current one. The store's shape is free to change with the
next release; the migration's copy is not, so a migration written today
still reads a 2026 document the way it was actually written. It is the
rule that makes "any version to current" hold as the code moves on, and
it is written at the top of the migration list in the source so it is
read by whoever adds the next one.

## What you see afterwards

After an upgrade, MikroView tells you in the interface that it upgraded,
from which version, and what — if anything — you have to do by hand. The
one recurring item is the router: the setup wizard's pasted script
changes between versions, and the router does not update itself.

A line appears at the top of the page, under any connection or
configuration banner:

> upgraded from v0.4.0 · routers set up before it need the setup block pasted
> again · Re-enrol… on each gives it

Once your routers report their own setup, it counts them:

> upgraded from v0.4.0 · 2 of 3 routers still on the old setup · Re-enrol… on
> each gives the setup block to paste again

It has two controls. With one router behind, the first is **re-enrol…** and
opens setup for that router; otherwise it is **show routers**, which opens
Entities, where each router that is behind says so and has **Re-enrol…**.
Re-enrol… asks for your password every time; first it asks for the address, or
the push and backup choices, if MikroView has no record of them. The block it
gives carries a one-time line good for 15 minutes. Until you paste it nothing
changes and the router keeps sending; a block you do not use simply expires.
After the paste, the card's line goes within a few minutes and the top line
follows. The wizard's logging block is safe to paste again at any time: it
updates what is already there in place, so pasting it on a router that is
already set up changes nothing it should not.

Re-enrol… with push or backup makes a new ingest key named `setup-<router>`
and leaves the earlier one valid. Once the router is sending again, revoke
the older key of that name under Settings, **keys**; the rows say when each
was minted, so the older one is the one minted earlier.

**done** says you have dealt with it, and the line goes for good. It is
recorded on the server, not in your browser, so one admin pressing it
settles it for everyone and it stays settled across restarts. The next
upgrade raises a new line of its own; this one does not cover for it.

Only an admin sees the line, because only an admin can act on it. There
is no ✕ — `done` is the dismissal, and it says what it claims.

You will not always need to press it. A router running a current script
tells MikroView what the setup wizard left on it, so once every router
reports the current setup the line clears itself and nobody has to
confirm anything. While every router is reporting, `done` is not offered
at all: the count is the real answer, and the remedy is the paste, not a
dismissal. `done` stays available whenever some router has never
reported — a router still running a script pasted before this reporting
existed — because then MikroView genuinely cannot tell, and your word is
the only thing that can settle it. A router with push off, or a relay
declared in config.yaml, never reports, so `done` is what settles it.

An account that signs in only through an identity provider cannot mint the
block: Re-enrol… refuses it on purpose. Use an admin account that has a
password.

The line never appears on a first install (there is no version to have
upgraded from), and never for a downgrade — an older build refuses to
start on newer data, as above.

## Going back

There is no downgrade. Once a migration has landed, the data belongs to
the build that wrote it, and an older build will refuse it. If a new
build has a problem, the fix is a newer build. If you want the option of
returning to the old version anyway, take your own copy of the data
directory (or a `pg_dump`) before you upgrade; MikroView does not take
one for you. Going back means stopping MikroView, putting that copy back
and starting the old version on it.

The refusal is on both backends from 0.7.0. On files it has always been
the schema number in `schema.json`. On Postgres it is new in 0.7.0: earlier
builds skipped a migration they did not know and ran on. That is why a
0.6 build started against a 0.7.0 database is **not** stopped by a version
check. It is stopped only because it cannot read the tokens row, which
0.7.0 seals, and fails to start. Do not rely on that accident -- restore
your copy instead. Every build from 0.7.0 on refuses a database newer than
itself.

One change on Postgres does not alter the schema number. The first start on
a release after 0.9.0 rewrites the four sign-in rows (accounts, API tokens, sign-in
history and recovery keys) in a newer sealed format. 0.9.0 and earlier cannot
read that format, so they refuse to start with "unsupported sealed-document
version 2" instead of the message about versions. The way back is the same:
restore the `pg_dump` you took before upgrading.

### Signing in after going back

**Going back to v0.11.0 or later, there is one more step after putting a copy
back by hand** (the files, or a `pg_dump`). Earlier versions do not have this
command: for those, see
"If you go back to a version without the command" below. With the copy in
place, run this once:

```sh
mikroview -forget-browsers
```

It makes MikroView forget the browsers and countries every account has signed
in from, so nobody's first sign-in is held. It asks for nothing, and leaves
passwords, second steps, recovery keys and roles as they are. A second step
that was started but not confirmed has to be started again. MikroView may be
running or stopped. With Docker Compose, use
`docker compose exec mikroview /mikroview -forget-browsers` if it is running,
or `docker compose run --rm mikroview -forget-browsers` if it is stopped.

- `mikroview -restore` does this itself. There is nothing more to run, unless it
  was stopped before its last line, `restored … store(s) from …`: then run
  `mikroview -forget-browsers` once as well.
- It works only if the version you are going back **to** has the command. What
  matters is not the version you are leaving. For an older version, see below.
- Each account's first sign-in afterwards is not checked for a new browser or
  country. The password and second step are still asked for.

**If you go back to a version without the command**, read on.

Your first sign-in may be **held**, even with the right password and code.
Each sign-in gives your browser a new cookie, and the copy only knows the
cookies from when it was made, so a browser that has signed in since then
counts as new. What lets you in:

- a passkey as the second step, if it was registered before the copy was
  made: that is never held;
- one admin only: the escape code MikroView writes to its log;
- more than one admin: there may be no escape code, because each admin is
  expected to let the other in, and both can be held at once. Run
  `mikroview -clear-second-factor <username>` with a
  [recovery key](configuration.md#recovery-keys). It also removes that
  account's second step, so set it up again afterwards.

The copy only knows the recovery keys you had when it was made. So **before
you go back, have those keys at hand**: any made or replaced since then will
not work. If you had none at that point, run
`mikroview -generate-recovery-keys` once the old version is running.
[Getting past a held sign-in](configuration.md#getting-past-it) has the
details.

## How this is tested

For every released version there is a recorded data directory — what
that version actually wrote after a scripted session, with made-up
users and tokens. There is also a database dump per schema version,
taken from the first release that carried each migration, because the
database's stages are the migrations rather than the releases. The
recordings are not in the repository (a data directory holds password
and token hashes and TLS keys, and a secrets scanner rightly cannot
tell a made-up one from a real one); they live in the project's package
registry, and CI fetches them before the test.

Every change to MikroView opens each of them with the current build and
checks the result: the migrations run, the users can still sign in, the
watchlist, flags, entities and coverage declarations are still there
and still mean what they meant. The database dumps get the same
treatment — each is restored into a database of its own, opened, and
asked the same questions.

Tagging a release records both halves by itself. The job waits for that
version's image to be published, runs the recording, and uploads it to
the package registry along with a small manifest saying what it
created. It cannot commit that manifest — the credential CI runs with
can write a package and nothing else — so the manifest travels with the
recording and the tests read it from there until someone commits it.
That keeps the next change tested against the release that just
shipped, with nothing to remember.

Recordings prove that old data opens. They do not prove that an old
*installation* updates, so before a release the **upgrade matrix** does
that for real: on the merge request that promotes `dev` to `preview`, CI
installs an older release the way its own documentation said to, signs
in, adds a viewer, a token, a router and some traffic, then runs the
documented update to the new build on the same storage. It does this
from each of the last three releases with `install.sh`, and from the
newest one with the Compose file and on Postgres. Afterwards both
accounts must sign in, everything must read back, the certificate and
the key must be the same, a new line from the router must arrive, and
the log must have no error that this page does not announce. Any cell
that fails, or cannot run, blocks the release. Going back is not tested:
there is no downgrade (see "Going back" above).
