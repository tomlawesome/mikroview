# Changelog

Notable changes to MikroView. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Removals before 1.0 are wholesale — no compatibility aliases or
stub commands are left behind (see [docs/development.md](docs/development.md),
"Removals are wholesale"). This file is where they are communicated, so read it before
upgrading.

`0.1.0` was tagged on 2026-08-07 without its notes being cut, so
everything sat under Unreleased until `0.2.0`. Its section below is the
file exactly as it stood at the `v0.1.0` tag, split back out rather than
rewritten.

## [Unreleased]

## [0.11.0] - 2026-12-29

### Added

- **The map's zoom figure shows the real size, and the fit button goes back to where the map opened** (#1808). The
  figure beside the fit button is now the map's true scale (screen pixels per map unit) in every theme and at every
  width, so a phone shows about 28% for the whole map, not 100%. The button takes any other view to the whole map, and
  from the whole map back to the opening view. A theme may set `openScaleMin` (beside `pane`) in its topography
  options: at phone width, if the whole map would be drawn smaller than that, the map opens at that scale, centred on
  the router.
- **A theme can keep the status parts in the page's title row** (#1810). In
  `statusInHeadQuery` it may name a media query under which the connection, the watch
  mark and the account button are drawn there and not in the dock. Other themes
  look and behave as before.
- **A theme can draw the app's navigation itself** (#1802). A theme's dock is
  now a component the app mounts once and feeds with its places, counts and
  status; while one is supplied the app draws neither its rail nor its bottom
  bar. **Theme authors:** this replaces the old dock object. `DockController`
  and the `dock.tucked` layer are gone, and a theme that still gives the old
  object gets the app's own rail and bottom bar.

### Changed

