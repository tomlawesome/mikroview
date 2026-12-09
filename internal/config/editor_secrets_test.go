// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// #1547: how the config editor hides secrets and puts them back. A masked
// secret is written <<secret:KEY@ID>> (ID: eight lowercase hex digits,
// new for every value masked); a file that cannot be hidden one value at
// a time is written <<secret:file@ID>>. All secret values here are fake.

var (
	anyPlaceholder = regexp.MustCompile(`<<secret:([^>]+@[0-9a-f]{8})>>`)
	filePlaceholdr = regexp.MustCompile(`^<<secret:file@([0-9a-f]{8})>>$`)
)

// maskedRefs lists the REFs of every placeholder standing in masked, in order.
func maskedRefs(masked string) []string {
	var out []string
	for _, m := range anyPlaceholder.FindAllStringSubmatch(masked, -1) {
		out = append(out, m[1])
	}
	return out
}

func TestSecretPlaceholderIsTheReferenceInBrackets(t *testing.T) {
	if got := SecretPlaceholder("notify.smtp.password@1a2b3c4d"); got != "<<secret:notify.smtp.password@1a2b3c4d>>" {
		t.Errorf("SecretPlaceholder = %q", got)
	}
	if got := SecretPlaceholder("file@00000000"); got != "<<secret:file@00000000>>" {
		t.Errorf("SecretPlaceholder(file) = %q", got)
	}
}

func TestMaskedValuesGetAFreshEightHexIDEach(t *testing.T) {
	first, firstValues := MaskSecrets(secretsConfig)
	second, secondValues := MaskSecrets(secretsConfig)
	seen := map[string]bool{}
	for _, text := range []string{first, second} {
		refs := maskedRefs(text)
		if len(refs) != 7 {
			t.Fatalf("want 7 placeholders in the masked text, got %d:\n%s", len(refs), text)
		}
		for _, ref := range refs {
			if seen[ref] {
				t.Errorf("REF %s was used twice: an ID must be new for every value masked", ref)
			}
			seen[ref] = true
		}
	}
	for ref := range firstValues {
		if _, ok := secondValues[ref]; ok {
			t.Errorf("two separate masks share the REF %s", ref)
		}
	}
}

// pwFile wraps one value of notify.smtp.password in a file with readable
// neighbours before and after it.
func pwFile(value string) string {
	return "notify:\n  smtp:\n    host: mail.example.com\n    password: " + value + "\nlisten:\n  http: \":8080\"\n"
}

