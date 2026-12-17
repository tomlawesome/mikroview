// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/settings"
	"github.com/tomlawesome/mikroview/internal/setup"
	"github.com/tomlawesome/mikroview/internal/suggest"
)

// #1583: the first v0.7 start on a v0.6.1 file-backend, keyed data
// directory re-seals every store file under its store name (#1450) once
// the start is committed (finishSchemaUpgrade -> Rebind). The settings,
// setup and suggestions stores each warned, at their first save after
// that, that "another process" had modified their file while the change
// was pending. No other process had. These tests follow a real start's
// order -- backendFor, the store's OpenWithBackend, finishSchemaUpgrade,
// then the store's first save -- against files sealed the way v0.6.1
// sealed them (bound to their configured path).

// conflictCounter sits between a store and its backend and counts the
// saves the backend refused with ErrConflict. A store's SaveWithRetry
// logs "modified by another process" exactly when its first Save is
// refused that way, so a refusal counted here is that warning.
type conflictCounter struct {
	persist.Backend
	mu        sync.Mutex
	conflicts int
}

func (c *conflictCounter) Save(ctx context.Context, payload []byte, expect int64) (int64, error) {
	v, err := c.Backend.Save(ctx, payload, expect)
	if errors.Is(err, persist.ErrConflict) {
		c.mu.Lock()
		c.conflicts++
		c.mu.Unlock()
	}
	return v, err
}

func (c *conflictCounter) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.conflicts
}

// sealAsV061 writes doc to path sealed the way v0.6.1 sealed every store
// file: under the state-store key, bound to the file's configured path
// rather than to the store's name.
func sealAsV061(t *testing.T, key *retention.Key, path, doc string) {
	t.Helper()
	sealed, err := key.Seal(retention.StateStoreKeyInfo, []byte(path), []byte(doc))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, sealed, 0o600); err != nil {
		t.Fatal(err)
	}
}

// v061Start is a first v0.7 start on a v0.6.1 data directory holding the
// settings, setup and suggestions files, up to the point where the start
// is committed and the files have been re-sealed.
type v061Start struct {
	key                      *retention.Key
	paths                    map[string]string
	settingsB, setupB, suggB *conflictCounter
	settingsS                *settings.Store
	setupS                   *setup.Store
	suggS                    *suggest.Store
	settingsBefore           []byte
}

