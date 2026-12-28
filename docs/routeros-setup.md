# RouterOS setup

> **There is a guided version of this page inside MikroView.** Sign in as
> an admin and open **your account menu ▸ Run setup…**. It is a
> full-screen wizard. It names and enrols the router for you, generates
> every command below with your own address and port, and tells you as
> each part lands, because each one ends with your router arriving at
> MikroView. It asks you for four things on its first step: the router's
> name, the router's own address (the only address the syslog port opens
> to while its token is pending), and a Yes or No each for pushing router
> state and for a nightly backup. It asks for your password on the next
> step, because minting the token is what opens the port.
>
> Its five steps, in order: **The router**, **Mint the ingest token**, **Paste
> once**, **Tag firewall rules**, **Where setup stands**. They do not
> line up with this page's numbered sections. **Paste once** gives you
> one block with the parts you chose (the certificate, then the logging
> action ending in the enrol line, then the push and the backup), and
> the numbers on that block are the block's own. Where the wizard is
> named here, it is named by its step or by its part of the block, not
> by a number.
>
> That block starts with `{` and ends with `}`. RouterOS reads a braced
> block to its end before it runs any of it, so the whole paste arrives
> intact; pasted bare, the lines after a command that prints progress
> (a `/tool fetch`) are read by that progress display instead and lose
> their start (#1589). If you paste several of this page's blocks at
> once, wrap them the same way. Inside braces the first error stops the
> rest, which is why the certificate fetch below is wrapped to say
> plainly what failed.
>
> This page remains the reference: what the wizard emits, and why. Use it
> if you prefer working from documentation, if you are scripting a fleet,
> or when you want the reasoning behind a step.

![The wizard on its first step, The router: the five steps down the left, with the router's name, address and Yes or No answers beside them](screenshots/setup-wizard-ledger.png)

MikroView never talks to RouterOS's API and never holds a RouterOS
credential. Instead, RouterOS pushes to MikroView: firewall log lines
over syslog (steps 1–3, required), optionally a copy of its own config
for host names and rule lookups (step 4), and optionally a nightly
config backup MikroView keeps encrypted (step 7, issue #394). The
wizard's logging part adds two lines this page's does not — see
"The wizard's enrol rule and enrol line" there. The optional
pushes carry an ingest token MikroView mints for that device — a
MikroView credential on the router, never a router credential in
MikroView. Either way, the router always initiates; MikroView never
connects to it. This is a
one-time configuration on each router you want to monitor.

## Upgrading from a MikroView older than 2026-09-12?

Every released wizard before that date — v0.3.0, v0.4.0 and v0.5.1 —
printed the logging action below without `remote-log-format=syslog`.
Without it, RouterOS gives each syslog message no header of its own, so
a burst of firewall lines can arrive as one undelimited run. If that run
crosses 64 KiB, MikroView has no choice but to discard the rest of it.

**What you'll see:** MikroView reporting oversized or over-long runs
from your router (Settings ▸ ingest names the router when it sees this),
and the Fall and other views looking emptier than they should — the
traffic was there, but the run it arrived in was too long to read.

**The fix:** re-paste the logging block in step 1 below. It's safe to
run again — it adds the logging action if it's missing and updates it in
place if it's already there, so this is exactly how an existing router
picks up the missing flag.

**If you ran step 3 before 2026-09-13, re-run that too.** Every wizard
before that date switched logging *on* for your established/related
accept rule and tried to undo it with an exact match RouterOS 7's own
default firewall never satisfies (`connection-state=established,
related,untracked`, not `established,related` — #1230) — so the undo
silently did nothing and the router logged every packet of every open
connection, not just the ones worth seeing. **Re-pasting step 1 alone
does not fix this.** Re-run step 3 (safe to run again, same as step 1),
or paste just the two repair lines from its end:

```
/ip firewall filter set [find where !dynamic and action=accept and connection-state~"established"] log=no log-prefix=""
/ip firewall filter set [find where !dynamic and action=accept and connection-state~"related"] log=no log-prefix=""
```

Both are safe on a router that was never bitten. Nothing else in this
guide needs re-running.

## 1. Point RouterOS at the container over TLS

MikroView's only syslog listener speaks `remote-protocol=tls` (RFC
5425's syslog-over-TLS port, `6514`, mapped straight through by
`deploy/docker-compose.yml`) — confidentiality for firewall log traffic
on the wire, and MikroView authenticating itself to the router.
Replace `203.0.113.10` with the IP of the Docker host running
MikroView, and `<mikroview-host:port>` with its hostname or IP and
port — the same one shown in your browser's address bar when you open
MikroView (leave off `:port` only when it is 443).

**Requires RouterOS 7.23 or later.** The setup block this guide pastes
is refused by every older release (checked on booted CHR images: 7.22.2
and earlier fail, 7.23 and 7.23.3 enrol and land their first push), and
`remote-protocol=tls`, MikroView's only syslog listener, needs 7.18 or
later in any case. Upgrade RouterOS first.

The router is the one *initiating* the connection here, so — unlike a
browser, where you visit MikroView and get a one-time warning — the
router needs to be told explicitly to trust MikroView's certificate,
or every syslog push will fail closed. Skipping this step is not a
shortcut: without it, `check-certificate=yes` below refuses with

```
failure: SSL: ssl: no trusted CA certificate found (6)
```

which is the honest, safe failure — a router that will send your
firewall logs to *anything* claiming to be MikroView is not a router
you want. Import the certificate once:

```
:do { /tool fetch url="https://<mikroview-host:port>/ca.crt" check-certificate=no dst-path=mikroview-ca.crt } on-error={ :error "MikroView setup stopped: this router could not fetch the MikroView certificate from https://<mikroview-host:port>/ca.crt. Check the router can reach <mikroview-host:port>, then paste the block again." }
/certificate import file-name=mikroview-ca.crt passphrase=""
```

The fetch sits in `:do { … } on-error={ :error "…" }` so that, when it
cannot reach MikroView, the paste stops with that one sentence instead
of importing nothing and carrying on with a router half set up.

If MikroView runs with `tls.enabled: false` — the reverse-proxy
deployment, where the proxy terminates TLS for browsers and the syslog
TLS listener still runs for this router — use `http://` in that URL
instead. MikroView still generates and serves the CA in that case (it is
what the syslog listener presents), but plain HTTP is what is answering
on that port.

`check-certificate=no` here is the one and only place it belongs in
this whole setup: there is nothing to verify against yet, since this
fetch is *getting* the thing to verify against. Every fetch and logging
action after this uses `check-certificate=yes`. If your MikroView
deployment uses your own certificate rather than the self-generated one
(see [configuration.md](configuration.md#tls)), skip this step — your
CA is presumably already trusted some other way.

RouterOS's own list of trusted public roots changes between releases:
7.24.3 removed GoDaddy Class 2. If you rely on a bought certificate
rather than importing MikroView's, check its chain before upgrading a
router past that release. The wizard does not check for this. It does
show an "Ahead of review" caution (and an amber chip in its top bar)
when a router's push reports a RouterOS newer than the commands were
reviewed on; the commands ran and the push arrived, and the caution
says to suspect the newer version first if anything reads wrong.

Then point the router's logging at MikroView:

```
:if ([:len [/system logging action find name=mikroview]] = 0) do={ /system logging action add name=mikroview target=remote remote=203.0.113.10 remote-port=6514 src-address=0.0.0.0 remote-protocol=tls remote-log-format=syslog check-certificate=yes } else={ /system logging action set [find name=mikroview] target=remote remote=203.0.113.10 remote-port=6514 src-address=0.0.0.0 remote-protocol=tls remote-log-format=syslog check-certificate=yes }
```

This block is safe to paste again — a second run updates the existing
action instead of adding another one (#1208).

This does **not** authenticate the router to MikroView — RouterOS's
logging action has no client-certificate option, so anything able to
reach the port can still connect and inject log lines. The trust here
is one-directional: the router verifying MikroView, not the reverse.

`remote-log-format=syslog` gives every message its own standard header
(timestamp and topic), so MikroView can tell where one firewall log line
ends and the next begins even when several arrive at once — a burst of
matching traffic, one connection attempt logged from two different rules
— rather than only when RouterOS happens to send them far enough apart.
Without it, a fast-enough burst can be read as a single garbled line and
the traffic in it silently mismatched (#614).

`src-address=0.0.0.0` tells RouterOS to pick the source address itself,
the same way it already does for the `/tool fetch` pushes elsewhere in
this script — so syslog and HTTPS always leave from the same address.
Pasting this block always sets it, even over a `src-address` a previous
setup left behind: MikroView enrols a router from one address, and a
stale `src-address` pinning syslog to a different one is exactly what
made an owner's own router's pushes get refused after every earlier
paste enrolled it from the address `0.0.0.0` would have chosen anyway
(#1370). MikroView expects the router to pick its own address and to be
told what that address is, not the other way round: don't re-pin
`src-address` afterwards for a reason of your own — declare and enrol
whichever address the router actually arrives from instead.

## 2. Forward firewall log events to it

RouterOS tags firewall rule matches with both the `firewall` category and
`info` severity — forward both:

```
:if ([:len [/system logging find action=mikroview]] = 0) do={ /system logging add topics=firewall,info action=mikroview }
```

This is also safe to paste again — it only adds the rule when it is not
already there (#1208).

### The wizard's enrol rule and enrol line

MikroView's own setup wizard prints two more lines at the end of this
block, the second with a live token already filled in:

```
:if ([:len [/system logging find where action=mikroview and regex~"mikroview-enrol"]] = 0) do={ /system logging add topics=script regex="^mikroview-enrol " action=mikroview }
/log info "mikroview-enrol <token>"
```

The first is a rule of its own for the second. RouterOS passes a
message to a rule only when the message carries every topic the rule
lists, and a line logged from the terminal is `script,info`, never
`firewall` — so the firewall rule above never sends it, and without
this rule the router never enrols (#1593). Its `regex=` narrows it to
lines starting `mikroview-enrol `, so the router's other `script` lines
stay on the router. It is guarded like the others, so pasting it again
adds nothing.

![The end of the wizard's Paste once block just after minting a token: the logging part, then the enrol line with its token blanked out, and the token's expiry beside Copy and Reroll beneath it](screenshots/setup-wizard-send-logs.png)

Before it mints that token the wizard asks for the router's own address
(on **The router**) and for your password (on **Mint the ingest token**). The address is the only one MikroView opens the
syslog port to while the token is pending — a pending token does not
leave the port reachable by everything else on your network — and the
password is asked for because minting is what opens it, so being signed
in as the admin is not enough on its own. **Reroll** mints a fresh
token, so it asks again.

The token is good for 15 minutes; the wizard shows a countdown next to
it with a **Reroll** control if it expires before you paste. The
address that line arrives from becomes the only address MikroView
accepts this router's logs from — lines arriving from any other address
are refused and dropped. Both the wizard and the Entities screen list
refused senders (address, lines, last seen), so a router that looks
silent because it is enrolled under the wrong address is easy to spot
rather than a mystery. If the address you gave was wrong, the router is
turned away and appears there: press it to point the enrolment window at
it, and the token you already pasted stays as it is.

There is no control anywhere to just accept an address by hand: a
router's logs are accepted only once it has presented a valid token.

## 3. Tag your firewall rules

RouterOS firewall log lines don't say "accepted" or "dropped" — that's
only known from *which rule* logged the packet. MikroView decodes this
from the rule's `log-prefix`, using a compact convention:

```
<ACTION>|<rule-slug>|
```

- `A` = accept, `D` = drop, `R` = reject, `L` = log-only/passthrough,
  and any other rule that hands the packet on without deciding its fate
  (jump, return, add-*-to-address-list, fasttrack-connection, notrack,
  the change-* actions, set-priority, route, sniff-*),
  `M` = mangle mark rule (mark-connection, mark-packet, mark-routing),
  `N` = NAT (masquerade, src-nat, dst-nat, redirect, netmap, same).
  `tarpit` has no code: MikroView never tags it.
- `rule-slug` is a short, human-meaningful label (lowercase, hyphens)
- **the trailing `|` is required** — RouterOS concatenates the log-prefix
  directly onto the log message with no guaranteed separating space, so
  without a hard terminator there'd be no reliable way to tell where the
  prefix ends and the rest of the message begins. A prefix missing the
  trailing `|` won't be recognized at all — every event will show up as
  action "unknown" (`?`), un-colored, un-labeled.

**Keep the whole prefix to 15 characters or fewer** (trailing `|`
included). RouterOS's log formatter is known to corrupt/overwrite
adjacent fields once a log-prefix gets much past ~20 characters — 15
stays safely clear of that.

### The universal part: tag rules you already have

You almost certainly already have a firewall rule set. The only thing
that matters is adding `log=yes` and a `log-prefix` to the rules you
want visible — don't recreate your rules, edit them in place. Find the
rule number with `/ip firewall filter print`, then:

```
/ip firewall filter set <rule-number> log=yes log-prefix="A|wan-in|"
```

(`A` here because that example rule accepts traffic — use `D`/`R`/`L`
for a drop/reject/log-only rule instead, and `M`/`N` for the mangle and
NAT rules covered below.) Repeat for whichever rules you want to see in
the live view — your default drop rule and a couple of accept rules is a
good starting point.

The block the setup page prints for this step is the bootstrap: it tags
every drop, reject and accept rule at once with its action's own prefix
(`D|drop|`, `R|reject|`, `A|accept|`), so one label names every rule of
that action. Log every rule and the setup wizard's tag step then give each
of those rules its own label, from its comment (else its interfaces, else
its chain), and leave any prefix you chose yourself alone.

Rules without a `log-prefix` (or without `log=yes` at all) still work —
they show up with action "unknown" and no rule label, since MikroView has
no way to know what RouterOS decided without one.

**Log your accept and drop rules, not only bare `log` rules.** A rule
with `action=log` writes a line and then hands the packet to the next
rule, so it never says what happened in the end — and some flags are
deliberately quiet about traffic your firewall blocked, which they can
only tell from the rule that did the blocking. If the only rules you log
are `L|` ones, those flags have nothing to go on and stay silent.

### If you're starting from a blank firewall

The rules below are an *illustrative example*, not a universal script —
they assume things like a `mgmt` address-list existing and specific
chain/interface naming that won't match your setup. Treat them as a
reference for the pattern (match condition + `action=` + `log=yes
log-prefix=...`), not something to paste in blind:

```
/ip firewall filter add chain=input connection-state=established,related,untracked action=accept
/ip firewall filter add chain=input connection-state=invalid action=drop log=yes log-prefix="D|invalid|"
/ip firewall filter add chain=input protocol=tcp dst-port=22 src-address-list=mgmt action=accept log=yes log-prefix="A|mgmt-ssh|"
/ip firewall filter add chain=input action=drop log=yes log-prefix="D|input-def|"
/ip firewall filter add chain=forward action=accept log=yes log-prefix="A|lan-wan|"
/ip firewall filter add chain=forward action=drop log=yes log-prefix="D|fwd-def|"
```

The first rule is the one with no `log=yes` on it, on purpose. An accept
rule matching established or related traffic sees every packet of every
open connection, so logging it writes your whole traffic volume into the
log and tells you nothing a line at connection-open did not already say.
Section 6 has the measurements. MikroView's setup wizard leaves that
rule alone for the same reason, and the **Log every rule** page marks it
and does not tick it for you.

### NAT rules (optional)

The same `log=yes log-prefix="..."` convention works on `/ip firewall nat`
rules too — no separate setup needed. NAT log lines carry the same
`firewall`/`info` topics filter rules do, so step 2's forwarding rule
above already covers them — nothing to add there. Just tag the NAT rules
you care about:

```
/ip firewall nat set <rule-number> log=yes log-prefix="N|port-fwd|"
```

`N`, not `A`: a NAT rule translates an address, it does not decide
whether the packet lives, so it gets its own action — `natted` — rather
than borrowing a filter verdict it never made.

**This is what buys you an exact answer.** RouterOS never says which NAT
rule performed a translation, so a `log-prefix` you set is the only thing
that can name one. Tag a rule and the "i" button beside a NAT cell shows
you *that rule*. Leave it untagged and the same button can only show the
table split into the rules the event could have come from and the rules
it rules out, with the reason against each — useful, but not an answer.
Push the NAT table too (step 4c) for either to have anything to show.

Events from a NAT rule show up with `chain` set to `srcnat` or `dstnat`
(whichever the rule belongs to). If RouterOS includes its translated-
address annotation in the log line, MikroView shows the post-NAT address
alongside the original source/destination. RouterOS doesn't document a
fixed format for that annotation, so MikroView parses it defensively
(diffing against the already-known address pair rather than assuming a
fixed layout) — if a translated address ever looks wrong for your
RouterOS version, the untouched raw line is still available in the row's
tooltip for comparison.

### Mangle rules and policy routing (optional)

Policy routing — mangle rules marking connections, routes or packets to
steer traffic into a VPN tunnel or across a second WAN — logs the same
way, with `M`:

```
/ip firewall mangle set <rule-number> log=yes log-prefix="M|vpn-route|"
```

Those events show up with action `marked`, and the action filter will
narrow the live view to them.

`M` is not optional decoration here, it is the *only* thing that
identifies the rule. A mangle log line is byte-for-byte the shape of a
filter line — the same chain names, the same fields — and RouterOS
prints neither the action nor the mark it set. Without the prefix
MikroView has nothing to read the answer off, so the events land in
"unknown" alongside genuinely unparseable ones. (The one exception,
which needs no tagging, is a `srcnat`/`dstnat` line carrying RouterOS's
translated-address annotation: that line states the translation, so
MikroView reads `natted` straight off it.)

**Mind the volume before you turn this on.** `mark-packet` rules match
every packet rather than every connection, which is your whole traffic
throughput arriving as log lines — the same trap as logging the
established/related accept rule. Start with the `mark-connection` or
`mark-routing` rule at the head of the chain, not all of them.

## 4. Push router state for names and rule lookups (optional)

Everything above — syslog, rule tagging — is the complete setup.
**Walking away here is a perfectly good outcome**: MikroView already
shows every event, action, and (once you've tagged rules per step 3)
which rule matched. Nothing below changes that.

What this section adds: RouterOS *pushes* a copy of its own config —
address lists, firewall/NAT rules, DNS static entries, DHCP leases,
ARP, WireGuard peers — to MikroView every 15–30 minutes. Three things
follow from that:

- **Host names.** An address MikroView already logs shows up as a name
  (`camera.lan`, not `203.0.113.2`) wherever the router has named it —
  a DNS static entry, a DHCP lease, or a WireGuard peer comment.
- **Rule and NAT lookup buttons.** Click the "i" beside a rule or NAT
  cell on an event row to see the full rule — its comment, chain,
  action — not just the short `log-prefix` slug from step 3. For a NAT
  translation the button answers one of two different questions, and
  says which: a rule you tagged with a `log-prefix` is named outright,
  and an untagged one can only be narrowed down — see "NAT rules" above
  for why tagging is worth the two minutes.
- **Suggested watchlist entries.** Named devices and ports an existing
  rule already blocks show up as review-and-accept suggestions
  (**Expect ▸ Watchlist ▸ Suggestions**) instead of the watchlist
  starting as a blank page — see
  4c-ii below and
  [configuration.md](configuration.md#suggested-watchlist-entries-issue-243).
  This is the one item on this list that needs more than the filter-rule
  push in 4c: without 4c-ii's DHCP-lease/ARP blocks too, there is
  nothing to suggest a device from.

This never gives MikroView a RouterOS password, and MikroView never
connects to your router — the router connects to MikroView, on its own
schedule, the same direction syslog already flows. It authenticates
with an *ingest token*: a credential minted in MikroView and pasted
into the script below, distinct from the read-only API tokens covered
in [configuration.md](configuration.md#api-tokens-read-only), and
scoped to exactly one router.

**Requires RouterOS 7.13 or later** for `:serialize to=json`, which the
script below uses to build its payload, and does not exist before 7.13
(`bad command name serialize`) — moot in practice, since MikroView's
setup already requires 7.23 or later for the whole
guide.

### 4a. Certificate trust

Already done in step 1, if you set up syslog first — this push uses the
same imported CA, not a second trust step. If you're somehow doing this
before step 1, go do that CA import now, then come back here.

### 4b. Mint an ingest token

In MikroView, sign in as an admin, open **Settings**,
find "Which machines may speak" among the side doors, set the kind
dropdown to **Ingest**, and pick the device the token speaks
for — this is what scopes it. The list offers every router MikroView
knows about: those declared under `devices:` in `config.yaml`, and any
that has simply sent syslog (marked *not in config.yaml*, identified by
its source IP).

Both work, with one thing to know if you pick an undeclared router: the
token's scope is the device id as it was at that moment. Declaring that
router later under `devices:` **with an explicit `id`** renames it, and
the token then scopes to an identity nothing uses any more — pushes keep
returning `200` while the enrichment silently stops. Declaring it with
no `id` is safe: the id defaults to its `sourceIp`, which is exactly
what it already had. Otherwise, reissue the token after declaring it.
See [configuration.md](configuration.md).

Underneath all of this is one rule: the token's device must equal the
event's deviceId, or the push and the traffic it's meant to enrich land
under two different identities and nothing tells you why. A multi-homed
router — one with an address on every subnet it routes, which is most
of them — is the usual reason it doesn't: syslog is stamped with
whichever interface's address faces MikroView, and that's frequently
not the address you declared as `sourceIp`. If pushes return `200` in
the audit log but the "i" popups still say no data has been pushed,
check whether the device id the token is scoped to actually matches the
`deviceId` on the events you're looking at — a mismatched source
address is the most likely cause. The setup wizard does not compare
addresses with `sourceIp`. What it does catch: when lines arrive from an
address that is not the enrolled one, its **Paste once** step shows a
"refused · <address>" chip and a warning box with the fix and the enrol
line to paste again, or an **enrol at <address> instead** link. The fix is changing `sourceIp` in
`config.yaml` to the address that's actually arriving, then restarting
and reissuing any token minted for the old identity. Pinning the
router's `src-address` to force it back onto the declared address isn't
the fix any more (#1370): the wizard's logging part now always sets
`src-address=0.0.0.0` — RouterOS picks the address itself, the same way
`/tool fetch` already does for the HTTPS pushes — so a pinned value only
survives until the block is pasted again.

Or via the API. Minting a token is an admin action, so the call has to
carry an admin's browser session: `<your session cookie>` is the
`mikroview_session=…` cookie `POST /api/auth/login` sets (see the
[API reference](configuration.md#api-reference)). Copy it from your
browser's developer tools, or sign in with curl first and let it keep
the cookie for you, then use `-b jar` on the call below in place of the
placeholder.

Keep the password off the command line when you do. Anything in `-d` is
recorded in your shell history and is visible in the process list to
every other account on that machine, for as long as the command runs.
Read it into a variable instead, and send the body on standard input:

```
read -rsp 'mikroview password: ' MV_PASS && echo
curl -k -c jar -X POST https://<mikroview-host:port>/api/auth/login \
  -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
  --data-binary @- <<JSON
{"username":"<your-admin-username>","password":"$MV_PASS"}
JSON
unset MV_PASS
```

`-k` is here because MikroView generates its own certificate on first
run, which nothing else has signed. Drop it once you have put a
certificate the machine trusts in front of MikroView — see
[the TLS section](configuration.md#tls).

```
read -rsp 'mikroview password: ' MV_PASS && echo
curl -k -b <your session cookie> -X POST https://<mikroview-host:port>/api/tokens \
  -H 'Content-Type: application/json' -H 'X-Requested-With: mikroview' \
  --data-binary @- <<JSON
{"name":"office-router","kind":"ingest","device":"office-router","password":"$MV_PASS","expiresAt":"never"}
JSON
unset MV_PASS
```

The call asks for your admin password again. `"expiresAt":"never"` keeps
the router's token from lapsing; leave it out and the token gets the
default lifetime.

The response's `value` field is the token — shown exactly once, the
same one-time-display every MikroView token uses. **One token per
router, never shared.** This isn't caution for its own sake: any
RouterOS user holding the built-in `read` policy can print a script's
source in full, token included (`/system script get <name> source`),
so the credential is only ever as private as the router's own user
list. Scoping it to one device means a compromised or careless router
can misreport its own state, never another router's.

### 4c. The push script

This example pushes your firewall filter table — the one the rule
lookup button reads. Each field below is renamed from RouterOS's own
property name to MikroView's schema on the way out (`log-prefix`
becomes `logPrefix`, `src-address-list` becomes `srcAddressList`) —
that renaming is what the `:local rec {...}` line is doing, one field
at a time, and it's the one place a typo silently breaks the feature
without RouterOS complaining, so copy it carefully. Verified against a
real RouterOS 7.23.3 router before writing this down:

```
:local recs [:toarray ""]
:foreach i,v in=[/ip/firewall/filter print as-value] do={
  :local rec {"ordinal"=$i; "id"=($v->".id"); "comment"=($v->"comment"); "chain"=($v->"chain"); "action"=($v->"action"); "srcAddressList"=($v->"src-address-list"); "logPrefix"=($v->"log-prefix"); "dstPort"=($v->"dst-port"); "protocol"=($v->"protocol"); "log"=($v->"log"); "dstAddress"=($v->"dst-address"); "srcAddress"=($v->"src-address"); "connectionState"=($v->"connection-state"); "inInterface"=($v->"in-interface"); "inInterfaceList"=($v->"in-interface-list"); "outInterface"=($v->"out-interface"); "disabled"=[/ip/firewall/filter get ($v->".id") disabled]; "dynamic"=[/ip/firewall/filter get ($v->".id") dynamic]; "packets"=[/ip/firewall/filter get ($v->".id") packets]; "bytes"=[/ip/firewall/filter get ($v->".id") bytes]}
  :set recs ($recs, {$rec})
}
:local payload [:serialize to=json value={"kind"="filter-rule"; "page"=1; "pages"=1; "routerosVersion"=[/system/resource get version]; "records"=$recs}]
/tool fetch url="https://<mikroview-host:port>/api/ingest/routeros" http-method=post http-data=$payload http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
```

**Update MikroView before you update this script.** MikroView refuses a
push containing a field it does not recognise, rather than ignoring the
extra — that strictness is deliberate (it is how a typo in a field name
becomes an error instead of a silently missing column), but it means a
router sending the newer script to an older MikroView gets a `400` and
stops pushing. The other order is safe: an older script against a newer
MikroView just leaves the new fields unset.

`log`, `dstAddress` and `srcAddress` were added for issue #274: they are
what lets MikroView tell you that a watchlist entry can never match
because no rule on this router logs traffic in its scope. `log` is the
important one — a rule with `log=no` sends nothing at all, whatever else
it matches, and without this field MikroView had to guess from whether a
`log-prefix` happened to be set, which is wrong in both directions.

`connectionState`, `inInterface` and `outInterface` were added for issue
#408. The Doors from the internet panel uses the first two to decide which
rules face the internet, and the ports and logging-tune views use the two
interface fields to say who a rule lets in and whether it crosses a
boundary that logs nothing. `connection-state` is a *set*
— `established,related` is two values — and MikroView takes it either as
the array RouterOS sends or as a comma-joined string, so
`($v->"connection-state")` can go straight in with no conversion.

`inInterfaceList` was added for the Doors from the internet panel.
A rule written `in-interface-list=LAN` with no `in-interface` used to
look like a door open to the internet, because the push carried only
`in-interface`. The push now also sends `interface-list-member`
(`/interface/list/member`, #1548), so MikroView knows which interfaces each
list holds: a rule scoped to a list that holds the WAN interface shows as a
door, and one scoped to a list that does not shows as nothing (a list never
seen in the pushed members counts as empty). A rule that also names a source
address or address list, or any list rule on a router whose script has never
pushed `interface-list-member`, still shows under "not judged" with its
condition, counted apart on the map and never claimed as a door. Re-paste
the script to start pushing the members.

`packets` and `bytes` were added for issue #435: RouterOS keeps a
per-rule hit counter whether or not the rule logs, so the "Log every
rule" helper can show a rule's real cost — "fired 41,000 times in the
last day" — beside its tick-box before you switch logging on for it.

`disabled`, `packets` and `bytes` are read with `get` by the rule's own
`.id` rather than off `$v`, because `print as-value` does not carry
them (issue #1409): on RouterOS 7.18.2 and 7.24.4 alike it leaves out
both counters, so `($v->"packets")` sends nothing, and on 7.18.2 it
leaves out `disabled` too, so a disabled rule arrives looking enabled.
`get` answers all three on both
(`docs/routeros-verification-logs/<version>-push-filter-counters.log`).
A counter can pass 2^31 on a busy rule; MikroView takes it up to 2^53.

`dynamic` was added for issue #1577 and is read with `get` the same
way: with fasttrack on, RouterOS keeps a dynamic "special dummy rule to
show fasttrack counters" first in the table and `print as-value` returns
it, but `/export` leaves it out. The row is kept and marked so MikroView
can skip it: it is never labelled or proposed. A push from a setup block
older than this field cannot say which row that is, so Log every rule
shows no hit counts for that router until the setup block is pasted again.

`id` was added for issue #1627: it is RouterOS's own id for the rule (its
`.id`, such as `*1A`), and MikroView uses it to find a rule that has no
comment of its own
(`docs/routeros-verification-logs/7.23.3-rule-id.log`). Until the setup
block is pasted again, a push without it makes Log every rule refuse such
a rule, and the setup wizard list it with a tick box you cannot use.

A rule can go between the table being read and its own `get`s (you delete
one while the push runs, or a dynamic one expires). RouterOS 7.23.3 and
7.25.3 answer a `get` on a row that has gone with nothing and no error
(issue #1833). The block above is the short form; the one the wizard
renders (and the `raw-rule` block in
[4c-iii](#4c-iii-blocklist-rules-and-counts)) checks every
value it read with `get` and leaves the row out if any answered nothing
(`:typeof` says `nothing` or `nil`); any other answer keeps the row, and a
counter of 0 is an answer. The other rows keep their
numbers, and the next push agrees. It also wraps each row in `:onerror`
and, if a `get` does fail, looks the row up by `.id`: gone, and it is
skipped; still there, and the error is raised again, so the script stops
and MikroView is not sent a table that looks whole with a row missing
(issue #1547). The `raw-rule`, `address-list` and `ip-service` blocks do
the same. Each checks the values it reads with `get`: `disabled`,
`dynamic`, `packets` and `bytes` for filter rules; `disabled`, `packets`
and `bytes` for raw rules; `dynamic` for address lists; `disabled` for
services.

`routerosVersion` on the payload (not on a record — it describes the
router, not a rule) is the router telling MikroView which RouterOS it is
running, so MikroView can warn when a command it shows you was written
against a different version. It is read straight from
`[/system/resource get version]`. The wizard uses it to warn you: when a
router's release is outside the range these commands were checked
against, and when a release changed something these commands depend on
(7.24.3's root-certificate change is the first). Leave it out and
everything still works — you just
get no version-mismatch warning later.

`dstPort`/`protocol` were added for issue #243's suggested-watchlist-entries
feature: without them MikroView has no way to know which ports a rule
that's already blocking traffic actually covers. RouterOS's own
`dst-port` is unset (empty) on most "drop everything on this chain"
rules and a list or range ("22,23", "1000-2000") on ones that scope by
port — both push through as a plain string, unparsed, since MikroView
only needs to display and match it, never compute on it.

Line by line:

- `:local recs [:toarray ""]` starts an empty list. `{}` on its own is
  *not* an empty array in RouterOS script — it's read as an empty code
  block — so this is the working idiom, not a stylistic choice.
- `:foreach i,v in=[...] do={...}` walks every filter rule; `i` is its
  position (which becomes `ordinal` — the number you'd see in
  `/ip firewall filter print`), `v` is the rule's own data.
- `:local rec {"ordinal"=$i; ...}` builds one renamed record. `($v->"comment")`
  reads a field off `v` by RouterOS's own property name.
- `:set recs ($recs, {$rec})` appends `rec` to the list. **The `{$rec}`
  wrapping is required** — `:set recs ($recs, $rec)` without it looks
  identical but silently *merges* each record's keys into one giant
  map instead of building a list of separate records, and MikroView's
  strict decoder refuses the result outright (an unexpected shape,
  not a helpful error naming which field).
- `:local payload [:serialize to=json ...]` turns the whole thing into
  the JSON body — `kind` names which table this is, `page`/`pages` are
  `1`/`1` here since one filter table comfortably fits one push (see
  pagination below for a large rule set), and `routerosVersion` is the
  router's own version, the one field on the payload rather than on a
  record. It is optional, and it is the same line in every block.
- `/tool fetch ... output=none` sends it. `output=none` because a
  scheduled script has no console to print to; drop it if you're
  testing this by hand and want to see the result.

### 4c-ii. DHCP leases and ARP -- what issue #243's suggestions feature needs

MikroView's watchlist can *suggest* entries from named devices it
already knows about (**Expect ▸ Watchlist ▸ Suggestions** -- see
[configuration.md](configuration.md#suggested-watchlist-entries-issue-243)),
but only once it's actually been sent DHCP leases and ARP entries.
Without this section pushed, that feature has nothing to suggest from --
it isn't a separate opt-in, it's this data or nothing.

Same pattern as filter rules, two more independent blocks (each is its
own push, since a payload carries exactly one `kind`). Verified against
a real RouterOS 7.23.3 router, including the one genuinely surprising
part: a lease nobody's DHCP client has actually requested yet -- a
static lease you typed in by hand, say -- has no `host-name` at all, not
an empty one. `($v->"host-name")` on that lease still evaluates fine and
serializes as JSON `null`, which MikroView already treats as "no
hostname" (the same way it already treats an unset `dst-port`) -- so
this reaches MikroView correctly either way, named or not.

```
:local leaseRecs [:toarray ""]
:foreach i,v in=[/ip/dhcp-server/lease print as-value] do={
  :local rec {"hostname"=($v->"host-name"); "mac"=($v->"mac-address"); "address"=($v->"address")}
  :set leaseRecs ($leaseRecs, {$rec})
}
:local leasePayload [:serialize to=json value={"kind"="dhcp-lease"; "page"=1; "pages"=1; "records"=$leaseRecs}]
/tool fetch url="https://<mikroview-host:port>/api/ingest/routeros" http-method=post http-data=$leasePayload http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none

:local arpRecs [:toarray ""]
:foreach i,v in=[/ip/arp print as-value] do={
  :local rec {"address"=($v->"address"); "mac"=($v->"mac-address")}
  :set arpRecs ($arpRecs, {$rec})
}
:local arpPayload [:serialize to=json value={"kind"="arp"; "page"=1; "pages"=1; "records"=$arpRecs}]
/tool fetch url="https://<mikroview-host:port>/api/ingest/routeros" http-method=post http-data=$arpPayload http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
```

Each block uses its own variable names (`leaseRecs`/`leasePayload`,
`arpRecs`/`arpPayload`) rather than reusing `recs`/`payload` from 4c --
all three blocks end up in the same scheduled script (4e), in the same
top-level scope, and RouterOS script doesn't scope a `:local` to just
its own `:foreach`.

ARP has no name of its own, but pushing it still earns its keep: a
device's DHCP lease can go stale between the router's own renewal
cycles, while ARP reflects what's actually answering right now.
MikroView prefers ARP's address over a same-MAC lease's when both are
pushed, for exactly that reason (the choice is made in
`internal/suggest`'s candidate generation; `internal/routerstate` just
holds what each router pushed).

**Other tables** follow the identical pattern, swapping the source
command and the field names for MikroView's schema names -- worth
adding if you want the rule/NAT lookup buttons or host-name resolution
to cover more than filter rules and DHCP/ARP:

| `kind` | Source command | Fields |
|---|---|---|
| `address-list` | `/ip/firewall/address-list print as-value` | `list`, `address`, `comment`, and `dynamic` read with `get` (7.18.2's `print as-value` leaves it out) |
| `filter-rule` | `/ip/firewall/filter print as-value` | `ordinal` (loop index), `comment`, `chain`, `action`, `srcAddressList` ← `src-address-list`, `logPrefix` ← `log-prefix`, `dstPort` ← `dst-port`, `protocol`, `log`, `dstAddress` ← `dst-address`, `srcAddress` ← `src-address`, `connectionState` ← `connection-state` (a set — send it as-is), `inInterface` ← `in-interface`, `inInterfaceList` ← `in-interface-list`, `outInterface` ← `out-interface`, and `disabled`, `dynamic`, `packets`, `bytes` read with `get` -- see the example above |
| `nat-rule` | `/ip/firewall/nat print as-value` | `ordinal` (loop index), `comment`, `chain`, `action`, `logPrefix` ← `log-prefix`, `toAddresses` ← `to-addresses`, `toPorts` ← `to-ports`, `dstPort` ← `dst-port`, `protocol`, `inInterface` ← `in-interface`, `inInterfaceList` ← `in-interface-list`, `outInterface` ← `out-interface`, `srcAddress` ← `src-address`, `dstAddress` ← `dst-address`, `disabled`, `dynamic` |
| `dns-static` | `/ip/dns/static print as-value` | `name`, `address` |
| `dhcp-lease` | `/ip/dhcp-server/lease print as-value` | `hostname` ← `host-name`, `mac` ← `mac-address`, `address` |
| `arp` | `/ip/arp print as-value` | `address`, `mac` ← `mac-address` |
| `ip-address` | `/ip/address print as-value` | `address`, `network`, `interface`, `comment` |
| `interface-list-member` | `/interface/list/member print as-value` | `list`, `interface` -- which interfaces each interface list holds, so a rule scoped by `in-interface-list` can be judged against the WAN interface (#1548) |
| `ip-service` | `/ip/service print as-value` | `name`, `disabled` (read with `get`: 7.18.2's `print as-value` leaves it out), `port`, `address` (the address restriction — send as-is; empty means no restriction, reachable from anywhere), `availableFrom` ← `available-from` (the same restriction under its 7.24 name: send both, a router fills only one), `certificate` (the certificate *name* only, for `www-ssl`/`api-ssl`; `none` when unset, which MikroView reads as no certificate), `dynamic` |
| `wireguard-interface` | `/interface/wireguard print as-value` | `name`, `comment`, `publicKey` ← `public-key`, `listenPort` ← `listen-port` |
| `wireguard-peer` | `/interface/wireguard/peers print as-value` | `publicKey` ← `public-key`, `allowedAddress` ← `allowed-address` (**send the array as-is**), `endpointAddress` ← `endpoint-address`, `comment`, `lastHandshake` ← `last-handshake` (absent if never handshaken), `currentEndpointAddress` ← `current-endpoint-address`, `rx`, `tx`, `disabled`, `interface` ← `interface` (which WireGuard interface this peer belongs to) |
| `ppp-active` | `/ppp/active print as-value` | `name`, `service`, `address`, `callerId` ← `caller-id`, `uptime` -- covers L2TP, PPTP, SSTP and OVPN alike; a session's presence in the push is itself the up/down signal |
| `raw-rule` | `/ip/firewall/raw print as-value`, then `/ipv6/firewall/raw print as-value`, into one list | `family` (`ip` or `ipv6`, written by the script), `ordinal` (loop index, per family), `comment`, `chain`, `action`, `srcAddressList` ← `src-address-list`, `dstAddressList` ← `dst-address-list`, `logPrefix` ← `log-prefix`, `log`, and `disabled`, `packets`, `bytes` read with `get` -- see [4c-iii](#4c-iii-blocklist-rules-and-counts) |
| `address-list-count` | `print count-only` on both address-list menus, per blocklist name | `list`, `family`, `count`, `loadedAt` -- see [4c-iii](#4c-iii-blocklist-rules-and-counts) |

`ip-service` (#1329) is pushed by default, same as `address-list` and
`ip-address` above -- it tells MikroView what the router's own
management services (`telnet`, `ftp`, `www`, `www-ssl`, `ssh`, `api`,
`api-ssl`, `winbox`) actually are, rather than inferring exposure from
traffic. Its field names are RouterOS 7's documented `/ip/service`
properties, confirmed against a live CHR 7.23.3 router (#1405).

A real router's `/ip/service` table actually returns twelve rows, not
eight: the four extra (`dhcpclient`, `btest`, `discover`,
`reverse-proxy`) are RouterOS's own runtime services, marked
`dynamic=yes` and carrying no `address` property at all -- unlike the
eight above, which always carry `address` (empty when unrestricted).
`dynamic` is what lets MikroView leave those four out of what it shows
as a router's management services; a router still running a script
pasted before this field existed is still handled correctly, since
MikroView falls back to the address-key distinction on the server side.

Every block's payload may carry `"routerosVersion"=[/system/resource get
version]` alongside `kind`/`page`/`pages`, exactly as 4c's does. It is
optional and it is the same line everywhere; there is nothing per-kind
about it.

Two fields are **sets**, not single values, and RouterOS sends them as
arrays: a WireGuard peer's `allowed-address` (a peer can route several
CIDRs) and a filter rule's `connection-state`. Pass them straight
through — `"allowedAddress"=($v->"allowed-address")` — and MikroView
takes the array. Joining them into a comma-separated string by hand
still works, so a script written against an earlier version of this page
does not have to change, but there is no reason to write a new one that
way.

For host names, `dns-static` and `dhcp-lease` (above) are the two worth
adding first — they're what turns a raw IP into `nas.lan` everywhere
MikroView shows one. **A name pushed by the router always wins** over a
label you've set inside MikroView for the same address — manage names
for anything the router already knows about *in RouterOS*, not in
MikroView's UI; anything the router doesn't cover stays exactly as
you set it there.

**A pushed name only applies to that router's own traffic.** If you
monitor more than one router, a name `office-router` pushes is used on
events MikroView received from `office-router`, and nowhere else. That
is the same one-router blast radius the ingest token itself has (step
4b): a compromised or careless router can misname the hosts it sees,
never the hosts another router sees. Two sites both using
`192.168.1.0/24` therefore don't contaminate each other's names either.

For this to line up, the `device` you name on the token must be the
same identifier the device has in MikroView — the `id` of its entry
under `devices:` in `config.yaml`. That is already true of the rule
and NAT table lookups, so if those work for a router, host names will
too. If you push under a name MikroView doesn't otherwise know, that
router's traffic simply shows unnamed hosts.

No `read,write` or `sensitive` policy is needed for any of this —
`read,test` (below) is enough, and WireGuard *private* keys never
appear in a `read`-policy script's view at all, only public ones.

### 4c-iii. Blocklist rules and counts

MikroView's blocklist page writes address lists named `mv-bl-<list>`
(`mv-bl-spamhaus6` for IPv6) and drop rules in raw prerouting. The push
script the wizard renders today (version 9) does three things for them,
verified against real RouterOS 7.18.2 and 7.24.4 routers
(`docs/routeros-verification-logs/<version>-push-blocklist.log`; the
line that leaves out a deleted row, #1833, was verified on virtual
routers running 7.23.3 and 7.25.3):

- **The `address-list` block leaves them out**, with
  `print as-value where !(list~"^mv-bl-")`. A blocklist can hold 15,000
  entries, far more than the roughly 64 KiB `/tool fetch` can POST, and
  an address-list page that size would stop arriving at all.
- **A `raw-rule` block** sends both raw tables in one page:

```
:local rawRecs [:toarray ""]
:foreach i,v in=[/ip/firewall/raw print as-value] do={
  :local mvId ($v->".id")
  :onerror mvErr in={
    :local rec {"family"="ip"; "ordinal"=$i; "comment"=($v->"comment"); "chain"=($v->"chain"); "action"=($v->"action"); "srcAddressList"=($v->"src-address-list"); "dstAddressList"=($v->"dst-address-list"); "logPrefix"=($v->"log-prefix"); "log"=($v->"log"); "disabled"=[/ip/firewall/raw get ($v->".id") disabled]; "packets"=[/ip/firewall/raw get ($v->".id") packets]; "bytes"=[/ip/firewall/raw get ($v->".id") bytes]}
    :if ((([:typeof ($rec->"disabled")] != "nothing") && ([:typeof ($rec->"disabled")] != "nil")) && (([:typeof ($rec->"packets")] != "nothing") && ([:typeof ($rec->"packets")] != "nil")) && (([:typeof ($rec->"bytes")] != "nothing") && ([:typeof ($rec->"bytes")] != "nil"))) do={ :set rawRecs ($rawRecs, {$rec}) }
  } do={
    :if ([:len [/ip/firewall/raw find where .id=$mvId]] > 0) do={ :error $mvErr }
  }
}
:foreach i,v in=[/ipv6/firewall/raw print as-value] do={
  :local mvId ($v->".id")
  :onerror mvErr in={
    :local rec {"family"="ipv6"; "ordinal"=$i; "comment"=($v->"comment"); "chain"=($v->"chain"); "action"=($v->"action"); "srcAddressList"=($v->"src-address-list"); "dstAddressList"=($v->"dst-address-list"); "logPrefix"=($v->"log-prefix"); "log"=($v->"log"); "disabled"=[/ipv6/firewall/raw get ($v->".id") disabled]; "packets"=[/ipv6/firewall/raw get ($v->".id") packets]; "bytes"=[/ipv6/firewall/raw get ($v->".id") bytes]}
    :if ((([:typeof ($rec->"disabled")] != "nothing") && ([:typeof ($rec->"disabled")] != "nil")) && (([:typeof ($rec->"packets")] != "nothing") && ([:typeof ($rec->"packets")] != "nil")) && (([:typeof ($rec->"bytes")] != "nothing") && ([:typeof ($rec->"bytes")] != "nil"))) do={ :set rawRecs ($rawRecs, {$rec}) }
  } do={
    :if ([:len [/ipv6/firewall/raw find where .id=$mvId]] > 0) do={ :error $mvErr }
  }
}
:local rawPayload [:serialize to=json value={"kind"="raw-rule"; "page"=1; "pages"=1; "routerosVersion"=[/system/resource get version]; "wizardVersion"=9; "records"=$rawRecs}]
/tool fetch url="https://<mikroview-host:port>/api/ingest/routeros" http-method=post http-data=$rawPayload http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
```

  `disabled`, `packets` and `bytes` are read with `get` by the rule's own
  `.id` rather than off `$v`, because `print as-value` does not carry
  them: on both releases it leaves out the counters, and on 7.18.2 it
  leaves out `disabled` even for a disabled rule, so that rule would
  arrive looking enabled. (`print stats as-value` has the counters but
  drops `src-address-list`, `log` and `log-prefix`, so neither print
  alone is enough.)
- **An `address-list-count` block** sends how many entries each
  blocklist holds instead of the entries. It counts every name the page
  can write, on both families, whether or not the router holds that
  list, so the block reads the same whichever lists are on:

```
:local blcRecs [:toarray ""]
:foreach n in={"mv-bl-spamhaus";"mv-bl-spamhaus6";"mv-bl-et";"mv-bl-cins";"mv-bl-blde";"mv-bl-greensnow";"mv-bl-dshield";"mv-bl-bindef"} do={
  :local c4 [/ip/firewall/address-list print count-only where list=$n]
  :local t4 ""
  :if ($c4 > 0) do={ :onerror mvErr4 in={ :set t4 [/ip/firewall/address-list get ([find where list=$n]->0) creation-time] } do={ :if ([:len [/ip/firewall/address-list find where list=$n]] > 0) do={ :set t4 [/ip/firewall/address-list get ([find where list=$n]->0) creation-time] } } }
  :set blcRecs ($blcRecs, {{"list"=$n; "family"="ip"; "count"=$c4; "loadedAt"=$t4}})
  :local c6 [/ipv6/firewall/address-list print count-only where list=$n]
  :local t6 ""
  :if ($c6 > 0) do={ :onerror mvErr6 in={ :set t6 [/ipv6/firewall/address-list get ([find where list=$n]->0) creation-time] } do={ :if ([:len [/ipv6/firewall/address-list find where list=$n]] > 0) do={ :set t6 [/ipv6/firewall/address-list get ([find where list=$n]->0) creation-time] } } }
  :set blcRecs ($blcRecs, {{"list"=$n; "family"="ipv6"; "count"=$c6; "loadedAt"=$t6}})
}
:local blcPayload [:serialize to=json value={"kind"="address-list-count"; "page"=1; "pages"=1; "routerosVersion"=[/system/resource get version]; "wizardVersion"=9; "records"=$blcRecs}]
/tool fetch url="https://<mikroview-host:port>/api/ingest/routeros" http-method=post http-data=$blcPayload http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
```

  `loadedAt` is the first entry's `creation-time`, in the router's own
  clock and format (`2026-10-01 04:17:02`), or empty for a list the
  router does not hold. The blocklist loader fills a `-next` list and
  then renames it with `set list=`, and that rename keeps each entry's
  `creation-time`, so this is when the list was loaded. The two locals
  per family carry their own names (`c4`/`c6`) because both sit in one
  `do={}` scope.

  Reading that time can fail while a loader is swapping the list under
  the push (issue #1547). The block then looks again: a list with no
  entries left sends `loadedAt` empty; one that still has entries is
  read once more, and a real failure stops the script. That push may
  carry the count from just before the swap; the next one corrects it.

Both blocks need only the `read,test` policy the rest of the push uses.

### 4d. Pagination, for a large rule set

`/tool fetch` refuses a POST body over roughly 64KiB — measured
against a real router, not documented by MikroTik. A single filter
table (or lease table, or ARP table) stays well under that for most
deployments (a few hundred rules serialize to tens of kilobytes), so
the one-page script above is enough until it isn't. If `[:len $recs]`
(or `$leaseRecs`/`$arpRecs`) output starts running into the low
hundreds, split it with `:toarray` slicing and increment `page`/`pages`
accordingly — each page is a complete, independent JSON document;
MikroView never reassembles pages, so partial delivery degrades to
"less enrichment," never a corrupted table.

### 4e. Schedule it

One script, all the blocks from 4c and 4c-ii concatenated in order —
`:local` names don't collide between them (see 4c-ii's own note on
why), and each block's `/tool fetch` is an independent push, so one
failing (say, a momentary network blip) doesn't stop the others in the
same run.

```
:if ([:len [/system script find name=mv-push]] = 0) do={ /system script add name=mv-push policy=read,test source="<the blocks from 4c and 4c-ii as one line: first every \ becomes \\, then every " becomes \", every $ becomes \$, and every line break becomes \n>" } else={ /system script set [find name=mv-push] policy=read,test source="<the same one-line source>" }
:if ([:len [/system scheduler find name=mv-push]] = 0) do={ /system scheduler add name=mv-push interval=20m policy=read,test on-event="/system script run mv-push" } else={ /system scheduler set [find name=mv-push] interval=20m policy=read,test on-event="/system script run mv-push" disabled=no }
:execute script=":local done false; :for i from=1 to=12 do={ :if (!\$done) do={ :do { /system script run mv-push; :set done true } on-error={ :delay 15s } } }"
```

The last line starts the first push in the background instead of
waiting 20 minutes for the schedule. It tries up to 12 times, 15
seconds apart — about three minutes — because MikroView refuses a push
from a router until its enrol line has arrived (#1591), and it stops at
the first push that is accepted. If none is, it gives up quietly and
the schedule takes over. It does not run in the foreground: a push's
`/tool fetch` progress output would otherwise take the terminal's
input and swallow the start of whatever you pasted after it (#1589).

The escaping is not optional, and neither is its order: inside
`source="…"` RouterOS reads `$v` as a variable to substitute, so an
unescaped script is saved with its variables already replaced by
nothing. Backslashes go first, so the `\` the other three steps add are
not doubled. Line breaks become `\n` because before RouterOS 7.19 the
terminal drops a line break pasted inside a quoted string: a source
spread over several lines saves on 7.18 as one run-on line that does
nothing (#1416). Written as `\n`, the whole command is one line, and the
script RouterOS saves still has one command per line. This is exactly
what the wizard does to the same blocks.

If you would rather not do it by hand, MikroView's setup wizard (**your account menu ▸ Run setup…**,
with Push router state answered Yes) prints these three lines as one part of its block, with
your host, your token and the escaping already in it — copy, paste,
done. WinBox's script dialog
is the other way out: its **Source** field takes the script body as
written in 4c, unescaped, because there is no enclosing string there.

`policy=read,test` only — no `write`, no `sensitive`. The scheduler
entry stores no credential of its own; the only secret involved is the
bearer token embedded in the script's own source, held to the same
`read`-policy-can-read-it caveat as step 4b describes. 15–30 minutes
is plenty: this data changes when you edit your firewall, not every
few seconds.

### If you're doing this in WinBox instead

The two commands above map to **System → Scripts → +** and **System →
Scheduler → +**. The script dialog has options the CLI commands never
mention, and its defaults are not the CLI's:

- **Policy** — WinBox pre-ticks *every* policy for a new script.
  Untick everything except **read** and **test**: `read` is what lets
  the script print the tables it pushes, `test` is what `/tool fetch`
  needs, and nothing in this script changes config (`write`), manages
  users (`policy`, `password`), or reads secrets (`sensitive`). The
  scheduler entry needs the same two ticked — RouterOS refuses to run
  a script whose policies the scheduler doesn't also hold, so a
  `read,test` script under a default scheduler runs, but not the
  other way round.
- **Don't Require Permissions** — leave unchecked. Checking it lets
  any user able to run scripts run this one with the *script's*
  permissions instead of their own. This setup has no use for that.
- **Owner** — filled in automatically with the account that saves the
  script; nothing to set.
- **Last Time Started / Run Count** — read-only status, empty until
  the first run. After **Run Script** (or the scheduler firing), Run
  Count incrementing tells you the script ran — it does *not* tell
  you the pushes landed, which is what step 5 checks.

And paste the source with `<mikroview-host:port>` and the token already
filled in — the dialog saves placeholders without complaint, and the
failure only surfaces later as `failure:` lines in `/log print`.

### 4f. What the script tells MikroView about your own setup

One block of the push script is not router data at all. It reports back
what the setup wizard left on this router, so MikroView can tell when a
router is running an out-of-date copy of it.

It sends, once per push:

- every logging action still pointed at this MikroView instance — not
  only one named `mikroview`. Where it sends logs (`remote`,
  `remote-port`, `src-address`), how (`target`, `remote-protocol`,
  `remote-log-format`, `check-certificate`) (#1373: an older setup's
  action, or one of RouterOS's own built-ins repointed here, still
  counts — anything sending logs to this instance is reported, whatever
  it is named);
- every `/system logging` rule pointing at one of those actions — its
  `topics`, and whether it is disabled.

Plus one number: which version of the wizard wrote the script you
pasted.

Nothing else from your logging configuration is sent. Any action not
pointed at this instance, your other rules, and everything else the
router logs stay on the router — MikroView asks only about what is
sending logs here.

Why it needs telling: the script on your router is a copy, and MikroView
never connects to a router to look at it (that is a design rule, not a
missing feature). So the router is the only thing that can say what it
has. With the report, each router's card in MikroView says one of:

- nothing at all — what the router has is what the current wizard would
  write;
- `setup behind · Re-enrol… gives the setup block to paste again` — an older
  wizard wrote this script, or the action or its rules no longer match what
  the wizard writes;
- `setup never reported · Re-enrol… gives the setup block to paste again` —
  the script predates this report entirely, so the router has never said.

Only an admin sees the second half of each line, after the dot, and only in
Entities, where the button is. The Fleet panel, and anyone who is not an admin,
gets just `setup behind` or `setup never reported`.

Only four things count as a mismatch on the `mikroview` action itself:
where the logs are sent (`remote`, `remote-port`), the format they are
sent in (`remote-log-format`), and the rules' `topics`. Anything else
you have changed on that action is yours, and MikroView leaves it
alone.

The fix in every case is the same: **Re-enrol…** on the router's card in
Entities, then paste the setup block it gives. (Not **Run setup…**: for a
router that is already enrolled it opens "Where setup stands", which has no
block.) The logging block updates what is already
there rather than adding a second copy of it, so re-pasting a router
that is already correct changes nothing.

Any *other* action still sending logs here is a different kind of
finding — not a mismatch on `mikroview`'s own setup, but a leftover from
an earlier one — and gets its own line and its own fix; see "Cleaning
up an earlier setup" near the end of this guide.

## 5. Verify

On the router, confirm entries are being generated and sent:

```
/log print where topics~"firewall"
```

Then check MikroView picked it up — either watch the live view in the
browser, or:

```
curl -k https://<mikroview-host:port>/api/devices
```

(`-k` skips certificate verification — expected against MikroView's
self-generated certificate; see [docs/install.md](install.md#the-one-line-install).)

A router that's sending traffic but isn't yet in `config.yaml` still
shows up here, labelled by its source IP with `"configured": false` —
that's how you find the IP to add. See [configuration.md](configuration.md).

If you set up step 4, run the script once by hand (`/system script run
mv-push`) rather than waiting for the scheduler, then check the rule
lookup button on an event row whose rule you tagged — it should show
that rule's comment and RouterOS ordinal instead of "no data pushed
yet". `/system script run mv-push` with no output means it worked;
`/tool fetch` failing prints a `failure:` line to the console the same
way step 4a's own certificate check does, including the same
untrusted-CA text if step 4a was skipped or the `<mikroview-host:port>`
placeholder wasn't replaced consistently between the two.

If you also set up 4c-ii, check **Expect ▸ Watchlist ▸ Suggestions**: a named device
or an already-blocked port should show up under the Undecided filter
within a few minutes of the push landing (suggestions regenerate in the
background periodically, not instantly on push -- see
[configuration.md](configuration.md#suggested-watchlist-entries-issue-243)).
Nothing showing up there usually means no lease on your network has a
reported hostname yet, or no rule has both `action=drop`/`reject` and a
specific `dst-port` -- both real, common states, not a broken push.

## 6. Recommended logging posture: log connections, not traffic

Steps 1–3 make MikroView show what your router logs. This section is
about choosing *what to log* — because the default instinct on both
ends of the spectrum is wrong, and the difference between a good
posture and a bad one is roughly two orders of magnitude of volume
with no loss of signal.

The failure mode on the noisy end: logging on broad accept rules that
match `established`/`related` traffic. Every packet-bearing flow then
logs its tail over and over — lines that carry no connection-level
information at all, because the interesting fact (this connection was
opened, by whom, to where) was only ever present at its birth. On a
real deployment this measured as ~90% of all volume from two such
rules, ~51M events/day at ~594 events/sec average — compressing the
default 120MiB event buffer to **4–6 minutes** of visible history.
Removing logging from those two rules alone (nothing else) cut
sustained volume by 97–99%, to ~12–14 events/sec measured across the
following days — and stretched the same buffer to **several hours**,
while the deny signal that had been drowned (a steady ~14 unsolicited
WAN drops/minute) became visible in the top rules for the first time.

The failure mode on the quiet end: logging only drops. A drops-only
log is blind to every attack that *works* — successful inbound is an
accept, a compromised device phoning home is an accept, lateral
movement between segments is an accept. The things most worth seeing
are all accepts; they just need logging at the connection level, not
the packet level.

The posture, as a starting point any deployment can adapt:

| Rule | Log? | Why |
|---|---|---|
| accept established/related (or fasttrack) | **no** | the tail of a connection already seen at birth — zero detection signal |
| accept **new** WAN→LAN (port-forwards) | **always** | inbound success: the highest-signal line there is, at tiny volume |
| accept **new** LAN→WAN | yes | each device's first contact with each destination — the compromise/exfiltration signal |
| accept new LAN→LAN / inter-VLAN | yes | lateral movement |
| known-chatty internal services (DNS to the local resolver, NTP, mDNS) | quiet accept rules **above** the loggers | a *chosen, named* blind spot instead of drowning |
| drops | yes | cheap, and already the norm |

Three caveats that belong next to that table, not in a footnote:

- **Never add `connection-state=new` to an existing accept rule as the
  "fix".** That changes what the rule *accepts*, not just what it
  logs — established traffic that matched the rule yesterday stops
  matching it today, and you have black-holed live connections. The
  safe shape is an earlier no-log accept for
  `connection-state=established,related`, so the broad rule below it
  only ever sees — and therefore only ever logs — connection opens.
  (This is also why a log-only `action=passthrough` rule placed above
  an accept is a safe way to add logging without touching policy at
  all.)
- **Match that rule on what its `connection-state` *contains*, never on
  the whole value.** RouterOS 7's own default firewall writes it as
  `connection-state=established,related,untracked` — three values, not
  two — so `[find connection-state=established,related]` selects
  nothing on a stock RouterOS 7 router and says nothing about having
  selected nothing. MikroView shipped exactly that mistake once (#1230)
  and a live router went from ~15 to ~1500 events/sec. Use
  `[find where connection-state~"established"]` (`~` is RouterOS's
  regex match, and it does work on this field), and prefer leaving
  logging off to switching it on and undoing it afterwards: an undo that
  misses is silent, and it is your log that pays for it.

**If you ran MikroView's step 3 before this was fixed, your router is
still flooding** — the old block switched logging on and the undo
missed, so those rules kept `log=yes`. Two lines turn it back off, and
they are safe to run on a router that was never bitten:

```
/ip firewall filter set [find where !dynamic and action=accept and connection-state~"established"] log=no log-prefix=""
/ip firewall filter set [find where !dynamic and action=accept and connection-state~"related"] log=no log-prefix=""
```

Those same two lines now end the wizard's **Tag firewall rules** step, so
re-running it repairs the router as well as tagging it. One line per term rather than
one with `or`: two `~` tests in a single `find` is the form checked
against a real router.
- **Fasttrack changes what the filter chain sees.** With a
  `fasttrack-connection` rule in place, established packets bypass most
  of the chain entirely — which is fine for this posture (the
  connection open still traverses and still logs), but it means a
  logging rule placed *below* the fasttrack rule may see far less than
  you expect. Check with `/ip firewall filter print stats`: a logger
  whose counters barely move while traffic flows is being bypassed,
  not idle.
- **Per-packet volume and flow duration are bandwidth questions, and
  NetFlow is the right tool for them** (`/ip traffic-flow`). MikroView
  is a log interrogator on purpose: it answers *who connected to what,
  when, and what the firewall decided*. If the question is "how many
  gigabytes did this flow move", logging more firewall lines will
  never answer it — export flow data to a NetFlow collector instead,
  and keep the firewall log for decisions.

Section 3's tagging convention applies to everything this posture
logs: give each logging rule a distinct `log-prefix`, and MikroView's
per-rule counts will tell you — in numbers, within a day — whether any
single rule is dominating your volume and deserves the same scrutiny
the established-accept rules got above.

## 7. Back up the router's configuration (optional)

Issue #394. A router can push a copy of its own configuration to
MikroView every night — the binary `.backup` that restores it whole on
a replacement, and the readable `.rsc` export you can open in Settings
and compare against the night before (#895). The export has its secrets
taken out twice over: once by RouterOS, as the script writes the file,
and once by MikroView as it arrives and again each time its rules for
what counts as secret grow, so no password MikroView recognises reaches
the readable copy.
**MikroView is the place you turn to when the router is gone**, so this
is worth setting up before that day, not after. See
[configuration.md](configuration.md#router-backups-over-sftp-issue-394)
for the server side (the retention and quota rules, the missed-push
receipt in Settings) and [SECURITY.md](../SECURITY.md) for the trust
caveat below.

### 7a. Turn the drop box on

Settings → router backups has a "drop box: closed / open on port N" row
(#1361) — opening it re-checks your password and shows the trust caveat
below; closing needs no password, since closing is the safe direction.
The same group's **deliver by** row chooses between this SFTP drop box
and the HTTPS path in 7c-ii.
The setup wizard's first step, **The router**, offers the same control
(**Open it now**) if you answer Yes to a nightly backup while the drop
box is still closed. Skip this
section entirely if you are taking the HTTPS-only path in 7c-ii: it
needs no second port, and so nothing to turn on here.

### 7b. The token

The same ingest token that pushes syslog/state (step 4b) authenticates
this too — `internal/backupsftp` checks the SFTP login against the same
token store, not a second credential. If you have already minted one
for this router, reuse it; nothing here needs a token of its own kind.

### 7c. The script

```
:if ([:len [/system script find name=mv-backup]] = 0) do={ /system script add name=mv-backup policy=read,write,test,sensitive source="\n  /system backup save name=mv-backup dont-encrypt=yes\n  /export hide-sensitive file=mv-export\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-backup.backup dst-path=<device>.backup\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-export.rsc dst-path=<device>.rsc\n  /file remove mv-backup.backup\n  /file remove mv-export.rsc\n" } else={ /system script set [find name=mv-backup] policy=read,write,test,sensitive source="\n  /system backup save name=mv-backup dont-encrypt=yes\n  /export hide-sensitive file=mv-export\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-backup.backup dst-path=<device>.backup\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-export.rsc dst-path=<device>.rsc\n  /file remove mv-backup.backup\n  /file remove mv-export.rsc\n" }
:if ([:len [/system scheduler find name=mv-backup]] = 0) do={ /system scheduler add name=mv-backup interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup" } else={ /system scheduler set [find name=mv-backup] interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup" disabled=no }
:execute script=":local done false; :for i from=1 to=12 do={ :if (!\$done) do={ :do { /system script run mv-backup; :set done true } on-error={ :delay 15s } } }"
```

The script's source is one line, its line breaks written as `\n`, on
purpose: before RouterOS 7.19 the terminal drops a line break pasted
inside a quoted string, so a source spread over several lines saves on
7.18 as one run-on line that does nothing (#1412). Paste it as it
stands; the script RouterOS saves still has one command per line — the
backup, the export, the two uploads and the two removals.

`<device>` is both the SFTP username and the destination file stem —
it must be the router's own device id, the same identity the token is
scoped to. The binary save is asked for `dont-encrypt=yes` on purpose:
that copy is the true restore copy and MikroView never holds a second
password to open an encrypted one.

The export is taken with `hide-sensitive`, which is RouterOS's own pass
over the text: passwords, pre-shared keys and private keys are left out
of the file before it goes anywhere. MikroView runs a second pass of
its own as the file arrives, and replaces anything that got past the
first with `"<removed>"`. It blanks:

- every setting MikroTik documents as sensitive;
- any setting whose name contains `password`, `passphrase`, `secret` or
  `psk`, or ends in `-key`, `-pin` or `-token` (except `public-key`,
  which is public).

When in doubt a value is blanked, since the readable copy is never sent
back to a router. The same goes inside a script's text, where it blanks:

- those settings, such as the `password=` in the `mv-backup` script
  above;
- script variables and array keys with such a name, however they are
  spelt (`apiKey`, `API_KEY`);
- in the script's own strings, the value of an `Authorization:`,
  `X-Auth-Key:` or `X-API-Key:` header (the token in the push script),
  a URL's password, a URL parameter with a secret name and a Telegram
  bot token.

In each case the value goes and the rest of the script stays. A secret
kept anywhere else in a script, under a name MikroView does not
recognise, stays in the readable copy.

When that second pass finds something, the stored file gets a line at
the top saying how many values went and on which lines — a removal you
can see, rather than a silent gap.

When a MikroView upgrade changes those rules, every stored export is
cleaned again the next time MikroView starts (or, with a vault
passphrase set, the next time the vault is unlocked), and every read is
cleaned on the way out until then. A MikroView backup archive made
before the upgrade still holds its exports as they were until it is
restored. That readable copy is what **read** and **compare with
previous** show you in Settings, and reading either is written to the
audit log with your name.

The two files have names of their own on purpose: `mv-backup.backup` is
the restore copy and `mv-export.rsc` is the readable one, so neither
line has to be read twice to tell which is which. **Push the binary
first**, as written above: MikroView opens a new stored generation when
a `.backup` arrives and attaches the `.rsc` to it, so sending them the
other way round leaves you with two half-generations instead of one
pair. The last line starts the script once in the background, so the
first pair does not wait for 03:00, and retries it for about three
minutes while it fails, the same way as step 4e's push.

`policy=read,write,test,sensitive` is wider than the push script's
`read,test` (4e): `write` and `sensitive` are what `/system backup
save` and `/file remove` need, `test` is what `/tool fetch` needs, and
`sensitive` on the script itself is also what stops a `read`-only
RouterOS user printing the token back out of the saved source — the
same caveat step 4b's own token warning describes.

### Only on a network you trust

RouterOS's SFTP client never verifies MikroView's host key (measured on
RouterOS 7.23.3) — an attacker on the path between the router and
MikroView could pose as MikroView and receive the pair and the token in
plain sight. Run this over a LAN or a VPN you control, never across the
open internet. See [SECURITY.md](../SECURITY.md) and 7c-ii below, the
HTTPS-based path that does verify, for a network that cannot guarantee
that.

### 7c-ii. HTTPS-only alternative, for a deployment with no open SFTP port

Issue #955. If your network path to MikroView is HTTPS only — a reverse
proxy in front of it, with nothing else reachable — the SFTP push in 7c
cannot work, because it needs its own port (`backup.listen`, 47022 by
default) open all the way through. The alternative: the router reads its
own backup and export files in small pieces (32KB or less) and sends
each piece as a normal HTTPS request to the same address and token step
4 already uses, instead of opening a second connection.

**Pick SFTP (7c) unless you genuinely cannot open that second port.**
SFTP sends the whole file in one upload; HTTPS-only sends it in a dozen
or more separate pieces, which is more moving parts to go wrong. It has
been run end-to-end against a real router (RouterOS 7.23.3, 2026-09-10):
a router made its backup, sent it in pieces, and both files arrived
whole and unchanged. So it works — it is simply the longer way round.

One thing to know before you rely on it: if the token in step 4b is
wrong or has been removed, the router does not report "rejected". It
prints a message about not being able to read the reply, because
MikroView's refusal does not carry a header RouterOS insists on for that
case. If a push stops working and the router complains about the reply
rather than about permission, check the token first.

**What it counts against.** An ingest token may make 120 requests per
15 minutes, shared with that router's ordinary `/api/ingest/routeros`
pushes. A whole backup push costs one of those however many pieces the
file arrives in, because it is counted when the router announces the
transfer rather than per piece — so a backup and its export together are
two, and only a scheduler running this every few minutes can run out.
Each announced transfer then carries at most the number of pieces it
declared plus eight retries, and is abandoned if more arrive; a piece
naming a transfer MikroView is not holding — one already finished, given
up on, or never announced — costs a request like any other push.

The wizard prints this path when the deployment's backup transport is
set to `https`, with the script below and its scheduler entry carrying
your own address and token. The transport is chosen once for the
deployment, in Settings → router backups' **deliver by** row (`sftp`
unless changed; the row calls `PUT /api/setup/backup-transport`, see
[configuration.md](configuration.md)), so every browser gets the same
one. The wizard itself only asks Yes or No for a nightly backup. It does not wait on 7a, since there is no drop box to open. 4b's
token is still what authenticates it.

To paste it by hand instead:

```
/system backup save name=mv-backup dont-encrypt=yes

/export hide-sensitive file=mv-export

:local bakSize [/file get mv-backup.backup size]
:local bakTotalSlices (($bakSize + 32767) / 32768)
:local bakBegin [:serialize to=json value={"op"="begin"; "kind"="backup"; "totalBytes"=$bakSize; "totalSlices"=$bakTotalSlices}]
:local bakBeginResp [/tool fetch url="https://<mikroview-host:port>/api/ingest/router-backup" http-method=post http-data=$bakBegin http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes as-value output=user]
:local bakTransferId (([:deserialize from=json ($bakBeginResp->"data")])->"transferId")
:local bakSent 0
:local bakIndex 0
:while ($bakSent < $bakSize) do={
  :local bakTake ($bakSize - $bakSent)
  :if ($bakTake > 32768) do={ :set bakTake 32768 }
  :local bakChunk [/file read file=mv-backup.backup offset=$bakSent chunk-size=$bakTake as-value]
  :local bakData64 [:convert ($bakChunk->"data") from=raw to=base64]
  :local bakSlice [:serialize to=json value={"op"="slice"; "transferId"=$bakTransferId; "index"=$bakIndex; "data"=$bakData64}]
  /tool fetch url="https://<mikroview-host:port>/api/ingest/router-backup" http-method=post http-data=$bakSlice http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
  :set bakSent ($bakSent + $bakTake)
  :set bakIndex ($bakIndex + 1)
}
/file remove mv-backup.backup

:local rscSize [/file get mv-export.rsc size]
:local rscTotalSlices (($rscSize + 32767) / 32768)
:local rscBegin [:serialize to=json value={"op"="begin"; "kind"="rsc"; "totalBytes"=$rscSize; "totalSlices"=$rscTotalSlices}]
:local rscBeginResp [/tool fetch url="https://<mikroview-host:port>/api/ingest/router-backup" http-method=post http-data=$rscBegin http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes as-value output=user]
:local rscTransferId (([:deserialize from=json ($rscBeginResp->"data")])->"transferId")
:local rscSent 0
:local rscIndex 0
:while ($rscSent < $rscSize) do={
  :local rscTake ($rscSize - $rscSent)
  :if ($rscTake > 32768) do={ :set rscTake 32768 }
  :local rscChunk [/file read file=mv-export.rsc offset=$rscSent chunk-size=$rscTake as-value]
  :local rscData64 [:convert ($rscChunk->"data") from=raw to=base64]
  :local rscSlice [:serialize to=json value={"op"="slice"; "transferId"=$rscTransferId; "index"=$rscIndex; "data"=$rscData64}]
  /tool fetch url="https://<mikroview-host:port>/api/ingest/router-backup" http-method=post http-data=$rscSlice http-header-field=("Content-Type: application/json,Authorization: Bearer <your ingest token>") check-certificate=yes output=none
  :set rscSent ($rscSent + $rscTake)
  :set rscIndex ($rscIndex + 1)
}
/file remove mv-export.rsc
```

```
:if ([:len [/system script find name=mv-backup-https]] = 0) do={ /system script add name=mv-backup-https policy=read,write,test,sensitive source="<the script above as one line: first every \ becomes \\, then every " becomes \", every $ becomes \$, and every line break becomes \n>" } else={ /system script set [find name=mv-backup-https] policy=read,write,test,sensitive source="<the same one-line source>" }
:if ([:len [/system scheduler find name=mv-backup-https]] = 0) do={ /system scheduler add name=mv-backup-https interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup-https" } else={ /system scheduler set [find name=mv-backup-https] interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup-https" disabled=no }
:execute script=":local done false; :for i from=1 to=12 do={ :if (!\$done) do={ :do { /system script run mv-backup-https; :set done true } on-error={ :delay 15s } } }"
```

Same rule as step 4e, in the same order, and for the same reasons —
this script is nothing but `$bakSize`, `$rscSlice` and their kin, and
an unescaped `source="…"` would save it with every one of them expanded
away; left on several lines, it saves on 7.18 as one run-on line
(#1416). WinBox's **Source** field takes the script as printed above,
unescaped.

Same binary/export pair as 7c (unencrypted restore copy, `hide-sensitive`
export into `mv-export.rsc`, binary sent first), just carried by
`/tool fetch` POSTs instead of an SFTP upload:
each file is read back in `<=32KiB` pieces (`/file read`'s own
`chunk-size` cap), base64-encoded, and sent as its own JSON request --
one `"op":"begin"` declaring the file's size and slice count, then one
`"op":"slice"` per piece, to the same address and `<your ingest token>`
step 4 already uses. `mv-backup-https` is a separate scheduler entry
from `mv-backup` (7c's SFTP one) so both can exist without a name
collision; run only the one your network path actually needs.

If you want to generate this yourself rather than pasting it,
`internal/routeros.BackupPushScript` and `BackupPushScheduleCommands`
in this repository render the exact script above, minus the SFTP-specific
`port=`/`user=`/`dst-path=` values 7c's form still has.

### 7d. Verify

Settings' `router backups` group (admin-only) lists what has arrived
per router, with `download .backup` / `.rsc` and a note of when each
was last seen, and holds the drop box and deliver-by rows. A router that has pushed at least twice and then misses
its usual interval shows an amber receipt there — MikroView learns the
interval from the pushes themselves, never from this scheduler line,
since an operator could change that on the router without MikroView
knowing.

A `keep…` link on a router's newest generation marks it kept, with a
comment saying why (`before the 7.16 upgrade`); its other generations
sit behind an `earlier…` expander, and every kept one for that router
gets its own line below, with `edit…` and `release…` beside it. A kept
generation costs nothing to hold — it stops counting towards the ten
generations retention keeps and is never touched by low-space cycling
— but releasing one is the one way to free vault space by hand: it
goes back into the ordinary ten, in its own place by age, where the
oldest may then be dropped as normal.

Restoring is your own act on the replacement router
(`/system backup load`) — MikroView never connects to a router to apply
one; it only ever reads the header to confirm what arrived.

## 8. Block known-bad addresses (optional)

MikroView's blocklist page (Settings ▸ drop list ▸ **Block known-bad
addresses…**, or the wizard's optional offer on its last step on first run) builds a
block that makes this router fetch published known-bad lists from their
own sources and drop what is on them in raw prerouting. Paste it like
the blocks above; it re-sets the push from step 4 with the two kinds in
[4c-iii](#4c-iii-blocklist-rules-and-counts), so the page can see what
the router holds. The lists, their terms and the undo are in
[configuration.md](configuration.md#block-known-bad-addresses-on-the-router-optional-1360).
It needs RouterOS 7.23 or later; checked end to end on real 7.18.2,
7.22.3 and 7.24.4 routers (before the floor moved to 7.23), and on CHR 7.23 (#1601)
(`docs/routeros-verification-logs/<version>-blocklist.log`).

## Adding another router

In the app, the Entities screen's "+ add a router" berth opens the same
wizard on **The router**. That is the screen an administrator gets
for the fleet, so everything below is there; the standalone Fleet screen
a read-only account sees carries the same router cards without the
actions.

![The Entities routers row: a card per router already enrolled, and "+ add a router" as the last berth](screenshots/entities-add-a-router.png)

Each router's card also carries **Re-enrol…**, which opens the wizard at
**Mint the ingest token** for that router — for a router you have
replaced or given a new address, where the old token's address no longer
applies. Beside the routers, a card per refused sender appears whenever
there is something to show — an address that has sent lines without a
valid enrol line — so you can tell an unrecognised address apart from a
router that simply is not sending yet. There is no control on it that
accepts an address: a router is accepted only by presenting a token.

![A refused-sender card beside a router card on Entities: an address whose lines have no enrolled router, with no control that would accept it](screenshots/entities-refused-sender.png)

**Run setup…** is unchanged: it still opens the wizard where your setup
stands, which on a first run is **The router**.

Working from this document instead of the wizard: repeat steps 1–3
above for the new router, and give it whatever name you use when you
declare it under `devices:` in `config.yaml` (see step 4b).

## Cleaning up an earlier setup

MikroView has changed what it puts on a router more than once (`src-address`
pinned to `0.0.0.0` since #1370; before that, the plain-format action). Every
router you upgraded across one of those changes may still be running
whatever the *old* setup left, alongside the new one, unless something
told you to remove it — and until #1373, nothing did. This is not
hypothetical: one router carried the built-in `memory` and `remote`
actions, both quietly repointed at MikroView by an old setup and both
still sending from an address the current wizard never uses, while the
router's own `memory` log sat empty and every line from those two
actions showed up as an unexplained "refused" sender.

Since #1373, the push script (step 4c) reports every logging action still
pointed at this instance, not only the one named `mikroview` — see "4f.
What the script tells MikroView about your own setup" above. Anything
else it finds gets its own line on that router's card, plus the exact
commands to fix it, in a box captioned "Paste into the router's
terminal":

- **another action of MikroView's own, from an earlier setup** — its
  rules are removed, then the action itself;
- **a RouterOS built-in (`memory`, `remote`, `disk`, `echo`) repointed
  here** — reset to its factory target, never removed: RouterOS creates
  these at boot and refuses to remove them;
- **a `src-address` other than `0.0.0.0`**, or **the old UDP/514 or
  plain-TCP syslog** — named alongside whichever of the two findings
  above applies, since the fix is the same paste either way.

A refused-sender card (see "Adding another router" above) also says so
when the address is one of an enrolled router's own — the same
repointed-built-in case, seen from the other side.

**Whoever changes what the wizard sets on a router ships this file's own
rule with it**: a change to what step 1–4 pastes is not finished until
the cleanup for whatever it replaces is written too, here and in the
detector behind the router card. The promote-to-main checklist carries
this as its own line.
