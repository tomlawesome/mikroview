// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import (
	"fmt"
	"net"
	"regexp"
	"strings"

	"github.com/tomlawesome/mikroview/internal/blcatalogue"
)

// The RouterOS command templates the setup wizard renders (#320), moved
// here from frontend/src/lib/setupsteps.ts by #436 so the API can render
// them server-side (#435 needs them there regardless) and the frontend
// stops holding RouterOS command syntax at all.
//
// Every one of these takes a dialect, even though mikroview holds
// exactly one today ("a", see dialects.go) -- the parameter is the seam
// a second dialect would use, not a currently-live switch. Every command
// is emitted with the operator's real values already in it: the wizard
// never renders a placeholder, since a saved script still containing
// `<mikroview-host>` was one of the failures that prompted this feature
// in the first place, and it fails much later, somewhere else.

// quote escapes s for use inside a RouterOS double-quoted string:
// backslash first, then quote, so an already-escaped backslash cannot
// swallow the quote-escape that follows it (#1095). Every value this
// package places inside a quoted string goes through this rather than
// its own hand-rolled escaping, so there is exactly one place the rule
// can be wrong.
func quote(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	return s
}

// QuoteScriptString escapes s for the inside of any RouterOS
// double-quoted string that RouterOS itself may still interpret --
// quote()'s backslash-then-quote rule, plus `$` as `\$`, because
// RouterOS expands `$name` and `$[cmd]` inside a double-quoted string
// wherever one appears, not only inside a script's own source="..."
// body. Exported for internal/droplist (#1224 hardening, security
// review): the .rsc feed places an operator-authored entry reason
// inside a RouterOS comment="..." on an /import line, and without this
// a reason of `blocked $[/user add name=x]` would run as a command the
// moment the router imports the generated script, not merely display
// as text. This is that one place the escaping rule lives, rather than
// a second copy of it in a package that has to trust it stays in step.
func QuoteScriptString(s string) string {
	return strings.ReplaceAll(quote(s), `$`, `\$`)
}

// scriptSource escapes a whole script body for the inside of a
// `source="..."` value: QuoteScriptString's backslash/quote/dollar
// rule -- a push script is nothing but `$v`, `$alRecs` and their kin,
// and unescaped, RouterOS would save a script with every variable
// already substituted away to nothing.
//
// Newlines go in as `\n` escapes, so every script add is one console
// line (#1360). RouterOS before 7.19 drops a line break typed inside a
// double-quoted argument -- 7.19's CHANGELOG: "console - disallow
// incomplete double-quoted arguments (allows multiline string
// pasting)" -- so on 7.18.2 a pasted multi-line source="..." saved as
// one run-on line and the script did nothing
// (docs/routeros-verification-logs/7.18.2-blocklist.log). #394 proved
// the multi-line form on 7.23.3, where it works; the escaped form saves
// the same script on every release.
func scriptSource(body string) string {
	return strings.ReplaceAll(QuoteScriptString(body), "\n", `\n`)
}

// scriptAdd wraps a script body in the `/system script add` that saves
// it under name, so what the wizard hands over is one block the
// operator pastes into the terminal as it stands (#1131). The form it
// replaced printed the body in one box and
// `source="<paste the script above>"` in another, which asked the
// operator to nest one clipboard inside another and to do the escaping
// this function does.
//
// Guarded by a find, same idiom and same reason as SyslogCommands'
// action line (#1266): docs/routeros-setup.md promises re-pasting a
// wizard block is safe and changes nothing on a router that is already
// correct. An unguarded add broke that promise -- re-pasting step 4 or
// step 6b after a wizard version bump left the router with a second
// mv-push or mv-backup-https script rather than the new one replacing
// the old.
func scriptAdd(name, policy, body string) string {
	source := scriptSource(body)
	return fmt.Sprintf(`:if ([:len [/system script find name=%s]] = 0) do={ /system script add name=%s policy=%s source="%s" } else={ /system script set [find name=%s] policy=%s source="%s" }`, name, name, policy, source, name, policy, source)
}

// SchedulerAdd wraps a `/system scheduler add` in the same guarded
// idiom scriptAdd uses for a script: add only when no entry of that
// name exists yet, otherwise set the existing one to match. settings is
// everything after `name=<name>` -- interval, start-time, policy and
// on-event -- passed identically to both branches so a re-paste
// converges an existing entry rather than leaving it as it was.
//
// Guarded for the same reason scriptAdd is (#1266): an unguarded add
// left a second mv-push, mv-backup or mv-backup-https scheduler entry
// on the router when a wizard block was pasted a second time, so the
// script it runs fired twice as often as intended rather than merely
// twice at setup.
// Exported because internal/droplist generates a scheduler entry of its
// own, for the drop-list pull, and was pasting it bare -- the guard has
// to be the same one or the two drift.
//
// The set branch names disabled=no because `set` changes only the
// properties it names (v0.6.0 pre-release audit, Security stage). An
// entry the operator had turned off -- the drop list's own EmptyList
// renders `/system scheduler disable` -- otherwise stayed off through a
// re-paste that reported success, so the schedule silently never ran
// again. add needs no such thing: a new entry is enabled already.
// A script has no disabled property, so scriptAdd has no equivalent.
func SchedulerAdd(name, settings string) string {
	return fmt.Sprintf(`:if ([:len [/system scheduler find name=%s]] = 0) do={ /system scheduler add name=%s %s } else={ /system scheduler set [find name=%s] %s disabled=no }`, name, name, settings, name, settings)
}

// Hostname strips a port. Certificate names never carry one, so this is
// what tls.hosts is compared against. It handles every form
// validSetupAddress accepts: bare host, host:port, [ipv6]:port, and a bare
// IPv6 literal with no port (#1507) -- which net.SplitHostPort rejects for
// its extra colons, so the input comes back unchanged rather than cut at
// its last group.
func Hostname(hostPort string) string {
	if host, _, err := net.SplitHostPort(hostPort); err == nil {
		return host
	}
	// A bracketed IPv6 literal with no port.
	if len(hostPort) > 2 && hostPort[0] == '[' && hostPort[len(hostPort)-1] == ']' {
		return hostPort[1 : len(hostPort)-1]
	}
	return hostPort
}

// PortOf takes the port out of a listen address like ":6514" or
// "0.0.0.0:6514" -- the router needs the port, not the bind address.
// An input with no splittable port comes back unchanged.
func PortOf(listenAddr string) string {
	if _, port, err := net.SplitHostPort(listenAddr); err == nil {
		return port
	}
	return listenAddr
}

// CaTrustCommands is step 1: fetch mikroview's certificate authority and
// import it, so the router will open a TLS connection to it at all.
//
// The fetch sits in `:do { } on-error={ :error "..." }` (#1589): the
// wizard's block is pasted wrapped whole in `{ ... }`, where a runtime
// error ends the rest of the block, so a fetch that cannot reach this
// instance stops the setup with one plain sentence naming what failed
// rather than RouterOS's bare "failure: timeout connecting" and a
// half-applied router.
func CaTrustCommands(address, dialect string) string {
	url := fmt.Sprintf(`https://%s/ca.crt`, address)
	reason := fmt.Sprintf(`MikroView setup stopped: this router could not fetch the MikroView certificate from %s. Check the router can reach %s, then paste the block again.`, url, address)
	return strings.Join([]string{
		fmt.Sprintf(`:do { /tool fetch url="%s" check-certificate=no dst-path=mikroview-ca.crt } on-error={ :error "%s" }`, quote(url), QuoteScriptString(reason)),
		`/certificate import file-name=mikroview-ca.crt passphrase=""`,
	}, "\n")
}

// UndoCaTrustCommands is the ledger's Undo for "Certificate trusted"
// (#1385): remove the certificate CaTrustCommands imported, and the file
// it was fetched into. Matched by prefix, not by exact name: RouterOS
// names an imported certificate after its file with an index appended
// ("mikroview-ca.crt_0"), so an exact-name find would remove nothing and
// say nothing. Not observed on a router yet; the CHR exercise (#1395)
// confirms it. Embeds no address, so unlike its forward counterpart it
// renders unconditionally. dialect is unused today -- the same seam
// every builder in this package carries (see the file's own doc comment).
func UndoCaTrustCommands(dialect string) string {
	return strings.Join([]string{
		`/certificate remove [find where name~"^mikroview-ca.crt"]`,
		`/file remove [find name=mikroview-ca.crt]`,
	}, "\n")
}

