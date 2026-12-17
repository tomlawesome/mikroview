// SPDX-License-Identifier: AGPL-3.0-only

// #1633, second review: secrets kept inside a script's own string literals
// (Authorization headers, URL userinfo and query parameters, Telegram bot
// URLs) and under common variable spellings (apiKey, api_key, API_KEY,
// botToken, Password, array keys) are blanked too. Variable names are matched
// after normalising: case-insensitive, "_" and camelCase boundaries as "-".
// Each case: the secret goes, the text around it is byte for byte, the line
// still splits into the same words, a second pass changes nothing, and the
// count includes it. Every secret here is a placeholder.
package export

import (
	"os"
	"strings"
	"testing"
)

// escapeBody1633 writes src as docs/routeros-setup.md (step 4d) says to put a
// script inside source="...": \ becomes \\, " becomes \", $ becomes \$ and a
// line break becomes \n.
func escapeBody1633(src string) string {
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`, `$`, `\$`, "\n", `\n`)
	return r.Replace(src)
}

// checkInString1633 redacts a script whose body is pre+mid+post. The text
// pre and post must come back unchanged, mid must be replaced by something
// holding the removal marker, and none of leaks may survive.
func checkInString1633(t *testing.T, name, pre, mid, post string, leaks []string, count int) {
	t.Helper()
	in := "/system script\n" + scriptLine1633("source", pre+mid+post) + "\n"
	out, red := Redact(in)
	if red.Count != count {
		t.Errorf("%s: Count = %d, want %d", name, red.Count, count)
	}
	for _, l := range leaks {
		if strings.Contains(out, l) {
			t.Errorf("%s: secret %q survived: %q", name, l, out)
		}
	}
	lines := strings.Split(body1633(out), "\n")
	if len(lines) < 2 {
		t.Fatalf("%s: output lost its lines: %q", name, out)
	}
	line := lines[1]
	head := `add name=s1 policy=read source="` + pre
	tail := post + `" comment=keep`
	if len(line) < len(head)+len(tail) || !strings.HasPrefix(line, head) || !strings.HasSuffix(line, tail) {
		t.Errorf("%s: text around the secret changed:\ngot  %q\nwant prefix %q and suffix %q", name, line, head, tail)
		return
	}
	if middle := line[len(head) : len(line)-len(tail)]; !strings.Contains(middle, "<removed>") {
		t.Errorf("%s: the secret was not replaced by the removal marker: %q", name, middle)
	}
	inLine := scriptLine1633("source", pre+mid+post)
	if a, b := len(tokenize(inLine)), len(tokenize(line)); a != b {
		t.Errorf("%s: cleaned line has %d words, input had %d: %q", name, b, a, line)
	}
	again, red2 := Redact(out)
	if again != out || red2.Count != 0 {
		t.Errorf("%s: second pass changed the text or counted %d:\n%q\n%q", name, red2.Count, out, again)
	}
}

// Item 1: Authorization headers inside a script string, any scheme word,
// any case of the header name.
func TestRedactBlanksAuthorizationHeaderInScriptString1633(t *testing.T) {
	cases := []struct{ name, pre, mid, post, leak string }{
		{"bearer", `/tool fetch url=\"https://x.example/in\" http-header-field=(\"Authorization:`, ` Bearer TOKEN-abc123`, `\") output=none`, "TOKEN-abc123"},
		{"basic", `/tool fetch http-header-field=(\"Authorization:`, ` Basic dXNlcjpwYXNzd29yZA==`, `\") output=none`, "dXNlcjpwYXNzd29yZA"},
		{"other scheme word", `/tool fetch http-header-field=(\"Authorization:`, ` Token tok-abc123`, `\") output=none`, "tok-abc123"},
		{"lower-case header name", `/tool fetch http-header-field=(\"authorization:`, ` Bearer TOKEN-abc123`, `\") output=none`, "TOKEN-abc123"},
		{"upper-case header name", `/tool fetch http-header-field=(\"AUTHORIZATION:`, ` Bearer TOKEN-abc123`, `\") output=none`, "TOKEN-abc123"},
		{"after another header", `/tool fetch http-header-field=(\"Content-Type: application/json,Authorization:`, ` Bearer TOKEN-abc123`, `\") output=none`, "TOKEN-abc123"},
	}
	for _, tc := range cases {
		checkInString1633(t, tc.name, tc.pre, tc.mid, tc.post, []string{tc.leak}, 1)
	}
}

