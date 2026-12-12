// SPDX-License-Identifier: AGPL-3.0-only

// #1633, design note point 1: the cleaner has a rules version that goes up
// whenever the secret rule changes. This pins the version to what the rule
// answers, not to prose describing it: the hash is taken over isSecretKey's
// answers for a fixed list of names, so a change to the documented list or
// to the pattern changes the hash and forces a version bump.
package export

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"
	"testing"
)

// namesReclean1633 are the names whose answers are hashed: every documented
// name (taken from secretKeys, so a name added there is covered too), plus
// fixed pattern-only names and near-misses.
var namesReclean1633 = []string{
	"auth-key", "api-token", "static-key-7", "key-0", "my-password", "x.password",
	"security.passphrase", "wpa3-psk", "mpsk-group", "unlock-pin", "token", "pin",
	"signing-key", "a.b.signing-key", "passwordless",
	"public-key", "remote-public-key", "peer-public-key", "wg.public-key",
	"keyboard", "monkey", "pinned", "hotkey", "keyring", "tokens", "private-algo",
	"key.size", "name", "comment", "interface",
	// Version 3: script strings and variable names are matched after
	// normalising (apiKey, api_key, API_KEY -> api-key; botToken -> bot-token).
	"api-key", "bot-token",
}

// knownRulesReclean1633 is every rules version and the hash of the answers
// it stood for. Add a row when raising RulesVersion; never edit an old one.
// Version 2: public-key (and *-public-key) stopped being secret.
var knownRulesReclean1633 = map[int]string{
	1: "7fe51c0bb35f3cfb",
	2: "235e8cdbdea467f8",
	// Version 3: the documented list is unchanged; Redact also searches the
	// strings inside script bodies and normalises variable names. The hash
	// moves because the fixed name list above gained the normalised forms.
	3: "0f2324aa6be3e97c",
}

func answersHashReclean1633(answer func(string) bool) string {
	names := append([]string(nil), namesReclean1633...)
	for k := range secretKeys {
		names = append(names, k)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, n := range names {
		if answer(n) {
			b.WriteString(n + "=secret\n")
		} else {
			b.WriteString(n + "=plain\n")
		}
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])[:16]
}

// B: RulesVersion names the rule in force: the hash of what isSecretKey
// answers must match the row recorded for RulesVersion. Changing the
// pattern alone (no list or prose edit) fails here until the version is raised.
func TestRulesVersionPinsTheSecretRuleReclean1633(t *testing.T) {
	if RulesVersion < 1 {
		t.Fatalf("RulesVersion = %d, want at least 1 (a stored copy with no record counts as version 0)", RulesVersion)
	}
	got := answersHashReclean1633(isSecretKey)
	want, ok := knownRulesReclean1633[RulesVersion]
	if !ok || want != got {
		t.Fatalf("the secret rule's answers changed (hash %s) but RulesVersion is %d (recorded hash %q): "+
			"raise export.RulesVersion and add the row {%d: %q} to knownRulesReclean1633, so every stored export is cleaned again",
			got, RulesVersion, want, RulesVersion+1, got)
	}
	for v, h := range knownRulesReclean1633 {
		if v > RulesVersion {
			t.Errorf("knownRulesReclean1633 has version %d, above RulesVersion %d", v, RulesVersion)
		}
		if v != RulesVersion && h == got {
			t.Errorf("version %d has the same answers as RulesVersion %d: a version must stand for a change", v, RulesVersion)
		}
	}
}