// WizardVersion stamps every push block with which wizard wrote the
// script a router is running (#1241). **Bump it whenever any block this
// package pastes changes** -- a line added, removed or reworded in
// CaTrustCommands, SyslogCommands, RuleTaggingCommands, PushBlock,
// ScheduleCommands or the backup blocks. That is the whole contract: a
// router reports the number its pasted script carries, and mikroview
// compares it against this one to say whether the setup on that router
// is behind the current wizard -- without ever connecting to the router
// to look (docs/decisions/upgrade-framework.md).
//
// Deliberately not the release version. Two releases whose pasted
// blocks are identical share a wizard version, and a router is not
// behind merely because mikroview was upgraded around it.
//
// Bumped to 3 by issue #1281: SyslogCommands can now render a trailing
// enrolment line. The line itself is conditional (only present with a
// pending token) and carries no persistent router-side state -- unlike
// every earlier bump, nothing here is a drift target LoggingSetup
// compares against -- but the doc comment above is unconditional about
// what triggers a bump, and re-pasting step 2 is exactly what an
// operator should be nudged to do once this ships.
//
// Bumped to 4 by issue #1373: loggingPushBlock now reports every
// target=remote action pointed at this instance's address (plus its own
// src-address), not only the one named "mikroview", so a leftover from
// an earlier setup -- another action, or a built-in repointed here --
// shows up. A router whose script still reports only "mikroview" is
// reporting a stale script, and the fix is the same paste.
//
// Bumped to 5 by issue #1405: PushBlock's ip-service record now also
// requests RouterOS's own "dynamic" property, so mikroview can tell its
// four dynamic /ip/service rows (dhcpclient, btest, discover,
// reverse-proxy) from the eight an operator actually configures, rather
// than showing all twelve as if they were management services. A router
// whose script still omits "dynamic" is still handled correctly (the
// server falls back to RouterOS's own address-key distinction), so this
// bump is a nudge to re-paste for the more direct signal, not a
// correctness requirement the way earlier bumps were.
//
// Bumped to 6 by issue #1360: the address-list block now leaves out the
// blocklist builder's lists (mv-bl-*), and two kinds join the push --
// raw-rule (the builder's drop rules and their counters) and
// address-list-count (how many entries each mv-bl-* list holds). A
// router on 5 still pushes correctly until it loads a blocklist; then
// its address-list page outgrows /tool fetch's ~64 KiB body and stops
// arriving, which is why the builder re-sets the push script as its
// first part and a re-paste is worth nudging everywhere.
//
// Still 6 after #1409, which changed the filter-rule and address-list
// blocks on the same unreleased branch: one bump per released change to
// the script is what tells a router it is behind, and no router has run
// a 6 that lacks #1409's reads. Still 6, for the same reason, after
// the filter-rule block gained inInterfaceList for the doors panel
// (v0.7.0 pre-release audit, A4-F1).
//
// Bumped to 7 by issue #1577: the filter-rule record now carries
// RouterOS's own "dynamic", so fasttrack's dummy rule (first in the
// table, absent from /export) is skipped when rules
// are labelled, proposed or matched to an export. A router on 6 sends no
// "dynamic", so its dummy row reads as a real rule and every later rule
// is one place off; the bump is what flags that router "setup behind".
//
// #1589 (with #1591 and #1593) did not bump it. It wrapped the block,
// wrapped the certificate fetch, added the enrol-line logging rule and
// moved every first run into a background retry. Every one of those
// changes the first paste only: a router already set up -- enrolled, its
// scripts saved and scheduled -- runs and pushes exactly as before
// without them, and the pushed scripts themselves are unchanged. A
// router that never enrolled because of #1593 cannot push, so it never
// reports a number a bump could flag.
//
// Bumped to 8 by issue #1548: PushBlock gains the interface-list-member
// block, so the doors panel can judge rules scoped by in-interface-list.
// A router whose script predates it is still handled (those rules stay
// "not judged"), so like 5 this is a nudge to re-paste, not a fix.
//
// Still 8 after #1627, which added `id` to the filter-rule record before
// any release or dev build carried 8.
//
// Bumped to 9 by issue #1833: the filter-rule, raw-rule, address-list and
// ip-service blocks now leave out a row deleted while they run, because
// RouterOS 7.23.3 and 7.25.3 answer `get` on a gone row with nothing and
// no error. A router on 8 still pushes correctly, but sends a deleted row
// once more with blank counters, so like 5 and 8 this is a nudge to paste
// again, not a correctness need. 8 had shipped by then, which is why this
// is a bump and not another "still".
const WizardVersion = 9

// LoggingSetup is what the current wizard's SyslogCommands leaves on a
// router, in the router's own vocabulary: the mikroview logging
// action's remote, remote-port and remote-log-format, and the topics of
// the rule that feeds it. Exactly the fields #1241 counts as drift, and
// no others -- a router may have any amount of other logging
// configuration and none of it is mikroview's business.
//
// This is the "what the current wizard would push" half of the
// comparison; internal/setup holds the reported half and does the
// comparing. An empty Remote or RemotePort means this instance does not
// know its own answer yet (no operator-set address, no syslog
// listener), in which case that field is not compared at all rather
// than compared against "".
//
// src-address is named in #1241's drift list but is absent here on
// purpose: the ratified page on #1206 carries exactly six action fields
// and src-address is not one of them, so there is nothing reported to
// compare. It joins this struct the day the page carries it, not
// before.
type LoggingSetup struct {
	Remote          string
	RemotePort      string
	RemoteLogFormat string
	Topics          []string
	// EnrolTopics are the topics of the enrol-line rule (#1593), which
	// also feeds the mikroview action: a rule with exactly these topics
	// is the wizard's own, not drift and not the firewall rule.
	EnrolTopics []string
}

// wizardLogFormat/wizardTopics are the two constants SyslogCommands and
// WizardLogging both read, so the commands the wizard pastes and the
// setup it later checks for cannot say different things.
const (
	wizardLogFormat = "syslog"
	wizardTopics    = "firewall,info"
)

// wizardEnrolTopics and wizardEnrolRegex are the second rule
// SyslogCommands adds when it renders an enrol line (#1593): the one that
// carries `/log info "mikroview-enrol <token>"` -- logged by RouterOS as
// script,info -- to the mikroview action, and nothing else. The regex
// keeps the router's other script-topic lines off mikroview: topics=
// script alone forwarded every one of them, and none is a firewall line.
// regex= on /system logging, matched against the message text, was tried
// on CHR 7.18 (the floor then), 7.18.2, 7.23.3 and 7.25.1: only lines
// starting "mikroview-enrol " left the router (7.18 and 7.18.2 checked
// with the rule alone, 7.23.3 and 7.25.1 by the whole pasted block
// enrolling, scripts/routeros-chr-paste.sh).
const (
	wizardEnrolTopics = "script"
	wizardEnrolRegex  = "^mikroview-enrol "
)

// WizardLogging is what SyslogCommands would leave on a router for this
// instance's address and syslog port -- the same two values that block
// is rendered from, read back as fields rather than as command text.
func WizardLogging(address, syslogPort, dialect string) LoggingSetup {
	return LoggingSetup{
		Remote:          Hostname(address),
		RemotePort:      PortOf(syslogPort),
		RemoteLogFormat: wizardLogFormat,
		Topics:          strings.Split(wizardTopics, ","),
		EnrolTopics:     strings.Split(wizardEnrolTopics, ","),
	}
}

