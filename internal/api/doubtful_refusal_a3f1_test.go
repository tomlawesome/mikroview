// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// Audit A3-F1 (#1633): an NTP server's auth-key is a key id, which a
// hide-sensitive export carries. The analyse route answers success, not a
// rejection. Addresses are RFC 5737.
func TestTuneLoggingAnalyseAcceptsNtpAuthKeyA3F1(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	setDeviceFirstSeen(s, 25*time.Hour)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := smallExport + "/system ntp client servers\nadd address=192.0.2.123 auth-key=1\n"
	body, _ := json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: text, DarkBoundaries: []string{"bridge1|ether1"}})
	resp := postTuneLogging(t, ts.URL, "/api/tune-logging/analyse", body)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200 (auth-key=1 under /system ntp client is not a refusal)", resp.StatusCode)
	}
}
