// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"testing"
)

// problemDetail checks that an error answer is a problem document (#1502)
// and returns its detail: the message http.Error used to write as plain
// text, so a test that asserted that text can assert the same words here.
func problemDetail(t *testing.T, contentType string, body []byte) string {
	t.Helper()
	if contentType != "application/problem+json" {
		t.Errorf("Content-Type = %q, want application/problem+json", contentType)
	}
	var p struct {
		Type   string `json:"type"`
		Detail string `json:"detail"`
	}
	if err := json.Unmarshal(body, &p); err != nil {
		t.Errorf("body %q is not a problem document: %v", body, err)
		return ""
	}
	if p.Type != "about:blank" {
		t.Errorf("type = %q, want about:blank", p.Type)
	}
	return p.Detail
}