func TestMaskHidesEachSecretFormOneByOne(t *testing.T) {
	cases := []struct {
		name  string
		value string
		// parts are pieces of the value that must be gone from the masked text
		// and present in what the map recorded.
		parts []string
		exact bool // the map holds the value exactly as written
	}{
		{"plain", "FAKEPW-plain", []string{"FAKEPW-plain"}, true},
		{"double quoted", `"FAKEPW quoted # not a comment"`, []string{"FAKEPW quoted"}, true},
		{"single quoted", `'FAKEPW ''single'' quoted'`, []string{"FAKEPW"}, true},
		{"block", "|\n      FAKEPW-block-1\n      FAKEPW-block-2", []string{"FAKEPW-block-1", "FAKEPW-block-2"}, false},
		{"value on the next line", "\n      FAKEPW-next-line", []string{"FAKEPW-next-line"}, false},
		{"double quoted over two lines", "\"FAKEPW-dq-1\n      FAKEPW-dq-2\"", []string{"FAKEPW-dq-1", "FAKEPW-dq-2"}, false},
		{"single quoted over two lines", "'FAKEPW-sq-1\n      FAKEPW-sq-2'", []string{"FAKEPW-sq-1", "FAKEPW-sq-2"}, false},
		{"plain over two lines", "FAKEPW-pl-1\n      FAKEPW-pl-2", []string{"FAKEPW-pl-1", "FAKEPW-pl-2"}, false},
		{"double quoted with a continuation", "\"FAKEPW-co-1 \\\n      FAKEPW-co-2\"", []string{"FAKEPW-co-1", "FAKEPW-co-2"}, false},
		{"str tag", "!!str FAKEPW-tag", []string{"FAKEPW-tag"}, true},
		{"binary tag", "!!binary RkFLRVBXLWI=", []string{"RkFLRVBX"}, true},
		{"null tag", "!!null FAKEPW-null", []string{"FAKEPW-null"}, true},
		{"anchor", "&pw FAKEPW-anchor", []string{"FAKEPW-anchor"}, true},
		{"tag before a quoted value", `!!str "FAKEPW-tq"`, []string{"FAKEPW-tq"}, true},
		{"anchor before a quoted value", `&pw "FAKEPW-aq"`, []string{"FAKEPW-aq"}, true},
		{"tag before a block value", "!!str |\n      FAKEPW-tb-1\n      FAKEPW-tb-2", []string{"FAKEPW-tb-1", "FAKEPW-tb-2"}, false},
		{"anchor before a block value", "&pw |\n      FAKEPW-ab-1\n      FAKEPW-ab-2", []string{"FAKEPW-ab-1", "FAKEPW-ab-2"}, false},
		{"bare tag", "!FAKEPW1", []string{"FAKEPW1"}, true},
		{"bare anchor", "&FAKEPW1", []string{"FAKEPW1"}, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			text := pwFile(c.value)
			masked, values := MaskSecrets(text)
			if strings.Contains(masked, "FAKEPW") || strings.Contains(masked, "RkFLRVBX") {
				t.Fatalf("a part of the value is still in the masked text:\n%s", masked)
			}
			if filePlaceholdr.MatchString(masked) {
				t.Fatalf("hidden as a whole file, want this form hidden by itself:\n%s", masked)
			}
			refs := maskedRefs(masked)
			if len(refs) != 1 || !strings.HasPrefix(refs[0], "notify.smtp.password@") {
				t.Fatalf("placeholders = %v, want exactly one for notify.smtp.password:\n%s", refs, masked)
			}
			// The rest of the file stays readable.
			for _, kept := range []string{"    host: mail.example.com\n", "listen:\n  http: \":8080\"\n"} {
				if !strings.Contains(masked, kept) {
					t.Errorf("masked text lost %q:\n%s", kept, masked)
				}
			}
			if len(values) != 1 {
				t.Fatalf("values = %v, want one entry", values)
			}
			got := values[refs[0]]
			for _, p := range c.parts {
				if !strings.Contains(got, p) {
					t.Errorf("the recorded value %q lacks %q", got, p)
				}
			}
			if c.exact && got != c.value {
				t.Errorf("recorded value = %q, want exactly as written %q", got, c.value)
			}
			if back := UnmaskSecrets(masked, values); back != text {
				t.Errorf("round trip is not byte for byte:\n got %q\nwant %q", back, text)
			}
		})
	}
}

func TestMaskGivesEachDuplicateKeyItsOwnReference(t *testing.T) {
	cases := []struct{ name, text, key string }{
		{"same key twice", "notify:\n  smtp:\n    password: FAKEPW-1\n    password: FAKEPW-2\n", "notify.smtp.password"},
		{"parent repeated", "notify:\n  smtp:\n    password: FAKEPW-1\n  smtp:\n    password: FAKEPW-2\n", "notify.smtp.password"},
		{"top level repeated", "notify:\n  smtp:\n    password: FAKEPW-1\nnotify:\n  smtp:\n    password: FAKEPW-2\n", "notify.smtp.password"},
		{"header name repeated", "notify:\n  webhook:\n    headers:\n      X-Dup: FAKEPW-1\n      X-Dup: FAKEPW-2\n", "notify.webhook.headers.X-Dup"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			masked, values := MaskSecrets(c.text)
			if strings.Contains(masked, "FAKEPW") {
				t.Fatalf("a duplicate was not hidden:\n%s", masked)
			}
			refs := maskedRefs(masked)
			if len(refs) != 2 || refs[0] == refs[1] {
				t.Fatalf("placeholders = %v, want two different ones", refs)
			}
			for i, want := range []string{"FAKEPW-1", "FAKEPW-2"} {
				if !strings.HasPrefix(refs[i], c.key+"@") || values[refs[i]] != want {
					t.Errorf("occurrence %d: %s = %q, want key %s and value %q", i+1, refs[i], values[refs[i]], c.key, want)
				}
			}
			if back := UnmaskSecrets(masked, values); back != c.text {
				t.Errorf("round trip is not byte for byte:\n%s", back)
			}
		})
	}
}

