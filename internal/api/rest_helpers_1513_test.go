// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"
)

// Tests for #1513: the shared refusal and parsing helpers in rest.go.
func TestRestHelpers1513(t *testing.T) {
	t.Parallel()
	withRole := func(role gauntlet.Role) func(*http.Request) *http.Request {
		return func(r *http.Request) *http.Request {
			u := &gauntlet.User{ID: "u", Username: "u", Role: role}
			return r.WithContext(context.WithValue(r.Context(), userContextKey, u))
		}
	}
	anon := func(r *http.Request) *http.Request { return r }

	type payload struct {
		A int `json:"a"`
	}

	tests := []struct {
		name string
		// call runs the helper under test against w and r and returns
		// whatever extra result it wants checked (as a string).
		call       func(w http.ResponseWriter, r *http.Request) string
		prep       func(*http.Request) *http.Request
		body       string
		wantStatus int
		wantBody   string // exact (trimmed) body; ignored if wantPrefix set
		wantPrefix string
		wantResult string
	}{
		{
			name: "requireAdmin admin passes",
			call: func(w http.ResponseWriter, r *http.Request) string {
				return boolStr(requireAdmin(w, r))
			},
			prep: withRole(gauntlet.RoleAdmin), wantStatus: 200, wantBody: "", wantResult: "true",
		},
		{
			name: "requireAdmin user refused",
			call: func(w http.ResponseWriter, r *http.Request) string {
				return boolStr(requireAdmin(w, r))
			},
			prep: withRole(gauntlet.RoleUser), wantStatus: 403, wantBody: "admin role required", wantResult: "false",
		},
		{
			name: "requireAdmin viewer refused",
			call: func(w http.ResponseWriter, r *http.Request) string {
				return boolStr(requireAdmin(w, r))
			},
			prep: withRole(gauntlet.RoleViewer), wantStatus: 403, wantBody: "admin role required", wantResult: "false",
		},
		{
			name: "requireAdmin anonymous refused",
			call: func(w http.ResponseWriter, r *http.Request) string {
				return boolStr(requireAdmin(w, r))
			},
			prep: anon, wantStatus: 403, wantBody: "admin role required", wantResult: "false",
		},
		{
			name:       "badBody",
			call:       func(w http.ResponseWriter, r *http.Request) string { badBody(w); return "" },
			prep:       anon,
			wantStatus: 400, wantBody: "invalid request body",
		},
		{
			name:       "tooManyAttempts",
			call:       func(w http.ResponseWriter, r *http.Request) string { tooManyAttempts(w); return "" },
			prep:       anon,
			wantStatus: 429, wantBody: "too many attempts, try again later",
		},
		{
			name: "decodeJSONBodyMax valid body",
			call: func(w http.ResponseWriter, r *http.Request) string {
				var p payload
				ok := decodeJSONBodyMax(w, r, &p, 64)
				return boolStr(ok) + ":" + strconv.Itoa(p.A)
			},
			prep: anon, body: `{"a":7}`, wantStatus: 200, wantBody: "", wantResult: "true:7",
		},
		{
			name: "decodeJSONBodyMax bad JSON",
			call: func(w http.ResponseWriter, r *http.Request) string {
				var p payload
				return boolStr(decodeJSONBodyMax(w, r, &p, 64))
			},
			prep: anon, body: `{"a":`, wantStatus: 400, wantBody: "invalid request body", wantResult: "false",
		},
		{
			name: "decodeJSONBodyMax unknown field",
			call: func(w http.ResponseWriter, r *http.Request) string {
				var p payload
				return boolStr(decodeJSONBodyMax(w, r, &p, 64))
			},
			prep: anon, body: `{"a":1,"zzz":2}`, wantStatus: 400, wantBody: "invalid request body", wantResult: "false",
		},
		{
			name: "decodeJSONBodyMax oversize body",
			call: func(w http.ResponseWriter, r *http.Request) string {
				var p payload
				return boolStr(decodeJSONBodyMax(w, r, &p, 16))
			},
			// Valid for payload once read whole, so only the 16-byte cap
			// can refuse it: leading whitespace pads it past the limit.
			prep: anon, body: strings.Repeat(" ", 100) + `{"a":1}`,
			wantStatus: 400, wantBody: "invalid request body", wantResult: "false",
		},
		{
			name: "queryInt valid",
			call: func(w http.ResponseWriter, r *http.Request) string {
				n, ok := queryInt(w, r.URL.Query(), "limit")
				return boolStr(ok) + ":" + strconv.Itoa(n)
			},
			prep: withQuery("limit=42"), wantStatus: 200, wantResult: "true:42",
		},
		{
			name: "queryInt absent is zero and ok",
			call: func(w http.ResponseWriter, r *http.Request) string {
				n, ok := queryInt(w, r.URL.Query(), "limit")
				return boolStr(ok) + ":" + strconv.Itoa(n)
			},
			prep: anon, wantStatus: 200, wantResult: "true:0",
		},
		{
			name: "queryInt empty value is zero and ok",
			call: func(w http.ResponseWriter, r *http.Request) string {
				n, ok := queryInt(w, r.URL.Query(), "limit")
				return boolStr(ok) + ":" + strconv.Itoa(n)
			},
			prep: withQuery("limit="), wantStatus: 200, wantResult: "true:0",
		},
		{
			name: "queryInt bad value refused",
			call: func(w http.ResponseWriter, r *http.Request) string {
				n, ok := queryInt(w, r.URL.Query(), "limit")
				return boolStr(ok) + ":" + strconv.Itoa(n)
			},
			prep: withQuery("limit=abc"), wantStatus: 400, wantPrefix: "limit must be ", wantResult: "false:0",
		},
		{
			name: "queryTime valid RFC 3339",
			call: func(w http.ResponseWriter, r *http.Request) string {
				t, ok := queryTime(w, r.URL.Query(), "since")
				return boolStr(ok) + ":" + t.UTC().Format(time.RFC3339)
			},
			prep: withQuery("since=2026-01-02T03:04:05Z"), wantStatus: 200, wantResult: "true:2026-01-02T03:04:05Z",
		},
		{
			name: "queryTime absent is zero and ok",
			call: func(w http.ResponseWriter, r *http.Request) string {
				t, ok := queryTime(w, r.URL.Query(), "since")
				return boolStr(ok) + ":" + boolStr(t.IsZero())
			},
			prep: anon, wantStatus: 200, wantResult: "true:true",
		},
		{
			name: "queryTime bad value refused",
			call: func(w http.ResponseWriter, r *http.Request) string {
				t, ok := queryTime(w, r.URL.Query(), "since")
				return boolStr(ok) + ":" + boolStr(t.IsZero())
			},
			prep: withQuery("since=yesterday"), wantStatus: 400, wantPrefix: "since must be ", wantResult: "false:true",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(tt.body))
			req = tt.prep(req)
			rec := httptest.NewRecorder()
			got := tt.call(rec, req)
			if rec.Code != tt.wantStatus {
				t.Errorf("status = %d, want %d", rec.Code, tt.wantStatus)
			}
			body := strings.TrimSpace(rec.Body.String())
			if rec.Code >= 400 {
				// An error answer is a problem document (#1502); the
				// old plain-text message is its detail.
				body = problemDetail(t, rec.Header().Get("Content-Type"), rec.Body.Bytes())
			}
			if tt.wantPrefix != "" {
				if !strings.HasPrefix(body, tt.wantPrefix) {
					t.Errorf("body = %q, want prefix %q", body, tt.wantPrefix)
				}
			} else if body != tt.wantBody {
				t.Errorf("body = %q, want %q", body, tt.wantBody)
			}
			if tt.wantResult != "" && got != tt.wantResult {
				t.Errorf("result = %q, want %q", got, tt.wantResult)
			}
		})
	}
}

func withQuery(raw string) func(*http.Request) *http.Request {
	return func(r *http.Request) *http.Request {
		r.URL.RawQuery = raw
		return r
	}
}

func boolStr(b bool) string {
	if b {
		return "true"
	}
	return "false"
}
