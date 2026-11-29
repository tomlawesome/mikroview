// SPDX-License-Identifier: AGPL-3.0-only

package matchlog

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
)

// #1533: a file that starts with neither the match-log magic nor a torn
// header is an overwritten file. Open and Check refuse it with
// ErrNotAMatchLog, so the caller can stop the server at start, and leave
// it byte for byte as it was.
func TestOverwrittenFileIsRefusedAsNotAMatchLogAndLeftUntouched(t *testing.T) {
	content := bytes.Repeat([]byte("overwritten by something else\n"), 20)[:512]
	if bytes.HasPrefix(content, []byte(sealedMagic)) {
		t.Fatal("test file must not carry the magic")
	}
	path := filepath.Join(t.TempDir(), "matchlog.jsonl")
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}

	_, openErr := Open(path, 10, retentiontest.TestKey(t))
	if !errors.Is(openErr, ErrNotAMatchLog) {
		t.Errorf("Open: err = %v, want one matching ErrNotAMatchLog", openErr)
	}
	if checkErr := Check(path); !errors.Is(checkErr, ErrNotAMatchLog) {
		t.Errorf("Check: err = %v, want one matching ErrNotAMatchLog", checkErr)
	}

	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, content) {
		t.Error("the file changed after Open and Check; it must be left byte for byte as it was")
	}
}
