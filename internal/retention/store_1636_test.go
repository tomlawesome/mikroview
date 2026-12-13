// SPDX-License-Identifier: AGPL-3.0-only

package retention

import (
	"reflect"
	"testing"
	"time"
)

// appendAccepted calls s.Append and returns what it reports. Done by
// reflection so the package compiles both before and after Append
// grows its bool result (#1636): the seam is "Append(e) bool".
func appendAccepted(t *testing.T, s *Store, id uint64) bool {
	t.Helper()
	m := reflect.ValueOf(s).MethodByName("Append")
	e := reflect.ValueOf(event(id, time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)))
	out := m.Call([]reflect.Value{e})
	if len(out) != 1 || out[0].Kind() != reflect.Bool {
		t.Fatalf("Store.Append returns %d value(s), want one bool saying whether the event was accepted (#1636)", len(out))
	}
	return out[0].Bool()
}

// An open store reports that it took the event.
func TestAppendOnAnOpenStoreReportsAccepted1636(t *testing.T) {
	s := openStore(t, t.TempDir(), testKey(t))
	if !appendAccepted(t, s, 1) {
		t.Error("Append on an open store reported not accepted")
	}
}

// A closed store silently drops the event today; it must say so.
func TestAppendOnAClosedStoreReportsNotAccepted1636(t *testing.T) {
	s := openStore(t, t.TempDir(), testKey(t))
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if appendAccepted(t, s, 1) {
		t.Error("Append on a closed store reported accepted")
	}
}
