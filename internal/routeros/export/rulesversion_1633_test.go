// SPDX-License-Identifier: AGPL-3.0-only

//go:build reclean1633

// #1633, design note point 1: the cleaner has a rules version that goes
// up whenever the secret list or the matching rule changes. This pins the
// version to the list so the list cannot change quietly. The build tag
// goes when RulesVersion exists.
package export

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"
	"testing"
)

// rulesReclean1633 describes the matching rule in force. Edit it when the
// rule changes, exactly as the list is edited when the list changes: both
// feed the hash.
const rulesReclean1633 = "secret when the part of a setting name after its last dot is on the list, matched exactly; " +
	"an empty value and the exact quoted removed marker are left alone"

// knownRulesReclean1633 is every rules version and the hash of the list
// and rule it stood for. Add a row when raising RulesVersion; never edit
// an old one.
var knownRulesReclean1633 = map[int]string{
	1: "d5aa0e1e73e936d3",
}

func rulesHashReclean1633() string {
	keys := make([]string, 0, len(secretKeys))
	for k := range secretKeys {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	sum := sha256.Sum256([]byte(rulesReclean1633 + "\n" + strings.Join(keys, "\n")))
	return hex.EncodeToString(sum[:])[:16]
}

// B: RulesVersion names the list and rule in force.
func TestRulesVersionPinsTheSecretListReclean1633(t *testing.T) {
	if RulesVersion < 1 {
		t.Fatalf("RulesVersion = %d, want at least 1 (a stored copy with no record counts as version 0)", RulesVersion)
	}
	got := rulesHashReclean1633()
	want, ok := knownRulesReclean1633[RulesVersion]
	if !ok || want != got {
		t.Fatalf("the secret list or matching rule changed (hash %s) but RulesVersion is still %d (recorded hash %q): "+
			"raise export.RulesVersion and add the row {%d: %q} to knownRulesReclean1633, so every stored export is cleaned again",
			got, RulesVersion, want, RulesVersion+1, got)
	}
	for v, h := range knownRulesReclean1633 {
		if v > RulesVersion {
			t.Errorf("knownRulesReclean1633 has version %d, above RulesVersion %d", v, RulesVersion)
		}
		if v != RulesVersion && h == got {
			t.Errorf("version %d has the same list and rule as RulesVersion %d: a version must stand for a change", v, RulesVersion)
		}
	}
}
