// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// #1648: the config problem banner's wire severity is the word "warning",
// never "warn", and the field is a named Go string type so the generator
// can emit its union.

type rawProblems struct {
	Problems []map[string]any `json:"problems"`
}

func TestConfigProblemSeverityWireValue1648HistoryHeld(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	s.HistoryControl = offWithFilesHistory()
	ts := httptest.NewServer(asAdmin(s.mux()))
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/config/problems")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var got rawProblems
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got.Problems) != 1 {
		t.Fatalf("want 1 entry, got %+v", got.Problems)
	}
	if sev := got.Problems[0]["severity"]; sev != "warning" {
		t.Errorf("wire severity = %v, want \"warning\"", sev)
	}
}

func TestConfigProblemSeverityWireValue1648RouterBackupSwitch(t *testing.T) {
	t.Parallel()
	sw := &fakeRouterBackupSwitch{port: "47022"}
	_, _, ts, admin := routerBackupSwitchServer(t, sw)

	resp, _, body := putRouterBackupSwitch(t, admin, ts, true, fixtureAdminPassword)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("opening the switch failed: %d %s", resp.StatusCode, body)
	}
	res, err := admin.Get(ts.URL + "/api/config/problems")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var got rawProblems
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, p := range got.Problems {
		if p["code"] == "router-backup-switch-changed" {
			found = true
			if p["severity"] != "warning" {
				t.Errorf("wire severity = %v, want \"warning\"", p["severity"])
			}
		}
	}
	if !found {
		t.Fatalf("no router-backup-switch-changed entry in %+v", got.Problems)
	}
}

func TestConfigProblemSeverityIsANamedStringType1648(t *testing.T) {
	t.Parallel()
	f, ok := reflect.TypeOf(ConfigProblem{}).FieldByName("Severity")
	if !ok {
		t.Fatal("ConfigProblem has no Severity field")
	}
	if f.Type.Kind() != reflect.String {
		t.Fatalf("Severity kind = %v, want string", f.Type.Kind())
	}
	if f.Type.Name() == "" || f.Type.Name() == "string" {
		t.Errorf("Severity is the plain string type; want a named string type with constants")
	}
}

// The generated TypeScript carries the severity union and the code constant.
func TestConfigProblemSeverityGeneratedIntoApiGen1648(t *testing.T) {
	t.Parallel()
	b, err := os.ReadFile("../../frontend/src/lib/api.gen.ts")
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	// A union generated from internal/api (TextSeverity, from internal/config,
	// also says 'warning' and is not this one).
	re := regexp.MustCompile(`type \w+ = ([^;\n]*);\n// from internal/api\.`)
	ok := false
	for _, m := range re.FindAllStringSubmatch(src, -1) {
		if strings.Contains(m[1], "'warning'") && !strings.Contains(m[1], "'warn'") {
			ok = true
		}
	}
	if !ok {
		t.Errorf("api.gen.ts has no union from internal/api that includes 'warning' and not 'warn'")
	}
	if !regexp.MustCompile(`export const \w+ = 'history-held-while-off';`).MatchString(src) {
		t.Errorf("api.gen.ts has no generated constant with value 'history-held-while-off'")
	}
}