// SyslogCommands is step 2: point the router's logging at mikroview,
// over the configured syslog port rather than an assumed one.
//
// Both lines are guarded rather than bare `add` (#1208): RouterOS does
// not deduplicate, so a wizard re-run -- and an upgraded install goes
// through this more than once -- appended another action and another
// rule every time, and a router the owner had upgraded several times
// carried three identical rules, tripling every firewall event it sent.
// The rule only needs a guarded add: nothing about it changes between
// versions. The action is different -- its argument list *has* changed
// before (remote-log-format=syslog, #614/#1173) and can again -- so an
// upgrade must still reach a router whose action already exists,
// which is why the action branches to `set` on the existing one rather
// than leaving it as it was the day it was first created.
//
// enrolToken, when non-empty, appends issue #1281's enrolment line:
// `/log info "mikroview-enrol <token>"`, a one-shot marker the listener
// gate matches to attribute this router's syslog source address to the
// device the operator minted the token for, after its own guarded
// logging rule (#1593, below). The enrol line itself is bare -- there
// is nothing to guard: it changes no router-side configuration, so
// pasting it twice costs nothing beyond a redundant, already-burned
// enrolment attempt the gate simply ignores. Empty when the caller has
// no pending token to embed, in which case this block is unchanged from
// before #1281.
func SyslogCommands(address, syslogPort, dialect, enrolToken string) string {
	want := WizardLogging(address, syslogPort, dialect)
	// host and port are placed bare, not inside a quoted string -- the
	// handler validates address/syslogPort's charset before either
	// reaches here (#1095), so there is nothing for quote() to do.
	//
	// remote-log-format=syslog gives every message its own standard
	// header, so a burst of matching lines arriving at once is read as
	// separate lines rather than one garbled one (#614). Keep this
	// identical to docs/routeros-setup.md's block.
	//
	// src-address=0.0.0.0 is RouterOS's "let the router pick" value
	// (#1370). Pasting this block a second time used to leave an
	// earlier setup's src-address untouched, which is how one owner's
	// router ended up pinned to the address an older wizard run had
	// used for syslog while HTTPS pushes left from whichever address
	// routing chose for them -- two different source addresses for one
	// router, so it enrolled under one and every push was refused from
	// the other. mikroview cannot know an operator's deliberate
	// src-address (the push script's /tool fetch has no such field to
	// carry it), so the wizard always sets both to the router's own
	// routing choice rather than risk them drifting apart again.
	actionArgs := fmt.Sprintf(`target=remote remote=%s remote-port=%s src-address=0.0.0.0 remote-protocol=tls remote-log-format=%s check-certificate=yes`, want.Remote, want.RemotePort, want.RemoteLogFormat)
	lines := []string{
		fmt.Sprintf(`:if ([:len [/system logging action find name=mikroview]] = 0) do={ /system logging action add name=mikroview %s } else={ /system logging action set [find name=mikroview] %s }`, actionArgs, actionArgs),
		fmt.Sprintf(`:if ([:len [/system logging find action=mikroview]] = 0) do={ /system logging add topics=%s action=mikroview }`, strings.Join(want.Topics, ",")),
	}
	if enrolToken != "" {
		// quote() has nothing to escape in the token's own alphabet
		// (lowercase letters/digits only), but every value this package
		// places inside a quoted string goes through it regardless -- see
		// quote's own doc comment for why that is the one rule that must
		// never have an exception.
		// #1593: the firewall rule above passes only messages carrying
		// both its topics, and `/log info` from the console is logged as
		// script,info -- so without a rule of its own the enrol line never
		// left the router. Narrowed by regex= to the marker alone: see
		// wizardEnrolRegex. Guarded by a find on that regex, which the
		// firewall rule (also action=mikroview, regex empty) cannot
		// satisfy, so a fresh router gets it and a re-paste adds nothing
		// (both checked on CHR 7.18 and 7.18.2).
		lines = append(lines,
			fmt.Sprintf(`:if ([:len [/system logging find where action=mikroview and regex~"mikroview-enrol"]] = 0) do={ /system logging add topics=%s regex="%s" action=mikroview }`, wizardEnrolTopics, quote(wizardEnrolRegex)),
			fmt.Sprintf(`/log info "mikroview-enrol %s"`, quote(enrolToken)))
	}
	return strings.Join(lines, "\n")
}

// UndoSyslogCommands is the ledger's Undo for "Logs flowing" (#1385):
// the same two lines RemoveLoggingActionCommands already gives for a
// leftover "mikroview" action (#1373), joined into the ledger's one
// pre block. Embeds no address, so it renders unconditionally.
func UndoSyslogCommands(dialect string) string {
	return strings.Join(RemoveLoggingActionCommands("mikroview"), "\n")
}

// RuleTaggingCommands bulk-tags existing rules by action, which is the
// only way one command can set the right letter: mikroview decodes
// accept/drop/reject from the prefix, so a single generic prefix would
// label every row the same.
//
// It is the bootstrap, not the per-rule name (#1529): it is pasted before
// the router has pushed its table, so it knows no comment, and RouterOS
// scripting cannot slug a comment the way Go does. Each rule it tags
// wears its action's class prefix (D|drop|, IsClassPrefix), which Log
// every rule and the wizard's tune step recognise and replace with the
// rule's own from AssignLogPrefixes.
//
// Filter rules only, deliberately. The prefix convention also covers
// mangle (M) and NAT (N) rules -- see docs/routeros-setup.md -- but
// bulk-enabling log=yes across every mangle rule can turn a router's
// whole packet throughput into log lines, since mark-packet matches per
// packet rather than per connection. That is the established/related
// trap below, one order of magnitude worse, and it is not something to
// do to someone from a "run this" box. The doc walks it per rule.
//
// The established/related accept rule is excluded rather than switched
// back off afterwards (#1230). It used to be tagged with everything
// else and then undone by
// `set [find connection-state=established,related] log=no`, which
// relies on the whole value matching exactly: RouterOS 7's own default
// firewall writes that rule as `established,related,untracked`, so the
// undo matched nothing and said nothing, and a live router went from
// ~15 to ~1500 events/s -- every packet of every established
// connection. Measured on a CHR running 7.23.3: with both a
// `established,related,untracked` rule and a plain
// `established,related` one present, `find connection-state=...`
// returned 0 matches for either spelling. Enabling and then undoing is
// the wrong shape whatever the match string is -- one silent miss
// floods the operator's log -- so the accept line now never switches
// logging on for a rule whose connection-state mentions established or
// related at all. `~` is RouterOS's regex-match operator and it does
// work against connection-state's multi-value form; that was measured
// on the same CHR rather than assumed.
//
// Skipping those rules is not enough on its own, which is why the block
// ends by switching logging off on them. Every install that ran the old
// step 3 against a RouterOS 7 default firewall already has log=yes on
// its established/related accept rules, and a version of this block that
// only excludes them leaves that router flooding: re-running step 3
// would not repair the damage it caused. The two repair lines are one
// per term rather than one line with `or`, because two `~` predicates in
// one `find` are the form already measured on the CHR and `or` inside a
// `find where` is not; they are idempotent, and on a router that was
// never bitten they match rules that are already log=no.
func RuleTaggingCommands(dialect string) string {
	// The prefixes come from LogPrefixForAction so this block and the
	// per-rule render below it cannot say the convention two ways.
	return strings.Join([]string{
		`/ip firewall filter set [find where !dynamic action=drop] log=yes log-prefix="` + LogPrefixForAction("drop", dialect) + `"`,
		`/ip firewall filter set [find where !dynamic action=reject] log=yes log-prefix="` + LogPrefixForAction("reject", dialect) + `"`,
		``,
		`# An accept rule matching established or related traffic logs every`,
		`# packet, not every connection -- that is your whole traffic volume.`,
		`# So the accept line below skips any rule whose connection-state`,
		`# mentions either, whatever else is in the list: RouterOS 7's default`,
		`# rule says established,related,untracked.`,
		`/ip firewall filter set [find where !dynamic and action=accept and !(connection-state~"established") and !(connection-state~"related")] log=yes log-prefix="` + LogPrefixForAction("accept", dialect) + `"`,
		``,
		`# Repairs a router an earlier version of this block flooded, and matches the posture in section 6 of the setup guide: these rules never log.`,
		`/ip firewall filter set [find where !dynamic and action=accept and connection-state~"established"] log=no log-prefix=""`,
		`/ip firewall filter set [find where !dynamic and action=accept and connection-state~"related"] log=no log-prefix=""`,
	}, "\n")
}

// blockSpec is one pushed table's fetch source and the record shape it
// is rewritten into -- mikroview's own field names, not RouterOS's.
type blockSpec struct {
	varName string
	source  string
	// where, when set, narrows source's print to the rows it matches --
	// the RouterOS predicate itself, without the leading "where".
	where string
	// families, when set, replaces source: one loop per address family's
	// menu into the same record list, each record stamped with that
	// family ("ip" or "ipv6") ahead of the fields record names. For a
	// table RouterOS keeps twice, once per family, that MikroView reads
	// as one (#1360's raw rules).
	families []familySource
	record   string
	// live, when the record goes back to the router with `get`, is the
	// test that every one of those reads answered a value (#1833). A row
	// deleted while the block runs answers `get` with nothing and no
	// error, so a row whose reads include an answer of nothing is left
	// out. Only properties a live row always has may appear in it. It
	// reads $rec and judges by absence alone, so a counter of 0 still
	// counts as an answer.
	live string
}

// liveRead is the test that $rec's property prop, read with `get`,
// answered a value. A gone row answers nothing, which `:typeof` names
// "nothing" on RouterOS 7.23.3 and 7.25.3 and "nil" on 7.18.2 and 7.24.4
// (docs/routeros-verification-logs/7.18.2-push-filter-counters.log,
// 7.24.4-push-filter-counters.log:155,164). Only those two answers leave
// a row out; any other type, whatever a release gives a live row, is kept,
// so a release that types a live value differently cannot empty a table.
func liveRead(prop string) string {
	v := fmt.Sprintf(`[:typeof ($rec->"%s")]`, prop)
	return fmt.Sprintf(`((%s != "nothing") && (%s != "nil"))`, v, v)
}

