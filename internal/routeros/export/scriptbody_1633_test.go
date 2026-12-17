// SPDX-License-Identifier: AGPL-3.0-only

// #1633: a quoted script body (source=, on-event=, up-script=,
// down-script=) holds RouterOS commands with name=value pairs of their own.
// Every inner pair whose name is secret by isSecretKey has its value
// replaced, in both written forms, and the rest of the script is left byte
// for byte. Inside the outer quotes a bare quote would end the string, so
// the replacement is the removal marker written escaped: \"<removed>\".
// Every secret here is a placeholder.
package export

import (
	"strings"
	"testing"
)

// escRemoved1633 is RemovedValue as it must be written inside a quoted body.
const escRemoved1633 = `\"<removed>\"`

var scriptAttrs1633 = []string{"source", "on-event", "up-script", "down-script"}

var scriptCases1633 = []struct {
	name, body, want string
	count            int
}{
	{"escaped-quoted inner value",
		`/tool fetch url=\"https://x.example/in\" user=mv password=\"abc123\" mode=https`,
		`/tool fetch url=\"https://x.example/in\" user=mv password=` + escRemoved1633 + ` mode=https`, 1},
	{"unquoted inner value",
		`/tool fetch url=\"https://x.example/in\" user=mv password=abc123 mode=https`,
		`/tool fetch url=\"https://x.example/in\" user=mv password=` + escRemoved1633 + ` mode=https`, 1},
	{"unquoted inner value last in the body",
		`/tool fetch user=mv password=abc123`,
		`/tool fetch user=mv password=` + escRemoved1633, 1},
	{"two secrets in one script",
		`/tool fetch user=mv password=\"abc123\" mode=https; /interface wireguard add name=w private-key=zzz999 listen-port=1`,
		`/tool fetch user=mv password=` + escRemoved1633 + ` mode=https; /interface wireguard add name=w private-key=` + escRemoved1633 + ` listen-port=1`, 2},
	{"secret name written with a prefix",
		`/x add security.passphrase=\"abc123\" name=a`,
		`/x add security.passphrase=` + escRemoved1633 + ` name=a`, 1},
	{"public-key inside a script is not secret",
		`/interface wireguard peers add public-key=\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\" interface=wg0`,
		`/interface wireguard peers add public-key=\"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\" interface=wg0`, 0},
	{"script with no secret",
		`:log info \"backup done\"; /tool fetch url=\"https://x.example/in\" mode=https; /file remove mv-export.rsc`,
		`:log info \"backup done\"; /tool fetch url=\"https://x.example/in\" mode=https; /file remove mv-export.rsc`, 0},
}

func scriptLine1633(attr, body string) string {
	return "add name=s1 policy=read " + attr + `="` + body + `" comment=keep`
}

// Redact blanks inner secrets in every script-carrying setting, in both
// forms, and leaves everything else byte for byte.
func TestRedactBlanksSecretsInScriptBodies1633(t *testing.T) {
	for _, attr := range scriptAttrs1633 {
		for _, tc := range scriptCases1633 {
			in := "/system script\n" + scriptLine1633(attr, tc.body) + "\n"
			wantLine := scriptLine1633(attr, tc.want)
			out, red := Redact(in)
			if red.Count != tc.count {
				t.Errorf("%s / %s: Count = %d, want %d", attr, tc.name, red.Count, tc.count)
			}
			if tc.count == 0 {
				if out != in {
					t.Errorf("%s / %s: text with no secret changed:\n%q", attr, tc.name, out)
				}
				continue
			}
			if got := body1633(out); got != "/system script\n"+wantLine+"\n" {
				t.Errorf("%s / %s:\ngot  %q\nwant %q", attr, tc.name, got, wantLine)
			}
			if strings.Contains(out, "abc123") || strings.Contains(out, "zzz999") {
				t.Errorf("%s / %s: a secret survived: %q", attr, tc.name, out)
			}
			// The line must still split into the same words, so the quoted
			// body is still one value.
			if a, b := len(tokenize(scriptLine1633(attr, tc.body))), len(tokenize(wantLine)); a != b {
				t.Fatalf("test table error: %d words in, %d out", a, b)
			}
			outLine := strings.Split(body1633(out), "\n")[1]
			if a, b := len(tokenize(scriptLine1633(attr, tc.body))), len(tokenize(outLine)); a != b {
				t.Errorf("%s / %s: cleaned line has %d words, input had %d: %q", attr, tc.name, b, a, outLine)
			}
		}
	}
}

