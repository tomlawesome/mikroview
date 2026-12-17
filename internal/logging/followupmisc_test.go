// SPDX-License-Identifier: AGPL-3.0-only

package logging

import (
	"strings"
	"testing"
)

// #1547 O1-F1 / O1-F4: the wrong-name hint must not tell the operator to
// add the client's own address to tls.hosts; the name that matters is the
// one the client typed, which this line cannot know.
func TestFollowupMiscWrongNameHintDoesNotNamePeerAsHost(t *testing.T) {
	got, cause := explainHandshake("192.0.2.4", "x509: certificate is valid for 192.0.2.10, not 192.0.2.4")
	if cause != "wrong-name" {
		t.Fatalf("cause = %q, want wrong-name", cause)
	}
	if strings.Contains(got, `hosts: ["192.0.2.4"]`) {
		t.Errorf("hint tells the operator to add the client address to tls.hosts: %q", got)
	}
	if !strings.Contains(got, "name you typed") {
		t.Errorf("hint = %q, want it to say to add the name you typed", got)
	}
}

// Guard: the rest of the hint keeps its shape.
func TestFollowupMiscWrongNameHintKeepsItsAdvice(t *testing.T) {
	got, _ := explainHandshake("192.0.2.4", "x509: certificate is valid for 192.0.2.10, not 192.0.2.4")
	for _, want := range []string{"a name our certificate does not cover", "tls:", "keeping any hosts already there", "restart"} {
		if !strings.Contains(got, want) {
			t.Errorf("hint = %q, missing %q", got, want)
		}
	}
}
