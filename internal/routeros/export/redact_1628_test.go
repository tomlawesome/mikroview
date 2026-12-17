// SPDX-License-Identifier: AGPL-3.0-only

// #1628 section 1.5: Redact removes a secret's whole value wherever the line
// broke, and Parse refuses such a value. The secret is an obvious
// placeholder; what must not survive is any run of four characters of it.
package export

import (
	"errors"
	"strings"
	"testing"
)

const fakeSecret1628 = "fake-example-value"

// leftover1628 returns a run of four characters of the secret that is still in
// out, or "". The marker comment Redact adds on line 1 is not part of the
// text being checked (it says "values removed").
func leftover1628(out string) string {
	if i := strings.Index(out, "\n"); i >= 0 && strings.HasPrefix(out, "# mikroview:") {
		out = out[i+1:]
	}
	for i := 0; i+4 <= len(fakeSecret1628); i++ {
		if frag := fakeSecret1628[i : i+4]; strings.Contains(out, frag) {
			return frag
		}
	}
	return ""
}

// wrapCases1628 is one secret written every way RouterOS may break it. The
// physical lines are joined with "\n" (and "\r\n" for the CRLF run).
var wrapCases1628 = []struct {
	name  string
	lines []string
}{
	{"quoted, after =", []string{`add name=vpn-user password=\`, `    "fake-example-value" profile=default`}},
	{"bare, after =", []string{`add name=vpn-user password=\`, `    fake-example-value profile=default`}},
	{"quoted, inside the quotes", []string{`add name=vpn-user password="fake-exa\`, `    mple-value" profile=default`}},
	{"bare, inside the value", []string{`add name=vpn-user password=fake-exa\`, `    mple-value profile=default`}},
	{"quoted, inside the key", []string{`add name=vpn-user pass\`, `    word="fake-example-value" profile=default`}},
	{"bare, inside the key", []string{`add name=vpn-user pass\`, `    word=fake-example-value profile=default`}},
	{"quoted, over three lines", []string{`add name=vpn-user password="fake\`, `    -example\`, `    -value" profile=default`}},
	{"bare, over three lines", []string{`add name=vpn-user password=fake\`, `    -example\`, `    -value profile=default`}},
	{"quoted, four lines, key and value", []string{`add name=vpn-user pass\`, `    word=\`, `    "fake-exa\`, `    mple-value" profile=default`}},
}

// TestRedactRemovesAWrappedSecretWhole1628 is behaviours 3 and 5 for Redact.
func TestRedactRemovesAWrappedSecretWhole1628(t *testing.T) {
	for _, tc := range wrapCases1628 {
		for _, form := range eol1628 {
			t.Run(tc.name+"/"+form.name, func(t *testing.T) {
				in := form.conv("/ppp secret\n" + strings.Join(tc.lines, "\n") + "\n")
				out, red := Redact(in)
				if red.Count != 1 {
					t.Errorf("Count = %d, want 1", red.Count)
				}
				if frag := leftover1628(out); frag != "" {
					t.Errorf("%q of the secret is still in the text:\n%s", frag, out)
				}
				if !strings.Contains(out, "password="+RemovedValue) {
					t.Errorf("no marker where the value was:\n%s", out)
				}
				if !strings.Contains(out, "profile=default") || !strings.Contains(out, "name=vpn-user") {
					t.Errorf("the rest of the statement was lost:\n%s", out)
				}
			})
		}
	}
}

// TestParseRefusesAWrappedSecret1628: the same texts, handed to Parse
// unredacted, are refused with a *SecretFieldError naming the key.
func TestParseRefusesAWrappedSecret1628(t *testing.T) {
	for _, tc := range wrapCases1628 {
		for _, form := range eol1628 {
			t.Run(tc.name+"/"+form.name, func(t *testing.T) {
				in := form.conv("/ppp secret\n" + strings.Join(tc.lines, "\n") + "\n")
				_, err := Parse(in)
				var sf *SecretFieldError
				if !errors.As(err, &sf) {
					t.Fatalf("Parse error = %v, want a *SecretFieldError", err)
				}
				if sf.Key != "password" {
					t.Errorf("SecretFieldError.Key = %q, want password", sf.Key)
				}
			})
		}
	}
}

// TestRedactedWrappedSecretParses1628: what Redact hands back is something
// Parse accepts, with nothing of the secret in Export.Text (the invariant
// the ingest order rests on, for a wrapped value too).
func TestRedactedWrappedSecretParses1628(t *testing.T) {
	for _, tc := range wrapCases1628 {
		in := "/ppp secret\n" + strings.Join(tc.lines, "\n") + "\n"
		out, _ := Redact(in)
		ex, err := Parse(out)
		if err != nil {
			t.Errorf("%s: Parse of the redacted copy = error %v", tc.name, err)
			continue
		}
		if frag := leftover1628(ex.Text()); frag != "" {
			t.Errorf("%s: Export.Text() still holds %q", tc.name, frag)
		}
	}
}

// TestRedactEmptyWrappedValueIsNotASecret1628: an empty value is still not a
// secret, however the line broke (passes today).
func TestRedactEmptyWrappedValueIsNotASecret1628(t *testing.T) {
	in := "/ppp secret\nadd name=vpn-user password=\\\n    \"\" profile=default\n"
	out, red := Redact(in)
	if red.Count != 0 || out != in {
		t.Errorf("Count = %d, out = %q; want 0 and the text byte for byte", red.Count, out)
	}
	if _, err := Parse(in); err != nil {
		t.Errorf("Parse = error %v, want success for an empty value", err)
	}
}

// TestRedactNothingToRemoveIsByteForByte1628: a wrapped export with no secret
// comes back exactly as it went in, marker-free, in both line endings
// (passes today).
func TestRedactNothingToRemoveIsByteForByte1628(t *testing.T) {
	for _, form := range eol1628 {
		in := form.conv(loadWrapped1628(t))
		out, red := Redact(in)
		if red.Count != 0 || red.Marker() != "" {
			t.Errorf("%s: Count = %d, Marker = %q, want none", form.name, red.Count, red.Marker())
		}
		if out != in {
			t.Errorf("%s: Redact rewrote an export with nothing to remove", form.name)
		}
	}
}

// TestRedactMarkerLinesRefersToTheReturnedText1628: the lines the marker names
// are lines of the returned text. A wrapped statement with nothing to remove
// keeps its physical lines (passes today).
func TestRedactMarkerLinesRefersToTheReturnedText1628(t *testing.T) {
	// Nothing wrapped carries a secret: line numbers are the input's, plus the marker.
	in := strings.Join([]string{
		"/ppp secret",                                  // out 2
		"add name=a service=l2tp \\",                   // out 3
		"    profile=default",                          // out 4
		`add name=b password="` + fakeSecret1628 + `"`, // out 5
	}, "\n") + "\n"
	out, red := Redact(in)
	if red.Count != 1 || len(red.Lines) != 1 || red.Lines[0] != 5 {
		t.Fatalf("Count = %d, Lines = %v, want 1 and [5]", red.Count, red.Lines)
	}
	if got := strings.Split(out, "\n")[4]; !strings.Contains(got, RemovedValue) {
		t.Errorf("line 5 of the output = %q, want the %s marker on it", got, RemovedValue)
	}
}

// TestRedactMarkerLinesAfterAWrappedSecret1628: a wrapped secret is joined onto
// one line, so the next secret is one line earlier than in the input.
func TestRedactMarkerLinesAfterAWrappedSecret1628(t *testing.T) {
	in := strings.Join([]string{
		"/ppp secret",                         // out 2
		"add name=a service=l2tp password=\\", // out 3 (two input lines)
		`    "` + fakeSecret1628 + `"`,
		`add name=b password="` + fakeSecret1628 + `"`, // out 4
	}, "\n") + "\n"
	out, red := Redact(in)
	if red.Count != 2 || len(red.Lines) != 2 || red.Lines[0] != 3 || red.Lines[1] != 4 {
		t.Fatalf("Count = %d, Lines = %v, want 2 and [3 4]", red.Count, red.Lines)
	}
	got := strings.Split(out, "\n")
	for _, n := range red.Lines {
		if !strings.Contains(got[n-1], RemovedValue) {
			t.Errorf("line %d of the output = %q, want the %s marker on it", n, got[n-1], RemovedValue)
		}
	}
	if frag := leftover1628(out); frag != "" {
		t.Errorf("%q of the secret is still in the text", frag)
	}
}
