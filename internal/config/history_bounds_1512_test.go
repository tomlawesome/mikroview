// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// historyDaysWarnings is every warning raised against history.days.
func historyDaysWarnings(ps []Problem) []Problem {
	var out []Problem
	for _, p := range ps {
		if p.Key == "history.days" {
			out = append(out, p)
		}
	}
	return out
}

// A days figure above the cap that is already in force is honoured, never
// clamped (#1512, owner 2026-11-27): upgrading must not delete history an
// install asked to keep. It is warned about, once, and left alone.
func TestHistoryDaysAboveTheCapWarnsWithoutClamping(t *testing.T) {
	c := validCfg()
	c.History.Days = 1000

	r := c.Validate()

	if len(r.Fatal) != 0 {
		t.Errorf("an over-cap days figure must not be fatal: %v", codes(r.Fatal))
	}
	ws := historyDaysWarnings(r.Warnings)
	if len(ws) != 1 {
		t.Fatalf("history.days: 1000 raised %d warnings on history.days (%v), want exactly 1", len(ws), codes(r.Warnings))
	}
	if !strings.HasPrefix(ws[0].Code, "CFG-") {
		t.Errorf("the warning's code is %q, want a CFG code", ws[0].Code)
	}
	if !strings.Contains(ws[0].Message, "365") {
		t.Errorf("the warning does not name the cap 365: %q", ws[0].Message)
	}
	if c.History.Days != 1000 {
		t.Errorf("history.days was changed to %d, want it left at 1000", c.History.Days)
	}
}

// The same, end to end from config.yaml: what is loaded is what was
// written.
func TestHistoryDaysAboveTheCapLoadsAsWritten(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "c.yaml")
	body := "history:\n  keyFile: /run/secrets/mikroview-history.key\n  days: 1000\n"
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, res, err := LoadWithProblems(p, nil)
	if err != nil {
		t.Fatalf("an over-cap history.days must load, got %v", err)
	}
	if cfg.History.Days != 1000 {
		t.Errorf("history.days loaded as %d, want 1000", cfg.History.Days)
	}
	ws := historyDaysWarnings(res.Warnings)
	if len(ws) != 1 {
		t.Fatalf("loading history.days: 1000 raised %d warnings on history.days, want 1: %v", len(ws), codes(res.Warnings))
	}
	if !strings.Contains(ws[0].Message, "365") {
		t.Errorf("the warning does not name the cap 365: %q", ws[0].Message)
	}
}

// The cap itself is allowed: 365 days is what the slider's right-hand end
// means, not an over-cap value.
func TestHistoryDaysAtTheCapDoesNotWarn(t *testing.T) {
	c := validCfg()
	c.History.Days = 365

	r := c.Validate()

	if ws := historyDaysWarnings(r.Warnings); len(ws) != 0 {
		t.Errorf("history.days: 365 raised warnings %v, want none", codes(ws))
	}
	if c.History.Days != 365 {
		t.Errorf("history.days = %d, want 365", c.History.Days)
	}
}

// Below the floor is unchanged by #1512: fewer than one day is a mistake,
// the default of 30 is applied and the operator is told.
func TestHistoryDaysBelowTheFloorFallsBackToThirty(t *testing.T) {
	for _, days := range []int{0, -5} {
		c := validCfg()
		c.History.Days = days

		r := c.Validate()

		ws := historyDaysWarnings(r.Warnings)
		if len(ws) != 1 {
			t.Fatalf("history.days: %d raised %d warnings on history.days, want 1", days, len(ws))
		}
		if ws[0].Applied == "" {
			t.Errorf("history.days: %d: no Applied value, so the substitution is unreported", days)
		}
		if c.History.Days != 30 {
			t.Errorf("history.days: %d became %d, want 30", days, c.History.Days)
		}
	}
}
