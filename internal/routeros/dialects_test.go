// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import "testing"

func TestRowFor(t *testing.T) {
	for _, tc := range []struct {
		name        string
		version     string
		wantOK      bool
		wantDialect string
		wantNote    string
	}{
		{"the floor", "7.23", true, "a", ""},
		{"first patch of the floor", "7.23.3", true, "a", ""},
		{"last release the CHR paste refused (#1601)", "7.22.2", false, "", ""},
		{"the old floor (#1601)", "7.18", false, "", ""},
		{"between the old and new floor (#1601)", "7.20.1", false, "", ""},
		{"the release that renamed a service property", "7.24", true, "a",
			"7.24.0 was recorded as having a `find` argument-lookup bug fixed in 7.24.1. That was a misreading of #924: the bulk tagging command was missing `where`, which is a syntax error on every release tested, not a 7.24.0 defect. A real CHR 7.24 ran the push on 2026-10-01 (#1411, docs/routeros-verification-logs/7.24-push-ip-service-address.log): it is the release that renamed /ip/service's address restriction to available-from, which the push reads under either name."},
		{"read but not run", "7.24.1", true, "a", ""},
		{"newest exercised", "7.24.2", true, "a", ""},
		{"the certificate-store release", "7.24.3", true, "a",
			"7.24.3 reworked certificate handling: it adds the `SSL.com Root Certification Authority ECC` root to the built-in store, removes `GoDaddy Class 2 CA` from it (the operator-facing warning for that is the `cert-store-7.24.3` entry in Upgrades), and allows importing a cross-signed certificate without replacing the one already there. Read only, never exercised: the CHR job has no mikroview server beside it, so the CA fetch times out and the import step is parsed rather than run. Also fixes two CVEs, crypto CVE-2026-67278 and user CVE-2026-16347; neither is reachable from anything mikroview pastes, since mikroview never logs in to the router."},
		{"a channel suffix real routers send", "7.23.3 (stable)", true, "a", ""},
		{"below the floor", "7.12", false, "", ""},
		{"ahead of every row", "7.26", false, "", ""},
		{"unparseable", "not a version", false, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			row, ok := RowFor(tc.version)
			if ok != tc.wantOK {
				t.Fatalf("RowFor(%q) ok = %v, want %v", tc.version, ok, tc.wantOK)
			}
			if !ok {
				return
			}
			if row.Dialect != tc.wantDialect {
				t.Errorf("RowFor(%q).Dialect = %q, want %q", tc.version, row.Dialect, tc.wantDialect)
			}
			if row.Note != tc.wantNote {
				t.Errorf("RowFor(%q).Note = %q, want %q", tc.version, row.Note, tc.wantNote)
			}
		})
	}
}

// The contract's example table (#436) states these bounds explicitly;
// this pins Rows to them so an edit that reorders or renumbers a row
// can't drift from what the API promises without a test noticing.
func TestRowsMatchTheContract(t *testing.T) {
	want := []Row{
		{From: "7.23", To: "7.23.3", Dialect: "a", VerifiedBy: "exercised on CHR 7.23 and 7.23.3: the wizard paste enrols and lands its first push (scripts/routeros-chr-paste.sh, 2026-12-01, #1601)", Note: ""},
		{
			From: "7.24", To: "7.24", Dialect: "a", VerifiedBy: "exercised on CHR 7.24, 2026-10-01",
			Note: "7.24.0 was recorded as having a `find` argument-lookup bug fixed in 7.24.1. That was a misreading of #924: the bulk tagging command was missing `where`, which is a syntax error on every release tested, not a 7.24.0 defect. A real CHR 7.24 ran the push on 2026-10-01 (#1411, docs/routeros-verification-logs/7.24-push-ip-service-address.log): it is the release that renamed /ip/service's address restriction to available-from, which the push reads under either name.",
		},
		{From: "7.24.1", To: "7.24.1", Dialect: "a", VerifiedBy: "release notes read 2026-08-29", Note: ""},
		{From: "7.24.2", To: "7.24.2", Dialect: "a", VerifiedBy: "exercised on CHR 7.24.2, 2026-09-04", Note: ""},
		{From: "7.24.3", To: "7.24.3", Dialect: "a", VerifiedBy: "release notes read 2026-09-22",
			Note: "7.24.3 reworked certificate handling: it adds the `SSL.com Root Certification Authority ECC` root to the built-in store, removes `GoDaddy Class 2 CA` from it (the operator-facing warning for that is the `cert-store-7.24.3` entry in Upgrades), and allows importing a cross-signed certificate without replacing the one already there. Read only, never exercised: the CHR job has no mikroview server beside it, so the CA fetch times out and the import step is parsed rather than run. Also fixes two CVEs, crypto CVE-2026-67278 and user CVE-2026-16347; neither is reachable from anything mikroview pastes, since mikroview never logs in to the router."},
		{From: "7.24.4", To: "7.24.4", Dialect: "a", VerifiedBy: "exercised on CHR 7.24.4, 2026-09-22", Note: ""},
		{From: "7.24.5", To: "7.24.5", Dialect: "a", VerifiedBy: "exercised on CHR 7.24.5, 2026-10-05", Note: ""},
		{From: "7.25", To: "7.25", Dialect: "a", VerifiedBy: "exercised on CHR 7.25, 2026-10-26", Note: ""},
		{From: "7.25.1", To: "7.25.1", Dialect: "a", VerifiedBy: "exercised on CHR 7.25.1, 2026-11-09", Note: ""},
		{From: "7.25.2", To: "7.25.2", Dialect: "a", VerifiedBy: "exercised on CHR 7.25.2, 2026-11-30", Note: ""},
		{From: "7.25.3", To: "7.25.3", Dialect: "a", VerifiedBy: "exercised on CHR 7.25.3, 2026-12-27", Note: ""},
	}
	if len(Rows) != len(want) {
		t.Fatalf("Rows has %d entries, want %d", len(Rows), len(want))
	}
	for i, row := range Rows {
		if row != want[i] {
			t.Errorf("Rows[%d] = %+v, want %+v", i, row, want[i])
		}
	}
}

func TestNewestVersion(t *testing.T) {
	if got := NewestVersion(); got != "7.25.3" {
		t.Errorf("NewestVersion() = %q, want %q", got, "7.25.3")
	}
}
