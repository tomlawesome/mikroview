// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// historyPut sends a PUT against a control whose days in force are
// `inForce`, and returns the response, its body and the control.
func historyPut(t *testing.T, inForce int, body string) (*http.Response, string, *fakeHistoryControl) {
	t.Helper()
	s, _ := newTestServer(t)
	ctl := keyedHistory()
	ctl.state.Days = inForce
	s.HistoryControl = ctl
	resp, raw := historyRequest(t, http.MethodPut, body, asAdmin(s.mux()))
	return resp, raw, ctl
}

// A new days figure above the cap is refused with a sentence that names
// the cap (#1512): the slider cannot draw it and a larger window than the
// UI offers is not what the operator is told they are choosing.
func TestHistorySettingsRefusesANewDaysAboveTheCap(t *testing.T) {
	t.Parallel()
	resp, body, ctl := historyPut(t, 30, `{"enabled":true,"days":366,"maxBytes":1073741824}`)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("PUT days 366 with 30 in force returned %d, want 400: %s", resp.StatusCode, body)
	}
	if !strings.Contains(body, "365") {
		t.Errorf("the refusal does not name the cap 365: %q", body)
	}
	if len(ctl.calls()) != 0 {
		t.Error("a refused change still reached the control")
	}
}

func TestHistorySettingsAcceptsTheCap(t *testing.T) {
	t.Parallel()
	resp, body, ctl := historyPut(t, 30, `{"enabled":true,"days":365,"maxBytes":1073741824}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT days 365 returned %d, want 200: %s", resp.StatusCode, body)
	}
	calls := ctl.calls()
	if len(calls) != 1 || calls[0].days != 365 {
		t.Errorf("control was handed %+v, want one call with 365 days", calls)
	}
}

// An over-cap figure already in force is honoured (#1512, owner
// 2026-11-27): the size cap can still be changed on an install that kept
// 1000 days, and the days are stored as they were, not clamped.
func TestHistorySettingsKeepsAnOverCapDaysAlreadyInForce(t *testing.T) {
	t.Parallel()
	resp, body, ctl := historyPut(t, 1000, `{"enabled":true,"days":1000,"maxBytes":2147483648}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT days 1000 with 1000 in force returned %d, want 200: %s", resp.StatusCode, body)
	}
	calls := ctl.calls()
	if len(calls) != 1 {
		t.Fatalf("control was called %d times, want 1", len(calls))
	}
	if calls[0].days != 1000 || calls[0].maxBytes != 2147483648 {
		t.Errorf("control was handed %d days / %d bytes, want 1000 / 2147483648", calls[0].days, calls[0].maxBytes)
	}
	if got := ctl.HistorySettings().Days; got != 1000 {
		t.Errorf("stored days are %d, want 1000", got)
	}
}

// Only the value already in force is exempt. A different over-cap figure
// is a new one, even when it is lower than what is stored.
func TestHistorySettingsRefusesADifferentOverCapDays(t *testing.T) {
	t.Parallel()
	resp, body, ctl := historyPut(t, 1000, `{"enabled":true,"days":999,"maxBytes":1073741824}`)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("PUT days 999 with 1000 in force returned %d, want 400: %s", resp.StatusCode, body)
	}
	if !strings.Contains(body, "365") {
		t.Errorf("the refusal does not name the cap 365: %q", body)
	}
	if len(ctl.calls()) != 0 {
		t.Error("a refused change still reached the control")
	}
}

// GET carries the bounds, as the memory group's carries min and max, so
// the slider reads them instead of keeping its own copy. The fake control
// does not set them: the endpoint puts them on the wire whatever the
// control reports.
func TestHistorySettingsGetCarriesTheBounds(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.HistoryControl = keyedHistory()

	resp, body := historyRequest(t, http.MethodGet, "", asAdmin(s.mux()))
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET returned %d: %s", resp.StatusCode, body)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(body), &got); err != nil {
		t.Fatalf("GET body is not JSON: %v: %s", err, body)
	}
	for key, want := range map[string]float64{
		"minDays":  1,
		"maxDays":  365,
		"minBytes": 1 << 20, // retention.MinBytes, pinned in its own package
	} {
		v, ok := got[key].(float64)
		if !ok {
			t.Errorf("GET carries no number %q: %s", key, body)
			continue
		}
		if v != want {
			t.Errorf("%s = %v, want %v", key, v, want)
		}
	}
	if got["maxDays"] != float64(365) {
		t.Errorf("maxDays = %v, want 365", got["maxDays"])
	}
}
