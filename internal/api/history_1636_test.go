// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

// savedThenFailedHistory stands in for a runtime whose settings were
// stored and put in force but whose clean-up of old history then failed
// (#1636). The state it reports afterwards is the requested one, which is
// how the handler can tell the limits were saved: a typed error from
// ApplyHistory would be an equally valid signal, but this test sends none.
type savedThenFailedHistory struct {
	*fakeHistoryControl
	failure error
	saves   bool
}

func (f *savedThenFailedHistory) ApplyHistory(enabled bool, days int, maxBytes int64) error {
	if f.saves {
		f.mu.Lock()
		f.state.Enabled, f.state.Days, f.state.MaxBytes = enabled, days, maxBytes
		f.mu.Unlock()
	}
	return f.failure
}

const smallerLimits1636 = `{"enabled":true,"days":7,"maxBytes":1073741824}`

func TestHistorySaveWhosePruneFailsDoesNotClaimNothingChanged1636(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ctl := &savedThenFailedHistory{fakeHistoryControl: keyedHistory(), failure: errors.New("removing 2026-08-07: device busy"), saves: true}
	s.HistoryControl = ctl

	resp, body := historyRequest(t, http.MethodPut, smallerLimits1636, asAdmin(s.mux()))
	if resp.StatusCode < 400 {
		t.Logf("status %d (a success status with a warning is also acceptable)", resp.StatusCode)
	}
	low := strings.ToLower(body)
	if strings.Contains(low, "nothing was changed") {
		t.Errorf("reply says nothing was changed although the limits were saved: %s", body)
	}
	if !strings.Contains(low, "saved") {
		t.Errorf("reply does not say the limits were saved: %s", body)
	}
	if !strings.Contains(body, "device busy") {
		t.Errorf("reply does not carry the reason: %s", body)
	}

	// The saved settings stay saved.
	_, got := historyRequest(t, http.MethodGet, "", asAdmin(s.mux()))
	if !strings.Contains(got, `"days":7`) {
		t.Errorf("a following GET does not return the new limits: %s", got)
	}
}

// Guard: a save that fails before anything is stored keeps today's reply.
func TestHistorySaveThatFailsBeforeStoringStillSaysNothingChanged1636(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.HistoryControl = &savedThenFailedHistory{fakeHistoryControl: keyedHistory(), failure: errors.New("disk full"), saves: false}

	resp, body := historyRequest(t, http.MethodPut, smallerLimits1636, asAdmin(s.mux()))
	if resp.StatusCode != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500: %s", resp.StatusCode, body)
	}
	if !strings.Contains(body, "nothing was changed") {
		t.Errorf("reply lost the nothing-was-changed wording: %s", body)
	}
}
