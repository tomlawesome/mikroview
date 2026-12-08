// SPDX-License-Identifier: AGPL-3.0-only

// Ported from frontend/src/lib/setupsteps.test.ts's "generated commands"
// describe block (#436): the commands moved to this package, and these
// expectations moved with them so the port stays honest about producing
// byte-identical output for the same inputs.
package routeros

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/blcatalogue"
	"github.com/tomlawesome/mikroview/internal/store"
)

func TestHostname(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"192.0.2.10:8080", "192.0.2.10"},
		{"192.0.2.10", "192.0.2.10"},
		{"[2001:db8::1]:8080", "2001:db8::1"},
	} {
		if got := Hostname(tc.in); got != tc.want {
			t.Errorf("Hostname(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestHostnameSplitsEveryFormValidSetupAddressAccepts is #1507: the four
// address forms internal/api's validSetupAddress comment lists (bare host,
// host:port, [ipv6]:port, bare IPv6 literal with no port) must each split
// to the host alone. A bare IPv6 literal used to be cut at its last colon.
func TestHostnameSplitsEveryFormValidSetupAddressAccepts(t *testing.T) {
	for _, tc := range []struct{ name, in, want string }{
		{"bare hostname", "router.example.net", "router.example.net"},
		{"hostname with port", "router.example.net:6514", "router.example.net"},
		{"bare IPv4", "192.0.2.10", "192.0.2.10"},
		{"IPv4 with port", "192.0.2.10:6514", "192.0.2.10"},
		{"bracketed IPv6 with port", "[2001:db8::10]:6514", "2001:db8::10"},
		{"bare IPv6 literal", "2001:db8::10", "2001:db8::10"},
		{"bare IPv6 literal, full form", "2001:db8:0:0:0:0:0:10", "2001:db8:0:0:0:0:0:10"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := Hostname(tc.in); got != tc.want {
				t.Errorf("Hostname(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestPortOf(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{":6514", "6514"},
		{"0.0.0.0:6514", "6514"},
	} {
		if got := PortOf(tc.in); got != tc.want {
			t.Errorf("PortOf(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// placeholders catches a template that leaked a <thing> marker into a
// rendered command -- the wizard must never emit one, since a saved
// script still containing <mikroview-host> fails much later, somewhere
// else. Same pattern setupsteps.test.ts checks with.
var placeholders = regexp.MustCompile(`<[a-z-]+>`)

func TestCaTrustCommands(t *testing.T) {
	cmd := CaTrustCommands("192.0.2.10:8080", "a")
	if !strings.Contains(cmd, "https://192.0.2.10:8080/ca.crt") {
		t.Errorf("caTrustCommands missing the fetch URL: %s", cmd)
	}
	if placeholders.MatchString(cmd) {
		t.Errorf("caTrustCommands leaked a placeholder: %s", cmd)
	}
	// #1589: the :do wrapper is pinned in TestCaTrustCommandsWrapsTheFetchInADo.
	if !strings.Contains(cmd, "/certificate import file-name=mikroview-ca.crt passphrase=\"\"") {
		t.Errorf("caTrustCommands lost the import line: %s", cmd)
	}
	// The fetch must save the file the import reads, and must not check
	// the certificate: the router does not trust this CA until the import
	// has run, so check-certificate=yes would refuse the fetch (#1602).
	fetch := regexp.MustCompile(`/tool fetch [^\n]*`).FindString(cmd)
	dst := regexp.MustCompile(`\bdst-path=(\S+)`).FindStringSubmatch(fetch)
	imp := regexp.MustCompile(`/certificate import file-name=(\S+)`).FindStringSubmatch(cmd)
	if dst == nil || imp == nil || dst[1] != imp[1] {
		t.Errorf("the fetch's dst-path does not match the import's file-name:\n%s", cmd)
	}
	if cc := regexp.MustCompile(`\bcheck-certificate=(\S+)`).FindStringSubmatch(fetch); cc == nil || cc[1] != "no" {
		t.Errorf("the fetch must say check-certificate=no:\n%s", cmd)
	}
}

// TestUndoBuildersMatchTheirForwardResourceNames (#1385) pins the setup
// wizard ledger's Undo per row to the exact resource names their forward
// counterparts create, so a name changed on one side without the other
// would be caught here rather than by a router that pastes an undo
// matching nothing.
func TestUndoBuildersMatchTheirForwardResourceNames(t *testing.T) {
	wantCa := "/certificate remove [find where name~\"^mikroview-ca.crt\"]\n/file remove [find name=mikroview-ca.crt]"
	if got := UndoCaTrustCommands("a"); got != wantCa {
		t.Errorf("UndoCaTrustCommands = %q", got)
	}
	if placeholders.MatchString(UndoCaTrustCommands("a")) {
		t.Errorf("UndoCaTrustCommands leaked a placeholder")
	}

	wantSyslog := "/system logging remove [find action=mikroview]\n/system logging action remove [find name=mikroview]"
	if got := UndoSyslogCommands("a"); got != wantSyslog {
		t.Errorf("UndoSyslogCommands =\n%s\nwant\n%s", got, wantSyslog)
	}

	wantSchedule := "/system scheduler remove [find name=mv-push]\n/system script remove [find name=mv-push]"
	if got := UndoScheduleCommands("a"); got != wantSchedule {
		t.Errorf("UndoScheduleCommands =\n%s\nwant\n%s", got, wantSchedule)
	}
	if !strings.Contains(ScheduleCommands("body", "a"), "mv-push") || !strings.Contains(UndoScheduleCommands("a"), "mv-push") {
		t.Error("ScheduleCommands and UndoScheduleCommands disagree about the script's name")
	}

	wantBackup := "/system scheduler remove [find name=mv-backup]\n/system script remove [find name=mv-backup]"
	if got := UndoBackupScheduleCommands("a"); got != wantBackup {
		t.Errorf("UndoBackupScheduleCommands =\n%s\nwant\n%s", got, wantBackup)
	}
	if !strings.Contains(BackupScript("mikroview.lan", "47022", "rb5009", "tok", "a"), "mv-backup") {
		t.Error("BackupScript no longer names its script mv-backup -- UndoBackupScheduleCommands would remove nothing")
	}

	wantBackupHTTPS := "/system scheduler remove [find name=mv-backup-https]\n/system script remove [find name=mv-backup-https]"
	if got := UndoBackupPushScheduleCommands("a"); got != wantBackupHTTPS {
		t.Errorf("UndoBackupPushScheduleCommands =\n%s\nwant\n%s", got, wantBackupHTTPS)
	}
	pushBody := BackupPushScript("mikroview.lan", "tok", "a")
	if !strings.Contains(BackupPushScheduleCommands(pushBody, "a"), "mv-backup-https") {
		t.Error("BackupPushScheduleCommands no longer names its script mv-backup-https -- UndoBackupPushScheduleCommands would remove nothing")
	}
}

func TestSyslogCommandsUsesConfiguredPort(t *testing.T) {
	if got := SyslogCommands("192.0.2.10:8080", ":16514", "a", ""); !strings.Contains(got, "remote-port=16514") {
		t.Errorf("syslogCommands did not honour the configured port: %s", got)
	}
}

// #1173: the block the wizard hands the operator dropped
// remote-log-format=syslog, which docs/routeros-setup.md has carried
// since #614 -- without it a burst of lines can be read as one.
func TestSyslogCommandsSetsRemoteLogFormat(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")
	if !strings.Contains(cmd, "remote-log-format=syslog") {
		t.Errorf("syslogCommands omitted remote-log-format=syslog: %s", cmd)
	}
}

// TestSyslogCommandsSetsSrcAddressToRouterChoice is #1370: a src-address
// an earlier setup left on the mikroview action used to survive a
// re-paste, since the set branch only ever touched target/remote/
// remote-port/remote-protocol/remote-log-format/check-certificate. That
// let syslog stay pinned to an address HTTPS pushes had stopped using,
// so the router enrolled from one address and every push was refused
// from the other. The wizard now sets src-address=0.0.0.0 -- RouterOS's
// "let the router pick" value, the same choice /tool fetch already makes
// for the pushes -- on both the add and the set branch, so a stale
// non-zero value from an older paste is always overwritten rather than
// left in place.
func TestSyslogCommandsSetsSrcAddressToRouterChoice(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")
	if n := strings.Count(cmd, "src-address=0.0.0.0"); n != 2 {
		t.Fatalf("syslogCommands set src-address=0.0.0.0 %d times, want 2 (add and set branches): %s", n, cmd)
	}
	addBranch, setBranch, found := strings.Cut(cmd, "} else={")
	if !found {
		t.Fatalf("syslogCommands' action line has no add/set split: %s", cmd)
	}
	if !strings.Contains(addBranch, "src-address=0.0.0.0") {
		t.Errorf("syslogCommands' add branch is missing src-address=0.0.0.0: %s", addBranch)
	}
	if !strings.Contains(setBranch, "src-address=0.0.0.0") {
		t.Errorf("syslogCommands' set branch is missing src-address=0.0.0.0 -- a stale src-address from an earlier paste would survive: %s", setBranch)
	}
}

func TestSyslogCommandsSendsHostWithoutWebPort(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")
	if !strings.Contains(cmd, "remote=192.0.2.10") {
		t.Errorf("syslogCommands missing remote=host: %s", cmd)
	}
	if strings.Contains(cmd, "remote=192.0.2.10:8080") {
		t.Errorf("syslogCommands sent the web port to syslog: %s", cmd)
	}
}

// #1208: a bare `add` on either line meant a wizard re-run -- an
// upgraded install goes through this more than once -- appended another
// copy every time. A router the owner had upgraded several times ended
// up with three identical logging rules, tripling every firewall event
// it sent. Both lines must guard against re-adding, and since the
// action's own argument list has changed before (remote-log-format,
// #614/#1173) and can again, its guard must update an existing action
// rather than leaving an upgraded install's action as it was the day it
// was first created.
func TestSyslogCommandsAreIdempotent(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")

	if !strings.Contains(cmd, `[:len [/system logging action find name=mikroview]] = 0`) {
		t.Errorf("syslogCommands' action line is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, `[:len [/system logging find action=mikroview]] = 0`) {
		t.Errorf("syslogCommands' rule line is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system logging action set [find name=mikroview]") {
		t.Errorf("syslogCommands does not update an existing action on a second run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system logging action add name=mikroview") {
		t.Errorf("syslogCommands lost the add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system logging add topics=firewall,info action=mikroview") {
		t.Errorf("syslogCommands lost the rule add: %s", cmd)
	}
}

// TestSyslogCommandsOmitsTheEnrolLineWithNoToken is #1281's default:
// nothing about the block changes when the caller has no pending token
// to embed.
func TestSyslogCommandsOmitsTheEnrolLineWithNoToken(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")
	if strings.Contains(cmd, "mikroview-enrol") {
		t.Errorf("syslogCommands emitted an enrolment line with no token: %s", cmd)
	}
}

// TestSyslogCommandsAppendsTheEnrolLineWithAToken is #1281's actual
// contract: "the enrol line... ends with /log info "mikroview-enrol
// <token>" when the chosen device has a pending token."
func TestSyslogCommandsAppendsTheEnrolLineWithAToken(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "abcdefghijklmnopqrst")
	want := `/log info "mikroview-enrol abcdefghijklmnopqrst"`
	if !strings.HasSuffix(cmd, want) {
		t.Errorf("syslogCommands = %q, want it to end with %q", cmd, want)
	}
}

// TestSyslogCommandsQuotesTheEnrolToken pins that the token still goes
// through quote() even though its own alphabet never needs escaping
// (#1095's rule: every value placed inside a quoted string goes through
// it, with no exceptions carved out for "this one happens not to need
// it").
func TestSyslogCommandsQuotesTheEnrolToken(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", `a"b\c`)
	if !strings.Contains(cmd, `mikroview-enrol a\"b\\c`) {
		t.Errorf("syslogCommands did not escape the token: %s", cmd)
	}
}

func TestPushScriptEmbedsTokenInEveryBlock(t *testing.T) {
	// Three, not two: #1241's logging block rides along with every push
	// script whether or not it was asked for (see PushScript).
	script := PushScript("192.0.2.10:8080", "tok-123", []string{"filter-rule", "arp"}, "a")
	if n := strings.Count(script, "Bearer tok-123"); n != 3 {
		t.Errorf("pushScript embedded the token %d times, want 3: %s", n, script)
	}
	if placeholders.MatchString(script) {
		t.Errorf("pushScript leaked a placeholder: %s", script)
	}
}

func TestPushBlockRenamesFilterRuleFields(t *testing.T) {
	block := PushBlock("h", "t", "filter-rule", "a")
	for _, want := range []string{
		`"logPrefix"=($v->"log-prefix")`,
		`"srcAddressList"=($v->"src-address-list")`,
		// #408's fields. connection-state is a set, passed through as
		// the array RouterOS sends rather than joined by the script.
		`"connectionState"=($v->"connection-state")`,
		`"inInterface"=($v->"in-interface")`,
		// A4-F1: in-interface-list, so the doors panel can leave out list-scoped rules.
		`"inInterfaceList"=($v->"in-interface-list")`,
		`"outInterface"=($v->"out-interface")`,
		// #435's rule counters -- the cost the Log every rule helper shows
		// beside a tick-box before any logging is switched on -- and
		// disabled, read back by the rule's own id (#1409): print
		// as-value carries no counters on 7.18.2 or 7.24.4, and no
		// disabled on 7.18.2.
		`"disabled"=[/ip/firewall/filter get ($v->".id") disabled]`,
		`"packets"=[/ip/firewall/filter get ($v->".id") packets]`,
		`"bytes"=[/ip/firewall/filter get ($v->".id") bytes]`,
		// The wrapping that makes it a list of records rather than one
		// merged map -- silently wrong without it.
		`{$rec}`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(filter-rule) missing %q:\n%s", want, block)
		}
	}
	for _, field := range []string{"disabled", "packets", "bytes"} {
		if off := `($v->"` + field + `")`; strings.Contains(block, off) {
			t.Errorf("pushBlock(filter-rule) reads %s off print as-value, which sends null for it (#1409):\n%s", field, block)
		}
	}
}

// #1577: with fasttrack on, RouterOS keeps a dynamic "special dummy rule
// to show fasttrack counters" first in the filter table, and print
// as-value returns it. The record carries `dynamic` so the rest of
// MikroView can tell it from a rule an operator wrote. Read with `get`
// by .id like disabled, since 7.18.2's print as-value leaves fields out
// of its rows; .proplist is refused on print as-value, so there is no
// cheaper way to ask.
func TestPushBlockFilterRuleCarriesDynamic1577(t *testing.T) {
	block := PushBlock("h", "t", "filter-rule", "a")
	if want := `"dynamic"=[/ip/firewall/filter get ($v->".id") dynamic]`; !strings.Contains(block, want) {
		t.Errorf("pushBlock(filter-rule) missing %q:\n%s", want, block)
	}
	if off := `($v->"dynamic")`; strings.Contains(block, off) {
		t.Errorf("pushBlock(filter-rule) reads dynamic off print as-value, which 7.18.2 leaves out:\n%s", block)
	}
	if strings.Contains(block, "where") && strings.Contains(block, "!dynamic") {
		t.Errorf("pushBlock(filter-rule) filters the dynamic row out; it must stay in the push so ordinals match RouterOS's numbers=:\n%s", block)
	}
}

// #1409: 7.18.2's print as-value leaves an address-list entry's dynamic
// out, so it is read back by the entry's own id.
func TestPushBlockReadsAddressListDynamicWithGet(t *testing.T) {
	block := PushBlock("h", "t", "address-list", "a")
	if want := `"dynamic"=[/ip/firewall/address-list get ($v->".id") dynamic]`; !strings.Contains(block, want) {
		t.Errorf("pushBlock(address-list) missing %q:\n%s", want, block)
	}
	if strings.Contains(block, `($v->"dynamic")`) {
		t.Errorf("pushBlock(address-list) reads dynamic off print as-value, which 7.18.2 leaves out:\n%s", block)
	}
}

// TestLogPrefixForAction pins the convention RuleTaggingCommands' bulk
// commands hard-code (D|drop|, R|reject|, A|accept|) plus the general
// <INITIAL>|<action>| form #435's per-rule render step needs for every
// other action RouterOS accepts.
func TestLogPrefixForAction(t *testing.T) {
	for _, tc := range []struct{ action, want string }{
		{"drop", "D|drop|"},
		{"reject", "R|reject|"},
		{"accept", "A|accept|"},
		{"tarpit", ""},
		{"jump", "L|jump|"},
		{"return", "L|return|"},
		{"passthrough", "L|passthrough|"},
		{"add-src-to-address-list", "L|add-src-list|"},
		{"fasttrack-connection", "L|fasttrack|"},
		{"mark-connection", "M|mark-conn|"},
		{"masquerade", "N|masquerade|"},
		{"dst-nat", "N|dst-nat|"},
		{"", ""},
	} {
		if got := LogPrefixForAction(tc.action, "a"); got != tc.want {
			t.Errorf("LogPrefixForAction(%q) = %q, want %q", tc.action, got, tc.want)
		}
	}
}

// TestLogPrefixForActionFitsAndDoesNotCollide is #1304's S4: several
// real RouterOS filter/mangle/NAT actions -- add-src-to-address-list,
// add-dst-to-address-list, fasttrack-connection, mark-connection,
// strip-ipv4-options -- render a log-prefix past maxLogPrefixLen when
// the action name is spelled out in full. RouterOS's own log formatter
// is documented (docs/routeros-setup.md) to corrupt or overwrite
// adjacent fields once a prefix runs much past ~20 characters, and
// mikroview's own decoder (stripPrefix) only recognises a fixed-shape
// prefix in the first place -- either way a hit on that rule shows up as
// action "unknown". Every action RouterOS is known to give a filter,
// mangle or NAT rule is checked here: its prefix must fit, and it must
// be the only action that produces that exact prefix.
func TestLogPrefixForActionFitsAndDoesNotCollide(t *testing.T) {
	// Filter, mangle and NAT actions together -- the three tables
	// LogPrefixForAction's callers (RuleTaggingCommands and #435's
	// per-rule tune-logging render) between them can hand it a rule
	// from.
	actions := []string{
		// Filter (shared with mangle where noted).
		"accept", "add-dst-to-address-list", "add-src-to-address-list",
		"drop", "fasttrack-connection", "jump", "log", "passthrough",
		"reject", "return", "tarpit",
		// Mangle-specific.
		"mark-connection", "mark-packet", "mark-routing",
		"change-mss", "change-ttl", "change-dscp", "clear-df",
		"route", "sniff-pc", "sniff-tzsp", "strip-ipv4-options",
		// NAT-specific.
		"dst-nat", "masquerade", "netmap", "redirect", "same", "src-nat",
	}

	// Every key of logPrefixCode too, so a new over-long entry fails here.
	listed := make(map[string]bool, len(actions))
	for _, a := range actions {
		listed[a] = true
	}
	for a := range logPrefixCode {
		if !listed[a] {
			actions = append(actions, a)
		}
	}

	seen := make(map[string]string, len(actions))
	for _, action := range actions {
		got := LogPrefixForAction(action, "a")
		if got == "" {
			continue // tarpit has no prefix code; nothing to collide
		}
		if len(got) > maxLogPrefixLen {
			t.Errorf("LogPrefixForAction(%q) = %q (%d bytes), want at most %d", action, got, len(got), maxLogPrefixLen)
		}
		if other, ok := seen[got]; ok {
			t.Errorf("LogPrefixForAction(%q) and LogPrefixForAction(%q) both render %q -- a hit from either rule would be indistinguishable from the other", action, other, got)
			continue
		}
		seen[got] = action
	}
}

// TestLogPrefixForActionDecodesToWhatTheRuleDoes (#1546): the prefix's
// first byte is the verdict code the decoder reads back, so every
// action's prefix must decode to the verdict the rule really has --
// not the action's initial letter, which collides with the codes.
func TestLogPrefixForActionDecodesToWhatTheRuleDoes(t *testing.T) {
	actions := []string{
		"accept", "add-dst-to-address-list", "add-src-to-address-list",
		"drop", "fasttrack-connection", "jump", "log", "passthrough",
		"reject", "return",
		"mark-connection", "mark-packet", "mark-routing",
		"change-mss", "change-ttl", "change-dscp", "clear-df",
		"route", "sniff-pc", "sniff-tzsp", "strip-ipv4-options",
		"dst-nat", "masquerade", "netmap", "redirect", "same", "src-nat",
	}
	want := func(a string) store.Action {
		switch a {
		case "accept":
			return store.ActionAccept
		case "drop":
			return store.ActionDrop
		case "reject":
			return store.ActionReject
		case "mark-connection", "mark-packet", "mark-routing":
			return store.ActionMarked
		case "masquerade", "src-nat", "dst-nat", "redirect", "netmap", "same":
			return store.ActionNatted
		}
		return store.ActionLog
	}
	for _, a := range actions {
		p := LogPrefixForAction(a, "a")
		if p == "" {
			t.Errorf("LogPrefixForAction(%q) = \"\", want a prefix", a)
			continue
		}
		act, ok := actionFromCode(p[0])
		if !ok {
			t.Errorf("LogPrefixForAction(%q) = %q: code %q is not one the decoder reads", a, p, p[0])
			continue
		}
		if act != want(a) {
			t.Errorf("LogPrefixForAction(%q) = %q decodes to %v, want %v", a, p, act, want(a))
		}
	}
	if got := LogPrefixForAction("tarpit", "a"); got != "" {
		t.Errorf("LogPrefixForAction(\"tarpit\") = %q, want \"\" (no prefix code reads back as tarpit)", got)
	}
}

func TestPushScriptReportsVersionOnThePayloadNotARecord(t *testing.T) {
	script := PushScript("h", "t", []string{"filter-rule", "arp"}, "a")
	if n := strings.Count(script, `"routerosVersion"=[/system/resource get version]`); n != 3 {
		t.Errorf("pushScript carried the version marker %d times, want 3:\n%s", n, script)
	}
	// On the envelope beside kind/page/pages -- never inside the
	// per-record map, which describes a rule and not the router.
	if strings.Contains(script, `"routerosVersion"=[/system/resource get version]; "comment"`) {
		t.Errorf("pushScript put the version inside a record rather than on the payload:\n%s", script)
	}
}

func TestPushScriptGivesEachBlockItsOwnVariables(t *testing.T) {
	script := PushScript("h", "t", []string{"filter-rule", "arp"}, "a")
	if !strings.Contains(script, "ruleRecs") || !strings.Contains(script, "arpRecs") {
		t.Errorf("pushScript did not scope each block's variables:\n%s", script)
	}
}

func TestPushBlockEmitsNothingForAnUnknownKind(t *testing.T) {
	if got := PushBlock("h", "t", "not-a-kind", "a"); got != "" {
		t.Errorf("pushBlock(unknown kind) = %q, want empty", got)
	}
}

// #627: the pushed /ip/address table, same renaming contract as the
// filter-rule case above.
func TestPushBlockRenamesIPAddressFields(t *testing.T) {
	block := PushBlock("h", "t", "ip-address", "a")
	for _, want := range []string{
		"/ip/address print as-value",
		`"address"=($v->"address")`,
		`"network"=($v->"network")`,
		`"interface"=($v->"interface")`,
		`"comment"=($v->"comment")`,
		`{$rec}`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(ip-address) missing %q:\n%s", want, block)
		}
	}
}

// #1329: the pushed /ip/service table, same renaming contract as the
// filter-rule and ip-address cases above. "dynamic" was added by #1405
// so the server can tell RouterOS's own dhcpclient/btest/discover/
// reverse-proxy rows apart from the eight an operator configures.
// disabled is read back by the row's own id (#1410): 7.18.2's print
// as-value leaves it out even for a disabled service.
func TestPushBlockRenamesIPServiceFields(t *testing.T) {
	block := PushBlock("h", "t", "ip-service", "a")
	if strings.Contains(block, `($v->"disabled")`) {
		t.Errorf("pushBlock(ip-service) reads disabled off print as-value, which 7.18.2 leaves out:\n%s", block)
	}
	for _, name := range []string{"address", "available-from"} {
		if get := `get ($v->".id") ` + name; strings.Contains(block, get) {
			t.Errorf("pushBlock(ip-service) reads %s with get, which stops the script on a release that lacks it:\n%s", name, block)
		}
	}
	for _, want := range []string{
		"/ip/service print as-value",
		`"name"=($v->"name")`,
		`"disabled"=[/ip/service get ($v->".id") disabled]`,
		`"port"=($v->"port")`,
		`"address"=($v->"address")`,
		// #1411: 7.24's name for the same restriction, read off $v too --
		// a get of either name errors on the release without it.
		`"availableFrom"=($v->"available-from")`,
		`"certificate"=($v->"certificate")`,
		`"dynamic"=($v->"dynamic")`,
		`{$rec}`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(ip-service) missing %q:\n%s", want, block)
		}
	}
}

// #1360: the raw table, both families into one record list, with the
// same renaming contract as filter-rule's -- plus the family stamp and
// the get-by-.id reads a real CHR showed print as-value cannot replace.
func TestPushBlockRenamesRawRuleFields(t *testing.T) {
	block := PushBlock("h", "t", "raw-rule", "a")
	for _, family := range []struct{ name, menu string }{{"ip", "/ip/firewall/raw"}, {"ipv6", "/ipv6/firewall/raw"}} {
		for _, want := range []string{
			family.menu + " print as-value]",
			`{"family"="` + family.name + `"; "ordinal"=$i;`,
			// print as-value carries no counters on 7.18.2 or 7.24.4, and
			// no disabled on 7.18.2 -- read back by the row's own id.
			`"disabled"=[` + family.menu + ` get ($v->".id") disabled]`,
			`"packets"=[` + family.menu + ` get ($v->".id") packets]`,
			`"bytes"=[` + family.menu + ` get ($v->".id") bytes]`,
		} {
			if !strings.Contains(block, want) {
				t.Errorf("pushBlock(raw-rule) missing %q:\n%s", want, block)
			}
		}
	}
	for _, want := range []string{
		`"srcAddressList"=($v->"src-address-list")`,
		`"dstAddressList"=($v->"dst-address-list")`,
		`"logPrefix"=($v->"log-prefix")`,
		`"log"=($v->"log")`,
		`"comment"=($v->"comment")`,
		`"kind"="raw-rule"`,
		`{$rec}`,
	} {
		if n := strings.Count(block, want); n == 0 {
			t.Errorf("pushBlock(raw-rule) missing %q:\n%s", want, block)
		}
	}
	if n := strings.Count(block, `:set rawRecs ($rawRecs, {$rec})`); n != 2 {
		t.Errorf("pushBlock(raw-rule) appends to rawRecs in %d loops, want 2 (one per family, one list):\n%s", n, block)
	}
	if strings.Contains(block, familyMenu) {
		t.Errorf("pushBlock(raw-rule) left the %q placeholder in what a router runs:\n%s", familyMenu, block)
	}
}

// #1360: one record per blocklist name per family, built from the
// router's own count -- never an entry. The names are the fixed list, so
// the block is the same text whatever a router has on.
func TestPushBlockSendsBlocklistCountsNotEntries(t *testing.T) {
	block := PushBlock("h", "t", "address-list-count", "a")
	for _, name := range blcatalogue.ListNames() {
		if !strings.Contains(block, `"`+name+`"`) {
			t.Errorf("pushBlock(address-list-count) does not count %s:\n%s", name, block)
		}
	}
	for _, want := range []string{
		`[/ip/firewall/address-list print count-only where list=$n]`,
		`[/ipv6/firewall/address-list print count-only where list=$n]`,
		`[/ip/firewall/address-list get ([find where list=$n]->0) creation-time]`,
		`[/ipv6/firewall/address-list get ([find where list=$n]->0) creation-time]`,
		`{{"list"=$n; "family"="ip"; "count"=$c4; "loadedAt"=$t4}}`,
		`{{"list"=$n; "family"="ipv6"; "count"=$c6; "loadedAt"=$t6}}`,
		`"kind"="address-list-count"`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(address-list-count) missing %q:\n%s", want, block)
		}
	}
	if strings.Contains(block, `"address"=`) || strings.Contains(block, "print as-value") {
		t.Errorf("pushBlock(address-list-count) reads entries, which is what it exists not to send:\n%s", block)
	}
	if again := PushBlock("h", "t", "address-list-count", "a"); again != block {
		t.Error("pushBlock(address-list-count) is not the same text twice")
	}
}

// The address-list block leaves out every list matching the prefix, so
// a catalogue name outside it would be pushed entry by entry -- the
// overflow the exclusion exists to prevent.
func TestBlocklistPrefixCoversEveryCatalogueName(t *testing.T) {
	names := blcatalogue.ListNames()
	if len(names) == 0 {
		t.Fatal("the catalogue names no lists, so this proves nothing")
	}
	for _, n := range names {
		if !strings.HasPrefix(n, blocklistListPrefix) {
			t.Errorf("catalogue list %q is not under %q, so the address-list block would push its entries", n, blocklistListPrefix)
		}
	}
}

// #1360: the mv-bl-* exclusion belongs to the address-list block and to
// nothing else -- every other block, the count block included, must
// still see those lists.
func TestBlocklistExclusionIsInTheAddressListBlockOnly(t *testing.T) {
	const exclusion = `where !(list~"^mv-bl-")`
	al := PushBlock("h", "t", "address-list", "a")
	if !strings.Contains(al, `[/ip/firewall/address-list print as-value `+exclusion+`]`) {
		t.Errorf("the address-list block does not leave out the blocklist lists:\n%s", al)
	}
	kinds := []string{addressListCountKind, loggingKind}
	for kind := range blockSpecs {
		kinds = append(kinds, kind)
	}
	for _, kind := range kinds {
		if kind == "address-list" {
			continue
		}
		if block := PushBlock("h", "t", kind, "a"); strings.Contains(block, "^mv-bl-") || strings.Contains(block, "!(list~") {
			t.Errorf("pushBlock(%s) carries the blocklist exclusion:\n%s", kind, block)
		}
	}
}

func TestRuleTaggingCommandsIsFilterOnly(t *testing.T) {
	cmd := RuleTaggingCommands("a")
	want := "/ip firewall filter set [find where !dynamic action=drop] log=yes log-prefix=\"D|drop|\"\n" +
		"/ip firewall filter set [find where !dynamic action=reject] log=yes log-prefix=\"R|reject|\"\n" +
		"\n" +
		"# An accept rule matching established or related traffic logs every\n" +
		"# packet, not every connection -- that is your whole traffic volume.\n" +
		"# So the accept line below skips any rule whose connection-state\n" +
		"# mentions either, whatever else is in the list: RouterOS 7's default\n" +
		"# rule says established,related,untracked.\n" +
		"/ip firewall filter set [find where !dynamic and action=accept and !(connection-state~\"established\") and !(connection-state~\"related\")] log=yes log-prefix=\"A|accept|\"\n" +
		"\n" +
		"# Repairs a router an earlier version of this block flooded, and matches the posture in section 6 of the setup guide: these rules never log.\n" +
		"/ip firewall filter set [find where !dynamic and action=accept and connection-state~\"established\"] log=no log-prefix=\"\"\n" +
		"/ip firewall filter set [find where !dynamic and action=accept and connection-state~\"related\"] log=no log-prefix=\"\""
	if cmd != want {
		t.Errorf("ruleTaggingCommands =\n%s\nwant\n%s", cmd, want)
	}
	// Deliberately not mangle or NAT -- see the function's own doc
	// comment for why bulk-tagging those is a much worse trap.
	if strings.Contains(cmd, "mangle") || strings.Contains(cmd, "/ip firewall nat") {
		t.Errorf("ruleTaggingCommands touched mangle/NAT rules, which it must never bulk-tag: %s", cmd)
	}
}

// TestRuleTaggingCommandsNeverEnableThenUndoEstablishedRelated is
// #1230's reproduction, written against the old command text first: the
// bulk block used to switch log=yes on every non-dynamic accept rule
// and then try to take it back off the established/related one with
// `set [find connection-state=established,related] log=no`. That is an
// exact match on the whole value, so RouterOS 7's own default rule --
// `connection-state=established,related,untracked` -- never matched it,
// nothing was undone, and nothing said so.
//
// The assertions are the shape of the fix rather than its wording: no
// exact-value match on a connection-state list anywhere in the block, an
// accept line that excludes established and related before it enables
// anything, and every log=no line selecting by `~` rather than by a
// whole value.
func TestRuleTaggingCommandsNeverEnableThenUndoEstablishedRelated(t *testing.T) {
	cmd := RuleTaggingCommands("a")

	if strings.Contains(cmd, "connection-state=established,related") {
		t.Errorf("ruleTaggingCommands still matches connection-state by its exact whole value, which misses RouterOS 7's established,related,untracked default:\n%s", cmd)
	}

	var accept string
	for _, line := range strings.Split(cmd, "\n") {
		if strings.Contains(line, `log-prefix="A|accept|"`) {
			accept = line
		}
	}
	if accept == "" {
		t.Fatalf("ruleTaggingCommands no longer tags accept rules at all:\n%s", cmd)
	}
	for _, want := range []string{
		`!(connection-state~"established")`,
		`!(connection-state~"related")`,
	} {
		if !strings.Contains(accept, want) {
			t.Errorf("the accept line does not exclude %s, so it would enable logging on an established/related rule:\n%s", want, accept)
		}
	}
	if strings.Contains(accept, "log=no") {
		t.Errorf("the accept line both enables and disables logging; a missed undo floods the operator's log:\n%s", accept)
	}
}

// TestRuleTaggingCommandsRepairsAnAlreadyFloodedRouter is the other half
// of #1230, and it is not covered by excluding the rule: a router that
// ran the old step 3 against a RouterOS 7 default firewall already has
// log=yes on its established/related accept rules, and a block that only
// skips them leaves it flooding -- re-running step 3 would not repair
// the damage step 3 caused.
//
// One line per term rather than one with `or`: two `~` predicates in a
// single `find` is the form measured on the CHR, `or` inside a
// `find where` is not.
func TestRuleTaggingCommandsRepairsAnAlreadyFloodedRouter(t *testing.T) {
	cmd := RuleTaggingCommands("a")

	var repairs []string
	acceptLine := -1
	for i, line := range strings.Split(cmd, "\n") {
		switch {
		case strings.Contains(line, `log-prefix="A|accept|"`):
			acceptLine = i
		case strings.Contains(line, "log=no"):
			repairs = append(repairs, line)
			if acceptLine == -1 {
				t.Errorf("a log=no line runs before the accept line, so the accept line would re-enable it:\n%s", cmd)
			}
		}
	}
	if len(repairs) != 2 {
		t.Fatalf("found %d switch-off lines, want one per term (established, related):\n%s", len(repairs), cmd)
	}

	for i, want := range []string{
		`connection-state~"established"`,
		`connection-state~"related"`,
	} {
		if !strings.Contains(repairs[i], want) {
			t.Errorf("switch-off line %d does not select on %s:\n%s", i, want, repairs[i])
		}
		if strings.Contains(repairs[i], "!(") {
			t.Errorf("switch-off line %d negated its match, so it would switch logging off on everything else instead:\n%s", i, repairs[i])
		}
		// Scoped to accept rules and to rules the operator owns: a
		// drop rule matching established traffic is cheap and stays
		// logged, and a dynamic rule is not ours to edit.
		for _, scope := range []string{"!dynamic", "action=accept"} {
			if !strings.Contains(repairs[i], scope) {
				t.Errorf("switch-off line %d is not scoped by %s:\n%s", i, scope, repairs[i])
			}
		}
		if !strings.Contains(repairs[i], `log-prefix=""`) {
			t.Errorf("switch-off line %d left the old log-prefix in place:\n%s", i, repairs[i])
		}
	}
}

// unescapeRouterOS reads a `source="..."` value back the way RouterOS
// does: a backslash escapes the character after it, and the four
// escapes scriptSource emits -- \\, \", \$ and \n -- are the only ones
// it is ever handed. Anything else is a backslash this package produced by
// accident, which is a failure rather than something to read past.
//
// It is deliberately the inverse written independently of scriptSource,
// so a test that round-trips through both is checking the escaping
// rather than agreeing with itself.
func unescapeRouterOS(t *testing.T, s string) string {
	t.Helper()
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' {
			b.WriteByte(s[i])
			continue
		}
		if i+1 >= len(s) {
			t.Errorf("escaped source ends on a lone backslash: %q", s)
			break
		}
		switch s[i+1] {
		case '\\', '"', '$':
			b.WriteByte(s[i+1])
		case 'n':
			b.WriteByte('\n')
		default:
			t.Errorf("escaped source carries \\%c, which RouterOS reads as something else: %q", s[i+1], s)
			b.WriteByte(s[i+1])
		}
		i++
	}
	return b.String()
}

// scriptAddSource takes the source="..." value back out of a block
// scriptAdd built: everything between the add branch's opening quote
// and the closing one that ends it, which is the quote immediately
// before the `} else={` that opens the set branch (#1266 guarded the
// add with a find; both branches carry the same source, so either one
// answers this).
func scriptAddSource(t *testing.T, block string) (string, bool) {
	t.Helper()
	const open = `source="`
	i := strings.Index(block, open)
	if i == -1 {
		t.Errorf("no source=\" in the block:\n%s", block)
		return "", false
	}
	rest := block[i+len(open):]
	j := strings.Index(rest, "\" } else={")
	if j == -1 {
		t.Errorf("the script add is not closed before the set branch:\n%s", block)
		return "", false
	}
	return rest[:j], true
}

// extractEscapedValue finds marker in s and reads a RouterOS-escaped
// value forward from there, stopping at the first unescaped `"` --
// honouring the same backslash-escapes-the-next-character rule
// unescapeRouterOS applies, rather than a plain strings.Index("\"")
// that a value carrying \" would fool. It returns the raw (still
// escaped) slice; the caller runs it through unescapeRouterOS to get
// the value RouterOS itself would read.
//
// This is what lets a test check the *inner* string a saved script
// actually parses when it runs -- not just that the outer
// scriptSource wrapper contains some escaped bytes, which is true of
// the vulnerable code too (#1095, defence-in-depth Security stage):
// scriptSource escapes the whole body once regardless of whether an
// inner quote was ever escaped on its own account.
func extractEscapedValue(t *testing.T, s, marker string) string {
	t.Helper()
	i := strings.Index(s, marker)
	if i == -1 {
		t.Fatalf("marker %q not found in %q", marker, s)
	}
	start := i + len(marker)
	for j := start; j < len(s); j++ {
		switch s[j] {
		case '\\':
			j++
			if j >= len(s) {
				t.Fatalf("value after %q ends on a lone backslash: %q", marker, s)
			}
		case '"':
			return s[start:j]
		}
	}
	t.Fatalf("value after %q never closes with an unescaped quote: %q", marker, s)
	return ""
}

// TestScriptSourceRoundTrips is the escaping's real contract: whatever
// body goes in, RouterOS's own un-escaping takes back out. The fixture
// carries every character the rule is about -- a quote, a backslash, a
// dollar, and newlines, which go in as \n so the add is one console
// line and come back out as the script's own line breaks.
func TestScriptSourceRoundTrips(t *testing.T) {
	bodies := []string{
		":local v \"quoted\"\n:put $v",
		`a backslash \ and an escaped quote \" already in the body`,
		":set x ($x . \"\\\\\")\n:put \"$x$y\"",
		"",
		"$",
		`"`,
		`\`,
		PushScript("192.0.2.10:8080", "tok", []string{"filter-rule", "address-list", "dhcp-lease", "arp", "ip-address"}, "a"),
		BackupPushScript("192.0.2.10:8080", "tok", "a"),
	}
	for _, body := range bodies {
		got := unescapeRouterOS(t, scriptSource(body))
		if got != body {
			t.Errorf("scriptSource did not round-trip:\n got %q\nwant %q", got, body)
		}
	}
}

// TestScriptAddIsOneConsoleLine is #1360's finding on a real 7.18.2:
// RouterOS before 7.19 drops a line break typed inside a quoted
// argument, so a pasted multi-line source="..." saved as one run-on line
// and the script did nothing. Every saved script the wizard hands over
// is therefore one console line, its own line breaks escaped.
func TestScriptAddIsOneConsoleLine(t *testing.T) {
	for name, block := range map[string]string{
		"ScheduleCommands":           ScheduleCommands(PushScript("192.0.2.10:8080", "tok", []string{"filter-rule", "address-list"}, "a"), "a"),
		"BackupScript":               BackupScript("192.0.2.10", "47022", "rb5009", "tok", "a"),
		"BackupPushScheduleCommands": BackupPushScheduleCommands(BackupPushScript("192.0.2.10:8080", "tok", "a"), "a"),
	} {
		for _, line := range strings.Split(block, "\n") {
			if strings.HasPrefix(line, ":if ([:len [/system script find") && !strings.HasSuffix(line, "\" }") {
				t.Errorf("%s: the script add does not end on its own line:\n%.300s", name, line)
			}
			if !strings.HasPrefix(line, ":if (") && !strings.HasPrefix(line, ":execute ") && !strings.HasPrefix(line, "/") {
				t.Errorf("%s: a line that is no console command -- a source broken across lines?\n%.200s", name, line)
			}
		}
	}
}

// TestScriptSourceLeavesNoBareVariableOrQuote is the failure the round
// trip above cannot see on its own: a body could round-trip through a
// rule that escapes nothing at all if the inverse were equally wrong.
// These are the three characters that end a source="..." early or get
// expanded inside it.
func TestScriptSourceLeavesNoBareVariableOrQuote(t *testing.T) {
	escaped := scriptSource(`"$v" \ done`)
	want := `\"\$v\" \\ done`
	if escaped != want {
		t.Errorf("scriptSource = %q, want %q", escaped, want)
	}
}

// TestScheduleCommands pins step 4's whole hand-over (#1131): the body
// saved as mv-push, the scheduler entry, and the run that makes the
// first push happen now -- one block, no placeholder, nothing for the
// operator to paste into anything.
func TestScheduleCommands(t *testing.T) {
	cmd := ScheduleCommands(":local recs [:toarray \"\"]\n:set recs ($recs, 1)", "a")
	// One console line: the body's line break goes in as \n (#1360;
	// RouterOS before 7.19 drops a literal one inside quotes).
	const source = ":local recs [:toarray \\\"\\\"]\\n" +
		":set recs (\\$recs, 1)"
	want := ":if ([:len [/system script find name=mv-push]] = 0) do={ /system script add name=mv-push policy=read,test source=\"" + source + "\" } else={ /system script set [find name=mv-push] policy=read,test source=\"" + source + "\" }\n" +
		":if ([:len [/system scheduler find name=mv-push]] = 0) do={ /system scheduler add name=mv-push interval=20m policy=read,test on-event=\"/system script run mv-push\" } else={ /system scheduler set [find name=mv-push] interval=20m policy=read,test on-event=\"/system script run mv-push\" disabled=no }\n" +
		""
	want = strings.TrimSuffix(want, "\n") // #1589: no foreground run line any more
	cmd = scheduleWithoutBackgroundRun(cmd)
	if cmd != want {
		t.Errorf("scheduleCommands =\n%s\nwant\n%s", cmd, want)
	}
	if strings.Contains(cmd, "paste the script") {
		t.Errorf("scheduleCommands still asks the operator to paste a script into it: %s", cmd)
	}
}

// TestScheduleCommandsCarriesTheWholePushScript is the same claim at
// full size: whatever PushScript produced comes out inside the saved
// script, not alongside it, and its RouterOS variables survive the
// wrapping as variables.
func TestScheduleCommandsCarriesTheWholePushScript(t *testing.T) {
	body := PushScript("192.0.2.10:8080", "tok", []string{"filter-rule", "arp"}, "a")
	got := ScheduleCommands(body, "a")
	if !strings.HasPrefix(got, `:if ([:len [/system script find name=mv-push]] = 0) do={ /system script add name=mv-push policy=read,test source="`) {
		t.Errorf("ScheduleCommands did not open with the guarded script add:\n%s", got)
	}
	if !strings.Contains(got, ":execute") {
		t.Errorf("ScheduleCommands did not start the first run in the background:\n%s", got)
	}
	// The body is in there, escaped -- which is the whole point, so it
	// is checked by un-escaping rather than by substring.
	source, ok := scriptAddSource(t, got)
	if !ok {
		return
	}
	if unescapeRouterOS(t, source) != body {
		t.Errorf("the saved source does not un-escape back to the push script:\n%s", source)
	}
	if !strings.Contains(source, `\$ruleRecs`) {
		t.Errorf("RouterOS variables reached the source unescaped, so the router would expand them away:\n%s", source)
	}
}

// TestScheduleCommandsIsIdempotent covers #1266: scriptAdd used to
// build a bare `/system script add`, so re-pasting an updated wizard
// block (say, after a wizard version bump) left the router with a
// second mv-push script rather than the newer one replacing the older
// -- contrary to what docs/routeros-setup.md promises ("paste the
// blocks again ... re-pasting a router that is already correct changes
// nothing"). Guarded the same way SyslogCommands' action line already
// is (TestSyslogCommandsAreIdempotent).
func TestScheduleCommandsIsIdempotent(t *testing.T) {
	cmd := ScheduleCommands(":local recs [:toarray \"\"]\n:set recs ($recs, 1)", "a")

	if !strings.Contains(cmd, `[:len [/system script find name=mv-push]] = 0`) {
		t.Errorf("ScheduleCommands' script add is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system script add name=mv-push") {
		t.Errorf("ScheduleCommands lost the add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system script set [find name=mv-push]") {
		t.Errorf("ScheduleCommands does not update an existing script on a second run: %s", cmd)
	}
	// The scheduler entry itself is the other half of #1266: an
	// unguarded `/system scheduler add` used to leave a second mv-push
	// entry on a re-paste, so the script it runs fired twice as often
	// as intended.
	if !strings.Contains(cmd, `[:len [/system scheduler find name=mv-push]] = 0`) {
		t.Errorf("ScheduleCommands' scheduler add is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler add name=mv-push") {
		t.Errorf("ScheduleCommands lost the scheduler add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler set [find name=mv-push]") {
		t.Errorf("ScheduleCommands does not update an existing scheduler entry on a second run: %s", cmd)
	}
}

// TestBackupScheduleCommandsIsIdempotent is TestScheduleCommandsIsIdempotent's
// twin for step 6's scheduler entry (#1266): re-pasting step 6 after a
// wizard version bump used to leave a second mv-backup scheduler entry
// on the router rather than the new one replacing the old.
func TestBackupScheduleCommandsIsIdempotent(t *testing.T) {
	cmd := BackupScheduleCommands("a")

	if !strings.Contains(cmd, `[:len [/system scheduler find name=mv-backup]] = 0`) {
		t.Errorf("BackupScheduleCommands' scheduler add is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler add name=mv-backup") {
		t.Errorf("BackupScheduleCommands lost the scheduler add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler set [find name=mv-backup]") {
		t.Errorf("BackupScheduleCommands does not update an existing scheduler entry on a second run: %s", cmd)
	}
}

// TestBackupPushScheduleCommandsIsIdempotent is the same check for step
// 6b's mv-backup-https scheduler entry (#1266).
func TestBackupPushScheduleCommandsIsIdempotent(t *testing.T) {
	cmd := BackupPushScheduleCommands(BackupPushScript("192.0.2.10:8080", "tok", "a"), "a")

	if !strings.Contains(cmd, `[:len [/system scheduler find name=mv-backup-https]] = 0`) {
		t.Errorf("BackupPushScheduleCommands' scheduler add is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler add name=mv-backup-https") {
		t.Errorf("BackupPushScheduleCommands lost the scheduler add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system scheduler set [find name=mv-backup-https]") {
		t.Errorf("BackupPushScheduleCommands does not update an existing scheduler entry on a second run: %s", cmd)
	}
}

// TestBackupScriptIsIdempotent covers #1266 for BackupScript itself,
// which used to build its own bare `/system script add` rather than
// going through scriptAdd: re-pasting step 6 after a wizard version
// bump left a second mv-backup script on the router rather than the
// new one replacing the old.
func TestBackupScriptIsIdempotent(t *testing.T) {
	cmd := BackupScript("10.0.40.5", "47022", "rb5009", "tok-123", "a")

	if !strings.Contains(cmd, `[:len [/system script find name=mv-backup]] = 0`) {
		t.Errorf("BackupScript's script add is not guarded by a find: %s", cmd)
	}
	if !strings.Contains(cmd, "/system script add name=mv-backup") {
		t.Errorf("BackupScript lost the add branch for a first run: %s", cmd)
	}
	if !strings.Contains(cmd, "/system script set [find name=mv-backup]") {
		t.Errorf("BackupScript does not update an existing script on a second run: %s", cmd)
	}
}

// TestBackupScriptMatchesRound45 pins the wizard's step 6 script
// (docs/design/concepts/round-45/build.py's SCRIPT constant) byte for
// byte -- the copy is drawn, not invented, and a builder must match it
// word for word (docs/design/screens/README.md, "Building a ratified design").
//
// One line differs from the round deliberately, on #895's ruling: the
// export is `hide-sensitive` into `mv-export.rsc`, so the readable half
// of a stored backup is redacted by the router as well as at ingest,
// and the two files' names say which is which.
func TestBackupScriptMatchesRound45(t *testing.T) {
	got := BackupScript("10.0.40.5", "47022", "rb5009", `mvt-8f3a2c…c21e`, "a")
	const source = "\\n" +
		"  /system backup save name=mv-backup dont-encrypt=yes\\n" +
		"  /export hide-sensitive file=mv-export\\n" +
		"  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"mvt-8f3a2c…c21e\\\" src-path=mv-backup.backup dst-path=rb5009.backup\\n" +
		"  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"mvt-8f3a2c…c21e\\\" src-path=mv-export.rsc dst-path=rb5009.rsc\\n" +
		"  /file remove mv-backup.backup\\n" +
		"  /file remove mv-export.rsc\\n"
	// The guard is #1266's plumbing (scriptAdd, same as every other
	// saved script in this file); the source="..." body between the
	// quotes is round 45's drawn script, unchanged but for its line
	// breaks, which go in as \n so the add is one console line (#1360).
	want := ":if ([:len [/system script find name=mv-backup]] = 0) do={ /system script add name=mv-backup policy=read,write,test,sensitive source=\"" + source + "\" } else={ /system script set [find name=mv-backup] policy=read,write,test,sensitive source=\"" + source + "\" }"
	if got != want {
		t.Errorf("BackupScript =\n%s\nwant\n%s", got, want)
	}
}

// TestBothNightlyScriptsExportHideSensitive is #895's item 3 on both
// transports at once: whichever one a deployment uses, the text that
// leaves the router has already been through RouterOS's own pass, and
// the binary is pushed before the export so the pair shares one vault
// generation.
func TestBothNightlyScriptsExportHideSensitive(t *testing.T) {
	for name, script := range map[string]string{
		"sftp":  BackupScript("10.0.40.5", "47022", "rb5009", "tok-123", "a"),
		"https": BackupPushScript("192.0.2.10:8080", "tok-123", "a"),
	} {
		if !strings.Contains(script, "/export hide-sensitive file=mv-export") {
			t.Errorf("%s script does not export with hide-sensitive:\n%s", name, script)
		}
		if strings.Contains(script, "/export file=") {
			t.Errorf("%s script still runs a plain /export:\n%s", name, script)
		}
		backup := strings.Index(script, "mv-backup.backup")
		export := strings.Index(script, "mv-export.rsc")
		if backup < 0 || export < 0 || backup > export {
			t.Errorf("%s script pushes the export before the backup, so the two cannot share a generation:\n%s", name, script)
		}
	}
}

func TestBackupScheduleCommandsMatchesRound45(t *testing.T) {
	got := BackupScheduleCommands("a")
	want := ":if ([:len [/system scheduler find name=mv-backup]] = 0) do={ /system scheduler add name=mv-backup interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event=\"/system script run mv-backup\" } else={ /system scheduler set [find name=mv-backup] interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event=\"/system script run mv-backup\" disabled=no }"
	got = scheduleWithoutBackgroundRun(got) // #1589: the first run moved into :execute
	if got != want {
		t.Errorf("BackupScheduleCommands =\n%s\nwant\n%s", got, want)
	}
}

// TestBackupScriptEmbedsTheRealDevicePerFile guards the round-45 detail
// that the destination file names are the device's own name, not a
// fixed literal -- a second router must not collide with the first's
// generations in the vault.
func TestBackupScriptEmbedsTheRealDevicePerFile(t *testing.T) {
	got := BackupScript("10.0.40.5", "47022", "hap-ax2", "tok", "a")
	if !strings.Contains(got, "dst-path=hap-ax2.backup") || !strings.Contains(got, "dst-path=hap-ax2.rsc") {
		t.Errorf("BackupScript did not use the device name in both destination paths:\n%s", got)
	}
}

// TestQuoteEscapesBackslashAndQuote pins quote's own contract: backslash
// escaped first, then quote -- the order that keeps a value's own
// backslashes from swallowing the quote-escape that follows them.
func TestQuoteEscapesBackslashAndQuote(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"plain", "plain"},
		{`a"b`, `a\"b`},
		{`a\b`, `a\\b`},
		{`a\"b`, `a\\\"b`},
		{`""`, `\"\"`},
	} {
		if got := quote(tc.in); got != tc.want {
			t.Errorf("quote(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// TestBackupPushScriptSlicesBothFilesThroughTheIngestEndpoint pins the
// #955 wire contract on the generated script: both files get a "begin"
// declaring size/slice-count, both loop /file read at the 32768
// chunk-size ceiling #394 measured, and every POST carries the same
// Bearer token PushBlock's ingest push already uses.
func TestBackupPushScriptSlicesBothFilesThroughTheIngestEndpoint(t *testing.T) {
	script := BackupPushScript("192.0.2.10:8080", "tok-123", "a")
	for _, want := range []string{
		`https://192.0.2.10:8080/api/ingest/router-backup`,
		`"op"="begin"; "kind"="backup"`,
		`"op"="begin"; "kind"="rsc"`,
		`chunk-size=$bakTake`,
		`chunk-size=$rscTake`,
		`32768`,
		`"op"="slice"; "transferId"=$bakTransferId; "index"=$bakIndex; "data"=$bakData64`,
		`"op"="slice"; "transferId"=$rscTransferId; "index"=$rscIndex; "data"=$rscData64`,
		`/file remove mv-backup.backup`,
		`/file remove mv-export.rsc`,
	} {
		if !strings.Contains(script, want) {
			t.Errorf("BackupPushScript missing %q:\n%s", want, script)
		}
	}
	if n := strings.Count(script, "Bearer tok-123"); n != 4 {
		t.Errorf("BackupPushScript embedded the token %d times, want 4 (begin+slice per file): %s", n, script)
	}
	// sha256 is never sent -- see BackupPushScript's own doc comment for
	// why: nothing measured shows RouterOS can hash a file.
	if strings.Contains(script, "sha256") {
		t.Errorf("BackupPushScript sent a sha256 field it cannot honestly compute:\n%s", script)
	}
	if placeholders.MatchString(script) {
		t.Errorf("BackupPushScript leaked a placeholder: %s", script)
	}
}

// TestBackupPushScriptGivesEachFileItsOwnVariables guards the same trap
// PushBlock's per-kind varName avoids: pasting the backup block and the
// rsc block one after the other into the same script must not redeclare
// a :local name RouterOS would refuse the second time.
func TestBackupPushScriptGivesEachFileItsOwnVariables(t *testing.T) {
	script := BackupPushScript("h", "t", "a")
	for _, v := range []string{"bakSize", "rscSize", "bakTransferId", "rscTransferId"} {
		if !strings.Contains(script, ":local "+v) {
			t.Errorf("BackupPushScript did not scope %s as its own :local:\n%s", v, script)
		}
	}
}

// TestBackupPushScheduleCommandsMatchesTheHTTPSIdiom pins
// BackupPushScheduleCommands' shape: ScheduleCommands' one-block form
// since #1131 -- the body saved, scheduled and run once, with no
// placeholder for the operator to fill in -- a name distinct from the
// SFTP script's mv-backup so both can coexist, and the same nightly
// 03:00 interval BackupScheduleCommands uses.
func TestBackupPushScheduleCommandsMatchesTheHTTPSIdiom(t *testing.T) {
	body := BackupPushScript("192.0.2.10:8080", "tok", "a")
	got := BackupPushScheduleCommands(body, "a")
	const name = "mv-backup-https"
	want := ":if ([:len [/system script find name=" + name + "]] = 0) do={ /system script add name=" + name + " policy=read,write,test,sensitive source=\"" + scriptSource(body) + "\" } else={ /system script set [find name=" + name + "] policy=read,write,test,sensitive source=\"" + scriptSource(body) + "\" }\n" +
		":if ([:len [/system scheduler find name=mv-backup-https]] = 0) do={ /system scheduler add name=mv-backup-https interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event=\"/system script run mv-backup-https\" } else={ /system scheduler set [find name=mv-backup-https] interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event=\"/system script run mv-backup-https\" disabled=no }"
	got = scheduleWithoutBackgroundRun(got) // #1589: the first run moved into :execute
	if got != want {
		t.Errorf("BackupPushScheduleCommands =\n%s\nwant\n%s", got, want)
	}
	if strings.Contains(got, "paste the script") {
		t.Errorf("BackupPushScheduleCommands still asks the operator to paste a script into it: %s", got)
	}
	// The body it saves is the script itself, un-escaped by RouterOS's
	// own rules -- the same round trip TestScriptSourceRoundTrips makes,
	// checked here on the block an operator actually pastes.
	source, ok := scriptAddSource(t, got)
	if ok && unescapeRouterOS(t, source) != body {
		t.Errorf("the saved source does not un-escape back to the HTTPS backup script:\n%s", source)
	}
	// The name check is on what is being added, not on the body: the
	// saved source legitimately contains `/system backup save
	// name=mv-backup`, which is a file stem on the router and not the
	// script object this could collide with.
	if strings.Contains(got, "add name=mv-backup ") || strings.Contains(got, "add name=mv-backup\"") {
		t.Errorf("BackupPushScheduleCommands collided with the SFTP script's mv-backup name: %s", got)
	}
}

// TestBackupPushScriptEscapesQuotedHost covers #1095 for the HTTPS
// variant's own quoted spot: address sits inside /tool fetch's url="...",
// same as PushBlock's ingest push, so a hostile host must come out
// escaped rather than closing that string early.
func TestBackupPushScriptEscapesQuotedHost(t *testing.T) {
	benign := BackupPushScript("192.0.2.10:8080", "tok", "a")
	tricky := BackupPushScript(`evil.example"; /system reset\`, "tok", "a")
	if !strings.Contains(tricky, `evil.example\"; /system reset\\`) {
		t.Errorf("BackupPushScript did not escape the host:\n%s", tricky)
	}
	if got, want := unescapedQuoteCount(tricky), unescapedQuoteCount(benign); got != want {
		t.Errorf("BackupPushScript unescaped quote count = %d, want %d (same structure as a benign host):\n%s", got, want, tricky)
	}
}

// TestBackupPushScriptEscapesQuotedToken is TestBackupPushScriptEscapesQuotedHost's
// twin for the token: unlike PushBlock's bare Bearer header (which
// relies on the handler's own Token validation), this function quotes
// token itself -- the "validated and quoted, never interpolated
// raw" rule -- so a hostile token cannot break out of the
// http-header-field string either.
func TestBackupPushScriptEscapesQuotedToken(t *testing.T) {
	benign := BackupPushScript("192.0.2.10:8080", "tok-123", "a")
	tricky := BackupPushScript("192.0.2.10:8080", `tok"; /system reset\`, "a")
	if !strings.Contains(tricky, `Bearer tok\"; /system reset\\`) {
		t.Errorf("BackupPushScript did not escape the token:\n%s", tricky)
	}
	if got, want := unescapedQuoteCount(tricky), unescapedQuoteCount(benign); got != want {
		t.Errorf("BackupPushScript unescaped quote count = %d, want %d (same structure as a benign token):\n%s", got, want, tricky)
	}
}

// unescapedQuoteCount counts the '"' runes in s that are not part of a
// \" escape sequence -- the quotes that actually matter to the RouterOS
// parser reading the surrounding block, as opposed to ones a builder has
// escaped out of the way. Used below to check that a builder quoting a
// value never changes how many structurally-significant quotes its
// output carries, regardless of what the value itself contains.
func unescapedQuoteCount(s string) int {
	s = strings.ReplaceAll(s, `\\`, "")
	s = strings.ReplaceAll(s, `\"`, "")
	return strings.Count(s, `"`)
}

// TestCaTrustCommandsEscapesQuotedAddress covers #1095: address lands
// inside CaTrustCommands' only quoted string (the fetch url=), so a
// value carrying '"' or '\' must come out escaped rather than closing
// that string early.
func TestCaTrustCommandsEscapesQuotedAddress(t *testing.T) {
	benign := CaTrustCommands("192.0.2.10:8080", "a")
	tricky := CaTrustCommands(`evil.example"; /system reset\`, "a")
	if !strings.Contains(tricky, `evil.example\"; /system reset\\`) {
		t.Errorf("CaTrustCommands did not escape the address:\n%s", tricky)
	}
	if got, want := unescapedQuoteCount(tricky), unescapedQuoteCount(benign); got != want {
		t.Errorf("CaTrustCommands unescaped quote count = %d, want %d (same structure as a benign address):\n%s", got, want, tricky)
	}
}

// TestPushBlockEscapesQuotedAddress covers #1095's other quoted-address
// spot: the /tool fetch url= in the ingest push block.
func TestPushBlockEscapesQuotedAddress(t *testing.T) {
	benign := PushBlock("192.0.2.10:8080", "tok", "arp", "a")
	tricky := PushBlock(`evil.example"; /system reset\`, "tok", "arp", "a")
	if !strings.Contains(tricky, `evil.example\"; /system reset\\`) {
		t.Errorf("PushBlock did not escape the address:\n%s", tricky)
	}
	if got, want := unescapedQuoteCount(tricky), unescapedQuoteCount(benign); got != want {
		t.Errorf("PushBlock unescaped quote count = %d, want %d (same structure as a benign address):\n%s", got, want, tricky)
	}
}

// TestBackupScriptEscapesQuotedToken proves the real security property,
// not merely that the outer source="..." wrapper carries some escaped
// bytes -- a shallow "contains" check on that alone cannot tell this
// function's own quote() apart from the outer wrap doing all the work
// by accident, which is exactly the bug this test used to miss (v0.6.0
// audit, Security stage): it un-wraps the outer layer first, the same
// way RouterOS does when it saves the script, then reads the inner
// password="..." value the same way RouterOS does a second time when
// the saved script actually *runs*, and checks that value is the raw
// token again, byte for byte -- proving the inner quoting survives
// being nested inside the outer one rather than merely coexisting with
// it.
func TestBackupScriptEscapesQuotedToken(t *testing.T) {
	token := "tok\"$evil\\; /system reset"
	got := BackupScript("10.0.40.5", "47022", "rb5009", token, "a")
	source, ok := scriptAddSource(t, got)
	if !ok {
		return
	}
	body := unescapeRouterOS(t, source)
	// BackupScript writes password="..." twice, once per SFTP upload
	// line -- both must round-trip, not just whichever one a naive
	// first-match search happens to find.
	rest := body
	for i := 0; i < 2; i++ {
		value := extractEscapedValue(t, rest, `password="`)
		if got := unescapeRouterOS(t, value); got != token {
			t.Errorf("BackupScript's password=\"...\" #%d did not round-trip through the saved script: got %q, want %q\nbody:\n%s", i+1, got, token, body)
		}
		rest = rest[strings.Index(rest, `password="`)+len(`password="`)+len(value)+1:]
	}
}

// TestBackupScriptNormalTokenIsUnchangedByTheFix pins BackupScript's
// output for a token drawn from the charset validSetupToken actually
// allows through in production (letters, digits, '-', '_' -- what
// internal/auth's hex tokens look like) -- captured from the code
// before quote() was added to token. Defence-in-depth quoting a value
// that carries none of the characters quote() touches is a no-op, and
// this is the test that would catch it being anything else.
func TestBackupScriptNormalTokenIsUnchangedByTheFix(t *testing.T) {
	got := BackupScript("10.0.40.5", "47022", "rb5009", "tok-123_ABC", "a")
	want := ":if ([:len [/system script find name=mv-backup]] = 0) do={ /system script add name=mv-backup policy=read,write,test,sensitive source=\"\\n  /system backup save name=mv-backup dont-encrypt=yes\\n  /export hide-sensitive file=mv-export\\n  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"tok-123_ABC\\\" src-path=mv-backup.backup dst-path=rb5009.backup\\n  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"tok-123_ABC\\\" src-path=mv-export.rsc dst-path=rb5009.rsc\\n  /file remove mv-backup.backup\\n  /file remove mv-export.rsc\\n\" } else={ /system script set [find name=mv-backup] policy=read,write,test,sensitive source=\"\\n  /system backup save name=mv-backup dont-encrypt=yes\\n  /export hide-sensitive file=mv-export\\n  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"tok-123_ABC\\\" src-path=mv-backup.backup dst-path=rb5009.backup\\n  /tool fetch mode=sftp upload=yes address=10.0.40.5 port=47022 user=rb5009 password=\\\"tok-123_ABC\\\" src-path=mv-export.rsc dst-path=rb5009.rsc\\n  /file remove mv-backup.backup\\n  /file remove mv-export.rsc\\n\" }"
	if got != want {
		t.Errorf("BackupScript with a normal token changed:\ngot  %q\nwant %q", got, want)
	}
}

// TestPushBlockEscapesQuotedAndDollarToken is BackupScript's twin for
// the ingest push block's Bearer header: the token has to survive being
// read out of the saved mv-push script's inner Authorization header the
// way RouterOS reads it when the schedule fires, not merely appear
// escaped somewhere in the outer source="...".
func TestPushBlockEscapesQuotedAndDollarToken(t *testing.T) {
	token := "tok\"$evil\\; /system reset"
	body := PushScript("192.0.2.10:8080", token, []string{"arp"}, "a")
	got := ScheduleCommands(body, "a")
	source, ok := scriptAddSource(t, got)
	if !ok {
		return
	}
	inner := unescapeRouterOS(t, source)
	value := extractEscapedValue(t, inner, "Bearer ")
	if got := unescapeRouterOS(t, value); got != token {
		t.Errorf("PushBlock's Bearer header did not round-trip through the saved script: got %q, want %q\nbody:\n%s", got, token, inner)
	}
}

// TestPushBlockNormalTokenIsUnchangedByTheFix is
// TestBackupScriptNormalTokenIsUnchangedByTheFix's twin for PushBlock:
// captured from the code before quote() was added to token, to pin that
// a normal token's rendered output is byte-for-byte identical.
func TestPushBlockNormalTokenIsUnchangedByTheFix(t *testing.T) {
	got := PushBlock("192.0.2.10:8080", "tok-123_ABC", "arp", "a")
	want := ":local arpRecs [:toarray \"\"]\n:foreach i,v in=[/ip/arp print as-value] do={\n  :local rec {\"address\"=($v->\"address\"); \"mac\"=($v->\"mac-address\")}\n  :set arpRecs ($arpRecs, {$rec})\n}\n:local arpPayload [:serialize to=json value={\"kind\"=\"arp\"; \"page\"=1; \"pages\"=1; \"routerosVersion\"=[/system/resource get version]; \"wizardVersion\"=8; \"records\"=$arpRecs}]\n/tool fetch url=\"https://192.0.2.10:8080/api/ingest/routeros\" http-method=post http-data=$arpPayload http-header-field=(\"Content-Type: application/json,Authorization: Bearer tok-123_ABC\") check-certificate=yes output=none"
	if got != want {
		t.Errorf("PushBlock with a normal token changed:\ngot  %q\nwant %q", got, want)
	}
}

// TestLoggingPushBlockEscapesQuotedAndDollarToken is
// TestPushBlockEscapesQuotedAndDollarToken's twin for the #1241 setup
// report block, which carries its own Bearer header and its own %s
// fmt.Sprintf call rather than sharing PushBlock's.
func TestLoggingPushBlockEscapesQuotedAndDollarToken(t *testing.T) {
	token := "tok\"$evil\\; /system reset"
	// loggingPushBlock always rides along in PushScript (see PushScript),
	// so asking for no tables at all still carries it.
	body := PushScript("192.0.2.10:8080", token, nil, "a")
	got := ScheduleCommands(body, "a")
	source, ok := scriptAddSource(t, got)
	if !ok {
		return
	}
	inner := unescapeRouterOS(t, source)
	value := extractEscapedValue(t, inner, "Bearer ")
	if got := unescapeRouterOS(t, value); got != token {
		t.Errorf("loggingPushBlock's Bearer header did not round-trip through the saved script: got %q, want %q\nbody:\n%s", got, token, inner)
	}
}

// TestLoggingPushBlockNormalTokenIsUnchangedByTheFix is
// TestPushBlockNormalTokenIsUnchangedByTheFix's twin for
// loggingPushBlock: captured before quote() was added to token.
func TestLoggingPushBlockNormalTokenIsUnchangedByTheFix(t *testing.T) {
	got := loggingPushBlock("192.0.2.10:8080", "tok-123_ABC", "a")
	want := ":local matchNames \"\"\n:local logRecs [:toarray \"\"]\n:foreach i,v in=[/system/logging/action print as-value] do={\n  :if (($v->\"target\") = \"remote\" and ($v->\"remote\") = \"192.0.2.10\") do={\n    :local rec {\"type\"=\"action\"; \"name\"=($v->\"name\"); \"target\"=($v->\"target\"); \"remote\"=($v->\"remote\"); \"remotePort\"=($v->\"remote-port\"); \"remoteProtocol\"=($v->\"remote-protocol\"); \"remoteLogFormat\"=($v->\"remote-log-format\"); \"checkCertificate\"=($v->\"check-certificate\"); \"srcAddress\"=($v->\"src-address\")}\n    :set logRecs ($logRecs, {$rec})\n    :set matchNames ($matchNames . \",\" . ($v->\"name\") . \",\")\n  }\n}\n:foreach i,v in=[/system/logging print as-value] do={\n  :if ($matchNames ~ (\",\".($v->\"action\").\",\")) do={\n    :local rec {\"type\"=\"rule\"; \"topics\"=($v->\"topics\"); \"action\"=($v->\"action\"); \"disabled\"=($v->\"disabled\")}\n    :set logRecs ($logRecs, {$rec})\n  }\n}\n:local logPayload [:serialize to=json value={\"kind\"=\"logging\"; \"page\"=1; \"pages\"=1; \"routerosVersion\"=[/system/resource get version]; \"wizardVersion\"=8; \"records\"=$logRecs}]\n/tool fetch url=\"https://192.0.2.10:8080/api/ingest/routeros\" http-method=post http-data=$logPayload http-header-field=(\"Content-Type: application/json,Authorization: Bearer tok-123_ABC\") check-certificate=yes output=none"
	if got != want {
		t.Errorf("loggingPushBlock with a normal token changed:\ngot  %q\nwant %q", got, want)
	}
}

// #1241: the setup report block. It is not a table of router data but
// what the wizard left on the router -- the mikroview logging action and
// the rules feeding it, and nothing else from /system logging.
func TestPushBlockSendsTheMikroviewLoggingSetup(t *testing.T) {
	block := PushBlock("h", "t", "logging", "a")
	for _, want := range []string{
		`/system/logging/action print as-value`,
		`:if (($v->"target") = "remote" and ($v->"remote") = "h")`,
		`"type"="action"`,
		`"remotePort"=($v->"remote-port")`,
		`"remoteProtocol"=($v->"remote-protocol")`,
		`"remoteLogFormat"=($v->"remote-log-format")`,
		`"checkCertificate"=($v->"check-certificate")`,
		`"srcAddress"=($v->"src-address")`,
		`/system/logging print as-value`,
		`:if ($matchNames ~ (",".($v->"action").","))`,
		`"type"="rule"`,
		`"topics"=($v->"topics")`,
		`"disabled"=($v->"disabled")`,
		`"kind"="logging"`,
		// The wrapping that makes it a list of records rather than one
		// merged map -- silently wrong without it.
		`{$rec}`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(logging) missing %q:\n%s", want, block)
		}
	}
	// Nothing else from the router's logging config: the block reads the
	// two menus it needs and no others.
	for _, unwanted := range []string{"/system/logging/action add", "/log print"} {
		if strings.Contains(block, unwanted) {
			t.Errorf("pushBlock(logging) reaches further than the mikroview setup (%q):\n%s", unwanted, block)
		}
	}
}

// The logging block rides along with every push script, asked for or
// not: a script that could be rendered without it is a script mikroview
// cannot tell is out of date.
func TestPushScriptAlwaysCarriesTheLoggingBlock(t *testing.T) {
	unasked := PushScript("h", "t", []string{"filter-rule"}, "a")
	if n := strings.Count(unasked, `"kind"="logging"`); n != 1 {
		t.Errorf("pushScript carried the logging block %d times without being asked, want 1:\n%s", n, unasked)
	}
	asked := PushScript("h", "t", []string{"filter-rule", "logging"}, "a")
	if n := strings.Count(asked, `"kind"="logging"`); n != 1 {
		t.Errorf("pushScript carried the logging block %d times when asked for it, want 1:\n%s", n, asked)
	}
}

// Every block carries the wizard stamp beside the RouterOS version, so
// whichever block a router manages to send says which script sent it.
func TestPushScriptStampsEveryBlockWithTheWizardVersion(t *testing.T) {
	script := PushScript("h", "t", []string{"filter-rule", "arp"}, "a")
	stamp := fmt.Sprintf(`"wizardVersion"=%d`, WizardVersion)
	if n := strings.Count(script, stamp); n != 3 {
		t.Errorf("pushScript carried %q %d times, want 3 (two tables plus the logging block):\n%s", stamp, n, script)
	}
	// #1360's two kinds are blocks like any other: each stamps the
	// version, so a router whose script carries them says which wizard
	// wrote it from whichever page arrives.
	blocklist := PushScript("h", "t", []string{"address-list", "raw-rule", "address-list-count"}, "a")
	if n := strings.Count(blocklist, stamp); n != 4 {
		t.Errorf("pushScript with the blocklist kinds carried %q %d times, want 4:\n%s", stamp, n, blocklist)
	}
	if !strings.Contains(script, `"routerosVersion"=[/system/resource get version]; "wizardVersion"=`) {
		t.Errorf("the wizard stamp is not on the envelope beside routerosVersion:\n%s", script)
	}
}

// WizardLogging is what the comparer holds up a router's report against,
// so it must be the same values SyslogCommands actually pastes -- the
// one place these two could drift apart is the one place it would be
// invisible.
func TestWizardLoggingMatchesWhatSyslogCommandsPastes(t *testing.T) {
	want := WizardLogging("192.0.2.10:8443", "6514", "a")
	cmd := SyslogCommands("192.0.2.10:8443", "6514", "a", "")
	if want.Remote != "192.0.2.10" || want.RemotePort != "6514" {
		t.Fatalf("WizardLogging = %+v, want the host and port split out", want)
	}
	for _, fragment := range []string{
		"remote=" + want.Remote,
		"remote-port=" + want.RemotePort,
		"remote-log-format=" + want.RemoteLogFormat,
		"topics=" + strings.Join(want.Topics, ","),
	} {
		if !strings.Contains(cmd, fragment) {
			t.Errorf("syslogCommands does not paste %q:\n%s", fragment, cmd)
		}
	}
}

// docs/routeros-setup.md offers a hand-paste alternative beside every
// block the wizard prints, and promises throughout that re-pasting is
// safe. scriptAdd and schedulerAdd keep that promise for the generated
// blocks; nothing kept it for the ones written out by hand in the doc,
// and two of them -- mv-push in step 4e and mv-backup-https in step
// 7c-ii -- were still bare `add` after the guards landed everywhere
// else, including on their own scheduler lines directly beneath them.
// RouterOS does not deduplicate, so an operator who set one up by hand
// and re-pasted it got a second script of the same name and no way to
// tell which one the scheduler ran.
//
// Reading the doc rather than the generator is the point: the generator
// was already right both times.
func TestSetupDocAddsAreAllGuarded(t *testing.T) {
	// Every markdown file under docs/, walked rather than globbed --
	// docs/decisions/ and the rest are directories a glob steps over.
	// Scoping the first version of this test to routeros-setup.md alone
	// is what let the drop list's own block in configuration.md stay
	// bare: the same mistake the test exists to catch, made by the
	// test. Both times the scope was narrower than the claim above it.
	var docs []string
	root := filepath.Join("..", "..")
	err := filepath.WalkDir(filepath.Join(root, "docs"), func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		// docs/decisions holds dated records of what was decided and, in
		// the spike notes, what was actually typed at a router during a
		// verification run. Guarding those would falsify the record
		// rather than protect anyone: nobody is told to paste them.
		if d.IsDir() && d.Name() == "decisions" {
			return fs.SkipDir
		}
		if !d.IsDir() && strings.HasSuffix(path, ".md") {
			docs = append(docs, path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walking docs: %v", err)
	}
	for _, name := range []string{"README.md", "SECURITY.md"} {
		docs = append(docs, filepath.Join(root, name))
	}
	if len(docs) < 10 {
		t.Fatalf("found %d docs to check, expected the whole docs/ tree", len(docs))
	}

	// The adds MikroView itself generates and hands the operator to
	// paste. Each has to survive being pasted again, since RouterOS
	// does not deduplicate any of them.
	//
	// `/ip firewall filter add` is not here, and the reason is narrower
	// than it first looks. routeros-setup.md's blank-firewall section
	// prints several as an illustrative example of the operator's own
	// ruleset, saying in as many words that they are "not something to
	// paste in blind" -- guarding those would be wrong, since two
	// filter rules with different match conditions are two rules rather
	// than a duplicate. But MikroView does generate one elsewhere:
	// frontend/src/lib/compose.ts's composeCommand, copied straight out
	// of the reach composer in Topography and City. That one is not
	// printed into any doc, so this test would not have caught it
	// either way -- see the issue filed against it.
	adds := []string{
		"/system script add",
		"/system scheduler add",
		"/ip firewall raw add",
		"/system logging add",
	}

	for _, path := range docs {
		doc, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("reading %s: %v", path, err)
		}
		for i, line := range strings.Split(string(doc), "\n") {
			trimmed := strings.TrimSpace(line)
			for _, add := range adds {
				// Only a line that *is* the command. Prose naming one
				// inline ("the script is one `/system script add`
				// whose source ...") and a command quoted inside a
				// sample log line are describing it, not asking anyone
				// to paste it -- and a guarded block leads with its
				// `:if ([:len [...`, so it is skipped here too rather
				// than needing an exemption of its own.
				if !strings.HasPrefix(trimmed, add) {
					continue
				}
				shown, relErr := filepath.Rel(root, path)
				if relErr != nil {
					shown = path
				}
				t.Errorf("%s:%d has a bare %q; wrap it in the find guard SchedulerAdd/scriptAdd use, so a re-paste updates the entry instead of adding a second one:\n%s", shown, i+1, add, trimmed)
			}
		}
	}
}

// TestSchedulerAddReEnablesAnExistingEntry covers the v0.6.0 fix-batch
// audit's Security stage. #1266's guard converges an existing scheduler
// entry by setting it, but RouterOS's `set` changes only the properties
// named, and `disabled` was not one of them -- so an entry an operator
// had turned off stayed off through a re-paste that reported success.
// A script has no `disabled` property, so this is the scheduler's alone:
// scriptAdd must not grow one.
func TestSchedulerAddReEnablesAnExistingEntry(t *testing.T) {
	cmd := SchedulerAdd("mv-push", `interval=1m on-event="mv-push"`)

	_, elseBranch, found := strings.Cut(cmd, "} else={")
	if !found {
		t.Fatalf("SchedulerAdd has no else branch: %s", cmd)
	}
	if !strings.Contains(elseBranch, "disabled=no") {
		t.Errorf("SchedulerAdd's else branch leaves a disabled entry disabled, so a re-paste reports success and the schedule never runs:\n%s", elseBranch)
	}
}

// ---- #1589: the whole paste is one { ... } block (#1591, #1593) ----

// bracesBalance reports whether { and } balance outside quoted strings,
// honouring RouterOS's backslash escapes inside quotes. An unbalanced block
// leaves the console at a continuation prompt and runs nothing.
func bracesBalance(s string) bool {
	depth, inQuote := 0, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case inQuote && c == '\\':
			i++
		case c == '"':
			inQuote = !inQuote
		case inQuote:
		case c == '{':
			depth++
		case c == '}':
			depth--
			if depth < 0 {
				return false
			}
		}
	}
	return depth == 0 && !inQuote
}

// splitExecute returns s with the first :execute statement cut out, and the
// statement itself (up to the newline that ends it, outside quotes and braces).
func splitExecute(s string) (rest, stmt string) {
	i := strings.Index(s, ":execute")
	if i < 0 {
		return s, ""
	}
	depth, inQuote, j := 0, false, i
	for ; j < len(s); j++ {
		c := s[j]
		if inQuote {
			switch c {
			case '\\':
				j++
			case '"':
				inQuote = false
			}
			continue
		}
		switch c {
		case '"':
			inQuote = true
		case '{':
			depth++
		case '}':
			depth--
		}
		if c == '\n' && depth <= 0 {
			break
		}
	}
	if j > len(s) {
		j = len(s)
	}
	return s[:i] + s[j:], s[i:j]
}

// scheduleWithoutBackgroundRun drops the :execute statement, so a test that
// pins the script and scheduler lines does not depend on how the first run
// is spelled (the background-run tests below pin that).
func scheduleWithoutBackgroundRun(cmd string) string {
	rest, _ := splitExecute(cmd)
	return strings.TrimRight(rest, "\n")
}

func TestCaTrustCommandsWrapsTheFetchInADo(t *testing.T) {
	cmd := CaTrustCommands("192.0.2.10:8080", "a")
	re := regexp.MustCompile(`(?s):do\s*\{[^\n]*?/tool fetch url="https://192\.0\.2\.10:8080/ca\.crt".*?\}\s*on-error=\{\s*:error\s+"([^"]+)"\s*\}`)
	m := re.FindStringSubmatch(cmd)
	if m == nil {
		t.Fatalf("the fetch is not inside :do { ... } on-error={ :error \"...\" }:\n%s", cmd)
	}
	if !strings.Contains(strings.ToLower(m[1]), "certificate") {
		t.Errorf("the on-error message %q does not mention the certificate", m[1])
	}
	fetch := strings.Index(cmd, "/tool fetch")
	imp := strings.Index(cmd, "/certificate import file-name=mikroview-ca.crt")
	if imp < 0 || imp < fetch {
		t.Errorf("the certificate import must still follow the fetch:\n%s", cmd)
	}
}

func TestSyslogCommandsForwardsTheEnrolLineWithAToken(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "abcdefghijklmnopqrst")
	lines := strings.Split(cmd, "\n")
	if len(lines) != 4 {
		t.Fatalf("want action, firewall rule, enrol rule, enrol line (4 lines), got %d:\n%s", len(lines), cmd)
	}
	topicsScript := regexp.MustCompile(`topics=(?:[a-z!,-]*,)?script(?:[ ,]|$)`)
	rule := lines[2]
	if !topicsScript.MatchString(rule) || !strings.Contains(rule, "action=mikroview") || !strings.Contains(rule, "/system logging add") {
		t.Errorf("line 3 is not a logging rule with topics including script, action=mikroview: %s", rule)
	}
	if !strings.HasPrefix(lines[3], `/log info "mikroview-enrol `) {
		t.Errorf("the enrol line is not last: %q", lines[3])
	}
	// Guarded: its own find, before its add, and one the firewall rule
	// (also action=mikroview) cannot satisfy -- else pasting a fresh router
	// would never add it.
	guard := regexp.MustCompile(`\[:len \[/system logging find [^\]]*mikroview-enrol[^\]]*\]\] = 0`)
	if !guard.MatchString(rule) {
		t.Errorf("the enrol rule is not guarded by a find that names the enrol marker: %s", rule)
	}
	if strings.Index(rule, "find") > strings.Index(rule, "add") {
		t.Errorf("the enrol rule's find must come before its add: %s", rule)
	}
	if !strings.Contains(lines[1], "topics=firewall,info") {
		t.Errorf("line 2 is no longer the firewall rule: %s", lines[1])
	}
}

// The enrol-line rule forwards the marker and nothing else (#1589 review):
// topics=script alone sends every script line the router logs to
// mikroview. regex= on /system logging, the guard's find on it, and the
// anchored match were tried on CHR 7.18 (MinimumVersion) and 7.23.3: only
// "mikroview-enrol ..." lines left the router, and a second paste added
// no second rule.
func TestSyslogCommandsEnrolRuleForwardsOnlyTheMarker(t *testing.T) {
	lines := strings.Split(SyslogCommands("192.0.2.10:8080", ":6514", "a", "abcdefghijklmnopqrst"), "\n")
	want := `:if ([:len [/system logging find where action=mikroview and regex~"mikroview-enrol"]] = 0) do={ /system logging add topics=script regex="^mikroview-enrol " action=mikroview }`
	if len(lines) < 3 || lines[2] != want {
		t.Errorf("the enrol-line rule is not the regex-narrowed one:\n got: %v\nwant: %s", lines, want)
	}
}

func TestSyslogCommandsHasNoEnrolRuleWithNoToken(t *testing.T) {
	cmd := SyslogCommands("192.0.2.10:8080", ":6514", "a", "")
	if strings.Contains(cmd, "script") || len(strings.Split(cmd, "\n")) != 2 {
		t.Errorf("with no token the block must stay action + firewall rule only:\n%s", cmd)
	}
}

func TestUndoSyslogCommandsRemovesTheEnrolRule(t *testing.T) {
	// Passes today: the undo removes every rule by action, which covers it.
	// Pinned so narrowing the undo to topics cannot leave the new rule behind.
	undo := UndoSyslogCommands("a")
	if !strings.Contains(undo, "/system logging remove [find action=mikroview]") {
		t.Errorf("the undo must remove every rule sending to mikroview, the enrol rule included:\n%s", undo)
	}
}

func TestSchedulesStartTheFirstRunInTheBackground(t *testing.T) {
	for _, tc := range []struct{ name, script, cmd string }{
		{"mv-push", "mv-push", ScheduleCommands(PushScript("192.0.2.10:8080", "tok", []string{"filter-rule"}, "a"), "a")},
		{"mv-backup", "mv-backup", BackupScheduleCommands("a")},
		{"mv-backup-https", "mv-backup-https", BackupPushScheduleCommands(BackupPushScript("192.0.2.10:8080", "tok", "a"), "a")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rest, stmt := splitExecute(tc.cmd)
			if stmt == "" {
				t.Fatalf("no :execute starts the first run:\n%s", tc.cmd)
			}
			run := regexp.MustCompile(`/system script run ` + regexp.QuoteMeta(tc.script) + `\b`)
			for _, l := range strings.Split(rest, "\n") {
				if run.MatchString(l) && !strings.Contains(l, "/system scheduler") {
					t.Errorf("a line still runs %s in the foreground: %s", tc.script, l)
				}
			}
			if !run.MatchString(stmt) {
				t.Errorf(":execute does not run %s: %s", tc.script, stmt)
			}
			if !strings.Contains(stmt, ":do") || !strings.Contains(stmt, "on-error") {
				t.Errorf("the background run does not retry on failure (:do ... on-error): %s", stmt)
			}
			// The loop stops at the first success: a try that runs sets the
			// flag, and every later try is skipped on it. The flag's $ is
			// escaped (\$done): :execute's script string would otherwise
			// expand it in the console, before the job ever runs.
			if !strings.Contains(stmt, `/system script run `+tc.script+`; :set done true }`) {
				t.Errorf("a successful try does not set done straight after the run: %s", stmt)
			}
			if !strings.Contains(stmt, `:if (!\$done) do=`) {
				t.Errorf("a later try is not skipped once done (escaped \\$done): %s", stmt)
			}
			count := regexp.MustCompile(`\bto=(\d+)`).FindStringSubmatch(stmt)
			delay := regexp.MustCompile(`:delay (\d+)(ms|s|m)?\b`).FindStringSubmatch(stmt)
			if count == nil || delay == nil {
				t.Fatalf("cannot read a loop count (:for ... to=N) and a :delay from: %s", stmt)
			}
			n, _ := strconv.Atoi(count[1])
			d, _ := strconv.Atoi(delay[1])
			secs := float64(d)
			switch delay[2] {
			case "m":
				secs *= 60
			case "ms":
				secs /= 1000
			}
			total := float64(n) * secs
			if total < 150 || total > 240 {
				t.Errorf("the retry is bounded to %.0fs; want about 3 minutes (150s to 240s): %s", total, stmt)
			}
		})
	}
}

func TestSchedulerLinesKeepTheirIntervalAndOnEvent(t *testing.T) {
	push := ScheduleCommands(":local x 1", "a")
	if !strings.Contains(push, `interval=20m policy=read,test on-event="/system script run mv-push"`) {
		t.Errorf("mv-push scheduler changed:\n%s", push)
	}
	bk := BackupScheduleCommands("a")
	if !strings.Contains(bk, `interval=1d start-time=03:00:00`) || !strings.Contains(bk, `on-event="/system script run mv-backup"`) {
		t.Errorf("mv-backup scheduler changed:\n%s", bk)
	}
	bh := BackupPushScheduleCommands(":local x 1", "a")
	if !strings.Contains(bh, `interval=1d start-time=03:00:00`) || !strings.Contains(bh, `on-event="/system script run mv-backup-https"`) {
		t.Errorf("mv-backup-https scheduler changed:\n%s", bh)
	}
}

func TestEveryBlockHasBalancedBraces(t *testing.T) {
	for name, cmd := range map[string]string{
		"CaTrust":            CaTrustCommands("192.0.2.10:8080", "a"),
		"Syslog":             SyslogCommands("192.0.2.10:8080", ":6514", "a", "abcdefghijklmnopqrst"),
		"SyslogNoToken":      SyslogCommands("192.0.2.10:8080", ":6514", "a", ""),
		"Schedule":           ScheduleCommands(PushScript("192.0.2.10:8080", "tok", []string{"filter-rule", "arp"}, "a"), "a"),
		"BackupSchedule":     BackupScheduleCommands("a"),
		"BackupPushSchedule": BackupPushScheduleCommands(BackupPushScript("192.0.2.10:8080", "tok", "a"), "a"),
	} {
		if !bracesBalance(cmd) {
			t.Errorf("%s: { and } do not balance outside quotes:\n%s", name, cmd)
		}
	}
}

// #1548: the pushed /interface/list/member table, so the server can tell
// which interfaces an in-interface-list rule covers.
func TestPushBlockRenamesInterfaceListMemberFields(t *testing.T) {
	block := PushBlock("h", "t", "interface-list-member", "a")
	for _, want := range []string{
		"/interface/list/member print as-value",
		`"list"=($v->"list")`,
		`"interface"=($v->"interface")`,
		`{$rec}`,
	} {
		if !strings.Contains(block, want) {
			t.Errorf("pushBlock(interface-list-member) missing %q:\n%s", want, block)
		}
	}
}

// #1548: a push script built for the interface-list-member kind carries its block.
func TestPushScriptPushesInterfaceListMembers(t *testing.T) {
	script := PushScript("192.0.2.10:8080", "tok-123", []string{"interface-list-member"}, "a")
	for _, want := range []string{"/interface/list/member print as-value", `"kind"="interface-list-member"`} {
		if !strings.Contains(script, want) {
			t.Errorf("PushScript(interface-list-member) missing %q:\n%s", want, script)
		}
	}
}

// A plain action name stays bare in the two removal commands, rules first.
func TestRemoveLoggingActionCommandsLeavesAPlainNameBare(t *testing.T) {
	for _, name := range []string{"old-syslog", "a", "My_action-2"} {
		want := []string{
			"/system logging remove [find action=" + name + "]",
			"/system logging action remove [find name=" + name + "]",
		}
		got := RemoveLoggingActionCommands(name)
		if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
			t.Errorf("RemoveLoggingActionCommands(%q) = %q, want %q", name, got, want)
		}
	}
}

// A name with spaces or symbols is quoted as one RouterOS string, and stays
// inside the quotes as exactly two commands.
func TestRemoveLoggingActionCommandsQuotesANameWithSpacesOrSymbols(t *testing.T) {
	for _, tc := range []struct{ name, quoted string }{
		{"my syslog", `"my syslog"`},
		{`a"b$c\d`, `"a\"b\$c\\d"`},
		{"1st-action", `"1st-action"`},
		{"x]; /user add name=evil group=full; :put [find name=x", ""},
	} {
		quoted := tc.quoted
		if quoted == "" {
			quoted = QuoteScriptString(tc.name)
		}
		want := []string{
			"/system logging remove [find action=" + quoted + "]",
			"/system logging action remove [find name=" + quoted + "]",
		}
		got := RemoveLoggingActionCommands(tc.name)
		if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
			t.Errorf("RemoveLoggingActionCommands(%q) =\n%q\nwant\n%q", tc.name, got, want)
		}
		for _, c := range got {
			if strings.Contains(c, "\n") {
				t.Errorf("a command spans lines for %q: %q", tc.name, c)
			}
		}
	}
}

// The undo for the mikroview action itself does not change.
func TestUndoSyslogCommandsIsUnchanged(t *testing.T) {
	want := "/system logging remove [find action=mikroview]\n/system logging action remove [find name=mikroview]"
	if got := UndoSyslogCommands("a"); got != want {
		t.Errorf("UndoSyslogCommands = %q, want %q", got, want)
	}
}
