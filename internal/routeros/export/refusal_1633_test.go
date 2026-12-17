// SPDX-License-Identifier: AGPL-3.0-only

// #1633: Parse refuses an export only for a name on the documented list
// (secretKeys). A name caught only by the pattern is still blanked in stored
// copies but does not make Parse refuse the export. public-key is public by
// definition: neither blanked nor refused. Every secret here is a placeholder.
package export

import (
	"errors"
	"strings"
	"testing"
)

const pubKey1633 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

// hideSensitive1633 is a realistic /export hide-sensitive text: a WireGuard
// peer carrying its public key and a server entry naming its key.
const hideSensitive1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
	"# software id = ABCD-1234\n" +
	"/interface wireguard\n" +
	"add listen-port=13231 mtu=1420 name=wg0\n" +
	"/interface wireguard peers\n" +
	"add allowed-address=198.51.100.2/32 endpoint-address=203.0.113.9 endpoint-port=13231 interface=wg0 name=peer1 public-key=\"" + pubKey1633 + "\"\n" +
	"/system ntp client servers\n" +
	"add address=192.0.2.123 bearer-token=tok1\n" +
	"/ip address\n" +
	"add address=192.0.2.1/24 interface=ether1\n"

func TestParseAcceptsPatternOnlyNamesRefusal1633(t *testing.T) {
	ex, err := Parse(hideSensitive1633)
	if err != nil {
		t.Fatalf("Parse of a hide-sensitive export with public-key= and bearer-token= = %v, want success", err)
	}
	if ex == nil {
		t.Fatal("Parse returned no export")
	}
}

// Names only the pattern catches: accepted by Parse, blanked by Redact.
func TestPatternOnlyNamesBlankedButNotRefusedRefusal1633(t *testing.T) {
	for _, name := range []string{"bearer-token", "api-token", "static-key-7", "my-password", "wpa3-psk", "unlock-pin", "x.signing-key"} {
		if secretKeys[name[strings.LastIndexByte(name, '.')+1:]] {
			t.Fatalf("test table error: %s is on the documented list", name)
		}
		in := "/x\nadd name=a " + name + "=not-a-real-value comment=keep\n"
		if _, err := Parse(in); err != nil {
			t.Errorf("%s: Parse = %v, want success (pattern-only names do not refuse)", name, err)
		}
		out, red := Redact(in)
		if red.Count != 1 || strings.Contains(out, "not-a-real-value") || !strings.Contains(out, name+"="+RemovedValue) {
			t.Errorf("%s: Count = %d, out = %q, want the value blanked", name, red.Count, out)
		}
	}
}

// A documented-list name with a value is still refused.
func TestParseStillRefusesDocumentedNamesRefusal1633(t *testing.T) {
	for _, name := range []string{"password", "private-key", "preshared-key", "pre-shared-key", "psk", "secret", "key-val", "security.passphrase", "a.b.community"} {
		_, err := Parse("/x\nadd name=a " + name + "=not-a-real-value\n")
		var sfe *SecretFieldError
		if !errors.As(err, &sfe) {
			t.Errorf("%s: Parse = %v, want a *SecretFieldError", name, err)
		}
	}
}

// public-key and its *-public-key forms are not secret anywhere.
func TestPublicKeyIsNotSecretRefusal1633(t *testing.T) {
	for _, name := range []string{"public-key", "remote-public-key", "peer-public-key", "wg.public-key"} {
		if isSecretKey(name) {
			t.Errorf("isSecretKey(%q) = true, want false", name)
		}
		in := "/interface wireguard peers\nadd interface=wg0 " + name + "=\"" + pubKey1633 + "\" comment=keep\n"
		if _, err := Parse(in); err != nil {
			t.Errorf("%s: Parse = %v, want success", name, err)
		}
		if out, red := Redact(in); red.Count != 0 || out != in {
			t.Errorf("%s: Count = %d, out = %q, want the text unchanged", name, red.Count, out)
		}
	}
}

// Redact of the realistic export keeps the public key, blanks the pattern-only token,
// and the cleaned copy parses.
func TestRedactKeepsPublicKeyBlanksBearerTokenRefusal1633(t *testing.T) {
	out, red := Redact(hideSensitive1633)
	if red.Count != 1 {
		t.Errorf("Count = %d, want 1 (bearer-token only)", red.Count)
	}
	if !strings.Contains(out, `public-key="`+pubKey1633+`"`) {
		t.Errorf("public-key was blanked:\n%s", out)
	}
	if strings.Contains(out, "bearer-token=tok1") || !strings.Contains(out, "bearer-token="+RemovedValue) {
		t.Errorf("bearer-token not blanked:\n%s", out)
	}
	if _, err := Parse(out); err != nil {
		t.Errorf("Parse of the cleaned copy = %v, want success", err)
	}
}
