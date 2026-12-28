# Security policy

MikroView was originally built for one specific deployment shape: a
single instance, on a trusted home/office LAN, with no authentication,
over plain HTTP. Two things have since changed that: local accounts
(on first load, MikroView asks for an admin account and will not serve
anything until one exists; see "Authentication" below), and TLS being
on by default -- an app serving
real login credentials and session cookies has no business doing so over
cleartext, LAN or not (see "TLS" below). This document makes all of
that explicit, since none of it is the kind of thing that should be left
implicit for anyone deciding whether/how to deploy this.

## Threat model

**Before an admin account exists** (the brief window between first load
and someone completing the registration screen), MikroView restricts
every endpoint except the handful needed to render and complete that
screen -- there is no window where live event data is readable before
someone has claimed the deployment.

There is no way to run MikroView without authentication. An earlier
version offered "continue without an account" as a first-run choice; it
was removed, and the code path with it -- see "Authentication" below for
the full model and the reasoning. What follows describes the risks that
remain once an account exists, not an optional unauthenticated mode.

**The syslog port is unauthenticated, by design and unavoidably.**
Anyone who can reach it can inject fabricated events: the listeners
accept any well-formed line from any source and never authenticate the
sender as a real RouterOS device, because RouterOS's logging action has
no client-certificate option to authenticate with. TLS on that port
gets you confidentiality on the wire and the router verifying
MikroView, not the reverse.

**It is not safe to expose MikroView's HTTP or syslog ports to the
internet, to an untrusted network, or to a network segment shared with
devices you don't control** -- and this matters more than it used to:
MikroView accumulates real network-activity insight (behavioral flags,
per-host baselines, friendly host/rule names) which is precisely a
reconnaissance map of the network it is watching, and the syslog port
lets an attacker write into that picture as well as read the
consequences of it.

**Once an account exists**, every request except `/api/healthz` requires
a valid session -- see "Authentication" below for the full model. The
syslog listeners themselves remain unauthenticated regardless (RouterOS's
syslog protocol has no credential to check), so the "don't expose the
syslog port beyond a trusted network" guidance above still applies
either way.

## How features get built

New features are researched before they are designed, including an
explicit CVE search and a comparison against known secure and insecure
implementations of the same thing. Industry norms carry weight but are
verified rather than assumed — several widely-repeated ones turned out
to be stale or simply wrong when checked.

See [docs/security-by-design.md](docs/security-by-design.md).

## Authentication

