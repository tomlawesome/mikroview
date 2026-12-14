// SPDX-License-Identifier: AGPL-3.0-only

// Audit A3-F1 (#1633): Parse refuses an export as unredacted only when it
// carries a value for a setting MikroTik documents `hide-sensitive` as
// omitting. Names listed "on purpose although the documentation is silent"
// (auth-key, identity, ...) are blanked by Redact but never refused by
// Parse: RouterOS puts them in a hide-sensitive export. Values are
// placeholders; addresses are RFC 5737.
package export

import (
	"errors"
	"strings"
	"testing"
)

const hideSensitiveHeaderA3F1 = "# 2026-01-01 00:00:00 by RouterOS 7.16\n# software id = TEST-0000\n#\n"

// The doubtful group of secretKeys in parser.go, as written there.
var doubtfulNamesA3F1 = []string{
	"auth-key", "bhaul-passphrase", "dpp-ppkey", "dpp-priv-proto-key",
	"enc-key", "file-access-token", "hkdf-secret", "identity", "mtik-key",
	"provisioning-code", "radius-password", "reconfigure-key",
	"secret-download-key", "trap-community",
}

var doubtfulSetA3F1 = func() map[string]bool {
	m := map[string]bool{}
	for _, n := range doubtfulNamesA3F1 {
		m[n] = true
	}
	return m
}()

func TestParseAcceptsNtpAuthKeyIDA3F1(t *testing.T) {
	text := hideSensitiveHeaderA3F1 + "/system ntp client servers\nadd address=192.0.2.123 auth-key=1\n"
	if _, err := Parse(text); err != nil {
		t.Errorf("Parse refused an NTP server's auth-key id: %v", err)
	}
}

func TestParseAcceptsDot1xIdentityA3F1(t *testing.T) {
	text := hideSensitiveHeaderA3F1 + "/interface dot1x client\nadd identity=router1 interface=ether1\n"
	if _, err := Parse(text); err != nil {
		t.Errorf("Parse refused a dot1x client identity: %v", err)
	}
}

// Each doubtful name, bare and dot-prefixed, with an unquoted and a quoted
// value, is accepted by Parse.
func TestParseAcceptsEveryDoubtfulNameA3F1(t *testing.T) {
	for _, name := range doubtfulNamesA3F1 {
		for _, key := range []string{name, "x." + name} {
			for _, val := range []string{"value-for-test", `"value-for-test"`} {
				text := hideSensitiveHeaderA3F1 + "/system identity\nadd name=x " + key + "=" + val + " comment=keep\n"
				if _, err := Parse(text); err != nil {
					t.Errorf("Parse refused %s=%s: %v", key, val, err)
				}
			}
		}
	}
}

func TestParseStillRefusesDocumentedNamesA3F1(t *testing.T) {
	cases := []struct{ name, text, key string }{
		{"ppp secret", "/ppp secret\nadd name=u1 secret=placeholder-value\n", "secret"},
		{"wireguard private-key", "/interface wireguard\nadd name=wg0 private-key=placeholder-value\n", "private-key"},
		{"password", "/ip service\nset password=placeholder-value\n", "password"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Parse(hideSensitiveHeaderA3F1 + c.text)
			var sfe *SecretFieldError
			if !errors.As(err, &sfe) {
				t.Fatalf("Parse error = %v, want a *SecretFieldError", err)
			}
			if sfe.Key != c.key {
				t.Errorf("SecretFieldError.Key = %q, want %q", sfe.Key, c.key)
			}
		})
	}
}

// A documented name still refuses, with its own key and line, when a
// doubtful name sits earlier on the same line.
func TestParseRefusesDocumentedNameAfterDoubtfulOneA3F1(t *testing.T) {
	text := hideSensitiveHeaderA3F1 + "/ppp secret\nadd auth-key=1 identity=router1 name=u1 secret=placeholder-value\n"
	_, err := Parse(text)
	var sfe *SecretFieldError
	if !errors.As(err, &sfe) {
		t.Fatalf("Parse error = %v, want a *SecretFieldError", err)
	}
	if sfe.Key != "secret" || sfe.Line != 5 {
		t.Errorf("error = key %q line %d, want key secret line 5", sfe.Key, sfe.Line)
	}
}

// Redact still blanks every doubtful name: counted once, value gone,
// removal marker written, the rest of the line kept.
func TestRedactStillBlanksDoubtfulValuesA3F1(t *testing.T) {
	for _, name := range doubtfulNamesA3F1 {
		for _, key := range []string{name, "x." + name} {
			for _, val := range []string{"value-" + name + "-xyz", `"value-` + name + `-xyz"`} {
				in := "/system identity\nadd name=x " + key + "=" + val + " comment=keep\n"
				out, red := Redact(in)
				if red.Count != 1 {
					t.Errorf("%s=%s: Count = %d, want 1", key, val, red.Count)
				}
				if strings.Contains(out, "value-"+name+"-xyz") {
					t.Errorf("%s=%s: the value survived: %q", key, val, out)
				}
				want := "add name=x " + key + "=" + RemovedValue + " comment=keep"
				if !strings.Contains(out, want) {
					t.Errorf("%s=%s: out = %q, want a line %q", key, val, out, want)
				}
			}
		}
	}
	// The two named cases in a realistic export.
	for _, c := range []struct{ line, value string }{
		{"/system ntp client servers\nadd address=192.0.2.123 auth-key=7391", "7391"},
		{"/interface dot1x client\nadd identity=router1-unique interface=ether1", "router1-unique"},
	} {
		out, _ := Redact(hideSensitiveHeaderA3F1 + c.line + "\n")
		if strings.Contains(out, c.value) {
			t.Errorf("Redact kept %q in:\n%s", c.value, out)
		}
	}
}
