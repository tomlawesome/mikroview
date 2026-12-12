// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/engine"
)

// #1547 PROP-P4-S3: the backup carries kept config.yaml snapshots in the
// clear, so both notices must name them, not just accounts and digests.
func runBackupNoticeFollowupMisc(t *testing.T) string {
	t.Helper()
	srcDir := t.TempDir()
	definitionsPath := filepath.Join(srcDir, "definitions.json")
	defs, err := engine.OpenDefinitionsStore(definitionsPath)
	if err != nil {
		t.Fatalf("OpenDefinitionsStore: %v", err)
	}
	if err := engine.SeedShippedDefinitions(defs, engine.DefaultDetectorSettings(), engine.DefaultShippedDefaults()); err != nil {
		t.Fatalf("SeedShippedDefinitions: %v", err)
	}
	if err := defs.Flush(context.Background()); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_ENGINE_DEFINITIONS_STORE_PATH", definitionsPath)

	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	origStdout := os.Stdout
	os.Stdout = w
	code := runBackup([]string{filepath.Join(srcDir, "mikroview.backup"), "--force"})
	os.Stdout = origStdout
	_ = w.Close()
	out, _ := io.ReadAll(r)

	if code != 0 {
		t.Fatalf("runBackup = %d, want 0", code)
	}
	return string(out)
}

func TestFollowupMiscBackupSuccessNoticeNamesConfigSnapshots(t *testing.T) {
	if s := runBackupNoticeFollowupMisc(t); !strings.Contains(s, "config snapshots") {
		t.Errorf("notice %q does not name the kept config snapshots", s)
	}
}

// Guard, passes today: the existing wording stays.
func TestFollowupMiscBackupSuccessNoticeKeepsItsWording(t *testing.T) {
	s := runBackupNoticeFollowupMisc(t)
	if !strings.Contains(s, "accounts") || !strings.Contains(s, "Treat it exactly") {
		t.Errorf("notice lost its existing wording: %q", s)
	}
}

func TestFollowupMiscBackupWorldReadableRefusalNamesConfigSnapshots(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	err := writeBackup(filepath.Join(dir, "x.backup"), false, map[string][]byte{"auth": []byte(`{"users":[]}`)})
	if err == nil {
		t.Fatal("writeBackup into a world-readable directory succeeded")
	}
	if msg := err.Error(); !strings.Contains(msg, "config snapshots") {
		t.Errorf("refusal %q does not name the kept config snapshots", msg)
	}
}

// Guard, passes today.
func TestFollowupMiscBackupWorldReadableRefusalKeepsItsWording(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	err := writeBackup(filepath.Join(dir, "x.backup"), false, map[string][]byte{"auth": []byte(`{"users":[]}`)})
	if err == nil || !strings.Contains(err.Error(), "accounts") || !strings.Contains(err.Error(), "-force") {
		t.Errorf("refusal = %v, want it to keep naming accounts and -force", err)
	}
}