- **The Glass theme moves to its version 0.5.0** (#492, #1802). Words can be
  read at every step of the Glass slider, over any background. Menus and
  dialogs are solid, or frosted if you choose. On a phone, page titles wrap
  instead of being cut off, the Docket's flags are cards, and the map opens at
  a size its words can be read at.
- **Asking for your own background picture when none is saved answers 204, not
  404** (#1715), at `GET /api/me/background`. The browser no longer logs an
  error for it. A script that looks for the 404 has to look for the 204.
- **The upgrade from each of the last three releases is tested before a
  promotion** (#1580). CI updates a filled installation of each to the new
  image and checks that data, sign-in and settings survive.
- **A release tag is made from a button in the pipeline** (#1564), which first
  checks the version and that the commit is the newest on `main`.
- **RouterOS 7.25.3 is reviewed.** Routers on it are no longer shown as newer
  than MikroView has checked.

### Fixed

- **"Setup behind" now leads to a setup block** (#1846). After an upgrade the line at the top and a router's own
  "setup behind" line sent you to Run setup…, which has no block for a router that is already enrolled. They now name
  **Re-enrol…**, which gives the block to paste. The top line's button is **re-enrol…** when one router is behind, and
  **show routers** otherwise. The top line also updates itself as routers catch up, with no reload. Someone who is not an
  admin sees only "setup behind".
- **A removed theme no longer leaves the page without colours at start-up** (#1784). If the remembered theme is no longer installed, the page starts in the default theme's colours until the app loads.
- **A chosen line no longer drops out of its band for a refresh** (#1825). On the Fall, when many newer ports crowded the band, the chosen line's port could be left out for one refresh; it now keeps a place.
- **With a theme that shows one scene at a time and has no dock, or whose dock fails, the account button, connection word and watch mark are back** (#1828). They are drawn once, in the title row; a dock that throws is dropped and the app's own rail or bottom bar returns.
- **The memory control's figures no longer print over each other** (#1814).
  With a theme that shows them larger, such as Glass, the middle figure ran
  into what the host can spare; it now steps aside by its size as drawn.
- **Four small faults on Topography and the docket** (#1818). The unplanned card's first line stays inside the card, and "dropped" at the router has the same outline as the other words there. On a phone each docket filter box says what it filters. A theme can colour the land beyond the river itself, with `--city-far-bank`.
- **The map no longer asks for all its tables with every batch of log lines**
  (#1826). While a router was busy, the count of doors from the internet could
  stay at "reading…" for as long as lines kept arriving.
- **Backup, restore, `-migrate-data` and account recovery run without the
  notification and sign-in secret files** (#1823). They refused to start when
  one was missing or open to every account, though none of them uses those
  secrets. MikroView itself still needs the files to start.
- **Closing the single sign-on dialog stops its request** (#1784). The browser
  could still be sent to the sign-in provider after you closed the dialog or
  signed out.
- **A custom detection's name is asked for again when the first try is lost**
  (#1784). Its flags could read "Custom detection" until a reload.
- **A firewall rule, address-list entry or service deleted while a router
  reports is now left out** (#1833). It arrived once more with blank counters.
  **To get this, paste the setup block on each router again (Re-enrol… on the router gives it)**: until then a
  router shows "setup behind", and everything else keeps working.
- **Log every rule checks every line of an uploaded export for control
  characters** (#1824), not only setting values, and a refusal names the line.
  Exports as RouterOS writes them are unaffected.
- **Two quick verdicts on one flag always end with the last one** (#1841). On a
  slow connection the first could win, and the flag could come back.
- **A campaign row on the Docket no longer makes the flags table wider than its
  pane** (#1839). Up to 1300 px its verdict buttons are in the line beneath it.
- **The Docket's flags table fits a window under about 850 px wide** (#1719).
  Long flag names wrap; the table no longer runs off the side.
- **A harmless rule pattern is no longer refused when the browser is slow**
  (#1831). The half-second limit on a pattern also counted the time the
  browser took to start the checker. That now has its own, longer limit.
- **The Compose and from-source steps in the install guide work when followed
  alone** (#1829). Each now makes the encryption key and a data folder that uid
  1000 owns, and says to uncomment `environment:` together with a setting.
- **A sign-in or change that is under way when an account is reset ends with the
  reset** (#1843, gauntlet v0.4.13). Before, someone with the old password or a
  stolen session, acting at that moment, could keep access or undo the reset.
  Anyone part-way through signing in during the upgrade has to start again, once.
- **Going back to an older copy of the data no longer locks people out**
  (#1832). `mikroview -restore` makes MikroView forget the browsers and
  countries it remembers, so nobody's first sign-in is held. After putting a
  copy back by hand, run the new `mikroview -forget-browsers` once. It works
  only if the version you go back **to** has it. For an older one, the upgrade
  guide says how to sign in; have a recovery key from the time of the copy at
  hand.

## [0.10.0] - 2026-12-27

### Added

- **Notification and sign-in secrets can be read from files** (#1809). Name a
  file in `notify.smtp.passwordFile`, `notify.pushover.tokenFile`,
  `notify.webhook.headerFiles` or `oidc.clientSecretFile`, instead of writing
  the secret in the config file or the environment. A file open to every
  account, or a secret given both ways, stops the start. Plain values keep
  working, with one warning each in the log at start. The config schema is now
  9. [docs/configuration.md](docs/configuration.md#secrets-in-files) has the
  steps, Kubernetes and Docker Swarm included.
- **You can check which commit an image was built from** (#1789). Every image
  published to GHCR after v0.9.0 carries signed build provenance naming its
  commit and, for a release, its version, and GitHub attests nothing until it
  matches. v0.9.0 and earlier images have none, so the check refuses them.
  [docs/install.md](docs/install.md) has the command.
- **Pinch to zoom on the map** (#1813). On a touch screen, two fingers now zoom
  the zones map and the city about the point between them. One finger still
  pans.

### Changed

- **The container image is now based on Debian 13** (#1819), on Google's
  `distroless/static-debian13:nonroot`. Google stopped updating the Debian 12
  one in September 2026. Nothing to do when you upgrade: the image still has
  no shell and no package manager, and still runs as user 1000.
- The documented check for the owner's countersignature on a release now
  names the one workflow and branch that make it (#1478). Before version
  3.1.6, cosign also accepted GitHub's automatic release attestation for the
  old command, so it could pass on a release that was not countersigned. Use
  the new command in SECURITY.md or docs/install.md, and cosign 3.1.6 or later.
- **The Glass theme moves to its version 0.3.0** (#492). There are 36
  backgrounds to pick from, in four groups you open one at a time: Dark, Mid,
  Light and Yours. Scrolling is smoother, and the picker shows its pictures
  again. The built-in look is unchanged.
- **Sign-in library moves to gauntlet v0.4.12** (#1657). Passkeys work when
  `publicUrl` is written with capitals or an explicit `:443`. A `publicUrl`
  whose host is a single word, such as `https://nas`, no longer stops the
  start unless `auth.adminPasskey` is `required` or an account already holds a
  passkey: passkeys are off, and the log and the passkey panel say why. A
  password stored at an older, cheaper hashing cost is strengthened the next
  time its owner signs in. **On Postgres, take a `pg_dump` before you upgrade
  if you may want to go back:** the first start rewrites the four sign-in
  stores (accounts, API tokens, sign-in history and recovery keys) in a newer
  sealed format (#1807), and an earlier release refuses to start on them. The
  log has one line for each. This runs last, after the ports are open, so most
  refused starts come before it. A refused start can still have converted some
  of them, so go back with the `pg_dump` even then.

### Fixed

- **Docker Compose accepts the shipped `docker-compose.yml` again** (#1827).
  It stopped with "environment must be a mapping", because that section held
  only comments. If you set no variables in your own copy, put a `#` in front
  of its `environment:` line, or take the new file.
- **Setting up a required sign-in method no longer ends in a sign-out**
  (#1547). If the connection dropped just after the method was turned on,
  the person was sent back to the sign-in page. They now go on into the app.
- **A push no longer stops because a rule went while it ran** (#1547). A
  filter rule, raw rule, address-list entry or service deleted between the
  router listing it and reading its counters ended the whole table's push.
  That row is now left out and the rest arrive; a row that is still there but
  cannot be read still stops the script. The blocklist counts survive a list
  being loaded at that moment too. Paste the push script again to pick it up.
- **A blocklist file over 15,000 entries or 1 MiB is refused whole** (#1547).
  The router's loader now stops, leaves the list it has, and logs which limit
  it passed, rather than reading an oversized file to the end.
- **A large background picture can be uploaded over a slow connection**
  (#1800). The server gave every request 15 seconds, which a full-size picture
  needs about 2.2 Mbit/s to meet. Uploading a background picture now gets 120
  seconds to send and 120 more to be answered, once you are signed in. Every
  other route keeps its own limit: 15 seconds, or 60 seconds to reply for
  the password routes.
- **A flag from your own detection shows the detection's name** (#1799). The
  Docket, its filter and sorting, the Fall, the engine room's chips and the
  audit log showed the detection's 32-character id. A flag whose detection has
  since been deleted reads "Deleted detection".
- **The trace list is no longer covered by the map's dials** (#1801). With a
  trace open on the map, a dial lay over the list's top right corner and took
  the clicks there.
- **The zones pane follows at once when a trace opens or closes** (#1805). In
  a theme that draws a pane behind the zones, closing a trace left the pane too
  low for a few seconds.
- **Escape on the city map returns to the right place** (#1756). Pressing
  Enter, or clicking, while the map was still moving made Escape come back to
  a spot partway through that move. It now returns to where the map was
  heading.
- **Two failure messages say what failed** (#1784). When marking a boundary
  as quiet on purpose is refused, or taking that mark off, the map and the
  city now name the action. The city used to say nothing at all when taking
  it off was refused.
- **"Not now" on the setup wizard's blocking step** (#1784) no longer shows
  the step as skipped when the choice could not be saved. It says so and lets
  you try again.
- **Signing out finishes even if its animation fails** (#1606). A fault in
  the effect could leave the page covered.
- **The setup wizard no longer says the router is still trying** (#1606) once
  the three minutes it tries for have passed.
- **The block to copy stays readable in a narrower window** (#1793). On
  "Block known-bad addresses", in the setup wizard and on the blocklist page,
  a window about 1024 wide squeezed it to a sliver. The two columns now stack
  there.
- **The Copy buttons on that step say whether the copy worked** (#1795), as
  the wizard's other steps do. With no key made yet, the one in the footer
  also brings the prompt for it into view: without a key the block has no
  push part.
- **The Glass background controls work again after a server that never
  answers** (#492). Saving, removing or reading your own picture now gives up
  after a minute at most, where the controls used to stay locked until you
  reloaded the page.
- **A flag change could be answered as saved when it was not.** After
  one failed save, later verdicts and notes on flags could queue behind it and be
  lost at a restart. The change is now refused with an error, so you can try
  again.
- **Alerts still waiting when MikroView shuts down are sent** (#1786), instead
  of being dropped.
- **A new version no longer reloads the page over a secret shown once** (#1547).
  With a new token, reset code or drop-list key on screen, you now see a line
  saying a new version is ready, and reload when you have copied it.
- **`-backup -force` onto a link replaces the file it points to** (#1578), not
  the link. It follows a link only if it belongs to the account running the
  command, or to root.
- **Live updates start again after you sign out and back in** (#1578) without a
  page reload.
- **An older watchlist entry can be edited again** (#1578) when its text holds
  something that is refused today.
- **The setup wizard says when its token has expired** (#1578, #1606), and offers
  a new one. The Undo box for tagged rules says when the rules could not be read,
  with Try again, instead of staying blank (#1547).
- **The rules tab leaves out the router's own fasttrack counter row** (#1606). It
  is not a rule anyone can change.
- **The config editor says when it ignores the file's listen settings** (#1547)
  because it cannot read them.
- **Words on the map and in Metrics no longer run into each other** (#1812,
  #1717, #1718). The dark area's key keeps clear of the badges at the map's edge,
  the "FLAG EPISODES" heading shows in full, and the two labels under the
  seismograph no longer overlap just after a start.
- **The map rests when it is not on show** (#1720). It kept animating behind
  other pages.

## [0.9.0] - 2026-12-18

### Added

- **The Glass theme** (#492, #1765, ADR-0008). A second look for the whole
  interface, chosen in Settings and applied without reloading the page: a
  drawn background you pick from, panes that bend what is behind them, a dock
  that tucks away when you are not using it, and your own background picture
  if you would rather. The built-in look is unchanged and stays the default.
  A build from the public source does not include the theme package: it
  offers the built-in look alone and fetches nothing of a theme it does not
  have.

  The theme is not part of MikroView. It is a separate package the release
  bundles, under its own licence, so nothing about it is covered by
  MikroView's AGPL. Choosing it needs nothing installed — it is already in
  the image.

  There is no user documentation for its controls yet (#1773, #1692). Known
  rough edge: under this theme the line-detail panel stutters briefly as it
  opens and closes, where the built-in look does not (#1758).

- **A background picture of your own** (#1684, #1685). MikroView stores one
  picture per account and serves it from `/api/me/background`. The upload
  control in Settings comes with the Glass theme. A build from the public
  source has no such control; there, a picture is set by sending a `PUT` to
  that address.

- **Backups carry each account's background picture** (#1684). `-backup` now
  writes every account's picture into the backup file, and `-restore` puts
  them back. A backup file therefore holds uploaded images: it is larger,
  and more sensitive. A picture that is damaged or
  unreadable is left out of the backup with a warning naming its account. A
  deleted account's picture is deleted with it, and any left behind are
  removed at the next start.

### Changed

- **CI blocks a release only on what would be bad to release** (owner
  decision, 2026-12-18). Linters, duplicate-code and unused-export counts,
  static-analysis advisories, documentation drift and the flake log still run
  on every pipeline and still report, but no longer hold a release. Secrets
  and personal data, a licence we cannot ship, a known fixable vulnerability
  in the published image or binary, code that does not build, run or install,
  behaviour broken for a user, and a wrong release version still block.

- **Firefox and WebKit are no longer checked** (owner decision, 2026-12-18).
  `MV_BROWSER` still selects an engine for a run by hand; CI drives Chromium.

### Fixed

- Superseded pipelines now cancel themselves instead of running to completion
  on a shared runner.

## [0.8.0] - 2026-12-14

### Breaking changes

- **The accounts file changes format, and cannot be rolled back to 0.7.x**
  (#1565, #1582). The first time this version saves the accounts, earlier
  releases can no longer read them. Take a backup of the accounts before you
  upgrade. Going back means restoring that backup.

- **RouterOS 7.23 is now the minimum** (#1601). Upgrade RouterOS on each
  router first.

- **Paste the new setup block again on each router** (#1589, #1577). Every
  router must have the new block pasted in again in this release.

- **API errors are now JSON** (#1502). Every error body from `/api/` is
  RFC 9457 problem details, not plain text. If a script reads the body as
  text, change it to read `detail` from the JSON.

- **Unlocking another account needs the admin's password** (#1445). Scripts
  that call `POST /api/auth/users/{id}/unlock` must send the calling admin's
  own `password` in the body, or they get 401.

### Added

- **Firewall and port-forward rules scoped by `in-interface-list` are now judged
  by the doors panel** (#1548). The push carries `/interface/list/member`
  (re-paste the script to send it). A rule whose list holds the WAN interface
  (the interface facing the internet) shows in the doors panel as a door. A
  rule whose list does not is left out of the doors panel. A router that has
  never pushed the list members keeps showing such rules as "not judged".
- **Settings shows which networks count as inside** (#1486). A new group,
  "inside and outside", says what `networks.home` is for and whether you need
  it, and lists each network in it beside the router interfaces that carry it.
  It only shows the list; change it in `config.yaml` as before.
- **An OpenAPI 3.1 description of the API** (#1501). `docs/api/openapi.yaml`
  lists every route in the server's route table. The routes outside callers use
  (read-only API token reads, the ingest pushes and the drop-list routes) carry
  full request and response shapes; the other session routes carry a summary
  and are filled in over time. A test checks the file against the route table,
  so it cannot fall behind. Sign-in (`/api/auth/*`), token management
  (`/api/tokens`) and `/ca.crt` are served by the sign-in layer, outside that
  table. They are described there too (#1616, under Fixed).
- **Unlock an account from Settings** (#1445). A person who is locked out, or
  whose sign-in is disabled after too many failures, now says so on their row
  under people, with an **unlock** button that asks for your own password. They
  then sign in with the password and second step they already have.

### Changed

- **The authenticator-app QR code is now drawn from the code the server sends**
  (#1476), not by a QR library in the browser. It looks the same. If the code
  is missing or malformed, a short note appears and the secret stays shown as
  text.
- **A sign-in from a new browser or country is now held** (#1446), where it
  used to be only noted. The person proves it is them with a passkey, or an
  admin presses **allow next sign-in** on their row in Settings and they sign in
  again within ten minutes. After updating, sign in from a browser you already
  use for MikroView. A lone admin who is held finds a one-time escape code in
  MikroView's log. See
  [Sign-ins from a new browser or country](docs/configuration.md#sign-ins-from-a-new-browser-or-country).
- **Unlocking another account over the API needs your password** (#1445).
  `POST /api/auth/users/{id}/unlock` now takes the calling admin's own
  `password` in the body and answers 401 without it. Scripts that call it must
  send it.
- **The recovery commands also forget remembered browsers** (#1446).
  After `-recover-admin-account` or `-clear-second-factor`, that account's next
  sign-in is not held.
- **The city view is now in alpha and off by default** (#1623). It is not
  finished, so Topography shows only the 2D map, with three stops on its
  slider (clients, services and zones), until you turn on "city view" in
  Settings → account. Each person
  chooses for themselves, and anyone who used the city before has to turn it
  on once. Viewers cannot open Settings, so they see the 2D map.
- **The app starts with less to download** (#1414). Settings now loads the
  first time it is opened, as the map does, which brings the JavaScript
  fetched at start-up down to about 239KB compressed.
- **API errors are now JSON problem details** (#1502). Every error from
  `/api/` now has one shape: RFC 9457 problem details, with
  `Content-Type: application/problem+json`. MikroView's own routes used to
  answer one line of plain text. Their status codes do not change, and the
  old message is now the `detail` field, word for word. `type` is
  `about:blank` and `title` is the status phrase. If a script reads the
  error body as text, read `detail` from the JSON instead. The web UI
  shows the same words as before.
- **First-time second-step setup skips the password just after sign-in**
  (#1582). Setting up the first authenticator app or passkey no longer asks
  for the password again within 5 minutes of typing it at sign-in; after
  that, and when adding a factor from Settings, it still asks.
- **Sign-in library moves to gauntlet v0.4.8, and the accounts cannot be
  rolled back** (#1565, #1582). The first time this version saves the
  accounts -- a sign-in or any account change can -- it writes them in a
  newer accounts file format that earlier MikroView releases cannot read.
  Once this version has run, going back to an earlier one means restoring the
  accounts from a backup taken before the upgrade, losing any account
  changes made since. Take that backup before upgrading.
- **New settings are a list you tick** (#1587). Settings ▸ Upgrade lists
  each setting this version understands that your config.yaml does not
  set, with one line on what it does and what MikroView does without it.
  Tick the ones you want and copy one block built from them, ready to
  paste into config.yaml.
- **RouterOS below 7.23 is no longer supported** (#1601). The setup block
  the wizard pastes fails on 7.18, 7.18.2 and every release up to 7.22.2,
  so the minimum is now 7.23. Upgrade RouterOS first, then paste the
  block.
- **The fasttrack dummy rule no longer counts as a rule** (#1590). The
  Fall's bands, the Topography, Entities and router-lookup rule counts and
  a watchlist entry's coverage skip the dynamic row RouterOS adds when
  fasttrack is on, so it no longer sets a band's subtitle or makes "no
  rule" read as "rules exist but none log".
- **The setup wizard's drop box is a row of the router form** (#1584). The
  "drop box is closed" caution is no longer a separate box under Back up
  nightly: it is a labelled fifth row, with the password field, Open and
  Cancel in that row at the form's own width.
- **The learning notice leads on a fresh setup** (#1598). While baselines
  are still warming, one notice at the top of the Flags panel says so and
  links to the provisional flags below, instead of explaining it on the shelf.
- **API refusals use one wording each** (#1513). A bad request body
  answers `invalid request body`, a missing admin role `admin role
  required`, and too many attempts `too many attempts, try again later`.
  The status codes are unchanged; a script that matched the old body text
  (`invalid JSON body`, `bad request`, `forbidden`, or the backup vault's
  `too many attempts -- wait a little and try again`) needs the new text.
- **Repeating the drop box's current position does nothing** (#1547). Asking
  to open a router-backup drop box that is already open, or to close one that
  is already closed, no longer adds a second audit entry or sends a second
  email. Opening still asks for your password.

- **A flag verdict can now be refused while saves are failing** (#1705). A
  verdict that also changes what the watchlist permits saves its two parts in
  order, so a power cut cannot leave permitted destinations that no flag
  records. If an earlier verdict still could not be saved, the next one answers
  503 and changes nothing; try again once the disk is writable.

### Removed

- **The retired GitHub `docker.yml` workflow is removed** (#1482). Publishing
  has run through GitLab, with the two GitHub attest workflows
  (`publish-from-gitlab.yml` and `release-on-tag.yml`), since v0.7.1.

### Fixed

- **A failed load now says so and offers "Try again"** (#1547). The home
  networks list, the blocklist builder and the setup wizard's last step each
  showed nothing, or a stuck message, when they could not load. Each now
  shows a message and a button that tries again.
- **The doors panel no longer says nothing arrived, and checks UDP too**
  (#1637). A router with no doors no longer claims no traffic arrived. The
  suggested nmap check lists TCP ports only, and a second line with `-sU`
  lists the UDP ports when there are any.
- **Small fixes to scope, keys and sign-out** (#1637). An event with an
  unreadable address no longer shows under Internal or External. After a failed
  GeoIP key save the panel shows what the server really holds, and it reads
  the GeoIP state again each time Settings opens. A session that has really
  expired now signs you out even while the "new version" banner is up. The
  hint over rules that cannot be ticked names both causes.
- **Config editor follow-ups** (#1637, #1547). Log every rule's analyse step
  now shows why an export was refused instead of raw JSON. Carry forward says
  which text each line number refers to ("line 7 before" is not a jump). The
  snapshot list shows why snapshots cannot be kept instead of "None yet". The
  setup commands read the drop-box port once per request.
- **Signing out no longer leaves a failed-request line in the browser
  console** (#1640). A request for events still in flight when you sign out
  is now cancelled instead of coming back refused.
- **The wrong-name hint no longer offers the client's address as a host**
  (#1547). The log line now says to add the name you typed to `tls.hosts`.
- **The recovery-key error speaks of recovery keys** (#1547). Without a
  store path it no longer says "create a user".
- **Stale country-data download files are cleaned up** (#1547). Leftovers
  from a killed download, older than a day, are removed at startup.
- **Nested address ranges show the most specific detail** (#1547). A feed
  whose ranges nest (AWS) now gives the inner range's region.
- **Backup notices name config snapshots** (#1547). The success notice and
  the world-readable refusal now list them among what the file holds.
- **Removing a router says it revokes the router's ingest key** (#1547). The
  confirm step now says so.
- **A router removed without its key being revoked leaves the list** (#1547).
  The router list refreshes, and the warning that its key still works stays
  on the page, naming the router, until dismissed.
- **That warning names Settings, keys** (#1547), where ingest keys are listed
  and revoked, instead of a "Tokens" page that does not exist.
- **Removing a router is written to the audit log before its key is revoked**
  (#1547), so a crash part-way still leaves the record. A key that could not
  be revoked gets a second line, "removed router …, key not revoked".
- **Router exports lose prefixed secrets too** (#1633). A secret setting
  written with a prefix, such as `security.passphrase` in the Wi-Fi section,
  kept its value in the stored export when the router sent it; it is now
  removed like `passphrase` alone, and the Log every rule check refuses it the
  same way. Cleaning an already cleaned export changes nothing.

  More secret settings are blanked: every one MikroTik's documentation lists
  as sensitive (`ipsec-secret`, `tcp-md5-key`, `eap-password`, `sim-pin` and
  many more), and any setting whose name contains `password`, `passphrase`,
  `secret` or `psk`, or ends in `-key`, `-pin` or `-token`. A harmless value
  with such a name is blanked too, except `public-key` (a WireGuard peer's
  public key), which is kept. Only a setting MikroTik documents as sensitive
  makes the Log every rule check refuse an export; one caught by the name
  alone is blanked but never refused, so a WireGuard router's export is
  accepted.

  Secrets inside scripts are blanked as well, in a script's `source=`, a
  scheduler's `on-event=`, a netwatch script or any other quoted value such as
  a comment. What is blanked:

  - the value of a secret setting (the drop-box password in the `mv-backup`
    script);
  - a variable or array key with a secret name, however it is spelt
    (`:local apiKey`, `API_KEY`, `botToken`, `pass`, `pwd`, `{"password"=...}`);
  - in the script's own text, the value of an `Authorization:`, `X-Auth-Key:`
    or `X-API-Key:` header (the ingest token in the push script);
  - a URL's password (`user:pass@`);
  - a URL parameter with a secret name (`token=`, `api_key=`, `password=`,
    `pass=`, `pwd=`);
  - a Telegram bot token.

  Where a secret's end inside a string is unclear, everything to the end of
  that string goes. The rest of the script is kept as it was. A firewall layer7
  `regexp=` pattern is not searched, since it only describes text to match. A
  secret held anywhere else in a script, such as in a message text or under a
  name like `x`, is not recognised and stays.

  Every stored text export is cleaned again with these rules when mikroview
  starts, and whenever the rules change. A vault locked with a passphrase is
  cleaned when it is unlocked. Viewing, comparing or downloading an export
  cleans it on the way out as well.

  Limit: a mikroview backup archive made before this version and kept
  elsewhere still holds its exports as they were. They are cleaned when that
  archive is restored.

- **Carry forward no longer crashes on unusual line-break characters**
  (#1629). A config file holding U+0085, U+2028, U+2029 or a carriage return
  on its own could crash Carry forward in the config editor, or come out with
  settings missing or moved. Such a file is now left unchanged, with a message
  that names the character and its line and says to delete or retype it.
- **Carry forward keeps blank lines inside multi-line values** (#1626). Runs
  of blank lines inside a `|` or `>` value were reduced to one. They now stay
  as written. Runs of blank lines between settings are still reduced to one.
- **Carry forward removes all of an old setting's value** (#1658). Removing a
  setting whose value ran over several lines left the rest of the value behind,
  where it became part of the setting above. The whole value now goes. A `|+`
  or `>+` value next to a removed setting, or a `|` or `>` value on the last
  line of a file with no final line break, no longer gains a line break.
- **Carry forward handles a byte-order mark** (#1659). A config file starting
  with the invisible byte-order mark some Windows editors add came out broken,
  with the mark moved below the header. The mark is now dropped and the file
  is rewritten as it would be without it.
- **The doors panel shows rules that accept new connections** (#1638). An
  input accept rule with `connection-state=new`, or with a negated state such
  as `!invalid`, lets new connections in from the internet and now shows as a
  door. Before, every rule that named a connection state was left out. Rules
  that only accept `established`, `related` or `untracked` are still left out.
- **Panning the city view during a zoom keeps the zoom's height** (#1625). A
  pan, drag, mini-map click or keyboard focus move made while the camera was
  still zooming used to leave it at the half-way height; it now carries on to
  the stop's own height, and Escape returns to that height too.
- **A rule comment with a line break no longer stops the router's other rules
  arriving**. MikroView used to refuse the whole page of rules. Now each such
  character in a comment shows as �, and the wizard and Log every rule find
  that rule by its id instead of by its comment (#1632).
- **Smaller history limits whose clean-up fails no longer claim nothing
  changed.** The new limits are saved and in force; the reply now says so,
  and that old history could not be removed yet, with the reason (#1636).
- **An event that arrives as history is being turned off is no longer counted
  as kept**, so turning history back on writes it instead of skipping it
  (#1636).
- **A re-enrol in setup whose token request fails no longer leaves the old
  block on screen.** That block's enrolment had already been replaced, so
  there is now nothing to show or copy; the failure message stays (#1636).
- **The doors panel counts rules written for "any interface except"**
  (#1634). A rule allowed in on any interface except a list (`!LAN`) or except
  one interface (`!ether2`) now shows as a door when the internet side is not
  in that list or is not that interface, instead of being left out. Rules on
  the built-in lists are counted too: `all` is a door, `none` is not, and
  `dynamic` or `static` shows as may be a door.
- **An admin action now survives a power cut right after the click** (#1393).
  Forcing a segment off the map, judging a flag and the other decommission and
  flag actions are saved before the page is told they worked. A busy range of
  unknown senders also no longer pushes out a router that keeps retrying.
- **Marking a host, a baseline verdict, and an "expected" verdict or its undo
  now survive a power cut right after the click** (#1637).
- **The browser reads IPv6 addresses as the server does** (#1486). A public
  IPv6 address now gets the investigate button and counts as outside, a
  private or link-local one counts as inside, and `networks.home` IPv6 prefixes
  apply. The host register follows: a public IPv6 source is no longer
  registered as a host, a private one still is.
- **Clicking a rail name right after load could leave the deck on the first
  card in Firefox** (#1427). The deck now rolls again when Firefox cancels the
  roll.
- **The API description now covers sign-in, tokens and the CA download**
  (#1616). `docs/api/openapi.yaml` lists every `/api/auth/*` route,
  `GET`, `POST` and `DELETE` on `/api/tokens`, and `GET /ca.crt`, each with
  its method, a summary and its error responses; a test keeps them in step
  with the sign-in library's route table.
- **The deck's name rail tightens, then rolls, in a short window** (#1425).
  The rail no longer runs past the deck: its gaps ease from 18 px to 10 px and
  its letter spacing from 0.18em to 0.12em as the deck gets shorter, so every
  name fits at 1280×720 with the connection banner up. Below that the rail
  scrolls itself to keep the current or focused name in view, with a fade at
  a cut end.
- **The paste instructions stay on screen after Copy** (#1585, #1594). The
  block and Copy stay until the router answers, so a lost clipboard is one
  press away. A bar shows the wait for the router's first message, which
  can take up to 3 minutes.
- **Log every rule reads long firewall rules whole** (#1628). RouterOS
  breaks a long line of an export in two, and MikroView misread the break:
  the annotated file it gave back could have conditions emptied, such as
  `connection-state` or `dst-address`, so importing it would make a rule
  match more than it did. **Do not import an annotated file made by an
  earlier version from a router with long rules.** Export again, render
  again, and use the new file. Comments with accented letters or line breaks
  are now found by the commands too. Removing secrets from stored router
  exports reads long lines the same way.
- **Tagging a rule that has no comment of its own now works** (#1627). In
  the setup wizard and in Log every rule, the command for such a rule did
  nothing before. It now finds the rule by the id RouterOS gives it.
  **Paste the setup block again on each router first**, so its push sends
  those ids; until then the wizard lists such a rule with a tick box you
  cannot use.
- **Log every rule no longer hands you a command that does nothing**
  (#1602). The `[find numbers=N]` commands it gave matched no rule, so
  pasting them did nothing. A rule without a comment of its own is now found
  by its RouterOS id (#1627), which needs the setup block pasted again;
  until then Log every rule refuses and says why. It also refuses before a
  router's first push after a MikroView restart. Rules with a comment no
  other rule has still render as before, and hit counts are no longer shown
  for a router whose setup block predates v0.8.0.
- **The (i) info box stays on screen and follows its row** (#1600). Near
  the bottom of the screen it now opens above the (i) instead of running
  off the edge, and if it fits neither way it scrolls inside itself. It
  moves with the list when you scroll, and closes when its (i) scrolls out
  of view.
- **The setup block no longer loses lines on the router** (#1589). Pasted
  whole, the old block lost the start of every line that arrived while a
  `/tool fetch` was printing its progress, so the push and backup scripts
  were never saved. The block is now wrapped in `{` … `}`, so the router
  reads all of it before running any of it. Pasting the new block once also
  enrols a router set up with v0.7.1 or earlier that never enrolled.
- **The setup block's parts run in a safer order** (#1591). They run
  certificate, logs, push, backup: the enrol line now comes before anything
  that posts to MikroView. The first push and backup start in the
  background and retry for about three minutes until MikroView accepts
  them, instead of running at once and being refused. A certificate fetch
  that fails stops the paste with one sentence saying so.
- **A new logging rule sends the enrol line** (#1593). The firewall rule
  never forwarded a line logged from the terminal, so the router never
  enrolled. The new rule matches the enrol line alone, so none of the
  router's other script lines are sent.
- **The setup wizard has a way out again** (#1586). A **Close ✕** button
  sits last in the top bar, and Esc does the same from anywhere in the
  wizard; with the drop box's password open, the first Esc folds it and the
  second closes, and an armed Forget is disarmed the same way. Nothing is
  undone, focus returns to the control that opened the wizard, and Run
  setup… reopens it at the first step still waiting.
- **Finished wizard steps are green** (#1597). Every finished step in the
  setup wizard's rail and in "Where setup stands" is drawn in the one green,
  so the finished rules step no longer reads as a failure.
- **Re-enrol… opens on the router step when a choice has no evidence** (#1592).
  A push or backup the router never sent is left unanswered, with a note
  saying why, instead of shown as No; the heading names the router, its name
  is fixed, and Next waits until the choice is answered.
- **Country flags line up in the live view** (#1599). The flag no longer
  moves with the length of the address or host name and no longer sits
  against its last character. It now has its own slot at the right edge
  of the Source and Destination columns, with a clear gap; a long name is
  cut short with an ellipsis before it. Rows with no flag keep the same
  empty slot, so addresses line up too.
- **The wizard names the address that fetched the certificate** (#1588).
  It no longer reads "Certificate fetched by ''" before the enrol line
  arrives; with no known address it just says "Certificate fetched".
- **With fasttrack on, a suggested logging change names the right rule**
  (#1577). RouterOS keeps a hidden fasttrack counter rule at the top of the
  filter table: Log every rule worked out the wrong place for a rule and
  could show its neighbour's hit count, and the setup wizard could offer to tag
  the counter rule itself. The push script changed for this, so a router
  still running the older one is now flagged "setup behind" and needs the
  block pasted again before the fix applies to it.
- **The rules table on the wizard's Tag firewall rules step no longer collapses** (#1595).
  The table keeps its full height instead of shrinking to a sliver.
- **Copy and the tick boxes on the Tag firewall rules step work after a copy** (#1596).
  Copy flashes "Copied", returns to "Copy — N rules", and each copy re-records the chosen rules.
- **The first start after upgrading from 0.6.1 no longer warns that another process changed settings, setup and suggestions** (#1583).
  The warnings came from MikroView's own one-time re-seal of those files; no data was lost. A change made by a real second process still warns.
- **A history longer than 365 days is kept, and Settings says so** (#1512).
  `history.days` above 365, the most the Settings slider sets, is now
  warned about ([CFG-0084](docs/configuration.md#cfg-0084)) and kept as
  written; nothing is clamped, so upgrading deletes no history. The disk
  card draws the slider at its end with a note naming the figure, and
  changing the byte cap or the switch sends it back unchanged.
  `PUT /api/settings/history` refuses a new `days` above 365 with a 400,
  but accepts the figure already in force; `GET` now carries `minDays`,
  `maxDays` and `minBytes`.
- **A sub-second window shows and saves correctly, and untouched settings are
  no longer rewritten** (#1517). A `500ms` detector window read as 60 in the
  counting line and the clone draft and as 1 in the tuning field; all three
  now say 0.5 s. Saving a detector with one field edited used to rewrite every
  duration to whole seconds (`1m30.5s` became `91s`); a setting you did not
  change now goes back exactly as it was stored, and a changed duration is
  saved as entered.
- **The setup wizard's live log no longer shows "Invalid Date"** (#1517). A
  firewall event whose time could not be read printed the words "Invalid Date"
  on the paste step's stream; it now shows the time text as received, like
  every other clock in the app.
- **Every rule is named by its own comment** (#1529). Log every rule used to
  give each rule it tagged its action's name (`D|drop|`), so every drop rule
  shared one label; it now names each rule from its comment (else its
  interfaces, else its chain), the same name the setup wizard's tag step
  gives it, and shows that name beside the rule. A rule still wearing the
  setup page's `D|drop|`-style prefix starts ticked so it gets its own name;
  a prefix you chose yourself is never changed.
- **A rule label with a bar in it is read the same way everywhere** (#1529).
  The screens that name a rule from its log-prefix (the rules popover,
  the entities rules tab, the fall) used to read `D|a|b|` as the label
  `a|b`, while the server reads `a`; they now follow the server's rule,
  so a rule is matched to the events it fired.
- **A deleted account's preferences are always cleared** (#1547). If saving
  that part of the deletion failed or was cut short, the record stayed in the
  preferences file. Each start now removes the preferences of accounts that no
  longer exist. It removes nothing when there are no accounts at all, such as
  when the accounts file has been moved aside.
- **The router-backup drop box keeps running through a network error**
  (#1547). An error while taking a new connection, such as the host running
  out of file descriptors, used to stop the drop box while Settings still
  showed it as open. It now waits a moment and tries again. If its port does
  stop listening, Settings shows it as closed and you can open it again.
- **A revoked router token stops working on a connection already open**
  (#1547). The token is checked again when a file is opened and before it is
  stored. If it was revoked or expired after the router logged in, the upload
  fails, nothing is stored and the connection is closed. Closing the drop box
  also cuts an upload under way, and nothing from it is kept; the 0.7.0 notes
  said such an upload would finish.
- **A setting that cannot be saved is not changed** (#1547). If opening or
  closing the drop box cannot be saved, MikroView now says so and leaves
  everything as it was. It used to report the change as done, and the next
  restart undid it. While the settings cannot be saved, for example because
  the disk is full, the drop box cannot be closed from the browser: free the
  disk or stop MikroView. A refused change to the event buffer size or the
  event history is also no longer written to disk by the next setting you
  save.
- **Turning event history on writes back the days missing from disk**
  (#1547). If you turned history off, deleted its files and changed the days
  or the size limit before turning it on again, the events still in memory
  were not written. The same happened to days removed by a delete that failed
  part way. They are now written, each event once. If turning history on
  fails, the saved setting stays off.
- **A history delete that only half worked is in the audit log** (#1547). The
  `history.delete` entry says what was held and what is still on disk. Two
  deletes sent at once no longer both claim the same days.
- **The setup block keeps its push and backup parts** (#1547). Reroll, going
  back and minting again, "enrol at … instead" and adding a second router in
  the same session could leave those parts out. If the ingest token or the
  block cannot be made, the wizard now says why under the password field and
  stays there to try again, instead of waiting for a push the router was never
  told to send.
- **A router left half set up can be picked up again** (#1547). Closing the
  wizard after a wrong password left the router's name taken. Typing the same
  name now carries on with that router. A name that belongs to a router
  already in use is still refused.
- **Undo for tagged firewall rules finds each rule by its tag** (#1547). It
  used the rule's comment or its place in the table, which could name another
  rule once the table had changed. If several rules carry the same tag, Undo
  clears them all, disabled ones included.
- **The setup wizard always closes after Finish** (#1631). On a slow machine,
  or if you switched tabs while it was closing, it could stay on screen.
- **A newly refused address shows on Entities without a reload** (#1630). Its
  card now appears within a few seconds while the page is open.

### Security

- **The live feed (`/api/ws`) now runs on `github.com/coder/websocket`
  v1.8.16 instead of `github.com/gorilla/websocket`** (#1559). gorilla has
  had no tagged release since June 2024, so its fix for GO-2026-6278 never
  shipped and the advisory was recorded as not affected (#1558). That record
  is gone. The feed behaves as before: same keep-alive, message size limit,
  close codes and same-origin rule. The check of the Go dependencies against
  known vulnerabilities now also fails when its output is empty or cut short, instead of reading
  it as "nothing found".
- **A huge rule export no longer ties up a CPU** (#1602). Working out
  each rule's log-prefix, and which rules a render can pick out by
  comment, took time that grew with the square of the rule count, so one
  2 MiB export to Tune logging, sent by any signed-in account, kept a core
  busy for minutes. Both now grow in step with the rule count; every
  label handed out is the same as before.
- **The release jobs that hold keys install nothing while they run**
  (#1613). Signing, publishing to GHCR and mirroring to GitHub used to
  fetch packages next to the signing key, the GHCR token or the deploy
  key. They now run on images pinned by digest with their tools already
  inside, so a changed upstream package cannot run beside a key.
- **Replacing the drop-list key says so when the old key could not be
  revoked** (#1547). The request now fails, shows no new key and tells you the
  old one may still work, so you can try again. Before, it reported success.
- **`-restore` needs the history key** (#1547). Without one it stops and
  changes nothing, with or without `-force`; before, it wrote accounts,
  tokens, settings and saved config files unencrypted. Mount the key and run
  the same command again. A backup holding only the router-backup vault still
  restores without it.
  **If you have already restored without a key**, run
  `mikroview -restore <backup> -force` again with the key mounted: it replaces
  the unencrypted files with encrypted ones. The stores go back to what the backup holds, so copy
  the data directory first if you have used MikroView since. Do this even if MikroView starts,
  because an unencrypted `config-snapshots.json` does not stop it: it only
  turns config snapshots off. MikroView never deletes or encrypts that file by
  itself.
- **The installer's history key is private from the moment it exists**
  (#1547). `install.sh` puts the key in place only once it is complete,
  readable by MikroView's account alone and owned by it. If a step fails, no
  key is left behind and running the installer again makes one. Where the
  volume does not let the installer change a file's owner, a fresh install now
  has no key, and MikroView says so and does not start. A key you already have
  is never changed. If MikroView warns at start that others can read yours,
  make sure it belongs to the account MikroView runs as (uid 1000 in the
  container), then set it to mode 600. The commands in the docs for making a key by hand are
  private from the start too, and refuse to replace a key.
- **Commands you copy no longer carry unchecked text from a router** (#1547).
  The commands that remove an old logging action now quote its name. The
  `nmap` line in the doors panel prints only a plain IP address and otherwise
  shows `your-public-address`. The suggested check for a host is left out when
  its address carries an IPv6 zone.
- **The config editor keeps each file's secrets apart, and hides all of
  them** (#1547). Every hidden value now has a placeholder of its own, such
  as `<<secret:oidc.clientSecret@1a2b3c4d>>`, so downloading or loading a
  snapshot no longer changes which password the text in the editor stands
  for. Secrets are hidden however the file writes them, over several lines
  included. When MikroView cannot tell where they are, for example because
  the file does not parse, it hides the whole file until you press Show
  secrets. Problem messages and Carry forward no longer repeat any part of
  a hidden value. Placeholders copied out of the editor before this upgrade
  have no value any more: open the file again.

## [0.7.1] - 2026-11-26

### Security

- **The token that writes images to GHCR stays on the signing host**
  (#1569). It is read only by the job that publishes, from the same
  read-only mount as the signing key, rather than from a CI/CD variable
  every job in a release pipeline could read.

### Fixed

- **Images reach GHCR again** (#1563). GitHub's hosted runners cannot reach
  the GitLab server the image is built on, so the copy to GHCR timed out
  (v0.7.0's failed four times). GitLab now pushes the signed digest to
  `ghcr.io/tomlawesome/mikroview` itself and signs and attests it there;
  GitHub reads only GHCR, verifies that signature and the SBOM attestation
  against `cosign.pub`, then adds its provenance and SBOM attestations. The
  key-based signature can now be checked on GHCR directly:
  `cosign verify --key cosign.pub ghcr.io/tomlawesome/mikroview@sha256:...`
  ([SECURITY.md](SECURITY.md)).

## [0.7.0] - 2026-11-25

### Breaking changes

- **An upgraded keyed install with an existing match log will not start
  until the old file is moved** (#1470). The watchlist match log is now
  sealed under `history.keyFile` like every other store; before, a keyed
  install still wrote it to disk in the clear, whole matched events
  included. MikroView does not seal a plaintext file in place, so a
  `matchlog.jsonl` left by an earlier release is refused at start-up with
  the plaintext-document message. Move it aside and start again; the log
  starts empty:
  `mv /var/lib/mikroview/matchlog.jsonl /var/lib/mikroview/matchlog.jsonl.pre-0.7`.
  `-backup` and `-restore` now need the key for the match log, and stop
  with nothing changed without it. Nothing else in the data directory is
  changed by the refused start.

- **Admins need a passkey on an https domain** (#1202, [owner ruling 1](docs/decisions/gauntlet-adoption.md#owner-rulings-2026-10-10)).
  With `auth.adminPasskey` unset and `publicUrl` an https domain name,
  an admin who has no passkey is held at a passkey enrolment screen on
  their next request after the upgrade, and can do nothing else until
  they register one. Set `auth.adminPasskey: optional` to keep the old
  behaviour. Details under Changed.
- **MikroView will not start without a key** (#1202, owner ruling
  2026-10-10). From this version it seals its accounts, API tokens,
  recovery-key digests and sign-in history under `history.keyFile`, on
  the file backend and on Postgres, and refuses to start when no usable
  key is mounted: [CFG-0083](docs/configuration.md#cfg-0083). That covers
  the server, setup-only mode and `-recover-admin-account`,
  `-transfer-admin`, `-clear-second-factor` and `-generate-recovery-keys`,
  and nothing is written before it stops. **Mount a key before you
  upgrade**: `install.sh` makes one for you, including when you re-run it to
  upgrade, and keeps one that is already there; a Compose or hand-made
  install may have none. The
  steps, and why each command is needed, are in
  [docs/install.md](docs/install.md#the-key-make-it-once-before-the-first-start).
  Keep a copy of the key apart from the data: a lost key cannot be
  recovered and the accounts cannot be read without it. Plaintext data is
  **not** sealed in place: accounts, tokens or recovery-key digests that a
  keyless install left in the clear, on files or on Postgres, and a
  plaintext drop-list file (including one being moved onto Postgres),
  stop this version starting, left exactly as they are, with a message
  saying to restore a sealed copy or move them aside and start fresh. A
  drop list already in Postgres stays as it is, unsealed like the other
  stores there. The
  key has to be in place before you upgrade. Take a copy of the data
  directory (or a `pg_dump`) first: see [docs/upgrades.md](docs/upgrades.md).
  On Postgres the first start writes the sealed tokens row even when no
  token exists, so a 0.6.x build refuses to start on the database rather
  than reading the sealed accounts as none.
- **Sessions are 1 hour idle and 24 hours in total at most** (#1202,
  owner ruling 2026-10-10). The defaults were 24 hours and 7 days. An
  `auth.sessionTTL` above 1h or an `auth.sessionMaxLifetime` above 24h is
  cut down to those limits **silently**, with no warning, so a config file
  written for an older version starts as before and sessions are shorter.
  A `sessionMaxLifetime` of `0`, which used to mean no ceiling, is cut to
  24h as well. Everyone signs in at least once a day.
- **A request carrying a non-Bearer `Authorization` header is refused**
  (#1202). The sign-in library rejects any `Authorization` header that is
  not `Bearer <token>`, on any route, with a 401. A reverse proxy that
  adds or forwards HTTP basic auth in front of MikroView breaks sign-in
  until it stops sending that header to MikroView.
- **Making an API token needs the admin's password** (#1202).
  `POST /api/tokens` takes the calling admin's own `password` in the body,
  so a stolen session cookie cannot mint a credential that outlives it; a
  script that posted without one now gets a 401. Removing a user,
  resetting someone's password and clearing someone's authenticator app or
  passkeys over the API need it too.
- **Errors from `/api/auth/*` and `/api/tokens` are Problem Details**
  (#1202, RFC 9457). If you script against the API: the body is JSON with
  `Content-Type: application/problem+json` and the fields `type`,
  `title`, `status` and `detail`, no longer plain text. Branch on `type`
  (a link ending in a name such as `#invalid-credentials`), not on
  `detail`. These routes also refuse a body with a field they do not know,
  a 401 now says `WWW-Authenticate: Bearer realm="gate"`, and the header
  that reports a sign-in step owed is `X-Auth-Gate` (it was
  `X-Mikroview-Auth-Gate`) with a new value, `must-enrol-passkey`.

### Added

- **Settings → router backups gains "deliver by"** (#1494). It chooses
  between the SFTP drop box and the HTTPS slice push, and the wizard
  prints whichever is chosen. Before, only the API could set it.

- **`networks.home`: inside networks the address alone does not reveal**
  (#1481). List a routed public block or an IPv6 global prefix and its
  addresses classify as internal everywhere -- event filters, detections,
  each router's WAN, geolocation and reputation lookups (home addresses
  are no longer sent). Empty by default, which changes nothing; a `/0` or
  an unparsable entry stops start-up (CFG-0105). The demo's config now
  lists its documentation-range inside blocks.

- **Block known-bad addresses on the router** (#1360, round 2 ratified
  2026-10-01). Settings ▸ drop list ▸ "Block known-bad addresses…" opens
  a page that builds one RouterOS block making the router fetch
  published lists straight from their sources -- Spamhaus DROP and
  Emerging Threats on by default; CINS Army, blocklist.de strongips,
  GreenSnow, DShield and Binary Defense offered, the last four labelled
  "no licence stated" or "not for business use" -- and drop what is on
  them in raw prerouting, first. MikroView prints the block and never
  runs it or serves a list. The choices follow the router's own pushed
  RouterOS version (7.18 and later); each list has its own Undo, and the
  foot an undo for everything. On first run the wizard offers it once,
  as an optional sixth row after Where setup stands. Drops log as
  `D|bl-<list>|`.
- **Two push kinds: `raw-rule` and `address-list-count`** (#1360). The
  push now sends both raw tables with their counters, and how many
  entries each blocklist holds rather than the entries; the
  address-list page leaves the blocklists out. The wizard's script
  version is now **6**. A router on version 5 keeps working until it
  loads a blocklist. The blocklist makes its pushed address list too big
  to send. So the blocklist block replaces the push script, and the
  setup page asks every router to paste again.

- **An open tab notices a server upgrade by itself** (#1363, owner
  decision 2026-09-30). Before this, an already-open page kept running
  the app it loaded with even after the server behind it was upgraded,
  and a normal reload did not fix it -- only a forced refresh did. Now
  the page checks the running server's version -- every 60 seconds, when
  the tab is looked at again, when the live connection reconnects, and
  once after a request fails in a way that could mean an upgrade -- and
  compares it against the version it was loaded with. If nothing would
  be lost (no dialog open, no unsaved edit, no field mid-typed, and the
  live view isn't held), it reloads itself, making sure the new app is
  what actually loads. If something would be lost, it shows a line
  instead -- "MikroView has been upgraded to a newer version" -- that
  waits for a click; once shown it stays until reloaded and never
  reloads on its own after that. The restart an upgrade involves also
  signs every open tab out; that sign-out now gets the same treatment
  rather than reloading a busy page straight to the sign-in screen.
- **The router-backup drop box is switched on and off from Settings, not
  config.yaml** (#1361, owner decision 2026-09-30). Settings → router
  backups has a "drop box: closed / open on port N" row: opening it
  re-checks your password and shows the trust caveat (RouterOS never
  verifies MikroView's host key) and the HTTPS-only alternative; closing
  needs an admin but no password, since closing is the safe direction.
  The listener starts and stops with no restart; an upload already under
  way finishes even if the drop box is closed mid-transfer. Every change
  is audited, emailed to `notify.smtp.to` when configured, and shown as a
  banner to every admin for seven days. The setup wizard shows a closed
  drop box under its Back up nightly choice, with the same dialog to open
  it there; a router's own Yes / No never opens or closes it.
  The port (`47022/tcp`) is now published unconditionally by `install.sh`
  and `deploy/docker-compose.yml`, since a container's port mapping
  cannot follow a switch that moves at runtime -- nothing answers on it
  while the drop box is closed.
- **The deck tour is offered once after setup, and lives in the account
  menu** (#1386, owner decision 2026-09-30). When the wizard's Finish
  has landed on the fall, a small panel rises over it: "Take the tour?"
  with the deck's card count and length, "begin the tour", and "not now
  -- it stays in the account menu". Taken or declined, it is not offered
  again to that account, on any browser. Adding a router (which finishes
  on the fleet) never offers it. The tour itself -- card by card, ringing
  key controls with a label -- is unchanged, except that it now ends back
  on the card it was started from rather than opening the wizard, and
  "Take the tour" sits in every signed-in role's account menu, under Run
  setup…; a viewer's tour walks the viewer's own six cards.
- **The router's own management services join the pushed tables**
  (#1329, owner decision 2026-09-22). A new `ip-service` push carries
  one row per `/ip/service` entry (`telnet`, `ftp`, `www`, `www-ssl`,
  `ssh`, `api`, `api-ssl`, `winbox`) -- disabled, listen port, address
  restriction and, for the TLS services, the certificate name -- so
  MikroView shows what the router itself listens on rather than
  inferring it from traffic. No passwords or key material. Sent by
  default alongside the other wizard-generated tables, and the setup
  report's push-drift check now expects it too. See
  `docs/routeros-setup.md`'s `ip-service` row for its field mapping.
- **Country flags work with no setup, and IPinfo adds the network owner**
  (#1352, owner decision 2026-09-27). MikroView now downloads its own
  country data at runtime and caches it under `geoip.cachePath`
  (default `/var/lib/mikroview/geoip`); nothing ships in the image.
  Three sources, in a fixed order: IPinfo Lite (country and network
  owner, free token) beats MaxMind GeoLite2-Country (free account ID and
  licence key) beats DB-IP IP-to-Country Lite (no account, the default).
  Keys are entered on the Engine Room's "Country and network owner"
  card only -- never in `config.yaml` -- stored sealed under
  `history.keyFile` the way router backups are, and never shown again,
  logged or returned by any API. With no `history.keyFile` mounted, key
  entry is refused and DB-IP stays in use. New API: `GET
  /api/settings/geo`, `PUT`/`DELETE /api/settings/geo/ipinfo` and
  `/api/settings/geo/maxmind` (admin), `GET /api/geo/lookup?ip=` (any
  signed-in user), and `geoSource` on `/api/healthz`. See
  docs/configuration.md's "GeoIP country flags".
- **The fall's unmatched lane explains itself without a hover** (#1255).
  Its attention row now carries a chip naming the lane and the exact
  reason -- "other traffic -- events whose boundary is not in a pushed
  rule table yet", or the narrower "other traffic -- their chain is in a
  pushed table, but no rule there names these interfaces" -- whenever
  that lane has any traffic. Dim ink, like the window-cap chip; a real
  button, like the dark-boundary chip, opening Stream on that lane.
- **A "seen serving" lens shows which hosts answer, and on what** (#1320).
  A new `⌕ serving` pill sits beside `⌕ port` on Topography and City,
  collapsing to `7 of 41 hosts answer in the window` once turned on.
  Every host seen actually answering something in the window stays lit
  and gets a hollow ring; every other host dims, same as the port
  filter. One click into a lit host's reach shows the ports it answered
  as chips, with `+N more` opening its dossier. Traffic only, never a
  scan: a quiet listener stays invisible, and the wording never says
  "open" or "listening". Turning the lens on clears the port filter and
  vice versa -- one lens at a time. New API: `GET /api/ports/serving`.

- **The setup wizard is a full-screen page** (#1381, #1382, #1384,
  #1386). A bar and an evidence strip across the top, a step rail that
  only opens steps you have reached, and five steps: The router (one
  form -- name, address, push and backup as Yes/No), Mint the token,
  Paste once, Tag firewall rules (the rule list proposed from the
  router's own pushed rules), and Where setup stands. Signing in as an
  admin with no router yet plays the way in -- the wordmark's box lets
  go of the door, strikes like a neon sign and lands as the wizard's
  bar -- and Finish plays it back out onto the live fall. Under reduced
  motion both are a short crossfade.

- **The setup wizard's "Paste once" step** (#1383): one block, its
  sections numbered and titled and the enrol line last, one Copy, and
  the router's turn -- a track lighting station by station from the
  server's own receipts, with the refused-sender and ahead-of-review
  recoveries (`enrol at <other> instead` re-mints for that address,
  asking for the password again, the same act as Mint).

- **The setup wizard's "Where setup stands" ledger** (#1385): a row per
  thing -- certificate, logs, router state, backup, tagged rules --
  green with its receipt or dashed and struck where set aside, Undo per
  row revealing the exact lines to paste back, and "undo everything on
  the router first" then **forget `<name>` on MikroView**, which now
  also revokes that router's ingest token (`DELETE /api/devices/{id}`)
  and reopens the wizard at The router. The fleet's `+ add a router`
  berth and a router card's `Re-enrol…` both open this same ledger, the
  latter straight at Mint the token with a fresh one.

- **A config editor, and a refused config no longer stops MikroView
  dead** (#1347). Admins can open the running `config.yaml` in the UI
  (password again; a 15-minute unlock covers showing secrets and
  downloading), see start-up's own checks on each line as they type, and
  press **Carry forward** to rewrite an old file for this release:
  removed settings dropped with the reason, sections moved into the
  example's layout, values and comments kept. The result is a download
  named `config.v<release>.yaml` -- MikroView never writes the config
  file; keep the previous one beside it. Secrets are masked in the
  editor and put back in the download. The last five snapshots of the
  text are kept, sealed under the retention key and carried by
  `-backup`, including one taken before every Carry forward. When
  start-up refuses the config it now comes up in **setup-only mode**:
  sign-in, `/api/healthz` (`"mode": "setup-only"`) and the editor, with
  every other route answering 503 and nothing else running. It still
  exits as before when there is no account to sign in with, when
  `ui.allow` cannot be honoured, or when the accounts live in Postgres.
  Every config MikroView writes, and `deploy/config.example.yaml`, now
  opens with four header lines naming the schema (the settings it should
  have: v0.6.1 reads 7, this release reads 8 -- `geoip.dbPath` went, and
  `geoip.cachePath`, `networks.home`, `auth.adminPasskey` and
  `auth.signInsStorePath` arrived), the release that wrote it and its
  layout. See docs/configuration.md's "The config editor" and "Setup-only
  mode".

- **A router's card names what an earlier setup left behind, with the exact
  fix** (#1373). The push script now reports every logging action still
  sending to this MikroView instance, not only the one named `mikroview` --
  so another of MikroView's own actions from an earlier setup, or a
  RouterOS built-in (`memory`, `remote`, `disk`, `echo`) repointed here by
  one, shows up. Each gets a line on the router's card and, for an admin,
  the exact commands in a "paste into the router's terminal" box: reset for
  a repointed built-in, remove for anything else. The upgrade notice counts
  routers with a leftover, and a refused sender's card says whose other
  address it is when that address belongs to an enrolled router. See
  docs/routeros-setup.md's "Cleaning up an earlier setup".

- **Recovery codes can be regenerated without removing a second factor**
  (#1331). Before this, the only way to a fresh set of ten was removing
  a factor and adding it back — tolerable for a single authenticator
  app, but an account holding several passkeys had to strip all of them
  first, since the shared set is only cleared when the last factor
  goes. The account menu's new **New recovery codes…** asks for your
  password, then shows a fresh ten the same way setting up a factor
  does; the old ten stop working the instant the new ones are
  committed. Doesn't sign any session out — only a change to which
  factors protect the account does that.

- **The setup wizard warns about RouterOS upgrades that break pasted
  commands** (#1344, owner ruling on #1343). The drop-list setup card
  shows, per connected router, every "from version X onward, this
  affects Y" warning that applies to its reported version; first entry
  is 7.24.3's removal of the GoDaddy Class 2 root from the router's
  trust store. (The full-screen wizard that replaced the old setup
  screen, #1381-#1386, does not show it.)

- **The RouterOS upgrade warning also shows on the drop-list setup card**
  (#1378, follow-up to #1344). The card fetches the setup commands the
  warning is drawn from, once its own setup section is opened, and
  shows the warning above them. (It also showed on the
  account-creation journey; the wizard rewrite removed that.)
  Still not shown on the Engine Room's clipboard-only "copy for
  RouterOS" (#1344's own ruling).

### Changed

- **Failures read the same way on the rest of the screens** (#1540). A
  failed load or save on the engine room, the events table, router backups,
  the droplist, the config editor and upgrade check, the flags verdicts,
  clear all, entity rename and router removal, and the passkeys overlay now
  shows one line, announced to screen readers: "Could not <verb> <thing>:
  <what the server said>". When no answer came at all, it reads "can't reach
  MikroView — check the connection and try again", and a bare "fetchHostDossier:
  503" reads "the server could not do that (503)". The map, the city and the
  metrics now say "Mapping the network…" or "Reading the metrics…" until the
  first load lands.

- **Drafting a rule keeps its line card open** (#1496). On the map and in
  the city, `draft the rule ▸` pins the card it was clicked on, so the
  ports and counts stay beside the draft; unpin or Escape closes it.

- **Authentication runs on gauntlet** (#1202), the sign-in library shared
  with the author's other projects. What you will notice, beyond the
  breaking changes above:
  - **Lockout, not only rate limiting.** 5 failed attempts in 5 minutes
    lock the account for 5 minutes, tripling each time up to an hour; 50
    in a row disable its sign-in for 24 hours; 100 from one address in 24
    hours ban the address for 24 hours. Lockouts are kept on the account
    and survive a restart. If the only admin is disabled, MikroView prints
    a one-time unlock code in its log at start-up: see [Too many wrong
    guesses](docs/configuration.md#too-many-wrong-guesses-lockout-address-bans-and-the-unlock-code).
  - **New passwords are checked harder.** One on the list of the 10,000
    most common passwords, or the username or "mikroview" with different
    capitals, punctuation or digits, is refused. Existing passwords are not
    re-checked.
  - **A new outbound fetch.** MikroView downloads a signed list of the
    10,000 most common passwords from gauntlet's public GitHub release at
    start-up and about once a day, to refresh that check. It sends no
    password and nothing about your install, and keeps the list built into
    the release if it cannot reach GitHub (one warning in the log). No
    password is ever sent to Have I Been Pwned. There is no setting for it;
    see [Choosing a
    password](docs/configuration.md#choosing-a-password-what-is-refused-and-the-password-list-fetch).
  - **Tokens.** New token values start `gnt_`; a token made before this
    version keeps working. API tokens expire after one year; ingest tokens
    and the drop list's key never do (an ingest token made over the API
    must send `"expiresAt": "never"`). A daily clean-up removes any token
    unused for a year, audited as `token.removed_unused`.
  - **Recovery codes are confirmed.** The ten codes shown when someone adds
    their first second factor are held until they confirm they saved them
    (`POST /api/auth/recovery-codes/confirm`; the screen's "I have saved
    these" button). Until then the factor is not live, and an enrolment not
    confirmed within ten minutes is dropped.
  - **The admin passkey rule.** New `auth.adminPasskey: required|optional`
    (`MIKROVIEW_AUTH_ADMIN_PASSKEY`). Unset, it is `required` when
    `publicUrl` is an https domain name: **an admin without a passkey is
    then held at a passkey enrolment screen at their next request.** A
    `required` rule without such a `publicUrl` is refused at start-up
    (CFG-0023); an unknown value is CFG-0022.
  - **Sign-ins from a new browser or country are flagged** on the session
    and in the audit log (a `gate_known_browser` cookie remembers a browser
    for 45 days); nothing is refused. Every sign-in is also recorded, in a
    new sealed store, `auth.signInsStorePath`
    (`MIKROVIEW_AUTH_SIGN_INS_STORE_PATH`); a page to read it is planned.
  - **More than one admin is possible through the API** (an admin making
    another needs their password and a current second factor). The web
    interface does not offer it, and `-transfer-admin` works as before.
  - **Setup-only mode** needs the key as well, never seals anything, and
    fails closed on the admin passkey rule when it cannot read `publicUrl`
    or the `auth` section and an admin holds a passkey.
  - **Postgres refuses a database from a newer build**, as the file backend
    always has: start-up stops and names the stored and the known versions.
    The schema is now 4; see [docs/upgrades.md](docs/upgrades.md).

- **`scripts/gate-remote.sh` prunes the second host's Docker cache after
  every run** (#1387), pass or fail: dangling images and the whole build
  cache go, the tagged `mv-gate:local` image stays, and `gate-run.log`
  says what it reclaimed. Fixes the disk filling up and failing unrelated
  CI jobs with "no space left on device".

- **Turning history off keeps the files; deleting them is a separate,
  password-gated action** (#1354, owner decision 2026-09-25). The
  switch in Settings stops writing and deletes nothing. While history is
  off with files still on disk, an admin sees a banner notice and a
  **Delete history files** action on the disk card: two clicks, then
  their password (`DELETE /api/settings/history/files`, audited as
  `history.delete`). The notice goes when the files are deleted or
  history is turned back on.

- **Emerging Threats' compromised-IPs list is now on by default
  alongside Spamhaus DROP** (#1359, owner decision 2026-09-25). Both
  are enabled unless `blocklist.sources` says otherwise; an existing
  config.yaml that already sets `sources` explicitly keeps exactly the
  list it wrote. To go back to Spamhaus DROP alone, set:

  ```yaml
  blocklist:
    sources:
      - spamhaus_drop
  ```

  Checked the feed's licence and update-frequency guidance before
  flipping the default: `compromised-ips.txt` ships under the same
  BSD-3-Clause grant as the rest of the ET Open ruleset, and Emerging
  Threats' own download instructions recommend configuring an updater
  for unattended daily fetching — see docs/configuration.md's
  "Local IP/CIDR blocklist matching" section for the clauses and dates
  checked.
- **`security:govulncheck` runs `v1.8.0`, not `v1.4.0`** (#1321). The
  four-release gap meant a green scan reflected a vulnerability database
  from June, not today's; `renovate.json` now tracks every `go install
  …@vX.Y.Z` pin in `.gitlab-ci.yml` so this can't happen silently again.

- **`internal/netclass` matches on `go4.org/netipx`, not
  `github.com/gaissmai/bart`** (#1313, owner ruling 2026-09-20 on #1288).
  `bart` is a single-author module; `netipx` is Tailscale-maintained and
  already a transitive dependency. `netipx` has no trie, so where two
  enabled sources both claim an address, a fixed class order now decides
  instead of longest-prefix match: **Tor, then VPN, then Private Relay,
  then datacenter, then cloud** — the more specific *claim* wins
  regardless of prefix width, so a Tor exit inside an AWS range still
  reads as Tor. One visible consequence: where X4BNet's VPN feed has
  copied Apple Private Relay's ranges verbatim, an exact-prefix overlap
  now classifies as VPN rather than Private Relay, the reverse of the
  old trie's tie-break.

- **On-disk event history is on by default** (#1357, owner's decision).
  `history.enabled` now defaults to `true`, and `install.sh` gives a
  fresh install a key for it (`keys/history.key` in the app folder
  volume, written by a throwaway helper container before mikroview
  starts — never on this script's own command line or in its output),
  so a plain `curl | sh` install keeps history with no setup step.
  **If you upgrade:** with no `history:` block in your config and no
  key mounted, MikroView still comes up exactly as before, memory-only
  — the only new thing is a CFG-0080 warning at startup saying so and
  how to mount a key if you want history now. But if you already mount
  a key for the state store (#853's flags/entities/watchlist encryption, or
  an earlier history key) and never wrote `history.enabled: false`
  explicitly, this upgrade turns the on-disk event log on too — set
  `history.enabled: false` first if you want to keep using that key for
  the state store alone. Installing with Compose, or with the bare
  `docker run` in docs/install.md, does not run `install.sh`: history
  stays off there until you mount a key yourself (one command, in
  docs/install.md and docs/configuration.md).

### Removed

- **`internal/auth` and `internal/oidc` are gone** (#1202). Authentication
  runs on the [gauntlet](https://github.com/tomlawesome/gauntlet) library
  (v0.4.3, Apache-2.0) instead, and the auth handler files in `internal/api` went
  with them. Routes, paths and success bodies are unchanged, and existing
  accounts, recovery keys and token values keep working. Recovery keys,
  which are MikroView's own, moved to `internal/recoverykeys`.
- **The keyless exception for accounts, tokens, recovery keys and the drop
  list is gone** (#1202, ends #853 rule 6 and the 2026-09-18 drop-list
  addendum; see `docs/decisions/event-retention.md`). No install runs
  without a key any more.

- **`backup.enabled` and `MIKROVIEW_BACKUP_ENABLED` are gone** (#1361):
  the router-backup drop box's switch moved to Settings → router backups
  (see Added above). A `config.yaml` that still sets `backup.enabled`
  keeps loading -- that value seeds the switch's starting position the
  first time this version runs with nothing stored yet, logged when it
  does, and is never read again after that. Delete the key whenever
  convenient; leaving it in place is harmless. `backup.listen` and
  `backup.vaultDir` are unaffected and stay config-only.

- **The first-run walk before the wizard is gone** (#1386, owner
  decision 2026-09-30). A brand-new install no longer shows the attach,
  connecting and "skip or tour" screens after the admin account is
  made: the wizard's way in plays straight away, and the wizard asks
  for the router lines once, in Paste once. The tour those screens led
  to is kept -- see Added above for where it is offered now.

- **`geoip.dbPath` is gone** (#1352), along with the `-geoip-db` flag,
  `MIKROVIEW_GEOIP_DB_PATH` and the app folder's
  `GeoLite2-Country.mmdb`. MikroView downloads MaxMind's file itself
  now: enter your MaxMind account ID and licence key on the Engine
  Room's "Country and network owner" card instead, and delete the
  mounted `.mmdb`. A `config.yaml` that still sets `geoip.dbPath`
  refuses to start and names the card. Remove the key.

- **The Register step is gone for good** (#1493). A router is registered
  the moment its enrol line is accepted: minting its token with your
  password already confirmed it. Entities no longer reports an
  unfinished Register step or offers **Finish registering…**, and
  `POST /api/devices/{id}/registration` is removed. `registeredAt` is
  still reported in `/api/devices`. Every new enrolment sets it to the
  same moment as `enrolledAt`; older records keep their own date.

- **The Theme button and its accent-colour picker are gone** (#1371,
  owner's request; replacement is #492). Signal/Pulse/Nebula/Frequency/
  Mono and the account menu's Theme control are removed wholesale — no
  alias, no stored-preference migration. The app keeps the default
  accent (Signal), styled directly in `:root` rather than through a
  `[data-colorway]` switch.

### Fixed

- **Confirming a second factor on a slow or busy host shows the recovery
  codes instead of dropping the connection** (#1552). Making and checking
  recovery codes can take longer than the server's 15-second reply limit;
  those sign-in requests now get 60 seconds.

- **The "Doors from the internet" panel now lists rules it could not
  judge instead of dropping them** (#1426). A rule scoped to an interface
  list or a source address may or may not be a door, since MikroView is
  never sent a list's members; it shows under "not judged" with its
  condition, is counted apart on the map (` · 3 · 2 not judged`), and the
  all-clear line no longer prints past it.

- **The setup wizard again warns when MikroView's certificate does not
  cover the address the router is told to use** (#1426, #1365), and shows
  the tls.hosts line to paste. The full-screen wizard had dropped the
  certificate step's blocked reading.

- **First run with SSO configured no longer tries to send the new admin
  to the identity provider straight after creating the account** -- that
  request was always refused by the second-step door, which then replaced
  the setup screen. The confirmation now says what actually comes next:
  add a second step, then connect SSO from the account menu (Use single
  sign-on). (v0.7.0 audit A1-F2)

- **A recovery-key command killed while first creating the recovery pepper
  no longer breaks every later one** (#1489, #1485). The pepper file now only
  appears once it is complete, and two commands started together agree on one
  pepper instead of one failing with "recovery pepper is unreadable".
  The pepper is also created on filesystems that refuse hard links.

- **A watchlist match with an oversized log line is now recorded** (#1471).
  Its raw line is cut to the stored limit instead of the match being refused.

- **`-restore` no longer refuses a v0.6 backup over a torn match-log
  line** that v0.6 skipped; the line is left out and the restore says so.

- **`-backup` works on an install with a match log** (#1452). It read the
  match log as a sealed document, which it never was, and stopped. It now
  opens the sealed log with the key and carries its lines as plain JSON
  lines, as v0.6 did; `-restore` seals them again under the restoring
  install's key, so a v0.6 backup still restores.

- **The data directory can move to a new path** (#1450). Each sealed
  store file was bound to its own configured path, so a data directory
  copied or moved to a different path -- a bare-metal install, or a
  config naming a new directory -- was refused at start-up as altered.
  From v0.7.0 every install has a key, so this would have hit everyone.
  Files are now bound to their store's name instead: a file put in
  another store's place is still refused, naming the store, and a file
  not made with your key still never opens. A file sealed by an earlier
  release opens once at the path it was sealed at and is re-sealed the
  new way, which the log notes once per file; after that it can move.
  The re-seal happens once the start has opened every store; a start
  refused before then (a plaintext match log, say) leaves every file as
  it was, so the release it came from still opens it.
- **An open tab no longer keeps you signed in** (#1448). The live
  view's connection checked the session every 30 seconds, and each check
  counted as activity, so a tab left open stayed signed in until the
  session's maximum lifetime (`auth.sessionMaxLifetime`, at most 24
  hours), however long nobody touched it. The check now
  changes nothing, so the session ends at the idle limit
  (`auth.sessionTTL`, at most an hour) after your last real request, and
  the connection closes with it. A session that is signed out, revoked or
  ended by a password change still closes its connection at the next
  check, as before (#375).
- **Safari: the page no longer ends up 12 px too high after a lost
  connection** (#1423). With the connection banner showing, tabbing to
  the last name on the side rail scrolled the whole app up to show it,
  and Safari kept that offset after the banner went away, cutting
  off the top 12 px of every scene. The app's outer frame can no
  longer scroll.
- **The wizard's saved scripts paste whole on RouterOS 7.18** (#1360).
  Before 7.19 the RouterOS console drops a line break typed inside a
  quoted argument, so the push and backup scripts the wizard hands over
  saved on a 7.18 router as one run-on line and did nothing. Their line
  breaks now go in as `\n`, so each script is one console line and
  saves the same on every release. Re-paste step 4 (and 6) on a 7.18
  router.
- **The hand-paste backup script in the RouterOS guide saves whole on
  7.18** (#1412). `docs/routeros-setup.md` 7c printed the SFTP backup
  script with its source over several lines, which a 7.18 console joins
  into one run-on line that does nothing. It is now the same one line
  the wizard prints, line breaks written as `\n`, and a test holds the
  guide to the generator. If you pasted 7c by hand on a 7.18 router,
  paste it again.
- **The guide's hand-built push and HTTPS backup scripts save whole on
  7.18** (#1416). Steps 4e and 7c-ii told you to escape the script's
  quotes, backslashes and `$` before putting it in `source="…"`, but
  not to join its lines, so on a 7.18 router it saved as one run-on
  line that did nothing. The rule now says to write each line break as
  `\n`, backslashes first, which makes it one console line; a test
  applies the rule to the guide's own blocks and holds the result to
  what the wizard prints. Checked on CHR 7.18.2 and 7.24.4. If you
  built either script by hand on a 7.18 router, build and paste it
  again.
- **The drop list's setup card pastes on a router with no raw rules
  yet** (#1413). Its firewall rule was added with `place-before=0`,
  which RouterOS refuses on an empty raw table ("no such item", seen on
  7.18.2 and 7.24.4), so the rule never went in. The card now adds the
  rule plainly when the raw table is empty and first in the table
  otherwise, as the blocklist builder's rules do.
- **A router's own management services no longer come mixed in with
  four of RouterOS's own runtime services** (#1405). A real router's
  `/ip/service` table also returns `dhcpclient`, `btest`, `discover` and
  `reverse-proxy` -- entries RouterOS runs itself, not things an
  operator turns on or off -- and these used to show up in a router's
  services list next to `telnet`, `ssh`, `www` and the rest. The push
  script now marks each row so MikroView can tell them apart, and a
  router still running the previous script is still handled correctly,
  since MikroView falls back to a check of its own. A TLS service with
  no certificate set, which a router reports as the literal word `none`,
  now reads as no certificate rather than showing that word.
- **On the wizard's blocklist step, the rail's first four rows no
  longer look clickable** (#1417). They highlighted on hover but did
  nothing when clicked. They now read as done steps you cannot go back
  to, as they already do on Where setup stands; Where setup stands
  itself stays clickable and takes you back there.

- **Recovery codes and the way out when they fail** (#1345). While
  recovery codes are on screen, closing or reloading the tab now asks
  first (the codes are shown once). If a new second factor saves but its
  recovery codes do not, the first-sign-in screen now says the second
  step is on and offers Enter, instead of leaving the user on a screen
  whose advice pointed at settings they could not reach; the error text
  now points at the account menu's "New recovery codes…". Linking SSO
  now says the recovery codes go too, and an admin clearing a user's
  last second factor is told the same.

- A preference changed while the first load of preferences fails no
  longer snaps back; it is sent once a load succeeds (#1345 R5-F3). A
  late sign-in error now shows under the method that sent it, not the
  one switched to meanwhile (R4-F3). A slow Fall poll can no longer
  overwrite a newer one (R4B-F2). Failing to list passkeys now behaves
  like the other lists: an expired session goes to sign-in, anything
  else shows the list's own error (Q5-F2). A restore refusal no longer
  calls the stores "a mixture" when they all landed and only the router
  backup vault or event history did not (FR9-F1).

- **The setup wizard now says where each copy box goes** (#1368). Every
  block meant for the router — trust the certificate, send logs, tag
  rules, push router state, back up — carries "Paste into the router's
  terminal (WinBox: New Terminal; WebFig: Terminal)" next to it, and a
  one-line note on what it does. The history-key commands say plainly
  they run on the MikroView machine instead. Labels that used to call a
  terminal block "a script" ("the push scheduling script", "the backup
  script") no longer do — an operator had pasted one into RouterOS's
  Scripts window because that box has a Source field too, and nothing
  said the block was terminal commands rather than a script to save.
  `docs/routeros-setup.md`'s `<mikroview-host>` placeholder is now
  `<mikroview-host:port>` throughout, with a note that the port is the
  one in your browser's address bar.

- **A router's HTTPS pushes no longer get refused because syslog was
  pinned to a different address** (#1370). The Send logs block now
  always sets `src-address=0.0.0.0` on the mikroview logging action, so
  RouterOS picks the same address for syslog and for `/tool fetch`
  pushes rather than a stale pin from an earlier paste holding syslog on
  one address while pushes moved to another. The setup wizard and
  routeros-setup.md no longer recommend pinning `src-address` anywhere —
  the fix for a declared router that has gone silent is now to declare
  the address it's actually arriving from, not to pin the router back
  onto the old one.

- **The blocked certificate step now shows the exact `tls.hosts` line to
  paste** (#1365). It used to say "add 192.0.2.15 to tls.hosts in
  config.yaml and restart" without ever showing the syntax. The step now
  prints a copyable `hosts: [...]` line carrying every host already
  configured plus the missing one, so pasting it can only add coverage —
  never drop an address already there — and says where it goes
  (config.yaml's `tls:` section on the MikroView machine, then restart).
  The equivalent server log line (a router reaching MikroView by a name
  its certificate does not cover) now gives the same one-line example.
- **An account that lost its second factor, or was forced to change its
  password, mid-session no longer sees bare "403" errors** (#1362).
  Upgrading past 0.6.1 with a tab already open -- or any other route to a
  live session on an account that now needs a second factor or a new
  password -- used to leave every view showing the refusal as an
  ordinary error ("Could not read the pushed rule tables: fetchDevices:
  403") instead of the second-factor or change-password screen that
  actually gets the account out. The frontend now recognises that
  specific 403 and moves to the right screen on its own.

- **GitHub's preview-image and RouterOS-freshness workflows build with the
  right Go patch again** (#1356). `#1312` moved Go to 1.27.1 everywhere it
  knew about, but `.github/workflows/docker.yml` and
  `.github/workflows/routeros-freshness.yml` still pinned `actions/setup-go`
  to 1.27.0, so every GitHub-side preview push failed `go.mod`'s minimum-Go
  check and the mirrored `latest` promotion then failed too. Both now match
  `go.mod`, `tools/supply-chain/pins-policy.mjs` reads every workflow's
  `go-version` and fails the drift check if one disagrees, and Renovate's
  "go toolchain" group now also tracks that pin so a future bump moves it
  with the rest.
- **On-disk event history is no longer deleted just because it is off**
  (#1353). A config with the `history:` block missing, `enabled: false`,
  or no key file used to make MikroView delete every retained day at
  startup, with one info line after the fact. It now keeps the files,
  retains nothing new, and logs a warning saying where they are and how
  to turn history back on. Nothing in the config file deletes retained
  history any more; deleting is only ever an admin choice made from
  Settings. Turning history off from Settings still asks, then deletes.

- **The header-scan linearity test no longer flakes on a busy host**
  (#1376). `TestNextHeaderStartScalesLinearlyOnLongLTRun` now counts the
  bytes `nextHeaderStart`'s scan actually visits instead of timing it, so
  the ratio it checks can't be thrown off by other load on the machine.

### Security

- **The config editor puts a masked secret back only at its own setting**
  (#1347 follow-up, audit finding A6-S2). A `<<secret:...>>` placeholder
  that had been moved into a comment or another setting used to be
  replaced by its value wherever it stood, so Carry forward -- which does
  not ask for the password again -- handed the running config's secrets
  back in the clear to anyone holding an admin session cookie. Such a
  placeholder now stays as literal text, and Download and Snapshot refuse
  the file until it is removed or the value typed in.

- **GitLab builds, signs and publishes the image by digest** (#1472, step
  1). A push to `preview` or a release tag builds the image once, tests
  and scans those exact bytes, pushes them to the GitLab registry, signs
  that digest with the release key and attests its SPDX SBOM, and names
  it `preview` or `vX.Y.Z` only after the signature verifies. Preview
  images are now signed too. GitHub now copies this digest to GHCR
  instead of building its own image (#1472, step 3; docs/release-signing.md).

- **CI pins Trivy by digest and now scans the built image and the
  container config** (#1462). Trivy moves to 0.76.2, pinned by its image
  digest rather than a tag. test:container scans the image it builds for
  HIGH and CRITICAL vulnerabilities with a fix available, and
  security:trivy-config checks the Dockerfiles and the compose file;
  either fails the pipeline on a finding.

- **Minting the drop-list key asks for your password** (#1447). `POST
  /api/droplist/key` now takes `password` and re-checks it in the same
  per-account budget as router enrolment, so an admin session on its own
  -- a stolen cookie, a cross-site request -- can no longer mint the key
  every router fetches the list with. A wrong or missing password is a
  401 and leaves the existing key working; an account that signs in only
  through an identity provider gets a 409. Settings ▸ Engine room's drop
  list group asks for the password before minting or replacing the key.
  Scripts that call the route must now send the password.

- **Accounts, tokens, recovery keys and the sign-in history are sealed
  under the key, and the authenticator-app secret is no longer in a plain
  file** (#1202, #1441). The accounts file holds each account's TOTP
  secret, which cannot be hashed, and it used to sit in plain JSON on any
  install without a key; `docs/configuration.md` also wrongly said these
  files held only one-way hashes. A copy of the data folder or a backup now
  yields nothing without the key. Sealing happens once, on the first start
  of this version; a plaintext document is refused after that, so
  somebody who can write the data folder cannot plant an accounts file of
  their own.
- **The session cookie is `__Host-mikroview_session`** (#1202) when
  `auth.secureCookie` is on: a browser accepts it only over https with no
  `Domain` attribute, so a neighbouring subdomain cannot overwrite it. Its
  `Max-Age` is now the session ceiling rather than 30 days.
- **Lockout, address bans and a stricter password check** (#1202): see
  Changed above. Removing a user, resetting a password, clearing someone's
  second factor and minting a token all re-check the admin's password, so a
  stolen admin session alone cannot do them.
- **Errors are standard Problem Details with a fixed `type`** (#1202), the
  same wording for a wrong password as for an unknown name, so a script or
  a person learns nothing about which part of a guess was wrong.
- **Postgres refuses a database written by a newer build** (#1202, owner
  ruling 2026-10-10). Before, a build skipped a migration it did not know
  and ran on. A v0.6 build started against a v0.7.0 database is stopped
  today only because it cannot read the tokens row, which is now sealed;
  restore your copy rather than rely on that.

- **Adding a second factor needs your password** (#1418, #1422). Adding
  a passkey or an authenticator app used to need only a signed-in
  session, so someone holding a stolen session cookie could add one of
  their own. On an account with no factor yet that made it the first
  factor: they got the recovery codes, every other session was signed
  out, and the owner was then locked out until an admin cleared it.
  `POST /api/auth/passkeys/register/begin` and `POST /api/auth/totp/enrol`
  now take `{password}`: 401 for a wrong one, 429 once the account's
  password re-check limit is spent, and 409 for an SSO-only account
  (passkeys were not refused there before). One passkey registration now
  stores at most one passkey: a copy of its cookie can't be replayed to
  add another. The account menu and the sign-in enrolment screen ask for
  the password before showing the QR code or the passkey prompt.

- **The first admin needs a setup code from the server's log** (#1415).
  Until now the first account created on an empty accounts store became
  admin, whoever made it -- and an empty store is not only a fresh
  install: a deleted or emptied accounts file, a wrong `auth.storePath`,
  an unmounted volume or a botched restore all start with no accounts.
  A server with no accounts now prints a one-time code once, as a
  warning line in its log (`docker logs mikroview | grep 'setup code'`),
  and `POST /api/auth/register` needs it as `setupCode`: 401 for a wrong
  or missing code (logged with the address), 429 once the address has
  spent the sign-in limit. The code is held in memory only, stops
  working once any account exists, and a restart prints a new one.
  SSO can no longer create the first account: the SSO sign-in routes
  answer 503 "setup required" until the local admin exists, and every
  account SSO creates is a regular user. Scripts that create the first
  admin through the API must read the code from the log first. If you
  see a setup code on a deployment that already had accounts, don't
  create a new admin -- find where the accounts went; see
  [docs/configuration.md](docs/configuration.md#the-setup-code).

- **Removing a router revokes its upload token** (#1385). Until now a
  removed router's ingest token still authenticated log pushes and SFTP
  backups under that router's name. If the revoke cannot be saved, the
  removal now says so and points to Tokens instead of reporting success.
  Tokens left behind by routers removed before this release are #1399.

- **A startup sweep now catches upload tokens the previous fix missed**
  (#1399). Removing a router before #1385 shipped left its ingest token
  live, with nothing to revoke it after the fact. MikroView now checks,
  once on every restart, for a token whose router is both gone from the
  registry and recorded in the audit log as removed after the token was
  issued, and revokes it then.

- `VerifyPassword` now refuses, before hashing, a stored hash whose
  cost settings or lengths are outside what this module writes (with
  4x headroom) (#1388). A corrupt or tampered hash could previously
  crash the check and leave a hashing slot taken, so enough of them
  stalled every later login, or force an unbounded Argon2id
  computation.

- `requireAuth`'s four path-exemption checks (bootstrap, general,
  forced-password-change, forced-second-factor-enrolment) now compare
  the request's *escaped* path, matching how `next`'s `http.ServeMux`
  actually routes it (#1389). Before this, a request whose escaped and
  decoded paths differed -- e.g. an anonymous `GET
  /api/auth%2Fsession`, which decodes to the exempt
  `/api/auth/session` but escapes to something a wildcard route
  further down the mux would serve -- could be classified as exempt by
  one string and dispatched by another, reaching a handler it should
  never have been let past the gate for.

- `RestrictToAllowList`'s `uiAllowExemptPaths` check now compares the
  request's *escaped* path too, the same fix as `requireAuth`'s above
  (#1390). Before this, the same escaped-vs-decoded mismatch let a
  request outside `ui.allow` reach a route it merely decoded to look
  like an exempt one, rather than the route it actually dispatched to.

- Starting a passkey sign-in prompt now counts against the same
  sign-in attempt limit as the password and code steps (#1345
  SEC-A1-F1). Someone who already had the password could previously
  start prompts without limit. A prompt that is cancelled or never
  completes counts as one failed attempt; a successful passkey sign-in
  gives its attempt back.

- A wrong recovery code now takes the same time to reject however many
  of the account's codes are already used (#1345 SEC-A2-F1). The check
  used to skip spent codes, so rejection time hinted at how many were
  spent.

- Turning on an account's first second factor now signs out its other
  sessions and writes the audit record even when saving the recovery
  codes then fails (#1394). Both used to be skipped on that path, left
  for a retry that could never happen.

## [0.6.1] - 2026-09-24

### Security

- **Every local account is made to enrol a second factor at its first
  sign-in after upgrading** (#1253, owner's request on #1259). MikroView
  stops the account at a "set up your second factor" screen and won't
  let it go anywhere else until an authenticator app or a passkey is
  active. An account that already had one before the upgrade sees
  nothing different. **SSO-only accounts are not affected** — your
  identity provider already does this job for them. See "Upgrading to
  0.6.1: every local account needs a second factor" in
  [docs/upgrades.md](docs/upgrades.md) for what you'll see and how to
  help someone who gets stuck.

- **Authenticator app and passkey sign-in, with shared recovery codes**
  (#1249, #1250). Every account can now add a 6-digit code from an
  authenticator app (Google Authenticator, 1Password, Bitwarden or
  similar) or a passkey (a fingerprint, face, screen-lock PIN, or a
  physical security key) as a second step at sign-in, from the account
  menu. Setting up the first factor of either kind mints ten recovery
  codes, shared between both, for getting back in if a phone or passkey
  later goes missing. **Removing your only second factor gives a brief
  warning, signs you out at once, and asks you to enrol again the next
  time you sign in** — a local account is never left without one for
  more than that one moment. See
  [docs/authenticator-app.md](docs/authenticator-app.md).

- **MikroView refuses to start if a passkey on the instance can never
  work** (#1334). If any account holds a passkey and `publicUrl` cannot
  support one — unset, an IP address, or anything other than
  `https://` or `http://localhost` — MikroView now refuses to start
  instead of silently leaving that account unable to sign in with it. It
  names the problem and both ways out: set `publicUrl` to a working
  address, or run `mikroview -clear-second-factor <username>` for each
  affected account. An install where nobody has registered a passkey
  starts exactly as before. See "Public URL" in
  [docs/configuration.md](docs/configuration.md).

- **A release now carries two independent signatures, and both must
  verify** (#1309). Alongside GitLab's own key-based signature, a
  release is now also countersigned keyless on GitHub, started by hand
  only after the first signature has been checked — a second,
  independent custody over what shipped, so a compromise of one signer
  alone is not enough. See [SECURITY.md](SECURITY.md).

### Added

- **You can limit the web UI to the addresses that administer it**
  (#1287). A new `ui.allow` in `config.yaml` takes a list of IPs or
  CIDRs; anything else gets a plain `403` rather than the login page.
  Leave the key out — as every existing deployment has — and every
  address may reach the UI, so upgrading changes nothing.

  Your routers are unaffected: the certificate download (`/ca.crt`),
  both push endpoints and the drop-list feed still answer from any
  address, because a router cannot be listed in a file it never reads
  and each already has a tighter gate of its own. Enrolling a router is
  unaffected too — that happens over the syslog port. The health probe
  (`/api/healthz`) stays open as well, so the container's own health
  check keeps passing whatever you list.

  Behind a reverse proxy, set `listen.trustedProxies` as well: the
  address checked is the one MikroView resolved for the request, which
  is the proxy's own until you declare the proxy.

  **It is a config-file setting and is deliberately not editable from
  the app** — the list governs the screen you would edit it on. If you
  lock yourself out, edit the file on the `mikroview-etc` volume and
  restart the container; docs/configuration.md and SECURITY.md give the
  exact command for an image with no shell. Each address turned away is
  audited once an hour (`ui.address_refused`), not once per request.

- **Your preferences now roam with your account, not your browser**
  (#1283). Saved filter presets, top-talker widgets, accent colour,
  column layout and every other setting that used to live in the
  browser's own storage now live in a record on the server, read at
  sign-in and written as you change things. Sign in on another machine
  and your settings are there; sign out on a shared one and the next
  person to sign in sees none of yours. An existing browser's settings
  are carried up into your account once, on first sign-in after the
  upgrade. Each account's preferences are capped at 256 KiB — a change
  that would push a record over the cap is refused, with nothing saved,
  though a record an older install already grew past the cap still loads
  and reads back as it did before.

### Changed

- **`PUT /api/me/preferences` is gone; `PATCH /api/me/preferences`
  replaces it** (#1283). The old endpoint replaced your whole
  preferences record on every write; the new one merges only the keys
  you send into what's already stored, leaving everything else alone.

### Fixed

- **The Go toolchain was pinned to two different patches at once**:
  `go.mod` and the Dockerfile named `1.27.0` while `.gitlab-ci.yml`
  floated on `golang:1.27`, which had already moved to `1.27.1` — so CI
  built and tested on a patch the shipped image never ran. All four
  places now name `1.27.1`, and `lint:supply-chain-pins` fails if they
  ever disagree again (#1312).

### Removed

- **`configDrift.storePath` is gone**, along with the backend it
  configured. 0.6.0's plain close button for Settings ▸ Upgrade
  (#1218) already stopped anything reading or writing it; #1277 removes
  the now-dead `internal/configdrift` package, `POST
  /api/config/upgrade/dismiss`, and the response's `dismissed` field
  that went with it. An older backup that still carries the store is
  restored with everything else skipped rather than refused (see
  `retiredStores` in `backup_cli.go`). Remove the key from
  `config.yaml`.

## [0.6.0] - 2026-09-20

### Security

- **Adding a router now takes your password, and opens the port to one
  address** (#1291). Minting a router's enrolment token asks you to
  re-enter your password at that moment — being signed in as the admin
  is no longer enough on its own, so a stolen session cookie, a
  cross-site request riding your browser, or script injected into a page
  you are viewing cannot add a log source behind your back. **Reroll
  asks every time**, because it mints a token too.

  You also give the router's own address before minting, and MikroView
  listens for it on that address alone until its token arrives or lapses
  — where before, a single pending token anywhere left the syslog port
  reachable by any unknown address on your network. If you get the
  address wrong, whatever was turned away is listed under the step's
  refused senders and one press points the window at it; the token you
  already pasted into the router stays as it is.

  The setup ledger gains a last step, **Register the router**, recording
  that this is a router you meant to add. Registering grants the router
  nothing on its own — its logs are accepted because its token arrived
  from its address, and that is unchanged. A router you enrolled before
  this release counts as registered already. One that is enrolled but
  still missing that step can finish just it — **Finish registering…**
  on its card in the Entities screen — without redoing enrolment. See
  "Upgrading to 0.6.0: routers must be enrolled" in docs/upgrades.md.

  If your admin account signs in only through your identity provider it
  has no password to re-check, so minting is refused for now with a
  message saying so — declare those routers in `config.yaml` instead.

- **The one-line installer applies the same hardening as Compose**
  (#1286). `install.sh`'s container now runs `--read-only`, with all
  Linux capabilities dropped, `no-new-privileges`, a process cap, and
  the app folder (`/etc/mikroview` — your config, TLS pair and history
  key) mounted read-only, which is what `deploy/docker-compose.yml` has
  always done. A release check keeps the two from drifting apart again.
  Because the app folder is read-only, put files into it from outside
  the container rather than with `docker cp` — see docs/install.md. No
  memory or CPU cap is set by the installer on purpose: the right number
  depends on your host, and a wrong one is a silent outage.

### Added

- **Routers now enrol before their logs count** (#1281). A syslog
  address is trusted only once it is the address you declared in
  config.yaml, or once it has redeemed a one-time enrolment token you
  mint for it (the setup wizard's "Send logs" step, or **Re-enrol…** on
  a router's card; 15-minute life, single use). Until then its lines are
  refused and shown as refused senders beside your routers on the
  Entities screen, rather than silently attributed to whichever router
  happened to claim an address in its own pushed configuration -- a
  router's own word about its address was never something to trust
  identity to. Declare a syslog-only router with no address at all from
  the same screen, mint it a token, and paste the one extra line the
  "Send logs" step now shows into its logging action. The syslog port
  itself now refuses a connection from an unrecognised address outright,
  except while an enrolment token is pending for some device, so the
  refusal happens before the TLS handshake rather than only at the line.

  Router-to-mikroview pushes (the ingest token flow) now hold to the
  same rule: a push is refused unless it also arrives from that device's
  enrolled address. See "Upgrading to 0.6.0: routers must be enrolled" in
  docs/upgrades.md for what this means for a router that only ever sent
  logs and was never given a `sourceIp`.

- **Adding a router is a walk through the setup ledger** (#1284). "+ add
  a router", beside your routers on the Entities screen, opens the same
  ledger the first-run setup uses, starting at **Name your router**:
  naming it is what creates it, and the next step mints its enrolment
  token and prints the block to paste, enrol line included. Each router's
  card carries **Re-enrol…** for one you have replaced or given a new
  address — a fresh token, the same walk, the router's history kept. The
  ledger's steps are walked in the order you do them now (the
  certificate, then naming, then logs), while the step numbers recorded
  against past decisions keep their old meaning, so nothing already in
  your setup record changes what it says.

- **Your admin account keeps its password when you connect it to SSO**
  (#1252). MikroView has exactly one admin, and it never signs in to
  your identity provider on its own behalf -- so if the provider is
  down, misconfigured after an upgrade, or has lost the admin's
  directory entry, nobody gets in. The admin now keeps both ways in
  permanently: single sign-on when the provider is there, the password
  when it isn't. **Every other account still loses its password when it
  connects** -- that is unchanged.

  First run follows from the same rule. MikroView always asks for a
  username and a password first, and never offers SSO instead. If your
  OIDC details are already in the config file you are sent to your
  provider right afterwards, and the identity you sign in with is
  connected to the admin account you just made; if they are not,
  MikroView says the account exists and where those details go.

  **A local username can no longer be an email address.** Identity
  providers send an email as the username, so keeping local names clear
  of them means a local account and an SSO one can never be the same
  name and MikroView never has to compare addresses -- it still stores
  none. Accounts created before this keep working and still sign in;
  only new ones are refused. See
  [docs/configuration.md](docs/configuration.md), "SSO is additive: keep
  a local admin".

- **An admin can reset someone's password with a one-time code** (#1251).
  Somebody forgets their password, or you think someone else has learned
  it: Settings -> people -> "reset password" on their row. MikroView
  shows you a code like `K7RM-4TQD-9WXF-3HJP` once -- no `0`, `O`, `1` or
  `I` in it, so it is safe to read aloud -- and you hand it over in
  person or on a call you trust. **MikroView still sends no email**: it
  holds no address for anyone, so there is no reset link and nothing to
  send one to.

  The moment you confirm, their old password stops working and they are
  signed out everywhere. The code works once, or for 24 hours, whichever
  comes first, and it goes in the password box where their password used
  to. MikroView then shows them "Set a new password" and nothing else
  until they have chosen one.

  The code is shown once and cannot be shown again -- only its hash is
  kept, and it appears in no log and no audit entry. Lost it? Reset
  again; that mints a new code and kills the old one. You cannot reset
  your own account (use the account menu, or
  `mikroview -recover-admin-account` from the console) or an SSO-only
  account (its password belongs to your identity provider). See
  [docs/configuration.md](docs/configuration.md), "Resetting someone's
  password".

- **Every release is now checked against a real database it wrote, not
  just real files** (#1247). Alongside the recorded data directory each
  release already gets, there is now a `pg_dump` per schema version --
  taken from the first release that carried that migration, v0.1.0,
  v0.2.0 and v0.3.0 today -- restored and opened by the current build on
  every change. Tagging a release records both halves automatically
  instead of waiting for someone to remember, so the next change is
  tested against the release that just shipped. See
  [docs/upgrades.md](docs/upgrades.md), "How this is tested".

- **After an upgrade, MikroView says so and tells you what to paste
  again** (#1240). A calm line at the top of the page -- `upgraded from
  v0.4.0 · paste step 1 of the setup again on each router` -- with
  **open setup**, which opens the wizard at step 1 with this version's
  script, and **done**, which puts it away. The gap it closes is a real
  one: an install upgraded through three releases said nothing, and the
  router quietly stayed on the old setup (#1206). `done` is recorded on
  the server, not in your browser, so one admin settles it for every
  session and it stays settled across restarts. Once routers report
  their own setup (#1241) the line counts them -- `2 of 3 routers still
  on the old setup` -- and clears itself when the last one catches up,
  with nothing to press. Nothing is shown on a first install, and only
  admins see it. `GET /api/upgrade` and `POST /api/upgrade/acknowledge`;
  see [docs/upgrades.md](docs/upgrades.md).

- **One line to install and run MikroView** (#1242): `curl -fsSL
  https://raw.githubusercontent.com/tomlawesome/mikroview/main/install.sh
  | sh` pulls the image, starts one container on two named volumes (data
  and the #1243 app folder), and prints the address to open — the same
  line is also the upgrade line. `docs/install.md` has the no-script
  `docker run` form.
- **Drop a file into the app folder and restart — no setting to change**
  (#1243, the contract ruled on in #1209). When nothing in config or the
  environment names a path, MikroView now looks in `/etc/mikroview`:
  `config.yaml`, `GeoLite2-Country.mmdb` for country flags,
  `keys/history.key` for history encryption, and `certs/tls.crt` +
  `certs/tls.key` for your own certificate. So `/etc/mikroview/config.yaml`
  is the built-in default as well as the compose default — a bare
  `docker run` with the folder mounted needs no `MIKROVIEW_CONFIG` — and
  an empty folder is not an error: the container starts and runs on
  defaults. Every boot logs one line per file, saying found or not found
  and the path it looked at, so a file put one directory too deep shows
  up as a line rather than as a feature that stayed off.

  Nothing changes for an install that already sets these. A value in
  config or the environment always wins over the folder, so old per-file
  mounts keep working exactly as before and there is nothing to migrate.
  The one new refusal is half a certificate pair: `certs/tls.crt`
  without `certs/tls.key`, or the reverse, stops startup naming the file
  that is missing, rather than quietly serving MikroView's own
  certificate under the name yours was meant to serve.
- **A router backup can be kept, so retention and low-space cycling
  leave it alone** (#1126). Mark any stored generation kept from
  Settings' router-backups group, with a comment saying why (`before
  the 7.16 upgrade`) — required, one line, up to 120 characters. A kept
  generation moves into a pool of its own per router: it stops
  counting towards the ten generations retention keeps, and low-space
  cycling (#1125) never reaches it either. There is no limit on how
  many a router keeps. Releasing one puts it back into the cycling
  ten, in its place by age — the only way to free vault space by hand.
  `POST`/`DELETE`/`PATCH
  /api/router-backups/{device}/{generation}/protect` do the keeping,
  releasing and comment-editing; `GET /api/router-backups` gains a
  `protected` array alongside the existing `lowSpace` flag. The
  comment lives in the vault's sealed index and is never logged; the
  audit log records only who kept, released or re-worded which
  generation (`router_backup.protected`, `router_backup.unprotected`,
  `router_backup.comment_changed`).
- **The setup wizard now offers the HTTPS-only way of sending a router
  backup** (#955). Step 6 has one new line above the script — *The
  router sends its backup* `sftp · https`. Pick `https` and the step
  prints the script that reads the backup in small pieces and posts them
  to the address your router already reaches, instead of the SFTP upload
  that needs a second port open. That is the whole point of it: an
  install behind a reverse proxy, with nothing but HTTPS reachable, can
  now be set up from the wizard rather than by pasting the script out of
  [routeros-setup.md](docs/routeros-setup.md) by hand. The choice is
  kept on the MikroView side (`PUT /api/setup/backup-transport`,
  admin-only, audited), not in your browser, so whoever opens the wizard
  next sees the way this deployment actually works; and the `https`
  script does not wait for `backup.enabled`, because it needs no drop
  box.
- **Proto and Interface are pickers now, over the values this instance
  has actually seen** (#1226). They were the last two filters in the
  stream's strip with no list behind them: you typed `tcp`, or your best
  guess at an interface name, and hoped. MikroView now keeps the list
  itself -- every event records its protocol and its in and out
  interface names, with when each was first and last seen -- and both
  boxes offer what has actually arrived. Nothing is guessed and nothing
  is asked of your network. **Typing still works**: the menus are
  suggestions, not a closed set, so you can still set a filter up before
  the traffic you are waiting for appears. The list survives a restart
  (`seen.storePath`) and travels in `-backup` envelopes. A value is kept
  while it has been seen in the last 90 days, at most 200 per field with
  the one seen longest ago dropped first -- fixed in MikroView, not
  settings. Read via `GET /api/seen-values`.

- **A flag's drawer now has a note box: record why you called it what
  you called it** (#1232). It sits across the bottom of the drawer,
  above the verdict buttons, and grows as you type. Write whatever you
  want about the flag first, then click Expected, Checked or
  Investigate — what you wrote is kept with that verdict, and read back
  in full the next time the same flag returns, under the line that
  already says when you last looked at it. It is never required, you can
  edit it afterwards, and undoing the verdict discards it: the note is
  the reason for a decision, so withdrawing the decision withdraws the
  reason. The audit log records that a verdict carried a note and that a
  note was edited, never the words — the flag is the only place they
  live. `POST /api/flags/{id}/verdict` takes an optional `note`, and
  `PUT /api/flags/{id}/note` edits one.
- **Settings ▸ ingest now tells you when your router's own setup is out
  of date** (#1205). A router still logging without
  `remote-log-format=syslog` — every wizard before 2026-09-12 shipped
  without it, fixed in #1208 — shows up as a sustained run of oversized
  syslog reads. When that pattern comes from a device you've declared,
  Settings ▸ ingest now names the router and points at
  [routeros-setup.md](docs/routeros-setup.md)'s new upgrade note, rather
  than leaving you to work it out from #1203's banner alone.

- **The drop list store and its server-side validation** (#1223, stage 1
  of the design ratified on #461): somewhere to keep operator-authored
  ranges to block (`droplist.storePath`), and the rules on what may
  become one — public IPv4 only, no broader than /24, and never a range
  the pushed router state shows as the router's own. Every add and
  remove is audited. Nothing is served yet: no API, no UI, no RouterOS
  push — that is #1224/#1225.

- **The drop list's admin API and RouterOS feed** (#1224, stage 2):
  `GET`/`POST /api/droplist` and `DELETE /api/droplist/{cidr}` manage
  entries, and `GET /api/droplist.rsc` is the script a router imports to
  actually block them. The router pulls this itself, on its own
  schedule, with its own pull-only key (`POST`/`DELETE
  /api/droplist/key`) — a third bearer-token kind that can read the
  generated feed and nothing else, the same structural, separate-mux
  guarantee the read-only and ingest tokens already carry. The fetched
  script builds the new generation in a staging address list first and
  only swaps it onto the live one in its last two lines, so a `/import`
  that aborts partway through — RouterOS's own documented behaviour on a
  bad line — leaves the live list exactly as it was, never emptied.
  The Settings group and setup card writing this from the UI are the
  next bullet.

- **The drop list's router drift and setup scripts, on the backend**
  (#1225, stage 3's backend half): `GET /api/droplist` now says how many
  of the store's entries each router's last pushed address-list snapshot
  actually holds and when that snapshot was confirmed, whether the
  router's own ranges are known at all, and the four RouterOS commands
  (the scheduled fetch, the drop rule, and their two undo commands)
  rendered for the address a router would reach mikroview on. Minting
  the pull key now also returns the scheduler command with the real key
  already filled in. The Settings group and setup card that render these
  for an operator are the next bullet.

- **The drop list's Settings group and setup card, and a block button in
  the flag drawer** (#1225, the UI half): admins see, add and remove
  drop-list entries with who/when/why, read one honest drift line per
  router, mint or revoke the pull key and copy the setup scripts already
  filled in — Settings ▸ Engine room's new drop list group. `block…` on
  a flag prefills the add form from that flag's source and commits
  nothing until you confirm.

- **A router's stored export can be read and compared, not just
  downloaded** (#895). `GET
  /api/router-backups/{device}/{generation}/text` returns the redacted
  export text and `GET /api/router-backups/{device}/diff?from=&to=`
  returns the line-by-line difference between two generations — read on
  the generation row, next to the existing download, behind the same
  admin gate and vault passphrase. A stored export is now redacted a
  second time on MikroView's own side, independent of RouterOS's own
  `hide-sensitive`, so a secret RouterOS missed does not survive into a
  comparison either. Both reads are audited: reading a configuration on
  screen is reading it.

- **The stream's filter box gains a token bar** (#1246). Focus it and a
  field menu offers the eight bounded filters — device, action, chain,
  proto, interface, port, source, destination — pick one and its own
  values follow, committing into the same filters the named-field strip
  and a row's click-to-filter already write. Free text in the same box
  is still the rule search and never a token.

- **Your data directory now records which schema it is on, and MikroView
  refuses to start on data a newer build wrote** (#1238). The JSON files
  gain what the database has had since #131: one numbered list of
  migrations covering both, and a `schema.json` beside the stores saying
  which of them have run and which build ran them. A missing file means
  schema 0, so every existing install is stamped on its next start and
  nothing else changes — there are no data migrations yet. Start an older
  MikroView on a newer install's data and it now stops before it writes
  anything, naming the version that wrote the data and telling you to
  run that one or later, rather than quietly rewriting every document in
  shapes it does not understand. Migrations land one at a time and are
  stamped as they land, so an upgrade interrupted half-way — power cut,
  `docker kill` — resumes at the first one that did not finish with the
  old documents untouched. `docs/upgrades.md` has the whole contract.

- **Settings ▸ new settings shows the YAML for anything this build
  understands that your config.yaml hasn't set yet, ready to paste**
  (#1218). The first boot after an upgrade logs how many it found;
  opening Settings shows the real block for each one — comment and all,
  styled like `deploy/config.example.yaml` — meant to paste straight
  under your own top-level config, not a second hand-written description
  that could drift from it. The list is worked out once at boot, so it
  keeps showing for as long as something is genuinely missing, and an
  edit to config.yaml is picked up the next time MikroView restarts.

### Changed

- **Detection no longer gives up on a burst** (#1109). Checking used to
  be fed from a 4,096-slot queue, and anything that arrived while it was
  full was stored and shown but never checked -- 500 port scans in one
  burst raised no flags at all (#1107). Checking now reads events
  straight out of the event buffer, in order, keeping a marker of where
  it got to, so a burst is checked late rather than never. The Engine
  Room's ingest group says which it is -- `Checking: caught up`, or how
  far behind and how old the oldest unchecked event is. The one gap left
  is a flood so large that events leave the buffer before checking
  reaches them; that gets its own count, `Outrun`, and a banner telling
  you to raise the memory setting or find what is flooding. `/api/stats`
  reports `engine` as `{behind, behindSeconds, outrun}` in place of
  `droppedFromEvaluation`.
- **A router that only ever pushed is now in the same device list
  everything counts from** (#1170). Before this, a push from an
  undeclared router's ingest token had no effect on that list at all, so
  the Watchlist header could name five routers while the Entities page
  showed one. A syslog source address is now attributed to a router by
  `devices[].sourceIp` first, then by the router's own pushed
  `/ip/address` table if the address belongs to exactly one router's
  table, and an address neither claims is shown as an unattributed
  source instead of being counted as a router.
- **A flag's confidence is now a rating in its drawer, not a number on
  its row** (#1231). Beside the type — `▲ ACTIVITY SPIKE 72`, one column
  away from COUNT's `26×` — the figure read as a count of events. It
  moves under the drawer's sparkline, where there is room to name it:
  the number and its band (low, moderate, high) in the band's colour, a
  meter, and one line saying it measures distance from this subject's
  usual against how much history backs that — the detector's number, not
  a verdict. Unscored detectors still show nothing.

- **The container now runs as uid/gid `1000`, not `65532`** (#1210).
  1000 is the first account created on an ordinary Linux host, so it is
  almost always the operator: a file you mount in — the Postgres DSN,
  `history.keyFile`, a TLS key — is now readable by MikroView as it
  stands, where 65532 was nobody on your host and every mounted file
  needed a `chown` first. Getting that wrong showed up as a bare
  "permission denied" at startup. Ports are unchanged (8080/8081): an
  unprivileged uid still cannot bind below 1024, and `runAsNonRoot`
  checks still pass.

  **Upgrading an existing install needs one command.** A data directory
  or volume written by the old image is owned by 65532, and the new
  container cannot write to it. Stop MikroView, then hand it over:

  ```sh
  # bind mount
  sudo chown -R 1000:1000 /path/on/host/data
  ```

  ```sh
  # named volume
  docker run --rm -v mikroview-data:/data alpine:3.22 chown -R 1000:1000 /data
  ```

  Mounted secret files want the same treatment —
  `sudo chown 1000:1000 postgres-dsn` and so on — unless you already own
  them as uid 1000, in which case there is nothing to do.

- **"Tune logging" is now "Log every rule"** (#1134), and the page has
  been rebuilt around the owner's ruling on three faults in 0.5.1. It
  used to render outside the deck, so it was the one page in the app
  with no navigation on it — it is a deck card now, with the same roll
  rail every other page has. Its input was a raw file-picker beside a
  bare text box; it is one drop zone now — drop a file on it, click it
  to choose one, or paste — which names the file and says how many
  firewall rules are in it. And it now says what it is for before any
  control: *"Drop in your router's export (`/export hide-sensitive`).
  You get it back with logging switched on for every firewall rule that
  is not logging yet, ready to paste into the router. Nothing you paste
  is stored."* The never-stored promise is unchanged and still printed
  under the drop zone. The two `/api/tune-logging` endpoints and the
  tier that may call them are unchanged.

- **A skipped setup step now reads as a choice, not a gap** (#1216). Its
  disc used to be dashed but otherwise uncoloured, so a step you
  deliberately skipped looked the same as one nobody had reached yet.
  Skipped now takes the same solid disc-and-receipt colour as done, kept
  apart only by its dashed border; a step forced past without evidence
  moves to a caution colour instead, since pushing through without
  evidence is not the same as choosing to skip.

- **The columns ▸ picker moved from the filter bar to the whisper, right
  after csv ↓** (#729/#1197). Choosing which optional columns the table
  draws used to live behind the filter bar's own fold-out strip, one
  extra tap away from a control a reader who never opened that fold
  never found at all. Owner ruling: the whisper already commands what
  the table holds and shows -- hold the lines, fold repeats, empty the
  screen, give a copy -- and choosing columns is one more of those, not
  a filter. The desktop trigger and its popover moved there; the filter
  bar keeps its own always-open column list for mobile, and the
  checkbox list itself, `ColumnToggles.svelte`, is shared between the
  two rather than duplicated.

### Fixed

- **Safari no longer stalls while the stream fills** (#1308). Once the
  stream held a few hundred rows, each new line made Safari restyle
  every row below it, and a burst of events could freeze the page for
  a minute where Chrome and Firefox took seconds. A row now keeps its
  stripe when newer lines arrive above it. The alternating pattern is
  unchanged; which row it starts on now depends on arrival order rather
  than always being the top one.
- **"Run setup" on the map's degraded statement can be tapped in
  Safari** (#1307). Safari never registers taps on the highlighted word
  of an SVG line, so the whole line is the control now.
- **Signing out now clears everything the last admin saw** (#1083).
  The API and ingest token list, the account list, the admin-action
  log, the storage panel's backend details, the config diagnostics, the
  setup ledger, a pasted export and the history key all lived on past
  sign-out on the same tab, and were shown to whoever signed in next.
  Sign-out and a 401 bounce now reset each of them, and the page reloads
  so nothing is left in memory at all.
- **Losing the vault index no longer loses the router backups** (#1294).
  Deleting an unreadable `meta.enc` to get the service started came
  back to a vault that adopted new pushes and then, at the next
  restart, removed every file the rebuilt index did not name -- kept
  generations included. The vault now rebuilds its index from the files
  it finds, keeps every recovered generation, and re-keys each one by
  its router's real name from the ingest tokens and the device list.
  Repair demotes a generation missing one of its two files instead of
  deleting the survivor, and the sweep only takes crash temp files and
  malformed names. The error for an index that is present but
  unreadable now says what deleting it costs (the notes, kept-since
  dates and anchor) and what it does not (the backups). Separately, a
  configured backup key that cannot be read is no longer reported as
  "no key": the wizard's step 6 and Settings say the key is unreadable
  and warn against minting a replacement, which would strand every
  backup encrypted under the old one.
- **Settings ▸ Upgrade's dismiss is now a plain close button** (#1218).
  The old "dismiss for this version" button swapped itself for a note
  saying it was dismissed, but never actually hid the list of unset
  settings, so the same list came back every time Settings was reopened
  regardless. What it did save was a versioned dismissal on the server
  (`configDrift.storePath`), tied to the version that was current when
  you clicked it. Owner ruling, verbatim: "Just have a close button.
  It's simple." Closing it now hides the panel for this visit only,
  with nothing saved and no server round trip; it shows again next time
  you open Settings, or after a restart, for as long as something is
  genuinely missing. The versioned dismissal state and its API are gone.

- **The drop list is now persisted by default, so entries survive a
  restart** (#1260; an addendum to #853). It used to be memory-only unless
  `history.keyFile` was configured -- the common case on a default
  install -- so a restart silently emptied every operator-authored
  entry. Worse, the RouterOS feed is a full sync (clear the address
  list, then rebuild it from the store), so the next scheduled fetch
  after that restart pushed an *empty* list and wiped whatever the
  router still had, too. The drop list now persists the same way
  accounts, tokens and recovery keys already do, with no key needed.
  As a second, independent safeguard, `GET /api/droplist.rsc` now
  refuses (503) to serve the feed when the store is both empty and was
  never persisted, rather than handing a router back an empty block
  list. See `docs/decisions/event-retention.md`'s addendum.

- **The setup wizard's step 5 push script and step 6 backup script --
  and both their scheduler entries -- are now safe to paste twice**
  (#1266). This is separate from #1208's fix for step 1's logging
  commands, below. Re-running step 5 or step 6 used to append a second
  `/system script add` and a second `/system scheduler add` alongside
  the one already there, so a router that had already been set up
  ended up with two schedulers of the same name, both firing -- the
  router pushed its tables, or ran its backup, twice as often as
  configured. Both the script add and the scheduler add now update the
  existing entry in place instead of adding a second one. The wizard
  version is now 2, since the rendered block changed. The hand-paste
  alternatives `docs/routeros-setup.md` offers beside those blocks --
  step 4e's `mv-push` and step 7c-ii's `mv-backup-https` -- now carry
  the same guard; they were left bare when the generated blocks were
  fixed, so an operator who set one up by hand and re-pasted it got a
  second script of that name with no way to tell which one the
  scheduler ran. The drop list generates a scheduler entry and a raw
  firewall rule of its own (#1225) and was missed by that fix entirely:
  minting a pull key reprints the same block, so rotating a key and
  pasting it again left two `mikroview-drop` schedulers -- the older
  still fetching every five minutes with the key that had just been
  replaced -- and a second identical raw rule. Both are guarded now, in
  the commands MikroView generates and in the copy of them
  `docs/configuration.md` prints.

- **Fall traffic now matches the rules that actually catch it** (#1196).
  A pushed rule that did not name both interfaces exactly as the log
  line prints them keyed differently from its own traffic, so almost
  every lane read zero and nearly all traffic sat in "not in a pushed
  table" — true of most rules on a real router, which are scoped by
  address list, connection state or port rather than by naming both
  interfaces. A blank interface on the rule side is now read as "any",
  the same as RouterOS itself means it, and a boundary scoped by an
  address list is now labelled as a list rather than the one machine it
  happened to be named after.
- **`-backup`/`-restore` now carry the data directory's schema number**
  (`schema.json`, #1244). It was never on the bundled list, so a restore
  into an empty data directory read as schema 0 — indistinguishable from
  an install that predates #1238 — and the first real file migration
  would have run again on the next start, over data already in the new
  shape. A restore now carries whatever schema its stores were actually
  at; a bundle stamped newer than this build knows is refused the same
  way opening one directly is. A backup taken by a build before #1238
  never had a `schema.json` to carry and still restores as schema 0,
  which is correct for it.
- **The setup wizard no longer switches logging on for your
  established/related accept rule** (#1230). Step 3's bulk tagging used
  to tag every accept rule and then take it back off that one with
  `set [find connection-state=established,related] log=no`. That is an
  exact match on the whole value, and RouterOS 7's own default firewall
  writes the rule as `established,related,untracked`, so the undo
  matched nothing, said nothing, and the router logged every packet of
  every open connection — measured on a live instance as ~15 events/sec
  becoming ~1500. The wizard now excludes any rule whose
  `connection-state` mentions established or related instead of enabling
  and undoing, verified against a CHR running 7.23.3. **If you already
  ran step 3 against a RouterOS 7 default firewall your router is still
  flooding — excluding the rule does not switch it back off.** Step 3
  now ends with two lines that do, so re-running it repairs the router:
  `/ip firewall filter set [find where !dynamic and action=accept and connection-state~"established"] log=no log-prefix=""`
  and the same line for `related`. They are safe to run on a router that
  was never bitten. **Log every rule**
  marks such a rule "logs every packet, not every connection" and leaves
  it unticked even when it crosses a dark boundary, where the default
  selection used to tick it for you.
- **The docs now say who has to own a mounted file, for every file you
  mount** (#1212). That note existed only for the Postgres DSN file, so
  mounting `history.keyFile`, your own TLS certificate and key, or a
  GeoIP database and hitting `permission denied` left you with nothing
  to go on. `docs/configuration.md` has one section that states the rule
  and the `chown`, ["Files you mount into the
  container"](docs/configuration.md#files-you-mount-into-the-container),
  and each of those settings links to it; `deploy/config.example.yaml`
  and `deploy/docker-compose.yml` carry the short version beside the
  settings themselves.
- **Changing the vault passphrase is now one atomic step** (#1222).
  There was no dedicated call for it, so changing meant removing the old
  passphrase and setting a new one — two API calls, and a process that
  died between them left the vault with no passphrase at all. `PUT
  /api/router-backups/passphrase` re-wraps the existing key pair under
  the new passphrase in a single write; no stored backup is touched, so
  nothing can be interrupted half-way.
- **The setup wizard's logging commands are now safe to paste twice**
  (#1208). Re-running step 1 used to append a second copy of the logging
  action and rule every time — a real router ended up with three
  identical rules, tripling its firewall event volume. The block now
  adds the action if it's missing and updates it in place if it's
  already there, and only adds the rule when it isn't already present.
- **The oversized-run banner now names the likely cause, instead of
  blaming a "non-RouterOS sender"** (#1203). It used to print a count of
  discarded continuation reads as if each were a lost message. It now
  counts over-long runs honestly, and when the sender is a router you've
  declared, says so and points at the fix — the far commoner cause than
  a stray non-RouterOS sender.
- **A setup step MikroView watched happen now survives a restart**
  (#1221). A step whose only evidence lived in memory — syslog
  connecting, a table being pushed — used to read back as "waiting"
  after a restart mid-setup, even though it had genuinely happened. The
  wizard now keeps a dated, past-tense record of what it witnessed
  ("syslog connected from 192.0.2.4 — seen on 13 Sep at 10:27"), separate
  from an operator's own skip or force marks, so a restart no longer
  undoes progress.
- **Step 6's backup block says why there's no script yet, instead of
  showing empty boxes** (#1217). It used to render blank input boxes and
  Copy buttons whenever a token, a device name, backups being enabled,
  or a mounted retention key was missing. It now names which of those is
  missing and drops the prose promising a script until one actually
  exists.
- **The wizard asks which address the router can reach MikroView on,
  instead of assuming it's your browser's** (#1213). Every RouterOS
  command used to fill in `window.location.host` — the address your own
  browser happened to be using — which is wrong behind a reverse proxy,
  on a multi-homed host, or wherever ports are mapped, and could
  silently send logs nowhere. It's now a field in the wizard's header
  that every command reads from, defaulting to a real address on this
  instance when one can be detected.
- **A 401 now always carries `WWW-Authenticate`, so RouterOS can read
  it** (#1118). RouterOS's own `/tool fetch` — the client behind the
  drop-list pull and the ingest routes — refused to parse any 401 that
  omitted the header ("ERROR parsing http: 401 should contain
  www-authenticate header"), per RFC 9110 §15.5.2, and reported that
  parse failure instead of the actual refusal. Every 401 MikroView sends
  now carries `WWW-Authenticate: Bearer realm="mikroview"`, including
  session-gated routes.

## [0.5.1] - 2026-09-11

### Added

- **Router-backup custody, a second way in.** A router that cannot open
  the SFTP drop box's port can now push its backup over the ordinary
  HTTPS ingest channel instead — the router reads its own backup and
  export in small pieces with `/tool fetch` and posts them one at a
  time, no SFTP needed. See [routeros-setup.md](docs/routeros-setup.md)
  step 7c-ii.
- **An optional passphrase lock on the vault.** An admin can set a
  passphrase mikroview itself does not keep; with one set, stored
  backups are re-encrypted to a generated key pair so mikroview cannot
  read them until an admin types the passphrase again. Unlocking lasts
  for the session that did it and expires on its own after fifteen
  minutes idle. This release is API-only — the settings screen to work
  it from follows in #1115.
- **Low-space mode.** When the vault's disk runs low, it stops adding
  generations and starts replacing the oldest with each new arrival
  instead — never refusing a backup — while always keeping the last
  generation that landed before space ran low, so a router always has
  both a last-known-good copy and its latest (#1125).
- **Release surfaces kept from drifting again** (#1113): a checklist and
  an automated check run on every merge toward `preview`/`main`,
  catching a stale changelog heading, dead issue links, and screenshots
  that predate the code they show; README, the public site and the
  screenshots themselves were refreshed to match what 0.5.0 actually
  shipped, and the site's "Issues" link now goes somewhere real.

### Fixed

- The vault passphrase's set/remove/unlock paths could race a backup
  arriving, or race each other, and permanently strand a file nobody
  could reopen; they are now mutually exclusive and a backup that lands
  mid-change is held back until it finishes (#1119).
- The vault's private key could keep living in memory in a few cases the
  feature promises it doesn't — signing everyone out, deleting the admin
  account, and a status check that was unintentionally keeping an idle
  unlock alive. All now drop the key the same way locking or signing out
  does (#1120).
- A slow disk on one router's backup could stall every other router's
  push mid-transfer, an abandoned transfer could sit in memory until
  another router happened to push, and a declared transfer size was
  fully allocated before any of it had arrived. The write now happens
  outside the lock, idle transfers are swept on their own timer, and
  memory grows only as pieces actually arrive (#1121).
- A storage fault on mikroview's own side during an HTTPS backup push
  was being reported to the router as the router's own mistake, and a
  completed push was logged with no size or kind. mikroview's own faults
  now get a plain retry-later message and their own audit entry; a
  completed push logs what actually arrived (#1122).
- A backup and its export pushed over HTTPS shared the same
  120-per-15-minute allowance as a router's ordinary pushes, so anything
  larger than about 3.8MB could never fully arrive. The allowance is now
  spent once per whole transfer rather than once per piece (#1123).
- A backup whose file failed to write (a full disk, for instance) still
  got an entry in the vault's index, so it counted toward the ten kept
  per router, could push a real one out, and gave a "not found" on
  download. The index is now updated only once the file is safely on
  disk; this affected the SFTP path in 0.5.0 too (#1125).

### Security

- **Two 0.5.0 audit fixes completed.** Re-checking the 0.5.0 security
  fixes on the released code found two of the three incomplete. The
  root-side quiet-host script now caps a hold at one hour from when the
  host itself applied it, instead of from a time written in the hold
  file; re-copy `deploy/quiet-host/quiet-host-apply.sh` to
  `/usr/local/sbin/` on the runner host after upgrading. The setup
  commands endpoint also refuses a `$` in the token field, which
  RouterOS would expand inside the rendered script.

## [0.5.0] - 2026-09-10

The ratified concepts, built. Ten capability milestones since 0.4.0:
the unified evaluation engine's detector authoring and tuning (M4), the
topography with logging coverage (M5), the city (M6), RouterOS fidelity
(M7), deployment and data custody (M8), the ratified surfaces including
the fall as the landing page (M9), demo and gate reliability (M10),
round-30 fidelity (M11), device identity and network lifecycle (M12) and
detector authoring II with the conditions editor (M13). The entries
below are the operator-visible changes, grouped as usual.

### Added

- **"What is this thing?" now has an answer built from evidence you
  already have** (#410, data only -- the card's own design comes later).
  `GET /api/hosts/{ip}/dossier` assembles one address's traffic
  fingerprint (who it reaches, who reaches it, the ports with their
  known names, and whether it talks on a timer or in bursts), its MAC
  with the vendor behind it, the names it goes by and which layer
  supplied each, lease-versus-fixed from what your routers pushed, first
  and last seen, the firewall rules its traffic matched, and a suggested
  identity that always carries its evidence and a confidence in words.
  The suggestion comes from a small readable table -- MQTT plus a clock
  check plus a couple of fixed endpoints reads IoT-ish, SMB with RDP
  reads Windows-ish -- and no row may claim more than its ceiling. What
  is not known is said, block by block: an address is only called
  *fixed* when a router actually pushed a DHCP table that omits it, and
  a router that never pushed one leaves the question open rather than
  guessing. The card may print an `nmap` command or a browser URL for
  **you** to run; mikroview never connects to a host on your network.
- **MAC vendor lookups, from IEEE's own registry** (#410, `oui.*`, on by
  default). The first three octets of a hardware address name the
  organisation IEEE assigned them to, which is usually the most useful
  thing you can learn about a host you do not recognise. mikroview
  fetches the MA-L registry itself, daily and conditionally, and caches
  it under the data directory -- no vendor data ships in the image, and
  none is redistributed: IEEE publishes the file for direct download but
  grants no redistribution, so your instance fetches its own copy. Until
  the first fetch lands, vendor answers say "no vendor data yet" rather
  than guessing, and a registry over a month old is labelled stale
  rather than quietly trusted. Three answers are deliberately not vendor
  names: a locally-administered address (no vendor exists -- it is a VM,
  a container or a randomised MAC), a block IEEE sub-delegated, and an
  assignee who paid to be listed privately.
- **A host that stops talking is no longer forgotten** (#1016, data
  model only). The map used to work out its hosts from the last few
  thousand events in the browser, so a host that went silent scrolled
  out of that buffer and simply vanished, with nothing left to say it
  had ever been there. A new server-side **host presence register**
  (`internal/hosts`, `hosts.storePath`) keeps the record instead: every
  event arriving on an internal interface from a private address
  registers that host, with when it was first and last seen and how many
  events it accounts for. What counts as a host is exactly what the map
  already drew -- the same rule, ported rather than reinvented, so the
  two halves cannot disagree. A quiet host can be marked **intended**
  (quiet on purpose, with a reason that stays said and survives the host
  reappearing, the same promise a coverage-gap declaration makes) or
  **dismissed** (taken off the map, and cleared automatically the next
  time that host appears in the feed -- a host that is back is not
  dismissed). Nothing is probed to find any of this out: the register
  records what arrived, never anything elicited. Read it with `GET
  /api/hosts` (any signed-in user) and write it with `PUT`/`DELETE
  /api/hosts/{key}/mark` (user tier, audit-logged as `hosts.mark` /
  `hosts.unmark`). Bounded at 10,000 hosts, evicting the least recently
  seen entry that carries no mark, because a source address is
  attacker-forgeable and an unbounded list keyed by it would be a way to
  grow mikroview's memory from outside; persistence is optional and
  written behind the ingest path, never on it. **The map does not draw
  any of this yet** -- the greying-out is a separate, in-flight design
  round; this release adds the data and the API it will read.
- **RouterOS config backups pushed over SFTP, kept encrypted and
  restorable** (#394). The setup wizard's new sixth step prints a
  script that saves the router's own binary backup (unencrypted --
  it is the restore copy, and mikroview never holds a second password
  to open an encrypted one) and a plain-text export (no secrets, safe
  to read later), and pushes both nightly to a small SFTP drop box
  mikroview runs (`backup.enabled`, off by default, port `:47022`).
  The drop box is write-only and per-device: a login can add a pair
  but never list, read, delete or overwrite anything, and a header
  check refuses anything that isn't actually a RouterOS backup. Every
  pair is encrypted under the same retention key #853's state store
  uses -- no key, no backups -- with 10 generations kept per router,
  oldest dropped first, and every download by an admin writing an
  audit-log entry (a download is the router's whole configuration,
  credentials included). Settings gains a `router backups` group
  beside `disk`, admin-only, with a ten-slot strip per router and the
  newest pair's download links; a router that misses its usual push
  (the interval is learned from its own arrivals, never from the
  scheduler line printed) shows an amber receipt and an `is it gone?`
  link that opens the wizard's sixth step in a lost-router shape, for
  restoring a replacement. `-backup`/`-restore` carry the vault along
  with everything else. **RouterOS never verifies the drop box's host
  key** (measured on 7.23.3) -- run the push only over a network path
  you trust; see `SECURITY.md`.
- **The same key that encrypts the on-disk event history now also
  covers most of what else mikroview writes to disk** (#853,
  `docs/decisions/event-retention.md`'s amendment and addendum): the
  JSON-file state store (flags, entities, the MAC registry, rule usage,
  detector settings -- every document `internal/persist`'s file backend
  writes, other than the three named below) and the warm-restart
  snapshots (#795) are sealed under `history.keyFile` with the same
  AES-256-GCM/HKDF scheme the event history already uses. **No key, no
  storage**: with none configured, every one of these stores is
  memory-only and is lost on every restart -- there is no unencrypted
  mode to fall back to, matching the event history's own rule.
  `history.enabled` still only switches the event *log* on top of this
  same key; the state store and snapshots follow the key alone.

  **Accounts, API tokens and recovery-key digests are exempt** (rule 6,
  decided the same day): all three hold only one-way hashes, so they
  keep persisting to a plain JSON file with no key configured, exactly
  as every earlier mikroview release -- `docker compose up` alone is
  still enough to keep your admin login across a restart. With a key,
  they are encrypted like everything else. Every other store is a
  severe change from earlier releases, where none of it needed a key at
  all: with no `history.keyFile` mounted, mikroview now forgets flags,
  entities and the rest of the list above across a restart, not just
  the optional ones.

  `-backup`/`-restore` still work with a key mounted: the backup
  envelope stays plain, readable JSON either way, and `-restore` writes
  each store back encrypted when a key is configured for the deployment
  it is restoring into. Postgres is unaffected -- see the ADR amendment
  for why encrypting there was not judged to add real value over the
  database's own at-rest custody and required TLS.

  Settings' persistence row now has a third state, `memory only`,
  alongside `file` and `postgres` -- reported for flags, entities and
  the rest; accounts, tokens and recovery keys persist regardless.

- **Renovate now proposes dependency updates as merge requests on
  GitLab, replacing Dependabot** (#945).
- An on-demand CHR exercise, CHR watch or Renovate run (web UI or API
  with the job's variable) no longer also runs the full lint, test and
  security set, as a schedule already did not (#951).
- GitHub's `branch-policy.yml` is gone: it guarded pull requests on
  GitHub, which takes none now; `policy:promotion-hop` on GitLab does
  that job (#935).

- **The on-disk event history is now a setting you change while
  mikroview is running, not one you restart for** (#910, design round
  42 under `docs/design/concepts/round-42/`). Settings gains a `disk`
  group directly under `memory`, the same two things one storey down:
  a bar of the days actually held on disk (`27 days · since 7 Aug ·
  812 MiB — filling`, `— full` when the cap is what decides), a track
  for the days allowed with a dashed mark where the byte cap runs out
  at today's rate, the cap as a figure that opens a field in place,
  and `turn off` as a link. Every change that would delete something
  is a proposal until a link that names the deletion is taken --
  `delete 13 days · keep all 27` -- and turning on asks nothing, since
  it deletes nothing. With no key mounted there is no control at all,
  only two statements and a link to the guide. Below a mebibyte,
  sizes now read in KiB, so a first day of a few kilobytes is not
  `0 MiB`.

  Underneath: `history.enabled`,
  `history.days` and `history.maxBytes` move to the same runtime
  settings store `store.maxMemory` already uses: the config file gives
  the figure a fresh instance comes up on, and whatever is set from
  inside the app wins on every restart after that. `history.keyFile`
  and `history.dir` stay in the config file and are not editable from a
  browser -- one names a mounted secret, the other a filesystem path.

  Two admin-only, audit-logged endpoints (`settings.history`):
  `GET /api/settings/history` reports whether a key is mounted, the two
  caps, and the window **actually held** on disk -- days, oldest,
  newest, bytes -- separately from the setting, plus whether the byte
  cap rather than the day count is what last dropped a day.
  `PUT /api/settings/history` applies a change and answers with the
  same shape. Turning it on takes what the event buffer already holds
  as well as every event after, so the history does not start empty;
  turning it off deletes every retained file before the response is
  written. Lowering either cap drops the surplus days at once rather
  than at the next flush. With no key mounted the feature cannot run at
  all, so the switch reads off and a request to turn it on is refused
  with a sentence saying to mount one.

- **Events can be kept on disk, encrypted, so a replay reaches further
  back than memory does** (#856,
  `docs/decisions/event-retention.md`). Off unless you mount a key and
  turn it on: memory-only stays the default and a first-class choice,
  not a setup step you forgot. With a key, one compressed file per day
  is written under the data directory, sealed with AES-256-GCM using a
  key derived per file and bound to its day -- so copying the data
  directory, or restoring a backup of it, yields nothing readable, and
  a file renamed to another day stops opening. There is no unencrypted
  mode: without a key nothing is written at all.

  Two caps, applied together: `history.days` (30) and
  `history.maxBytes` (1 GiB), oldest day dropped first when either is
  hit. Turning it off deletes what was retained -- off means the events
  are gone. `-migrate-data` carries the history to the new directory;
  the key stays where you mounted it, and neither the key nor the
  history goes into a `-backup`.

  Replays now read disk then memory, and the receipt states the window
  actually held rather than the setting. Settings are in
  `docs/configuration.md`; the key file lives outside the data
  directory. Turning it on from inside the app came later, in #910 --
  see the entry above.

- **A weekly job exercises new RouterOS releases against a real CHR,
  and opens a merge request when they still parse** (#894, follow-on
  from #436). `scripts/routeroscommands` prints the setup wizard's
  starting commands (CA trust, syslog, rule tagging) straight from
  `internal/routeros` -- the same functions `POST /api/setup/commands`
  renders from -- so this and the wizard can never quietly disagree.
  A new GitLab CI job (`.gitlab-ci.yml`, `chr-exercise` stage, inert
  until the owner creates its schedule) boots MikroTik's newest stable
  CHR release under software-emulated QEMU (no `/dev/kvm` needed) and
  runs those commands against it: red names the refused command; green
  appends a `scripts/routerosappendrow`-generated row to
  `internal/routeros/dialects.go`'s table (`verifiedBy: "exercised on
  CHR <version>, <date>"`) with the console transcript, and opens a
  GitLab merge request into `dev` -- never auto-merged, and never a
  claim that the release notes were read: `ReviewedVersion`
  (`internal/routeros/versions.go`) is left untouched, which leaves
  `TestReviewedVersionMatchesNewest` deliberately red until a human
  reads the release notes and bumps it in the same merge request. See
  `docs/routeros-chr-exercise.md`.
- **A restart no longer throws away what mikroview has learned** (#795,
  Go half). Every five minutes, and once more at shutdown, mikroview
  writes a small snapshot of its derived state and reads the newest
  usable one back on the next boot: the hourline's per-minute counters
  and running totals, each detector's rolling 60-minute windows and
  per-source day bookkeeping, and every device's first seen, last seen
  and event count. Before this, a redeploy blanked the metrics register,
  reset every detector to its full warm-up, and quietly replaced months
  of "first seen" dates with today's.
  New settings, all on by default and all documented in
  `docs/configuration.md`: `snapshot.interval` (5m, 30s minimum),
  `snapshot.keep` (6 generations) and `snapshot.dir`
  (`snapshots/` beside the data directory), with `MIKROVIEW_SNAPSHOT_INTERVAL`,
  `MIKROVIEW_SNAPSHOT_KEEP` and `MIKROVIEW_SNAPSHOT_DIR` overrides. A
  cadence under the minimum or a retention under one generation is
  clamped with a named warning (CFG-0070, CFG-0071) rather than
  refused, and a snapshot directory that cannot be created or written
  costs one startup log line and no snapshots -- never a refusal to
  boot.
  **Events are still never written to disk.** A snapshot holds counts,
  minute stamps, rule and log-prefix labels, device ids/names with their
  first and last seen, and per-source window counts keyed by address. It
  holds no event lines, no payloads and none of the rule/NAT/DHCP tables
  routers push; SECURITY.md says so beside the "no persistence for
  events" promise. (Encrypted under `history.keyFile` since #853, below --
  at the time this landed the files were not yet encrypted.) Snapshots
  stay files even on a Postgres deployment: they are derived, disposable
  counters, not custody data, and losing the whole directory costs one
  cold start.
  `GET /api/stats` gained `liveSince` (when this process started
  observing) and, after a warm restart only, `restoredTo` (when the
  snapshot it loaded was taken) -- absent rather than null on a cold
  start.
- **Tune logging** (#435): a new "Tune logging" page turns a dark
  connection -- one with no rule logging what crosses it -- into a
  watched one. Upload the router's `/export hide-sensitive`; once
  mikroview has observed the device for 24 hours, the page lists every
  filter rule that crosses an operator-chosen dark boundary, ticked by
  default, each shown with how often it has fired and how many bytes
  since observation began -- RouterOS's own per-rule packet/byte
  counters, now carried on the push -- as the cost of turning its
  logging on. Reached from the wizard's finish screen and from a dark
  pair on the topography's coverage lens. Rendering gets back the
  annotated export (download first, copy second) or the equivalent
  `/ip firewall filter set` commands, with a `beforeunload` guard until
  either is used. The change is mechanically checked before it is ever
  returned -- parse the config before and after, strip logging
  attributes, compare -- so it can only ever be logging, never anything
  else; a check failure answers 500 rather than shipping an edit nobody
  asked for. The uploaded export itself is never logged, persisted, or
  stored anywhere: it lives in memory for the one request and is gone
  once the page is left.
- **RouterOS commands are now version-aware, server-rendered, and keyed
  by dialect rather than by a single reviewed marker** (#436, Go half).
  `internal/routeros` gained a dialect table (`Rows`): a row is a version
  range, the dialect it renders, an honest `verifiedBy` ("exercised on
  CHR 7.23.3" vs. "release notes read 2026-08-29"), and any per-version
  note -- today one dialect ("a") across three rows, with 7.24.0 split
  out for its `find`-lookup bug. `ReviewedVersion` is now checked against
  the table's own newest row rather than carried only in prose.
  The six RouterOS command templates (CA trust, syslog, rule tagging,
  push script, schedule) moved out of the frontend into
  `internal/routeros/commands.go`, byte-identical to what they replace,
  behind a new `POST /api/setup/commands` (same access tier as
  `GET /api/setup/status`): it renders the table's bounds, what an
  operator-picked version resolves to, every router whose version is
  known and its standing, and the five command blocks themselves.
  `GET /api/devices` gains `routerosStanding` (`below-minimum` /
  `reviewed` / `ahead-of-review`, omitted when unknown) beside
  `routerosVersion`. The wizard's push script already appends
  `?ros=$[/system/resource get version]` to its `/ca.crt` fetch; mikroview
  now reads that (validated, capped, and used for nothing else) as a
  fallback version hint for the fetching address, so a router's version is
  known from the wizard's first step rather than only after its first
  push -- a real push always overrides the hint.
  `scripts/routeros-freshness.sh` now reports a stable release with no
  covering row, rather than only comparing against a marker.
- **The setup wizard names a multi-homed router's source-address
  split** (#442). A router holds an address on every network it routes,
  and its logs arrive stamped with whichever one faces mikroview --
  often not the one declared as `sourceIp`. The declared router then
  sits silent while the real stream auto-discovers under another
  address, and a token minted for the declared identity enriches
  nothing: pushes return 200 and the popups still say no data. Step 2
  (Send logs) now reads this as partial -- "Connected — but from
  10.0.20.1, an address you haven't declared, while 192.168.88.1, which
  you declared in config.yaml, has sent nothing" -- states that
  mikroview cannot tell whether the two are one router, and prints the
  fix with the operator's values: keep the declared address by setting
  `src-address` on the router's logging action (recommended, because the
  token and its pushed tables follow the declared identity), or change
  `sourceIp` and reissue the token. Two genuinely different routers is
  not an error; the notice clears itself when the declared one sends its
  first log. The router cards on Entities and the viewer's Fleet carry a
  one-line echo pointing at step 2. `GET /api/devices` gains
  `multihomedCandidates` on a configured device that has received nothing
  while undeclared devices stream -- every arriving address, never a
  pick. Detection itself shipped in #499.
- **The watchers station now lists what it has been told to expect**
  (#640, part C). An **Expected** verdict teaches mikroview that a
  certain amount of a certain thing, from a certain host, is normal
  here. Until now nothing in the interface said what it had learned, so
  a flag that stopped appearing was indistinguishable from a detector
  that had quietly stopped working. A new section under the detector
  bench (**Settings ▸ detection ▸ tune…**) lists every expectation:
  detector, host, the size recorded when it was made ("up to 30", or
  "any size" for a detector that declares no size), how many firings it
  has absorbed since, and when it was made. **Forget** on a row removes
  it and that pair raises again from its next firing. The absorbed count
  is the point of the list -- an expectation that has absorbed nothing
  for months is visibly not earning its place. Two new endpoints back
  it: `GET /api/flags/expectations` (any signed-in user, the same tier
  as `GET /api/flags` -- an expectation is the reason a flag you would
  otherwise see is absent) and `DELETE /api/flags/expectations/{id}`
  (user tier and audit-logged, matching the verdict that records one:
  the operator who can call a flag expected can take it back). A viewer
  reads the ledger and gets no Forget button. Nothing removed here;
  part B (above) retired the admin-only exclusions API this replaces.
- **A detector's candidate numbers can be tried before they are saved**
  (#786). Changing a threshold was a guess with no shown workings: the
  new value went live, and whether it was right showed up later as flags
  that did or did not arrive. A **Try** button now sits at the foot of an
  expanded detector row, beside Save. Pressing it replays the numbers as
  typed over the traffic mikroview still holds -- the detector's own
  logic, with the candidate window and threshold substituted for its
  stored ones -- and puts the answer in one slot under the fields. Either
  a receipt: *"Would have fired 3 times in the last 4h 12m"*, with the
  hosts that would have been flagged listed beneath it. Or a decline:
  *"Can't replay: needs a 6h window, only 4h 12m held"*, in the same
  slot, in grey rather than red, because a corpus shorter than the
  detector's own window is an honest limit of the traffic held rather
  than an error, and reporting "it would have fired zero times" instead
  would be a claim nothing established. Where the server says its read
  was cut short, the count reads "at least"; where the listed sample is
  bounded, the hosts read "at least these". Try writes nothing -- the
  detector the engine is evaluating is untouched, whether the receipt is
  encouraging or not -- and it never blocks Save. New `replayDefinition`
  wrapper over `POST /api/definitions/{id}/replay`, which existed
  server-side but had no caller anywhere in the client. One known limit,
  recorded rather than hidden: a candidate carries only the window and
  the threshold, which is the closed set the engine's replay accepts -- a
  detector's other tuning fields are saved as normal but are not part of
  what Try asks.
- **Try now says what the detector counts as it stands, beside the
  candidate's count** (#786). *"Would have fired 3 times in the last 4h
  12m — currently: 41"*: without the second number the first one settles
  nothing, since a count only means something against the count it would
  replace. It is measured, not looked up: `POST
  /api/definitions/{id}/replay` runs the same replay a second time with
  the detector's live params over the same traffic and returns it as
  `current`, because nothing already counted asks the same question (the
  flag time series counts newly-raised episodes over the last sixty
  minutes, and a flag's own count is re-fires within one episode). Where
  the live window is longer than the traffic held, the slot says so in
  the same grey the decline uses rather than showing a number nothing
  established. No new counter and no new storage; a Try with nothing
  changed carries no comparison, because its count is the current one
  already.
- **A live memory control for the event buffer, not just a config-file
  setting** (#796). Settings' memory group now carries a slider under
  the hours bar: dragging it only proposes a figure, and nothing changes
  until you press apply. Applying it -- from the UI, or directly via the
  new `PUT /api/settings/store` (admin-only, audit-logged as
  `settings.store_max_memory`) -- stores the figure and resizes the
  running ring immediately: growing it keeps everything already held,
  shrinking it drops the oldest events first. An out-of-range figure is
  refused with a 400 rather than clamped. Once set, the stored figure
  wins over `store.maxMemory` in `config.yaml` on every future restart
  too -- mikroview says so in the startup log, and deleting the new
  `store.settingsStorePath` document (`/var/lib/mikroview/settings.json`
  by default) is how you go back to the file's figure. The allowed range
  is worked out per host at startup: 32MiB at the low end, and at the
  high end whatever's left of the smaller of the cgroup memory limit or
  the machine's RAM once a quarter of it (or 256MiB, whichever's larger)
  is reserved as headroom and the same 1.47x ring-to-resident overhead
  CFG-0012 already quotes is priced in -- so the slider never offers a
  figure the host would be OOM-killed for taking, and never reports a
  deliberately large `config.yaml` budget as out of range. `GET
  /api/stats` gains a `memory` object (`maxMemory`, `min`, `max`,
  `hostTotal`, `bytesPerEvent`, `resident`, `stored`) so any reader sees
  the same numbers the UI does, and the setting is now included in
  `-backup`/`-restore` alongside every other store. A viewer sees the
  bar and the figure; only an admin is offered the drag.
- **A detector's thresholds and windows can be edited in the app**
  (#787). Until now the only thing the watchers station could change was
  a detector's *scope* -- which hosts, ports or rules it watches -- and
  even that was typed as comma-separated text. A detector whose
  threshold or window was wrong for a particular network could not be
  corrected anywhere in the interface. A row on the bench now expands
  downward in place (one open at a time; no side drawer) into its
  editing panel: typed tuning fields built from `GET
  /api/definitions/schema`, so every field's type, bounds, unit and
  description come from the server's own declaration rather than a
  second copy of every detector's knobs written in the frontend. A
  duration is edited as a plain second count and written back as the Go
  duration string the server validates. Each scope axis is now a set of
  removable chips with an add box that suggests what the app already
  knows -- hosts from Entities, rule labels from the router-pushed
  filter tables -- and the ports box takes a range (`8000-8010`) as well
  as a single port, refusing anything that is not a port with a reason
  instead of dropping it. The allow/deny/no-restriction select stays,
  and source classification stays a select because it holds one value,
  not a list. **Reset to stock** puts a detector's params back to
  exactly what it shipped with, leaving its scope alone (the server's
  reset is a params operation, and a button that also cleared an
  operator's host exclusions would be doing something nobody pressed it
  for). A viewer sees every row and every fact and no control at all --
  hidden, never disabled, the same grammar the run/pause tick already
  used. New `fetchDefinitionSchema` and `getDefinition` wrappers;
  `resetDefinition` and `cloneDefinition` have callers for the first
  time. **Clone** copies a detector you wrote -- its match conditions,
  its aggregation and its tuning -- into a second detector that appears
  paused, already expanded, with its name selected to be typed over, so
  authoring a variant is one press and a rename (#810). It is offered
  only on those rows: a shipped detector's logic is Go compiled into
  this binary and keyed by its own id, so a copy of it would list, look
  configurable and evaluate nothing -- the server refuses, and the
  button is not there to press. Overriding a shipped detector's params
  is the operation that exists for it; starting a custom detector *from*
  one needs a conditions editor and is filed as #829.
- **A demo seeder that exercises the whole interface, not just syslog**
  (#687). Every UI review this project has run was hampered by a demo
  that only ever sent syslog: one lane on the fall, no pushed rule/NAT/
  address tables, every stream row on the unnamed-host fallback,
  nothing named on Entities, an empty watchlist, a flat metrics
  hourline -- all read as UI defects when they were data gaps.
  `scripts/seed-demo.py` is a seeder against a running instance, in the
  repo rather than rebuilt from memory in `/tmp` each session: it pushes
  filter/NAT/address tables (with log prefixes, and two rules per
  router that are pushed but never fire) over `POST /api/ingest/
  routeros`, names hosts/rules/ports, creates four watchlist entries
  (two healthy, one paused, one with a genuinely broken ring --
  `internal/engine/coverage.go`'s `out-of-scope`), a user- and a
  viewer-tier account alongside the admin, and drives three admin
  mutations (a cleared flag with a note, an entity rename, a definition
  edit) so the audit log has rows. Its own `feed` subcommand replaces
  the ad hoc `/tmp` traffic generator with one that gives every host in
  its small, consistent estate a single stable MAC for the run --
  the earlier per-line-random-MAC version read as thousands of
  first-ever devices (measured: 4,025 `new_device` episodes from about
  8,000 events), which is what was making the docket, not the traffic,
  laggy. A fourth router is declared and never touched, so Entities'
  "quiet is a fact, not a fault" card is real. Country-flag data needs
  an operator-supplied MaxMind GeoLite2 database (`geoip.dbPath`) that
  this demo instance does not have configured; the seeder picks real,
  geolocatable public addresses so that flag is real the moment one is.
- **The scene bar built to its ratified round-29 design, the stream's
  retired toolbar folded into it, and the filter row rebuilt as one
  quiet row** (#683). Every scene's bar now reads MIKROVIEW · page ·
  strap · LIVE·rate (bare `LIVE` on the stream, whose whisper line
  already carries the rate) · `⚑ N` (docket) · the mockup's own
  eye-glyph watch marker, `N ○M` (watchlist) · account, ported field-
  for-field from `docs/design/concepts/round-29/the-whole.html` rather
  than approximated -- including on the fall, which hand-rolls its own
  bar rather than sharing `SceneBar.svelte`. The retired `[0d 0h 3m
  55s]` uptime counter and the per-router chips (`border (RB5009)` etc)
  are off every bar; round 29 draws neither. The previously-bare pink
  flag count (no `⚑`, no title, hidden at zero) now carries the
  ratified glyph, an accurate title, and shows even at zero
  ("no open flags", ok-coloured) -- the mockup's own "clear all" demo
  state, not invented. The stream's active filter now also shows on the
  bar as one bordered box (`action:drop boundary:iot→lan ⌫`), matching
  `.controls .search` exactly rather than as separate chip pills.
  `lib/watchlist.svelte.ts` gained `heldCount` (the same "enabled and
  not ring-broken" predicate `Watchlist.svelte`'s own `class:watching`
  already used) so the bar's count can never disagree with the page's.

  The filter row (`FilterBar.svelte`) is one quiet row on desktop --
  device · action · chain · proto · source ⇄ destination (scope,
  address and country) · port · interface · rule -- as dim micro-labels
  over hairline underlines, no boxes, no placeholder prose, a single
  `×` to clear and `▸` to fold back, fitting one line well inside
  1600px. `Presets` and `Export to CSV` are off the row: round 29 draws
  neither, so they are not homed here -- `FilterPresetsMenu.svelte` and
  `lib/export.ts` are untouched and still work, just unmounted.

  Two ratified pieces are not built, on the owner's explicit
  instruction not to invent a home for anything round 29 does not
  draw: the stream bar's own SPAN control (`15 m · 1 h · 24 h · 14 d`,
  the same pattern as the fall's), since the app has no existing
  time-window concept matching those four buckets; and the retired
  toolbar's other controls (`17/s`, `2% of buffer used`, `No limit ▾`,
  Autoscroll, Pause, Group, Clear) -- round 29's own `#s5` bar markup
  does not draw any of them, only the filter summary and (unbuilt) SPAN
  control, so building them onto the bar would have been inventing a
  home for them. All are recorded on the issue as gaps, each with what
  it does today and the nearest ratified thing, for the owner to work
  through one by one.

- **The docket's watchlist tab built to its ratified round-29 design**
  (#676). A table -- watch · boundary · window · state · last event --
  sits above the existing add/edit/invert/observe/promote workflow
  (now headed "Manage entries"), reading the same entries rather than
  replacing them. Rows open as drawers, matching the flags tab's own
  grammar: a plain-English story with a standalone headline, the
  entry's verbatim last matching line (from the persisted match log's
  own event, not composed), a detail panel, and pause/resume-watch plus
  open-in-stream actions. Pausing reuses the definition's existing
  `enabled` flag through the generic definition PUT (`setWatchlistEnabled`)
  -- no new route. Two ratified pieces are not built: a per-entry
  time-of-day "window" (every row honestly reads "always," since no
  entry carries a schedule) and the seven-night strip ("five kept
  nights · two empty"), which would need a new persisted nightly
  history and a schedule to call "night" against -- a data-model
  decision left to the issue, not invented here. "Mend — widen window"
  is withheld for the same reason: there is no window to widen.

- **Entities, built to round 29's ratified scene** (#675). Router cards
  lead the page -- one per pushing device, its live/quiet state, RouterOS
  version, rule/zone counts, and either its current push rate or a plain
  "quiet is a fact, not a fault" -- followed by a dashed invite card for
  the next router, carrying the standing promise (mikroview only ever
  receives, never connects out) behind a disclosure of the real RouterOS
  lines to paste. Below that, one table of every named and
  discovered-but-unnamed host -- lane, address, mac (elided; `private`
  when none is known), first seen, last seen, and the docket's own marks
  (new talker, watched, flagged, ring broken) -- renamed inline by
  clicking the name (Enter saves, Esc cancels). Replaces #647's page
  wholesale: the old add-entity form and the separate discovered-rules/
  -ports sections are gone, since the ratified scene has exactly one
  table and no other CRUD surface. mac/first-seen/last-seen had no
  existing source, so `device.MACRegistry` gained `NoteIP` (pairing a
  MAC with the IP it last answered to) and a new read route,
  `GET /api/devices/macs`; `GET /api/devices` gained each device's
  reported RouterOS version. Lane reuses the topography's own
  boundary-derived zones unchanged.
- **Settings' three previously-unbuilt rows** (#677). Detection gains a
  tunable port-scan window (`20 ports / 60 s`, editable next to "flag
  types ... tune..."), reading and writing the port_scan definition's
  own `threshold`/`window` params through the exact PUT
  `/api/definitions/{id}` the watcher bench already uses -- no second
  store. Memory gains a persistence row stating live truth on both
  halves: the ratified copy read `JSON store · 14 d`, but no event
  store with a day-based retention exists (`internal/persist`'s own
  package doc calls the live event stream the one deliberate
  in-memory-only exception) -- `internal/persist` *is* real, though,
  and backs flags/definitions/watchlist entries/entities/tokens, so the
  row instead states which backend is actually live (file, with its
  directory, or Postgres) via a new admin-gated `GET /api/persistence`
  (admin-tier for the same reason `GET /api/config/problems` already
  is -- a filesystem path is infrastructure detail), alongside the fact
  that the event buffer above it stays memory-only regardless. Account
  gains a sessions row -- "this device, signed in 4 d · sign out
  everywhere" -- backed by a new self-serve `POST /api/auth/logout-all`
  (`SessionStore.RevokeAllForUser` against the caller's own account,
  then a fresh session so the calling tab stays signed in, the same
  revoke-then-recreate shape `POST /api/auth/password` already uses),
  and `GET /api/auth/session` now threads the session's own `IssuedAt`
  through as `signedInSince`. The device name in the ratified copy
  ("alex-desktop") was mockup placeholder text -- `auth.Session` tracks
  no device/user-agent -- so the row says "this device" rather than
  inventing one.
- **The docket's flag drawer explains itself: a headline, a story, the
  episode's shape, a note on clear** (#678). Round 29's drawer gains the
  plain-English headline and prose story the mockup ratified -- "One
  source, twenty doors.", "A camera asking for a mail server." --
  generated per flag type from the evidence the flag already carries
  (`lib/flagNarrative.ts`), and the episode's shape -- still arriving,
  stopped, or intermittent, e.g. "first 13:46 · last 13:52 · still
  arriving" or "every ~2 m since 13:28" -- derived purely from the
  flag's own timestamps (`lib/episodeShape.ts`). Clear now opens an
  inline note field before clearing; the note travels to
  `POST /api/flags/{id}/clear` and lands on the same admin-mutation
  audit entry the clear itself already writes (#679's ruling that a
  clear's note belongs in the existing log, not a second one). The
  where value in a flag's collapsed row now opens the topography at the
  host it resolves to, rather than the live stream -- "watch this
  pathway"/"watch this source" is deliberately not part of this change;
  it depends on the watchlist tab #676 is still building.
- **Entities gets a tab strip back -- hosts, rules and ports** (#681).
  Naming a rule or a port in context turned out to have nowhere to
  happen: a rule the router has pushed but that has never fired has no
  row anywhere to click. The owner ruled naming-in-context out and asked
  for a tab strip over the one table instead, reusing the docket's own
  three-tab vocabulary rather than new furniture. hosts is the ratified
  table exactly as #675 built it, and stays the default. rules lists
  every rule in a router's pushed filter-rule table -- name, chain,
  action, last fired -- whether or not it has ever fired; a never-fired
  rule reads as "has not fired," never as a blank. That join needed a
  rule's log-prefix decoded into the slug an event from it would carry
  (`ruleLabelFromLogPrefix`, `lib/routerLookup.svelte.ts`, the inverse of
  the router-lookup popup's own `prefixMatchesLabel`), since `GET
  /api/rules` only ever holds a rule once it has fired. ports lists every
  port seen in traffic plus any already named. Inline rename is one path
  across all three tabs, same store, same `EntityType`, same
  Enter-saves/Esc-cancels/blur-saves behaviour #675 built.
- **Per-hour top talker and top port, answered by the ring itself**
  (#644). `Store.HourTops` computes each axis minute's winning source
  and destination port from the events the ring actually holds, under
  one RLock, walking backward and stopping at the hour's edge. A minute
  is answered only while the buffer still holds every event it received
  in that window -- once eviction reaches in, the minute reads as an
  honest em dash, never a count of the survivors, and ties break on the
  lower label so map order can't flap the answer. Served by its own
  route, `GET /api/stats/tops`, fetched only by the Metrics page while
  open rather than folded into the `/api/stats` poll every open tab
  makes every five seconds. The metrics table gains the two columns as
  plain, unsortable headers, with their hour-total footer cells staying
  em dashes.
- **The whisper commands the live stream, and the filter box folds to a
  thin bar** (#644). The whisper is a quiet full-width strip above the
  live table -- rate curve, drop share, top talker, top port -- that
  commands the stream: clicking the curve seeks it, turning off
  autoscroll and moving the stat line to the clicked minute, and a
  fence toggle plus two clicks dims every row outside the picked range,
  as a display lens rather than a second filter state beside
  FilterBar's own. On desktop, the filter box now defaults folded
  behind a "Filters ▸" trigger and slides out into one quiet row --
  device, action, chain, proto, source/destination, port, interface,
  rule -- with dim micro-labels over hairline underlines, a × to clear
  and a fold back; it still writes only `appState.filters`, the same
  grammar typing does.
- **The drum: Metrics' seismograph is one mirrored stroke per minute**
  (#644). The seismograph is rewritten from per-action horizon lanes
  into the drum -- one mirrored stroke per minute, clickable paper to
  select a minute -- where the outer half of each stroke is every event
  that minute and the inner half its refused share, both on one shared
  scale so a quiet minute's refused sliver can never draw taller than
  its own total. Per-action detail lives on in the register and the
  table, and the cursor's `aria-valuetext` still reads every action's
  figure.
- **The drum drops its leftover per-flag-type panel** (#644). The
  round-13 rewrite replaced the seismograph's per-action lanes with the
  mirrored stroke but left a FLAG EPISODES row per detector type
  underneath, inherited unchanged from the pre-drum `#488` build --
  something no round-13 through round-29 mockup of the seismograph ever
  drew. Removed; flag detail still reads from the register's flag
  columns, the table's flag-episodes column, and the cursor's own "N
  flag episodes" fact. The drum's left margin, which existed only to
  hold that panel's labels, now matches its right margin.
- **The topography map grows a floor, two health dials, an aggregate bar
  per card, and node information cards** (#648). An altitude slider at
  the foot of the map steps between clients, services, zones and survey.
  Two health dials sit top-right for flags and watchers, and clicking
  either one takes you straight to the docket. Each card also carries
  one aggregate bar, clicking through to the watchlist or to a
  pre-filtered view of flags depending on which card it belongs to. And
  a node's information card now opens the same way wherever that node
  appears on the map, rather than only from one place.
- **Every column on the docket now sorts and filters, across all three
  tabs** (#649). Flags, watchlist and audit log all gained the same
  behaviour: click a column to sort by it, click again to reverse, and a
  quiet filter sits under the heading. Flags and watchlist are card
  grids rather than tables, so there the same sorting and filtering
  appears as a toolbar over the same columns instead of column heads
  themselves. Filtering the flags list also renders it flat rather than
  grouped by campaign, so a match is never left hidden inside a
  collapsed group it happens to belong to.
- **A brand-new instance now has a first-run journey, choreographed door
  to wizard** (#646). Where an empty instance used to greet you with the
  ordinary sign-in form, it now opens on a door that offers Enter instead
  of a login box. From there the journey walks you through creating the
  first admin account, an attach step that shows the two commands the
  router needs, a held beat while that connection comes alive, and then
  a choice: skip the tour and go straight to the wizard, or take a
  card-by-card tour of the deck first. Most of what it walks through
  already existed as its own surface -- the journey is what strings them
  together into one continuous first hour, rather than adding a page of
  its own. Either path leads to the same place, the setup wizard, which
  now finishes by taking you to the fall, its landing page, instead of
  leaving you somewhere else.
- **Flags carry an operator's verdict** (#638). Every flag now offers
  Expected, Noise and Real, and the old Clear demotes to a secondary
  affordance beside them. Expected means legitimate traffic; Noise means
  real traffic caught by too sensitive a threshold. Both clear the flag
  on one press, with about five seconds to undo before anything is sent
  -- and a verdict still inside that window is committed rather than
  silently dropped if you navigate away, so the interface never claims a
  judgement it did not record. Real does not clear, because a confirmed
  concern is not something you have finished with. A judged flag shows
  its verdict, who judged it and when, and is never presented as an open
  question again; a flag that later re-fires as a genuinely new episode
  starts unjudged rather than carrying the old badge forward. Noise
  verdicts are recorded against the detector that raised the flag so
  that receipted threshold suggestions (#640) can later reason from
  them -- nothing tunes itself yet.
- **The fall is the landing page** (#616). A band per boundary --
  interface pair by default, named from the pushed rule's own
  src-address-list where a router provides one (e.g. "lan"), ordered
  input-chain/WAN-facing first, observed next, dark last. Since nothing
  yet names a full network-group taxonomy (LAN/SRV/GUEST/IOT) or a WAN
  interface, that ordering and naming stay evidence-based rather than
  invented -- see the #616 PR for the deviation from the ratified
  "group-pair + direction" design. Above a NOW line, a live spectrum
  strip positions a peak per carrier by port; below it, time pours
  downward as a thin dashed carrier per (boundary, port) -- brightness
  for accepted rate, red only for drops, violet for nat -- capped at the
  8 most recently active carriers per band with a "+n quieter"
  affordance, bucketed by span so a real cadence stays visible rather
  than one mark per event. A dark (unlogged) boundary is drawn hatched
  and says so in words, never colour alone; clicking a boundary or a
  carrier opens Stream filtered to it. Retires the interim landing from
  #544 -- Stream keeps its own row, second in the Live group.
  Reduced-motion turns off the NOW-line pulse.
- **A deployment's data can be moved between a bind mount and a named
  volume**, in both directions (#537). `mikroview -migrate-data
  <destination>` copies the whole data directory, verifies it by
  re-hashing what landed, and leaves the source untouched -- so a failed
  migration costs nothing but the copy. It carries the three things
  `-backup` deliberately leaves out (the TLS store, the recovery pepper
  and the Postgres adoption marker), because a backup travels to another
  host and a migration does not.

- **Custom detection definitions can now be created** (#502). An
  operator authors match conditions plus an aggregation -- key mode,
  counting mode, threshold and window -- and a detail sentence, and
  the detector evaluates on the ingest path and raises flags like any
  shipped one. Each definition's own view says whether the dispatch
  index can narrow it to the events it might match, or whether it is
  evaluated against every event instead. `POST /api/definitions`'s
  refusal of `intent=detection` is gone, since it is no longer true.
- **The learning shelf says when the record is still thin** (#640). A
  freshly-deployed mikroview flags plenty before it has learned what is
  normal, and until now nothing said why. While fewer than five
  expectations have been recorded, the shelf now reads *"Flags will be
  noisy until mikroview has learned what is normal here — N
  expectation(s) recorded so far. Judge each flag and the inbox
  settles."* — viewer-readable, since an expectation is not owner-only
  information.

### Changed

- `CONTRIBUTING.md` now says where to report things: GitHub issues are
  the public intake again, with the work tracked on GitLab (#953). Its
  branching, CI and Dependabot passages, all describing the GitHub-first
  setup that #935 replaced, are gone (#954); `AGENTS.md` carries the
  current delivery model.
- **Every CI job names its runner lane** (#949). `default: tags: [big]`
  puts builds, tests and security scans on the 8-CPU / 18 GB
  `gitlab-runners-01` runner, two at a time; the policy check, frontend
  lint, GitHub mirror push and CHR watch override it with `tags: [light]`
  and run on the 2-CPU / 2 GB `light` runner, three at a time. Once the
  big runner stops taking untagged jobs (ai/agent-infra#3) a job with no
  lane will not run at all, which is the point: nothing lands on the big
  lane by accident.
- **Development moved to a self-hosted GitLab; GitHub is now its mirror**
  (#935). Merge requests, CI and the `dev -> preview -> main` promotions
  happen on GitLab, and `dev`, `preview` and `main` are pushed to GitHub
  after each merge with a repository-only deploy key. GitHub keeps
  CodeQL, the container registry and signing, Pages and releases.
  Issues moved to GitLab as well: the tracker was imported with every
  issue and merge request number preserved, GitHub's copies are closed
  and kept as history, and GitLab closes an issue from the merge
  request itself, so the closing workflow and the job that replaced it
  (`close-issues-on-dev.yml`, then `sync:close-github-issues`) are both
  gone. GitHub's `ci.yml` keeps only the two jobs that need Docker on
  the runner (container smoke test, Postgres integration); everything
  else it ran now runs on GitLab, including three checks GitLab had
  been missing (frontend build with the bundle budget, notices and
  doc-link checks; the fuzz regression gate; npm audit) and a
  govulncheck run that actually fails on a finding -- the JSON-only run
  never could. Dependabot no longer opens
  pull requests (`.github/dependabot.yml` and the dependency-review
  workflow are removed); its alerts stay on as notifications, and GitHub
  pull requests into the three mirrored branches are refused by the
  `branch policy` check with a pointer to GitLab.
- **The CHR exercise's report and watch moved to GitLab with it** (#943).
  `scripts/chr-report.sh` now pushes the `chr-reports` branch to this
  GitLab project instead of the GitHub mirror, whose token is gone; a new
  daily-scheduled `chr-watch:run` job (`scripts/chr-watch/run.js`, decision
  logic unchanged) reads it and opens, comments on or closes a GitLab
  tracking issue labelled `chr-watch`, replacing the GitHub workflow of
  the same name.
- **GitHub's `ci.yml` is gone; its last two jobs run on GitLab** (#942).
  `test:postgres` is the Postgres integration test on the same
  `postgres:18-alpine` image, with the TLS certificate generated by the
  service itself instead of a derived image. `test:container` is the
  container smoke test -- the production image built and run read-only
  with every capability dropped -- talking to the runner's own rootless
  Docker daemon over a socket the owner binds into jobs; the health
  check runs from a throwaway container sharing the app's network
  namespace, since nothing is published on the runner host.
- **"Never flag this again" now records how much is normal, and comes
  back when a host outgrows it** (#640, part A: store and engine). It
  used to silence a detector on a host outright, forever, whatever the
  host did next. It now records the size of the firing you judged
  normal -- the measure that detector compares against its threshold,
  such as the number of distinct ports for a port scan -- and absorbs
  later firings up to one and a half times that size. Past that the
  flag returns, carrying both numbers, so it can say what was expected
  and what was actually seen rather than repeating a count you already
  looked at. Saying it is expected again raises the recorded size to
  the new firing; the size only ever goes up.

- Scheduled pipelines (the weekly CHR exercise, the daily CHR watch) now
  run only the job they were created for, not the full lint, test and
  security set as well (#947).

  Every shipped detector now states what its size is, or states that it
  has none. Detectors with no size -- device silence, known bad IP,
  unexpected mail sender, stale rule, and the two that judge a rate
  against a moving baseline (global spike, rule spike) -- keep the old
  meaning exactly: silencing one of those ignores that host on that
  detector outright. Silences recorded before this release have no size
  and keep that same meaning; nothing needs migrating.

- **Every flag now ends with a judgement: expected, checked,
  investigate or resolved** (#640, part B: API and the verdict row). The
  flags tab offers **expected · checked · investigate** on a fresh flag,
  and **expected · resolved** once something is being investigated. All
  four are available to any signed-in user, not just an admin, through
  `POST /api/flags/{id}/verdict`.

  - **expected** is what records an expectation now (see part A's entry
    below): normal for this host, at the size you just looked at.
  - **checked** means "looked suspicious, checked, fine this time". It
    clears the flag and suppresses nothing, but it is remembered: if
    the same detector fires on the same host again, the flag comes back
    saying *you checked this on 2 Sept and found it fine*.
  - **investigate** leaves the flag open while you work on it.
  - **resolved** means dealt with, normally by a firewall change. It
    clears the flag and deliberately does not suppress anything: a line
    only reaches mikroview if the firewall let it get that far, so a
    correct fix makes the lines stop. If the same circumstances recur
    the flag returns, reading *resolved on 2 Sept -- it's back*, because
    the fix was not what was intended. Wanting to keep logging those
    drops is an expected verdict at that rate, not a resolved one.

  A flag that returns past an expectation says so on its own row --
  "expected up to 30, saw 120", the two real numbers -- and saying
  expected again raises the recorded size. Undo still sits beside the
  stamp for as long as the flag carries the verdict, and undoing an
  expected verdict now withdraws the expectation it recorded rather than
  leaving a suppression standing behind a re-opened flag.

  Verdicts and their undo are audit-logged, carrying the verdict as the
  entry's detail. The exclude-forever action they replace was admin-only
  and logged; these are user-tier, so the record of who decided a pair
  stops being flagged matters more, not less.

  The expectations themselves are not listed anywhere in the interface
  yet -- one made by mistake can only be withdrawn by undoing the
  verdict while the row is still in front of you. The ledger that lists
  them, with absorbed counts, and lets you prune them is the remaining
  part of #640.

- **A verdict now writes to the watchlist as well as to the flag**
  (#641). Recognising traffic as legitimate and recording it as expected
  used to be two separate errands, so the second rarely happened.

  - **expected** records the destinations the flag actually saw -- each
    with the port it was reached on -- as permitted on the device's own
    inverted watchlist entry. If the device has no entry, one is created
    **observing**: it lists where the device goes and fires nothing, so
    an automatic step never arms a fence. No form and no extra click,
    because it is reversible -- undoing the verdict, or changing it to
    something else, takes the permissions back and removes an entry that
    existed only to hold them. Only what that verdict added is removed;
    anything permitted separately stays.
  - **resolved** offers instead of acting. The line it leaves behind
    reads *resolved — undo · watch for this*. Taking the offer opens the
    watchlist's own entry form, prefilled with the host (by MAC where
    the evidence carries one, otherwise by address) and the pairs the
    flag saw, and states where those values came from: which firing
    window, how many of how many pairs, and whether the watch is MAC- or
    IP-bound. Saving *or* discarding puts you back in the flags inbox,
    so declining costs nothing. The flag stays resolved either way.

  Why offer a watcher at all: after a block, the first packet that gets
  through matters more than the detector's threshold being crossed
  again. The detector brings a resolved flag back only when the host
  re-crosses its threshold; a watch fires on the first line that
  reappears.

  **outbound_anomaly and internal_recon now record the port alongside
  each destination**, which is what makes their evidence precise enough
  to permit or watch. Nothing is inferred by crossing a host list
  against a port list -- that would allow combinations the device never
  made -- so a flag from a detector that records no pairs permits
  nothing, and offers no watcher.
- **Metrics: the hourline reads every series, and the ledger sits above
  the table's minutes** (#803, design rounds 36-37). The line under the
  scene bar used to answer the minute under the cursor with a ratio that
  named two series and hid the rest ("9 refused of 61 events"); it now
  reads the whole minute in one line -- a figure per series, refused in
  the refused ink, and the flag-episode count followed by the type names
  behind it. That was already the hourline's job, so the register's
  cross-section aside is gone rather than duplicating it beside the
  paper, and the "Pick a minute on the register to read it across every
  series" instruction it printed when empty went with it.

  On the table view the ledger -- top rules, top talkers, by device, by
  protocol, the hour by action, episodes by flag type -- moves from a
  narrow column down the left side to a full-width band across the head
  of the view, ruled off from the minutes below it, with the table
  taking the whole width instead of what a 320px sidebar left it. Its
  six columns are bars without boxes: the bordered cards around each one
  are gone, since a box inside a ruled band draws the same border twice.

- **The docket's flags tab is the ratified round-29 table, not a card
  grid** (#688). One row per open flag -- flag · where · evidence ·
  count · age -- each wearing its flag type's own family ink as a left
  stripe and mark, and each opening as a drawer directly beneath itself
  rather than expanding a card. The drawer holds the plain-English
  headline and story, the episode's shape drawn as a tick strip, the
  matched log lines, and the two ratified actions: open in stream, and
  clear with a note. Every column still sorts by its head and filters
  from the quiet dashed row beneath it, and `where` still opens the
  topography at its sensible level. Two earlier passes put ratified
  language inside the old card instead of building the row-and-drawer
  structure the record draws; this ports the record's own markup and CSS,
  so the flags and watchlist tabs now read as one surface.

  Things the round-29 scene draws no home for have been taken off this
  tab rather than squeezed into it, and are recorded on #688 to be
  placed one at a time: the Expected/Noise/Real verdict row and its
  undo, per-flag confidence, the Exclusions tab (and the "permanently
  clear" action that fed it), campaign grouping of flags sharing a
  source, the 1/2/3-column density picker, the "Recently cleared" list,
  the "Active flags by type" summary, the per-flag abuse check, the
  reputation panel and the ports/hosts/NAT evidence rows. None of the
  code, API or stores behind them changed -- only what this tab shows.

- **The live table now shows the ratified nine columns, and NAT stopped
  being one of them** (#644). Stream's table is rebuilt around time
  (with milliseconds), action, source name, source address, destination
  name, destination address, proto, port and rule -- a name now carries
  the identity and its address sits dim and right-aligned beside it, and
  an unnamed external address shows bare, with its country code standing
  in for a name it doesn't have. NAT is no longer a column of its own; a
  NAT'd row carries an action badge instead. Rows have gone quiet too --
  no more full-row colour washes, a subtle band instead -- and the
  per-cell information buttons are gone, with that same detail now
  living in the row's own detail sheet, opened from the time cell and
  reachable by keyboard. The filter bar folds away behind a quiet
  trigger too, rather than sitting permanently open.
- **Entities and Settings join the deck, and Fleet's routers move in with
  them** (#647). The card deck now runs to seven: Entities and Settings
  take the two final places, and Fleet's routers table folds into
  Entities rather than staying a page of its own -- Fleet stops being
  where you go for them. The account menu, now that each of those has a
  home of its own, slims down to theme, Run setup, Sign out, and About
  and licence.
- **The fall's port spectra are stroke-only waves now, not filled
  triangles** (#650). Each carrier's live-spectrum peak used to draw as
  a small filled triangle; it now draws as a single stroked wave, with
  no fill and no baseline, so the spectrum strip reads as a line rather
  than a row of solid tents.

### Removed

- **The map's Policy lens is gone, from both the flat map and the city**
  (#1016). Nobody asked for it: it redrew the same pushed rule table the
  Coverage lens already reads, as one line per rule, and in the city it
  faded every road so it could light each gate with a rule number. Both
  map surfaces now carry two base lenses, Traffic and Coverage, and the
  city draws its roads and gates the same way in each. Nothing is lost
  that the rest of the app does not already say: the pushed rules
  themselves are unchanged, and Coverage still paints every
  boundary-direction by what it logs. A reader who had Policy selected
  gets Traffic, silently -- the choice was never saved between visits.

- **An account with no `role` in the accounts file no longer defaults to
  `user`** (#873). The default existed for accounts persisted before
  roles existed (#653); every account mikroview writes has carried a role
  since. A roleless account can now only be hand-edited in, so it is
  loaded as-is and fails closed -- denied by every role gate, admin and
  user alike. Give the account a role in the file, or set one as an
  admin.

- **The rule-usage store no longer reads the bare-array
  `rule-usage.json` it wrote before `recordingSince` existed** (#873).
  Only the current object shape is read; an array-shaped document is now
  an unparseable document, which is a hard startup error by design
  (#378), so an instance still holding one refuses to start until that
  stale `rule-usage.json` is deleted.

- **A stored definition whose `kind` or `intent` this binary does not
  recognize is now a hard startup failure** (#873), naming the offending
  definition and its unrecognized value. It was previously preserved
  unevaluated rather than dropped -- the case a downgrade, or a shipped
  definition since retired, could produce. Pre-1.0 with no user base,
  downgrade is not a supported operation: delete the named definition
  (its data stays on disk until you do), or restore the binary that
  wrote it.

- **`watchlist.storePath` and `flags.detectorSettingsStorePath` are
  gone, with the boot-time migration that read them** (config keys,
  `MIKROVIEW_WATCHLIST_STORE_PATH` and
  `MIKROVIEW_FLAGS_DETECTOR_SETTINGS_STORE_PATH`). Both documents were
  migration sources only: the stores that owned them
  (`internal/watchlist.Store`, `internal/detect.SettingsStore`) were
  deleted in #405/#407, and nothing has written either since. Watchlist
  entries and detector toggles both live in the definitions store
  (`engine.definitionsStorePath`), which is what `-backup` carries. The
  server no longer opens the two documents at boot, so a read failure on
  either can no longer stop it starting. Remove the keys from
  `config.yaml`; unknown keys are ignored, and the files themselves can
  be deleted once a deployment has upgraded past #407. Upgrading
  straight from a pre-#407 release skips the one-time entry adoption:
  upgrade through a release that still had it, or re-create the entries.

- **The Noise verdict, the plain Clear control, "never flag this again"
  and the exclusions API are gone** (#640), wholesale, with no aliases
  and no stub endpoints. Each is replaced by a verdict, above:

  - **Noise** existed only to feed a threshold-suggestion generator the
    owner dropped: raising a detector's threshold hides real events for
    every host in order to quiet one. Gone from the UI, the API and the
    store; `POST /api/flags/{id}/verdict` now rejects `"noise"` as an
    unrecognised verdict rather than accepting it as anything.
  - **The plain Clear** (`POST /api/flags/{id}/clear`, and the drawer's
    "clear with a note") dismissed a flag without recording what you
    concluded. **checked** is that action with the conclusion kept.
    "Clear all" is unchanged -- it still clears every active flag in one
    request, records nothing, and suppresses nothing.
  - **"Clear and never flag this again"**
    (`POST /api/flags/{id}/clear-permanent`) silenced a (detector,
    target) pair outright, forever. **expected** does the same job
    bounded by the size of the firing you judged, so a host that grows
    past it comes back.
  - **The admin exclusions API** (`GET /api/flags/exclusions`,
    `DELETE /api/flags/exclusions/{id}`) and the Exclusions tab that
    read it are removed. Their replacement -- a ledger of expectations
    with their sizes and absorbed counts -- is the remaining part of
    #640; until it lands there is no screen or endpoint that lists
    recorded expectations.

  Expectations recorded before this release are untouched, and an
  operator's stored data needs no migration. Anything scripted against
  the four removed endpoints will now get a 404 or a 400 rather than a
  quiet no-op.
- **`Definition.Suppressions` is gone** (#640). The per-definition
  suppression list was modelled on the definition envelope in #401 and
  never given matching semantics -- nothing ever consulted it before an
  emission. #640 settles on one suppression mechanism, so the field is
  removed rather than left as a second, silent one: from the definition
  envelope, from `GET /api/definitions`' response, from
  `PUT /api/definitions/{id}`'s accepted fields (a request that sends
  `suppressions` now has that field ignored), and from the frontend
  types. Any value stored in an existing definitions document is simply
  not read back.

- **The `system` and `light` themes are gone** (#708), wholesale. Round
  30 -- the ratified design -- is dark throughout, and dark stops being
  a preference and becomes what the stylesheet simply is. The light/dark
  auto mode picker is removed from the theme menu; the `mikroview-theme`
  storage key, the `ThemePref` type, `cycle()` and the `system` fallback
  in `lib/theme.svelte.ts` are removed outright along with the file
  itself; and every light-mode CSS variable override and the
  `prefers-color-scheme` media query are removed from `app.css`. No
  alias maps `system` or `light` onto dark, and no stored preference is
  read even to migrate it -- a browser with an old `mikroview-theme`
  value in local storage now simply has an unread key. The colourway
  picker (Signal/Pulse/Nebula/Frequency/Mono) is unaffected.

### Security

- **Pre-release audit hardening.** The router-backup drop box rejects
  out-of-range SFTP write offsets and recovers per connection; the
  root-side quiet-host script caps a hold at one hour whatever the hold
  file says; `POST /api/setup/commands` validates its fields and quotes
  every value it templates into a RouterOS string. The audit's coverage
  is in `docs/reviews/2026-09-10-v0.5.0.md`.

### Fixed

- **A `Flush` satisfied by a save already in flight no longer leaves the
  write-behind writer armed to skip the next debounce window.** The next
  unrelated write went to disk at once instead of waiting
  `persistMinInterval`; in CI it showed up as `TestPersistenceRateLimited`
  counting three saves where two were expected, only on a loaded runner.
  The sustained-failure back-off tests in `rules` and `device` now bound
  attempts by the windows that actually elapsed, as `flags`' copy already
  did (#941).

- **`docs/configuration.md`'s API reference table had drifted from the
  authorization matrix** (#847). Several rows still said `admin-only`
  for routes #653's "watchers" bench ruling had widened to user tier
  months earlier (`/api/entities`, `/api/naming/provenance`,
  `/api/coverage/declarations/{key}`, `/api/suggestions*`), one said the
  opposite -- `GET /api/tokens` was narrowed back to admin-only by #657
  after the table was last updated -- and nine registered routes had no
  row at all. The table now states the tier `internal/api/authz_matrix_test.go`
  actually pins for every route in it.
- **The engine room's event-buffer row lost its live count** (#842).
  #823's memory slider replaced "8,412 of 201,000 events · ~9 h window"
  with "120 MiB · ~201 000 events · ~9 h at today's rate" -- the
  configured ceiling and a reckoning from it, with no number anywhere in
  the row that the server actually publishes as traffic arrives.
  `bufferRow()` now takes the live held count and prints it ahead of the
  ceiling ("120 MiB · 8 412 of ~201 000 events · ~9 h at today's rate"),
  and the engine room passes the buffer's current occupancy in.
- **Pages could scroll far past their own content into empty space**
  (#689). Metrics' own sr-only screen-reader region is `position:
  absolute` with no offset of its own, and none of the deck's wrappers
  established a positioning context, so the browser fell back to the
  region's CSS "static position" -- computed from the full, unclipped
  flow height of everything before it, ignoring every
  overflow:hidden/auto ancestor on the way. With nothing positioned
  between it and `<html>`, that became real document coordinates:
  scrolling far enough down left nothing on screen but the deck's fixed
  roll rail, on any scene sharing a card with Metrics (it is a snap
  neighbour of Topography and Stream as well as itself). Deck.svelte's
  `.card` is now `position: relative`, closing the gap for every scene
  that sits inside it rather than papering over Metrics' own case.
- **The stream's table had the ratified nine columns but not the
  ratified measure** (#685). #644 built the columns; this is the rest of
  round 29's stream scene, which the branch that built them never
  touched. Source, destination and rule were three equal flexible
  columns sharing leftover width evenly regardless of what each held --
  on a wide viewport that gave source roughly a third of the table for
  a short IP, while proto/port/rule were pushed toward (and sometimes
  past) the right edge. Rule is now the only flexible column; the rest
  hold fixed widths sized to what they actually carry (worked out by
  hand against the mockup's own rows, since `the-whole.html`'s table
  sets no widths at all and relies on plain browser auto-layout).
  Action badges shrink to the mockup's own small-flat numbers (`10px`
  font, `0 6px` padding, `0.06em` tracking, was `12.5px`/`3px 8px`/
  `0.03em`) -- the colors already matched. The thin vertical strokes
  floating over the header turned out to be the column resize handles:
  their tick mark had an explicit height with no `align-items` to
  center it, so it pinned to the top of the header instead of centering
  in it. Persisted column widths from before this change are
  discarded (`mikroview-column-widths-v4` → `-v5`) since three of the
  nine columns changed from flexible to fixed. A row on a flagged
  pathway carried a ⚑ mark in the time cell where the ratified table
  draws a full-row wash instead (`tr.hl`, `var(--alarm)` at 5%) --
  built as drawn, glyph removed. The name/address pairing and the row
  banding were already built to spec and are untouched.
- **The topography's furniture, landed against its ratified round-29
  scene** (#682). #648 built the dials, the lens selector, the zone
  cards, the edge labels, the altitude control and the ascend link; on
  screen none of it read as designed. The health dials sat on top of a
  top-right Traffic/Policy/Coverage tab strip that round 29 never
  draws there -- the strip is now the scene's own bottom-left bar,
  merged with the same typography the map's other chrome wears, and
  the dials sit alone, inset clear of the deck's roll rail. The
  watcher dial's ring wore a "◉" text glyph for its legend; it now
  draws the scene's own eye (a path and a pupil, ported from the
  mockup's dial markup). Zone cards' coverage badges (`LOGGED BOTH
  WAYS`, `DARK TOWARD WAN`) rendered in flat grey, one crammed
  sentence; they now carry the ratified three-way colour -- green
  logged, red dark, dim otherwise -- as two lines, badge over detail,
  with the aggregate bar moved below the card's own edge (as round 29
  draws it) so the second line never collides with it. Edge labels sat
  directly across the lines they annotated; they now sit off to the
  side, with a backdrop-matched halo for the cases still crossing
  something. The altitude control was a bare browser range input; it
  now wears a custom thin track and diamond thumb with its two
  extremes named ("clients" ... "survey", the middle stops staying
  tick-only). The ascend link floated as a bordered pill over the
  whole card; it now sits inside the map's own flow, top-left of the
  stage, as plain text. The boundary-derived note that used to float
  half off the map's bottom-left corner is now a bounded, backed pill
  stacked above the relocated lens bar, in the scene's own chrome
  rather than over the drawing. Degrading honestly when the `/ip`
  address table hasn't been pushed (#687) was already correct and
  stays untouched -- these fixes change how the furniture reads, not
  what it invents when data is missing.
- **The deck mounted a card's scene a card early and tore it down a
  card late, worst on the docket** (#690). `Deck.svelte` used to mount
  any card within one index of the active one, always -- so sitting on
  Stream paid a full mount of the docket's unvirtualised Flags list,
  and sitting on Entities or Settings paid its teardown, neither ever
  seen. A card's scene now mounts once it's the one actually visited,
  plus whichever neighbour the deck is physically rolling it into or
  out of view (tracked by a low-threshold `IntersectionObserver` with a
  lookahead margin, `lib/deckMount.ts`), so the roll still shows real
  content mid-transit without paying for a neighbour nobody scrolled
  toward. Measured against the live demo: the stream roll dropped from
  ~11 s to under 1 s, the docket's own roll from ~50 s to under 2 s,
  Entities from ~20 s to under 1 s, and Settings from ~14 s to under
  0.5 s.
- **Finishing the setup wizard could land you on a dead view** (#646).
  Its exit still pointed at the stream-as-landing-page arrangement that
  #616 retired once the fall took over as the real landing page, so
  every wizard exit -- not only the new journey's -- closed onto a view
  that no longer served that role. It now closes onto the fall instead,
  on every path into the wizard.
- **Watchlist matching against a real router could silently see nothing**
  (#614). Against a real RouterOS device, several firewall lines logged
  close together in a burst -- an input line and the forward/NAT line
  for the same packet, for instance -- arrived on the TCP syslog
  connection glued together with no delimiter, and got stored as one
  garbled event whose fields came from whichever embedded line the
  parser happened to read last. A watchlist entry scoped to a real
  port or device could go through an entire burst without ever
  recording a match, with nothing in the interface to explain why.
  Recommending `remote-log-format=syslog` in the RouterOS setup steps
  gives every message its own header, which the TCP listener now uses
  to split a burst into its individual messages eagerly rather than
  waiting on a quiet gap that a fast enough burst never has. A sender
  left on the previous default format has no header to split on and
  keeps the old behaviour.
- **A second `make live-check-remote` run could force-push over the
  first's branch and delete the tree it was still standing in** (#809).
  `scripts/gate-remote.sh` used one fixed branch (`gate-run`) and one
  fixed work tree (`~/gate-work`) on the host, with nothing to stop two
  runs overlapping -- the second run's push, reclaim and `rm -rf` landed
  on top of the first mid-run, and the tell was the bare repo's
  `gate-run` ref pointing at someone else's commit. The script now takes
  an atomic `mkdir ~/gate-lock` on the host right before it pushes,
  writing who holds it (host, user, ref, sha, pid, start time) to
  `~/gate-lock/owner`; a second run that cannot take the lock prints the
  owner and refuses rather than racing it. A lock older than 15 minutes
  with no `mv-gate-run` container running is treated as abandoned and
  taken over, printing what was found. Released in a `trap ... EXIT` so
  Ctrl-C, a dropped SSH connection or a normal finish all clear it
  without disturbing the run's real exit status. Separately, the
  checkout is now verified after cloning -- `git status --porcelain`
  and `git ls-files --deleted` must both be empty, or the run refuses
  before building rather than failing confusingly partway through
  `live-check` -- and a `RECLAIM` chown failure against an existing tree
  now prints a warning instead of failing silently.
- **A caller told to run `make live-check-remote` had no way to ask the
  lock above to queue rather than refuse** (#811, the same collision as
  #809 caught mid-`npm ci` on the trampled side). Refusing without
  `--wait` now exits `75`, distinct from a gate failure, so a script can
  tell "the host is busy" from "the gate found something" without
  parsing the message; `scripts/gate-remote.sh --wait` (or
  `MV_GATE_WAIT=1`) polls the lock every `MV_GATE_WAIT_INTERVAL` seconds
  (default 30) instead of exiting.

## [0.4.0] - 2026-08-25

### Added

- **Matches is a tab of Watchlist, and it is one list** (#584). Every
  entry's matches in a single newest-first list, rather than hidden
  behind a per-entry expander you had to open one at a time. Each row
  says which entry it belongs to and which kind it is -- a port you
  watch was reached, or a device went somewhere it should not -- because
  the sentence to read differs and the entry name alone does not say
  which. The newest hundred, with **load older** to go back, the same
  way the live view pages. An empty tab distinguishes the two silences
  that look identical and are not: if any watch you have enabled cannot
  be checked because the rules it needs aren't logged, it says so and
  names it, rather than reporting a clean sheet.
- **A bounded query across every watch** (#586) --
  `GET /api/matches?entries=all`, newest first. Until now every match
  query needed a device identity, so asking "what has broken recently"
  meant already knowing where to look. It also reaches evidence nothing
  else could: a watch with no source set ("any source") had its matches
  recorded but retrievable only by an identity nobody knew to ask for.
- **The broken ring reaches the phone** (#583). A watch that has gone
  blind was invisible at small widths -- the ring had nowhere to live
  once the rail became a bottom bar. It now marks the group in the bar
  and again the page inside the half-sheet, so the next tap tells you
  which page carries the problem. A group is only marked where opening
  it resolves which page is at fault.
- **The NAT popup answers one of two different questions, and says which**
  (#445, design ratified 2026-08-22). RouterOS never states which NAT
  rule performed a translation -- but neither does it state which filter
  rule dropped a packet, and filter events resolve anyway, through the
  `log-prefix` the operator chose to put on the rule. NAT rules take the
  same tag, so tag one (`log=yes log-prefix="N|port-fwd|"`) and the "i"
  beside a NAT cell now names **that rule**: header "NAT rule --
  logged", a `logged` chip, the rule's ordinal, chain, action and
  comment, and the same shared-prefix honesty filter rules already get
  (two rules with one prefix show as two rules, never a pick). Leave it
  untagged and the popup cannot name anything, so it does not pretend
  to: header "NAT table -- *device*", a `not logged` chip, and the
  pushed table split into **"Could have performed it -- 3 of 14"** and
  **"Ruled out by this event -- 11"**, every exclusion carrying its
  reason in one clause (`ruled out: protocol udp ≠ tcp`,
  `ruled out: chain dstnat, event is srcnat`, `ruled out: disabled`).
  The ruled-out half is dimmed but fully readable and stays in the
  accessibility tree, because reading it is how you audit the split
  rather than trust it. A rule is excluded only by positive
  contradiction; anything mikroview cannot evaluate -- an address-list
  name, say -- keeps its rule and is shown as `not evaluable here`.
  There are no scores, no ranking and no "best match": RouterOS's own
  order is preserved because first-match-wins is real evidence, and even
  a sole survivor reads "1 of 14", never "this rule did it". The two
  modes never share a rendering, and an untagged translation never gets
  inline rule decoration on the row. Opening the popup holds the stream
  while it is open, so the row it is anchored to does not slide away
  under newest-at-top. Mobile gets the same thing as a section of the
  event sheet, in the same words. A push script predating the NAT rule
  anatomy shows the whole table and says so. Push your NAT table
  (`docs/routeros-setup.md`, step 4c) for any of it to have data to
  work with; nothing here contacts the router.
- **Rename hosts, ports and rules from the live view itself** (#413).
  The moment you recognise what a row is and the moment you label it are
  now the same moment: hover a row (or tab into it) and a pencil appears
  beside the copy glyph on the address, port and rule tokens, opening a
  small editor anchored to the token you were looking at. Type a display
  name, press Enter, and every row already on screen showing that same
  raw value changes with it -- no navigating to Entities, no reload. The
  raw value stays visible in the editor throughout and stays what
  filters, groups and copies use; leaving the field empty removes the
  name and shows the raw value again. Admins only, and a viewer sees no
  pencil at all rather than one that cannot do anything. The stream holds
  still while any row-anchored popover is open -- this editor and the
  existing lookup popovers -- and lets go when it closes, without
  changing what the Autoscroll button says it will do.

  **It will not accept a rename that would do nothing.** RouterOS still
  wins on host names (#186), so on a host your router already names --
  from a DHCP lease, a DNS static entry or a WireGuard peer comment --
  there is no text field at all. Instead the editor says which of those
  supplies the name, names the router to go and change it on, and, if you
  had already saved a name for that host, tells you it is saved but not
  what is shown. Previously that name was accepted, confirmed, and then
  silently never displayed.

- **The setup wizard is a modal now, and it is a claim ledger** (#487).
  Setup opens over whatever you were already looking at instead of
  taking you to a page, and it auto-opens once on a first admin sign-in
  with no router sending -- after the shell has painted, so you see the
  real (empty) app first. Five steps, always five, each ending in
  exactly one of three states: **done**, with its receipt (what arrived,
  when, from where); **skipped**, quietly, with the consequence stated
  rather than a telling-off; or **forced past**, in amber, recorded.
  Mikroview still never connects to your router, so every check is an
  observation of what arrived here -- which is why Next on a step that
  is still waiting does not fail, it explains that nothing has arrived
  and offers exactly two choices: keep waiting, or go on anyway with the
  exact record quoted on the button before you press it. That record
  reaches the audit log (`setup.step_forced`, `setup.step_skipped`) and
  the setup status every other surface reads, so an empty stream can say
  which decision accounts for its silence. If the evidence turns up
  later the step simply goes green; the audit line stays as history.
  Closing is explicit only -- ✕ or Esc, never a stray click outside --
  and nothing is lost by closing, because the ledger is rebuilt from
  what the server has observed every time you open it. **Admin ▸ Run
  setup…** reopens it at the first step still waiting. On a phone it is
  a full-bleed sheet with a button that flips between the step and the
  ledger, and the commands come pre-broken so nothing scrolls sideways.

  Those decisions **survive a restart**, in a new small JSON document at
  `setup.storePath` (default `/var/lib/mikroview/setup.json`, or
  `MIKROVIEW_SETUP_STORE_PATH`, or a row in Postgres where that is
  configured) -- the same optional-persistence contract as
  `audit.storePath`, and included in `-backup`. A restart is most likely
  at upgrade, which is exactly when someone is looking for the
  explanation, so an in-memory-only record would have gone missing at
  the worst moment. What the wizard has *observed* is deliberately not
  stored: that is re-made from arriving traffic every run.
- **Metrics is three views of one hour** (#488, design ratified 2026-08-23,
  `docs/design/screens/metrics/DESIGN.md`). The page now offers
  **Seismograph** (the default), **Register** and **Table**, chosen in
  the page header; the choice is a per-user preference, remembered and
  applied before the page first paints, the same grammar the rail's
  density already uses. All three read the same hour: seven traffic
  series and all sixteen flag types share one time axis, each with its
  own declared scale printed beside it and floored at 12/min, so a
  series that whispered all hour draws as a thread rather than being
  inflated to look busy. One cursor reads a whole minute across every
  series at once, moves with the arrow keys (Shift for ten, Home and End
  for the ends of the hour), and stays on the same minute when you
  switch views. Colour carries meaning and nothing else: two chart inks,
  traffic blue and refused red, with amber reserved for time -- the
  brink and the cursor. Identity is always the label, so every view
  survives greyscale and the Table proves it.

- **The engine room replaces the settings pages** (#490). Settings are no
  longer filed by noun: mikroview's own signal path is drawn as a live
  vertical diagram -- the door (syslog listener), the store, the
  watchers, the flags desk, the heralds -- with every setting on the
  station it governs, and two side doors beside it for who may look in
  and which machines may speak. Opening a station unfolds it in place
  rather than navigating away, so what feeds it and what it feeds stay
  on screen. Every number on the page is arrived traffic, not a chart:
  events/s at the door, events held in the store, flags open on the
  desk, so a setting is read against the thing it actually governs.
  It lives under Admin and, for the first time, **a non-admin can read
  it** -- the header declares READ-ONLY once and every verb is simply
  absent rather than greyed out.

### Changed

- **Exclusions is now a tab of Flags, and Suggestions is now a tab of
  Watchlist** (#547), closing the gap #544 opened when their own rail rows
  disappeared. Both are reached by the house tablist (arrow keys move
  between tabs) instead of a menu row or a page of their own, and the old
  `exclusions`/`suggestions` routes are gone -- no alias, no redirect.
  Exclusions carries a quiet, outlined count of the current permanent
  exclusions on its tab, distinct from the rail's own red flag count,
  which stays Flags' alone. Access is unchanged either way: Exclusions is
  admin-only inside a Flags page a viewer can otherwise use, and
  Suggestions is admin-only because the whole of Watchlist already is.

### Removed

- **The setup wizard page is gone** (#487), replaced wholesale by the
  modal above. The `setup` route is removed outright -- no alias, no
  redirect, nothing left that answers to it. Setup is reached from
  **Admin ▸ Run setup…**, or by the modal opening itself on a first run.
- **The metrics overlay charts and its three cards are gone** (#488),
  wholesale. The two multi-line charts (event volume by action, flags
  raised by type) and the ranked-count cards they sat above are removed
  outright -- no alias, no stub. Their answers did not go with them: top
  rules, top talkers, by device and by protocol are now the ledger,
  carried under the Register and as the Table's opening section, where
  they own magnitude and stop pretending to own time. The per-flag-type
  chart palette went with the chart that was its only user; flag types
  are named in words on every surface instead of cycled through sixteen
  hues.

- **The Users, Tokens and Detectors pages are gone** (#490), absorbed by
  the engine room: Users and Tokens became its two side doors, and
  Detectors became the watchers station's bench. Everything they did is
  still there -- adding and removing accounts, minting and revoking
  tokens with the same one-time secret banner, running and scoping
  detectors -- but the rail rows and the `users`, `tokens` and
  `detectors` routes are removed outright, with no alias and no
  redirect. The Detect group now holds Flags alone, so on a small screen
  tapping Detect goes straight to Flags instead of raising a half-sheet.

### Security

- **Three settings reads are now open to any signed-in user** (#490):
  the token list, the detector definitions, and the setup status, each
  widened deliberately and recorded as its own row in the route
  authorization matrix. This is what makes the engine room readable by a
  non-admin. **The account list is deliberately not among them** and
  stays admin-only, so the people door is absent for a viewer rather
  than read-only. No write changed: creating or deleting an account,
  minting or revoking a token, and every definitions write still refuse
  a non-admin. The raw value of a token still appears in exactly one
  place, the response to minting it, and in no GET at all.

### Added

- **A bottom bar and half-sheets replace the rail at small widths** (#550).
  The five groups render as a bar of buttons along the bottom of the
  screen, flag badge intact; tapping a group with more than one page
  raises a half-sheet listing them (focus-trapped, closed by Esc or the
  browser's own Back button), and a single-page group goes straight to
  its page. Dock and density stay pointer-width affordances — neither
  renders on the bar in any form.

- **Users, Tokens, Fleet and Entities are pages under Admin now** (#548),
  reached the same way as every other row in the rail rather than through
  a menu overlay. **Run setup…** stays an action, not a page -- since
  #487 (above) it opens the setup modal, retiring the interim view
  switch this shipped with.

- **The live view's filter bar can now filter by everything the table
  shows you** (#438). A few gaps, closed:

  - **Chain** has a proper picker now (`Any chain`, the built-in RouterOS
    chains, plus any custom one your rules use), and clicking a chain in
    the table shows up in it — before this, clicking a chain cell quietly
    applied a filter you had no way to see, change or clear.
  - The single **"IP or CIDR"** box is now two: **Source** and
    **Destination**, each next to its own internal/external switch. Type
    a name, a bare address or a CIDR block into either — a name or
    address fragment matches both the label you see and the underlying
    address, live, so renaming a device updates what it matches. A small
    **⇄** button between them swaps everything you've typed, scopes
    included, for when you filter the wrong side.
  - **Port** now also takes a service name (`https`, `ssh`, `mikrotik
    api`...), not just a bare number.
  - **Rule** now also matches the friendly name you gave a rule, not just
    its raw label.
  - The **NAT** translated address and the **interface** in/out pair are
    click-to-filter now, the same as every other value in the table.
  - The **country flag** next to an address is click-to-filter too, into
    a new country picker (one per side). Where MikroView couldn't
    determine a country, the row still shows and the picker offers an
    **Unknown** entry to find those rows on purpose, rather than them
    just being unreachable from the bar.

  Saved filter presets and bookmarked filter links from before this
  change lose whatever they had in the old IP box — it isn't carried
  over into the new Source/Destination fields automatically, so double
  check a preset that used it still does what you expect.

### Changed

- **The "known bad IP" flag now only fires on traffic your firewall let
  through** (#555). It used to fire on every packet from a blocklisted
  address, and since your firewall blocks most of that, the flag mostly
  reported the firewall working correctly — burying the one case worth
  your attention. A blocklisted address that got *in* still flags; one
  that was dropped or rejected no longer does. Expect to see this flag
  far less often, which is the point.

  Two details. Lines from rules that only log or only tag a packet
  (`L|` and `M|`) no longer flag either, because they do not say what
  happened to the packet — the rule that actually decided does, and that
  is the line now judged. And where MikroView cannot tell what happened,
  including NAT rules and any rule without a log prefix, it still flags:
  it would rather tell you about something that turned out to be blocked
  than go quiet about something that got in. See "Log your accept and
  drop rules" in `docs/routeros-setup.md`.

  Unchanged: a blocklist match still strengthens other flags for the same
  address — port scans and slow scans are built almost entirely from
  blocked traffic, and that evidence is still counted.

### Added

- **The chrome now has its own connection-lost, loading and first-run
  states** (#549). A dropped connection turns a small dot at the top of
  the rail alarm-red, and a banner tops the content column and pushes it
  down rather than covering it — navigation stays fully usable while
  disconnected, and both clear the moment the connection recovers. Hide
  the rail down to the edge tab and the banner alone carries the state;
  the tab was never given a second job. A page whose data hasn't arrived
  yet — the live view, the fleet table — now shows a few placeholder rows
  instead of "Waiting…" text or a spinner, and a table that comes back
  confirmed empty because no RouterOS device has ever sent anything
  points you at **Admin ▸ Run setup…** (or, if you can't reach that
  yourself, at whoever can) instead of leaving you guessing whether
  something is broken.

- **The rail now shows how many flags are waiting for you** (#546). A red
  count sits on the Flags row whenever there are open flags, and
  disappears once there are none left — so an empty count never sits
  there looking like something to deal with. Flags that you cleared, and
  ones whose detector and target you excluded permanently, are not
  counted. Hiding the navigation does not hide the count: it moves to the
  tab on the left edge of the window, so docking the rail never docks the
  alarm. Screen readers hear the row as "Flags — 6 open" rather than a
  word and a loose number.

  Only Flags carries a count of this kind. That is deliberate: a red
  count that appears in several places at once stops meaning "look here".

- **Watchlist now wears a red outline when it can't do its job** (#546).
  The ring appears the moment an enabled watch can't be checked — no
  firewall rule you've pushed logs the traffic it needs — and names why:
  "Watchlist — 3 watches can't be checked: the firewall rules they need
  aren't being logged" (singular wording for one). It clears itself the
  moment you log the missing rule; there is nothing to acknowledge or
  dismiss. A watch mikroview simply has no evidence about, or one that's
  out of scope for every rule that does log, never rings — only a
  definite "this can't work" does. Switching a watch off takes it out of
  the count too. Like the flag count beside it, hiding the navigation
  down to icons only tightens the ring around the icon rather than
  hiding it; unlike the flag count, the ring stays with the page and does
  not follow the rail to the edge tab when navigation is hidden.

- **The navigation rail can now be narrowed or hidden** (#545). It has
  three states you choose from the two buttons at the bottom of the rail:
  full width with icons and labels, a 54px strip of icons alone, or
  hidden entirely. Hidden leaves a small tab on the left edge of the
  window — click it, or press Tab twice from the top of the page and
  Enter, and the rail comes back exactly as you left it. Your choice is
  remembered per browser and applied before the page draws, so the rail
  never flickers between states on load. New installs start at full width
  on wide screens and icons-only on narrower ones; nothing is ever hidden
  for you automatically.

  Bringing the rail back with the edge tab is deliberately temporary: it
  lasts for as long as you are on the page, and a reload returns to
  hidden. Only the two buttons in the rail itself change what is
  remembered. Every rail row also gained an icon, so the icons-only state
  has something to show; hovering **or** keyboard-focusing a row names it.

### Changed

- **Navigation is now a permanent left rail instead of a hamburger menu**
  (#544). Every view is one click away and always visible, grouped as
  Live, Investigate, Detect, Expect and Admin. The menu's other contents
  moved rather than disappearing: **Export to CSV** is now in the live
  view's filter bar next to Clear filters, where it acts on exactly the
  events you have filtered; **account actions** (change password,
  connect SSO, sign out) and **About & licence** are in the rail's
  footer; and on phones the **display duration** selector moved to the
  filter bar too. The version number is no longer shown in the chrome --
  it is in About & licence, `GET /api/healthz` and `mikroview -version`,
  as before.

### Removed

- **The hamburger menu is gone** (#544), wholesale, along with its
  overlay. Nothing is aliased or stubbed behind it; see the moves above
  for where each of its contents now lives.

- **The Users and Tokens account/token-management overlays are gone**
  (#548), wholesale, along with the rail's account-actions-as-a-modal
  pattern that opened them. Nothing is aliased or stubbed behind them —
  see Added above for where the same management now lives.

## [0.3.1] - 2026-08-23

### Changed

- **Mikroview now refuses to start when its data directory is unusable**
  (#536), instead of starting and discarding every change on the next
  restart. Each store used to log an error and carry on -- so the
  interface worked, a watchlist entry you added appeared, and it was
  gone after a restart. Startup now checks every configured store, and
  a refusal names the store, the path and the fix. An unset path is
  still a supported "do not persist" choice, and Postgres deployments
  are unaffected.

- **Mikroview now refuses to start rather than silently replacing a TLS
  certificate authority it cannot use** (#535). The generated CA is what
  your router trusts before it will send logs over TLS, so replacing it
  stops ingest entirely -- and the old behaviour made that invisible:
  a CA that was present but unreadable was treated as no CA at all, so
  mikroview minted a new one, overwrote the original, and logged the
  same line it logs on a first run.

  Two cases now stop startup, each naming the file and the fix: the
  store directory cannot be written, and CA files that are present but
  cannot be read or parsed. An empty directory is still a normal first
  run. To start over with a new CA deliberately, delete the files in
  `tls.storePath` and restart.

  **If mikroview stops starting after this upgrade, it was already
  regenerating your CA on every restart and you had no way to see it.**
  The usual cause is the data directory not being writable by uid
  `65532` -- the shipped `deploy/docker-compose.yml` mounts the
  `mikroview-data` volume at `/var/lib/mikroview` for this; a bind mount
  needs the permissions step in README.md's "Persistent data" section.

- The startup log now says **"reusing the stored local CA"** when it
  reuses one, instead of saying "generated a local CA" every time
  regardless (#535).

## [0.3.0] - 2026-08-23

### Added

- **One definitions API** (#407): `GET /api/definitions` and its
  siblings, the operator-facing half of the evaluation-engine
  unification (`docs/decisions/evaluation-engine.md`). A shipped
  detector and a watchlist entry are the same thing to the engine -- a
  definition -- and they are now the same thing over HTTP: one list,
  with each definition's enabled state, scope, tuned params, declared
  param schema, provenance, suppressions, replayability, and (for an
  expectation) its coverage answer.

  What is new rather than merely moved:

  - **Param overrides, validated against each definition's own declared
    schema.** A threshold outside its bounds is a 400, not a stored zero
    read back later as though it were configured. `POST
    /api/definitions/{id}/reset` discards every override in one call;
    editing a shipped definition keeps it shipped, with the response
    saying exactly how far from stock it now is.
  - **Replay over the API** (`POST /api/definitions/{id}/replay`): "what
    would this have done?", answered from the stored event corpus with
    candidate params, returning the emission count, a bounded evidence
    sample, and -- mandatorily -- the window it actually covered. A
    definition that cannot answer honestly (an inverted expectation,
    whose judgement comes from an observation period measured in days
    against a corpus measured in minutes) declines with its reason
    instead of reporting a misleading zero.
  - **`GET /api/definitions/schema`**, so the UI renders tuning controls
    from the server's own declaration rather than a second copy of every
    definition's knobs written in TypeScript.
  - **The five definitions that never had a toggle** --
    `unexpected_mail_sender`, `stale_rule`, `known_bad_ip`, `netclass`
    and `reputation` -- are listed, switchable and scopable for the
    first time. They ran as always-on passes with no name and no switch
    before v0.3.0's engine port gave them the same envelope as everything
    else; the Detectors page now shows all seventeen.

- **Definition changes take effect on the very next ingested event
  again** (#407). Toggling a detector became restart-effective as each
  one was ported onto the engine during v0.3.0 (the port was documented
  as such at the time, not hidden), because a definition reads its
  enabled/scope when it is built and that happened once at startup. An
  edit now re-registers the affected definition immediately -- and only
  the affected one, so an unrelated save no longer resets any other
  definition's half-full counting window or warming baseline.

- **The RouterOS push schema carries more of each rule** (#408). Pushed
  filter rules now carry `connectionState`, `inInterface` and
  `outInterface`; pushed NAT rules carry the full rule anatomy
  (`toAddresses`, `toPorts`, `dstPort`, `protocol`, `inInterface`,
  `outInterface`, `srcAddress`, `dstAddress`, `disabled`, `dynamic`);
  and every push may state the router's own RouterOS version on the
  payload (`routerosVersion`, read from `[/system/resource get
  version]`).

  Nothing reads any of it yet, on purpose. Each field is input for work
  that is deliberately later — connection-state for the "which rules can
  actually feed this view" answer, the NAT anatomy for a NAT popup that
  separates rules an event could have hit from ones it could not (#445),
  the version for warning that a command was written against a different
  RouterOS (#436) — and all three are worth designing against data that
  has genuinely been flowing rather than data assumed into existence.

  Every field is optional: an older push script against this build
  leaves them unset and is accepted exactly as before. The documented
  upgrade order is unchanged — update MikroView before the script, never
  the other way round. `docs/routeros-setup.md` step 4c and its field
  table carry the new lines, and the setup wizard emits them.

- **Two new action categories, `marked` and `natted`**, so mangle mark
  rules and NAT rules stop being reported as "unknown". RouterOS's
  non-filter rules produce log lines with no accept/drop/reject verdict
  in them, and every one of those used to land in the unknown bucket —
  on a policy-routing deployment (mangle rules steering traffic into a
  VPN tunnel) that is a permanent, steady dribble, which leaves "unknown"
  meaning "not a filter rule" instead of "worth investigating". Both
  categories carry through the parser, the store's `byAction` totals and
  time series, the API, and the live view's action filter and badges.

  The log-prefix convention gains two letters to go with them: `M` for a
  mangle mark rule and `N` for a NAT rule, alongside the existing
  `A`/`D`/`R`/`L`. Tagging is what identifies a mangle rule — RouterOS
  prints nothing in the line that distinguishes one from a filter rule,
  so an untagged mangle rule still shows as "unknown", the same as an
  untagged filter rule always has. See `docs/routeros-setup.md` step 3.

  One case needs no tagging: a `srcnat`/`dstnat` line carrying RouterOS's
  translated-address annotation is read as `natted` directly, because the
  line itself states that the packet was translated. Nothing else is
  inferred — a line the parser cannot genuinely classify stays "unknown",
  which is the point of the change rather than a limitation of it.

  Existing `A|`-tagged NAT rules keep reporting `accept` until they are
  re-tagged with `N|`; nothing about them breaks. (#437)

- **An uptime readout in the toolbar**, next to the connection
  indicator: how long the server has been running, counting live,
  visible on every view rather than tucked into a menu. The number
  comes from the server once and counts on locally, re-syncing every
  minute so a restarted server cannot keep showing its predecessor's
  uptime for long. `/api/healthz` grows an `uptimeSeconds` field
  alongside the existing human-readable `uptime` string.

- **A new persisted store for the evaluation engine's baseline state**
  (`internal/engine.StateStore`, part of the v0.3.0 engine unification
  -- see `docs/decisions/evaluation-engine.md`), so a statistical
  baseline can resume warm across a restart instead of losing its whole
  warm-up every time mikroview restarts. A new `engine-state.json` file
  appears under mikroview's data directory (`engine.storePath` in
  `config.yaml`, `MIKROVIEW_ENGINE_STORE_PATH` as an env var override,
  defaulting alongside every other store under `/var/lib/mikroview`) and
  is carried by `-backup`/`-restore` from day one. Nothing in this
  release registers a definition against it yet, so on a running
  mikroview the file stays empty regardless -- this lands ahead of the
  definitions that will use it (a deliberate sequencing choice, the same
  one `Flag.Provisional` and `matchlog.Record`'s equivalent field
  already took) so the persisted shape and its round trip are proven
  before anything depends on them.

- **The definitions store** (`internal/engine.DefinitionsStore`, issue
  #404, another piece of the v0.3.0 engine unification): one document,
  on both the JSON-file and Postgres backends, holding every definition
  the evaluation engine will run against -- the twelve shipped
  detectors' enabled/scope state and default params, an operator's
  watchlist expectations, and (once the builder UI lands) fully custom
  definitions, all in one place instead of the two separate documents
  `internal/detect` and `internal/watchlist` keep today. A new
  `definitions.json` file appears under mikroview's data directory
  (`engine.definitionsStorePath` in `config.yaml`,
  `MIKROVIEW_ENGINE_DEFINITIONS_STORE_PATH` as an env var override,
  defaulting alongside every other store) and is carried by
  `-backup`/`-restore` from day one, the same day this store exists --
  #372's lesson, applied before an operator could ever be caught out by
  it rather than after.

  The first time a running mikroview reaches this new store with no
  document of its own yet, it is seeded once from whatever is already on
  disk: the detector settings store's enabled/scope toggles land as
  overrides on their matching shipped definition, and every watchlist
  entry becomes an expectation definition -- a non-inverted entry
  becoming a declarative one, an inverted entry (including one still
  mid-observation, with its recorded candidates and promoted
  destinations) becoming a programmatic one, exactly as it was, nothing
  reset. This migration only ever reads the old documents; it does not
  delete or modify either one, and both keep working completely
  unchanged for now -- `internal/detect` and `internal/watchlist` are
  not ported onto the new engine in this release, that is still to come.
  It also only ever writes the new document after everything above has
  already succeeded in memory, so a source document this version cannot
  read or parse refuses the whole migration outright (naming the file)
  rather than starting from a partial or empty result -- the same
  fail-closed policy issue #378 established for every other store in
  this codebase, extended to cover a conversion failure partway through,
  not only a read failure at the start. And nothing operator-authored is
  ever silently discarded: a definition this version of mikroview
  cannot make sense of at all -- the shape of things to come from a
  newer release, encountered after a downgrade, or a shipped definition
  a future release has since retired -- is kept exactly as stored and
  marked unavailable rather than dropped, on every write this store ever
  makes from then on.

### Changed

- **Live view: newest event at the top, not the bottom** (#363). The
  table used to append new rows at the bottom and autoscroll down to
  follow them; it now inserts at the top and autoscroll holds the view
  there instead. Ungrouped rows and Group mode's collapsed rows both
  follow this -- a group still keeps the position of its *first*
  arrival rather than jumping around as it's hit again, so nothing
  reorders while you're reading it. Turning Autoscroll off still holds
  a scrolled-back view exactly where it was, with rows that don't move
  or renumber under you as new events arrive elsewhere in the buffer.

  If you use the live view unfiltered as a moving feed, the newest
  traffic is now at the top of the screen instead of the bottom.

### Fixed

- **The setup wizard's syslog step reported "done" on a bare TCP
  connect, before any TLS handshake completed** (#371). `noteConnection`
  fired from `ServeTCP`'s accept branch in `internal/syslog/tcp_listener.go`
  -- before `handleTCPConn` ever read a byte, and `tls.Listener.Accept`
  negotiates its handshake lazily, on first read, not on accept. A
  router configured with `check-certificate=yes` against a certificate
  that didn't cover its address -- the exact misconfiguration the
  wizard's own CA-trust step exists to catch -- connected at TCP,
  failed the handshake, and sent nothing, yet the wizard still rendered
  "A router has an open syslog connection: done" and sent the operator
  off to fix firewall `log=yes` rules that were never the problem. A LAN
  port scan or a plain TCP health check against the syslog port produced
  the identical false "done". The hook now fires from inside
  `handleTCPConn`, past a completed `tls.Conn.HandshakeContext`, so a
  bare connect or a failed handshake no longer satisfies the step --
  while a genuine handshake with no logging rule configured yet still
  does, keeping that state distinct from "never connected" (see
  `setup.Store.NoteSyslogConnection`'s doc comment).

- **`close-issues-on-dev.yml` no longer closes an issue over a negated or
  code-quoted keyword** (#503). Its closing-keyword regex matched
  `close`/`fix`/`resolve` anywhere in a merged PR's title+body, with no
  regard for what came before or around it -- `Not fixed: #371` and
  `Does not close #363` both read as closes, and so did a keyword
  quoted inside a code span purely to explain that it had been removed
  (`` `Closes #442` ``), even though GitHub's own closing-keyword
  parser skips code spans. All three false positives happened for
  real on 2026-08-22 (PRs #496, #497, #499) and wrongly closed issues
  #371, #363 and #442 while their work was still open; all three were
  reopened by hand. The matching logic is now
  `.github/scripts/close-issues-matcher.js`, tested against the actual
  PR bodies that broke it (`.github/scripts/close-issues-matcher.test.js`,
  fixtures in `.github/scripts/fixtures/`): a keyword immediately
  preceded by a negation ("not", "doesn't", "never", ...) no longer
  matches, and markdown code spans/fenced blocks are stripped before
  matching runs. A genuine `Closes #NNN` trailer, negation-free and
  outside code, still closes as before.

- **A definition update touching only `enabled` or only `scope` could
  silently revert a concurrent change to the other field** (#494, a
  narrower survivor of #380 item 4 that outlived the engine port).
  `handleDefinitionsUpdate` filled in whichever of the two a request left
  unset from a snapshot taken *before* the client-paced request-body read
  -- an admin's enabled-only toggle, mid-flight while another admin's
  scope-only change landed, would write its own stale pre-read scope back
  over that change. Fixed by re-reading fresh state and writing under one
  lock spanning both, the same get-fresh-state/mutate/write shape
  `engine.DefinitionsStore.UpdateExpectation` and `RecordObservation`
  already used for the broader case #380 item 4 originally reported.

- **A router with `remote-log-format=syslog` set and a non-UTC system
  clock had every event's displayed time off by its clock's offset**
  (#379). RouterOS's BSD syslog output carries no timezone at all --
  `internal/syslog/envelope.go`'s parser took the bare wall-clock digits
  as literal UTC, so a router on Europe/London during BST (UTC+1)
  logging 14:00 the instant the message arrived at 13:00 UTC produced an
  event timestamped an hour into the future, in the live view, the CSV
  export, and every timestamp-windowed query. The receiving host's own
  clock is trusted and known accurate, so the parser now infers the
  device's real offset from the gap between it and the device's
  self-reported time -- rounded to the nearest 15 minutes, since every
  real-world UTC offset lands on that grid -- instead of assuming the
  gap is zero. A UTC-clocked router (the documented default deployment)
  sees no change: ordinary network delay still rounds to no correction.

- **One transient accept error no longer permanently deafens the HTTPS
  listener** (#380 item 3). `tlssniff.Listener`'s accept loop treated
  every `Accept` error as terminal -- hitting the process's
  file-descriptor limit (EMFILE/ENFILE, surfaced as a temporary
  `net.Error`) killed the loop's goroutine for good, and `http.Server.
  Serve`, which retries a temporary error by calling `Accept` again
  following its own documented contract, then blocked forever on a
  listener with nothing left to ever deliver a connection or another
  error. The web UI and the whole API stopped accepting connections
  permanently while the process stayed up and logged nothing further.
  Now mirrors `internal/syslog`'s existing capped-exponential-backoff
  accept retry: a temporary error is retried, and only a genuinely fatal
  one ends the loop.

- **`maxTCPConnections` is safe for concurrent access** (#380 item 6).
  It was a plain `int` read by `ServeTCP`'s accept loop on every
  iteration; a test shrinking it to exercise the rejection path raced
  that read with no Go-level happens-before edge between them --
  `go test -race -count=2 ./internal/syslog/` failed 3/3 with a data
  race. Now an `atomic.Int64`, the same fix already applied to its two
  neighbours (`maxTCPConnectionsPerSource`, `tcpIdleTimeoutNS`) and to
  the same bug class in #45.

- **Postgres match-log timestamps come back in UTC, not the server
  process's local zone** (#380 item 7). `pgx` v5's default
  `TimestamptzCodec` scans a `timestamptz` using `ScanLocation`
  `time.Local`, which doesn't change the instant a record's `FirstSeen`/
  `LastSeen` represent but does change how it serializes -- `+01:00`
  instead of `Z` on a non-UTC host -- so a record's own timestamps and
  its embedded event's `receivedAt` (decoded from JSON, always UTC)
  rendered as the same instant two different ways in one response body,
  and a consumer keying or grouping on the timestamp string (the
  birdcage correlation case #29 exists for) matched on the file backend
  and failed on Postgres. `PostgresStore.Query` now normalizes both
  fields with `.UTC()` after `Scan`, matching every other timestamp
  mikroview emits.

- **The watchlist stops claiming "nothing anywhere is watching this"
  when it has not read every router's rules** (#367). Coverage answers
  from the filter tables routers have pushed, and the push is optional —
  so a router that streams syslog and is actively producing matches, but
  never pushed, was silently missing from the evidence. One other router
  with a non-logging table was then enough for every entry to be
  labelled "no firewall rule on any router you have connected has
  logging turned on", while the excluded router's matches were visible
  on the live view next door. Both definite negatives (no-logging and
  out-of-scope) now degrade to saying nothing at all unless every device
  that has actually carried events has pushed its table, and the entry
  list names the devices whose rules went unread. A positive answer is
  unchanged: one router demonstrably logging the right traffic stays
  true however many others went unread.

- **A failed filter refetch (or initial load) no longer reads as "no
  events match"** (#373). `refetchWithFilters()` re-queries the server so
  a filter that misses the client's ~20,000-event buffer (an older
  event, a device that hasn't logged recently) still finds a real match
  in the server's larger store — but a rejected request (a 503, a
  dropped connection) left `events` exactly as it was, with nothing
  recording that the query never completed. The live view then rendered
  that untouched, incomplete buffer as a definite "No events match the
  current filters" (or, on first load, the equally silent "Waiting for
  events…"), telling the operator traffic didn't happen when the truth
  was that mikroview couldn't ask. `appState.fetchFailed` now records the
  failure on both call sites and clears on the next successful one; the
  live view shows an honest "could not load" message instead of asserting
  emptiness whenever it's set.

- **The watchlist page can no longer show torn observation data**
  (#376). `GET /api/watchlist` handed out entry copies whose observed
  and permitted lists still pointed at the live ones, so an entry in
  observe mode with traffic arriving — or a promotion landing at the
  same moment — could render a count from one moment beside a
  last-seen from another, in exactly the list an operator reads to
  decide what to promote. Self-correcting on the next poll, and never
  persisted wrong, but wrong on screen while it lasted.

- **WireGuard peer pushes are no longer refused when a peer has more
  than one allowed address** (#443). RouterOS holds `allowed-address` as
  an array, so the documented push script produced a payload the server
  rejected outright (`cannot unmarshal array into Go struct field
  WireguardPeer.allowedAddress of type string`) — the whole
  `wireguard-peer` kind failed on any real router, taking peer-based
  host naming with it, while the other seven kinds landed fine. The
  schema now takes the array RouterOS actually sends, and a
  comma-joined string as well, so a script written against either
  version of the docs works unchanged. Every allowed address a peer
  holds now names traffic from it, not just the first: a peer routing
  two branch subnets reads "branch office" on both.

- **A stalled storage backend could freeze flag reads, rule-usage
  reads, and the new-device MAC lookup -- all API-served state -- not
  just the write that triggered it** (#377). `internal/flags.Store`,
  `internal/rules.Store` and `internal/device.MACRegistry` each
  persisted synchronously while holding the same lock every read goes
  through: a backend that stopped responding (a blackhole, an
  overloaded database, a long lock wait -- the kind of failure a clean
  disconnect error does not cover) meant every subsequent `Add`/`Touch`/
  `Seen` call, and every read behind it, blocked for as long as the
  backend stayed stuck. A related defect made it worse under load: the
  rate limiter protecting these hot paths stamped its "last write" clock
  *before* attempting the write, so a write that itself ran long bought
  no back-off at all -- a stalled backend under sustained traffic was
  retried once per event, not once per debounce window. Both are fixed
  at the root by a new shared helper (`persist.WriteBehind`): a mutation
  now only ever encodes a snapshot under its own lock before handing it
  off, one writer goroutine does the actual backend call off that lock
  entirely, every backend call carries a deadline, and the debounce
  clock is stamped after an attempt completes, not before. Applied to
  the three stores above plus `internal/detect.SettingsStore` and
  `internal/watchlist.Store`, which had no deadline on their backend
  calls at all before this. Each store's public behaviour is unchanged;
  the practical effect for an operator is that a struggling storage
  backend now degrades to "this change might take a few seconds longer
  to become durable" instead of freezing flags, rules, or watchlist
  reads across the whole API while it lasts.

- **`-backup` silently dropped the entire watchlist -- entries, the
  suggested-entries pool, and the match log -- and `-restore` gave no
  sign anything was missing** (#372). `backedUpStores` (`backup_cli.go`)
  is a hand-maintained list pairing each store with where it lives on a
  JSON deployment, and it had drifted three fields behind
  `config.Config`: `watchlist.storePath`, `watchlist.matchLogPath` and
  `watchlist.suggestionsStorePath` were never added to it, even though
  this file's own doc comment and this document's backup section both
  claimed the envelope carried "everything." An operator following the
  documented disaster-recovery path -- `-backup` before an upgrade,
  `-restore` if it goes wrong -- got a file that looked complete, a
  restore that reported success, and a watchlist that had quietly gone
  back to empty. All three are now carried. Fixing this also surfaced a
  second, latent bug on the way in: the match log is a newline-delimited
  JSON file, not a single JSON document like every other store here, and
  embedding it directly the way the other stores are embedded made
  `-backup` fail outright the moment a second match was ever recorded --
  caught before it shipped, by a round-trip test that populates two
  match-log records rather than the one that would have passed either
  way. It is now base64-wrapped going in and unwrapped coming back out,
  which needed no format change and stays fully compatible with backups
  taken by earlier builds. Two exclusions are now written down explicitly
  rather than being an accident of the list never mentioning them: the
  TLS certificate/key directory (`tls.storePath`) and the GeoIP database
  (`geoip.dbPath`), alongside the pre-existing recovery-pepper exclusion
  (#97) -- see `docs/configuration.md`'s "Backing up and restoring"
  section for what each one is and why. A new test
  (`TestBackupCoversAllConfigPathFields`) now fails the build if a future
  `*Path` config field is added without an explicit backup decision, so
  this can't drift the same way twice. **Every backup taken before this
  fix is missing the watchlist** -- if you have watchlist entries,
  suggestions, or match-log history you care about, re-run `-backup` now
  that you've upgraded; nothing about restoring an old backup was
  destructive, it just wouldn't have brought the watchlist back.

- **A store whose on-disk document exists but can't be read now refuses
  to start mikroview, instead of quietly running on near-empty state and
  then overwriting the real file** (#378). Every persisted store --
  accounts, flags, the MAC registry, rule usage, entities, API tokens,
  the audit log, the watchlist, watchlist suggestions, and detector
  settings -- followed the same pattern: a document that failed to load
  or parse still handed back a store with its backend attached, and
  mikroview logged "continuing with in-memory-only X" and kept running.
  That log line was false. The backend was still live, so the very next
  time that store persisted -- often within seconds of boot -- it wrote
  its near-empty in-memory state straight over the operator's actual
  data. A missing document is unaffected and still boots as a normal
  first run; only a document that exists and can't be loaded now stops
  the process, with an error naming the store, where its document lives,
  the underlying cause, and the remedy: restore from a backup, or
  deliberately move the document aside to start fresh. `mikroview
  -restore` is unaffected by this -- it writes store files directly and
  runs before any store is opened, so it remains the way back in when a
  document has been corrupted.

- **Typing an `/api/...` address into the browser now returns the API's
  JSON instead of loading the interface.** The app's service worker
  answers page navigations from its cached shell so the UI opens
  instantly, and it was doing that for *every* typed address --
  including API endpoints and `/ca.crt`, which belong to the server.
  The UI itself was never affected (its own requests are not
  navigations), which is why this only surfaced when an operator tried
  to read `/api/stats` directly. Reported 2026-08-15.

- **Logging out, changing your password, or deleting an account now also
  ends that account's open live-tail connections**, not just its ordinary
  requests. A `/api/ws` connection was only ever authenticated once, at
  the moment it opened, and was never checked again for the rest of its
  life -- so a session cookie that had just been signed out, rotated by a
  password change, or deleted along with its account kept receiving live
  firewall events over that socket regardless, contradicting the "signed
  out immediately" promise the interface already made for both of the
  first two. The connection now re-validates its session every 30
  seconds (the same interval it already used to ping the browser) and
  closes cleanly the moment that check fails, bounding exposure to at
  most one interval instead of leaving it open indefinitely. Reported by
  the post-release review of v0.2.0 (#375).

- **Auto-discovered router registration no longer collapses log ingest
  once device discovery fills its cap** (#370). `device.Registry`'s
  `pruneLocked` walked and re-sorted the *entire* device map on every
  single `Resolve` call, with no guard at all, and then evicted back to
  exactly the 4096-entry discovery cap -- so once that cap filled, the
  very next newly-seen source IP overflowed it again and paid the full
  walk once more, and so did every one after that. `Resolve` runs
  synchronously on the single ingest goroutine for every ingested event,
  so this sat squarely on the fast path: measured at roughly 108us/call
  at the cap against 0.4us/call empty, enough sustained cost to back up
  the raw ingest channel and start silently dropping real router log
  records -- the tool failing at its one job, quietly, under exactly the
  conditions (an unauthenticated flood of source addresses, or simply a
  busy fleet) it exists to withstand. This is the same
  evict-to-exactly-the-cap defect commit 3d27200 fixed for
  `MACRegistry.pruneLocked` and `rules.Store.pruneLocked` (#285); the
  device registry was missed there because its map interleaves
  non-evictable configured devices with evictable discovered ones,
  which the earlier fix's shared `internal/evict` helper can't prune
  directly. `pruneLocked` now checks the registry's size against the cap
  in O(1) before doing anything else, and, once past it, evicts a batch
  below the cap rather than exactly to it, so a shed leaves headroom and
  the next new source is free. Configured devices are still never
  evicted.

- **A firewall log line's TCP-flags/ICMP-type field is now length-capped
  and stripped of control characters, like every other field mikroview
  extracts -- closing a gap that reopened #285's largest memory finding**
  (#369). That field comes from the parenthetical after `proto` in a
  RouterOS log line -- `proto TCP (SYN)`, `proto ICMP (type 8, code 0)`
  -- and it was the one extracted field the original clamp missed. A
  crafted line could put over 65KB into it alone, retained in every event
  slot, returned in the API's JSON, and quoted in any flag notification
  it triggers: the same **12.5GB resident at the documented 120MiB
  budget** overrun #285 fixed for the raw log line, reopened through a
  field the earlier fix's field-by-field list never named. Real values
  (`SYN`, `SYN,ACK`, `type 8, code 0`) are a few bytes long, so nothing
  genuine is affected.

- **A long log line arriving over syslog-over-TCP could turn into
  several garbage, undecoded events instead of the one real one it
  actually was** (#415). The TCP listener's read loop only recognised a
  message as continuing into the next read when the current one exactly
  filled its 64KB buffer -- but TCP promises nothing about how a message
  gets sliced into reads, so a message *smaller* than 64KB that still
  happened to arrive fragmented across several non-full reads (a TLS
  record boundary, ordinary segmentation under load) had each fragment
  handed to the parser as its own line. None of the fragments carry any
  framing of their own, so each produced noise in the live view and in
  detection rather than the one genuine record. Found concretely: a
  single ~65KB line over the real TLS listener produced 3 stray events
  where it should have produced 1. Fragmentation is a property of the
  network path, not of what was sent, so this could happen to any
  sufficiently long legitimate line -- a verbose NAT detail, a long
  address-list name -- crossing a segment boundary at the wrong moment,
  intermittently and with no pattern an operator could pin down. The
  read loop now reassembles by message framing instead: newline-
  delimited input is accumulated across as many reads as it takes and
  split on the delimiter itself, and RouterOS's undelimited bare
  messages (#202) are still recognised per message, resolved by a brief
  quiet period on the socket rather than by whether one read happened to
  fill a buffer. The existing 64KB per-message bound, and what happens
  when a line genuinely exceeds it, are unchanged.

## [0.2.0] - 2026-08-14

### Removed

- **`/api/detectors` and `/api/watchlist/entries`** (#407), replaced
  wholesale by one definitions surface (see Added below). Every route on
  both is gone -- `GET /api/detectors`, `PUT /api/detectors/{name}`,
  `GET|POST /api/watchlist/entries`, `PUT|DELETE
  /api/watchlist/entries/{id}`, and the promote/observing actions --
  with no alias, no dual reading, and no handler kept alive to return a
  friendlier error, per `AGENTS.md`. A stale caller gets a plain 404.

  The replacements, one for one: list/read a detector or an entry ->
  `GET /api/definitions` (and `GET /api/definitions/{id}`); toggle or
  scope a detector -> `PUT /api/definitions/{id}`; create/update/delete
  an entry -> `POST /api/definitions`, `PUT /api/definitions/{id}`,
  `DELETE /api/definitions/{id}`; promote/observing -> `POST
  /api/definitions/{id}/promote` and `.../observing`.

  Nothing is lost in the move, including on upgrade: every existing
  watchlist entry, every recorded observation and every promoted
  destination is carried into the definitions document on the first boot
  after upgrading, and the match log is untouched. The watchlist
  document is now a migration source only -- still read, never written,
  still carried in `-backup` -- and can be removed after one clean
  upgrade.

- **`GET /api/watchlist/matches`, renamed to `GET /api/matches`** (#407).
  Same query parameters (`mac`/`ip`/`since`/`until`/`limit`), same
  response, same access (any signed-in user, and reachable with a
  read-only API token). It is a query over the match log rather than
  anything to do with entries, and leaving one lone route behind on a
  prefix whose noun had been retired is the kind of half-removal
  `AGENTS.md` is about. Update any external correlation script's URL;
  nothing else about it changed.

- **`internal/watchlist.Store`** (#407) -- the second persisted document
  holding the same entries the definitions document already held. Not an
  operator-facing change beyond the routes above, but it is why the
  entry set now has exactly one home: an entry's enabled flag, scope and
  params lived on its definition while the entry itself lived somewhere
  else, and nothing structurally stopped the two disagreeing.

- **`spamhaus_edrop` as a blocklist source** -- Spamhaus merged EDROP into
  DROP on 2024-04-10, and the endpoint now returns only a "this list has
  been merged" comment with no ranges at all. mikroview had it
  **enabled by default** and fetched it daily, parsed zero entries, and
  logged that as a successful refresh -- so an operator saw a source
  switched on and apparently working while it contributed nothing.
  Coverage is unaffected (DROP absorbed EDROP's data years ago); what
  changes is that the product no longer advertises protection it was not
  providing. Removed wholesale per `AGENTS.md` -- a config still naming
  `spamhaus_edrop` gets the usual unknown-source error rather than a
  silent alias.

  `Blocklist.Refresh` now also warns when *any* feed fetches cleanly but
  yields no usable entries, so the next retired feed is noticed in days
  rather than years.

- **The plaintext syslog listeners** (#189): `listen.syslogUdp`,
  `listen.syslogTcp`, `internal/syslog/udp_listener.go`, and the
  plaintext `ListenTCP` entry point in `tcp_listener.go`, along with
  their config keys, env vars (`MIKROVIEW_LISTEN_SYSLOG_UDP`,
  `MIKROVIEW_LISTEN_SYSLOG_TCP`) and CLI flags (`-syslog-udp`,
  `-syslog-tcp`). Wholesale, per `AGENTS.md` -- no alias, no listener
  kept alive only to log a warning. Syslog over TLS (#188) is now
  mikroview's only syslog listener, and was shown to work repeatably
  against a real router first: sustained real traffic over an hour-plus,
  survives a mikroview container restart, and survives a full router
  reboot, all without manual intervention.

  RouterOS's `remote-protocol=tls` requires 7.18 or later, which is now
  the effective minimum RouterOS version for mikroview's whole setup
  guide, not just this listener.

  The syslog TLS listener is also no longer gated behind `tls.enabled`:
  it now loads/generates its own certificate independently, so a
  deployment that disables mikroview's own HTTP TLS (its own reverse
  proxy terminates TLS for real clients) doesn't lose syslog ingest as
  a side effect -- RouterOS connects to the syslog port directly, never
  through that proxy, so it needs a certificate to trust either way.

- **`store.maxEvents`** (#244), replaced by `store.maxMemory`: a memory
  budget (`"120MiB"`, `"500MB"`) rather than a raw event count, along
  with its env var (`MIKROVIEW_STORE_MAX_EVENTS` → `MIKROVIEW_STORE_MAX_MEMORY`)
  and CLI flag (`-max-events` → `-max-memory`). Wholesale, per
  `AGENTS.md` -- no alias, no dual reading of the old key. An event count
  meant something different by four or more orders of magnitude between
  deployments (MikroTik firewall rules do not log by default, so the
  rate mikroview actually sees is set entirely by which rules an operator
  turned logging on for) -- measured on one real instance, the old
  200,000 default held under three minutes against a configured 24h
  retention, invisible anywhere until someone went looking. A memory
  budget is the thing an operator can actually reason about across that
  spread: it's what they set on a container, and mikroview derives the
  rest and reports it back (`GET /api/stats`, and now the live view's
  toolbar directly). See `docs/configuration.md`'s "How events are
  stored" and CFG-0011/CFG-0012 for the full reasoning.

- **The Control Ports tab and `GET /api/critical-ports`** (#243),
  replaced wholesale by the watchlist (see Added below). The
  `flags.criticalPorts` config key is unchanged and still feeds the
  unrelated `critical_port` behavioral detector -- only the HTTP
  endpoint that re-exposed that same list for the now-deleted tab, and
  the tab itself, are gone. No alias, no dual UI, per `AGENTS.md`.

### Added

- **A Group option in the live view** (#341). A toolbar button, off by
  default, that collapses repeats of the same connection into one row
  carrying a count -- so a host retrying the same thing four hundred
  times costs one line instead of four hundred. Two connections count as
  the same when their source, destination, port, protocol and outcome
  all match, which is strict enough that nothing is merged that an
  operator would want to read separately. Nothing is discarded: the
  counts account for every event the ungrouped view would have shown,
  and clicking a grouped row opens it to reveal its events (the most
  recent 20, with the remainder stated rather than silently dropped).
  Rows belonging to an active flag carry a marker in both modes. The
  view keeps behaving exactly as it always has until the button is
  pressed, and the choice is remembered per browser.

- **A guided setup wizard for connecting a router** (#320). Menu →
  **Connect a router**, admin only. Every command comes out with your own
  values already in it — the address you are reaching MikroView on, the
  syslog port this instance actually listens on, and an ingest token the
  page creates for you — so there is nothing to fill in and no
  placeholder to leave behind by accident. Each step then tells you
  whether it worked, because every step ends with your router arriving at
  MikroView: the certificate download, the syslog connection, the first
  events, each pushed table. MikroView still never connects to your
  router. The first step checks that MikroView's certificate covers the
  address you are using, which is worth its own mention: getting that
  wrong otherwise shows up three steps later as a router-side error about
  name verification, when the fix is on MikroView's side.
  `docs/routeros-setup.md` remains the reference for what the wizard
  emits and why.

- **Ingest tokens can be created in the interface** (#326). The API
  tokens dialog previously made read-only tokens only, while the setup
  guide told you to create an ingest one there — so the documented path
  did not exist and only the `curl` alternative worked. Worse, a
  read-only token pasted into a router push script fails with a bare
  `404` and nothing anywhere says "wrong kind of token". The dialog now
  has a kind chooser and, for ingest, a list of the routers MikroView
  knows about; the token list shows each token's kind and router, so one
  can no longer masquerade under a misleading name.

- **The Watchlist can watch a whole address list from your router**
  (#274). If a firewall rule already scopes by an address list, MikroView
  suggests watching traffic from the addresses in it — and the entry
  follows the list as the router changes it, rather than freezing
  today's members. That matters because RouterOS edits these lists
  itself; an entry built from a snapshot would be wrong the first time
  it did.

  Only lists a rule actually references are suggested. A router has
  plenty of lists for routing and bookkeeping, and suggesting all of them
  would be noise — a rule referencing one is the operator saying that
  group matters.

- **A renewed certificate can be picked up without a restart** (#294).
  Send MikroView `SIGHUP` — `docker kill --signal=HUP mikroview` — and it
  reloads `tls.certFile`/`tls.keyFile` on both the HTTPS listener and the
  syslog listener. Certbot and cert-manager both have a deploy hook for
  exactly this.

  Previously MikroView read the certificate once at startup and never
  looked again, so anyone renewing automatically served an expired
  certificate until they happened to restart — and a router set to
  `check-certificate=yes` stops sending its logs at that point, which is
  the outage you would least want to find out about late.

  It does not watch the files and reload on its own, deliberately: it
  cannot tell a finished renewal from one still being written, and half a
  certificate is worse than an old one. A reload that fails leaves the
  working certificate in place rather than dropping to none.

- **You can change your own password from the interface** (#294). There
  was no way to do it at all before: it meant `-recover-admin-account`
  on the host, so anyone who suspected their password was known could do
  nothing about it themselves. **Menu → Change password.**

  Changing it also signs out everywhere else, immediately — that is the
  point rather than a side effect, since the other half of "someone has
  my credential" is "someone has my session". You stay signed in where
  you made the change. An account that signs in through your identity
  provider has no local password to change and does not see the option.

- **Sessions now have a maximum age** (#294): seven days from signing
  in, however often you use MikroView in between. `auth.sessionTTL` is
  an *idle* timeout, so a session used once a day never expired — a
  browser left signed in on a shared machine stayed valid indefinitely.
  Configurable as `auth.sessionMaxLifetime`; set it to `0` to go back to
  no ceiling.

- **The Watchlist tells you when an entry can never match** (#274). An
  entry showing no matches used to be ambiguous between "nothing
  happened" and "nothing here is even watching" — the second being a
  configuration mistake you had no way to see. Where MikroView can be
  certain, the entry now says so and what to do about it: either no
  firewall rule on any connected router has logging switched on, or your
  rules do log but none of them covers what that entry watches.

  **It stays quiet unless it is certain**, which is most of the time.
  This needs the optional router push (step 4 of the RouterOS setup) to
  say anything at all, and any rule it cannot read — one scoping by an
  address-list name, say — makes it stop claiming rather than guess. A
  wrong "this can never fire" hides a working entry, and a wrong "this
  looks fine" is worse than silence.

- **Routers can push whether a firewall rule actually logs, and which
  addresses it matches** (#274). The filter-rule push gained three
  fields: `log`, `dstAddress` and `srcAddress` — what the check above
  reads.

  **Update MikroView before you update the push script on your routers.**
  MikroView refuses a push containing a field it does not recognise
  rather than ignoring it, so a router sending the newer script to an
  older MikroView gets a `400` and stops pushing. The other order is
  safe. See [docs/routeros-setup.md](docs/routeros-setup.md).

- **`THIRD-PARTY-NOTICES.md`, embedded in the binary and served at
  `GET /api/third-party-notices`** -- the copyright notices and licence
  texts of every Go module statically linked into mikroview and every
  frontend package bundled into its embedded assets. MIT, BSD-3-Clause,
  ISC and Apache-2.0 each require those notices to accompany a *binary*
  distribution, and Apache-2.0 s4(d) requires any `NOTICE` file to be
  passed along; mikroview previously shipped none of it. Because the
  runtime image is distroless -- the binary is the entire artefact -- the
  notices are compiled into it and linked from the About dialog, so a
  user of a running instance actually receives them.

  Generated by `tools/licenses/generate-notices.mjs` and verified in CI,
  rather than hand-maintained: a notices file nothing checks is wrong the
  first time a dependency changes and silently stays wrong. Same
  "record the obligation as something that fails" approach as
  `injection_sinks_test.go` and `internal/api`'s `authzMatrix`.

- **Spamhaus attribution is retained rather than discarded at parse
  time.** Spamhaus's DROP terms require that credit be given and that the
  list's date and (c) text "remain with the file and data". That text
  lives in the feed's leading `;` comment block, which the parser threw
  away; it is now kept alongside the ranges it describes and logged on
  every refresh.

- **The watchlist**, replacing the old Control Ports tab (#243): a
  persisted, admin-managed entry set (`internal/watchlist`) with two
  matching modes -- **record**, "watch attempts against these ports,"
  generalising Control Ports' client-side-only logic to run server-side
  against every ingested event; and **invert**, "this device should only
  ever reach these destinations," which starts a new entry in an
  observe state (nothing fires, candidate destinations are recorded for
  review), lets the operator promote what's expected, and only then
  starts treating anything else as a real match. Matches are persisted
  (`internal/matchlog`, append-only, fsync per write) so they survive
  both the in-memory event ring wrapping and a mikroview restart --
  unlike Control Ports, which only ever saw whatever was still in the
  browser's own capped, volatile event buffer. Matching runs on an async
  evaluation worker mirroring `internal/detect.Detector`'s own
  queue/drop/recover pattern, so a slow or backed-up match evaluation
  never delays store insertion or WebSocket broadcast on the single
  ingest goroutine -- the same failure mode issue #221 already
  demonstrated on the equivalent detection path.

  Managed end to end: an HTTP API (entry CRUD, promote, observe toggle,
  and a windowed match query reachable via a read-only API token) and an
  admin-only **Menu → Watchlist** page for creating entries, reviewing
  an inverted entry's observed candidates, promoting them, and viewing
  an entry's recent matches inline.

  New config: `watchlist.storePath`, `watchlist.matchLogPath`,
  `watchlist.matchLogCapacity` (CFG-0040/CFG-0041), see
  `docs/configuration.md`'s "Watchlist" section.

- **Watchlist entries suggested from pushed router data** (#243 slice
  5): named DHCP leases and ports an existing firewall rule already
  drops or rejects are generated into `internal/suggest`'s candidate
  pool automatically in the background, so there's something to react
  to rather than a blank page. Every candidate is one of three states,
  never a plain accept/reject -- **undecided** (the default),
  **accepted** (a real watchlist entry now exists for it), or
  **hidden** (declined, reversible only by deliberately undoing it from
  the Hidden view; it never reappears on its own). Accepting a device
  suggestion always starts observing with nothing pre-approved, the
  watchlist's own safe default. An accepted suggestion whose original
  reason later disappears (the rule changed, the lease expired) is
  flagged **stale** with a hard-to-miss highlight rather than silently
  reverted. A confirm-gated **"reset everything"** wipes the whole
  watchlist and regenerates suggestions from scratch.

  New admin-only **Menu → Suggestions** page and
  `GET/POST /api/suggestions/...` API. New config:
  `watchlist.suggestionsStorePath`, see `docs/configuration.md`'s
  "Suggested watchlist entries" section.

  `docs/routeros-setup.md` gained the two push-script blocks
  (`dhcp-lease`, `arp`) this feature's device suggestions actually
  depend on -- previously only documented as a reference table row,
  never given as code to paste in, so following the setup guide as
  written produced zero device suggestions no matter how the feature
  itself was configured. Verified against a real RouterOS 7.23.3
  router, including one real surprise: a lease with no client-reported
  hostname yet serializes `host-name` as JSON `null` rather than
  omitting or erroring on it, which MikroView already handles the same
  way it handles an unset `dst-port`.

- **An optional Postgres backend for every persisted store** (#131),
  including accounts: separation between the mikroview host and its
  persisted state, so that compromising the host no longer means
  reading a plaintext file to get every account's data. One shared blob
  table (`store_blob`) holds the same JSON document the file backend
  writes today, per store, with an optimistic-concurrency version
  column -- see `docs/decisions/postgres-backend.md` for the six
  decisions this left open and why. Existing JSON files are migrated
  byte-identically into Postgres on first boot with it configured, and
  left on disk afterward rather than deleted, so reverting is "remove
  `postgres.dsnFile` and restart" rather than an irreversible choice.
  New config: `postgres.dsnFile` -- deliberately no inline `postgres.dsn`
  or CLI flag, since a DSN carries a password. See
  `docs/configuration.md`'s "Postgres (optional)" section.

- **The watchlist match log now has a Postgres backend** (#243 slice
  6): a dedicated, indexed `match_log` table rather than a row in the
  shared document table every other Postgres-backed store uses -- see
  `docs/decisions/postgres-backend.md` §1a for why that doesn't reopen
  the "one blob table" decision. No record-count ceiling on Postgres,
  unlike the file backend; bounded by age instead
  (`watchlist.matchLogRetention`, 7 days by default), enforced by an
  hourly background purge. One asymmetry from every other store: an
  existing `matchlog.jsonl` is **not** migrated when Postgres is
  configured (its append-only format doesn't fit the byte-identical
  migration path the rest of the backend uses) -- it starts empty on
  Postgres, and the startup log says so plainly rather than leaving
  missing history to be discovered. New config:
  `watchlist.matchLogRetention`.

- **Tor and VPN network-class matches now reinforce an already-raised
  flag's confidence** (#114), direction-aware: only a classified source
  reaching *into* your network counts, never your own outbound traffic
  through a VPN or Apple Private Relay. Datacenter and privacy-relay
  matches stay display-only, as measured in #114's research: the broad
  datacenter/cloud lists alone cover more than one in ten routable IPv4
  addresses, so scoring on them would fire constantly on ordinary
  traffic (Google Public DNS, Akamai edge, every Apple Private Relay
  user). A match never raises a flag by itself, only reinforces one a
  behavioral detector already raised — the same floor-only contract
  every other reputation signal in mikroview follows. Whitelisting a
  trusted VPN/VPS uses the existing flag-exclusion tools; no new
  suppression mechanism was added.

- **New `netClass` source: `apple_private_relay`**, Apple's official
  Private Relay egress range list, on by default alongside `x4b_vpn`.
  Not a cosmetic addition -- X4BNet's VPN feed pulls the same Apple
  ranges in via their own build pipeline, so without an authoritative
  source of the same ranges taking priority, an iPhone or Mac's ordinary
  Private Relay traffic would classify as a "known VPN exit," which
  #114's research called out as the single false positive that mattered
  most for a home-network product.

- **`POST /api/ingest/routeros`** (#186 step 3), the RouterOS push-ingest
  endpoint. Reachable only with an ingest token (#186 step 1) -- there is
  no session-based path to it at all, structurally the same "separate,
  minimal mux" guarantee the existing read-only API tokens have, just
  pointed the other way: an ingest token can reach nothing else, and
  nothing else can reach this. Payloads are strictly validated
  (`internal/ingest`, #186 step 2) and rejected whole on any problem,
  rate-limited per token (120 requests/15 minutes, sized around one
  multi-page, multi-kind push rather than a single request), and every
  accepted push is audited by device, recording only its shape (kind,
  page, record count) -- never the pushed content itself.

- **Pushed router state is applied** (#186 step 4): host names and the
  rule/NAT tables. A validated push lands in a new in-memory-only store
  (`internal/routerstate`), keyed by the ingest token's own device --
  never by anything the payload claims about itself.

  **Host names**: a DNS static entry, DHCP lease hostname, or WireGuard
  peer comment pushed by the router now names that address everywhere
  mikroview displays one. RouterOS always wins -- a router-pushed name
  out-ranks a UI-set entity label and the config map for the same
  address, so names in mikroview always match RouterOS with no drift and
  no reconciling. The mikroview-side label isn't destroyed, just
  shadowed: manage router-known hosts in RouterOS, and hand-made labels
  for anything the router doesn't name simply persist (and resurface if
  the router stops naming a host).

  **Rule and NAT tables**: `GET /api/routeros/{device}/rules` and
  `.../nat` serve the pushed tables in RouterOS's own display order,
  reading only mikroview's local store -- nothing ever contacts the
  router. Event-to-rule resolution goes through the operator's
  `log-prefix` only (the ordinal never appears in a log line), and a
  shared prefix honestly returns every matching rule rather than
  guessing at one.

  In the UI, event rows grow a lookup button beside the rule and NAT
  cells -- the same shape as the IP/port investigate buttons. The rule
  popover shows every pushed rule carrying that row's log-prefix, with
  its RouterOS ordinal ("go look at rule 7 in RouterOS"), comment,
  chain, action and src-address-list; the NAT popover shows the whole
  numbered NAT table, since a log line carries the translation result,
  never which rule performed it. Three states are kept honestly
  distinct: no table pushed by this device yet, a table with no rule
  carrying this prefix, and the matches themselves.

  **Structurally incapable of affecting detection**: the store is
  in-memory only (a restart costs one push interval of enrichment,
  nothing more -- and there is nothing to redact from a backup because
  it is never in one), and a build-failing test forbids any import edge
  between it and the flags/detect machinery, in both directions. Pushed
  data can name things and fill tables; it cannot raise, lower, clear
  or suppress a suspicion signal.

- **Syslog over TLS** (#188), `listen.syslogTls` (default `:6514`, RFC
  5425's port), accepting RouterOS's `remote-protocol=tls`. It presents
  the same certificate the HTTPS listener already uses -- the router
  already imports mikroview's generated CA to verify HTTPS ingest, so
  this is that same trust step, not a second one -- and is only started
  while `tls.enabled` is true, since there's no certificate to present
  otherwise. Implementation-wise it's a `tls.Listener` wrapped around the
  same `ServeTCP` the plaintext TCP listener already uses, so the
  connection cap, per-source cap, idle timeout, and RouterOS's
  no-newline framing (#202) all apply unchanged.

  This buys confidentiality for log traffic on the wire and mikroview
  authenticating itself to the router. It does **not** authenticate the
  sender: RouterOS's logging action has no client-certificate option
  (verified against a real router -- see
  `docs/decisions/routeros-ingest-spike.md`), so anything able to reach
  the port can still connect and inject log lines, exactly as with the
  plaintext `syslogUdp`/`syslogTcp` listeners, which stay on alongside
  this one (their removal is #189, deliberately deferred until this
  ships and is proven against a real router).

- **A live abuse-check button on flag cards** (#213). Raw events aren't
  persisted, so an old or cleared flag often has nothing left in the
  live view to click into — this reuses the existing
  `IpInvestigateButton`/`IpLookupPopover` path wholesale (no new
  backend, already cached and rate-limited) to answer "what does this
  IP look like now" without leaving the page. Additive only: the
  frozen reputation snapshot captured at raise time is unchanged, and
  still answers "what did it look like when it fired". Shown for every
  flag type with a real IP-shaped target; `device_silence` is
  explicitly excluded even though an auto-discovered device's ID can
  itself be IP-shaped, since that flag identifies the device that went
  quiet, not a source worth threat-checking.

### Changed

- **Selectable 1/2/3-column layout for the Flags page** (#199),
  persisted per browser. 2 and 3 columns switch to a compact card
  variant — a truncated one-line detail, the split Clear button flowing
  full-width below the content instead of floating in a fixed-width
  corner — rather than forking the card markup per density. Below the
  shared 700px mobile breakpoint the grid collapses to 1 column and
  cards revert to their full, non-compact detail regardless of the
  stored setting, which itself is left untouched by the floor.

- **"Clear all" and a split Clear button on the Flags page** (#198). A
  new Clear all button above the active list clears every active flag in
  one request — click-again red "Confirm" is the safeguard against an
  accidental single click, not a modal — via a new
  `POST /api/flags/clear-all` endpoint, one audit entry per call rather
  than one per flag. Regular clears only; it can never create a
  permanent exclusion. Each flag's own Clear button is now a split
  control: the main segment is unchanged, and its arrow segment (admin
  only) opens "Permanently clear" (renamed from "Clear, never flag
  again"), keyboard-accessible (focus, Enter to open, Tab to the item,
  Escape to close).

- **Permanent exclusions moved to their own page** (#207), reachable
  from the menu alongside Detectors/Entities/Audit log. Reaching and
  reviewing exclusions underneath a potentially large active-flags list
  was a pain; the new Exclusions page adds a count and a filter by
  detector type and target. A pointer stays where the section used to be
  on the Flags page. No backend changes -- it's a client-side filter
  over the existing `GET /api/flags/exclusions` /
  `DELETE /api/flags/exclusions/{id}` endpoints.

- **Appearance is a standalone toolbar control again, and Export moved
  into the menu** (#137). #73's inline-vs-menu split filed theme and
  colorway switching under "everything else" and buried it two clicks
  deep, while Export — an occasional, deliberate action — held an inline
  toolbar slot. The two are now where that split should have put them:
  Appearance one click away on every view at both breakpoints (a bottom
  sheet at phone widths, same as the menu), and Export in the menu on
  desktop as it already was on mobile.

### Changed

- **The stored copy of a raw log line is now capped at 2KiB** (#285).
  MikroView keeps each firewall log line exactly as the router sent it,
  so you can check what it shows against what arrived. Nothing bounded
  that, though, beyond the 64KiB a syslog message may be -- while the
  documented memory budget (~120MiB for 200,000 events) assumed an
  ordinary line. Both could not be true: filled with 64KiB lines, the
  same buffer holds **12.5GB**, and nothing has to log in to send them.
  Real RouterOS lines run 150-400 characters, so 2KiB is about five
  times the longest genuine one and truncation only ever hits input a
  real router does not produce. A row whose line was cut says so on
  hover and in a CSV export, rather than presenting a shortened line as
  though it were verbatim. The per-event cost figure rises from 616 to
  624 bytes, which is the one field this needed.

- **Routine router pushes are no longer written to the audit log**
  (#285). Every push recorded a row, a push script runs every 15-30
  minutes, and the log keeps the most recent 10,000 entries -- so one
  ingest token produced 11,520 rows a day and pushed out the entire
  record of admin actions (accounts created, tokens issued, the admin
  role transferred) in about 21 hours. A successful scheduled push is
  not an accountability event; what it erased was. MikroView now records
  the first push of a kind from a device, a push starting to fail or
  recovering, and a periodic heartbeat -- and applies the same rule to
  refusals, since those are cheaper for an attacker to produce than
  valid pushes.

- **Syslog connection slots are now reserved for the routers you
  declare** (#285). The listener holds 256 connections with 8 per source
  address, so 32 addresses filled it -- easy for one host with a routed
  IPv6 range -- and a real router connecting afterwards was accepted and
  immediately dropped, its log lines never arriving. A total monitoring
  blackout whose only trace was a repeated line in the container log.
  A quarter of the pool is now held for routers listed under `devices:`
  in `config.yaml`, the same protection configured devices already get
  elsewhere, and the live view shows a warning when one of yours has
  been turned away. Declaring no devices reserves nothing, since holding
  capacity back for nobody would only shrink the pool.

- **The HTTP-to-HTTPS redirect no longer trusts the address it was
  asked for** (#283, #284). To build the redirect MikroView reused the
  address the request claimed to be for, without checking it, whenever
  `tls.hosts` was unset -- which is the shipped default. Someone able to
  send a hand-crafted request could get MikroView to reply "go to
  https://somewhere-else". The code had a check for exactly this, with a
  comment saying so, against a list that was empty out of the box.
  MikroView now works out its own valid addresses (its hostname and the
  addresses it is listening on) when you have not listed any, so the
  protection works with nothing configured and reaching MikroView by
  bare IP keeps working.

### Fixed

- **Upgrading no longer leaves the browser showing the previous
  version's interface** (#347). MikroView is installable as a web app,
  which means a service worker keeps a copy of the interface so it opens
  instantly. The server never told browsers how long to keep that copy,
  and a browser left to guess can hold on to the file that detects new
  versions for up to 24 hours — so an operator who pulled a new image,
  restarted, and reloaded could be served the old interface for the rest
  of the day, with no way to tell from inside the app that anything was
  stale. Reported after it cost an hour of hunting for a container
  problem that did not exist: the server was correct and said so, and the
  browser was quietly ignoring it. Files whose names change with their
  contents are still cached indefinitely, so this costs nothing on load.

- **Typing `host:8080` into a browser now works** (#325). MikroView
  usually gets one published port on a host where 80 and 443 belong to
  something else, and a browser given an address with a port tries plain
  HTTP first. That arrived at the encrypted port and produced a bare
  error page. It is now answered with a redirect to the same address over
  HTTPS. Nothing is ever served unencrypted.

- **TLS connection failures are explained instead of quoted** (#321). A
  phone or router that refuses MikroView's certificate produced a line
  like `remote error: tls: unknown certificate`, repeated every few
  seconds by the client's own retries — accurate, unreadable, and enough
  of it to bury anything else. The line now says who rejected whom and
  what to do about it, keeps the original error at the end, and repeats
  at most once a minute per cause with a count.

- **A quiet flood could fill the log** (#322). Rejected syslog
  connections were logged one line per attempt on a port that takes no
  credentials, so anyone able to reach it could write to the log at
  connection speed; a client disconnecting mid-response was logged as a
  warning, which a phone locking its screen does routinely; and once the
  watchlist match log filled, every subsequent match logged the same
  failure again. All are now rate-limited with a running count.

- **An address-attribution feed could freeze permanently** (#324). The
  check that rejects a suddenly-oversized feed compared address counts
  that could overflow: a feed carrying wide IPv6 ranges — Apple Private
  Relay does — reported a nonsensical total, and every later refresh then
  looked like a huge jump and was rejected as possibly poisoned. The feed
  silently kept its first copy for good while the log reported success.
  Counts now saturate instead of overflowing, and are printed in a form a
  person can read.

- **A router declared without an `id` shared an identity with every
  other one** (#332). A device's `id` decides which router pushed state
  belongs to and what an ingest token is allowed to speak for, but it was
  never validated, and the documented examples omitted it — so following
  the documentation produced devices that were indistinguishable
  internally, and two of them broke the token dialog outright. An unset
  `id` now defaults to the router's own address, duplicates and
  misleading values are refused at startup (CFG-0032, CFG-0033), and the
  documentation says what the field is for.

- **MikroView checks the database ran the schema changes it thinks it
  did** (#294). It recorded which schema versions had been applied but
  never what they contained, so anyone able to write to that one table
  could claim a version and MikroView would report "up to date" and run
  against a schema it had never seen. Each schema change now records a
  fingerprint as it is applied, checked on every start. A mismatch stops
  startup rather than guessing at the shape of your data.

  Existing databases are unaffected: rows written before this have
  nothing to compare and are simply not checked, rather than treated as
  suspicious.

- **Restoring an older database backup can no longer bring deleted
  accounts back** (#294). MikroView copied your JSON files into Postgres
  on the first move, but it re-checked on *every* start — so restoring
  the database to a snapshot from before a store was filled, with the
  original files still on the data volume, copied them straight back in.
  A deleted account and its password came back, with a single line in the
  log as the only sign. The one-time move now happens once and never
  again.

  If a first migration is ever interrupted part-way, MikroView says so
  loudly and tells you how to finish it deliberately. It will not guess:
  an interrupted migration and a restored-from-backup database look
  identical from the inside, and guessing wrong is what caused this.

- **A single sign-on issuer written without `https://` is now checked
  properly** (#267). MikroView refuses multi-tenant providers, and that
  check read the hostname — which is empty for a scheme-less string, so
  `login.microsoftonline.com/common/v2.0` passed a check meant to refuse
  it. Setup would have failed later at provider discovery, but a check
  that answers "fine" because it could not read its input is the wrong
  shape.

- **A router with no NAT rules no longer shows an empty box** (#267).
  The rule lookup said so when a pushed table contained no matching
  rule; the NAT lookup had no equivalent message, so a router that has
  pushed its NAT table and simply has no NAT configured showed nothing
  at all, with a footnote explaining how to read rules that were not
  there.

- **Creating a named entity now answers `201`, not `200`** (#267),
  matching every other create endpoint. `POST /api/entities` both
  creates and replaces, and always answering `200` left a caller unable
  to tell which had happened. A replace still answers `200`.

- **Four single sign-on access-policy settings can now be set from the
  environment** (#267): `MIKROVIEW_OIDC_ALLOWED_GROUPS`,
  `MIKROVIEW_OIDC_GROUPS_CLAIM`, `MIKROVIEW_OIDC_ALLOWED_EMAILS` and
  `MIKROVIEW_OIDC_ALLOWED_EMAIL_DOMAINS`. A deployment keeping its OIDC
  block in the environment could previously say who its provider was but
  not who was allowed in.

- **Two named entities can no longer overwrite each other** (#267).
  Entities were stored under `type + ":" + key`, and both parts can
  contain colons — an IPv6 address is a perfectly ordinary host key — so
  `("host", "2001:db8::1")` and `("host:2001", "db8::1")` landed on the
  same key and one silently replaced the other. They are now kept apart.
  The entity type also gets the same check for control characters that
  the key, label and tags already had.

- **MikroView regenerates its certificate if the authority behind it is
  lost** (#267). If `ca.crt` or `ca.key` became unreadable while the
  certificate files survived, MikroView created a fresh authority and
  carried on serving the old certificate — a pair that validates against
  nothing, so every browser and router that had trusted the original
  failed with a certificate error and no other clue. It now checks that
  the stored certificate was signed by the authority in use, and issues
  a new one if not.

- **A Pushover message is no longer cut mid-character** (#267). Long
  batches were trimmed by byte count, which can split a multi-byte
  character and leave invalid text. Trimming now stops at a character
  boundary.

- **`-transfer-admin` no longer names the admin before you prove a
  recovery key** (#267). It printed "Admin is currently ..." as its first
  action, so anyone able to run the binary learned who the admin is by
  starting the command and pressing Ctrl-C — despite the code's own
  comment two lines below stating the key is asked for first precisely
  so that cannot happen. It now asks first and names the account once the
  key is verified. `-recover-admin-account` still names it up front,
  deliberately: it has to say which account it cannot help with when
  that account signs in through your identity provider.

- **A mistyped filter in an API request is now refused instead of
  silently ignored** (#267). `GET /api/events` and `GET /api/audit`
  accepted a malformed `since`, `until`, `limit`, `port`, `around`,
  `window` or `sinceId` and returned `200` with the filter simply not
  applied — so a caller with a typo got *everything* while believing
  they had asked for a window. In a tool whose job is showing you what
  happened in a window, that is the misreading that matters. Both now
  answer `400` and name the parameter, which is what
  `GET /api/watchlist/matches` already did; the three took the same
  parameters and disagreed about this. An absent parameter still means
  "no filter", unchanged.

- **`-validate-config` now checks your single sign-on settings** (#267).
  It performed no OIDC validation at all, so a block missing
  `publicBaseUrl`, or `clientId`/`clientSecret`, or pointed at a
  multi-tenant provider MikroView refuses, passed cleanly — and the
  first sign anything was wrong was the SSO button not being there. New
  CFG-0060, CFG-0061 and CFG-0062. They are warnings, not errors:
  MikroView still starts and local login still works, because taking a
  deployment down over a half-configured optional integration would be
  worse. `-validate-config` exits non-zero on warnings, so a pipeline is
  still told.

- **A rule filter that stops being usable mid-stream now says so**
  (#267). If a regex filter became unevaluable once matching events
  started arriving, the live view kept showing the last match set it had
  worked out — stale and wrong, with nothing to say the filter was no
  longer being applied. Reading a filtered view as complete when it is
  not is the exact misreading this product exists to prevent.

- **Clicking the logo returns you to the live view** (#267), as does a
  Live view entry in the menu. Previously the only way back was to click
  whichever view button you had used to leave it.

- **Failed actions now say so instead of looking like nothing happened**
  (#267). Removing a watchlist entry, turning observe mode on or off,
  promoting a destination, removing a named entity, clearing a flag,
  clearing all flags, permanently clearing one, and removing an
  exclusion all reported nothing when they failed. The row reappeared or
  simply stayed, which reads as the button not having worked rather than
  as an error — and in several cases it was an unhandled promise
  rejection that only the browser console would ever have shown you.
  Each of these now shows the reason, the same way the forms next to
  them already did.

- **Signing out no longer looks successful when it failed** (#267).
  `logout` was the one action that ignored the server's response
  entirely. You are still signed out locally either way — being left
  looking signed in would be worse — but if the server did not confirm
  it, MikroView now says so, since the session may still be live.

- **The live view no longer briefly claims to be disconnected after a
  fast sign-out and back in** (#267). Closing a WebSocket reports the
  closure asynchronously, so the old connection's "closed" arrived after
  the new one was already up, overwriting the indicator and scheduling a
  reconnect that was then abandoned. Handlers now ignore a connection
  that has been superseded.

- **A regex rule filter no longer switches itself off under load**
  (#267). Two overlapping match requests shared one background worker's
  reply handler, so the earlier one could never be answered and gave up
  reporting "too slow" — which drops the filter and shows every event,
  precisely when a busy feed makes filtering matter most. Replies are
  now matched to their own request.

- **`search_path` in a Postgres connection string is honoured again**
  (#273). Pinning the schema so nobody could shadow MikroView's tables
  (#285) was implemented by forcing it to `public`, which also overrode
  an explicit `?search_path=...`. An operator keeping MikroView's tables
  in a schema of their own got `public` regardless, with nothing to say
  so. It is now pinned to what the connection string asks for, falling
  back to `public` — the protection is unchanged, since the schema is
  still what MikroView sets rather than what the role happens to default
  to. Documented under "Which schema the tables go in".

- **ICMP events are read correctly, and are no longer invisible to the
  watchlist** (#273). RouterOS puts a comma after the connection state on
  a TCP log line but not on an ICMP one, and MikroView split the line on
  commas. So for every ping and every unreachable message, the protocol
  came out blank and the connection state came out as the text
  `new proto ICMP (type 8, code 0)`.

  The visible half was a blank Protocol column. The half that mattered:
  MikroView only considers an event for the watchlist when its connection
  state is new (or absent), and that text is neither -- so **no ICMP
  traffic ever reached the watchlist**, including the "this device should
  only ever talk to X" entries whose entire job is noticing a device
  reaching something it should not. Reading the connection state now
  stops at the state itself and hands anything RouterOS appended to it
  back to the normal field handling, so this holds for whatever else a
  future release appends there too.

  Two knock-on effects worth knowing about, both of them the intended
  behaviour rather than new behaviour. Logged ICMP now counts toward a
  host's activity baseline, so a host that pings a lot looks busier than
  it used to -- it always should have. Port-scan and critical-port
  detection are unchanged: both ignore events with no destination port,
  which every ICMP event is.

- **A watchlist entry whose MAC address you typed in lowercase now
  matches** (#273). RouterOS writes MAC addresses in upper case
  (`52:55:0A:00:02:02`), both in its firewall log lines and in the ARP
  and DHCP tables it pushes. MikroView compared them exactly, so an
  entry you set up by typing the address the ordinary way --
  `52:55:0a:00:02:02` -- never matched anything that device did, and
  looking its matches up by that address returned nothing even when
  there were some. Neither failure said anything: the entry looked
  configured and quietly did nothing. Matching now ignores case, the
  same way MikroView's device registry already did. Stored records keep
  the router's own spelling, since they are evidence.

  Found by running MikroView against a real RouterOS router rather than
  against generated log lines -- every example in this project writes
  MACs in lower case, so nothing that fed itself its own test data could
  have shown this.

- **Terminal escape sequences from a syslog line no longer reach saved
  flags or notifications** (#285). Every field MikroView reads out of a
  firewall log line is chosen by whoever sent it, and those fields become
  a flag's target and detail -- which are then written to `flags.json`
  and the watchlist match log, and sent in email and Pushover messages.
  They were length-capped but never checked for control characters, so a
  crafted line could put an ANSI escape sequence somewhere a terminal
  would execute it, for example on `cat flags.json`. MikroView already
  had the function for this and was applying it only to usernames. It is
  now applied once, where fields are read, rather than at each place they
  end up -- a destination is easy to add and easy to forget. The raw log
  line itself is deliberately left byte-for-byte as the router sent it,
  since comparing against it is the reason it is kept.

- **A CSV export can no longer smuggle a formula into a new row**
  (#285). A cell containing a bare carriage return was written unquoted,
  and a spreadsheet reading classic-Mac line endings treats that as the
  end of a record -- so text after it started a new row, and the first
  cell of a new row never went through the formula-neutralising step.
  The payload has to avoid quotes and commas to reach this (anything
  containing them was quoted already), which the classic
  command-execution form does. Carriage returns are now quoted like every
  other separator.

- **A webhook notification will no longer follow a redirect to another
  host** (#285). MikroView supports putting a credential in a custom
  header, because that is what ntfy, Home Assistant and n8n each expect.
  Go strips the standard `Authorization` and `Cookie` headers when a
  redirect crosses hosts but not custom ones -- so the header most likely
  to hold your secret was the one being forwarded. Redirects within the
  same receiver are still followed; anything else fails the send with a
  message saying why. MikroView also now warns at startup if the webhook
  URL is plain `http://`, since flag contents and that header cross the
  network in the clear.

- **Asking the match log for one record no longer builds all of them**
  (#285). `GET /api/watchlist/matches` loaded every record for the
  requested device into memory before applying the limit -- 237 MB and
  1.9 seconds to return a single record from a large log -- and it is
  reachable with a read-only API token and no rate limit. It now reads
  only what it needs to order the results, then fetches the full
  contents of just the records being returned.

- **One router can no longer name hosts on another router's traffic**
  (#285, #283, #284). Names pushed from RouterOS -- DNS static entries,
  DHCP lease hostnames, WireGuard peer comments -- were applied
  deployment-wide rather than to the router that pushed them. The
  holder of one router's ingest token could therefore label any address
  in the world, including one under active attack seen through a
  completely different router, and a single WireGuard peer allowing
  `0.0.0.0/0` became the catch-all name for every otherwise-unlabelled
  address. That contradicted the one-router blast radius the ingest
  token exists to provide and states in its own documentation. Without
  any attacker involved, two independently-administered routers both
  using `192.168.1.0/24` cross-contaminated each other's displayed
  names.

  Every other router-pushed table -- filter rules, NAT rules, DHCP
  leases, ARP -- was already scoped per device, and had a test saying
  so. Host names were the one exception, and the existing test only ever
  used a single router, so nothing exercised the gap. Found
  independently by two reviewers and reproduced by a third.

  If you monitor one router, nothing changes. If you monitor several,
  the `device` named on each ingest token must match that device's `id`
  in `config.yaml` -- which is already required for the rule and NAT
  table lookups to work, so in practice it already does. Labels you set
  inside MikroView are unaffected: they are yours, not a router's, and
  stay deployment-wide.

- **A flood of made-up MAC addresses or rule names can no longer grind
  ingestion to a halt** (#285). Three in-memory indexes are keyed on
  something whoever is sending syslog gets to choose -- the source MAC,
  the firewall rule label, and the rule leaderboard behind the stats
  panel. Each was capped, but the cap was enforced by trimming back to
  exactly the limit, which leaves the index full, so the next new value
  overflowed as well and re-ran the whole scan -- for every event
  thereafter. Measured on the old code: 1,529 ns per event became 16-21
  ms once the MAC registry was full, taking ingestion down to roughly 47
  events a second, and the registry is saved to disk so it came back
  poisoned after a restart. mikroview now sheds a batch and leaves
  headroom, so the cost is spread over the next several thousand events
  instead of being paid on each one. The same treatment mikroview
  already applied to its detectors, now shared rather than re-derived.

  The rule leaderboard had no cap at all: 500,000 made-up rule names cost
  161 MB of memory, permanently displaced the real rules from the "top
  rules" list, and sorting that list held the lock ingestion needs --
  measured at 306 ms per stats request with ingestion blocked for 301 ms
  of it. It is now bounded like the others, keeps the rules that actually
  fire, and the sort no longer holds anything ingestion needs.

- **The login rate limiter now enforces its own memory cap** (#285). The
  4,096-key ceiling was applied when recording a failed login but
  silently skipped on the path an unauthenticated request reaches first,
  because the pruning step created the entry it was about to check for.
  200,000 requests from varying source addresses left 200,006 tracked
  keys and 22.7 MiB retained. The limiter also now forgets a key
  entirely once its attempts age out, instead of keeping an empty entry
  per source address forever.

- **A flood of flags no longer pushes out the alert that matters**
  (#285). At its hard ceiling the flag store shed the *earliest-raised*
  flag first -- which is the first flag of a real incident, the single
  most valuable thing it holds. Since flag targets come from
  unauthenticated syslog, 5,001 junk "new device" flags (about 600 KB,
  7 ms) were enough to erase a genuine alert permanently. Reviewed
  (cleared) flags are still shed first; among the rest mikroview now
  keeps the ones a detector has re-fired for, since a real incident
  re-fires and junk fires once. A bounded store under an unbounded flood
  still has to drop something, so dropping an unreviewed flag is now
  logged with a running total rather than happening silently.

- **Two concurrent writers can no longer corrupt a store document**
  (#285). Every writer shared one temporary filename (`<store>.tmp`),
  written with a truncating open rather than an exclusive one, so two
  overlapping saves landed in the same file and the rename published a
  byte mixture of both payloads. Measured on the old code: 12 of 300
  concurrent write pairs left the document as invalid JSON *after both
  writers had finished* -- settled corruption, not a transient. For the
  accounts store that meant a total lockout, since mikroview
  deliberately refuses to start on an unreadable accounts document
  rather than treat it as a fresh install. Two writers at once is the
  documented recovery workflow (`docker compose exec ...
  -recover-admin-account` against a running server), not a contrived
  case. Each writer now gets its own exclusively-created temporary file,
  and the write is flushed to disk before the rename and the directory
  after it, so "atomically replaced" now also holds across a power loss.

- **A stalled database no longer takes authentication down with it**
  (#282). Every authenticated request, every login and every
  registration attempt re-read the accounts document with no deadline.
  If Postgres stopped answering while its connection stayed open -- a
  network blackhole, a long lock wait, an overloaded server -- each
  request permanently consumed a goroutine and a pooled connection, and
  the HTTP write timeout did not release them. Once the pool was
  exhausted every further request blocked too, including the login an
  operator needed in order to diagnose it, and nothing recovered until
  the database came back. The staleness check is now bounded by a
  five-second deadline, and concurrent callers share a single check
  instead of each opening their own, so an outage costs one connection
  rather than one per request and the server keeps serving from memory
  throughout. On Postgres the check now also asks only for the version
  rather than pulling the whole accounts document back on every request.

- **Autoscroll off now holds the live view still** (#232), rather than
  only skipping the jump-to-bottom. The rendered window is a sliding
  slice of the most recent 800 events, so once the buffer passed that
  cap rows kept falling off the top as new ones arrived regardless of
  the toggle -- the page scrolled itself out from under you, which is
  what the toggle was supposed to prevent. Switching Autoscroll off now
  freezes the event pool, and filters still narrow and widen within what
  was frozen, so an event arriving after the freeze can never appear no
  matter what you do to the filter. Distinct from Pause, which also
  halts the age-based display cutoff and detection bookkeeping; this
  only stops what is on screen from moving.

  The freeze survives navigating to another view and back, and the
  Control Ports table -- which has no Autoscroll control of its own --
  is no longer frozen by the live view's toggle.

- **Network-class attribution silently favored the wrong source on an
  exact-prefix collision between two feeds** (found while implementing
  #114's remaining scope). `buildTable`'s own doc comment claimed
  iterating sources in priority order made the higher-priority source
  win a tie; `bart.Table.Insert` is actually last-write-wins on an exact
  prefix, so the *lower*-priority source (whichever was iterated last)
  silently overwrote the higher-priority one instead. Caught by a new
  test reproducing the concrete case this mattered for: with
  `apple_private_relay` and `x4b_vpn` both covering the same prefixes,
  attribution was resolving to "VPN" instead of the intended,
  higher-priority "Private Relay". Fixed by checking for an existing
  exact-prefix entry before inserting.

- **Syslog over TCP ingested nothing from a RouterOS router** (#202).
  RouterOS sends each message as a bare payload with no trailing newline
  and no octet count. The listener read with a `bufio.Scanner` on the
  default line split, so it waited for a delimiter that never arrived:
  the connection was accepted, held, and silently discarded. Measured
  against a real router, `remote-protocol=tcp` delivered **0** events
  where UDP delivered 3 of the same messages — and nothing was logged, so
  it read as "no traffic".

  Framing is now one read per message, or several if that read contains
  newlines, so a conventional syslog sender that does terminate its lines
  keeps working unchanged.

- **Duplicate events in the client buffer** (#183). The initial
  `GET /api/events` fetch and the WebSocket stream overlap, so an event
  arriving in both was appended twice. `LiveTable`'s keyed `{#each}` then
  had duplicate keys — Svelte logged `each_key_duplicate` and keyed-each
  behaviour is undefined from there, so the row rendered twice and any
  count taken off the buffer was inflated. All three insert paths (the
  initial fetch, the live flush, and the pause-resume splice) now dedupe.

### Added

- **API tokens now have a kind, and ingest tokens are scoped to one
  device** (#186). Alongside the existing read-only API token (#101)
  there is now an ingest token, which the RouterOS push integration will
  use. The two are not interchangeable in either direction: an ingest
  token is refused everywhere a read-only token is accepted, and vice
  versa, because `Authenticate` requires its caller to state the kind it
  expects rather than returning a token for the caller to inspect.

  This matters because an ingest token lives in a script on a router,
  where any RouterOS user holding the `read` policy can print it. Without
  the separation, that value would become a read-everything credential
  for every event, flag, stat and device mikroview holds.

  An ingest token must name the device it is issued for, and only an
  ingest token may. One token per router means a compromised router
  cannot report state for any other.

  `POST /api/tokens` takes optional `kind` (`api` or `ingest`) and
  `device`. Omitting `kind` still issues a read-only API token, so
  existing callers are unchanged and the less privileged option stays the
  default.

  A token whose kind this build does not recognise cannot authenticate at
  all, but stays listed and revocable — guessing that an unknown kind
  meant the read-everything one is the wrong direction to guess in.

## [0.1.0] - 2026-08-07

### Changed

- **Rule-regex filtering runs in a Web Worker** (#157), with a hard
  timeout that terminates the Worker if a pattern overruns. The main
  thread no longer executes a user-supplied regular expression at all, so
  no pattern can hang the tab — including shapes nobody has anticipated,
  which a structural screen can never cover. It replaces
  `isSafeRulePattern`, which rejected the known catastrophic-backtracking
  shapes but, as its own comment said, could not prove an accepted
  pattern was fast.

  It is also less work: the old path ran the pattern against the rule
  label *and* the raw line for every event on every recomputation — up to
  10,000 regex executions across a 5,000-event buffer, repeated per
  top-talker widget. Filtering is now a set lookup.

  A pattern that is invalid, or refused for overrunning, leaves the rule
  filter inactive and says so on the regex toggle rather than looking
  like "no matches".

### Added

- **`-backup` and `-restore`** (#97), producing a single gzipped JSON
  document keyed by store name. Not tar: there are no filenames in the
  format, so path traversal is impossible by construction rather than
  defended against. It carries everything, including accounts and
  recovery-key digests — a backup missing credentials cannot restore a
  working system, and disaster recovery is the wrong moment to find that
  out. Protection is on the output instead: mode 0600, `O_EXCL` at
  creation, and a refusal to write into a world-readable directory
  without `--force`.

  JSON deployments only. On Postgres both commands refuse and point at
  your database's own tooling, which is the expectation that came with
  choosing Postgres.

- **Recovery-key digests now follow the accounts into Postgres**, while
  the pepper stays a local file on the mikroview host. Previously the
  digests stayed in a local JSON file *next to the pepper* even on a
  Postgres deployment — the single-host arrangement, on the one
  deployment that chose Postgres specifically to avoid it.

### Fixed

- **`-transfer-admin` and `-recover-admin-account` work on Postgres
  deployments.** They previously refused outright, which left a Postgres
  deployment with no way to transfer or recover admin at all: neither
  operation can go through the web UI (a compromised session must not be
  able to grant itself admin) nor through an identity provider (an IdP
  account is a login, not an authorisation to escalate). The CLI is the
  only route, so it has to work in every deployment shape.

### Removed

- **`callerIsAdminOrOpen`'s "no accounts yet" bypass**, which treated an
  anonymous caller as an admin on the detector-settings, flags-exclusion
  and config-problems endpoints. It dated from when mikroview could run
  with authentication switched off. Unreachable since that mode was
  removed — `requireAuth` refuses those paths before they route — but it
  read as "anonymous callers are admins under some condition" and would
  have gone live again the moment `requireAuth` was loosened. There is
  now one admin check, `callerIsAdmin`, with no bypass.

- **The option to run mikroview without authentication.** The first-run
  screen offered "No Authentication" alongside creating an admin
  account. An unauthenticated mikroview publishes which hosts are being
  scanned, which rules fire, which ports are under pressure, and which
  accounts exist — a reconnaissance map of the network it is meant to be
  watching. Creating a local account is one form, and it is now the
  floor.

  Gone with it: `POST /api/auth/skip`, the `authDisabled` field on
  `GET /api/auth/session`, and the frontend's skip flow.

  **If your deployment had authentication disabled:** it now starts in
  the create-account state and serves nothing else until you complete
  it. Nothing is lost — there were no accounts to lose. Open the web
  interface and create the admin account. The `"disabled": true` key in
  your accounts file is ignored and disappears the next time the file is
  written.

- **`-enable-auth-setup`.** It re-armed the first-run screen after a
  deployment had skipped authentication. There is no skipping, so there
  is nothing to re-arm.

- **`-reset-password`.** Superseded some time ago by
  `-recover-admin-account`, which is narrower (the admin account only)
  and requires a recovery key. It had been left as a stub that printed
  where to go instead; that stub is now gone too. Use
  `mikroview -recover-admin-account`.

- **Legacy on-disk format fallbacks.** `auth`, `entities` and `flags`
  each accepted a bare JSON array as well as their current object shape,
  for files written by builds that predate those shapes. `auth` also
  carried `migrateHasLocalPassword`, which filled in a missing
  `hasLocalPassword` by inferring it from whether the account had a
  linked SSO identity — the field was a `*bool` purely so that "absent"
  could be told from "false".

  All four are gone, and `User.HasLocalPassword` is a plain `bool` now
  that absence has no meaning. Files written by any current build are
  unaffected; a file in one of the old shapes will fail to load and
  mikroview will refuse to start, naming the path.

### Changed

<!-- Nothing operator-visible changed in this release beyond the
     Added/Fixed entries above. An earlier entry here described an
     internal test-fixture refactor (internal/api's Routes gaining an
     inner mux); it was removed because every other entry in this file
     is written from what an operator would notice, and a reader
     scanning for what changed for *them* has to skip past anything
     that isn't (#268 finding 17). -->