func startOnV061DataDir(t *testing.T) *v061Start {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	st := &v061Start{key: testStorageKey(t), paths: map[string]string{
		"settings":    filepath.Join(dir, "settings.json"),
		"setup":       filepath.Join(dir, "setup.json"),
		"suggestions": filepath.Join(dir, "suggestions.json"),
	}}
	sealAsV061(t, st.key, st.paths["settings"], `{"store":{"maxMemoryBytes":1048576},"history":{},"backup":{}}`)
	sealAsV061(t, st.key, st.paths["setup"], `{"marks":[],"address":"192.0.2.10"}`)
	sealAsV061(t, st.key, st.paths["suggestions"], `{"candidates":[]}`)
	st.settingsBefore = readBytes(t, st.paths["settings"])

	cfg := cfgWithData(dir)
	s := &storage{cfg: cfg, key: st.key}

	open := func(name string) *conflictCounter {
		b, err := s.backendFor(ctx, name, st.paths[name])
		if err != nil || b == nil {
			t.Fatalf("backendFor(%s) = %v, %v", name, b, err)
		}
		return &conflictCounter{Backend: b}
	}
	var err error
	// The order main.go opens them in.
	st.settingsB = open("settings")
	if st.settingsS, err = settings.OpenWithBackend(st.settingsB); err != nil {
		t.Fatalf("settings: %v", err)
	}
	st.suggB = open("suggestions")
	if st.suggS, err = suggest.OpenWithBackend(st.suggB); err != nil {
		t.Fatalf("suggestions: %v", err)
	}
	st.setupB = open("setup")
	if st.setupS, err = setup.OpenWithBackend(st.setupB); err != nil {
		t.Fatalf("setup: %v", err)
	}

	// The start is committed: the deferred #1450 re-seal runs here.
	if err := s.finishSchemaUpgrade(ctx, cfg); err != nil {
		t.Fatalf("finishSchemaUpgrade: %v", err)
	}
	// Not vacuous: each file really was re-sealed under its store name,
	// so it now opens from somewhere other than its configured path.
	for name, p := range st.paths {
		moved := filepath.Join(t.TempDir(), filepath.Base(p))
		if err := os.WriteFile(moved, readBytes(t, p), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := persist.NewEncryptedFileBackend(moved, name, st.key).WithoutRebind().Load(ctx); err != nil {
			t.Fatalf("%s was not re-sealed under its store name by finishSchemaUpgrade: %v", name, err)
		}
	}
	return st
}

func readBytes(t *testing.T, p string) []byte {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Done-when 2: the first save of each store after the re-seal is not
// refused as a conflict -- the re-seal is MikroView's own write, not
// another process's -- and the save lands.
func TestFirstSaveAfterTheV061ReSealIsNotAConflict1583(t *testing.T) {
	st := startOnV061DataDir(t)

	if err := st.settingsS.SetMaxMemory(2 << 20); err != nil {
		t.Fatalf("settings save: %v", err)
	}
	if ok, err := st.setupS.SetAddress("192.0.2.20"); !ok || err != nil {
		t.Fatalf("setup save: %v %v", ok, err)
	}
	if err := st.suggS.Reset(); err != nil {
		t.Fatalf("suggestions save: %v", err)
	}

	for name, c := range map[string]*conflictCounter{
		"settings": st.settingsB, "setup": st.setupB, "suggestions": st.suggB,
	} {
		if n := c.count(); n != 0 {
			t.Errorf("%s: first save after the re-seal was refused as a conflict %d time(s) -- "+
				"the store logs \"modified by another process while this change was pending\" "+
				"although only MikroView's own re-seal wrote the file", name, n)
		}
	}

	// The saves landed and the files are still sealed under the store name.
	re, err := settings.OpenWithBackend(persist.NewEncryptedFileBackend(st.paths["settings"], "settings", st.key))
	if err != nil {
		t.Fatal(err)
	}
	if got, ok := re.MaxMemory(); !ok || got != 2<<20 {
		t.Errorf("settings after save = %d (%v), want %d", got, ok, 2<<20)
	}
	ru, err := setup.OpenWithBackend(persist.NewEncryptedFileBackend(st.paths["setup"], "setup", st.key))
	if err != nil {
		t.Fatal(err)
	}
	if got := ru.Address(); got != "192.0.2.20" {
		t.Errorf("setup address after save = %q, want 192.0.2.20", got)
	}
}

// Done-when 3: a real conflict -- another process saving between the
// store's load and its save -- is still refused, and so still warns, after
// the re-seal. Guards against a fix that silences every conflict.
func TestARealConflictAfterTheV061ReSealStillConflicts1583(t *testing.T) {
	st := startOnV061DataDir(t)
	ctx := context.Background()

	// Another process saves the settings document after the re-seal.
	other := persist.NewEncryptedFileBackend(st.paths["settings"], "settings", st.key)
	snap, err := other.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Save(ctx, []byte(`{"store":{"maxMemoryBytes":3145728},"history":{},"backup":{}}`), snap.Version); err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(readBytes(t, st.paths["settings"]), st.settingsBefore) {
		t.Fatal("the other process's save did not change the file")
	}

	if err := st.settingsS.SetMaxMemory(2 << 20); err != nil {
		t.Fatalf("settings save: %v", err)
	}
	if n := st.settingsB.count(); n == 0 {
		t.Error("a save made by another process between load and save was not refused as a conflict")
	}
}
