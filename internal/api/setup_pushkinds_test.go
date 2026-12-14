// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"slices"
	"testing"
)

// #1548: the wizard's push script must send /interface/list/member, or no
// router set up through it ever lets interface-list rules be judged.
func TestWizardPushKindsIncludeInterfaceListMember(t *testing.T) {
	t.Parallel()
	if !slices.Contains(ingestKindNames, "interface-list-member") {
		t.Fatalf("ingestKindNames = %v, want interface-list-member among them", ingestKindNames)
	}
}