func TestMaskHidesAWholeFileThatCannotBeHiddenValueByValue(t *testing.T) {
	cases := []struct{ name, text string }{
		{"does not parse, holds a secret", "notify:\n  smtp:\n    password: FAKEPW-1\n  bad: [\n"},
		{"does not parse, no obvious secret", "listen: [\n"},
		{"secret is an alias", "x-pw: &p FAKEPW-1\nnotify:\n  smtp:\n    password: *p\n"},
		{"reached through an alias", "base: &b\n  password: FAKEPW-1\nnotify:\n  smtp: *b\n"},
		{"reached through a merge", "base: &b\n  password: FAKEPW-1\nnotify:\n  smtp:\n    <<: *b\n    host: mail.example.com\n"},
		{"anchor on a secret that is referred to", "notify:\n  smtp:\n    password: &p FAKEPW-1\n    host: *p\n"},
		{"two documents", "---\nlisten: {}\n---\nnotify:\n  smtp:\n    password: FAKEPW-1\n"},
		{"list where a string belongs", "notify:\n  smtp:\n    password:\n      - FAKEPW-1\n"},
		{"map where a string belongs", "notify:\n  smtp:\n    password:\n      k: FAKEPW-1\n"},
		{"scalar at the headers", "notify:\n  webhook:\n    headers: FAKEPW-1\n"},
		{"list at the headers", "notify:\n  webhook:\n    headers:\n      - FAKEPW-1\n"},
		{"list as a header value", "notify:\n  webhook:\n    headers:\n      Authorization:\n        - FAKEPW-1\n"},
		{"map as a header value", "notify:\n  webhook:\n    headers:\n      Authorization:\n        k: FAKEPW-1\n"},
		{"byte order mark on the line", "notify:\n  smtp:\n    password: FAKEPW-1 \ufeff\n"},
		{"lone carriage return", "notify:\n  smtp:\n    password: FAKEPW-1\r    host: mail.example.com\n"},
		{"next-line character", "notify:\n  smtp:\n    password: FAKEPW-1\u0085\n"},
		{"line separator", "notify:\n  smtp:\n    password: FAKEPW-1\u2028\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			masked, values := MaskSecrets(c.text)
			m := filePlaceholdr.FindStringSubmatch(masked)
			if m == nil {
				t.Fatalf("masked = %q, want exactly <<secret:file@ID>> and no newline", masked)
			}
			if len(values) != 1 || values["file@"+m[1]] != c.text {
				t.Fatalf("values = %q, want one entry, file@%s, holding the whole input byte for byte", values, m[1])
			}
			ph := masked
			if got := UnmaskSecrets(ph, values); got != c.text {
				t.Errorf("unmasking the file placeholder = %q, want the file", got)
			}
			if got := UnmaskSecrets(" \n"+ph+"\n\n", values); got != c.text {
				t.Errorf("surrounding whitespace should not matter: got %q", got)
			}
			// Anything around the placeholder makes it literal.
			for _, around := range []string{"# note\n" + ph, ph + "\nlisten: {}\n", "x" + ph} {
				if got := UnmaskSecrets(around, values); got != around {
					t.Errorf("%q was changed to %q: a file placeholder with anything around it stays literal", around, got)
				}
			}
			if got := UnmaskSecrets(ph, map[string]string{}); got != ph {
				t.Errorf("a file placeholder with no value was changed: %q", got)
			}
		})
	}
}

