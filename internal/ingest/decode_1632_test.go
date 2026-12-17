// SPDX-License-Identifier: AGPL-3.0-only

// #1632: an unsafe character in a record's comment no longer refuses the
// whole page. Each one becomes U+FFFD (one per rune) and the record carries
// a `commentAltered` marker; every other string field keeps today's rule.
// The marker is read by reflection and by JSON, so this file compiles
// before the field exists and fails on its absence instead.
package ingest

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/textcheck"
)

// recordsOf1632 returns the page's records, whichever slice holds them.
func recordsOf1632(p Payload) []reflect.Value {
	v := reflect.ValueOf(p)
	var out []reflect.Value
	for i := 0; i < v.NumField(); i++ {
		f := v.Field(i)
		if f.Kind() != reflect.Slice || f.Len() == 0 {
			continue
		}
		for j := 0; j < f.Len(); j++ {
			out = append(out, f.Index(j))
		}
	}
	return out
}

func commentOf1632(t *testing.T, rec reflect.Value) string {
	t.Helper()
	f := rec.FieldByName("Comment")
	if !f.IsValid() {
		t.Fatalf("%s has no Comment field", rec.Type())
	}
	return f.String()
}

// alteredOf1632 reads the marker from the record's JSON (name commentAltered).
func alteredOf1632(t *testing.T, rec reflect.Value) bool {
	t.Helper()
	raw, err := json.Marshal(rec.Interface())
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	b, _ := m["commentAltered"].(bool)
	return b
}

// kinds1632 is one page per record type that carries a comment, with the
// comment slot as %s (a JSON string body, escapes allowed).
var kinds1632 = []struct{ name, tmpl string }{
	{"address-list", `{"kind":"address-list","page":1,"pages":1,"records":[{"list":"blocked","address":"198.51.100.1","comment":"%s","dynamic":false}]}`},
	{"filter-rule", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"%s","chain":"forward","action":"accept"}]}`},
	{"nat-rule", `{"kind":"nat-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"%s","chain":"srcnat","action":"masquerade"}]}`},
	{"wireguard-interface", `{"kind":"wireguard-interface","page":1,"pages":1,"records":[{"name":"wg0","comment":"%s","publicKey":"abc123","listenPort":51820}]}`},
	{"wireguard-peer", `{"kind":"wireguard-peer","page":1,"pages":1,"records":[{"publicKey":"abc123","allowedAddress":"192.0.2.0/24","endpointAddress":"203.0.113.5:51820","comment":"%s"}]}`},
	{"ip-address", `{"kind":"ip-address","page":1,"pages":1,"records":[{"address":"192.0.2.1/24","network":"","interface":"ether1","comment":"%s"}]}`},
	{"raw-rule", `{"kind":"raw-rule","page":1,"pages":1,"records":[{"ordinal":0,"family":"ip","comment":"%s","chain":"prerouting","action":"drop"}]}`},
}

var unsafe1632 = []struct{ name, esc string }{
	{"LF", `\n`}, {"CR", `\r`}, {"BEL", `\u0007`}, {"ESC", `\u001b`}, {"NUL", `\u0000`},
	{"line separator", `\u2028`}, {"paragraph separator", `\u2029`},
	{"zero-width space", `\u200b`}, {"RTL override", `\u202e`},
}

func TestUnsafeCommentIsReplacedOnEveryRecordType1632(t *testing.T) {
	for _, k := range kinds1632 {
		for _, u := range unsafe1632 {
			t.Run(k.name+"/"+u.name, func(t *testing.T) {
				p := decodeOK(t, strings.Replace(k.tmpl, "%s", `a`+u.esc+`b`, 1))
				recs := recordsOf1632(p)
				if len(recs) != 1 {
					t.Fatalf("%d records, want 1", len(recs))
				}
				if got := commentOf1632(t, recs[0]); got != "a�b" {
					t.Errorf("comment = %q, want %q", got, "a�b")
				}
				if !alteredOf1632(t, recs[0]) {
					t.Errorf("commentAltered not set on a changed comment")
				}
			})
		}
	}
}

func TestCleanCommentIsUntouchedAndUnmarked1632(t *testing.T) {
	for _, k := range kinds1632 {
		t.Run(k.name, func(t *testing.T) {
			p := decodeOK(t, strings.Replace(k.tmpl, "%s", "café plain", 1))
			recs := recordsOf1632(p)
			if len(recs) != 1 || commentOf1632(t, recs[0]) != "café plain" {
				t.Fatalf("clean comment changed: %+v", recs)
			}
			if alteredOf1632(t, recs[0]) {
				t.Errorf("commentAltered set on a clean comment")
			}
		})
	}
}

