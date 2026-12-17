// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/matchlog"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// #1533: start-up opens the match log through the package-level seam
// openMatchLog (default matchlog.Open). An overwritten file must come
// back as matchlog.ErrNotAMatchLog, which start-up treats as fatal like
// mustOpenStore does, rather than degrading to a server that records
// nothing.
func TestOpenMatchLogRefusesAnOverwrittenFile1533(t *testing.T) {
	path := filepath.Join(t.TempDir(), "matchlog.jsonl")
	content := []byte(strings.Repeat("x", 512))
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
	key, err := retention.NewKeyFromMaterial([]byte(strings.Repeat("k", retention.MinKeyBytes)))
	if err != nil {
		t.Fatal(err)
	}

	_, err = openMatchLog(path, 10, key)
	if !errors.Is(err, matchlog.ErrNotAMatchLog) {
		t.Fatalf("openMatchLog: err = %v, want one matching matchlog.ErrNotAMatchLog", err)
	}
	// Start-up reports it the way other refusals are reported.
	var se *persist.StartupError
	if !errors.As(err, &se) {
		t.Errorf("openMatchLog: err is %T, want it to be (or wrap) a *persist.StartupError", err)
	}
	if got, _ := os.ReadFile(path); string(got) != string(content) {
		t.Error("the file changed; it must be left as it was")
	}
}