func TestMaskLeavesAlone(t *testing.T) {
	cases := []struct{ name, text string }{
		{"empty file", ""},
		{"only comments", "# FAKEPW1 is not a setting\n# password: FAKEPW1\n"},
		{"empty value", "notify:\n  smtp:\n    password:\n"},
		{"tilde", "notify:\n  smtp:\n    password: ~\n"},
		{"null", "notify:\n  smtp:\n    password: null\n"},
		{"empty headers", "notify:\n  webhook:\n    headers: {}\n"},
		{"path settings", "tls:\n  keyFile: /etc/mikroview/certs/tls.key\nhistory:\n  keyFile: /etc/mikroview/keys/history.key\n"},
		{"a comment where a value would be", "notify:\n  smtp:\n    password: #FAKEPW1\n"},
		{"commented-out setting", "notify:\n  smtp:\n    # password: FAKEPW1\n    host: mail.example.com\n"},
		{"unknown key", "notify:\n  smtp:\n    Password: FAKEPW1\n"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			masked, values := MaskSecrets(c.text)
			if masked != c.text {
				t.Errorf("text changed: %q", masked)
			}
			if values == nil || len(values) != 0 {
				t.Errorf("values = %#v, want an empty, non-nil map", values)
			}
		})
	}
}

func TestMaskLeavesAPlaceholderStandingAsAValue(t *testing.T) {
	masked, _ := MaskSecrets(secretsConfig)
	again, values := MaskSecrets(masked)
	if again != masked {
		t.Errorf("masking masked text changed it:\n%s", again)
	}
	if values == nil || len(values) != 0 {
		t.Errorf("values = %#v, want an empty, non-nil map: a placeholder standing as a value has no entry", values)
	}
}

func TestHeaderNamesAreWrittenIntoTheKeyEscaped(t *testing.T) {
	cases := []struct{ name, yamlName, keyName string }{
		{"plus", `X+Auth`, `X+Auth`},
		{"hash", `X#y`, `X#y`},
		{"bang", `X!y`, `X!y`},
		{"space", `"X Y"`, `X%20Y`},
		{"space and hash", `"X #y"`, `X%20#y`},
		{"angle brackets", `"X>>"`, `X%3E%3E`},
		{"percent", `"X%2BAuth"`, `X%252BAuth`},
		{"at sign", `"X@y"`, `X%40y`},
		{"non-ASCII", "\"X\u00e9\"", `X%C3%A9`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			text := "notify:\n  webhook:\n    url: https://hooks.example.com/x\n    headers:\n      Authorization: FAKE-I\n      " + c.yamlName + ": FAKE-H\n"
			masked, values := MaskSecrets(text)
			if strings.Contains(masked, "FAKE-") {
				t.Fatalf("a header value was left in the text:\n%s", masked)
			}
			want := "notify.webhook.headers." + c.keyName
			re := regexp.MustCompile(`<<secret:` + regexp.QuoteMeta(want) + `@([0-9a-f]{8})>>`)
			m := re.FindStringSubmatch(masked)
			if m == nil {
				t.Fatalf("no placeholder for %s:\n%s", want, masked)
			}
			if values[want+"@"+m[1]] != "FAKE-H" {
				t.Errorf("value for %s@%s = %q, want FAKE-H", want, m[1], values[want+"@"+m[1]])
			}
			auth := regexp.MustCompile(`<<secret:notify\.webhook\.headers\.Authorization@[0-9a-f]{8}>>`)
			if !auth.MatchString(masked) {
				t.Errorf("Authorization, beside it, was not masked under its own name:\n%s", masked)
			}
			if len(values) != 2 {
				t.Errorf("values = %v, want two entries", values)
			}
			if back := UnmaskSecrets(masked, values); back != text {
				t.Errorf("round trip is not byte for byte:\n%s", back)
			}
		})
	}
}

func TestHeaderNamesThatDifferOnlyByEscapingDoNotCollide(t *testing.T) {
	text := "notify:\n  webhook:\n    headers:\n      X+Auth: FAKE-H\n      \"X%2BAuth\": FAKE-J\n      Authorization: FAKE-I\n"
	masked, values := MaskSecrets(text)
	if strings.Contains(masked, "FAKE-") {
		t.Fatalf("a header value was left in the text:\n%s", masked)
	}
	refs := maskedRefs(masked)
	if len(refs) != 3 || len(values) != 3 {
		t.Fatalf("refs = %v, values = %v, want three of each", refs, values)
	}
	got := map[string]string{}
	for _, r := range refs {
		got[strings.SplitN(r, "@", 2)[0]] = values[r]
	}
	want := map[string]string{
		"notify.webhook.headers.X+Auth":        "FAKE-H",
		"notify.webhook.headers.X%252BAuth":    "FAKE-J",
		"notify.webhook.headers.Authorization": "FAKE-I",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("keys and values = %v, want %v", got, want)
	}
	if back := UnmaskSecrets(masked, values); back != text {
		t.Errorf("round trip is not byte for byte:\n%s", back)
	}
}