// The mv-push script exactly as docs/routeros-setup.md step 4c prints it,
// written into source="..." the way step 4d says: the ingest token goes and
// nothing else in the line changes.
func TestRedactMvPushScriptFromDocs1633(t *testing.T) {
	raw, err := os.ReadFile("../../../docs/routeros-setup.md")
	if err != nil {
		t.Fatal(err)
	}
	_, after, ok := strings.Cut(string(raw), "### 4c. The push script")
	if !ok {
		t.Fatal("docs/routeros-setup.md has no step 4c")
	}
	_, after, _ = strings.Cut(after, "```\n")
	block, _, _ := strings.Cut(after, "```")
	block = strings.TrimSuffix(block, "\n")
	const token = "<your ingest token>"
	i := strings.Index(block, "Authorization: Bearer "+token)
	if i < 0 {
		t.Fatalf("step 4c no longer holds the Authorization header: %q", block)
	}
	pre := escapeBody1633(block[:i+len("Authorization:")])
	mid := escapeBody1633(block[i+len("Authorization:") : i+len("Authorization: Bearer "+token)])
	post := escapeBody1633(block[i+len("Authorization: Bearer "+token):])
	checkInString1633(t, "mv-push", pre, mid, post, []string{token}, 1)
}

// Item 2: URLs inside a script string.
func TestRedactBlanksSecretsInURLInScriptString1633(t *testing.T) {
	cases := []struct {
		name, pre, mid, post, leak string
	}{
		{"userinfo password", `/tool fetch url=\"https://mv:`, `pass1234`, `@host.example/in?page=2\" output=none`, "pass1234"},
		{"token query", `/tool fetch url=\"https://host.example/in?user=mv&token=`, `tok-abc123`, `&page=2\" output=none`, "tok-abc123"},
		{"first query param", `/tool fetch url=\"https://host.example/in?token=`, `tok-abc123`, `&page=2\"`, "tok-abc123"},
		{"api_key query", `/tool fetch url=\"https://host.example/in?page=2&api_key=`, `key-abc123`, `\"`, "key-abc123"},
		{"apiKey query", `/tool fetch url=\"https://host.example/in?apiKey=`, `key-abc123`, `&page=2\"`, "key-abc123"},
		{"apikey query", `/tool fetch url=\"https://host.example/in?page=2&apikey=`, `key-abc123`, `&x=1\"`, "key-abc123"},
		{"API_KEY query", `/tool fetch url=\"https://host.example/in?API_KEY=`, `key-abc123`, `\"`, "key-abc123"},
		{"password query", `/tool fetch url=\"https://host.example/in?user=mv&password=`, `pw-abc123`, `&page=2\"`, "pw-abc123"},
		{"Password query", `/tool fetch url=\"https://host.example/in?Password=`, `pw-abc123`, `\"`, "pw-abc123"},
		{"telegram bot", `/tool fetch url=\"https://api.telegram.org/bot`, `123456789:AAH-tok_abc123`, `/sendMessage?chat_id=42&text=hi\"`, "AAH-tok_abc123"},
	}
	for _, tc := range cases {
		checkInString1633(t, tc.name, tc.pre, tc.mid, tc.post, []string{tc.leak}, 1)
	}
}

// Non-secret query parameters and plain URLs are left alone.
func TestRedactLeavesPlainURLInScriptString1633(t *testing.T) {
	for _, body := range []string{
		`/tool fetch url=\"https://host.example/in?page=2&user=mv&mode=https\" output=none`,
		`/tool fetch url=\"https://mv@host.example/in\" output=none`,
		`/tool fetch url=\"https://api.telegram.org/sendMessage?chat_id=42\" output=none`,
		`/tool fetch http-header-field=(\"Content-Type: application/json\") output=none`,
	} {
		in := "/system script\n" + scriptLine1633("source", body) + "\n"
		out, red := Redact(in)
		if out != in || red.Count != 0 {
			t.Errorf("plain script changed or counted %d:\n%q\n%q", red.Count, in, out)
		}
	}
}

