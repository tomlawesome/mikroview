// SPDX-License-Identifier: AGPL-3.0-only

// #1633: a setting is secret when the part of its name after the last dot is
// on the secret list, Parse's refusal follows the same rule, and cleaning is
// repeatable. Every secret value here is an obvious placeholder.
package export

import (
	"errors"
	"strings"
	"testing"
)

const fake1633 = "not-a-real-passphrase"

// body1633 drops the marker comment Redact adds on line 1.
func body1633(out string) string {
	if i := strings.Index(out, "\n"); i >= 0 && strings.HasPrefix(out, "# mikroview:") {
		return out[i+1:]
	}
	return out
}

// A prefixed secret name is cleaned exactly as its last part alone is.
func TestRedactPrefixedSecretIsCleaned1633(t *testing.T) {
	names := []string{
		"security.passphrase", "security.key", "a.b.password",
		"security.private-key", "x.wpa2-pre-shared-key", "snmp.community",
	}
	for _, name := range names {
		for _, val := range []string{`"` + fake1633 + `"`, fake1633} {
			in := "/interface wireless security-profiles\nadd name=p " + name + "=" + val + " mode=dynamic-keys\n"
			out, red := Redact(in)
			if red.Count != 1 {
				t.Errorf("%s=%s: Count = %d, want 1", name, val, red.Count)
			}
			if strings.Contains(out, fake1633) {
				t.Errorf("%s=%s: the value survived: %q", name, val, out)
			}
			want := "add name=p " + name + "=" + RemovedValue + " mode=dynamic-keys"
			if !strings.Contains(out, want) {
				t.Errorf("%s=%s: out = %q, want a line %q", name, val, out, want)
			}
		}
	}
}

// A prefixed secret is counted and located like an unprefixed one.
func TestRedactPrefixedSecretMatchesUnprefixedCounting1633(t *testing.T) {
	mk := func(a, b string) string {
		return strings.Join([]string{
			"/interface wireless security-profiles",
			"add name=p1 " + a + "=\"" + fake1633 + "\"",
			"add name=p2 comment=plain",
			"add name=p3 " + b + "=" + fake1633,
		}, "\n") + "\n"
	}
	plainOut, plainRed := Redact(mk("passphrase", "key"))
	prefOut, prefRed := Redact(mk("security.passphrase", "security.key"))
	if plainRed.Count != 2 || prefRed.Count != plainRed.Count {
		t.Fatalf("Count = %d (prefixed), %d (plain), want 2 both", prefRed.Count, plainRed.Count)
	}
	if len(prefRed.Lines) != 2 || prefRed.Lines[0] != plainRed.Lines[0] || prefRed.Lines[1] != plainRed.Lines[1] {
		t.Errorf("Lines = %v (prefixed), %v (plain), want equal", prefRed.Lines, plainRed.Lines)
	}
	if prefOut != strings.NewReplacer("passphrase=", "security.passphrase=", "key=", "security.key=").Replace(plainOut) {
		t.Errorf("prefixed output differs from the plain one beyond the names:\n%s\n---\n%s", prefOut, plainOut)
	}
}

// A name that merely ends with or contains a secret word is not secret.
func TestRedactNonSecretNamesKeepValues1633(t *testing.T) {
	lines := []string{
		"/interface wireless security-profiles",
		"add name=a hotkey=1",
		"add name=b monkey=x",
		"add name=c security.keyring=x",
		"add name=d passphrase-hint=x",
		"add name=e key.size=2048",
		"add name=f secretary=x",
		"add name=g password.min-length=8",
	}
	in := strings.Join(lines, "\n") + "\n"
	out, red := Redact(in)
	if red.Count != 0 || red.Marker() != "" {
		t.Errorf("Count = %d, Marker = %q, want none", red.Count, red.Marker())
	}
	if out != in {
		t.Errorf("Redact changed a line with no secret:\n%s", out)
	}
}