// Cleaning a cleaned script again changes nothing and counts nothing, and
// Reclean (the stored-copy pass) gives the same cleaned text as Redact.
func TestRedactScriptBodyIsRepeatableAndRecleanMatches1633(t *testing.T) {
	for _, tc := range scriptCases1633 {
		in := "/system script\n" + scriptLine1633("source", tc.body) + "\n"
		once, _ := Redact(in)
		twice, red := Redact(once)
		if twice != once || red.Count != 0 {
			t.Errorf("%s: second pass changed the text or counted %d:\n%q\n%q", tc.name, red.Count, once, twice)
		}
		rc, rred := Reclean(in)
		if body1633(rc) != body1633(once) {
			t.Errorf("%s: Reclean body %q differs from Redact body %q", tc.name, body1633(rc), body1633(once))
		}
		if (rred.Count == 0) != (tc.count == 0) {
			t.Errorf("%s: Reclean Count = %d, want %d", tc.name, rred.Count, tc.count)
		}
	}
}

// A stored copy that holds a secret in a script body, with a marker already
// on line 1 from an earlier pass, is cleaned again and the marker rebuilt.
func TestRecleanBlanksScriptBodySecretInMarkedCopy1633(t *testing.T) {
	in := "# mikroview: 1 secret values removed at ingest (lines 3)\n" +
		"/ppp secret\n" +
		"add name=vpn-user password=" + RemovedValue + "\n" +
		"/system script\n" +
		scriptLine1633("source", `/tool fetch user=mv password=\"abc123\" mode=https`) + "\n"
	out, red := Reclean(in)
	if red.Count != 1 {
		t.Errorf("Count = %d, want 1", red.Count)
	}
	if strings.Contains(out, "abc123") {
		t.Errorf("the secret survived:\n%s", out)
	}
	if !strings.HasPrefix(out, "# mikroview: 2 secret values removed at ingest or later") || strings.Count(out, "# mikroview:") != 1 {
		t.Errorf("marker not rebuilt to count 2, once:\n%s", out)
	}
	if !strings.Contains(out, `source="/tool fetch user=mv password=`+escRemoved1633+` mode=https" comment=keep`) {
		t.Errorf("script not cleaned as expected:\n%s", out)
	}
}

// The mv-backup script exactly as docs/routeros-setup.md (step 7c) prints
// it: each token placeholder goes, the rest of both lines is unchanged.
func TestRedactMvBackupScriptFromDocs1633(t *testing.T) {
	const src = `\n  /system backup save name=mv-backup dont-encrypt=yes\n  /export hide-sensitive file=mv-export\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-backup.backup dst-path=<device>.backup\n  /tool fetch mode=sftp upload=yes address=<mikroview-host> port=47022 user=<device> password=\"<token>\" src-path=mv-export.rsc dst-path=<device>.rsc\n  /file remove mv-backup.backup\n  /file remove mv-export.rsc\n`
	in := `:if ([:len [/system script find name=mv-backup]] = 0) do={ /system script add name=mv-backup policy=read,write,test,sensitive source="` + src + `" } else={ /system script set [find name=mv-backup] policy=read,write,test,sensitive source="` + src + `" }` + "\n" +
		`:if ([:len [/system scheduler find name=mv-backup]] = 0) do={ /system scheduler add name=mv-backup interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup" } else={ /system scheduler set [find name=mv-backup] interval=1d start-time=03:00:00 policy=read,write,test,sensitive on-event="/system script run mv-backup" disabled=no }` + "\n"
	want := strings.ReplaceAll(in, `password=\"<token>\"`, `password=`+escRemoved1633)
	out, red := Redact(in)
	if red.Count != 4 {
		t.Errorf("Count = %d, want 4 (two uploads in each of the two source copies)", red.Count)
	}
	if got := body1633(out); got != want {
		t.Errorf("mv-backup script not cleaned exactly:\ngot  %q\nwant %q", got, want)
	}
}