// Item 3: variable names matched after normalising, and array keys.
func TestRedactBlanksNormalisedVariableNames1633(t *testing.T) {
	cases := []struct {
		name, body, want string
		count            int
		leak             string
	}{
		{":global apiKey", `:global apiKey \"abc123\"; :log info done`, `:global apiKey ` + escRemoved1633 + `; :log info done`, 1, "abc123"},
		{":local api_key", `:local api_key abc123; :log info done`, `:local api_key ` + escRemoved1633 + `; :log info done`, 1, "abc123"},
		{":local API_KEY", `:local API_KEY abc123; :log info done`, `:local API_KEY ` + escRemoved1633 + `; :log info done`, 1, "abc123"},
		{":set botToken", `:set botToken \"abc123\"; :log info done`, `:set botToken ` + escRemoved1633 + `; :log info done`, 1, "abc123"},
		{":local Password", `:local Password abc123; :log info done`, `:local Password ` + escRemoved1633 + `; :log info done`, 1, "abc123"},
		{"array keys", `:local a {\"password\"=\"hunter22\"; \"user\"=\"u\"}; :log info done`, `:local a {\"password\"=` + escRemoved1633 + `; \"user\"=\"u\"}; :log info done`, 1, "hunter22"},
		{"array key apiKey", `:local a {\"apiKey\"=\"hunter22\"; \"user\"=\"u\"}`, `:local a {\"apiKey\"=` + escRemoved1633 + `; \"user\"=\"u\"}`, 1, "hunter22"},
	}
	for _, tc := range cases {
		in := "/system script\n" + scriptLine1633("source", tc.body) + "\n"
		want := "/system script\n" + scriptLine1633("source", tc.want) + "\n"
		out, red := Redact(in)
		if red.Count != tc.count {
			t.Errorf("%s: Count = %d, want %d", tc.name, red.Count, tc.count)
		}
		if strings.Contains(out, tc.leak) {
			t.Errorf("%s: secret survived: %q", tc.name, out)
		}
		if body1633(out) != want {
			t.Errorf("%s:\ngot  %q\nwant %q", tc.name, out, want)
		}
		if again, r2 := Redact(out); again != out || r2.Count != 0 {
			t.Errorf("%s: second pass changed the text or counted %d", tc.name, r2.Count)
		}
	}
}

// Item 4: behaviour that already holds and must keep holding.
func TestRedactScriptBodyExistingBehaviourGuard1633(t *testing.T) {
	cases := []struct {
		name, body, want string
		count            int
	}{
		{":local secret name", `:local password hunter2; :log info x`, `:local password ` + escRemoved1633 + `; :log info x`, 1},
		{":global secret name", `:global password hunter2; :log info x`, `:global password ` + escRemoved1633 + `; :log info x`, 1},
		{":set secret name", `:set password hunter2; :log info x`, `:set password ` + escRemoved1633 + `; :log info x`, 1},
		{"nested brackets", `/tool fetch password=[:pick [/x get y] 0 5] mode=https`, `/tool fetch password=` + escRemoved1633 + ` mode=https`, 1},
		{"unclosed value runs to the end", `/tool fetch user=mv password=\"abc123 mode=https`, `/tool fetch user=mv password=` + escRemoved1633, 1},
		{"hex escapes", `/tool fetch user=mv pass\77ord=\22abc123\22 mode=https`, `/tool fetch user=mv pass\77ord=` + escRemoved1633 + ` mode=https`, 1},
	}
	for _, tc := range cases {
		in := "/system script\n" + scriptLine1633("source", tc.body) + "\n"
		want := "/system script\n" + scriptLine1633("source", tc.want) + "\n"
		out, red := Redact(in)
		if red.Count != tc.count || body1633(out) != want {
			t.Errorf("%s: Count = %d (want %d)\ngot  %q\nwant %q", tc.name, red.Count, tc.count, out, want)
		}
	}

	// A comment value is searched like a script body.
	in := "/ip dns\nadd name=a comment=\"psk=hunter2\"\n"
	out, red := Redact(in)
	if want := "/ip dns\nadd name=a comment=\"psk=" + escRemoved1633 + "\"\n"; body1633(out) != want || red.Count != 1 {
		t.Errorf("comment: Count = %d\ngot  %q\nwant %q", red.Count, out, want)
	}

	// A value that is not one well-formed quoted string is left alone.
	bad := "/system script\nadd name=s1 source=\"x password=abc123\\\"\n"
	if out, red := Redact(bad); out != bad || red.Count != 0 {
		t.Errorf("malformed body: Count = %d, text changed:\n%q\n%q", red.Count, bad, out)
	}
}

