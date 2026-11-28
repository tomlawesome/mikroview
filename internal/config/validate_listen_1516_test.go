// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"strings"
	"testing"
)

// Pinning tests for #1516 (collapse validateListen's three address blocks
// into checkListenAddr): same codes, keys and hint text before and after.

func listenProblem(t *testing.T, mutate func(*Config), key string) *Problem {
	t.Helper()
	c := validCfg()
	mutate(&c)
	r := c.Validate()
	for i := range r.Fatal {
		if r.Fatal[i].Key == key {
			return &r.Fatal[i]
		}
	}
	return nil
}

func TestPin1516_ValidateListenMalformedAddress(t *testing.T) {
	const hintMain = "use host:port, or :port to listen on every interface"
	cases := []struct {
		key    string
		mutate func(*Config)
		hint   string
	}{
		{"listen.http", func(c *Config) { c.Listen.HTTP = "nonsense" }, hintMain},
		{"listen.httpRedirect", func(c *Config) { c.Listen.HTTPRedirect = "nonsense" },
			"use host:port, or set it to \"\" to disable the redirect listener"},
		{"backup.listen", func(c *Config) { c.Backup.Listen = "nonsense" }, hintMain},
	}
	for _, tc := range cases {
		t.Run(tc.key, func(t *testing.T) {
			p := listenProblem(t, tc.mutate, tc.key)
			if p == nil {
				t.Fatalf("no fatal problem for %s", tc.key)
			}
			if p.Code != "CFG-0002" {
				t.Errorf("code = %s, want CFG-0002", p.Code)
			}
			if p.Message != `"nonsense" is not a valid listen address` {
				t.Errorf("message = %q", p.Message)
			}
			if p.Remediation != tc.hint {
				t.Errorf("hint = %q, want %q", p.Remediation, tc.hint)
			}
		})
	}
}

func TestPin1516_ValidateListenEmpty(t *testing.T) {
	// listen.http and backup.listen: empty is refused with CFG-0001.
	p := listenProblem(t, func(c *Config) { c.Listen.HTTP = "" }, "listen.http")
	if p == nil || p.Code != "CFG-0001" || p.Message != "is empty" ||
		!strings.HasPrefix(p.Remediation, `set an address such as ":8080" or "`) {
		t.Errorf("listen.http empty: %+v", p)
	}
	p = listenProblem(t, func(c *Config) { c.Backup.Listen = "" }, "backup.listen")
	if p == nil || p.Code != "CFG-0001" || p.Message != "is empty" ||
		p.Remediation != `set an address such as ":47022"` {
		t.Errorf("backup.listen empty: %+v", p)
	}
	// listen.httpRedirect: empty disables the listener and is accepted.
	if p := listenProblem(t, func(c *Config) { c.Listen.HTTPRedirect = "" }, "listen.httpRedirect"); p != nil {
		t.Errorf("listen.httpRedirect empty should be accepted, got %+v", p)
	}
}

func TestPin1516_ValidateListenGoodAddressesAccepted(t *testing.T) {
	c := validCfg()
	c.Listen.HTTP = ":8080"
	c.Listen.HTTPRedirect = "0.0.0.0:80"
	c.Backup.Listen = "[::1]:47022"
	for _, p := range c.Validate().Fatal {
		if p.Code == "CFG-0001" || p.Code == "CFG-0002" {
			t.Errorf("unexpected %s for %s", p.Code, p.Key)
		}
	}
}
