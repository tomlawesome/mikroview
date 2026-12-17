# Event retention on disk: encrypted daily files, off until a key is supplied

**Status:** Decided (owner and Fable 5, 2026-09-02). Build tracked on #798.

**Update, 2026-09-26 (#1357, owner's decision): point 3's "is the
default" no longer holds.** `history.enabled` now defaults to `true`,
and `install.sh` gives a fresh install a key so it actually retains
something from the start. The mechanism below is unchanged: there is
still no unencrypted mode, so memory-only is exactly what an install
with no key mounted gets, on the same terms this document always
described (superseded: see the addendum of 2026-10-10, a keyless install now
refuses to start) -- only which state a bare install with no config file lands
on has changed.

## Context

The replay corpus is the in-memory ring only (`internal/engine/corpus.go`,
`MemoryCorpus`). Its size is the operator's memory slider (#796), bounded by
what the host can spare — so past that ceiling, memory cannot hold more, and
Try's receipts (#786) say "in the last 4h" when a fortnight would be the
honest basis for loosening a threshold. `evaluation-engine.md` open question
2 named longer retention an anticipated decision to be taken with sizing
numbers; this is that decision.

## Sizing

At the recommended 12–15 events/s, 15 × 86 400 ≈ 1.3 M events a day. The
ring's 626 bytes per event is the *in-memory* cost (Go structs, string
headers); packed on disk an event is ~60–80 bytes, and syslog-shaped rows
compress 5–10×. So:

- packed: ~100 MB/day; packed and compressed: ~20 MB/day.
- 30 days compressed: ~600 MB. A 1 GiB cap is only reached at an untuned
  rate (the six-minute-ring case, ~560 events/s), which is why a byte cap
  exists alongside the day count.

## Decision

1. **One encrypted, compressed file per day** in the data directory, holding
   the same events the ring holds, appended as they arrive. Not Postgres:
   Postgres is optional here (`postgres-backend.md`), so a Postgres-only
   history would leave the default install with none; replay is a
   front-to-back scan that files serve as well as anything; and a Postgres
   table is no more protected at rest than a file.
2. **Encrypted at rest, key held outside the data directory.** The key comes
   from a secret file the operator mounts (never in the data directory, never
   in config, never in an environment variable — the house secret rule).
   Copying the data directory or a backup yields nothing readable. Root on
   the running host can still read what the process can; only not retaining
   at all avoids that.
3. **Memory-only stays a first-class mode, and is the default.** No key
   file means no disk retention: the corpus is the ring, exactly as today.
   With a key present, disk retention is still a switch the operator turns
   on, beside the memory slider, and can turn off again — turning it off
   deletes the retained files. An operator who wants nothing on disk is
   choosing that, not missing a step.
4. **Two operator settings**: days to keep (default 30) and a byte cap
   (default 1 GiB). Oldest day dropped first when either is hit.
5. **Replay reads ring plus files** through the existing `Corpus` interface
   (single construction site, `corpus.go` `NewMemoryCorpus`). A receipt
   states the window actually held, never the setting — the standing rule
   that an absence of ours is never reported as a fact about the network.