// One replacement per unsafe rune, however many and wherever they sit.
func TestOneReplacementPerUnsafeRune1632(t *testing.T) {
	for in, want := range map[string]string{
		`\n`:                   "�",
		`\r\n`:                 "��",
		`x\u202e\u200b\u0007y`: "x���y",
		`\u2028ok\u2029`:       "�ok�",
	} {
		p := decodeOK(t, strings.Replace(kinds1632[1].tmpl, "%s", in, 1))
		recs := recordsOf1632(p)
		if len(recs) != 1 || commentOf1632(t, recs[0]) != want {
			t.Errorf("comment %q -> %+v, want %q", in, recs, want)
		}
	}
}

// Spec point 6: the issue's reproducer.
func TestIssueReproducerTwoFilterRules1632(t *testing.T) {
	p := decodeOK(t, `{"kind":"filter-rule","page":1,"pages":1,"records":[`+
		`{"ordinal":0,"comment":"a\nb","chain":"input","action":"accept"},`+
		`{"ordinal":1,"comment":"fine","chain":"input","action":"drop"}]}`)
	if len(p.FilterRules) != 2 {
		t.Fatalf("%d rules, want 2", len(p.FilterRules))
	}
	if p.FilterRules[0].Comment != "a�b" || p.FilterRules[1].Comment != "fine" {
		t.Errorf("comments = %q, %q", p.FilterRules[0].Comment, p.FilterRules[1].Comment)
	}
	recs := recordsOf1632(p)
	if !alteredOf1632(t, recs[0]) || alteredOf1632(t, recs[1]) {
		t.Errorf("marker should be set on the first rule only")
	}
}

// Spec point 5: nothing decoded holds an unsafe rune from a comment.
func TestNoUnsafeRuneSurvivesInAnyComment1632(t *testing.T) {
	all := ""
	for r := rune(0); r < 0x3000; r++ {
		if textcheck.UnsafeRune(r) {
			all += string(r)
		}
	}
	b, _ := json.Marshal(all)
	body := `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":` + string(b) + `,"chain":"input","action":"accept"}]}`
	p, err := DecodePayload(strings.NewReader(body))
	if err != nil {
		t.Fatalf("a comment of unsafe runes was refused: %v", err)
	}
	for _, r := range p.FilterRules[0].Comment {
		if textcheck.UnsafeRune(r) {
			t.Fatalf("unsafe rune %U survived in %q", r, p.FilterRules[0].Comment)
		}
	}
}

// Spec point 1: every other string field still refuses the whole page.
func TestNonCommentFieldsStillRefuseUnsafeText1632(t *testing.T) {
	for _, c := range []struct{ name, body string }{
		{"filter chain LF", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"ok","chain":"in\nput","action":"accept"}]}`},
		{"filter action LF", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"ok","chain":"input","action":"acc\nept"}]}`},
		{"filter logPrefix BEL", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"ok","chain":"input","action":"accept","logPrefix":"x\u0007"}]}`},
		{"filter srcAddressList RLO", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"ok","chain":"input","action":"accept","srcAddressList":"x\u202e"}]}`},
		{"nat chain CR", `{"kind":"nat-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"ok","chain":"src\rnat","action":"masquerade"}]}`},
		{"address-list list LF", `{"kind":"address-list","page":1,"pages":1,"records":[{"list":"bl\nocked","address":"198.51.100.1","comment":"ok"}]}`},
		{"address-list address LS", `{"kind":"address-list","page":1,"pages":1,"records":[{"list":"blocked","address":"198.51.100.1\u2028","comment":"ok"}]}`},
		{"ip-address interface LF", `{"kind":"ip-address","page":1,"pages":1,"records":[{"address":"192.0.2.1/24","network":"","interface":"eth\ner1","comment":"ok"}]}`},
		{"wireguard-interface name LF", `{"kind":"wireguard-interface","page":1,"pages":1,"records":[{"name":"w\ng0","comment":"ok","publicKey":"abc","listenPort":1}]}`},
		{"dns-static name RLO", `{"kind":"dns-static","page":1,"pages":1,"records":[{"name":"safe\u202ename","address":"192.0.2.1"}]}`},
		{"unsafe comment plus unsafe chain", `{"kind":"filter-rule","page":1,"pages":1,"records":[{"ordinal":0,"comment":"a\nb","chain":"in\nput","action":"accept"}]}`},
	} {
		t.Run(c.name, func(t *testing.T) { decodeErr(t, c.body) })
	}
}

// One bad non-comment field in a later record refuses the page even when an
// earlier record's comment was merely cleaned.
func TestBadChainAfterAlteredCommentRefusesPage1632(t *testing.T) {
	decodeErr(t, `{"kind":"filter-rule","page":1,"pages":1,"records":[`+
		`{"ordinal":0,"comment":"a\nb","chain":"input","action":"accept"},`+
		`{"ordinal":1,"comment":"x","chain":"in\nput","action":"drop"}]}`)
}
