// SPDX-License-Identifier: AGPL-3.0-only

// #1628: Log every rule reads a wrapped router export the way RouterOS wrote
// it, and the commands it prints quote every value so that nothing outside
// printable ASCII reaches a terminal. The wrapped export is a real 7.23.3
// one (testdata in internal/routeros/export); the expected values are the
// router's own, written out by hand.
package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

func wrappedExport1628(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../routeros/export/testdata/wrapped-7.23.3.rsc")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// post1628 posts text to the render or analyse endpoint of a fresh server
// (no push held) and returns the status and body.
func post1628(t *testing.T, path, text string, selected []int, setup func(*Server)) (int, []byte) {
	t.Helper()
	s, _ := newTestServer(t)
	if setup != nil {
		setup(s)
	}
	ts := httptest.NewServer(asUser(s.mux()))
	defer ts.Close()
	var body []byte
	if strings.HasSuffix(path, "render") {
		body, _ = json.Marshal(tuneLoggingRenderRequest{Device: "core", Export: text, Selected: selected})
	} else {
		body, _ = json.Marshal(tuneLoggingAnalyseRequest{Device: "core", Export: text})
	}
	resp := postTuneLogging(t, ts.URL, path, body)
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp.StatusCode, raw
}

func renderOK1628(t *testing.T, text string, selected []int) tuneLoggingRenderResponse {
	t.Helper()
	status, raw := post1628(t, "/api/tune-logging/render", text, selected, nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d, want 200: %s", status, raw)
	}
	var out tuneLoggingRenderResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

const exportHeader1628 = "# 2026/09/01 10:00:00 by RouterOS 7.24.1\n/ip firewall filter\n"

// TestRenderCommandQuotesNonASCII1628 is behaviour 8: the command a render
// prints for a comment with a quote, a dollar, a backslash and an e-acute is
// `[find comment="say \"hi\" \$x \\ caf\C3\A9"]`, whether the router wrote the
// e-acute as `\C3\A9` or as the character itself; the log-prefix is quoted the
// same way.
func TestRenderCommandQuotesNonASCII1628(t *testing.T) {
	t.Parallel()
	const want = `/ip firewall filter set [find comment="say \"hi\" \$x \\ caf\C3\A9"] log=yes log-prefix="X|a|"`
	for name, comment := range map[string]string{
		"as the router writes it": `say \"hi\" \$x \\ caf\C3\A9`,
		"as the character":        "say \\\"hi\\\" \\$x \\\\ café",
	} {
		t.Run(name, func(t *testing.T) {
			out := renderOK1628(t, exportHeader1628+`add action=drop chain=forward comment="`+comment+`" log=yes log-prefix="X|a|"`+"\n", []int{0})
			if out.Commands != want {
				t.Errorf("Commands:\n got  %s\n want %s", out.Commands, want)
			}
		})
	}
	t.Run("log-prefix", func(t *testing.T) {
		out := renderOK1628(t, exportHeader1628+`add action=drop chain=forward comment=x log=yes log-prefix="X|caf\C3\A9|"`+"\n", []int{0})
		if want := `/ip firewall filter set [find comment="x"] log=yes log-prefix="X|caf\C3\A9|"`; out.Commands != want {
			t.Errorf("Commands:\n got  %s\n want %s", out.Commands, want)
		}
	})
}

// TestRenderCommandForACommentWithAnEscapedNewline1628 is behaviour 7: a
// filter rule whose comment holds `\n` is accepted, and its command writes
// the line feed as `\0A`, never raw.
func TestRenderCommandForACommentWithAnEscapedNewline1628(t *testing.T) {
	t.Parallel()
	out := renderOK1628(t, exportHeader1628+`add action=drop chain=forward comment="line1\nline2" log=yes log-prefix="X|a|"`+"\n", []int{0})
	if want := `/ip firewall filter set [find comment="line1\0Aline2"] log=yes log-prefix="X|a|"`; out.Commands != want {
		t.Errorf("Commands:\n got  %s\n want %s", out.Commands, want)
	}
	if strings.ContainsAny(out.Commands, "\n\r") {
		t.Errorf("Commands holds a raw line break: %q", out.Commands)
	}
}

// TestRenderWrappedExport1628 is behaviour 1 and 2 through the endpoint: the
// rules whose comment is their own are found by it, the comment read whole
// across its wrapping, and the annotated text keeps everything outside the
// rules as it was.
func TestRenderWrappedExport1628(t *testing.T) {
	t.Parallel()
	text := wrappedExport1628(t)
	out := renderOK1628(t, text, []int{0, 6, 10, 11})
	if out.Changed != 4 {
		t.Errorf("Changed = %d, want 4", out.Changed)
	}
	for _, want := range []string{
		`[find comment="est"]`,
		`[find comment="say \"hi\" \$x \\ caf\C3\A9"]`,
		`[find comment="defconf: accept established,related, untracked"]`,
		`[find comment="a long comment that runs on past the width of one exported line so that it has to be broken somewhere in the middle"]`,
	} {
		if !strings.Contains(out.Commands, want) {
			t.Errorf("Commands = %q, want it to hold %s", out.Commands, want)
		}
	}
	if n := strings.Count(out.Commands, "\n") + 1; n != 4 {
		t.Errorf("Commands has %d lines, want 4: %q", n, out.Commands)
	}
	// The script section (the first 22 lines) is untouched.
	in, got := strings.Split(text, "\n"), strings.Split(out.Annotated, "\n")
	for i := 0; i < 22; i++ {
		if got[i] != in[i] {
			t.Fatalf("Annotated line %d = %q, want the export's %q", i+1, got[i], in[i])
		}
	}
	ex, err := export.Parse(out.Annotated)
	if err != nil {
		t.Fatalf("re-parsing Annotated: %v", err)
	}
	if len(ex.FilterRules) != 12 {
		t.Fatalf("Annotated has %d rules, want 12", len(ex.FilterRules))
	}
	if got := ex.FilterRules[11].Comment; !strings.HasSuffix(got, "broken somewhere in the middle") || strings.Contains(got, "  ") {
		t.Errorf("rule 11 comment in Annotated = %q", got)
	}
	for i, r := range ex.FilterRules {
		if want := i == 0 || i == 6 || i == 10 || i == 11; r.Log != want {
			t.Errorf("rule %d in Annotated: log = %v, want %v", i, r.Log, want)
		}
	}
}

// TestAnalyseWrappedExport1628: analyse reads the wrapped rules whole. The
// every-packet flag comes from a connection-state the router wrapped onto the
// next line (rules 0, 8 and 10); rule 7's `new` does not set it.
func TestAnalyseWrappedExport1628(t *testing.T) {
	t.Parallel()
	status, raw := post1628(t, "/api/tune-logging/analyse", wrappedExport1628(t), nil, func(s *Server) { setDeviceFirstSeen(s, 25*time.Hour) })
	if status != http.StatusOK {
		t.Fatalf("status = %d: %s", status, raw)
	}
	var out tuneLoggingAnalyseResponse
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Rules) != 12 {
		t.Fatalf("%d rules, want 12", len(out.Rules))
	}
	every := map[int]bool{0: true, 8: true, 10: true}
	for i, r := range out.Rules {
		if r.EveryPacket != every[i] {
			t.Errorf("rule %d: everyPacket = %v, want %v", i, r.EveryPacket, every[i])
		}
	}
	if got := out.Rules[3].InInterface; got != "br lan" {
		t.Errorf("rule 3 inInterface = %q, want %q", got, "br lan")
	}
	if got := out.Rules[4].InInterfaceList; got != "!LAN" {
		t.Errorf("rule 4 inInterfaceList = %q, want !LAN", got)
	}
	if got := out.Rules[6].Comment; got != "say \"hi\" $x \\ café" {
		t.Errorf("rule 6 comment = %q", got)
	}
	if out.Rules[11].Line != 44 || out.Rules[0].Line != 24 {
		t.Errorf("lines = %d and %d, want 24 and 44 (the first physical line of each statement)", out.Rules[0].Line, out.Rules[11].Line)
	}
}

// TestRenderWrappedSecretIsRefused1628: a secret whose key the router wrapped
// is refused like any other, with no part of it in the answer.
func TestRenderWrappedSecretIsRefused1628(t *testing.T) {
	t.Parallel()
	text := exportHeader1628 + "add action=drop chain=forward comment=x\n" +
		"/ppp secret\nadd name=vpn-user pass\\\n    word=\"fake-example-value\"\n"
	for _, path := range []string{"/api/tune-logging/render", "/api/tune-logging/analyse"} {
		status, raw := post1628(t, path, text, []int{0}, nil)
		if status != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400: %s", path, status, raw)
		}
		if strings.Contains(string(raw), "example") || strings.Contains(string(raw), "fake-") {
			t.Errorf("%s: the answer repeats the secret: %s", path, raw)
		}
	}
}

// TestRenderKeepsABareWord1628 is behaviour 6 through the endpoint: a word
// that is not key=value is in the annotated text, and a render step that drops
// it is caught by the logging-only check.
func TestRenderKeepsABareWord1628(t *testing.T) {
	text := exportHeader1628 + `add action=drop chain=forward !connection-bytes comment=x log=yes log-prefix="X|a|"` + "\n"
	out := renderOK1628(t, text, []int{0})
	if !strings.Contains(out.Annotated, "chain=forward !connection-bytes comment=x") {
		t.Errorf("Annotated = %q, want `!connection-bytes` kept in place", out.Annotated)
	}

	original := renderExport
	renderExport = func(ex *export.Export, selected []int, prefixFor export.LogPrefixFunc) (string, int) {
		annotated, changed := original(ex, selected, prefixFor)
		return strings.Replace(annotated, " !connection-bytes", "", 1), changed
	}
	defer func() { renderExport = original }()
	status, raw := post1628(t, "/api/tune-logging/render", text, []int{0}, nil)
	if status != http.StatusInternalServerError {
		t.Errorf("status = %d, want 500 when the render drops a word: %s", status, raw)
	}
}