6. Retained files are excluded from any backup MikroView itself produces
   (#394) unless a later decision says otherwise.

## Superseded

- Plain files relying on disk encryption: rejected by the owner — thirty days
  of who-talked-to-whom in plaintext is exactly what an attacker on the box
  wants.
- Postgres as the retained store: not more secure at rest, and not always
  present. A "store history in Postgres when configured" option can be filed
  later behind the same interface.
- The in-memory 626 B/event figure as the disk estimate: it overstated the
  need by roughly ten times.

## Consequences

- Anything replay-shaped keeps building against `Corpus`, not `MemoryCorpus`.

## Amendment, 2026-09-05: the same key now covers the state store and warm restart too (#853)

**Status:** Decided (owner, 2026-09-03; built 2026-09-05).

The consequence recorded above -- "the state store is still plaintext on
disk ... a separate question for M8" -- is settled. The owner's decision,
recorded verbatim on #853 and not reopened here:

1. **One key, not two.** The state store uses the same key mechanism as
   event retention (`history.keyFile` / `MIKROVIEW_HISTORY_KEY_FILE`).
   There is no second key file to generate, mount or lose track of.
2. **No key, no storage.** Without a key, the file-backed state store
   refuses to persist. No plaintext fallback: nothing MikroView writes to
   disk is ever in the clear. This is a **severe change from every earlier
   release** for a default install: before this amendment, none of the
   state store needed a key at all, and every MikroView release before it
   persisted accounts, flags, entities and the rest to plain JSON with no
   configuration. From this build, a deployment with no `history.keyFile`
   mounted keeps all of that in memory only -- including accounts and API
   tokens, which are not called out in the "accepted cost" list below
   because that list is illustrative, not exhaustive; the rule is "every
   file the file backend writes," with no exception carved out for any
   one store.
3. **No migration path from plaintext files to encrypted, pre-1.0.** If a
   key is removed after being used, storage stops; the files it left
   behind are not decrypted back, and a document that fails to decrypt is
   refused the same way a corrupt document is (`persist.Open`, #378) --
   not silently treated as absent.
4. **Postgres is unaffected.** Encrypting a Postgres-backed store was
   considered and rejected for this build: Postgres already has its own
   at-rest custody, and MikroView already requires `sslmode=verify-full`
   for the connection (see `docs/decisions/postgres-backend.md`), so a
   second encryption layer on top would protect against a narrower threat
   (the database's own storage being read directly) that the operator's
   choice of Postgres, and its own hardening, is already responsible for.
   Revisitable if that stops being a safe assumption for some deployment
   shape.
5. **Warm-restart snapshots (#795) are covered too**, under the same key,
   with the same "no key, no warm restart" rule: with none configured the
   process starts cold, exactly as it did before #795 existed.

### What actually changed

- `internal/retention`'s `Key` type gained an exported `Derive` (the HKDF
  step, previously private) and `Seal`/`Open` (a whole-document AES-256-GCM
  envelope, alongside the existing per-day event-file framing) so other
  packages holding the same key reuse this package's cipher and key
  derivation rather than each inventing their own. Nothing about the event
  file format itself changed.
- `internal/persist` gained `EncryptedFileBackend`, a `Backend` that wraps
  `FileBackend` and seals/opens every document under a `retention.Key`. It
  passes the same shared contract test (`internal/persist/contract_test.go`)
  every other backend does.
- `storage.go`'s `backendFor` -- the one place that decides where every
  JSON-file store lives -- now returns that encrypted backend when
  `history.keyFile` is configured, and `(nil, nil)` ("persistence not
  configured", the same signal an empty `storePath` already produced) when
  it is not. `openAuthStoreForCLI`/`openRecoveryStoreForCLI` (the
  `-recover-admin-account`/`-transfer-admin` family) refuse loudly on that
  `nil` rather than silently handing a recovery command an empty in-memory
  store.
- `internal/snapshot`'s `Writer`/`Load` take a small `Sealer` interface
  (matching `retention.Key`'s `Seal`/`Open` signatures) rather than the
  concrete type, because `internal/retention` imports `internal/store`,
  which imports `internal/snapshot` for the `Part` interface -- a direct
  import the other way would be a cycle.
- `-backup` reads through its own key-aware backend choice
  (`backupReaderFor` in `backup_cli.go`), deliberately not `storage.go`'s
  `backendFor`: a backup's job is fidelity with whatever is
  actually on disk (a file predating this amendment, or one from a
  deployment that has since removed its key), which is a different
  question from whether the *live server* persists a store at all with no
  key configured. With a key, the backup envelope stays plain, readable
  JSON -- the tools run with the key available, so there is no reason for
  a backup file to itself be undecipherable without that same key mounted
  wherever it is opened. `-restore` only ever writes a store sealed: with no
  key configured it refuses before changing anything, `-force` or not
  (#1547).

### Not settled by this amendment

Whether accounts, tokens and recovery-key digests specifically should have
kept an unencrypted fallback when no key is configured -- given how central
login is to using the product at all -- was considered during the build and
decided against in favour of the literal "every file the file backend
writes" rule already quoted above, but the owner had not explicitly
ratified that specific consequence (as opposed to the general rule).
Resolved the same day; see the addendum below.

## Addendum, 2026-09-05: rule 6 -- accounts, tokens and recovery keys are exempt (#853)

**Status:** Decided (owner, 2026-09-05). Ended by the addendum of 2026-10-10 below.

Rule 2 above ("no key, no storage ... no exception carved out for any one
store") is amended. The question left open in "Not settled" was put to the
owner and answered the other way: three stores keep persisting to a plain
JSON file with no key configured, exactly as every MikroView release
before this issue --

- `auth` (accounts, `cfg.Auth.StorePath`)
- `tokens` (`cfg.Auth.TokensStorePath`)
- `recovery_keys` (`cfg.Auth.RecoveryKeysPath`)

The reasoning: all three hold only one-way hashes -- Argon2id password
hashes, SHA-256 token hashes, hashed recovery keys -- so encrypting them
protects nothing that a plaintext copy would actually expose. What a
plaintext copy discloses instead (usernames and roles for accounts, token
names for tokens) is accepted, the same trade every earlier MikroView
release made by default. With a key configured, all three are still
encrypted like every other store -- this only changes what happens with no
key.

Every other store keeps rule 2 unchanged: flags, entities, the MAC
registry, rule usage, detector settings, watchlist suggestions and
definitions remain memory-only with no key, no exceptions.

`storage.go`'s `backendFor` implements the exemption with a small
`hashedStores` set checked before the `s.key == nil` return.
`openAuthStoreForCLI`/`openRecoveryStoreForCLI` (main.go) keep their nil
check -- an empty configured path still yields `nil` -- but no longer word
the refusal as needing a key, since that can no longer be the reason.

## Addendum, 2026-09-18: droplist joins the no-key exception (v0.6.0 pre-release audit)

**Status:** Decided (owner ruling, during the v0.6.0 audit). Ended by the addendum of 2026-10-10 below.

`internal/droplist`'s entry store fell through rule 2 like any other store:
memory-only with no `history.keyFile` configured, the common case on a
default install. That meant every operator-authored blocklist entry was
gone on the next restart -- and because the `.rsc` feed a router fetches is
a full sync (`internal/droplist.Script`'s own doc comment: clear the live
list, then rebuild it from whatever the store currently holds), the next
scheduled fetch after a restart pushed an *empty* list, wiping the
router's real entries.

Owner ruling: persist droplist by default, the same way, without needing
`history.keyFile` configured. The reasoning is different from rule 6's --
droplist holds plaintext CIDRs and operator-typed reasons, not a hash of
anything -- but the conclusion is the same: this is not a secret the way a
password is, so encrypting it protects nothing a plaintext copy would
expose, and losing it silently is worse than that exposure.

`storage.go`'s exemption set was renamed `plaintextWithoutKeyStores` (from
`hashedStores`) and now also lists `droplist`; see its own doc comment for
both reasons side by side. As a second, independent safeguard,
`droplist.Store.Persisted()` reports whether a real backend is behind the
store at all, and `handleDroplistPull` refuses to serve the feed
(503) when the store is both empty and unpersisted -- so an operator who
explicitly sets `droplist.storePath` to `""` (still a supported choice)
cannot have that combine with a restart to silently wipe a router's list.

## Addendum, 2026-10-10: rule 6 and the drop-list exception end; the auth stores are the exception to "Postgres is unaffected" (#1202)

**Status:** Decided (owner rulings 2, 11, 13 and 14 in
`docs/decisions/gauntlet-adoption.md`, 2026-10-10; the sealing parts of
rulings 2, 11 and 14 are superseded by ruling 19 there). Merged
into `dev` (2026-11-13, aec97729) for v0.7.0 (was built on `feat/1202-gauntlet`).

Authentication moves onto the gauntlet library, and its account store
refuses to open over a backend that would hold the document in the clear
unless the application sets `AllowPlaintextAtRest`. MikroView does not set
it. That ends two exceptions recorded above:

- **Rule 6 (addendum of 2026-09-05)** -- accounts, API tokens and
  recovery-key digests persisting as plain JSON with no key. Its reasoning
  was also incomplete, as #1441 found: the accounts file holds each
  account's authenticator-app (TOTP) secret, which has to stay readable to
  check a code and cannot be hashed, so a plaintext copy discloses more
  than usernames and roles.
- **The drop-list exception (addendum of 2026-09-18).**

**A key is now required.** MikroView refuses to start without a usable
`history.keyFile` (CFG-0083), in the server, in setup-only mode and in the
four commands that open the account stores. So no install runs keyless any
more, and the exception list (`plaintextWithoutKeyStores`) was deleted
outright rather than trimmed, the drop list included. Rule 2's "no key, no
storage" for the other stores can no longer arise in a running MikroView;
the rest of rules 2 and 3 stand.

**Four auth stores are sealed under the key**: accounts, API and ingest
tokens, recovery-key digests and the new sign-in history. The drop list is
sealed too, on the file backend, like every other file-backed store.

**[Superseded by ruling 19 of `gauntlet-adoption.md`: a plaintext document is refused at any schema, never sealed in place.]** **Sealing in place happens once.** A plaintext document an earlier keyless
release left is sealed on the first start of v0.7.0 (stored schema below
4), and the schema moves to 4 only after every auth store and the drop list
are sealed. From then on a plaintext document is refused. This is the one
exception to rule 3's "no migration path". Left on, anyone able to write
the data folder without the key could plant a plaintext accounts document.

**Exception to rule 4, "Postgres is unaffected".** On Postgres the four
auth stores are sealed too, each row under the key with its own name bound
in, through gauntlet's `persist.Encrypt`. Every other store on Postgres is
still unaffected, for rule 4's reasons. The auth stores are the exception
because they hold secrets a database dump would otherwise carry, and
gauntlet seals its stores on every backend (its ADR-0005).

## Addendum, 2026-11-14: the match log is under rule 2 (#1470)

The watchlist match log (`watchlist.matchLogPath`) was the one store a
keyed install still wrote in the clear: JSON lines, whole matched events
included. It is now under rule 2 like everything else. It cannot be one
sealed document rewritten per match, so it uses the day files' framing,
shared as `retention.FrameLog`: header `MVMLG`, version, per-file salt,
then one AES-256-GCM frame per line, key derived under
`mikroview/match-log/v1/`, additional data the store name `match_log`
and the frame's sequence number. The store name, not the path, so the
file moves with its data directory (#1450). Rule 3 holds: a plaintext
log is refused at start-up, never read or sealed in place, and a frame of
whole length that does not open is refused, never skipped.

The same limit as the day files, said plainly: frames cut off the end
are indistinguishable from a crash tail and are dropped as one (and a
zero-filled tail left by a power loss mid-append is cut back as one; a
header torn by a crash before any frame is written is started again), and the
whole file replaced by an older valid copy is not detected. An
append-only file cannot bind "nothing comes after me" without a commit
record kept elsewhere; the match log is bounded evidence, not account
state.

`-backup` carries the lines as plain JSON lines (the #853 amendment's
"the envelope stays plain, readable JSON") and `-restore` seals them under
the restoring deployment's key (#1452).
