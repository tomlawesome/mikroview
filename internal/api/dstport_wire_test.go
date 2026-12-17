// SPDX-License-Identifier: AGPL-3.0-only

// Audit finding MOVES-M1 of #1651: a pushed single port (a JSON number on
// the RouterOS wire) must leave the GET endpoints as a JSON string, which is
// what the generated TypeScript type says. RouterOSPortSpec has only an
// UnmarshalJSON, so the server should send the string form on. These tests
// decode the response into map[string]any so a number would show as float64.
package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

func getTableRules1651(t *testing.T, base, path string) []map[string]any {
	t.Helper()
	cl := loggedInClient(t, base, "admin", fixtureAdminPassword)
	res, err := cl.Get(base + path)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: status = %d, want 200", path, res.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	list, _ := body["rules"].([]any)
	var out []map[string]any
	for _, r := range list {
		m, _ := r.(map[string]any)
		out = append(out, m)
	}
	return out
}

func assertWireString1651(t *testing.T, rule map[string]any, field, want string) {
	t.Helper()
	got, present := rule[field]
	if !present {
		t.Fatalf("%s: absent from the response", field)
	}
	s, isString := got.(string)
	if !isString {
		t.Fatalf("%s = %v (%T), want the JSON string %q", field, got, got, want)
	}
	if s != want {
		t.Errorf("%s = %q, want %q", field, s, want)
	}
}

func TestPortSpecFieldsReachTheWireAsStrings1651(t *testing.T) {
	t.Parallel()
	ts, _, raw := ingestTestServer(t, "router-7")
	push := func(body string) {
		t.Helper()
		resp := postIngest(t, ts, raw, body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("push: status = %d, want 200", resp.StatusCode)
		}
	}
	push(`{"kind":"filter-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"input","action":"accept","dstPort":3389.000000,"dynamic":false},` +
		`{"ordinal":1,"chain":"input","action":"accept","dstPort":"80,443","dynamic":false}]}`)
	push(`{"kind":"nat-rule","page":1,"pages":1,"records":[` +
		`{"ordinal":0,"chain":"dstnat","action":"dst-nat","toPorts":3389.000000,"dstPort":8443.000000,"dynamic":false},` +
		`{"ordinal":1,"chain":"dstnat","action":"dst-nat","toPorts":"80-90","dstPort":"80,443","dynamic":false}]}`)

	t.Run("filter rule dstPort", func(t *testing.T) {
		rules := getTableRules1651(t, ts.URL, "/api/routeros/router-7/rules")
		if len(rules) != 2 {
			t.Fatalf("%d rules, want 2", len(rules))
		}
		assertWireString1651(t, rules[0], "dstPort", "3389")
		assertWireString1651(t, rules[1], "dstPort", "80,443")
	})
	t.Run("nat rule dstPort", func(t *testing.T) {
		rules := getTableRules1651(t, ts.URL, "/api/routeros/router-7/nat")
		if len(rules) != 2 {
			t.Fatalf("%d rules, want 2", len(rules))
		}
		assertWireString1651(t, rules[0], "dstPort", "8443")
		assertWireString1651(t, rules[1], "dstPort", "80,443")
	})
	t.Run("nat rule toPorts", func(t *testing.T) {
		rules := getTableRules1651(t, ts.URL, "/api/routeros/router-7/nat")
		if len(rules) != 2 {
			t.Fatalf("%d rules, want 2", len(rules))
		}
		assertWireString1651(t, rules[0], "toPorts", "3389")
		assertWireString1651(t, rules[1], "toPorts", "80-90")
	})
}
