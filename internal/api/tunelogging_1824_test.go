// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// unsafeRune1824 is the set internal/routeros/export refuses in a value,
// written out here so the two cannot be wrong together. A line feed is left
// out: it ends every line of a rendered export.
func unsafeRune1824(r rune) bool {
	return r != '\n' && (r < 0x20 || (r >= 0x7f && r <= 0x9f) || r == 0x2028 || r == 0x2029)
}

// render1824 posts text to the render route with rule 0 selected.
func render1824(t *testing.T, base, text string) (int, []byte) {
	t.Helper()
	body, err := json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: []int{0}})
	if err != nil {
		t.Fatal(err)
	}
	resp := postTuneLogging(t, base, "/api/tune-logging/render", body)
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, raw
}

// wantNoUnsafe1824 checks both texts the page offers for pasting.
func wantNoUnsafe1824(t *testing.T, raw []byte) {
	t.Helper()
	var out tuneLoggingRenderResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if strings.ContainsFunc(out.Annotated, unsafeRune1824) {
		t.Errorf("annotated holds a control character: %q", out.Annotated)
	}
	if strings.ContainsFunc(out.Commands, unsafeRune1824) {
		t.Errorf("commands hold a control character: %q", out.Commands)
	}
}

// TestTuneLoggingRenderHoldsNoControlChar1824: wherever in an uploaded export
// a raw control character sits, the render route refuses the export and no
// text to paste comes back.
func TestTuneLoggingRenderHoldsNoControlChar1824(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	const head = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n"
	const rule = "add action=accept chain=forward comment=\"lan to wan\"\n"
	places := []struct{ name, format string }{ // %s is the character
		{"bare word, selected rule", head + "/ip firewall filter\nadd action=accept chain=forward !a%sb comment=\"lan to wan\"\n"},
		{"quoted bare word, selected rule", head + "/ip firewall filter\nadd action=accept chain=forward \"a %s b\" comment=\"lan to wan\"\n"},
		{"continued bare word, selected rule", head + "/ip firewall filter\nadd action=accept chain=forward !a\\\n    b%sc comment=\"lan to wan\"\n"},
		{"name of a key=value word, selected rule", head + "/ip firewall filter\nadd action=accept chain=forward a%sb=c comment=\"lan to wan\"\n"},
		{"bare word, rule not selected", head + "/ip firewall filter\n" + rule + "add action=drop chain=input !a%sb\n"},
		{"bare word, another section", head + "/ip firewall nat\nadd chain=srcnat !a%sb\n/ip firewall filter\n" + rule},
		{"section header", head + "/ip address%s x\n/ip firewall filter\n" + rule},
		{"header comment", "# 2026/09/01 10:00:00 by RouterOS 7.24.1%s x\n/ip firewall filter\n" + rule},
		{"later comment", head + "/ip firewall filter\n# a%sb\n" + rule},
		{"value (passes today)", head + "/ip firewall filter\n" + rule + "add chain=input comment=\"a%sb\"\n"},
	}
	chars := []string{"\x00", "\r", "\x1b", "\x7f", "\u0085", "\u009b", string(rune(0x2028)), string(rune(0x2029))}
	for _, p := range places {
		t.Run(p.name, func(t *testing.T) {
			for _, c := range chars {
				t.Run(fmt.Sprintf("%U", []rune(c)[0]), func(t *testing.T) {
					status, raw := render1824(t, ts.URL, fmt.Sprintf(p.format, c))
					if status == http.StatusOK {
						wantNoUnsafe1824(t, raw)
					}
					if status != http.StatusBadRequest {
						t.Fatalf("status = %d, want 400", status)
					}
					if strings.ContainsFunc(string(raw), unsafeRune1824) {
						t.Errorf("refusal %q holds the raw character", raw)
					}
				})
			}
		})
	}
}

// TestTuneLoggingRenderKeepsEscapedCharsEscaped1824: written with RouterOS's
// escapes the same characters are data, and stay escaped in both texts
// (passes today).
func TestTuneLoggingRenderKeepsEscapedCharsEscaped1824(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()

	text := "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n" +
		`add action=accept chain=forward !connection-bytes "w \1B\r\n\00 w" comment="a\r\n\1B\7F\00\C2\9Bb"` + "\n"
	status, raw := render1824(t, ts.URL, text)
	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", status, raw)
	}
	wantNoUnsafe1824(t, raw)
	var out tuneLoggingRenderResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if out.Changed != 1 || !strings.Contains(out.Commands, `[find comment="a\0D\0A\1B\7F\00\C2\9Bb"]`) {
		t.Errorf("changed = %d, commands = %q, want the comment's characters escaped", out.Changed, out.Commands)
	}
}
