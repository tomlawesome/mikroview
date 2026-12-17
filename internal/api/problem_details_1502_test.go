// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"

	"github.com/tomlawesome/mikroview/internal/device"
)

// Tests for #1502: every error MikroView's own handlers answer is an RFC 9457
// problem document (type about:blank), with the old plain-text message
// as detail.

// httpErrorExceptions lists files allowed to call http.Error, each mapped to
// the reason. Every entry needs a reason: a non-API body that a router or a
// non-browser caller reads as text. Keep it empty unless one exists.
var httpErrorExceptions = map[string]string{}

func TestNoHTTPErrorCallsInNonTestSources(t *testing.T) {
	t.Parallel()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	if len(files) < 20 {
		t.Fatalf("found only %d Go files; not looking in the package directory", len(files))
	}
	var hits []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		if _, ok := httpErrorExceptions[f]; ok {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(src), "\n") {
			if strings.Contains(line, "http.Error(") && !strings.HasPrefix(strings.TrimSpace(line), "//") {
				hits = append(hits, f+":"+strconv.Itoa(i+1))
			}
		}
	}
	if len(hits) > 0 {
		t.Errorf("%d http.Error( call(s) in non-test code; use the problem-details helper (#1502):\n%s", len(hits), strings.Join(hits, "\n"))
	}
}

// requireProblem asserts the whole RFC 9457 shape of an error response.
func requireProblem(t *testing.T, resp *http.Response, status int, detail string) {
	t.Helper()
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != status {
		t.Fatalf("status = %d, want %d, body = %q", resp.StatusCode, status, body)
	}
	if got := resp.Header.Get("Content-Type"); got != "application/problem+json" {
		t.Errorf("Content-Type = %q, want exactly application/problem+json", got)
	}
	if got := resp.Header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	var p map[string]any
	if err := json.Unmarshal(body, &p); err != nil {
		t.Fatalf("body %q is not a JSON object: %v", body, err)
	}
	if p["type"] != "about:blank" {
		t.Errorf("type = %v, want about:blank", p["type"])
	}
	if p["title"] != http.StatusText(status) {
		t.Errorf("title = %v, want %q", p["title"], http.StatusText(status))
	}
	if n, ok := p["status"].(float64); !ok || int(n) != status {
		t.Errorf("status field = %v, want the number %d", p["status"], status)
	}
	if p["detail"] != detail {
		t.Errorf("detail = %q, want %q (no trailing newline)", p["detail"], detail)
	}
}

func TestProblemDetails400BadDeviceName(t *testing.T) {
	t.Parallel()
	_, ts, admin := deviceTestServer(t)
	resp := postJSON(t, admin, ts.URL+"/api/devices", deviceCreateRequest{Name: "has a space"})
	requireProblem(t, resp, http.StatusBadRequest, "name must be 1 to 64 characters from letters, digits, '.', '_' and '-'")
}

func TestProblemDetails403NonAdminDeviceDelete(t *testing.T) {
	t.Parallel()
	s, ts, admin := deviceTestServer(t)
	postJSON(t, admin, ts.URL+"/api/devices", deviceCreateRequest{Name: "hap-ax3"}).Body.Close()
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{Username: "viewer", Password: fixtureUserPassword, Role: "user"}).Body.Close()
	viewer := &http.Client{Jar: mustCookieJar(t)}
	postJSON(t, viewer, ts.URL+"/api/auth/login", credentialsRequest{Username: "viewer", Password: fixtureUserPassword}).Body.Close()
	seedFactor(t, s, ts, "viewer")

	resp := deleteNoBody(t, viewer, ts.URL+"/api/devices/hap-ax3")
	requireProblem(t, resp, http.StatusForbidden, "admin role required")
}

func TestProblemDetails404UnknownDeviceDelete(t *testing.T) {
	t.Parallel()
	_, ts, admin := deviceTestServer(t)
	resp := deleteNoBody(t, admin, ts.URL+"/api/devices/nope")
	requireProblem(t, resp, http.StatusNotFound, device.ErrDeviceNotFound.Error())
}

func TestProblemDetails409DuplicateDevice(t *testing.T) {
	t.Parallel()
	_, ts, admin := deviceTestServer(t)
	postJSON(t, admin, ts.URL+"/api/devices", deviceCreateRequest{Name: "hap-ax3"}).Body.Close()
	resp := postJSON(t, admin, ts.URL+"/api/devices", deviceCreateRequest{Name: "hap-ax3"})
	requireProblem(t, resp, http.StatusConflict, device.ErrDeviceExists.Error())
}

func TestProblemDetails413PreferencesRecordTooLarge(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)

	chunk := strings.Repeat("x", 60*1024)
	var resp *http.Response
	for i := 0; i < 10; i++ {
		resp = patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{
			"version": 1,
			"prefs":   map[string]any{"pad" + strconv.Itoa(i): chunk},
		})
		if resp.StatusCode == http.StatusRequestEntityTooLarge {
			break
		}
		resp.Body.Close()
	}
	requireProblem(t, resp, http.StatusRequestEntityTooLarge, "preferences record would exceed 256 KiB; nothing was saved")
}

func TestProblemDetails500DeviceSaveFails(t *testing.T) {
	t.Parallel()
	s, ts, admin := deviceTestServer(t)
	reg, err := device.OpenRegistryWithBackend(unsavableBackend{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	s.Devices = reg
	resp := postJSON(t, admin, ts.URL+"/api/devices", deviceCreateRequest{Name: "hap-ax3"})
	requireProblem(t, resp, http.StatusInternalServerError, device.ErrPersistFailed.Error())
}

// TestOpenAPIErrorResponseIsProblemJSON: the shared ErrorText response
// declares application/problem+json with a schema of the four fields.
func TestOpenAPIErrorResponseIsProblemJSON(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(openAPIPath)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Components struct {
			Responses map[string]struct {
				Content map[string]struct {
					Schema map[string]any `yaml:"schema"`
				} `yaml:"content"`
			} `yaml:"responses"`
			Schemas map[string]map[string]any `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	resp, ok := doc.Components.Responses["ErrorText"]
	if !ok {
		t.Fatal("components.responses.ErrorText is missing")
	}
	media, ok := resp.Content["application/problem+json"]
	if !ok {
		t.Fatalf("ErrorText content types = %v, want application/problem+json", resp.Content)
	}
	if _, plain := resp.Content["text/plain"]; plain {
		t.Error("ErrorText still declares text/plain")
	}
	schema := media.Schema
	if ref, ok := schema["$ref"].(string); ok {
		name := ref[strings.LastIndex(ref, "/")+1:]
		schema = doc.Components.Schemas[name]
	}
	props, _ := schema["properties"].(map[string]any)
	for _, f := range []string{"type", "title", "status", "detail"} {
		if _, ok := props[f]; !ok {
			t.Errorf("ErrorText schema has no %q property", f)
		}
	}
}
