// SPDX-License-Identifier: AGPL-3.0-only

// #1529 part 1: the log-prefix decoding rule and the RouterOS quoting rule
// are each written once. These tests pin the Go side, which is the
// canonical one; frontend/src/lib/logPrefix.1529.test.ts and
// routerosQuote.1529.test.ts read the same two JSON tables and hold the
// browser to the same answers.
package routeros

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/tomlawesome/mikroview/internal/store"
)

type logPrefixCase struct {
	Prefix  string `json:"prefix"`
	Decodes bool   `json:"decodes"`
	Action  string `json:"action"`
	Label   string `json:"label"`
}

type quoteCase struct {
	In  string `json:"in"`
	Out string `json:"out"`
}

func readCases1529(t *testing.T, name string, into any) {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatalf("parse %s: %v", name, err)
	}
}

// TestStripPrefixSharedCases1529 catches a decoder that drifts from the
// shared table: a wrong action, a label that keeps text after the second
// bar, a prefix accepted without its closing bar, or one that decodes but
// is not handed back unchanged when it does not.
func TestStripPrefixSharedCases1529(t *testing.T) {
	var cases []logPrefixCase
	readCases1529(t, "log_prefix_cases.json", &cases)
	if len(cases) < 18 {
		t.Fatalf("log_prefix_cases.json has %d rows, want at least 18", len(cases))
	}
	for _, tc := range cases {
		action, label, rest := stripPrefix(tc.Prefix)
		if !tc.Decodes {
			if action != "" || label != "" || rest != tc.Prefix {
				t.Errorf("stripPrefix(%q) = (%q, %q, %q), want no action, no label and the input back unchanged", tc.Prefix, action, label, rest)
			}
			continue
		}
		if string(action) != tc.Action || label != tc.Label {
			t.Errorf("stripPrefix(%q) = (%q, %q), want (%q, %q)", tc.Prefix, action, label, tc.Action, tc.Label)
		}
	}
}

// TestQuoteScriptStringSharedCases1529 catches an escaping rule that
// drifts from the shared table: backslash, double quote and dollar each
// need a backslash in front, and nothing else changes.
func TestQuoteScriptStringSharedCases1529(t *testing.T) {
	var cases []quoteCase
	readCases1529(t, "quote_script_cases.json", &cases)
	if len(cases) < 9 {
		t.Fatalf("quote_script_cases.json has %d rows, want at least 9", len(cases))
	}
	for _, tc := range cases {
		if got := QuoteScriptString(tc.In); got != tc.Out {
			t.Errorf("QuoteScriptString(%q) = %q, want %q", tc.In, got, tc.Out)
		}
	}
}

// TestLogPrefixCodeTableRoundTrips1529 walks the logPrefixCode table
// itself, so an action added to it later is covered without anyone
// remembering to list it: each must give a non-empty prefix that fits
// maxLogPrefixLen and that stripPrefix reads back as a real action. An
// action with no code must give "" rather than a prefix that decodes to
// the wrong verdict.
func TestLogPrefixCodeTableRoundTrips1529(t *testing.T) {
	if len(logPrefixCode) == 0 {
		t.Fatal("logPrefixCode is empty; nothing to check")
	}
	for action := range logPrefixCode {
		got := LogPrefixForAction(action, "a")
		if got == "" {
			t.Errorf("LogPrefixForAction(%q) is empty, but the action is in logPrefixCode", action)
			continue
		}
		if len(got) > maxLogPrefixLen {
			t.Errorf("LogPrefixForAction(%q) = %q (%d bytes), want at most %d", action, got, len(got), maxLogPrefixLen)
		}
		decoded, label, _ := stripPrefix(got)
		if decoded == "" || decoded == store.ActionUnknown {
			t.Errorf("stripPrefix(%q) (from action %q) gave action %q, want one the parser reads", got, action, decoded)
		}
		if label == "" {
			t.Errorf("stripPrefix(%q) (from action %q) gave an empty label", got, action)
		}
	}
	for _, action := range []string{"tarpit", "no-such-action", ""} {
		if _, in := logPrefixCode[action]; in {
			t.Fatalf("test premise broken: %q is in logPrefixCode", action)
		}
		if got := LogPrefixForAction(action, "a"); got != "" {
			t.Errorf("LogPrefixForAction(%q) = %q, want \"\" for an action with no code", action, got)
		}
	}
}
