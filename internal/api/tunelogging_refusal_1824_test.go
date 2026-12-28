// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestTuneLoggingRefusalNamesTheLine1824: both routes say which line to fix,
// and repeat nothing from the file, the setting's name included.
func TestTuneLoggingRefusalNamesTheLine1824(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	const want = "invalid export: line 3 has a control character"
	const head = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n"
	for _, tc := range []struct{ name, text string }{
		{"value", head + "add chain=forward comment=\"a\x1bb\"\n"},
		{"name", head + "add chain=forward com\x1bment=x\n"},
		{"bare word", head + "add chain=forward !a\x1bb\n"},
		{"comment line", head + "# a\x1bb\n"},
	} {
		for _, path := range []string{"/api/tune-logging/analyse", "/api/tune-logging/render"} {
			t.Run(tc.name+" "+path, func(t *testing.T) {
				body, err := json.Marshal(map[string]any{"device": "core", "export": tc.text})
				if err != nil {
					t.Fatal(err)
				}
				resp := postTuneLogging(t, ts.URL, path, body)
				defer resp.Body.Close()
				var got problem
				if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
					t.Fatal(err)
				}
				if resp.StatusCode != http.StatusBadRequest {
					t.Errorf("status = %d, want 400", resp.StatusCode)
				}
				if got.Detail != want {
					t.Errorf("detail = %q, want %q", got.Detail, want)
				}
			})
		}
	}
}