// Second review, item 1: a bare password value that reads like a header
// name must not eat the ")" after it, and a second pass changes nothing.
func TestRedactPasswordValueLikeHeaderKeepsBracket1633(t *testing.T) {
	in := "/system script\n" + scriptLine1633("source", `password=AuthoriZAtion:)`) + "\n"
	out, red := Redact(in)
	if red.Count != 1 {
		t.Errorf("Count = %d, want 1", red.Count)
	}
	if want := "/system script\n" + scriptLine1633("source", `password=`+escRemoved1633+`)`) + "\n"; body1633(out) != want {
		t.Errorf("got  %q\nwant %q", body1633(out), want)
	}
	again, red2 := Redact(out)
	if again != out || red2.Count != 0 {
		t.Errorf("second pass changed the text or counted %d:\n%q\n%q", red2.Count, out, again)
	}
	if a, b := strings.Count(out, "<removed>"), strings.Count(again, "<removed>"); a != b {
		t.Errorf("marker count moved from %d to %d", a, b)
	}
}

// Item 2: pass and pwd as query keys and variable names; X-Auth-Key and
// x-api-key headers inside script strings.
func TestRedactPassPwdAndKeyHeaders1633(t *testing.T) {
	cases := []struct{ name, pre, mid, post, leak string }{
		{"pass query", `/tool fetch url=\"https://host.example/in?pass=`, `pw-abc123`, `&page=2\"`, "pw-abc123"},
		{"pwd query", `/tool fetch url=\"https://host.example/in?page=2&pwd=`, `pw-abc123`, `\"`, "pw-abc123"},
		{"X-Auth-Key header", `/tool fetch http-header-field=(\"X-Auth-Key:`, ` key-abc123`, `\") output=none`, "key-abc123"},
		{"x-api-key header", `/tool fetch http-header-field=(\"x-api-key:`, ` key-abc123`, `\") output=none`, "key-abc123"},
		{"X-API-KEY header", `/tool fetch http-header-field=(\"X-API-KEY:`, ` key-abc123`, `\") output=none`, "key-abc123"},
		{"x-auth-key after another header", `/tool fetch http-header-field=(\"Accept: text/plain,x-auth-key:`, ` key-abc123`, `\")`, "key-abc123"},
	}
	for _, tc := range cases {
		checkInString1633(t, tc.name, tc.pre, tc.mid, tc.post, []string{tc.leak}, 1)
	}
	for _, name := range []string{"pass", "pwd"} {
		body := `:local ` + name + ` abc123; :log info done`
		want := `:local ` + name + ` ` + escRemoved1633 + `; :log info done`
		in := "/system script\n" + scriptLine1633("source", body) + "\n"
		out, red := Redact(in)
		if red.Count != 1 || body1633(out) != "/system script\n"+scriptLine1633("source", want)+"\n" {
			t.Errorf(":local %s: Count = %d, got %q", name, red.Count, out)
		}
	}
}

// Item 3: a layer7 pattern naming token= and password= is a pattern, not a
// secret, and stays as written.
func TestRedactLeavesLayer7RegexpAlone1633(t *testing.T) {
	in := "/ip firewall layer7-protocol\nadd name=leaky regexp=\"^.*(token=|password=).*\"\n"
	out, red := Redact(in)
	if out != in || red.Count != 0 {
		t.Errorf("layer7 pattern changed or counted %d:\n%q\n%q", red.Count, in, out)
	}
}
