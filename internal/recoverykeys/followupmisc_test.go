// SPDX-License-Identifier: AGPL-3.0-only

package recoverykeys

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

// #1547 O1-F2: the recovery-key store must not reuse the account-creation
// wording ("create a user") for a failure that has nothing to do with users.
func TestFollowupMiscErrNotPersistedWordsRecoveryKeys(t *testing.T) {
	s, err := OpenRecovery("", filepath.Join(t.TempDir(), "pepper"))
	if err != nil {
		t.Fatal(err)
	}
	_, gerr := s.Generate()
	if !errors.Is(gerr, ErrNotPersisted) {
		t.Fatalf("Generate error = %v, want ErrNotPersisted", gerr)
	}
	msg := gerr.Error()
	for _, bad := range []string{"create a user", "a user that"} {
		if strings.Contains(msg, bad) {
			t.Errorf("error %q still carries account-creation text %q", msg, bad)
		}
	}
	if !strings.Contains(msg, "recovery") {
		t.Errorf("error %q does not mention recovery keys", msg)
	}
}

// Guard: it is still the same sentinel and still says why it refuses.
func TestFollowupMiscErrNotPersistedKeepsRefusalAndPath(t *testing.T) {
	msg := ErrNotPersisted.Error()
	if !strings.Contains(msg, "refusing") || !strings.Contains(msg, "restart") {
		t.Errorf("ErrNotPersisted = %q, want it to keep the refusal and the restart reason", msg)
	}
}