- **Local accounts (username/password, Argon2id-hashed), plus optional
  OIDC/SSO, both provided by the gauntlet library** (v0.7.0, #1202:
  `github.com/tomlawesome/gauntlet`, pinned to an exact version in
  `go.mod` and fetched straight from GitHub, never through the public Go
  module proxy). SSO is strictly additive -- local login keeps
  working unmodified whether or not it's configured. See
  [docs/configuration.md](docs/configuration.md#single-sign-on-oidcsso)
  for setup; the security-relevant properties are below.
  - **Identity is `(issuer, subject)` only, never email/username.** A
    provider-side email or username reassignment can never silently
    inherit an existing MikroView account -- the display name shown
    for a JIT-provisioned account is a hint only, and falls back to a
    generated one on any collision with an existing account.
  - **Only asymmetric-signed ID tokens are accepted** (RS256/ES256/PS256)
    -- HS256 and `none` are rejected outright by an explicit allowlist,
    not by trusting whatever the provider's discovery document claims to
    support, closing the classic "resign with the public key as an HMAC
    secret" algorithm-confusion attack.
  - **Authorization Code + PKCE always**, with CSRF `state` and a
    replay-resistant `nonce`, both checked with constant-time comparison.
    The in-flight login's PKCE verifier/state/nonce are held in an
    AES-256-GCM-sealed, `HttpOnly` cookie -- confidential and
    tamper-evident, cleared after a single use regardless of outcome.
  - **`redirect_uri` is built only from `oidc.publicBaseUrl`**, never
    from a request's `Host`/`X-Forwarded-Host` header -- deriving it
    from client-influenced input is a known vulnerability class.
  - **A misconfigured or unreachable provider degrades to "SSO
    unavailable"** (logged once at startup) and never affects local
    login.
  - **Only self-hosted identity providers are supported, and that is
    enforced, not advised.** MikroView's OIDC support rests on the
    issuer URL *being* the access control: tokens are verified against
    the configured issuer's own keys and your client ID, so a
    self-hosted Authentik/Keycloak/Zitadel issuer already restricts
    login to a directory you run. That property is false for a public
    provider -- every Google account validates against
    `accounts.google.com` -- so such a deployment would let anyone with
    an account there sign in. (Before #1415, combined with "first
    account becomes admin", it would have handed admin to whoever
    reached the login page first; SSO no longer creates the first
    account at all.) **Multi-tenant issuers (Google, Apple, and
    Microsoft's shared `/common`, `/organizations`, `/consumers`
    endpoints) are refused at startup and cannot be enabled by
    configuration.** SSO stays off, the reason is logged, and local
    login is unaffected. Entra's *single-tenant* issuer URL is
    correctly permitted, since it does scope logins to one
    organisation. A safe configuration for a public provider exists and
    was deliberately not shipped -- see
    [docs/decisions/multi-tenant-oidc.md](docs/decisions/multi-tenant-oidc.md).
  - **Access restrictions fail closed and are re-checked every login.**
    A missing, empty or unreadable claim is a refusal, never a pass --
    a group allowlist that opens up when the provider forgets to
    release the claim is not an allowlist. Domain restrictions match
    whole domains rather than string suffixes (so `example.com` never
    admits `attacker@notexample.com`) and require the provider's own
    `email_verified`. The check runs *before* account provisioning, so
    a refused identity is never created as a side effect of being
    refused, and revoking someone at the IdP locks them out at their
    next sign-in rather than whenever their session lapses. The refused
    user is told they aren't permitted but never which condition
    failed -- that detail goes to the operator's log, since it would
    otherwise map out the allowlist.
  - Verified end-to-end against a real, freshly bootstrapped Authentik
    instance (not just unit tests): the full redirect → real login form
    → PKCE exchange → RS256 token verification → account provisioning →
    session flow, including a repeat login correctly reusing the same
    account.
- **What gauntlet adds, from v0.7.0 (#1202).** Sign-in is shared code
  that more than one of the author's projects depends on, so a flaw there
  is fixed once. Beyond what the bullets below describe, it brings: a staged
  lockout (5 failures in 5 minutes lock an account for 5 minutes,
  tripling to an hour; 50 in a row disable its sign-in for 24 hours;
  100 from one address ban the address for 24 hours), with a one-time
  unlock code written to the log for a disabled lone admin; sessions held
  to NIST SP 800-63B-4's limits for a two-factor session (1 hour idle, 24
  hours in total, whatever is configured); the session cookie named
  `__Host-mikroview_session` over https, which a browser accepts only with
  `Secure`, no `Domain` and `Path=/`; errors as RFC 9457 Problem Details
  with identical bodies for a wrong password and an unknown name; refusal
  of any request with a non-`Bearer` `Authorization` header; new passwords
  checked against a list of the 10,000 most common ones and against the
  username; and sign-ins from a new browser or country held, even with
  the right password and code, until a passkey, another admin's
  allowance (one sign-in, ten minutes) or, for a lone admin, a one-time
  escape code from the log lets them through (#1446). Where none of those
  can be had, `-recover-admin-account` or `-clear-second-factor` (host
  access plus a recovery key) makes the account forget its browsers, so
  its next sign-in is not held. `-restore`, and `-forget-browsers` after
  an older copy is put back by hand, do that for every account (#1832).
  They need host access and no recovery key, because the password and
  second factor are still checked; each account's next sign-in is not
  checked for a new browser or country. See
  [docs/configuration.md](docs/configuration.md#authentication) for each.
- **First-run registration happens in the web UI, and needs a setup
  code from the server's log** (#1415). A server that starts with no
  accounts makes a one-time 80-bit code, prints it once as a warning
  line in its own log, and keeps only its SHA-256 hash, in memory.
  Creating the admin account needs that code, so reaching MikroView's
  address is not enough to claim it: you also need to read its log,
  which means access to the host or container. An empty accounts store
  is not only a fresh install -- a deleted or emptied file, a wrong
  path, an unmounted volume or a botched restore all start with no
  accounts -- and before this, the first visitor to any of them became
  admin. The code is compared in constant time, stops working the
  moment any account exists, is never written anywhere, and dies with
  the process (a restart prints a new one; a reload that finds the
  accounts document emptied issues a new one too, never the old one).
  Attempts are rate-limited per address with the sign-in limiter and
  checked before the password is hashed, so a guess costs the server
  one hash comparison; a wrong code answers 401 and logs the address.
  **SSO cannot create the first account**: the OIDC sign-in routes
  answer "setup required" while no account exists, and the account
  store refuses to provision one, so the first admin is always local
  and links SSO afterwards. The CLI commands never create accounts. The
  same design as gauntlet's ADR-0003; see
  [docs/configuration.md](docs/configuration.md#the-setup-code) for
  where to find the code and what an unexpected one means.
- **Exactly one first admin, enforced atomically.** First-run
  registration is resolved under a single lock:
  concurrent attempts cannot all succeed. The precondition is re-checked
  with the write lock held rather than before taking it, which matters
  because password hashing (Argon2id, ~100ms by design) runs first and
  would otherwise leave a wide window. Without this, N simultaneous
  registrations would each create an admin. A regression test exercises
  the race directly (`TestConcurrentRegisterCreatesExactlyOneAdmin` in
  gauntlet's `store_test.go`).
- **There is no way to run MikroView without authentication.** An
  earlier version offered "no authentication" as a first-run choice.
  It was removed. An unauthenticated MikroView publishes which hosts are
  being scanned, which rules fire, which ports are under pressure, and
  which accounts exist -- a reconnaissance map of the network it is
  meant to be watching -- and "it's only for a few minutes" does not
  survive contact with a deployment nobody got round to changing.
  Creating a local account is one screen, and it is the floor.

  A deployment that took the old option upgrades into the ordinary
  "no account yet" state: it fails closed, serves nothing but the
  create-account screen, and says so at startup rather than leaving the
  operator to work out why a system that has been open since they
  installed it is suddenly asking for a login.
- **A corrupt or unreadable accounts file fails closed, not open.**
  MikroView refuses to start (rather than silently falling back to an
  empty, zero-account state) if the accounts file exists but can't be
  loaded -- damaged, or sealed under a different key than the one mounted -- a fresh install (no file at all) is unaffected and boots
  normally. Without this, a lost/corrupted accounts file would look
  identical, on the next restart, to a genuine fresh install: the
  first-run setup screen, reachable by whoever gets there first, on a
  deployment that previously had real accounts. Recovering is a
  container/host-access action, the same trust anchor as the other
  recovery commands below: restore the file from a backup, or move/
  delete it (the boot-failure log message names the exact path) and
  restart to consciously re-arm the first-run setup screen -- no
  dedicated CLI mode for this, since an operator who can already run
  `mikroview -recover-admin-account` can already `mv` or `rm` a file on
  the same host.
- **Sessions are opaque, server-side, and in-memory** (not JWTs) -- easy
  to revoke, no signing-key management, but lost on a server restart
  (re-login is required; this does not affect account survival, which is
  persisted separately -- see "Data handling"). **They are short:** at most
  1 hour unused and 24 hours from sign-in (v0.7.0, #1202; the limits NIST
  SP 800-63B-4 sets for a session protected by two factors). A longer
  `auth.sessionTTL` or `auth.sessionMaxLifetime` is cut down to them
  without a warning, since the sign-in library will not exceed them.
- **The session cookie's `Secure` flag is on by default**
  (`auth.secureCookie` / `MIKROVIEW_AUTH_SECURE_COOKIE`), matching TLS
  being on by default -- see "TLS" below. Only turn this off if you've
  also set `tls.enabled: false`, or sessions won't work at all (a
  `Secure` cookie is never sent back over a plain connection). With it on
  the cookie is named `__Host-mikroview_session`: the `__Host-` prefix
  makes a browser accept it only if it is `Secure`, carries no `Domain`
  and covers the whole site, so a neighbouring subdomain cannot overwrite
  it. It is `HttpOnly` and `SameSite=Lax` either way.
- **A lightweight CSRF mitigation** requires a custom header
  (`X-Requested-With: mikroview`) on every mutating request once an
  account exists -- `SameSite=Lax` cookies already block a cross-site
  `<form>` POST from carrying the session cookie in modern browsers, so
  this is mostly defense-in-depth.
- **The WebSocket endpoint enforces same-origin** once an account
  exists, on top of the session-cookie check -- cookies are attached to
  cross-site requests regardless of `fetch`/CORS rules, so origin
  checking is what actually stops a malicious page from opening a live
  connection using a signed-in visitor's session.
- **A second factor is mandatory on every local account; a local
  password alone is never enough, and neither kind of factor is ever
  offered on an SSO one** (owner ruling, 2026-09-18, #1253: "every local
  account -- sso handles its own auth, we just respect it") -- an
  identity provider already owns that step for an SSO account, and the
  account menu says so rather than just hiding the option. This is a
  standing invariant, checked in the authentication middleware on every
  request, not a one-off migration: **a signed-in session for a local
  account with no active second factor may reach nothing but enrolling
  one** -- `POST /api/auth/totp/enrol`/`confirm`, the passkey
  `register/begin`/`finish` pair, or `recovery-codes/confirm` -- the same forced-door shape the
  admin-reset-password gate ("An admin resets somebody else's password"
  below) uses. It catches an account however it ended up without a
  factor: never enrolled, cleared by an admin or the
  `-clear-second-factor` CLI, or hand-edited into existence. An SSO-only
  account (`HasLocalPassword` false) is never sent through this door --
  it has no local password for a factor to protect, and its identity
  provider does its own authentication. **An authenticator app (TOTP,
  issue #1249)** shows a QR code and the same secret as text beside it,
  always, not only when
  the scanner fails -- confirming it with one live code is what
  activates the factor (RFC 6238, SHA-1, 6-digit codes, 30 s step, ±1
  step tolerance). **A passkey (WebAuthn, issue #1250)** is registered
  through the browser's own platform or security-key prompt instead of a
  code; see "Passkeys are bound to a configured web address" below for
  what that needs and how it can go stale. Confirming the authenticator
  app always ends every other session the account is currently signed
  into; registering a passkey does the same only when it's the account's
  first second factor of either kind -- adding a second or third passkey
  afterward doesn't sign anything else out. Either way, the first factor
  to activate on an account also issues ten recovery codes, shown once
  and held until the person confirms they saved them: until
  `POST /api/auth/recovery-codes/confirm`, the factor is not live (and an
  enrolment left unconfirmed for ten minutes is dropped), so nobody is
  left with a factor and no way back in (see "Recovery codes are shared
  between both factors" below). From
  then on, a correct password
  on that account does **not** create a session: `POST /api/auth/login`
  instead sets a short-lived (5-minute) `pending` cookie naming the
  account, sealed the same way the OIDC flow cookie is (AES-256-GCM,
  authenticated, key generated once and held only in memory), and
  `POST /api/auth/login/factor` -- a TOTP code, a WebAuthn assertion, or
  a recovery code, spent the moment it works -- is what actually signs
  in. A passkey assertion goes through its own begin/finish pair
  (`POST /api/auth/login/factor/begin`, then the same `.../factor` route
  with an `assertion` body instead of a `code`), sealed into a second,
  independently-keyed cookie so a registration ceremony's session data
  can never be replayed to finish a login or vice versa. Every step is
  rate-limited on the same per-IP and per-username buckets, so a wrong
  code or a failed passkey prompt at the second step costs exactly what
  a wrong password does at the first. See
  [docs/authenticator-app.md](docs/authenticator-app.md) for the
  operator walkthrough of both.
- **Passkeys are bound to a configured web address, and go stale if it
  changes.** WebAuthn ties every passkey to the domain name the browser
  saw when it was created, and refuses outright to create one for a bare
  IP address -- so passkeys stay unavailable until an admin sets the
  top-level `publicUrl` config key (env `MIKROVIEW_PUBLIC_URL`) to the
  https address the deployment is actually reached on. Getting this
  wrong is warn-and-degrade, not a startup failure, unless an account
  already holds a passkey (then start-up stops, #1334): an absolute URL is
  required or the setting is ignored (`CFG-0100`), an IP-literal host or
  a non-`localhost` `http` scheme both leave passkeys unavailable
  (`CFG-0101`, `CFG-0102`) rather than refusing to boot, and a path,
  query or fragment on the value is stripped with a warning rather than
  breaking anything (`CFG-0103`). A host that is not a full domain name,
  such as the single word `nas`, also leaves passkeys unavailable; the
  start-up log says so, without a CFG code. Each stored passkey records the
  relying-party ID it was registered under; if `publicUrl` later changes,
  a passkey registered under the old value is *stale* -- excluded from
  login, shown in the account menu with which address it was made for,
  and still removable. Nothing breaks silently: an account whose only
  passkeys are all stale gets an empty second-factor list at login, so
  the password still never creates a session on its own, and the sign-in
  screen falls back to a recovery code with an explanation. See
  [docs/configuration.md](docs/configuration.md#public-url-publicurl-optional-for-passkeys)
  for the config reference. (The other startup failure is asking for
  the admin passkey rule below where no passkey can be made.)
- **Every admin must hold a passkey when MikroView is served over https
  on a domain name** (v0.7.0, owner ruling 2026-10-10, #1202; gauntlet
  ADR-0015). `auth.adminPasskey` is `required` or `optional`; left unset,
  it is `required` exactly when `publicUrl` is an https domain name and
  `optional` otherwise. An admin without a passkey under `required` may
  reach nothing but the enrolment routes (403 `must-enrol-passkey`), and
  cannot remove their last working passkey. A user or viewer is never held
  by it. `required` where no passkey can be made (no https domain name) is
  refused at start-up (`CFG-0023`) rather than locking the admin out.
  Setup-only mode, which starts when the config is refused, fails closed
  too: if it cannot read `publicUrl` or the `auth` section and any admin
  holds a passkey, it refuses to start rather than let that admin in on a
  password alone (OWASP "fail securely"). The one case it relaxes the rule
  is `required` on an IP-address `publicUrl` with no admin holding a
  passkey -- there a passkey can never have been made -- and it logs that
  it did.
- **A passkey login is refused, not just logged, on a signature-counter
  regression -- unless the authenticator is one that never reports a
  counter at all.** Every WebAuthn assertion carries a signature counter
  the authenticator is supposed to keep advancing; go-webauthn flags a
  `CloneWarning` when a presented count looks like a regression against
  what's stored, which is exactly what a cloned credential would look
  like. MikroView refuses the login (401, audited as
  `account.passkey_clone_suspected`) and leaves the stored count
  untouched whenever that warning fires. It deliberately does **not**
  treat a `0 -> 0` assertion as a regression: many platform authenticators
  (Touch ID, Windows Hello) never report a counter at all, and would be
  falsely flagged as clones on every single login if a flat "did it go
  backwards" check were used instead.
- **The TOTP secret cannot be hashed, because verifying a code means
  recomputing it, so the file that holds it is sealed; a passkey's public
  key is stored openly for the same reason a public key always can be.** A
  TOTP code is checked by recomputing HMAC-SHA1 over the shared secret and
  comparing, not by comparing against a stored hash the way a password is
  -- there is no one-way form that still lets the server verify a code, so
  the secret sits in the accounts file (`auth.storePath`) in a form the
  server can read back. Before v0.7.0 that file was plain JSON on an
  install with no key (#1441); from v0.7.0 it is always sealed under
  `history.keyFile`, which is required. A
  passkey's stored public key is not comparably sensitive: WebAuthn never
  gives the relying party the matching private key in the first place,
  so nothing about storing the public half in the clear weakens the
  credential. See "Data handling" below. **Recovery codes are different again: they get the
  same Argon2id hashing a password does**, never stored in clear, and
  each is single-use -- spending one at the second login step marks it as
  burned so it cannot be presented again.
- **Recovery codes are shared between both factors, minted once.**
  Whichever factor activates first -- confirming the authenticator app,
  or finishing a passkey registration -- mints the one set of ten;
  activating the other kind afterward never mints a second set, and the
  account is told its existing codes still stand. Codes are cleared only
  when an account's last second factor of either kind is removed --
  self-service, an admin clearing one user's factor, or the CLI clearing
  everything at once -- never merely because one of two active factors
  was removed. This is deliberate: codes minted for a passkey must
  survive removing a *different* passkey, or an authenticator app that
  isn't the account's last factor standing, and must not survive the
  account actually going back to password-only.
- **A fresh set of ten can be drawn on its own, without touching either
  factor (#1331).** `POST /api/auth/recovery-codes`, password-gated the
  same way `DELETE /api/auth/totp` is and refused outright on an account
  with no second factor at all, replaces the existing set atomically --
  the old ten stop verifying the instant the new ten are committed, and
  a write that fails to persist leaves the old set intact, the same
  restore-on-failure contract `GenerateRecoveryCodes` keeps everywhere
  else. Audited as `account.recovery_codes_regenerated`. Unlike
  confirming a factor or removing an account's last one, this does
  **not** end any other session: the set of factors protecting the
  account hasn't changed, so there is nothing for another session to
  have gotten away with.
- **Adding a factor needs the account's password, not just a session**
  (#1418, #1422). `POST /api/auth/totp/enrol` and
  `POST /api/auth/passkeys/register/begin` both take `{password}`,
  checked on the same rate-limited bucket as every other password
  re-check in the account menu (401 wrong, 429 spent). Without it, a
  stolen session cookie could add a factor of its own -- and on an
  account with none yet, that becomes the first factor, which issues
  the recovery codes and ends every other session, the owner's
  included. This holds at the forced-enrolment door too. One passkey
  registration stores at most one passkey: its challenge is spent the
  moment a finish is accepted, so a copied ceremony cookie can't be
  replayed to add a second.
- **A factor is removed three ways, each guarded differently.** The
  account's own owner turns it off with their current password
  (`DELETE /api/auth/totp` for the authenticator app,
  `DELETE /api/auth/passkeys/{id}` for one passkey at a time -- both
  rate-limited on the same bucket as any other password re-check in the
  account menu). An admin can clear another user's factor from the
  people group in Settings (`DELETE /api/auth/users/{id}/totp`,
  `DELETE /api/auth/users/{id}/passkeys`, admin-only, taking the calling
  admin's own password, audited as `user.totp_cleared` /
  `user.passkeys_cleared`) -- **never on the admin's own account**, the
  same division drawn for resetting somebody else's password below:
  refusing this route on the caller's own row is also what keeps the
  admin account out of it. The remaining case -- an admin who has
  lost the phone or every passkey and has no session to reach that
  button from -- has no web route at all:
  `mikroview -clear-second-factor <username>` at the console, gated the
  same way `-recover-admin-account` is (host access plus a recovery key)
  and rotating the recovery keys on every use, same as that command.
  It clears both kinds of factor and the shared recovery codes in one
  go, whichever of them the account actually had. Unlike admin-account
  recovery, it is not limited to the admin account: clearing an ordinary
  user's factors grants nothing beyond what their password already does,
  so there is no reason to narrow the target, and narrowing it would
  leave any non-admin user with a lost phone or lost passkeys and no way
  back in at all.
- **Account recovery is a CLI command, deliberately outside the web
  UI/API entirely, and requires a recovery key on top of host access**:
  `mikroview -recover-admin-account` (prompts for a recovery key, then
  for a new password, both with echo suppressed -- never a CLI argument
  or env var, so neither touches shell history, process args, or
  `docker inspect` output). There is deliberately no standalone account-listing command: the
  one thing it was needed for -- finding the username to transfer admin to
  while locked out -- is now a numbered list inside `-transfer-admin`,
  behind the recovery key that command already requires. Gating a
  standalone list on a key was rejected as teaching the operator to type a
  recovery key for a routine read.
  Keeping it off the web UI/API means a locked-out admin isn't dependent
  on the very system they're locked out of. A password reset immediately
  invalidates every existing session for that account, including on an
  already-running server.
- **An admin resets somebody else's password with a one-time code, and
  MikroView never emails anyone.** Accounts carry no email address by
  design (SSO identity is `(issuer, subject)`; any `email` claim is a
  display hint), so there is no reset-by-mail path to attack and no
  SMTP dependency in the authentication surface. `POST
  /api/auth/users/{id}/reset-password` (admin-only, and it takes the
  calling admin's own password, so a stolen session alone cannot do it)
  mints a 16-character
  code over an alphabet with no `0`/`O`/`1`/`I`, stores only its Argon2id
  hash, and returns the code in that one response — it is not persisted
  in clear, not written to the audit log or any server log, and cannot be
  shown again. A second reset issues a new code and kills the first.

  The reset acts immediately rather than when the person gets round to
  the code: the account's password hash is replaced with an unmatchable
  one, `PasswordChangedAt` is bumped (which ends every session for that
  account, including in another process and across a restart), and the
  live sessions are dropped there and then. The code is valid for 24
  hours and for one login. That login produces a session which may reach
  `POST /api/auth/password` and nothing else — enforced in the
  authentication middleware, not per handler, and pinned by the
  route-authorization matrix — so a credential somebody else chose never
  opens the application.

  What an admin **cannot** do with it: reset their own account (409 —
  that keeps the admin account out of this route, and the console's
  recovery-key-gated `-recover-admin-account` remains the way back into
  it), reset an
  SSO-only account (409 — its provider owns the credential), or set
  another person's password directly. There is no route anywhere that
  writes a chosen password onto somebody else's account: the only thing
  an admin can hand over is a code that forces its holder to choose their
  own.
- **Recovery-key digests and the pepper are kept apart, and follow
  different storage.** A recovery key is never stored -- what is stored
  is an HMAC-SHA-256 digest of it, computed under a 256-bit server-side
  secret (the pepper). The pepper is not there to make guessing harder;
  the keys are 160 random bits, which is not brute-forceable either way.
  It is there so the digests are inert on their own: whoever holds only
  the digests cannot test a candidate key against them.

  That only pays off if the two halves can actually be stolen
  separately. On the JSON backend they are separate files on one host,
  which protects against a partial leak (one file in a backup, a stray
  copy, a wrong bind-mount) and nothing more. When Postgres is
  configured the digests follow the accounts into the database while the
  pepper stays a local file on the MikroView host -- so a database dump
  yields digests nothing can test, and compromising the MikroView host
  yields a pepper with no digests to apply it to. Neither prize is
  useful alone. (From v0.7.0 the digests file is also sealed under
  `history.keyFile`, like the accounts; the pepper is not, being a secret of
  its own that is kept apart on purpose.)

- **Recovery keys are never printed by the container's main process**,
  because in a container that stream is the container log: `docker run
  -t` allocates a pty, so a terminal check passes while the log driver
  still writes every byte to disk, and logs are the artefact most likely
  to be shipped off the host and retained for months. Measured, not
  assumed -- keys printed that way were recovered from
  `/var/lib/docker/containers/<id>/<id>-json.log` and used to take over
  the admin account.

  `-generate-recovery-keys`, `-recover-admin-account` and
  `-transfer-admin` refuse to run as PID 1 and name `docker compose exec`
  instead, whose output the log driver does not capture. The check runs
  before any of them does work, so a refusal never leaves a half-finished
  transfer. On a host install PID 1 is the system's init, so printing is
  allowed there, which is correct.

  The keys are not written to a file at any point. Handing them over via
  a file on the data volume was implemented and then removed: the
  operator has to read the file to use it, so the keys reach a terminal
  regardless, while the file adds plaintext keys on the data volume --
  captured by any backup taken during that window, and left behind
  entirely if the process dies before deleting it. It moved the exposure
  and charged a disk copy for it.

  It scopes to **the admin account only** and **refuses an SSO-only
  admin**. The command it replaced (`-reset-password <username>`) could
  rewrite any account's password from host access alone, which made
  every user account a route to a working login, and gave no protection
  at all against a lower-privileged local account or container exec that
  could run the binary. Recovery keys are the second factor -- see
  "Recovery keys" below.
- **Nothing MikroView runs is loaded from disk at runtime.** There is no
  `os/exec`, no `plugin.Open`, no shared-library loading, and no
  interpreter anywhere in the module. The database schema migrations are
  compiled into the binary with `go:embed` -- verified by running the
  binary from a directory containing no `migrations/` at all and
  confirming the schema still applied. **There is therefore no migration
  script on a deployed system to tamper with**, and the runtime image is
  distroless, so even a written-in script would have nothing to execute
  it.

  Every file MikroView *does* read at runtime is data, not code:
  `config.yaml`, the JSON stores, TLS material, the Postgres DSN. Editing
  those requires host access, which is already the declared trust anchor
  for the CLI recovery commands -- an attacker holding it does not need
  to smuggle in code.

- **Integrity is verified before the artefact runs, not by the artefact
  itself.** Every image on GHCR carries GitHub's provenance and SBOM
  attestations, and a release also carries the owner's keyless
  Sigstore/cosign signature once `countersign.yml` has run; GitLab's
  key-based signature and SBOM attestation are on the same GHCR digest
  (#1563). All of them are bound to the image *digest* rather than
  a tag (a tag is a mutable pointer; signing one would let it
  later point at different content and still verify).

  **A release carries two independent signatures, and one of them is
  checked for you before GitHub attests the image.**
  One is made automatically by the GitLab publishing pipeline with a key held on
  its own runner; the other is made keyless on GitHub, by hand, only after
  the first has been checked. Two signatures from the same place would be
  one signature — whoever drives the first drives the second — so the
  second is a separate custody on two separate hosts. Both are on the
  GHCR digest: GitLab pushes the image there and signs it with its key,
  and GitHub attests and countersigns only after that key-based signature
  verifies on GHCR, so you can check both yourself (steps 2 and 3).
  **Treat a release as good only if
  every check you can run verifies. If the keyless signature is missing
  on GHCR, do not trust it**, and do not fall back to the attestations
  alone: a release without the countersignature has not had its second,
  separate check.

  `cosign.pub` is the public half of the key-based signature, committed at
  the root of this repository. Take it from the tag you are verifying, not
  from the default branch.

  ```sh
  # 1. provenance and SBOM, made by the GitHub publish workflow
  gh attestation verify oci://ghcr.io/tomlawesome/mikroview@sha256:... \
    --repo tomlawesome/mikroview

  # 2. the owner's keyless countersignature (releases only)
  cosign verify ghcr.io/tomlawesome/mikroview@sha256:... \
    --certificate-identity https://github.com/tomlawesome/mikroview/.github/workflows/countersign.yml@refs/heads/main \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com

  # 3. GitLab's key-based signature and SBOM attestation, on the same
  #    GHCR digest
  cosign verify --key cosign.pub ghcr.io/tomlawesome/mikroview@sha256:...
  cosign verify-attestation --key cosign.pub --type spdxjson \
    ghcr.io/tomlawesome/mikroview@sha256:...

  # 4. the commit it was built from, signed with GitLab's key (images after
  #    v0.9.0). Run in a checkout of this repository; needs python3.
  #    For a preview, give the commit alone.
  scripts/verify-image-commit.sh ghcr.io/tomlawesome/mikroview@sha256:... \
    "$(git rev-parse 'vX.Y.Z^{commit}')" vX.Y.Z
  ```

  GitHub attests nothing unless that signature and the SBOM attestation
  verify against `cosign.pub` on the GHCR digest first, and the signed
  provenance names the commit, and for a release the version, that GitHub is
  attesting (step 4). It records the signature and SBOM
  verification in the run's uploaded evidence; the signature is also in
  the public Rekor log.

  **Preview images carry the provenance and SBOM attestations** (step 1)
  and the key-based signature and commit (steps 3 and 4). The second custody is
  for releases: a preview is not something to trust, it is something to
  test.

  **GHCR holds GitLab's bytes, never a rebuild.** GitLab builds each
  preview and release image once, runs the container tests and, for a
  release, checks that the binary reports the tag being released, all
  against that build; then it signs the digest, copies the image itself
  (manifest and layers, by digest, with `docker buildx imagetools create`)
  to GHCR, and signs and attests the GHCR digest with the same key (#1563),
  including which commit it was built from (#1789).
  Each GHCR tag is read back and must resolve to the same digest. `latest`
  moves only on the highest release tag, to that release's digest. GitHub
  builds and tags nothing: it verifies GitLab's key-based signature,
  provenance and SBOM attestation against `cosign.pub` on the GHCR digest, and only then
  attests provenance and the SBOM (the one from GitLab's verified
  attestation) there; the provenance records the GitHub workflow that
  attested the digest, and the
  build itself is GitLab's, recorded by its signed evidence. See
  [docs/release-signing.md](docs/release-signing.md) and
  [docs/decisions/release-versioning.md](docs/decisions/release-versioning.md).

  **Self-verification was considered and deliberately rejected** -- an
  app checking its own checksums, against GitHub or anything else, does
  not work. The check lives inside the thing being verified, so tampered
  code simply skips it; it makes a network service a startup dependency
  and a new trust anchor for every deployment; and it tells a third party
  when and where MikroView is running. Signing moves the trust anchor
  outside the artefact, which is the only place it can usefully be.

- **Persisted state can live in Postgres instead of JSON files (issue
  #131), and the only security benefit is separation from this host.**
  The connection is required to be encrypted -- `sslmode` below
  `require` is refused at startup rather than silently upgraded, and
  `verify-full` is what actually authenticates the server rather than
  merely encrypting to it. The DSN is read from a file, never a config
  field or a flag, for the same reason `-recover-admin-account` prompts
  rather than taking an argument: a password in argv is visible to every
  process on the host.

  **A same-host database, including a container beside MikroView,
  provides none of that benefit** -- its credential sits inside the
  exact compromise it was meant to survive, making it strictly worse
  than the files it replaced. `deploy/docker-compose.yml` therefore
  ships no Postgres service, not even commented out, because the
  copy-pasteable example has to be the thing that is actually
  recommended.

  A configured-but-unreachable database is a hard startup failure, not a
  fallback to the local files: falling back would run the deployment on
  stale accounts with no outward sign anything was wrong.
- **Linking an account to SSO is a one-way, destructive conversion.**
  `POST /api/auth/oidc/link` attaches an OIDC identity to the *calling
  session's own* account and, in the same store operation, replaces its
  password with a fresh unmatchable hash and clears
  `HasLocalPassword`. There is deliberately no state where a local
  password and a linked identity both work — that would keep the weaker
  local-password surface alive on an account that has supposedly moved
  past it. The invariant lives inside gauntlet's
  `Store.LinkOIDCIdentity`, not at the API layer, so a future caller cannot forget it.

  It is **POST, not a GET redirect**, specifically because it is
  destructive: a GET-initiated flow is triggerable cross-site, and with
  an identity provider that silently re-authenticates, a victim's
  password could be destroyed by a link they never requested. POST puts
  it behind the CSRF header. The target account comes from the session
  and is sealed into the flow state — never from the request — and the
  session is re-checked against that sealed value at the callback, so a
  sign-out-and-in mid-flow can't attach an identity to the wrong
  account.
- **SSO is additive; the admin keeps both ways in.** A dead identity
  provider must never lock the operator out. The admin is the break-glass account:
  MikroView never authenticates to the provider on its own behalf, so if
  the provider cannot answer, SSO cannot let anybody in — a local admin is
  the whole way back (owner ruling, 2026-09-18, #1252).

  So the admin keeps its local password *and* its local second factor
  when it is connected to SSO, and keeps both permanently — an
  identity-provider outage costs the admin an ordinary local sign-in
  (username, password, second factor: the break-glass path) rather than
  a rescue. gauntlet's `Store.LinkOIDCIdentity` holds that as an invariant
  rather than the handlers arranging it, the same way the destructive
  conversion below is an invariant: a rule kept at the call sites is one
  forgetful caller away from being lost. **Every other role loses both
  its local password and its local second factor on linking, in the same
  operation**, for the reason in the bullet above — the admin's
  exception buys a way back into the deployment, which an ordinary
  account's would not.

  First run follows from it: MikroView always creates a local admin,
  with a username and a password, and never offers SSO as an
  alternative there. With OIDC configured, that creation is followed by
  a sign-in at the provider and the returning identity is linked to the
  admin just created — the proof that it is the right person is session
  continuity, the browser that made the account being the browser sent
  to the provider and back. No email is compared, and none is stored.

  **A local account's username may not be an email address**
  (`gauntlet.ValidateLocalUsername`, enforced at creation only). Identity
  providers send an email as `preferred_username`, so a namespace that
  excludes them cannot collide with one — which is why nothing has to
  compare addresses to tell a returning identity from an existing local
  person, and why MikroView still holds no email for anyone. Validation
  runs at creation and never at sign-in, so an account created before
  the rule is not locked out by it.

  One state is still worth a warning, and MikroView logs it at every
  start: an admin that never had a password, which is what a deployment
  bootstrapped entirely through SSO gets (the first identity to sign in
  is made the admin). Recovery from it is CLI-only and recovery-key
  gated: `mikroview -transfer-admin <username>` moves the admin role to
  an account that does have a password.
  `mikroview -recover-admin-account` deliberately refuses an SSO-only
  admin — there is no password there to reset — which is why transfer
  is the one that helps.
- **The first account is the admin, and handing that role to someone
  else is CLI-only** (`mikroview -transfer-admin <username>`,
  recovery-key gated). Moving the role from the web interface is not
  offered. The reasoning is that identity-provider credentials are
  usually distinct from host access: if an admin's IdP account is
  compromised, the attacker can sign in, but cannot make themselves the
  durable owner of the deployment or demote the real admin out of it.
  **Since v0.7.0 (#1202) the sign-in library also lets an admin make
  further admins through the API** (`POST /api/auth/users` with `role:
  "admin"`, or `PUT /api/auth/users/{id}/role`). The web interface does
  not offer it, and each such call needs the calling admin's own password
  and a current second factor, so a stolen session cookie alone cannot
  grant it; an admin who signs in only through SSO has no local password
  to give, so the route refuses them. An earlier version of this page
  said no authenticated session could grant admin, and that a second admin
  tier had been rejected; that was true of the old code and is not now.
- **API tokens (issue #101; kept by gauntlet since v0.7.0) are read-only
  and scoped by construction, not by convention.** A valid
  `Authorization: Bearer <token>` request is routed to a completely
  separate, minimal internal router carrying only `GET /api/events`,
  `/flags`, `/stats`, `/devices` and `/matches` -- there is no handler for anything
  else registered on it, so no code path exists from a bearer token to a
  write, clear, or config endpoint, regardless of the method or path
  requested. Tokens are admin-created/revoked only (`POST`/`GET`/`DELETE
  /api/tokens`); the raw value is shown exactly once, at creation, and
  only its SHA-256 hash is ever persisted (Argon2id is deliberately not
  used here -- that cost exists to slow down guessing a low-entropy,
  human-chosen password, and a token's value is already a 128-bit random
  string). **A token now expires** (v0.7.0): an API token after one year,
  an ingest token or the drop list's key never; one that is expired is
  refused with the same 401 as one that is revoked or unknown. A daily
  clean-up deletes any token unused for a year. **Making one needs the
  admin's own password** (a token outlives the session that made it), and
  its value starts `gnt_` so a secret scanner can recognise a leaked one;
  tokens made earlier keep working unchanged.

## TLS

- **On by default, on MikroView's main listener** -- the application
  itself is never served over plain HTTP. A reverse proxy in front
  doesn't close the underlying problem on its own: MikroView's own
  listener stays fully reachable and functional over plain HTTP
  regardless of whether an RP exists upstream, so anyone who reaches it
  directly (by IP, by habit, by not knowing the RP's hostname) gets the
  same authenticated app in cleartext. TLS at MikroView's own listener
  closes that regardless of how it's reached.
- **A second, redirect-only listener** (`listen.httpRedirect`, off by
  setting it to `""`) exists purely so a client that guesses plain HTTP
  gets bounced to HTTPS instead of a connection reset -- it serves
  nothing but a 308 redirect to the HTTPS listener, never the
  application itself, so it doesn't reopen the cleartext-exposure gap
  the point above closes.
- **Zero-config default: a self-generated local CA + certificate**
  (`internal/servertls`), persisted across restarts if `tls.storePath`
  is configured (optional, same contract as `flags.storePath`) so the
  trust step is a one-time cost. This CA is trust-on-first-use, not a
  globally trusted root -- fine for an admin interface on infrastructure
  you already control, not a substitute for a real cert if you have one
  (`tls.certFile`/`tls.keyFile` take priority over generation).
- **The CA is served at `/ca.crt`, unauthenticated** (only when
  MikroView generated one -- never for a supplied cert), specifically so
  a browser or reverse proxy can fetch it to establish trust. Its
  fingerprint is also logged at startup for out-of-band verification
  instead of blind trust-on-first-use, if you want it.
- **One documented exception**: `tls.enabled: false` keeps MikroView's
  listener on plain HTTP, same as before this feature existed. This is
  **only** safe when MikroView's listener is provably unreachable except
  from your own reverse proxy over an isolated docker network -- never
  published to a LAN or the internet. In that specific topology the RP
  already owns TLS termination for real clients, and there's no bypass
  surface for MikroView to additionally protect on that internal hop.
  Logged clearly at startup whenever set, so it's never a silent state.
  See [docs/configuration.md](docs/configuration.md#tls) for the
  reverse-proxy backend-TLS pattern this is an alternative to (pointing
  your RP's upstream at `https://mikroview:PORT` instead, which needs no
  new port and works for every other topology).

## Data handling

- **Events: memory always, encrypted disk too when a key is mounted.**
  The live ring buffer holds the most recent events in memory only,
  windowed by `store.retention` — gone on restart, redeploy or crash
  regardless of anything below. Since #1357, `history.enabled` is also
  on by default: with a key mounted (`history.keyFile` — `install.sh`
  mints one on a fresh install; Compose and the bare `docker run` in
  docs/install.md do not, so make one yourself), the same events are
  additionally written to one encrypted, compressed file per day. A key
  is required to start at all from v0.7.0 (see the state-store bullet
  below), and there is no unencrypted fallback. Either way,
  MikroView is a live/recent-history view, not a full log archive; if
  you need durable logs kept somewhere else too, forward RouterOS's
  syslog output to a second, dedicated logging destination as well.
- **What a warm restart saves, and what it does not.** So that a restart
  does not silently reset every counter to zero, MikroView writes a
  small snapshot of its *derived* state every few minutes and reads the
  newest one back on the next boot (`snapshot.dir`,
  `snapshots/` beside its other state by default, mode 0600 in a 0700
  directory, six generations kept). A snapshot holds counts, the
  per-minute stamps behind the hourline, rule and log-prefix labels,
  device ids and names with their first and last seen, and each
  detector's rolling window counts keyed by source address. It never
  holds event lines, packet payloads, or the rule/NAT/DHCP tables your
  routers push -- those three stay in memory for the life of the
  process, which is what the bullet above promises and this feature does
  not change. **Snapshot files are always encrypted under
  `history.keyFile`** (#853): the same key and cipher the on-disk event
  history uses, so there is one key to manage, not two. (Before v0.7.0 a
  deployment with no key wrote none and started cold.) Losing the directory costs
  nothing but a cold start, so there is no reason to include it in a
  backup.
- **The state store: everything is sealed under the same key, and the
  key is required** (#853, #1202). Behavioral flags
  (port scans, activity spikes, critical-port attempts, volume spikes --
  see [docs/configuration.md](docs/configuration.md)), the per-rule
  first/last-seen usage record backing the stale-rule detector, the
  new-device detector's per-MAC first/last-seen history, entities,
  watchlist entries and definitions, detector settings, the drop list, and
  the account stores each persist to a small file under
  `/var/lib/mikroview` by default (`flags.storePath` /
  `flags.ruleUsageStorePath` / `deviceMac.storePath` and the rest -- see
  `docs/configuration.md` for the full list). The account stores are the
  accounts (`auth.storePath`), API tokens (`auth.tokensStorePath`),
  recovery-key digests (`auth.recoveryKeysPath`) and the sign-in history
  (`auth.signInsStorePath`).

  **Every one of these files is sealed under `history.keyFile` -- the
  same key the event history and warm-restart snapshots use -- and
  MikroView refuses to start with no key** (v0.7.0, owner ruling,
  2026-10-10; CFG-0083). Before v0.7.0 the other files were memory-only
  without a key, and three of them were an exception (owner decision, #853
  rule 6, 2026-09-05, and the drop list's addendum of 2026-09-18): the
  accounts, tokens and recovery-key files persisted as plain JSON on the
  argument that they held only one-way hashes. **That exception has ended,
  and the argument was wrong:** the accounts file also holds each account's
  authenticator-app secret, which cannot be hashed (#1441), so a plaintext
  copy of it lets someone make valid codes for those accounts. The sign-in
  library will not hold an accounts store unencrypted, and MikroView does
  not ask it to. A document that fails to decrypt (the wrong key, or one
  written with no key) is refused outright, the same way a corrupted one
  always was, rather than treated as a fresh install.

  **Each file is sealed bound to its store's name, not its path**
  (#1450), so the data directory can move to a new path and still open,
  while a genuine file put in another store's place (the tokens file
  copied over the accounts file, say) is refused, whatever the two files
  are called. A file sealed before this change, bound to its configured
  path, opens once at that path and is re-sealed under its store name.
  Neither binding stops an older genuine copy of the same store's file
  being put back (a rollback) -- the path binding never did either, and
  only a version counter kept outside the file would.

  **The watchlist match log is sealed too** (#1470): every match it
  records carries the whole matched event -- addresses, MACs and the raw
  log line -- so it was the one file a keyed install still wrote in the
  clear. It is an append-only file of AES-256-GCM frames, one per record
  or update, under a key derived from `history.keyFile` and a per-file
  salt, each frame bound to the store name and its position: a frame
  moved, dropped from the middle or copied from another file does not
  open, and is refused rather than skipped. As for the event history,
  frames cut off the end, or the whole file replaced with an older genuine
  copy, are not detected. The `matchlog.jsonl` name is historical. A
  plaintext match log from an earlier release is refused at start-up like
  any other plaintext store, never read or sealed in place. `-backup`
  carries the lines as plain JSON, like every other store, and `-restore`
  seals them again under the restoring deployment's key.

  **A plaintext file is never sealed in place** (#1202, [ruling 19](docs/decisions/gauntlet-adoption.md#owner-rulings-2026-10-10)). An
  earlier keyless release's plaintext accounts, tokens or recovery-key
  digests -- on files or in Postgres rows -- a plaintext drop-list
  file, including one being moved onto Postgres, and a plaintext match
  log (#1470) are refused at any
  schema and start-up stops, so someone who can write the data folder
  but does not hold the key cannot plant an accounts file of their own
  with an admin they chose. The key has to be in place before upgrading.
  Drop-list rows already in Postgres are left as the database holds them:
  unsealed, like every store other than the four account stores, and
  protected by the database's own access control ([ruling 21](docs/decisions/gauntlet-adoption.md#owner-rulings-2026-10-10)).

  With a key, the flags file contains the IP addresses that triggered a
  flag and a short human-readable description (encrypted); the accounts
  file contains usernames, Argon2id password hashes and hashed recovery
  codes, never plaintext passwords, plus (for an account with the
  authenticator-app factor on) its TOTP secret, which is not hashed for
  the reason given under "Authentication" above (encrypted); the tokens
  file contains token names and SHA-256 hashes, never the raw bearer
  values (encrypted); the rule-usage and MAC-registry files contain
  labels/addresses and timestamps only (encrypted). None of these survive
  *container recreation* (as opposed to a simple restart) unless you mount
  a volume over `/var/lib/mikroview`. **Back the key up apart from the
  data**: a lost key means the sealed accounts cannot be read, and there
  is no recovery.

  **Postgres-backed deployments seal the four account stores too, and keep
  the rest as before.** On Postgres each account store's row is sealed
  under the key with the store's name bound in, so a row copied over
  another store's fails to open. Every other store keeps whatever
  protection Postgres itself provides at rest, plus the
  `sslmode=verify-full` connection MikroView already requires -- see
  `docs/decisions/event-retention.md`'s amendment and its addendum of
  2026-10-10 for why a second layer there was not judged to add real
  value for those, and why the account stores are the exception.
- **UI preferences follow the account, not the browser.** Saved filter
  presets, top-talker widgets, column widths and visibility,
  the topography altitude stop, group-repeats, the live table's
  retention window, the metrics view and the deck's card order are one
  record per user on the server, fetched on sign-in and written back
  (debounced) on change. Signing out clears them from the browser's
  memory; signing in as someone else on the same machine sees that
  account's own preferences, never the previous one's, and the same
  account sees its preferences in any browser it signs into (#1283,
  v0.6.0 security audit). The only things still held in the browser are
  the setup wizard's freshly-minted `history.keyFile` value for the tab
  that generated it (sessionStorage, never sent anywhere) and a one-shot
  flag that plays the sign-out animation on the next page load.
- **No secrets reach the browser.** The optional AbuseIPDB API key
  (`reputation.abuseIPDBKey` / `MIKROVIEW_ABUSEIPDB_KEY`) is read
  server-side only and used solely to call AbuseIPDB's API from the
  backend (`internal/reputation`) — it's never sent to, or readable by,
  the frontend.
- **Few outbound calls, and the IP lookup is on demand.** The IP lookups
  go to Shodan's InternetDB and (if configured) AbuseIPDB, and only when a
  user explicitly clicks "investigate" on one specific public IP — see the
  "IP reputation lookup" section of
  [docs/configuration.md](docs/configuration.md) for exactly what that
  does and doesn't do. Two downloads run on MikroView's own schedule: the
  country lookup file (DB-IP's free list by default, a new file each
  month, or the IPinfo or MaxMind file when the operator enters a key for
  one), and, **since v0.7.0 (#1202), the common-password list.** At start-up
  and about daily it fetches a signed list of the 10,000 most common
  passwords from gauntlet's public GitHub release, so a new password can be
  checked against it. The request carries no password and nothing of
  yours, and the list is accepted only if its checksum and its signature
  (against a key compiled into MikroView) both verify. If GitHub cannot be
  reached it logs one warning and keeps the list it has. No password, or
  part of one, is sent to Have I Been Pwned or anyone else. See
  [docs/configuration.md](docs/configuration.md#choosing-a-password-what-is-refused-and-the-password-list-fetch).

## Network exposure, by listener

| Listener | Auth | TLS | Notes |
|---|---|---|---|
| HTTP (`api.Server` + static UI) | Session cookie once an account exists (or an API bearer token, read-only, for five `GET` routes only — see "API tokens" above; or an ingest bearer token, scoped to one device, for `POST /api/ingest/routeros` and `POST /api/ingest/router-backup` only — the latter is the sliced HTTPS router-backup push, up to 16MiB reassembled from `<=32KiB` pieces, one transfer per device at a time and 64MiB across every device's transfer combined, spending one ingest-rate-limit reservation per whole transfer rather than per piece); until the first admin exists, only first-run registration (needs the setup code) is reachable | On by default (self-generated or supplied) | See "TLS" above for the zero-config default and the one supported reason (`tls.enabled: false`) to disable it. `/api/healthz` always stays open. `ui.allow` in `config.yaml` (file only, never settable from the UI) can additionally limit which addresses reach this listener at all — a refusal is a plain 403, and the router-facing paths are exempt; see "Recommended deployment hardening" below. |
| Syslog TLS | None | Always (MikroView's only syslog listener) | Accepts and parses any line from any source as if it were a real RouterOS device -- unaffected by auth state. TLS buys confidentiality on the wire and MikroView authenticating itself to the router, but not the reverse: RouterOS's logging action has no client-certificate option, so anything able to reach the port can still connect and inject log lines. |
| WebSocket (`/api/ws`) | Session cookie + same-origin check, once an account exists; refused until the first admin exists | Follows the HTTP listener (`wss://` when TLS is on) | `CheckOrigin` is permissive whenever `Auth.Count() == 0` — moot, since `requireAuth` never lets the request reach this handler before the first admin exists. See `internal/api/ws.go`. |
| Router-backup SFTP drop box (`internal/backupsftp`, issue #394) | Username = device name, password = that device's ingest token, checked against the same token store the syslog push uses; write-only, per-device, no listing/reading/deleting/renaming | SSH transport (host key generated on first start), but see the caveat below — **the router never verifies it** | Off by default; a fresh install starts closed. Opened and closed from Settings → router backups (#1361), password-gated on the way open — closing needs an admin but no password, since closing is the safe direction. The port is always published by `install.sh`/`deploy/docker-compose.yml`; nothing answers on it while the switch is closed. Login isolation, write-only scope and header/quota checks are enforced in `internal/backupvault`/`internal/backupsftp`, not by the transport. |

**RouterOS never verifies this server's host key.** Measured on RouterOS
7.23.3: `/tool fetch mode=sftp` connects to any host key without warning
or a way to pin one, so an on-path attacker between the router and
MikroView can pose as MikroView, complete the SSH handshake, and receive
the router's whole configuration — binary backup, plain-text export, and
the ingest token used to authenticate — in the clear from the router's
point of view. This is not a bug to fix in this listener: RouterOS's
`/tool fetch` simply offers no host-key-pinning option to fix it with.
**Run the push only over a network path you trust** — a LAN or a VPN,
never across the open internet — and treat the port the same way you
would treat an unauthenticated one, because from the router's side it
effectively is. An HTTPS-based alternative path that does verify (via
the CA certificate the wizard already installs) shipped in 0.5.1
alongside SFTP, for deployments that cannot guarantee a trusted path —
see `POST /api/ingest/router-backup` above. See
[configuration.md](docs/configuration.md#router-backups-over-sftp-issue-394)
and [routeros-setup.md](docs/routeros-setup.md#7c-ii-https-only-alternative-for-a-deployment-with-no-open-sftp-port).

## Hardening already in place

These don't change the no-auth threat model above, but they do bound the
damage a hostile or misbehaving LAN device can do:

- The syslog TLS listener caps concurrent connections and closes any
  connection that's gone idle too long, so it can't be used to exhaust
  goroutines/file descriptors by opening connections and never closing
  them (`internal/syslog/tcp_listener.go`'s `ServeTCP`, which
  `internal/syslog/tls_listener.go` wraps in TLS).
- The router-backup SFTP drop box does the same: at most 128 connections
  at once and 8 from any one address, and a connection that goes two
  minutes without sending anything -- including one that never finishes
  the SSH handshake -- is closed, so a host that can reach port 47022
  can't hold goroutines and file descriptors open indefinitely. Closing
  the drop box in Settings also closes every connection still open on it
  (`internal/backupsftp/server.go`'s `Serve`). A revoked or expired token
  is refused at the next file, and again before a file is stored, even on
  a connection already open.
- The WebSocket hub never blocks a slow browser tab from receiving
  events — a full per-client queue evicts its oldest event rather than
  applying backpressure to ingestion, and the drop count is surfaced to
  that client (`internal/hub/hub.go`).
- The main HTTP server sets read/write/idle timeouts, so a client that
  trickles in a request slowly (or never finishes one) can't tie up a
  connection indefinitely (`main.go`). These don't apply to `/api/ws`
  once a connection is upgraded — that path manages its own deadlines.
- The rule/raw-line search filter is matched with Go's RE2 engine, which
  has no catastrophic-backtracking behavior — an expensive or malicious
  regex in a filter can't peg a CPU core (`internal/store/query.go`).
- The behavioral detectors (`internal/detect`) bound their per-source
  tracking state the same way every other buffer in MikroView has an
  explicit ceiling — a scan using many spoofed or ephemeral source IPs
  can't grow that state without bound; the least-recently-active source
  is evicted first once the cap is reached.
- The container image is built on `distroless/static-debian13:nonroot`:
  no shell, no package manager, and it runs as a non-root user.
- Passwords are hashed with Argon2id (64 MiB memory, per-user random
  salt), never stored or logged in plaintext. Login failures are rate-
  limited per username and per source IP, escalate to a lockout and then
  an address ban (gauntlet's `LoginLimiter`; see "What gauntlet adds"
  above), and a failed login takes the same amount of time whether the username
  exists or not (a constant-time comparison against a dummy hash either
  way), so response timing can't be used to enumerate valid usernames.
- **Source-address attribution behind a reverse proxy is opt-in, and
  ignoring forwarding headers is the default.** A forwarding header is
  just text the client sent; honouring one unconditionally would let
  anyone mint a fresh, empty rate-limit bucket per request by varying
  it, which deletes the per-source limiter rather than weakening it. So
  a header is read only when the connection came from an address the
  operator listed in `listen.trustedProxies`, and the chain is then
  walked right-to-left, skipping trusted hops, so a client's forged
  left-hand entries are never what gets used. With no proxies declared,
  only the transport-level peer address counts. The cost of leaving it
  unset behind a proxy is a shared bucket, not a bypass: all users key
  to the proxy's address, so one attacker's failures can lock the
  deployment out of *password* login (the per-username limiter is
  unaffected, as is SSO). See
  [docs/configuration.md](docs/configuration.md#running-behind-a-reverse-proxy).

## Recommended deployment hardening

- Bind the HTTP and syslog ports to a loopback or trusted-LAN-only
  interface — set `MIKROVIEW_LISTEN_HTTP`/`listen.http` to a specific
  address rather than a bare port, and scope the host side of
  `deploy/docker-compose.yml`'s port mappings the same way, rather than
  publishing on every interface. See
  [docs/configuration.md](docs/configuration.md) for the full option
  reference. Concretely: **if a reverse proxy fronts MikroView, publish
  the web port on loopback only** (`-p 127.0.0.1:443:8080`), so the
  proxy is the only way in and nothing on the network can go round it;
  and **firewall the syslog port to your routers' addresses**, since
  that listener authenticates no sender (see the table above). A
  container cannot firewall its own host, which is why this line of
  defence lives here rather than in MikroView.
- **Limit the web UI to the addresses that administer it**, with
  `ui.allow` in `config.yaml` — a list of IPs or CIDRs; anything else
  gets a plain `403`, not the login page. It is not a substitute for
  signing in, and it is not a substitute for the port binding above; it
  is the layer that still holds when a machine on the same LAN is
  compromised. Behind a reverse proxy, set `listen.trustedProxies` as
  well, or the address checked is the proxy's own and the list admits
  everyone through it. Router-facing paths (`/ca.crt`, the two push
  endpoints, the drop-list feed) are exempt, because a router cannot be
  listed in a file it never reads and each already has a tighter gate
  of its own; so is `/api/healthz`, which the container's own health
  check probes from loopback and which never needed a session anyway.

  **It is a file-only setting, and there is no way back in from the
  browser** — the list governs the screen you would edit it on. If you
  lock yourself out, edit the file on the volume and restart. The image
  has no shell, so borrow one:

  ```sh
  docker run --rm -it -v mikroview-etc:/etc/mikroview alpine vi /etc/mikroview/config.yaml
  docker restart mikroview
  ```

  Correct the `allow:` list, or delete the `ui:` block to admit every
  address again. With a bind mount rather than a named volume, edit the
  file on the host and restart. See
  [docs/configuration.md](docs/configuration.md#limiting-which-addresses-can-reach-the-web-ui).
- If you need to view MikroView from outside that LAN, put it behind a
  VPN (e.g. WireGuard/Tailscale) rather than port-forwarding it onto the
  open internet -- creating an account rather than skipping (see
  "Authentication" above), plus TLS being on by default (see "TLS"
  above), meaningfully raise the bar versus MikroView's original
  no-auth/no-TLS posture, but neither is a substitute for not exposing
  an admin interface to the open internet at all in the first place.
- Keep `config.yaml` itself off of any shared/multi-tenant filesystem —
  besides router names/IPs, it may also hold your AbuseIPDB API key
  (`reputation.abuseIPDBKey`) if you've configured one; prefer the
  `MIKROVIEW_ABUSEIPDB_KEY` env var over the YAML field if the file
  itself might be more widely readable than your environment.
- **Give the other secrets as files, not as values**: the SMTP password in
  `notify.smtp.passwordFile`, the Pushover token in
  `notify.pushover.tokenFile`, each secret webhook header in
  `notify.webhook.headerFiles`, and the single sign-on client secret in
  `oidc.clientSecretFile`. A value in `config.yaml` or an environment
  variable is copied into backups, process listings and support bundles.
  MikroView refuses to start if such a file is open to every account on the
  machine, or if the same secret is also given as a value. It never logs a
  file's content, or shows it in the config editor. A plain value still
  works, with a warning in the log at every start. Kubernetes and Docker
  Swarm mount secrets readable by everyone unless told otherwise; see
  [Secrets in files](docs/configuration.md#secrets-in-files) for the
  settings to use.
- The same applies to `flags.storePath`'s default file under
  `/var/lib/mikroview` — it holds real IP addresses and short
  descriptions of what they triggered, so keep it off a shared
  filesystem the same way.
- **Create an account before exposing MikroView beyond a fully trusted
  network** — see "Authentication" above; leaving it open on anything
  wider than a trusted LAN means anyone who reaches it first claims the
  admin account. Keep `auth.storePath`'s file off a shared filesystem
  too, same reasoning as the flags file.
- TLS is already on by default (see "TLS" above) -- there's nothing to
  turn on. If you've deliberately set `tls.enabled: false`, double-check
  it against that section's exact safe-use precondition (an isolated
  reverse-proxy network, never a directly reachable port) before relying
  on it.

## Reporting a vulnerability

This is a small, personally-maintained project without a formal
disclosure program. If you find a security issue, report it privately
through GitHub's vulnerability reporting for this repository:
<https://github.com/tomlawesome/mikroview/security/advisories/new>.
Only the maintainer sees it until a fix is out. Please don't post
details anywhere public first.
