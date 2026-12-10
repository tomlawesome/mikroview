// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"crypto/rand"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"

	"github.com/tomlawesome/mikroview/internal/retention"
)

// mountRestoreKey writes a fresh random history key, in the format the
// installer makes, into its own folder and points MIKROVIEW_HISTORY_KEY_FILE
// at it, the way every install runs. It returns the loaded key so a test
// can open the sealed files a restore writes.
func mountRestoreKey(t *testing.T) *retention.Key {
	t.Helper()
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	keyPath := filepath.Join(t.TempDir(), "history.key")
	if err := os.WriteFile(keyPath, []byte(base64.StdEncoding.EncodeToString(raw)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MIKROVIEW_HISTORY_KEY_FILE", keyPath)
	key, err := retention.LoadKey(keyPath)
	if err != nil {
		t.Fatalf("LoadKey: %v", err)
	}
	return key
}
