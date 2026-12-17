// SPDX-License-Identifier: AGPL-3.0-only

package syslog

import (
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/device"
)

// Characterisation of normaliseHost (#1531). It becomes ipscope.Canonical;
// these verdicts must not move.
func TestNormaliseHostVerdicts(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"plain v4", "192.0.2.1", "192.0.2.1"},
		{"padded v4", " 192.0.2.1 ", "192.0.2.1"},
		{"mapped v4", "::ffff:192.0.2.1", "192.0.2.1"},
		{"padded mapped v4", " ::ffff:192.0.2.1 ", "192.0.2.1"},
		{"v6 expanded form shortened", "2001:0db8:0000::1", "2001:db8::1"},
		{"zone is kept", "2001:db8::1%eth0", "2001:db8::1%eth0"},
		{"unparsable unchanged", "not-an-ip", "not-an-ip"},
		{"empty unchanged", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := normaliseHost(c.in); got != c.want {
				t.Errorf("normaliseHost(%q) = %q, want %q", c.in, got, c.want)
			}
		})
	}
}

// #1531: normaliseHost's comment says it matches device.Registry's own
// normalisation. It does not for padded text: the registry does not trim,
// so " 192.0.2.1 " keys a second source. Every spelling of one address must
// reach the same device key through the registry, with or without
// normaliseHost in front. Today the padded rows fail.
func TestSpellingsOfOneAddressResolveToOneDeviceKey(t *testing.T) {
	spellings := []string{"192.0.2.1", "::ffff:192.0.2.1", " 192.0.2.1 "}

	t.Run("declared device", func(t *testing.T) {
		r := device.NewRegistry([]config.Device{{ID: "core", Name: "Core", SourceIP: "192.0.2.1"}})
		now := time.Now()
		for _, s := range spellings {
			if got := r.Resolve(s, now); got != "core" {
				t.Errorf("Resolve(%q) = %q, want the declared device %q", s, got, "core")
			}
			if got := r.Resolve(normaliseHost(s), now); got != "core" {
				t.Errorf("Resolve(normaliseHost(%q)) = %q, want the declared device %q", s, got, "core")
			}
		}
	})

	t.Run("unattributed source", func(t *testing.T) {
		r := device.NewRegistry(nil)
		now := time.Now()
		for _, s := range spellings {
			r.Resolve(s, now)
		}
		got := r.Unattributed()
		if len(got) != 1 {
			t.Fatalf("%d sources for one address spelled %q, want 1: %+v", len(got), spellings, got)
		}
		if got[0].Address != "192.0.2.1" || got[0].Lines != uint64(len(spellings)) {
			t.Errorf("source = %+v, want Address 192.0.2.1 with %d lines", got[0], len(spellings))
		}
	})

	t.Run("same key as normaliseHost", func(t *testing.T) {
		want := normaliseHost("192.0.2.1")
		for _, s := range spellings {
			r := device.NewRegistry(nil)
			r.Resolve(s, time.Now())
			got := r.Unattributed()
			if len(got) != 1 || got[0].Address != want {
				t.Errorf("registry key for %q = %+v, want %q", s, got, want)
			}
		}
	})
}
