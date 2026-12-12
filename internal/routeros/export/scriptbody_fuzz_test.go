// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"strings"
	"testing"
)

// FuzzRedactScriptBody1633 runs the script-body cleaner over arbitrary
// scripts: it must not panic or hang, the line must keep its words, and
// a second pass must change nothing.
func FuzzRedactScriptBody1633(f *testing.F) {
	for _, seed := range []string{
		`/tool fetch url="https://mv:pw@h/x?token=t&a=1" http-header-field=("Authorization: Bearer t,X: y")`,
		`:local a {"apiKey"="k"; "user"="u"}; :global API_KEY k; :set botToken "t"`,
		`/tool fetch url="https://api.telegram.org/bot1:tok/send?chat_id=1"`,
		`password=[:pick [/x get y] 0 5] "authorization: x`,
		`password=AuthoriZAtion:)`,
		`https://u:p/q@h?api_key=`, `"\"=`, `:local`, `"x"=`, `bot1:`,
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, body string) {
		line := "add name=s1 source=" + Quote(body) + " comment=keep"
		in := "/system script\n" + line + "\n"
		out, red := Redact(in)
		again, red2 := Redact(out)
		if again != out || red2.Count != 0 {
			t.Fatalf("second pass changed the text or counted %d:\n%q\n%q", red2.Count, out, again)
		}
		// The raw, unquoted body too: no panic, and a second pass is a no-op.
		raw := "/system script\nadd source=\"" + strings.ReplaceAll(body, "\n", " ") + "\"\n"
		o, _ := Redact(raw)
		if a, r := Redact(o); a != o || r.Count != 0 {
			t.Fatalf("raw body: second pass changed the text:\n%q\n%q", o, a)
		}
		if red.Count == 0 {
			if out != in {
				t.Fatalf("nothing counted but text changed:\n%q\n%q", in, out)
			}
			return
		}
		got := strings.Split(body1633(out), "\n")
		if len(got) != 3 || len(tokenize(got[1])) != len(tokenize(line)) {
			t.Fatalf("cleaned line lost its shape:\n%q\n%q", in, out)
		}
	})
}
