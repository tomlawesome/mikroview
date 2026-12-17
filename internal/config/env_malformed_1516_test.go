// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"reflect"
	"testing"
	"time"
)

// Pinning tests for #1516 (merge applyEnv's repeated parse blocks into
// typed helpers). They describe behaviour as it is before the refactor and
// must keep passing after it: a malformed MIKROVIEW_* value is ignored
// silently -- field left at its default, no error, no panic -- and a good
// value is applied.

func TestPin1516_MalformedEnvValueIsIgnoredSilently(t *testing.T) {
	cases := []struct {
		name string
		env  string
		bad  string
		got  func(*Config) any
	}{
		{"int", "MIKROVIEW_FLAGS_PORT_SCAN_THRESHOLD", "twenty", func(c *Config) any { return c.Flags.PortScanThreshold }},
		{"int-float-text", "MIKROVIEW_FLAGS_ACTIVITY_SPIKE_THRESHOLD", "1.5", func(c *Config) any { return c.Flags.ActivitySpikeThreshold }},
		{"duration", "MIKROVIEW_FLAGS_PORT_SCAN_WINDOW", "soon", func(c *Config) any { return c.Flags.PortScanWindow }},
		{"duration-no-unit", "MIKROVIEW_STORE_RETENTION", "30", func(c *Config) any { return c.Store.Retention }},
		{"float", "MIKROVIEW_FLAGS_GLOBAL_SPIKE_MULTIPLIER", "lots", func(c *Config) any { return c.Flags.GlobalSpikeMultiplier }},
		{"bool", "MIKROVIEW_AUTH_SECURE_COOKIE", "maybe", func(c *Config) any { return c.Auth.SecureCookie }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			want := tc.got(ptrDefaults())
			t.Setenv(tc.env, tc.bad)
			cfg := defaults()
			applyEnv(&cfg) // must not panic
			if got := tc.got(&cfg); !reflect.DeepEqual(got, want) {
				t.Errorf("%s=%q changed the field to %v, want default %v", tc.env, tc.bad, got, want)
			}
		})
	}
}

func TestPin1516_GoodEnvValueIsApplied(t *testing.T) {
	t.Setenv("MIKROVIEW_FLAGS_PORT_SCAN_THRESHOLD", "30")
	t.Setenv("MIKROVIEW_FLAGS_PORT_SCAN_WINDOW", "2m")
	t.Setenv("MIKROVIEW_STORE_RETENTION", "36h")
	t.Setenv("MIKROVIEW_FLAGS_GLOBAL_SPIKE_MULTIPLIER", "6.5")
	t.Setenv("MIKROVIEW_AUTH_SECURE_COOKIE", "false") // default is true
	cfg := defaults()
	applyEnv(&cfg)
	if cfg.Flags.PortScanThreshold != 30 {
		t.Errorf("int: got %d", cfg.Flags.PortScanThreshold)
	}
	if cfg.Flags.PortScanWindow != 2*time.Minute {
		t.Errorf("duration: got %v", cfg.Flags.PortScanWindow)
	}
	if cfg.Store.Retention != 36*time.Hour {
		t.Errorf("duration: got %v", cfg.Store.Retention)
	}
	if cfg.Flags.GlobalSpikeMultiplier != 6.5 {
		t.Errorf("float: got %v", cfg.Flags.GlobalSpikeMultiplier)
	}
	if cfg.Auth.SecureCookie {
		t.Error("bool: SecureCookie should be false")
	}
}

func TestPin1516_EmptyEnvValueLeavesDefault(t *testing.T) {
	t.Setenv("MIKROVIEW_FLAGS_PORT_SCAN_THRESHOLD", "")
	t.Setenv("MIKROVIEW_AUTH_SECURE_COOKIE", "")
	want := defaults()
	cfg := defaults()
	applyEnv(&cfg)
	if cfg.Flags.PortScanThreshold != want.Flags.PortScanThreshold || cfg.Auth.SecureCookie != want.Auth.SecureCookie {
		t.Error("an empty value must leave the default alone")
	}
}

func TestPin1516_MalformedEnvThroughLoadIsNotAnError(t *testing.T) {
	t.Setenv("MIKROVIEW_FLAGS_PORT_SCAN_THRESHOLD", "twenty")
	t.Setenv("MIKROVIEW_FLAGS_PORT_SCAN_WINDOW", "soon")
	if _, err := Load("", nil); err != nil {
		t.Fatalf("Load returned an error for malformed env values: %v", err)
	}
}

func ptrDefaults() *Config { c := defaults(); return &c }
