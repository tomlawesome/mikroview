// SPDX-License-Identifier: AGPL-3.0-only

// #1627: each filter-rule record carries `id`, RouterOS's own .id for the
// rule ("*3", "*1A"), so a command can address the rule by it. The field is
// read here through the record's JSON form, so these tests compile before
// the field exists and fail on what they assert.
package ingest

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"testing"
)

// filterPush1627 is a one-record filter-rule page with the given raw JSON
// text where the id goes ("" leaves the key out).
func filterPush1627(idMember string) string {
	rec := `{"ordinal":0,"chain":"forward","action":"drop","dynamic":false`
	if idMember != "" {
		rec += "," + idMember
	}
	return `{"kind":"filter-rule","page":1,"pages":1,"records":[` + rec + `}]}`
}

// idOf1627 is the record's id as it serialises: the "id" member, "" if none.
func idOf1627(t *testing.T, p Payload) string {
	t.Helper()
	if len(p.FilterRules) != 1 {
		t.Fatalf("FilterRules = %d records, want 1", len(p.FilterRules))
	}
	b, err := json.Marshal(p.FilterRules[0])
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	v, ok := m["id"]
	if !ok || v == nil {
		return ""
	}
	s, ok := v.(string)
	if !ok {
		t.Fatalf("id serialises as %T, want a string", v)
	}
	return s
}

// TestFilterRuleIDIsKeptExactly1627: a valid id is `*` and 1 to 16 hex
// digits, either case, and comes back exactly as sent.
func TestFilterRuleIDIsKeptExactly1627(t *testing.T) {
	for _, id := range []string{"*3", "*1A", "*a", "*0", "*0123456789abcdef", "*FFFFFFFFFFFFFFFF", "*9aF"} {
		p := decodeOK(t, filterPush1627(`"id":"`+id+`"`))
		if got := idOf1627(t, p); got != id {
			t.Errorf("id %q came back as %q", id, got)
		}
	}
}

// TestFilterRuleIDNotSentIsAccepted1627: absent, null and "" all mean "not
// sent" (an older setup block), and the rest of the push works as before.
func TestFilterRuleIDNotSentIsAccepted1627(t *testing.T) {
	// A control for the rest: with an id the same record is accepted, so the
	// cases below are about the id alone.
	decodeOK(t, filterPush1627(`"id":"*3"`))
	for name, member := range map[string]string{
		"absent": "",
		"null":   `"id":null`,
		"empty":  `"id":""`,
	} {
		p := decodeOK(t, filterPush1627(member))
		if got := idOf1627(t, p); got != "" {
			t.Errorf("%s: id = %q, want empty", name, got)
		}
		if r := p.FilterRules[0]; r.Chain != "forward" || r.Action != "drop" || r.Dynamic != false {
			t.Errorf("%s: the rest of the record changed: %+v", name, r)
		}
	}
}

// TestFilterRuleBadIDRefusesThePage1627 is behaviour 10: anything that is not
// `*` and 1 to 16 hex digits refuses the whole page, and the error names `id`
// without repeating the value. Each case is also pushed beside a good record,
// which must not survive either.
func TestFilterRuleBadIDRefusesThePage1627(t *testing.T) {
	// The page is only worth refusing because a good id is not.
	decodeOK(t, filterPush1627(`"id":"*3"`))

	named := regexp.MustCompile(`\bid\b`)
	for _, c := range []struct {
		name, member, value string
	}{
		{"no star", `"id":"3"`, "3"},
		{"star alone", `"id":"*"`, "*"},
		{"not hex", `"id":"*G"`, "*G"},
		{"trailing blank", `"id":"*3 "`, "*3 "},
		{"bracket", `"id":"*3]"`, "*3]"},
		{"semicolon", `"id":"*3;x"`, "*3;x"},
		{"two stars", `"id":"**3"`, "**3"},
		{"17 digits", `"id":"*12345678901234567"`, "*12345678901234567"},
		{"leading blank", `"id":" *3"`, " *3"},
		{"a number", `"id":3`, ""},
		{"a boolean", `"id":true`, ""},
		{"an object", `"id":{"a":1}`, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			err := decodeErr(t, filterPush1627(c.member))
			msg := err.Error()
			if !named.MatchString(msg) {
				t.Errorf("error %q does not name id", msg)
			}
			if v := strings.TrimSpace(c.value); len(v) >= 2 && strings.Contains(msg, v) {
				t.Errorf("error %q repeats the value %q", msg, c.value)
			}

			// The same bad record after a good one: the page is refused whole.
			page := fmt.Sprintf(`{"kind":"filter-rule","page":1,"pages":1,"records":[`+
				`{"ordinal":0,"chain":"input","action":"accept","dynamic":false,"id":"*1"},`+
				`{"ordinal":1,"chain":"forward","action":"drop","dynamic":false,%s}]}`, c.member)
			if _, err := DecodePayload(strings.NewReader(page)); err == nil {
				t.Errorf("a page with a good record and a bad id was accepted")
			}
		})
	}
}