func TestUnmaskNeedsTheReferenceItHolds(t *testing.T) {
	masked, values := MaskSecrets(secretsConfig)
	smtp := SecretPlaceholder(refFor(t, masked, "notify.smtp.password"))

	cases := []struct {
		name   string
		text   string
		values map[string]string
		keep   string // must still stand, literally, in the result
		gone   string // must not appear: the value that must not come back
	}{
		{"a reference the map does not hold", strings.Replace(masked, smtp, "<<secret:notify.smtp.password@deadbeef>>", 1), values,
			"password: <<secret:notify.smtp.password@deadbeef>>", "quoted pass"},
		{"the old form with no ID", strings.Replace(masked, smtp, "<<secret:notify.smtp.password>>", 1),
			map[string]string{"notify.smtp.password": `"quoted pass # not a comment"`},
			"password: <<secret:notify.smtp.password>>", "quoted pass"},
		{"inside double quotes", strings.Replace(masked, smtp, `"`+smtp+`"`, 1), values, `password: "` + smtp + `"`, "quoted pass"},
		{"inside single quotes", strings.Replace(masked, smtp, `'`+smtp+`'`, 1), values, `password: '` + smtp + `'`, "quoted pass"},
		{"in a comment only", strings.Replace(masked, "password: "+smtp, "password: x # "+smtp, 1), values, "# " + smtp, "quoted pass"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := UnmaskSecrets(c.text, c.values)
			if !strings.Contains(got, c.keep) {
				t.Errorf("the placeholder did not stay literal:\n%s", got)
			}
			if strings.Contains(got, c.gone) {
				t.Errorf("a value came back where it must not:\n%s", got)
			}
		})
	}
}

func TestUnmaskWillNotMoveAReferenceToAnotherSetting(t *testing.T) {
	masked, values := MaskSecrets(secretsConfig)
	smtp := SecretPlaceholder(refFor(t, masked, "notify.smtp.password"))
	// The same REF, put at the other secret setting, with a valid REF of
	// its own beside it.
	other := strings.Replace(masked, SecretPlaceholder(refFor(t, masked, "notify.pushover.user")), smtp, 1)
	got := UnmaskSecrets(other, values)
	if !strings.Contains(got, "user: "+smtp) {
		t.Errorf("a REF under a different setting than its KEY did not stay literal:\n%s", got)
	}
	if n := strings.Count(got, "quoted pass"); n != 1 {
		t.Errorf("the password came back %d times, want once, at its own setting:\n%s", n, got)
	}
}

func TestSecretPlaceholdersListsKeysNotIDs(t *testing.T) {
	cases := []struct {
		name string
		text string
		want []string
	}{
		{"new form, sorted, no repeats", "a: <<secret:b.key@1234abcd>>\nc: <<secret:a.key@aaaaaaaa>>\nd: <<secret:a.key@bbbbbbbb>>\n", []string{"a.key", "b.key"}},
		{"old form", "a: <<secret:oidc.clientSecret>>\n", []string{"oidc.clientSecret"}},
		{"new and old together", "a: <<secret:z.key>>\nb: <<secret:z.key@1234abcd>>\nc: <<secret:a.key>>\n", []string{"a.key", "z.key"}},
		{"missing the closing brackets", "a: <<secret:notify.smtp.password@1234abcd>\n", []string{"notify.smtp.password"}},
		{"a file placeholder", "<<secret:file@1234abcd>>", []string{"file"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := SecretPlaceholders(c.text); !reflect.DeepEqual(got, c.want) {
				t.Errorf("SecretPlaceholders = %v, want %v", got, c.want)
			}
		})
	}
	if got := SecretPlaceholders("listen: {}\n"); len(got) != 0 {
		t.Errorf("text with no placeholder gave %v", got)
	}
}
