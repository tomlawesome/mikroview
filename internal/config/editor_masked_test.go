// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"strings"
	"testing"
)

// Every way of writing a secret here is either hidden by itself or hides
// the whole file: no part of it is left in the masked text or in what is
// said about it, and the file comes back byte for byte. All values fake.
func TestMaskAndProblemsHoldNoPartOfASecret(t *testing.T) {
	values := []string{
		"FAKEPW", "FAKEPW1 # note", "FAKEPW#1", "FAKEPW: [", "'FAKE''PW'", `"FAKE\"PW # x"`, "FAKEPW\n\n\n      FAKEPW2   \n      FAKEPW3",
		"!FAKEPW", "!!FAKEPW", "! FAKEPW", "!FAKE%20PW", "!<FAKEPW> FAKEPW", "!FAKEPW {}", "!FAKEPW []", "&FAKEPW []", "!FAKE[PW]", "!FAKE'PW {}",
		"&FAKEPW", "&FAKEPW ~", "&FAKE'PW FAKEPW", "&a !!str FAKEPW", "!!str &FAKEPW FAKEPW", "!!str # note\n      FAKEPW", "&FAKEPW !FAKEPW",
		"*FAKEPW", "*FAKE'PW", "{FAKEPW: 1}", "[FAKEPW]", "FAKEPW]", "@FAKEPW", "`FAKEPW", "%FAKEPW", "\tFAKEPW",
		"!!int FAKEPW", "!!int FAKE`PW`", "!!float FAKEPW into config", "!!binary FAKEPW!", "!!timestamp FAKEPW", "!!bool 'FAKEPW'",
		"|\n      # FAKEPW\n      FAKEPW", "|2\n        FAKEPW\n      FAKEPW", ">-\n      FAKEPW\n\n      FAKEPW\n\n", "|+\n      FAKEPW\n\n\n", "| # note\n      FAKEPW",
		"FAKEPW\u00a0x", "FAKEPWé", "\"FAKE\n\n      PW\"", "\"\\\n      FAKEPW\"", "FAKEPW x",
	}
	files := map[string]string{
		"block":        "listen:\n  http: \":8080\"\nnotify:\n  smtp:\n    password: VALUE\n    host: h\n  pushover: {}\n",
		"last line":    "notify:\n  smtp:\n    password: VALUE",
		"flow":         "notify: {smtp: {password: VALUE, host: h}}\n",
		"header":       "notify:\n  webhook:\n    headers:\n      \"X: y\": VALUE\n      B: FAKEPW\n",
		"headers":      "notify:\n  webhook:\n    headers: VALUE\n",
		"explicit key": "notify:\n  smtp:\n    ? password\n    : VALUE\n",
		"binary key":   "notify:\n  smtp:\n    !!binary cGFzc3dvcmQ=: VALUE\n",
		"wrong indent": "notify:\n  smtp:\n    password: x\n   bad: VALUE\n",
		"own alias":    "base: &a\n  x: *a\nnotify: &n\n  notify: *n\n  smtp:\n    password: VALUE\n",
		"after a BOM":  "\ufeffoidc: {clientSecret: VALUE}\n",
	}
	for where, file := range files {
		for _, value := range values {
			if where == "headers" && value == "{FAKEPW: 1}" {
				continue // here that is a header's name, which is not a secret
			}
			for _, text := range []string{
				strings.Replace(file, "VALUE", value, 1),
				strings.ReplaceAll(strings.Replace(file, "VALUE", value, 1), "\n", "\r\n"),
			} {
				masked, held := MaskSecrets(text)
				said := masked
				for _, p := range ValidateMasked(masked, held) {
					said += "\n" + p.Message
				}
				carried := CarryForwardMasked(masked, "v0.7.0", held)
				said += "\n" + carried.Text
				for _, p := range carried.Problems {
					said += "\n" + p.Message
				}
				if strings.Contains(said, "FAKE") || strings.Contains(said, "PW") {
					t.Errorf("%s, %q: part of the secret is left in:\n%s", where, value, said)
				}
				if back := UnmaskSecrets(masked, held); back != text {
					t.Errorf("%s, %q: round trip\n got %q\nwant %q", where, value, back, text)
				}
			}
		}
	}
}

// The place MaskSecrets works out for these values is wrong, or a plain
// value cannot stand there. Only reading the masked text again shows it,
// and the file is then hidden as a whole.
func TestMaskHidesTheFileWhenTheMaskedTextReadsDifferently(t *testing.T) {
	for name, text := range map[string]string{
		"a line separator inside a block": "notify:\n  smtp:\n    password: >\n\u2028\n      FAKEPW\n",
		"a block at its setting's indent": "oidc:\n  clientSecret:\n  >\n\n    FAKEPW\n",
		"a tab before the closing brace":  "oidc: {clientSecret: &FAKEPW\n\t}\n",
	} {
		masked, held := MaskSecrets(text)
		if file, ok := hiddenFile(masked, held); !ok || file != text {
			t.Errorf("%s: not hidden as a whole:\n%s", name, masked)
		}
	}
}
