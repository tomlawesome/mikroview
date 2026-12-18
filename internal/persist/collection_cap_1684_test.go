// SPDX-License-Identifier: AGPL-3.0-only

package persist

// #1684 review 3, finding 3: listing a collection is capped by a named
// limit (MaxCollectionKeys) well above any sane account count. Over the
// cap the listing logs and stops, rather than reading without bound. The
// tests lower the cap through collectionListCap so that a handful of
// records is "over" it.

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func lowerCollectionCap(t *testing.T, n int) *bytes.Buffer {
	t.Helper()
	prevCap, prevLog := collectionListCap, collectionLog
	var buf bytes.Buffer
	collectionListCap = n
	collectionLog = slog.New(slog.NewTextHandler(&buf, nil))
	t.Cleanup(func() { collectionListCap, collectionLog = prevCap, prevLog })
	return &buf
}

func TestCollectionListingCapIsWellAboveAnySaneAccountCount(t *testing.T) {
	if MaxCollectionKeys < 100_000 {
		t.Errorf("MaxCollectionKeys = %d, want at least 100000", MaxCollectionKeys)
	}
	if collectionListCap != MaxCollectionKeys {
		t.Errorf("the listing cap in force is %d, not MaxCollectionKeys (%d)", collectionListCap, MaxCollectionKeys)
	}
}

func TestCollectionKeysOverTheCapLogsAndStops(t *testing.T) {
	eachCollection(t, func(t *testing.T, cc collectionCase) {
		if cc.name == "memory" {
			t.Skip("memory holds only what this process put; nothing to read without bound")
		}
		ctx := context.Background()
		for i := 0; i < 6; i++ {
			if err := cc.c.Put(ctx, fmt.Sprintf("acct%02d", i), []byte("x")); err != nil {
				t.Fatal(err)
			}
		}
		buf := lowerCollectionCap(t, 3)
		keys, err := cc.c.Keys(ctx)
		if err != nil {
			t.Fatalf("Keys over the cap: %v", err)
		}
		// Directory order is unspecified, so which three come back is not
		// pinned; that exactly the cap's worth do, each a real key and none
		// twice, is.
		seen := map[string]bool{}
		for _, k := range keys {
			if seen[k] || !strings.HasPrefix(k, "acct0") {
				t.Errorf("Keys returned %q: a repeat or not a key that was put (all: %v)", k, keys)
			}
			seen[k] = true
		}
		if len(keys) != 3 {
			t.Errorf("Keys returned %d keys (%v), want exactly the cap of 3 of the 6 put", len(keys), keys)
		}
		// slog's text handler puts a timestamp (digits) on every line, so
		// match the cap inside the message, not a bare "3".
		if !strings.Contains(buf.String(), "holds more than 3 entries; listing it stopped there") {
			t.Errorf("going over the cap is not logged with the cap and that listing stopped:\n%s", buf.String())
		}
	})
}

func TestSealedDirRemoveStaleTempsOverTheCapLogsAndStops(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "records")
	c := SealedDirCollection(dir, "account_backgrounds", collectionKey(t))
	if err := c.Put(context.Background(), "acct", []byte("x")); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * time.Hour)
	for i := 0; i < 8; i++ {
		p := filepath.Join(dir, fmt.Sprintf("acct.json.tmp-%d", i))
		if err := os.WriteFile(p, []byte("t"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, old, old); err != nil {
			t.Fatal(err)
		}
	}
	buf := lowerCollectionCap(t, 3)
	n, err := c.RemoveStaleTemps(time.Hour)
	if err != nil {
		t.Fatalf("RemoveStaleTemps over the cap: %v", err)
	}
	// The cap looks at the first 3 directory entries; the record (and any
	// lock file) may be among them, so 2 or 3 temps go, never more, and the
	// rest are left on disk untouched.
	left, _ := filepath.Glob(filepath.Join(dir, "acct.json.tmp-*"))
	if n < 2 || n > 3 {
		t.Errorf("RemoveStaleTemps removed %d, want 2 or 3 (the cap is 3 entries)", n)
	}
	if len(left) != 8-n {
		t.Errorf("%d temp files left, want %d (8 minus the %d reported removed)", len(left), 8-n, n)
	}
	if len(left) < 5 {
		t.Errorf("%d temp files left; the 5 or more beyond the cap must be left alone", len(left))
	}
	if _, err := c.Load(context.Background(), "acct", 1024); err != nil {
		t.Errorf("the record itself was touched: %v", err)
	}
	if !strings.Contains(buf.String(), "holds more than 3 entries; listing it stopped there") {
		t.Errorf("going over the cap is not logged with the cap:\n%s", buf.String())
	}
}