// Parse refuses a real value under a prefixed secret name.
func TestParseRefusesPrefixedSecret1633(t *testing.T) {
	for _, name := range []string{"security.passphrase", "security.key", "a.b.password"} {
		for _, val := range []string{`"` + fake1633 + `"`, fake1633} {
			in := "/interface wireless security-profiles\nadd name=p " + name + "=" + val + "\n"
			_, err := Parse(in)
			var sfe *SecretFieldError
			if !errors.As(err, &sfe) {
				t.Errorf("%s=%s: Parse error = %v, want a *SecretFieldError", name, val, err)
				continue
			}
			if sfe.Line != 2 {
				t.Errorf("%s=%s: Line = %d, want 2", name, val, sfe.Line)
			}
		}
	}
}

// Parse accepts the removed marker and an empty value under a prefixed name.
func TestParseAcceptsPrefixedMarkerAndEmpty1633(t *testing.T) {
	for _, val := range []string{RemovedValue, `""`} {
		in := "/interface wireless security-profiles\nadd name=p security.passphrase=" + val + "\n"
		if _, err := Parse(in); err != nil {
			t.Errorf("security.passphrase=%s: Parse error = %v, want success", val, err)
		}
	}
}

// Parse does not refuse names that only end with or contain a secret word.
func TestParseAcceptsNonSecretNames1633(t *testing.T) {
	in := "/interface wireless security-profiles\n" +
		"add name=a hotkey=1\nadd name=b monkey=x\nadd name=c security.keyring=x\n" +
		"add name=d passphrase-hint=x\nadd name=e key.size=2048\n"
	if _, err := Parse(in); err != nil {
		t.Errorf("Parse error = %v, want success", err)
	}
}

// The cleaned copy of a prefixed secret parses, and Parse sees no secret.
func TestRedactedPrefixedSecretParses1633(t *testing.T) {
	in := "/interface wireless security-profiles\nadd name=p security.passphrase=\"" + fake1633 + "\"\n"
	out, _ := Redact(in)
	ex, err := Parse(out)
	if err != nil {
		t.Fatalf("Parse of the cleaned copy = error %v", err)
	}
	if strings.Contains(ex.Text(), fake1633) {
		t.Error("Export.Text() carries the secret")
	}
}

var repeatInputs1633 = []struct{ name, in string }{
	{"unprefixed quoted", "/ppp secret\nadd name=u password=\"" + fake1633 + "\" profile=default\n"},
	{"unprefixed unquoted", "/ppp secret\nadd name=u password=" + fake1633 + " profile=default\n"},
	{"prefixed quoted", "/interface wireless security-profiles\nadd name=p security.passphrase=\"" + fake1633 + "\"\n"},
	{"prefixed unquoted", "/interface wireless security-profiles\nadd name=p a.b.key=" + fake1633 + "\n"},
	{"mixed with empty", "/ppp secret\nadd name=u password=\"\" secret=" + fake1633 + "\nadd name=v psk=\"" + fake1633 + "\"\n"},
	{"wrapped", "/ppp secret\nadd name=u service=l2tp \\\n    password=\"" + fake1633 + "\" profile=default\n"},
	{"already marker, unprefixed", "/ppp secret\nadd name=u password=" + RemovedValue + "\n"},
	{"already marker, prefixed", "/ppp secret\nadd name=u security.passphrase=" + RemovedValue + "\n"},
	{"marker next to a secret", "/ppp secret\nadd name=u password=" + RemovedValue + " secret=\"" + fake1633 + "\"\n"},
}

// Cleaning twice gives the first result byte for byte, and the second pass
// reports nothing removed.
func TestRedactIsRepeatable1633(t *testing.T) {
	for _, tc := range repeatInputs1633 {
		once, _ := Redact(tc.in)
		twice, red := Redact(once)
		if twice != once {
			t.Errorf("%s: second pass changed the text:\nfirst:  %q\nsecond: %q", tc.name, once, twice)
		}
		if red.Count != 0 || len(red.Lines) != 0 || red.Marker() != "" {
			t.Errorf("%s: second pass reported Count = %d, Lines = %v, want nothing", tc.name, red.Count, red.Lines)
		}
	}
}