// liveReads joins liveRead tests for the properties a record reads with `get`.
func liveReads(props ...string) string {
	parts := make([]string, len(props))
	for i, p := range props {
		parts[i] = liveRead(p)
	}
	return strings.Join(parts, " && ")
}

// familySource is one address family's menu for a blockSpec that reads
// both.
type familySource struct {
	family string
	source string
}

// familyMenu stands in a families blockSpec's record for the menu of the
// family being read, for a field the record has to go back to the router
// for. Replaced before the block is rendered; never reaches a router.
const familyMenu = "<family-menu>"

// blockSpecs mirrors docs/routeros-setup.md's table, itself verified
// against a real RouterOS 7.23.3 router -- see dialects.go's Rows, which
// is what the scheduled freshness check now compares its newest bound
// against (scripts/routeros-freshness.sh, #436). Changing the commands
// here without adding or updating a row leaves the two disagreeing. The
// field renaming is the one place a typo silently breaks a feature
// without RouterOS complaining, so it lives in exactly one place.
var blockSpecs = map[string]blockSpec{
	// packets/bytes were added for #435: RouterOS keeps a per-rule hit
	// counter whether or not the rule logs, so the Log every rule helper
	// can show a rule's real cost -- "fired 41,000 times in the last
	// day" -- beside its tick-box before any logging is switched on.
	//
	// disabled and the counters are read with `get` by the rule's .id,
	// the way raw-rule below reads them and for the same reason (#1409):
	// on a real CHR, 7.18.2 and 7.24.4 alike, `print as-value` leaves
	// packets and bytes out of every row, so ($v->"packets") sent null on
	// every push, and on 7.18.2 it leaves disabled out too, so a disabled
	// rule arrived enabled.
	//
	// dynamic is read the same way (#1577): with fasttrack on, RouterOS
	// keeps a dynamic "special dummy rule to show fasttrack counters"
	// first in the table and `print as-value` returns it, while /export
	// leaves it out. The row stays in the push so the table arrives whole;
	// the flag lets MikroView skip it.
	// `.proplist` is refused on print as-value, so `get` is the only way.
	//
	// id is RouterOS's own .id (#1627), which a rule with no comment of its
	// own is found by.
	"filter-rule": {
		varName: "rule",
		source:  "/ip/firewall/filter",
		record: `{"ordinal"=$i; "id"=($v->".id"); "comment"=($v->"comment"); "chain"=($v->"chain"); "action"=($v->"action"); ` +
			`"srcAddressList"=($v->"src-address-list"); "logPrefix"=($v->"log-prefix"); "dstPort"=($v->"dst-port"); ` +
			`"protocol"=($v->"protocol"); "log"=($v->"log"); "dstAddress"=($v->"dst-address"); "srcAddress"=($v->"src-address"); ` +
			`"connectionState"=($v->"connection-state"); "inInterface"=($v->"in-interface"); "inInterfaceList"=($v->"in-interface-list"); "outInterface"=($v->"out-interface"); ` +
			`"disabled"=[/ip/firewall/filter get ($v->".id") disabled]; "dynamic"=[/ip/firewall/filter get ($v->".id") dynamic]; ` +
			`"packets"=[/ip/firewall/filter get ($v->".id") packets]; "bytes"=[/ip/firewall/filter get ($v->".id") bytes]}`,
		// Every get is checked, as RouterOS's order of reading inside a
		// record is not documented. A live rule always has all four, a
		// counter of 0 included.
		live: liveReads("disabled", "dynamic", "packets", "bytes"),
	},
	// The where is #1360's: the blocklist builder's lists (mv-bl-*) run
	// to 15,000 entries, which would overflow /tool fetch's ~64 KiB POST
	// body and stop this whole page arriving. They reach MikroView as a
	// count instead -- the address-list-count block below.
	//
	// dynamic is read with `get` by the entry's .id (#1409): on 7.18.2
	// `print as-value` leaves it out of every row, so a timed or
	// rule-added entry arrived as if the operator had written it.
	"address-list": {
		varName: "al",
		source:  "/ip/firewall/address-list",
		where:   `!(list~"^` + blocklistListPrefix + `")`,
		record:  `{"list"=($v->"list"); "address"=($v->"address"); "comment"=($v->"comment"); "dynamic"=[/ip/firewall/address-list get ($v->".id") dynamic]}`,
		// Its one get: a live entry always has dynamic.
		live: liveReads("dynamic"),
	},
	// raw-rule is #1360's: the blocklist builder's drop rules sit in raw
	// prerouting (owner, answer 11a), on both families, and their
	// packets/bytes counters are what the ledger's "fired N today" reads.
	// The same field names as filter-rule's, plus the destination list a
	// "to" rule matches on.
	//
	// disabled and the counters are read with `get` by the row's .id,
	// not off $v. On a real CHR (7.18.2 and 7.24.4) `print as-value`
	// leaves packets and bytes out of every row, and `print stats
	// as-value` has them but drops src-address-list, log and log-prefix
	// -- neither print alone carries both halves. And on 7.18.2 `print
	// as-value` leaves disabled out even for a disabled rule, so ($v->
	// "disabled") would report it enabled; 7.24.4 includes it. `get`
	// answers all three on both (docs/routeros-setup.md, 4c-iii).
	"raw-rule": {
		varName: "raw",
		families: []familySource{
			{family: "ip", source: "/ip/firewall/raw"},
			{family: "ipv6", source: "/ipv6/firewall/raw"},
		},
		record: `"ordinal"=$i; "comment"=($v->"comment"); "chain"=($v->"chain"); "action"=($v->"action"); ` +
			`"srcAddressList"=($v->"src-address-list"); "dstAddressList"=($v->"dst-address-list"); "logPrefix"=($v->"log-prefix"); ` +
			`"log"=($v->"log"); "disabled"=[` + familyMenu + ` get ($v->".id") disabled]; ` +
			`"packets"=[` + familyMenu + ` get ($v->".id") packets]; "bytes"=[` + familyMenu + ` get ($v->".id") bytes]}`,
		live: liveReads("disabled", "packets", "bytes"),
	},
	"dhcp-lease": {
		varName: "lease",
		source:  "/ip/dhcp-server/lease",
		record:  `{"hostname"=($v->"host-name"); "mac"=($v->"mac-address"); "address"=($v->"address")}`,
	},
	"arp": {
		varName: "arp",
		source:  "/ip/arp",
		record:  `{"address"=($v->"address"); "mac"=($v->"mac-address")}`,
	},
	"ip-address": {
		varName: "addr",
		source:  "/ip/address",
		record:  `{"address"=($v->"address"); "network"=($v->"network"); "interface"=($v->"interface"); "comment"=($v->"comment")}`,
	},
	// interface-list-member is #1548's: which interfaces each interface
	// list holds, so an in-interface-list rule can be judged against the
	// WAN interface.
	"interface-list-member": {
		varName: "ilm",
		source:  "/interface/list/member",
		record:  `{"list"=($v->"list"); "interface"=($v->"interface")}`,
	},
	// ip-service is issue #1329: the router's own management services
	// (telnet, ftp, www, www-ssl, ssh, api, api-ssl, winbox), so an
	// operator sees what's actually listening rather than mikroview
	// inferring it from traffic. Field names are RouterOS 7's documented
	// /ip/service properties -- see internal/ingest.IPServiceEntry's own
	// doc comment for whether they were confirmed against a live router.
	//
	// dynamic was added by #1405: a real router's /ip/service table also
	// returns four rows RouterOS runs itself (dhcpclient, btest,
	// discover, reverse-proxy), and this is what lets mikroview tell
	// those apart from the eight above -- see
	// internal/ingest.IPServiceEntry.IsDynamic.
	//
	// disabled is read with `get` by the row's .id (#1410): on 7.18.2
	// `print as-value` leaves it out even for a disabled service, so a
	// disabled telnet arrived enabled -- the fault #1409 fixed in the
	// filter-rule block.
	//
	// availableFrom is #1411's: 7.24 renamed the address restriction
	// from address to available-from, so ($v->"address") arrives null
	// there. Both are read off $v, and the server takes whichever the
	// router has (internal/ingest.IPServiceEntry). Not with `get`, as
	// disabled is: `get` on a property the release does not have is an
	// error that stops the script on 7.18.2 through 7.23.3, and print
	// as-value carries whichever name the release uses on every version
	// checked (docs/routeros-verification-logs/<version>-push-ip-service-address.log).
	"ip-service": {
		varName: "svc",
		source:  "/ip/service",
		record:  `{"name"=($v->"name"); "disabled"=[/ip/service get ($v->".id") disabled]; "port"=($v->"port"); "address"=($v->"address"); "availableFrom"=($v->"available-from"); "certificate"=($v->"certificate"); "dynamic"=($v->"dynamic")}`,
		// Its one get: a live service row always has disabled.
		live: liveReads("disabled"),
	},
}

