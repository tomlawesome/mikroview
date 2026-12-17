// SPDX-License-Identifier: AGPL-3.0-only

// #1627 through the ingest route: a filter-rule push may carry each rule's
// RouterOS id; the rules endpoint returns it as sent, "" when not sent, and a
// bad id refuses the whole page and leaves the table already held.
package api

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func rulesPage1627(t *testing.T, base string, cl *http.Client) []map[string]any {
	t.Helper()
	res, err := cl.Get(base + "/api/routeros/router-7/rules")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET rules: status = %d, want 200", res.StatusCode)
	}
	var out routerTableResponse
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	list, _ := out.Rules.([]any)
	var rules []map[string]any
	for _, r := range list {
		m, _ := r.(map[string]any)
		rules = append(rules, m)
	}
	return rules
}

// TestIngestKeepsRuleIDsAndTheRulesEndpointReturnsThem1627 is behaviours 2 and
// 21: ids come back as sent, and a record with none answers "" as before.
func TestIngestKeepsRuleIDsAndTheRulesEndpointReturnsThem1627(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")
	push := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*3","chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":1,"id":"*1A","chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":2,"id":"*a","chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":3,"id":"*0","chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":4,"id":"*0123456789abcdef","chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":5,"chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":6,"id":null,"chain":"input","action":"drop","dynamic":false},` +
		`{"ordinal":7,"id":"","chain":"input","action":"drop","dynamic":false}]}`
	resp := postIngest(t, ts, raw, push)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}
	rules := rulesPage1627(t, ts.URL, loggedInClient(t, ts.URL, "admin", fixtureAdminPassword))
	want := []string{"*3", "*1A", "*a", "*0", "*0123456789abcdef", "", "", ""}
	if len(rules) != len(want) {
		t.Fatalf("%d rules, want %d", len(rules), len(want))
	}
	for i, w := range want {
		got, present := rules[i]["id"]
		if !present {
			t.Errorf("rule %d: no id member in the answer, want %q", i, w)
			continue
		}
		if got != w {
			t.Errorf("rule %d: id = %v, want %q", i, got, w)
		}
	}
}

// TestIngestBadRuleIDRefusesThePageAndKeepsTheTable1627 is behaviour 10 over
// HTTP: 400, the error names id and does not repeat the value, and the table
// already held stays.
func TestIngestBadRuleIDRefusesThePageAndKeepsTheTable1627(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")
	good := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"id":"*3","chain":"input","action":"drop","dynamic":false}]}`
	resp := postIngest(t, ts, raw, good)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("first push: status = %d, want 200", resp.StatusCode)
	}
	for _, member := range []string{`"id":"3"`, `"id":"*"`, `"id":"*G"`, `"id":"*3;x"`, `"id":"**3"`, `"id":"*12345678901234567"`, `"id":3`, `"id":true`} {
		bad := `{"kind":"filter-rule","page":1,"pages":1,"records":[` +
			`{"ordinal":0,"chain":"forward","action":"accept","dynamic":false,` + member + `},` +
			`{"ordinal":1,"id":"*5","chain":"forward","action":"drop","dynamic":false}]}`
		resp := postIngest(t, ts, raw, bad)
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", member, resp.StatusCode)
		}
		if !strings.Contains(string(body), "id") {
			t.Errorf("%s: answer %q does not name id", member, body)
		}
		if v := strings.Trim(strings.SplitN(member, ":", 2)[1], `"`); len(v) >= 3 && strings.Contains(string(body), v) {
			t.Errorf("%s: answer %q repeats the value", member, body)
		}
	}
	rules := rulesPage1627(t, ts.URL, loggedInClient(t, ts.URL, "admin", fixtureAdminPassword))
	if len(rules) != 1 || rules[0]["id"] != "*3" || rules[0]["chain"] != "input" {
		t.Errorf("table after the refused pages = %v, want the one rule with id *3 held before", rules)
	}
}
