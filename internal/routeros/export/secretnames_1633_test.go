// SPDX-License-Identifier: AGPL-3.0-only

// #1633: the secret-name list checked against the settings RouterOS documents
// as sensitive (MikroTik's "List of menus with sensitive parameters" and the
// property tables under https://manual.mikrotik.com/docs/cli-reference/).
// Every secret value here is an obvious placeholder.
package export

import (
	"errors"
	"strings"
	"testing"
)

const fakeSecret1633 = "example-secret"

// newSecretNames1633 are documented secret settings that isSecretKey does not
// catch today (the rows from the issue note's extra list are
// caught by neither the list nor the pattern today). Name is as `/export show-sensitive` prints it; Menu and URL say
// where RouterOS documents it. Names whose secrecy the documentation only
// implies are marked "listed on purpose, see issue note": the decided rule
// puts them on the list although the documentation is silent or ambiguous
// (auth-key is a secret under /routing/ospf but a key reference under
// /system/ntp; the one rule for every line blanks both).
var newSecretNames1633 = []struct{ Name, Menu, URL string }{
	{"ipsec-secret", "/interface/l2tp-client", "https://manual.mikrotik.com/docs/cli-reference/interface/l2tp-client/"},
	{"eap-password", "/interface/wifi/security", "https://manual.mikrotik.com/docs/cli-reference/interface/wifi/security/"},
	{"security.eap-password", "/interface/wifi", "https://manual.mikrotik.com/docs/cli-reference/interface/wifi/"},
	{"cak", "/interface/macsec", "https://manual.mikrotik.com/docs/cli-reference/interface/macsec/"},
	{"nv2-preshared-key", "/interface/wireless", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/"},
	{"nv2-sync-secret", "/interface/wireless", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/"},
	{"private-pre-shared-key", "/interface/wireless/access-list", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/access-list/"},
	{"management-protection-key", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"static-key-0", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"static-key-1", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"static-key-2", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"static-key-3", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"static-sta-private-key", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"mschapv2-password", "/interface/wireless/security-profiles", "https://manual.mikrotik.com/docs/cli-reference/interface/wireless/security-profiles/"},
	{"private-passphrase", "/caps-man/access-list", "https://manual.mikrotik.com/docs/cli-reference/caps-man/access-list/"},
	{"mac-auth-password", "/ip/hotspot/profile", "https://manual.mikrotik.com/docs/cli-reference/ip/hotspot/profile/"},
	{"otp-secret", "/ip/hotspot/user", "https://manual.mikrotik.com/docs/cli-reference/ip/hotspot/user/"},
	{"shared-secret", "/user-manager/router", "https://manual.mikrotik.com/docs/cli-reference/user-manager/router/"},
	{"paypal-password", "/user-manager/advanced", "https://manual.mikrotik.com/docs/cli-reference/user-manager/advanced/"},
	{"web-private-password", "/user-manager/advanced", "https://manual.mikrotik.com/docs/cli-reference/user-manager/advanced/"},
	{"ppk-secret", "/ip/ipsec/peer", "https://manual.mikrotik.com/docs/cli-reference/ip/ipsec/peer/"},
	{"tcp-md5-key", "/routing/bgp/connection", "https://manual.mikrotik.com/docs/cli-reference/routing/bgp/connection/"},
	{"authentication-password", "/snmp/community", "https://manual.mikrotik.com/docs/cli-reference/snmp/community/"},
	{"encryption-password", "/snmp/community", "https://manual.mikrotik.com/docs/cli-reference/snmp/community/"},
	{"smb-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"smb-server-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"sshfs-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"nvme-tcp-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"nvme-tcp-server-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"nvme-tcp-secret", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"nvme-tcp-server-secret", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"self-encryption-password", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"encryption-key", "/disk", "https://manual.mikrotik.com/docs/cli-reference/disk/"},
	{"vpn-private-key", "/ip/cloud", "https://manual.mikrotik.com/docs/cli-reference/ip/cloud/"},
	{"vpn-peer-private-key", "/ip/cloud", "https://manual.mikrotik.com/docs/cli-reference/ip/cloud/"},
	{"connection-request-password", "/tr069-client", "https://manual.mikrotik.com/docs/cli-reference/tr069-client/"},
	{"ploam-password", "/interface/ethernet", "https://manual.mikrotik.com/docs/cli-reference/interface/ethernet/"},
	{"loid-password", "/interface/ethernet", "https://manual.mikrotik.com/docs/cli-reference/interface/ethernet/"},
	{"socks5-password", "/ip/socksify", "https://manual.mikrotik.com/docs/cli-reference/ip/socksify/"},
	{"key-val", "/system/ntp/key", "https://manual.mikrotik.com/docs/cli-reference/system/ntp/key/"},
	{"secrets", "/tool/romon", "https://manual.mikrotik.com/docs/cli-reference/tool/romon/"},
	{"sim-pin", "/tool/sms", "https://manual.mikrotik.com/docs/cli-reference/tool/sms/"},
	{"pin", "/interface/lte", "https://manual.mikrotik.com/docs/cli-reference/interface/lte/"},
	{"pin-number", "/lcd/pin", "https://manual.mikrotik.com/docs/cli-reference/lcd/pin/"},
	{"challenge-password", "/certificate/scep-server/ra", "https://manual.mikrotik.com/docs/cli-reference/certificate/scep-server/ra/"},
	{"auth-key", "/routing/ospf/interface-template", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/routing/ospf/interface-template/"},
	{"enc-key", "/ip/ipsec/installed-sa", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/ip/ipsec/installed-sa/"},
	{"radius-password", "/ip/dhcp-server/config", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/ip/dhcp-server/config/"},
	{"identity", "/zerotier", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/zerotier/"},
	{"bhaul-passphrase", "/interface/wifi/easymesh", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/interface/wifi/easymesh/"},
	{"dpp-ppkey", "/interface/wifi/easymesh", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/interface/wifi/easymesh/"},
	{"dpp-priv-proto-key", "/interface/wifi/easymesh", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/interface/wifi/easymesh/"},
	{"hkdf-secret", "/system/keymat-provider", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/system/keymat-provider/"},
	{"reconfigure-key", "/ip/dhcp-client", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/ip/dhcp-client/"},
	{"mtik-key", "/iot/bluetooth/peripheral-devices", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/iot/bluetooth/peripheral-devices/"},
	{"secret-download-key", "/system/backup/cloud", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/system/backup/cloud/"},
	{"file-access-token", "/ip/cloud/back-to-home-user", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/ip/cloud/back-to-home-user/"},
	{"provisioning-code", "/tr069-client", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/tr069-client/"},
	{"trap-community", "/snmp", "listed on purpose, see issue note; https://manual.mikrotik.com/docs/cli-reference/snmp/"},
}

type case1633 struct{ label, in string }

func line1633(menu, name, val string) string {
	return menu + "\nadd name=x " + name + "=" + val + " comment=keep\n"
}

var values1633 = []string{fakeSecret1633, `"` + fakeSecret1633 + `"`}

// Each documented secret name is cleaned: the value goes, the removal is
// counted, and the rest of the line stays.
func TestRedactDocumentedSecretNames1633(t *testing.T) {
	for _, tc := range newSecretNames1633 {
		for _, val := range values1633 {
			in := line1633(tc.Menu, tc.Name, val)
			out, red := Redact(in)
			if red.Count != 1 {
				t.Errorf("%s=%s (%s, %s): Count = %d, want 1", tc.Name, val, tc.Menu, tc.URL, red.Count)
			}
			if strings.Contains(out, fakeSecret1633) {
				t.Errorf("%s=%s (%s, %s): the value survived: %q", tc.Name, val, tc.Menu, tc.URL, out)
			}
			want := "add name=x " + tc.Name + "=" + RemovedValue + " comment=keep"
			if !strings.Contains(out, want) {
				t.Errorf("%s=%s (%s): out = %q, want a line %q", tc.Name, val, tc.Menu, out, want)
			}
		}
	}
}

// Parse refuses a documented secret name that still carries a value.
func TestParseRefusesDocumentedSecretNames1633(t *testing.T) {
	for _, tc := range newSecretNames1633 {
		for _, val := range values1633 {
			_, err := Parse(line1633(tc.Menu, tc.Name, val))
			var sfe *SecretFieldError
			if !errors.As(err, &sfe) {
				t.Errorf("%s=%s (%s, %s): Parse error = %v, want a *SecretFieldError", tc.Name, val, tc.Menu, tc.URL, err)
				continue
			}
			if sfe.Key != tc.Name || sfe.Line != 2 {
				t.Errorf("%s=%s: error = key %q line %d, want key %q line 2", tc.Name, val, sfe.Key, sfe.Line, tc.Name)
			}
		}
	}
}

// patternNames1633 are names RouterOS does not have today (or that older
// tests pinned as harmless) that the widened pattern must catch: contains
// password, passphrase, secret or psk; is key or ends in -key or -key-<digits>;
// is pin or ends in -pin; ends in -token.
var patternNames1633 = []string{
	"new-feature-password", "x.api-secret", "backup-passphrase", "wpa3-psk",
	"signing-key", "static-key-7", "unlock-pin", "bearer-token", "mpsk-group",
	"foo-key-12", "api-token", "a.b.signing-key", "passwordless",
	"passphrase-hint", "secretary", "passwords-file", "password-authentication",
	"public-key", "lacp-user-key", "static-transmit-key", "client-cert-key",
	"x.unlock-pin", "pin",
}

// Each pattern name is cleaned and counted.
func TestRedactPatternSecretNames1633(t *testing.T) {
	for _, name := range patternNames1633 {
		for _, val := range values1633 {
			out, red := Redact(line1633("/x", name, val))
			if red.Count != 1 {
				t.Errorf("%s=%s: Count = %d, want 1", name, val, red.Count)
			}
			if strings.Contains(out, fakeSecret1633) {
				t.Errorf("%s=%s: the value survived: %q", name, val, out)
			}
			if want := "add name=x " + name + "=" + RemovedValue + " comment=keep"; !strings.Contains(out, want) {
				t.Errorf("%s=%s: out = %q, want a line %q", name, val, out, want)
			}
		}
	}
}

// Parse refuses a pattern name that still carries a value.
func TestParseRefusesPatternSecretNames1633(t *testing.T) {
	for _, name := range patternNames1633 {
		for _, val := range values1633 {
			_, err := Parse(line1633("/x", name, val))
			var sfe *SecretFieldError
			if !errors.As(err, &sfe) {
				t.Errorf("%s=%s: Parse error = %v, want a *SecretFieldError", name, val, err)
				continue
			}
			if sfe.Key != name || sfe.Line != 2 {
				t.Errorf("%s=%s: error = key %q line %d, want key %q line 2", name, val, sfe.Key, sfe.Line, name)
			}
		}
	}
}

// guard1633 are settings that must come through Redact untouched and that
// Parse accepts under the widened rule (#1633): names the pattern does not
// match (a secret word only inside a longer word, "-key" or "-pin" or
// "-token" only as part of a longer last word, "key-" not followed by a
// number at the end), near neighbours of the secret names, and plain settings.
// "token" on its own is pinned as untouched because the pattern says "ends in
// -token"; see the hand-back, this is the one doubtful row.
var guard1633 = []string{
	"comment=hello", "name=router-1", "address=192.0.2.1/24", "disabled=no",
	"hotkey=1", "monkey=x", "keyboard-layout=us", "keyring=main", "keys=x",
	"key.size=2048", "security.keyring=x", "key-size=2048", "key-type=rsa",
	"key-usage=tls-server", "key-id=1", "host-key-type=ed25519",
	"group-key-update=1h", "security.ft-r0-key-lifetime=1d", "max-key-count=10",
	"authentication=pap", "authentication-types=wpa2-psk", "authentication-protocol=SHA1",
	"auth-method=pre-shared-key", "auth=sha1", "pin-status=ready", "ping-timeout=1s",
	"pinned=yes", "spin=1", "sae-pwe=both", "eap-methods=eap-tls", "eap-username=bob",
	"private-algo=none", "l2tpv3-digest-hash=sha1", "mac-auth-mode=mac-as-username",
	"security.eap-methods=eap-tls", "keepalive-timeout=10s", "tokens=2", "token=abc",
	"log-prefix=lan", "connection-state=new", "in-interface-list=LAN", "passthrough=yes",
}

// Ordinary settings keep their values, count nothing, and parse.
func TestRedactGuardNamesUntouched1633(t *testing.T) {
	for _, kv := range guard1633 {
		in := "/interface wifi\nadd name=x " + kv + " comment=keep\n"
		out, red := Redact(in)
		if red.Count != 0 || out != in {
			t.Errorf("%s: Count = %d, out = %q, want 0 and the text byte for byte", kv, red.Count, out)
		}
		if _, err := Parse(in); err != nil {
			t.Errorf("%s: Parse error = %v, want success", kv, err)
		}
	}
}

// An unquoted <removed> under a secret name is not the marker Redact writes,
// so it is cleaned to the quoted marker and counted; Parse refuses it as is.
func TestUnquotedRemovedMarkerIsCleaned1633(t *testing.T) {
	for _, name := range []string{"password", "security.passphrase", "a.b.key", "private-key"} {
		in := "/ppp secret\nadd name=u " + name + "=<removed> profile=default\n"
		var sfe *SecretFieldError
		if _, err := Parse(in); !errors.As(err, &sfe) {
			t.Errorf("%s=<removed>: Parse error = %v, want a *SecretFieldError", name, err)
		}
		out, red := Redact(in)
		if red.Count != 1 {
			t.Errorf("%s=<removed>: Count = %d, want 1", name, red.Count)
		}
		want := "add name=u " + name + "=" + RemovedValue + " profile=default"
		if !strings.Contains(out, want) {
			t.Errorf("%s=<removed>: out = %q, want a line %q", name, out, want)
		}
		if _, err := Parse(out); err != nil {
			t.Errorf("%s=<removed>: Parse of the cleaned copy = %v, want success", name, err)
		}
	}
}

// A name that ends in a dot has an empty last part, which is not a secret
// name; a name with an empty part before the last dot is judged by its last part.
func TestDotEdgeNames1633(t *testing.T) {
	in := "/ppp secret\nadd name=u password.=abc profile=default\n"
	out, red := Redact(in)
	if red.Count != 0 || out != in {
		t.Errorf("password.=abc: Count = %d, out = %q, want 0 and the text byte for byte", red.Count, out)
	}
	if _, err := Parse(in); err != nil {
		t.Errorf("password.=abc: Parse error = %v, want success", err)
	}

	in = "/ppp secret\nadd name=u a..key=abc profile=default\n"
	out, red = Redact(in)
	if red.Count != 1 || strings.Contains(out, "abc") {
		t.Errorf("a..key=abc: Count = %d, out = %q, want 1 and the value gone", red.Count, out)
	}
	var sfe *SecretFieldError
	if _, err := Parse(in); !errors.As(err, &sfe) {
		t.Errorf("a..key=abc: Parse error = %v, want a *SecretFieldError", err)
	}
}

// For every list, pattern and guard row: the cleaned copy parses, and cleaning it again changes
// nothing and counts nothing.
func TestCleanedCopyParsesAndRepeats1633(t *testing.T) {
	var inputs []case1633
	for _, tc := range newSecretNames1633 {
		for _, val := range values1633 {
			inputs = append(inputs, case1633{tc.Name + "=" + val, line1633(tc.Menu, tc.Name, val)})
		}
	}
	for _, name := range patternNames1633 {
		for _, val := range values1633 {
			inputs = append(inputs, case1633{name + "=" + val, line1633("/x", name, val)})
		}
	}
	for _, kv := range guard1633 {
		inputs = append(inputs, case1633{kv, "/interface wifi\nadd name=x " + kv + "\n"})
	}
	inputs = append(inputs,
		case1633{"unquoted marker", "/ppp secret\nadd name=u password=<removed>\n"},
		case1633{"dot edge", "/ppp secret\nadd name=u password.=abc a..key=abc\n"},
	)
	for _, tc := range inputs {
		once, _ := Redact(tc.in)
		if _, err := Parse(once); err != nil {
			t.Errorf("%s: Parse of the cleaned copy = %v, want success", tc.label, err)
		}
		twice, red := Redact(once)
		if twice != once || red.Count != 0 || len(red.Lines) != 0 {
			t.Errorf("%s: second pass changed the text or counted (Count = %d):\nfirst:  %q\nsecond: %q", tc.label, red.Count, once, twice)
		}
	}
}