// PushBlock renders one table's push block: fetch every record, rewrite
// it into mikroview's field names, and POST the lot to
// /api/ingest/routeros. Returns "" for a kind blockSpecs does not know,
// so PushScript can simply skip it.
func PushBlock(address, token, kind, dialect string) string {
	if kind == string(loggingKind) {
		return loggingPushBlock(address, token, dialect)
	}
	if kind == addressListCountKind {
		return addressListCountBlock(address, token)
	}
	spec, ok := blockSpecs[kind]
	if !ok {
		return ""
	}
	recs := spec.varName + "Recs"
	lines := []string{fmt.Sprintf(`:local %s [:toarray ""]`, recs)}
	loop := func(source, record string) {
		cmd := source + " print as-value"
		if spec.where != "" {
			cmd += " where " + spec.where
		}
		if strings.Contains(record, `get ($v->".id")`) {
			lines = append(lines,
				fmt.Sprintf(`:foreach i,v in=[%s] do={`, cmd),
				`  :local mvId ($v->".id")`,
				`  :onerror mvErr in={`,
				fmt.Sprintf(`    :local rec %s`, record),
				fmt.Sprintf(`    :if (%s) do={ :set %s ($%s, {$rec}) }`, spec.live, recs, recs),
				`  } do={`,
				fmt.Sprintf(`    :if ([:len [%s find where .id=$mvId]] > 0) do={ :error $mvErr }`, source),
				`  }`,
				`}`)
			return
		}
		lines = append(lines,
			fmt.Sprintf(`:foreach i,v in=[%s] do={`, cmd),
			fmt.Sprintf(`  :local rec %s`, record),
			fmt.Sprintf(`  :set %s ($%s, {$rec})`, recs, recs),
			`}`,
		)
	}
	if len(spec.families) == 0 {
		loop(spec.source, spec.record)
	}
	for _, f := range spec.families {
		record := strings.ReplaceAll(spec.record, familyMenu, f.source)
		loop(f.source, fmt.Sprintf(`{"family"="%s"; %s`, f.family, record))
	}
	return strings.Join(append(lines, pushEnvelope(address, token, kind, spec.varName)...), "\n")
}

// pushEnvelope is the two lines that close every table block: serialize
// the records into the ingest envelope, and POST it.
func pushEnvelope(address, token, kind, varName string) []string {
	recs := varName + "Recs"
	payload := varName + "Payload"
	return []string{
		// routerosVersion and wizardVersion ride the payload rather than a
		// record: both describe the router's own setup, not a row of any
		// table (#408 carrying #436's derived version source; #1241 the
		// script stamp). Optional server-side, and the same line in every
		// block.
		fmt.Sprintf(`:local %s [:serialize to=json value={"kind"="%s"; "page"=1; "pages"=1; "routerosVersion"=[/system/resource get version]; "wizardVersion"=%d; "records"=$%s}]`, payload, kind, WizardVersion, recs),
		// address and token both sit inside a quoted string here (the
		// fetch url= and the Bearer header respectively), so both go
		// through quote() -- the same defence-in-depth
		// backupPushHTTPSBlock below argues for: this package must not
		// rely on the handler's Token validation (#1095) to keep this
		// string well-formed, because that validator lives in a
		// different package and this function has no way to see it.
		fmt.Sprintf(`/tool fetch url="https://%s/api/ingest/routeros" http-method=post http-data=$%s http-header-field=("Content-Type: application/json,Authorization: Bearer %s") check-certificate=yes output=none`, quote(address), payload, quote(token)),
	}
}

// addressListCountKind is #1360's second kind: how many entries each of
// the blocklist builder's address lists holds, rather than the entries
// themselves. Spelled here for the same reason loggingKind is.
const addressListCountKind = "address-list-count"

// blocklistListPrefix is what every address list the blocklist builder
// writes is named under: mv-bl-<key>, and mv-bl-spamhaus6 for IPv6
// (blcatalogue.ListName; TestBlocklistPrefixCoversEveryCatalogueName
// holds the two together).
const blocklistListPrefix = "mv-bl-"

// addressListCountBlock renders #1360's count page: for each blocklist
// name and each family, one record {list, family, count, loadedAt}. The
// entries themselves never travel -- 15,000 of them would overflow the
// ~64 KiB body /tool fetch can POST (the address-list block leaves them
// out for the same reason).
//
// loadedAt is the first entry's creation-time, which the loader's swap
// (`set [find list=...-next] list=...`) keeps -- checked on a real CHR
// (docs/routeros-setup.md, 4c-iii). It is "" for a list with no entries,
// which is also what a router holding none of these lists sends for
// every record.
//
// Reading that time can fail because a loader is changing the list under
// the push (#1547). On an error the block looks again: if the list still
// has entries it reads once more, unguarded, so a real failure fails
// again and stops the script; if it has none, loadedAt stays "". That push
// may carry the count from just before; the next corrects it.
func addressListCountBlock(address, token string) string {
	// Every list the catalogue can write, fixed rather than read off the
	// router, so the block is the same text whichever lists a router has
	// on: re-pasting the push changes nothing when a list is added or
	// removed.
	names := blcatalogue.ListNames()
	quoted := make([]string, len(names))
	for i, n := range names {
		quoted[i] = `"` + n + `"`
	}
	const varName = "blc"
	lines := []string{
		fmt.Sprintf(`:local %sRecs [:toarray ""]`, varName),
		fmt.Sprintf(`:foreach n in={%s} do={`, strings.Join(quoted, ";")),
	}
	// Each family's locals carry its own suffix: the two sit in the same
	// do={} scope, where a second `:local c` would redeclare the first.
	for _, f := range []struct{ family, source, v string }{
		{"ip", "/ip/firewall/address-list", "4"},
		{"ipv6", "/ipv6/firewall/address-list", "6"},
	} {
		lines = append(lines,
			fmt.Sprintf(`  :local c%s [%s print count-only where list=$n]`, f.v, f.source),
			fmt.Sprintf(`  :local t%s ""`, f.v),
			fmt.Sprintf(`  :if ($c%[1]s > 0) do={ :onerror mvErr%[1]s in={ :set t%[1]s [%[2]s get ([find where list=$n]->0) creation-time] } do={ :if ([:len [%[2]s find where list=$n]] > 0) do={ :set t%[1]s [%[2]s get ([find where list=$n]->0) creation-time] } } }`, f.v, f.source),
			fmt.Sprintf(`  :set %sRecs ($%sRecs, {{"list"=$n; "family"="%s"; "count"=$c%s; "loadedAt"=$t%s}})`, varName, varName, f.family, f.v, f.v),
		)
	}
	lines = append(lines, `}`)
	return strings.Join(append(lines, pushEnvelope(address, token, addressListCountKind, varName)...), "\n")
}

// PushScript builds the whole state-push script with the token and
// address already embedded. One block per table, each an independent
// fetch, so one failing does not stop the others.
func PushScript(address, token string, kinds []string, dialect string) string {
	var blocks []string
	for _, kind := range kinds {
		// The logging block is not one of the operator's tables, and is
		// appended below whether or not it is asked for -- skipped here so
		// a caller that does name it does not get it twice.
		if kind == string(loggingKind) {
			continue
		}
		if b := PushBlock(address, token, kind, dialect); b != "" {
			blocks = append(blocks, b)
		}
	}
	// #1241's setup report goes in every push script, unconditionally:
	// it is not a table the operator chooses to send, it is the script
	// saying what the wizard left on this router and which version of
	// the wizard left it. A script that could be rendered without it
	// would be a script mikroview cannot tell is out of date, which is
	// the whole problem the page exists to solve.
	blocks = append(blocks, loggingPushBlock(address, token, dialect))
	return strings.Join(blocks, "\n\n")
}

// loggingKind is the ingest kind #1241's page arrives under. Spelled
// here rather than imported from internal/ingest: this package renders
// commands and has never imported the schema they feed.
const loggingKind = "logging"

