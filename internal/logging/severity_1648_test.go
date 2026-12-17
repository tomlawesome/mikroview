// SPDX-License-Identifier: AGPL-3.0-only

package logging

import (
	"log/slog"
	"testing"
)

// #1648 guard: the operator-facing level words are untouched; both
// "warn" and "warning" are accepted.
func TestSetLevelAcceptsBothWarnWords1648(t *testing.T) {
	t.Cleanup(func() { SetLevel("info") })
	for _, w := range []string{"warn", "warning"} {
		SetLevel("info")
		SetLevel(w)
		if programLevel.Level() != slog.LevelWarn {
			t.Errorf("SetLevel(%q) gave %v, want warn", w, programLevel.Level())
		}
	}
}
