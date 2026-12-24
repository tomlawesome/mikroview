// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"regexp"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// #1547: setup-only mode serves on the default address when the file's
// listen or tls section could not be read; ignoredListenLine is the one
// line that tells the operator so.

func TestIgnoredListenLineSilentWhenNeitherSectionBroken(t *testing.T) {
	for name, broken := range map[string]map[string]bool{
		"nil":          nil,
		"empty":        {},
		"other only":   {"auth": true, "oidc": true},
		"whole file":   {"(whole file)": true},
		"false values": {"listen": false, "tls": false},
	} {
		if got := ignoredListenLine(broken, "https", ":8443"); got != "" {
			t.Errorf("%s: got %q, want no line", name, got)
		}
	}
}

func TestIgnoredListenLineNamesTheUnreadableSections(t *testing.T) {
	listenWord := regexp.MustCompile(`\blisten\b`)
	tlsWord := regexp.MustCompile(`(?i)\btls\b`)
	for _, tc := range []struct {
		name         string
		broken       map[string]bool
		wantListen   bool
		wantTLS      bool
		scheme, addr string
	}{
		{"listen only", map[string]bool{"listen": true}, true, false, "http", "198.51.100.7:8080"},
		{"tls only", map[string]bool{"tls": true}, false, true, "https", ":8443"},
		{"both", map[string]bool{"listen": true, "tls": true, "auth": true}, true, true, "http", ":8080"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := ignoredListenLine(tc.broken, tc.scheme, tc.addr)
			if got == "" {
				t.Fatal("no line")
			}
			if strings.Contains(got, "\n") {
				t.Errorf("want one line, got %q", got)
			}
			if !strings.Contains(got, "ignored") {
				t.Errorf("does not say the settings are ignored: %q", got)
			}
			if !strings.Contains(got, tc.addr) || !strings.Contains(got, tc.scheme) {
				t.Errorf("does not carry scheme %q and address %q: %q", tc.scheme, tc.addr, got)
			}
			if listenWord.MatchString(got) != tc.wantListen {
				t.Errorf("names listen = %v, want %v: %q", !tc.wantListen, tc.wantListen, got)
			}
			if tlsWord.MatchString(got) != tc.wantTLS {
				t.Errorf("names tls = %v, want %v: %q", !tc.wantTLS, tc.wantTLS, got)
			}
		})
	}
}

// A listen section that does not decode is reported broken and leaves the
// default address in place. (internal/config tests do not cover listen.)
func TestSetupOnlyConfigMalformedListenKeepsDefault(t *testing.T) {
	got := config.SetupOnlyConfig([]byte("listen:\n  http: [not, a, string]\nauth:\n  storePath: /data/accounts.json\n"), nil)
	if !got.Broken["listen"] {
		t.Errorf("Broken = %v, want listen", got.Broken)
	}
	if got.Broken["auth"] {
		t.Errorf("auth reported broken: %v", got.Broken)
	}
	if got.Config.Listen.HTTP != ":8080" {
		t.Errorf("Listen.HTTP = %q, want the default :8080", got.Config.Listen.HTTP)
	}
}