// loggingPushBlock renders #1241's setup report, widened by #1373: every
// /system logging action still pointed at this instance -- not only the
// one named "mikroview" -- and every /system logging rule feeding one of
// them, in one page of the same shape as the table blocks above, stamped
// with the wizard version that wrote this script.
//
// "Pointed at this instance" is target=remote with remote equal to this
// instance's own address (want.Remote below) -- the same test an
// operator's eye would apply, and the only one this script can apply
// without knowing any action's name in advance. That is deliberately
// wider than "named mikroview": #1373 is exactly the case where an
// earlier setup's action -- built-in (memory, remote, disk, echo) or a
// leftover of its own -- was repointed at this instance and left
// sending logs here under its old name after mikroview's own setup moved
// on. A router with nothing else pointed here still reports one record,
// the mikroview action itself.
//
// Both menus are printed whole and filtered in the script with :if,
// rather than with a `print ... where` predicate. `print as-value` and
// `:if` are the two forms already proven on a real router by every
// other block this package renders; a `where` on `print` is not, and a
// predicate that silently matched nothing would push an empty page,
// which reads exactly like a router with no mikroview logging at all.
//
// matchNames collects the name of every action the first loop matched,
// wrapped in commas ("...,mikroview,memory,...") so the second loop's
// `~` match cannot mistake "memory" for a substring of some other
// action's longer name. The second loop then sends the rule for any
// action this page already decided to report -- never a name it has not
// seen -- so the two menus can never disagree about which actions this
// report is about.
//
// Nothing else from /system logging is sent -- not another action this
// instance is not the target of, not the rules feeding one. What the
// operator logs elsewhere is not mikroview's business; the only
// question this page answers is what is sending logs to this instance
// and under what setup.
func loggingPushBlock(address, token, dialect string) string {
	want := WizardLogging(address, "", dialect)
	return strings.Join([]string{
		`:local matchNames ""`,
		`:local logRecs [:toarray ""]`,
		`:foreach i,v in=[/system/logging/action print as-value] do={`,
		fmt.Sprintf(`  :if (($v->"target") = "remote" and ($v->"remote") = "%s") do={`, want.Remote),
		`    :local rec {"type"="action"; "name"=($v->"name"); "target"=($v->"target"); "remote"=($v->"remote"); ` +
			`"remotePort"=($v->"remote-port"); "remoteProtocol"=($v->"remote-protocol"); ` +
			`"remoteLogFormat"=($v->"remote-log-format"); "checkCertificate"=($v->"check-certificate"); "srcAddress"=($v->"src-address")}`,
		`    :set logRecs ($logRecs, {$rec})`,
		`    :set matchNames ($matchNames . "," . ($v->"name") . ",")`,
		`  }`,
		`}`,
		`:foreach i,v in=[/system/logging print as-value] do={`,
		`  :if ($matchNames ~ (",".($v->"action").",")) do={`,
		`    :local rec {"type"="rule"; "topics"=($v->"topics"); "action"=($v->"action"); "disabled"=($v->"disabled")}`,
		`    :set logRecs ($logRecs, {$rec})`,
		`  }`,
		`}`,
		fmt.Sprintf(`:local logPayload [:serialize to=json value={"kind"="%s"; "page"=1; "pages"=1; "routerosVersion"=[/system/resource get version]; "wizardVersion"=%d; "records"=$logRecs}]`, loggingKind, WizardVersion),
		// Same reason as PushBlock's identical line above: token sits
		// inside the Bearer header's quoted string, so it goes through
		// quote() rather than being relied on to already be well-formed.
		fmt.Sprintf(`/tool fetch url="https://%s/api/ingest/routeros" http-method=post http-data=$logPayload http-header-field=("Content-Type: application/json,Authorization: Bearer %s") check-certificate=yes output=none`, quote(address), quote(token)),
	}, "\n")
}

// BuiltinLoggingActions are RouterOS's log actions that exist on every
// router from the factory and cannot be removed, only reset (#1373).
// A wizard, or an earlier MikroView setup, can repoint one of these at
// this instance the same way it can any other action -- the fix for one
// is different (reset it, never remove it) from the fix for an action
// mikroview itself created, so a leftover check must be able to tell
// the two apart by name.
var BuiltinLoggingActions = map[string]bool{
	"memory": true,
	"remote": true,
	"disk":   true,
	"echo":   true,
}

// ResetBuiltinLoggingAction is the RouterOS command that returns a
// built-in logging action to its factory target, for one an earlier
// setup repointed at this instance (#1373). Built-ins are reset, not
// removed -- RouterOS creates them at boot and refuses `action remove`
// on one.
//
// Only "remote" carries the remote/src-address fields a repointing
// could have changed, so only its reset line clears them back to the
// RouterOS default (`remote=0.0.0.0 src-address=0.0.0.0`, the same
// "let the router pick" reading src-address=0.0.0.0 already has
// elsewhere in this package). "memory", "disk" and "echo" have no such
// fields; their factory target is their own name, and resetting target
// is the whole fix -- verified against docs; not confirmed on a live
// router by this change, since mikroview never connects to one.
func ResetBuiltinLoggingAction(name string) string {
	if name == "remote" {
		return `/system logging action set [find name=remote] remote=0.0.0.0 src-address=0.0.0.0`
	}
	return fmt.Sprintf(`/system logging action set [find name=%s] target=%s`, name, name)
}

