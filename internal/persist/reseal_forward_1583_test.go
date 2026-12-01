// SPDX-License-Identifier: AGPL-3.0-only

package persist

import (
	"context"
	"errors"
	"testing"
)

// #1583: a store that loaded a legacy file before its deferred re-seal
// holds the pre-re-seal version. Its first save after Rebind is forwarded
// onto the version the re-seal wrote, so it is not refused as a conflict.
func TestSaveAfterRebindForwardsTheReSealedVersion1583(t *testing.T) {
	ctx := context.Background()
	p := legacyFixture(t, t.TempDir())
	key := testKey(t, 0x07)

	b := NewEncryptedFileBackendForPath(p, legacyLogical, "flags", key).DeferRebind()
	snap, err := b.Load(ctx)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := b.Rebind(ctx); err != nil {
		t.Fatalf("Rebind: %v", err)
	}
	if contentVersion(readFileBytes(t, p)) == snap.Version {
		t.Fatal("test setup: Rebind did not re-seal the file")
	}

	saved := `{"flags":["x"]}`
	v, err := b.Save(ctx, []byte(saved), snap.Version)
	if err != nil {
		t.Fatalf("first save after the re-seal, with the version loaded before it: %v", err)
	}
	if v != contentVersion(readFileBytes(t, p)) {
		t.Errorf("Save returned %d, not the version now on disk", v)
	}
	got, err := NewEncryptedFileBackend(p, "flags", key).WithoutRebind().Load(ctx)
	if err != nil || string(got.Payload) != saved {
		t.Fatalf("after the forwarded save: %v %q, want %q under the store-name binding", err, got.Payload, saved)
	}
}

// #1583: forwarding covers only the re-seal itself. A write by anything
// else after the re-seal still refuses a save holding the old version.
func TestSaveAfterRebindStillRefusesALaterWrite1583(t *testing.T) {
	ctx := context.Background()
	p := legacyFixture(t, t.TempDir())
	key := testKey(t, 0x07)

	b := NewEncryptedFileBackendForPath(p, legacyLogical, "flags", key).DeferRebind()
	snap, err := b.Load(ctx)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := b.Rebind(ctx); err != nil {
		t.Fatalf("Rebind: %v", err)
	}

	other := NewEncryptedFileBackend(p, "flags", key)
	cur, err := other.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	theirs := `{"flags":["theirs"]}`
	if _, err := other.Save(ctx, []byte(theirs), cur.Version); err != nil {
		t.Fatal(err)
	}

	if _, err := b.Save(ctx, []byte(`{"flags":["mine"]}`), snap.Version); !errors.Is(err, ErrConflict) {
		t.Fatalf("save holding the pre-re-seal version over another writer's save = %v, want ErrConflict", err)
	}
	if _, err := b.Save(ctx, []byte(`{"flags":["mine"]}`), cur.Version); !errors.Is(err, ErrConflict) {
		t.Fatalf("save holding the re-sealed version over another writer's save = %v, want ErrConflict", err)
	}
	got, err := other.Load(ctx)
	if err != nil || string(got.Payload) != theirs {
		t.Fatalf("the other writer's document was overwritten: %v %q", err, got.Payload)
	}
}