// A value that is already the removed marker is left alone: nothing counted,
// text byte for byte (no new marker comment).
func TestRedactLeavesRemovedMarkerAlone1633(t *testing.T) {
	in := "/ppp secret\nadd name=u password=" + RemovedValue + " profile=default\n" +
		"add name=v private-key=" + RemovedValue + "\n"
	out, red := Redact(in)
	if red.Count != 0 || out != in {
		t.Errorf("Count = %d, out = %q; want 0 and the text byte for byte", red.Count, out)
	}
}

// The unquoted spelling of the marker (password=<removed>) is also left alone.
// Ambiguous in the spec: the cleaner only ever writes the quoted form.
func TestRedactLeavesUnquotedRemovedMarkerAlone1633(t *testing.T) {
	in := "/ppp secret\nadd name=u password=<removed> profile=default\n"
	out, red := Redact(in)
	if red.Count != 0 || out != in {
		t.Errorf("Count = %d, out = %q; want 0 and the text byte for byte", red.Count, out)
	}
}

// An empty value stays skipped under a prefixed name too.
func TestRedactPrefixedEmptyValueSkipped1633(t *testing.T) {
	in := "/interface wireless security-profiles\nadd name=p security.passphrase=\"\" a.key=\"\"\n"
	out, red := Redact(in)
	if red.Count != 0 || out != in {
		t.Errorf("Count = %d, out = %q; want 0 and the text byte for byte", red.Count, out)
	}
}

// export1633 is a realistic multi-section export with nothing secret in it:
// continuation lines, comments, quoted values holding "=" and spaces, and
// names that only look like secrets.
var export1633 = strings.Join([]string{
	`# 2026/12/01 09:00:00 by RouterOS 7.24.1`,
	`# software id = ABCD-1234`,
	`#`,
	`/interface bridge`,
	`add name="br lan" comment="uplink=ether1 and more"`,
	`/interface wireless security-profiles`,
	`set [ find default=yes ] supplicant-identity=MikroTik hotkey=1 monkey=x \`,
	`    security.keyring=x passphrase-hint="the first = hint" key.size=2048`,
	`add authentication-types=wpa2-psk name=guest password=""`,
	`/ip address`,
	`add address=192.0.2.1/24 comment="lan, a=b c=d" interface="br lan" network=192.0.2.0`,
	`add address=198.51.100.7/24 interface=ether1 network=198.51.100.0`,
	`/ip firewall filter`,
	`add action=accept chain=input comment="allow established" connection-state=\`,
	`    established,related`,
	`add action=drop chain=forward comment="say \"hi\" \$x" src-address=203.0.113.9`,
	`/ppp secret`,
	`add name=vpn-user password="" profile=default`,
	`/snmp`,
	`set contact="ops=team a@example.invalid" enabled=yes trap-community=public`,
	`/system identity`,
	`set name=router-1`,
	``,
}, "\n")

// Cleaning leaves everything else byte for byte, and Parse still accepts it.
func TestRedactGuardsRestOfExport1633(t *testing.T) {
	out, red := Redact(export1633)
	if red.Count != 0 || red.Marker() != "" {
		t.Errorf("Count = %d, Marker = %q, want none", red.Count, red.Marker())
	}
	if out != export1633 {
		t.Error("Redact rewrote an export with nothing to remove")
	}
	if _, err := Parse(export1633); err != nil {
		t.Errorf("Parse = error %v, want success", err)
	}
}

// Only the secret's value changes; every other line and wrap stays.
func TestRedactOnlyTheSecretChanges1633(t *testing.T) {
	in := strings.Replace(export1633, "/system identity",
		"/interface wireless security-profiles\nadd name=s security.passphrase=\""+fake1633+"\" mode=dynamic-keys\n/system identity", 1)
	out, red := Redact(in)
	if red.Count != 1 {
		t.Fatalf("Count = %d, want 1", red.Count)
	}
	want := body1633(strings.Replace(in, `security.passphrase="`+fake1633+`"`, `security.passphrase=`+RemovedValue, 1))
	if got := body1633(out); got != want {
		t.Errorf("more than the secret changed:\n%s\n--- want\n%s", got, want)
	}
}
