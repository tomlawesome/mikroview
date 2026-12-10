// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import (
	"strings"
	"testing"
)

// #1627: the filter-rule push sends each rule's RouterOS id, so a command can
// address the rule by it. It is the second field of the record, straight
// after the ordinal, read off print as-value's own row.
func TestPushBlockFilterRuleSendsTheRuleID1627(t *testing.T) {
	block := PushBlock("h", "t", "filter-rule", "a")
	const want = `"ordinal"=$i; "id"=($v->".id"); "comment"=`
	if !strings.Contains(block, want) {
		t.Errorf("pushBlock(filter-rule) missing %q:\n%s", want, block)
	}
	// Only the filter-rule block carries it.
	for _, kind := range []string{"nat-rule", "address-list"} {
		if other := PushBlock("h", "t", kind, "a"); strings.Contains(other, `"id"=($v->".id")`) {
			t.Errorf("pushBlock(%s) sends an id; only filter-rule should:\n%s", kind, other)
		}
	}
}

// TestWizardVersionStaysEight1627: v0.7.0 and v0.7.1 carry 6 and dev carries
// 7, so every router set up from either is already shown "setup behind" by 8
// (#1627 part 1.5). Passes today.
func TestWizardVersionStaysEight1627(t *testing.T) {
	if WizardVersion != 8 {
		t.Errorf("WizardVersion = %d, want 8", WizardVersion)
	}
}

// TestFilterRuleBlockKeepsTheDynamicRow1627: the block still sends the
// router's own dynamic row, whose id is never used to address anything.
// Passes today.
func TestFilterRuleBlockKeepsTheDynamicRow1627(t *testing.T) {
	block := PushBlock("h", "t", "filter-rule", "a")
	if !strings.Contains(block, `"dynamic"=[/ip/firewall/filter get ($v->".id") dynamic]`) {
		t.Errorf("the block no longer sends dynamic:\n%s", block)
	}
	if strings.Contains(block, "!dynamic") {
		t.Errorf("the block filters the dynamic row out:\n%s", block)
	}
}