// plainActionName is a logging action name that needs no quoting.
var plainActionName = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*$`)

// RemoveLoggingActionCommands is the fix for a non-built-in action still
// sending logs to this instance (#1373): remove the rules that feed it
// before removing the action itself, since RouterOS refuses to remove
// an action a rule still references. `[find action=name]`/`[find
// name=name]` match the router's own copy however many rules or none
// point at it, the same guarded-lookup shape every other command in
// this package uses rather than assuming a fixed id.
//
// The name is the router's own report, so it is encoded here, where the
// command is built: a plain name stays bare, anything else goes in as one
// quoted string (#1547). Both quoted lookups match on a router
// (docs/routeros-verification-logs/7.23.3-find.log, which also shows
// RouterOS itself allowing only letters and digits in an action's name).
func RemoveLoggingActionCommands(name string) []string {
	if !plainActionName.MatchString(name) {
		name = `"` + QuoteScriptString(name) + `"`
	}
	return []string{
		fmt.Sprintf(`/system logging remove [find action=%s]`, name),
		fmt.Sprintf(`/system logging action remove [find name=%s]`, name),
	}
}

// PushScriptPolicy is the policy mv-push is saved and scheduled under:
// it reads router state and posts it, and does nothing else. Named
// rather than repeated so the script and its scheduler entry cannot
// drift apart, the same reason BackupScriptPolicy exists.
const PushScriptPolicy = "read,test"

// ScheduleCommands is step 4's whole hand-over: body saved as the
// mv-push script, the scheduler entry that runs it every 20 minutes,
// and a first run started in the background (firstRunInBackground) so
// the first push does not wait for the interval to pass. One block, pasted into a RouterOS terminal as it stands
// (#1131) -- body is the push script PushScript built, already escaped
// for the source="..." it sits inside.
func ScheduleCommands(body, dialect string) string {
	return strings.Join([]string{
		scriptAdd("mv-push", PushScriptPolicy, body),
		SchedulerAdd("mv-push", fmt.Sprintf(`interval=20m policy=%s on-event="/system script run mv-push"`, PushScriptPolicy)),
		firstRunInBackground("mv-push"),
	}, "\n")
}

// firstRunTries and firstRunPause bound firstRunInBackground's retry:
// 12 tries 15 seconds apart, about 3 minutes, long enough for the enrol
// line pasted just before to land.
const (
	firstRunTries = 12
	firstRunPause = "15s"
)

// firstRunInBackground is the "one run now" every schedule block ends
// with, so the first push or backup does not wait for the interval
// (#1589, #1591). It used to be a foreground `/system script run`,
// which failed twice over on a real router: the push posts to mikroview
// before the router is enrolled, so its first run was always refused
// (403, #1591), and its fetch status output took the console's input,
// so the pasted lines after it lost their start (#1589).
//
// Now `:execute` starts it as a background job, which retries while it
// fails -- before enrolment mikroview refuses it -- for about 3 minutes,
// stops on the first success and otherwise gives up quietly; the
// schedule takes over from there. Each try is in `:do { } on-error={ }`
// so a refused fetch is a failed try rather than the end of the job.
// The job's script is one quoted string, escaped by QuoteScriptString
// so its `$done` reaches the job rather than being expanded (to
// nothing) by the console reading the paste. Safe to paste again: a
// second paste only starts a second first run.
func firstRunInBackground(script string) string {
	job := fmt.Sprintf(`:local done false; :for i from=1 to=%d do={ :if (!$done) do={ :do { /system script run %s; :set done true } on-error={ :delay %s } } }`, firstRunTries, script, firstRunPause)
	return fmt.Sprintf(`:execute script="%s"`, QuoteScriptString(job))
}

// UndoScheduleCommands is the ledger's Undo for "Router state pushed"
// (#1385): remove the scheduler entry and the script ScheduleCommands
// saved. Embeds no address or token, so it renders unconditionally.
func UndoScheduleCommands(dialect string) string {
	return strings.Join([]string{
		`/system scheduler remove [find name=mv-push]`,
		`/system script remove [find name=mv-push]`,
	}, "\n")
}

// BackupScriptPolicy is the RouterOS script/scheduler policy list the
// wizard's step 6 script is printed with -- round 45's drawn
// read,write,test,sensitive, run end to end against a real CHR (7.23.3,
// #394's build note H) as both an ad-hoc `/system script run` and a
// scheduler entry with the matching policy: `/system backup save`,
// `/export`, both `/tool fetch mode=sftp` uploads and both `/file
// remove` steps all completed, and a generation landed in the vault
// each time.
//
// It is not, in the sense the build note asked, a *minimum* --
// measurement on the same CHR found the script's own declared policy is
// not enforced against its own actions at all while it is owned by an
// admin (the wizard's only realistic operator): dropping it to `test`
// alone still ran the whole script successfully. What the declared
// value actually gates is `/system script add` itself, checked against
// the *adding* user's own group, and RouterOS's own group-based check on
// whoever later runs it -- for a user genuinely restricted to this
// policy list (tested with a purpose-built RouterOS group), `/system
// backup save`/`/export` additionally refused until `policy` and `ftp`
// were added to that group, which this script does not declare. Kept at
// round 45's drawn value rather than narrowed (there is no functional
// reason to prefer a shorter string an admin owner ignores anyway) or
// widened to cover a restricted-owner scenario this issue does not ask
// for; recorded on the issue rather than silently assumed.
const BackupScriptPolicy = "read,write,test,sensitive"

// BackupScript is the wizard's step 6 script (round 45): one
// `/system script add` whose source saves the binary backup unencrypted
// (the restore copy), exports the readable config, pushes both to the
// drop box over SFTP with the router's own name and ingest token, and
// removes both local files.
//
// The export is `hide-sensitive` into its own `mv-export.rsc` (#895),
// not the plain `/export file=mv-backup` this used to run. Two reasons.
// The flag is RouterOS's own pass, and saying it outright is the
// router's half of the promise #895's ingest-time redaction makes --
// mikroview's pass behind it is a second net, not the only one. And a
// file stem of its own keeps the pair legible: `mv-backup.backup` is
// the restore copy, `mv-export.rsc` is the readable one, and neither
// name has to be read twice to work out which is which.
//
// The `.backup` is pushed first, and that ordering is load-bearing:
// backupvault.Store opens a new generation on a `.backup` and attaches
// a `.rsc` to the generation still waiting for one, so the pair shares
// a generation only in this order (#895's item 2).
// address is mikroview's own host (no port); port is the drop box's own
// port (config's backup.listen, NOT the ingest/syslog ports the other
// wizard steps use) -- device is both the SFTP username and the
// destination file stem, matching internal/backupsftp's
// kindForFilename.
func BackupScript(address, port, device, token, dialect string) string {
	// address, port and device (user=/dst-path=) are placed bare here,
	// relying on the handler's charset checks (#1095) to keep them
	// well-formed at this level -- but token goes through quote(). The
	// outer source="..." wrap scriptAdd's scriptSource applies below
	// protects only the outer /system script add command line this
	// whole body is pasted as; it says nothing about the inner
	// password="..." string, which RouterOS parses fresh, a second
	// time, when the saved script actually runs. Without quote() here a
	// token carrying '"' would close that inner string early and turn
	// the rest of the token into a second RouterOS command the moment
	// the schedule fires -- the outer escaping never sees that boundary
	// at all, so it cannot protect it (Security stage, v0.6.0 audit).
	body := fmt.Sprintf(`
  /system backup save name=mv-backup dont-encrypt=yes
  /export hide-sensitive file=mv-export
  /tool fetch mode=sftp upload=yes address=%s port=%s user=%s password="%s" src-path=mv-backup.backup dst-path=%s.backup
  /tool fetch mode=sftp upload=yes address=%s port=%s user=%s password="%s" src-path=mv-export.rsc dst-path=%s.rsc
  /file remove mv-backup.backup
  /file remove mv-export.rsc
`, address, port, device, quote(token), device, address, port, device, quote(token), device)
	// Guarded by scriptAdd, same idiom and same reason as ScheduleCommands
	// (#1266): this used to build its own unguarded `/system script add`,
	// so re-pasting step 6 after a wizard version bump left a second
	// mv-backup script on the router rather than the new one replacing
	// the old.
	return scriptAdd("mv-backup", BackupScriptPolicy, body)
}

// BackupScheduleCommands is step 6's scheduler entry: nightly at 03:00,
// then a first run started in the background so the first pair does
// not wait for the interval to pass -- same firstRunInBackground as
// ScheduleCommands.
func BackupScheduleCommands(dialect string) string {
	return strings.Join([]string{
		SchedulerAdd("mv-backup", fmt.Sprintf(`interval=1d start-time=03:00:00 policy=%s on-event="/system script run mv-backup"`, BackupScriptPolicy)),
		firstRunInBackground("mv-backup"),
	}, "\n")
}

// UndoBackupScheduleCommands is the ledger's Undo for "Nightly backup"
// (#1385) on the SFTP transport: remove the scheduler entry and the
// script BackupScript/BackupScheduleCommands saved. Embeds no address or
// token, so it renders unconditionally.
func UndoBackupScheduleCommands(dialect string) string {
	return strings.Join([]string{
		`/system scheduler remove [find name=mv-backup]`,
		`/system script remove [find name=mv-backup]`,
	}, "\n")
}

// backupPushHTTPSBlock renders one local file's slice-push loop for
// BackupPushScript: read the file's size, POST a "begin" declaring the
// transfer, then loop /file read (RouterOS >=7.13, chunk-size capped at
// 32768 -- both measured #394) slices, each POSTed once the begin
// response's transfer id is known. v is this block's local-variable
// prefix (mirrors PushBlock's per-kind varName) so the backup block and
// the rsc block, pasted one after the other into the same script
// (BackupPushScript), never redeclare the same :local name.
//
// The three RouterOS primitives this block leans on were measured on a
// CHR running 7.23.3 (2026-09-10), because #394 and #955 had measured
// none of them and one of the three guesses was wrong:
//   - `as-value output=user` on `/tool fetch` does return the response
//     body in the result's `data` key, on a POST as well as a GET.
//   - `:deserialize from=json` parses it, in the positional form used
//     below. It is the inverse of the `:serialize to=json` this file
//     already relies on.
//   - **`:serialize to="base64"` does not exist** -- it is a syntax
//     error on 7.23.3. `:convert ... from=raw to=base64` is the
//     primitive, and it was checked for exactness rather than assumed:
//     a 36-byte text file and an 18,673-byte binary `.backup` both
//     arrived byte-identical, the server decoding what the router sent
//     and matching its SHA-256.
//
// One measured refusal has no fix here and belongs to whoever reads a
// failure log: `/tool fetch` cannot report a 401 that carries no
// `WWW-Authenticate` header. It fails with "ERROR parsing http" instead
// of the status, so an expired ingest token reads on the router as a
// malformed reply rather than as a rejected credential.
func backupPushHTTPSBlock(address, token, localFile, kind, v string) string {
	url := fmt.Sprintf(`https://%s/api/ingest/router-backup`, quote(address))
	// token is quoted here even though PushBlock's identical Bearer
	// header spot leaves it bare (relying on the handler's Token
	// validation, #1095) -- the house rule that templated command text
	// must be "validated and quoted, never interpolated raw" is easiest
	// to just satisfy outright in a function being written fresh, rather
	// than lean on a validator this package cannot see from here.
	header := fmt.Sprintf(`http-header-field=("Content-Type: application/json,Authorization: Bearer %s")`, quote(token))
	return strings.Join([]string{
		fmt.Sprintf(`:local %sSize [/file get %s size]`, v, localFile),
		fmt.Sprintf(`:local %sTotalSlices (($%sSize + 32767) / 32768)`, v, v),
		fmt.Sprintf(`:local %sBegin [:serialize to=json value={"op"="begin"; "kind"="%s"; "totalBytes"=$%sSize; "totalSlices"=$%sTotalSlices}]`, v, kind, v, v),
		fmt.Sprintf(`:local %sBeginResp [/tool fetch url="%s" http-method=post http-data=$%sBegin %s check-certificate=yes as-value output=user]`, v, url, v, header),
		fmt.Sprintf(`:local %sTransferId (([:deserialize from=json ($%sBeginResp->"data")])->"transferId")`, v, v),
		fmt.Sprintf(`:local %sSent 0`, v),
		fmt.Sprintf(`:local %sIndex 0`, v),
		fmt.Sprintf(`:while ($%sSent < $%sSize) do={`, v, v),
		fmt.Sprintf(`  :local %sTake ($%sSize - $%sSent)`, v, v, v),
		fmt.Sprintf(`  :if ($%sTake > 32768) do={ :set %sTake 32768 }`, v, v),
		fmt.Sprintf(`  :local %sChunk [/file read file=%s offset=$%sSent chunk-size=$%sTake as-value]`, v, localFile, v, v),
		fmt.Sprintf(`  :local %sData64 [:convert ($%sChunk->"data") from=raw to=base64]`, v, v),
		fmt.Sprintf(`  :local %sSlice [:serialize to=json value={"op"="slice"; "transferId"=$%sTransferId; "index"=$%sIndex; "data"=$%sData64}]`, v, v, v, v),
		fmt.Sprintf(`  /tool fetch url="%s" http-method=post http-data=$%sSlice %s check-certificate=yes output=none`, url, v, header),
		fmt.Sprintf(`  :set %sSent ($%sSent + $%sTake)`, v, v, v),
		fmt.Sprintf(`  :set %sIndex ($%sIndex + 1)`, v, v),
		`}`,
		fmt.Sprintf(`/file remove %s`, localFile),
	}, "\n")
}

// BackupPushScript is the HTTPS-only alternative to BackupScript (#955):
// for a deployment that can only reach mikroview over HTTPS -- no SFTP
// port open -- the router reads its own backup and export files in
// <=32KiB slices with /file read and POSTs each slice as JSON through
// the same ingest endpoint pattern and bearer token PushBlock already
// uses, rather than needing a second listener. One refused slice aborts
// the script (measured #394: a failing /tool fetch aborts at that line,
// no retry) -- the next scheduled run starts over from the beginning;
// this deliberately builds no resume logic.
//
// Like PushScript, this returns the bare script body: what makes it a
// saved script is BackupPushScheduleCommands, which wraps it through
// scriptAdd (#1131) rather than printing it in one box and a
// `source="<paste the script above>"` line in another.
//
// address is mikroview's own host (with port -- the same combined value
// CaTrustCommands/PushBlock take, not BackupScript's bare-host form);
// token is the device's ingest token. There is no device or port
// parameter, unlike BackupScript's SFTP form: the wire protocol
// identifies the device from the bearer token alone, and mikroview
// reassembles a transfer by the id its own "begin" response hands back,
// never by a destination filename.
//
// sha256 is deliberately never sent: nothing in #394's measurements or
// RouterOS's documented scripting primitives shows a way to hash a
// file's contents from a script, and the wire contract's sha256 field
// is optional precisely so a script that cannot compute one can omit
// it rather than fake it.
//
// It runs the same `/export hide-sensitive file=mv-export` the SFTP
// script does, and pushes the same two files in the same order, for
// the reasons given on BackupScript: the pair shares a vault
// generation only if the `.backup` goes first.
func BackupPushScript(address, token, dialect string) string {
	return strings.Join([]string{
		`/system backup save name=mv-backup dont-encrypt=yes`,
		`/export hide-sensitive file=mv-export`,
		backupPushHTTPSBlock(address, token, "mv-backup.backup", "backup", "bak"),
		backupPushHTTPSBlock(address, token, "mv-export.rsc", "rsc", "rsc"),
	}, "\n\n")
}

// BackupPushScheduleCommands is BackupPushScript's whole hand-over,
// the same shape ScheduleCommands has: body saved as the
// mv-backup-https script, the nightly scheduler entry, and a first run
// started in the background (#1131, #1589). Named mv-backup-https, distinct from the SFTP script's
// mv-backup, so an operator can have both set up without a name
// collision. Same nightly 03:00 interval as BackupScheduleCommands and
// the same firstRunInBackground every scheduler helper in this file
// uses, so the first push does not wait for the interval to pass.
func BackupPushScheduleCommands(body, dialect string) string {
	return strings.Join([]string{
		scriptAdd("mv-backup-https", BackupScriptPolicy, body),
		SchedulerAdd("mv-backup-https", fmt.Sprintf(`interval=1d start-time=03:00:00 policy=%s on-event="/system script run mv-backup-https"`, BackupScriptPolicy)),
		firstRunInBackground("mv-backup-https"),
	}, "\n")
}

// UndoBackupPushScheduleCommands is the ledger's Undo for "Nightly
// backup" (#1385) on the HTTPS transport (#955): remove the scheduler
// entry and the script BackupPushScript/BackupPushScheduleCommands
// saved. Embeds no address or token, so it renders unconditionally.
func UndoBackupPushScheduleCommands(dialect string) string {
	return strings.Join([]string{
		`/system scheduler remove [find name=mv-backup-https]`,
		`/system script remove [find name=mv-backup-https]`,
	}, "\n")
}

// maxLogPrefixLen is docs/routeros-setup.md's own ceiling: RouterOS's log
// formatter is known to corrupt or overwrite adjacent fields once a
// log-prefix gets much past ~20 characters, so every prefix this package
// generates stays at or under 15 to leave margin.
const maxLogPrefixLen = 15

// logPrefixSlug shortens the RouterOS action names whose prefix would
// otherwise exceed maxLogPrefixLen -- filter/mangle's
// add-{src,dst}-to-address-list and fasttrack-connection, and mangle's
// mark-connection and strip-ipv4-options. Picked so every value here is
// distinct from every other one (shortened or not) LogPrefixForAction
// can produce: see TestLogPrefixForActionFitsAndDoesNotCollide, which
// checks both properties for every action this package is known to
// meet. An action not in this table keeps its own name as the slug; every
// action in logPrefixCode fits maxLogPrefixLen that way.
var logPrefixSlug = map[string]string{
	"add-src-to-address-list": "add-src-list",
	"add-dst-to-address-list": "add-dst-list",
	"fasttrack-connection":    "fasttrack",
	"mark-connection":         "mark-conn",
	"strip-ipv4-options":      "strip-ipv4",
}

// logPrefixCode is the first character of a log-prefix: the class the
// decoder (internal/routeros/prefix.go actionFromCode) reads back for each
// RouterOS action. A accept, D drop and R reject are the three filter
// verdicts; L is a rule that logs without deciding the packet's fate; M a
// mangle mark; N a NAT rewrite. An action not listed (tarpit, anything
// unknown) has no code the decoder reads as what the rule does.
var logPrefixCode = map[string]byte{
	"accept": 'A', "drop": 'D', "reject": 'R',

	"log": 'L', "jump": 'L', "return": 'L', "passthrough": 'L',
	"add-src-to-address-list": 'L', "add-dst-to-address-list": 'L',
	"fasttrack-connection": 'L', "notrack": 'L', "change-mss": 'L',
	"change-ttl": 'L', "change-dscp": 'L', "clear-df": 'L',
	"set-priority": 'L', "strip-ipv4-options": 'L', "route": 'L',
	"sniff-pc": 'L', "sniff-tzsp": 'L',

	"mark-connection": 'M', "mark-packet": 'M', "mark-routing": 'M',

	"masquerade": 'N', "src-nat": 'N', "dst-nat": 'N', "redirect": 'N',
	"netmap": 'N', "same": 'N',
}

// LogPrefixForAction is the log-prefix convention RuleTaggingCommands'
// bulk `[find action=...]` commands give a rule, applied to a single
// action: <code>|<slug>|, the code being the class the decoder reads back
// (logPrefixCode) and the slug the action name unless logPrefixSlug
// shortens it to stay within maxLogPrefixLen. It returns "" for an action
// with no code (tarpit, anything unknown) rather than write a prefix that
// decodes to the wrong verdict; callers must not tag such a rule. Note
// accept/drop in nat/mangle/raw are not filter verdicts, but no caller
// passes those tables. #435's per-rule tune-logging render calls this so a
// rule tagged individually gets the prefix bulk-tagging would have given
// it. dialect is the seam a second dialect would use, not a live switch.
func LogPrefixForAction(action, dialect string) string {
	code, ok := logPrefixCode[action]
	if !ok {
		return ""
	}
	slug := action
	if short, ok := logPrefixSlug[action]; ok {
		slug = short
	}
	return string(code) + "|" + slug + "|"
}
