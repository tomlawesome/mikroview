// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
)

// The stores are only ever written sealed. A restore with no history key
// mounted refuses before it writes anything, whenever the backup carries a
// store that would be written as a document.

// captureStderr returns what fn wrote to standard output and standard
// error. The server's logger holds the original file, so the capture swaps
// the file descriptors themselves.
func captureStderr(t *testing.T, fn func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := map[int]int{}
	for _, fd := range []int{1, 2} {
		dup, err := syscall.Dup(fd)
		if err != nil {
			t.Fatal(err)
		}
		saved[fd] = dup
		if err := syscall.Dup3(int(w.Fd()), fd, 0); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan string, 1)
	go func() {
		b, _ := io.ReadAll(r)
		done <- string(b)
	}()
	func() {
		defer func() {
			for fd, dup := range saved {
				_ = syscall.Dup3(dup, fd, 0)
				syscall.Close(dup)
			}
			w.Close()
		}()
		fn()
	}()
	select {
	case s := <-done:
		return s
	case <-time.After(10 * time.Second):
		t.Fatal("standard error was not drained")
		return ""
	}
}

type fileState struct {
	data []byte
	mode fs.FileMode
	dir  bool
}

// treeState records every file and folder under dir, with bytes and mode.
func treeState(t *testing.T, dir string) map[string]fileState {
	t.Helper()
	out := map[string]fileState{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		if rel == "." {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		st := fileState{mode: info.Mode(), dir: d.IsDir()}
		if !d.IsDir() {
			if st.data, err = os.ReadFile(p); err != nil {
				return err
			}
		}
		out[rel] = st
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func requireSameTree(t *testing.T, what string, before, after map[string]fileState) {
	t.Helper()
	for name, b := range before {
		a, ok := after[name]
		if !ok {
			t.Errorf("%s: %s is gone", what, name)
			continue
		}
		if a.mode != b.mode || a.dir != b.dir || !bytes.Equal(a.data, b.data) {
			t.Errorf("%s: %s changed (mode %v -> %v)", what, name, b.mode, a.mode)
		}
	}
	for name := range after {
		if _, ok := before[name]; !ok {
			t.Errorf("%s: %s is new", what, name)
		}
	}
}

// noKeyTarget points every restore path at a fresh folder and mounts no
// key. The folder holds the accounts store and, beside it, the config
// snapshots and the restore marker.
func noKeyTarget(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("MIKROVIEW_CONFIG", "")
	t.Setenv("MIKROVIEW_POSTGRES_DSN_FILE", "")
	t.Setenv("MIKROVIEW_HISTORY_KEY_FILE", "")
	t.Setenv("MIKROVIEW_AUTH_STORE_PATH", filepath.Join(dir, "users.json"))
	t.Setenv("MIKROVIEW_ENTITIES_STORE_PATH", filepath.Join(dir, "entities.json"))
	t.Setenv("MIKROVIEW_HOSTS_STORE_PATH", filepath.Join(dir, "hosts.json"))
	t.Setenv("MIKROVIEW_DROPLIST_STORE_PATH", filepath.Join(dir, "droplist.json"))
	t.Setenv("MIKROVIEW_PREFS_STORE_PATH", filepath.Join(dir, "preferences.json"))
	t.Setenv("MIKROVIEW_ENGINE_DEFINITIONS_STORE_PATH", filepath.Join(dir, "definitions.json"))
	t.Setenv("MIKROVIEW_BACKUP_VAULT_DIR", filepath.Join(dir, "vault"))
	return dir
}

func makeBackup(t *testing.T, stores map[string][]byte) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "mikroview.backup")
	if err := writeBackup(p, true, stores); err != nil {
		t.Fatalf("writeBackup: %v", err)
	}
	return p
}

func requireKeyRefusal(t *testing.T, args []string, logOut string) {
	t.Helper()
	var errLines []string
	for _, l := range strings.Split(logOut, "\n") {
		if strings.Contains(l, "ERROR") {
			errLines = append(errLines, l)
		}
	}
	if len(errLines) != 1 {
		t.Fatalf("restore %v logged %d Error lines, want exactly 1:\n%s", args, len(errLines), logOut)
	}
	line := errLines[0]
	for _, want := range []string{"history.keyFile", "sealed", "mount", "again"} {
		if !strings.Contains(line, want) {
			t.Errorf("the refusal %q lacks %q", line, want)
		}
	}
	if end := strings.TrimRight(line, "\" .\t\r"); !strings.HasSuffix(end, "Nothing has been changed") {
		t.Errorf("the refusal does not end with %q: %q", "Nothing has been changed", line)
	}
}

func TestRestoreWithNoKeyIsRefusedAndWritesNothing(t *testing.T) {
	stores := map[string]map[string][]byte{
		"auth":               {"auth": []byte(`{"users":[]}`)},
		"entities":           {"entities": []byte(`{"entities":[]}`)},
		"hosts":              {"hosts": []byte(`{"hosts":[]}`)},
		"droplist":           {"droplist": []byte(`{"entries":[]}`)},
		"prefs":              {"prefs": []byte(`{"records":{}}`)},
		"definitions":        {"definitions": []byte(`{"definitions":[]}`)},
		"config snapshots":   {configSnapshotsStore: []byte(`{"snapshots":[]}`)},
		"store beside vault": {"auth": []byte(`{"users":[]}`), vaultStoreName: []byte(`{"files":{}}`)},
	}
	for name, set := range stores {
		for _, force := range [][]string{nil, {"-force"}, {"--force"}} {
			t.Run(name+strings.Join(force, ""), func(t *testing.T) {
				dir := noKeyTarget(t)
				src := makeBackup(t, set)
				before := treeState(t, dir)
				args := append([]string{src}, force...)

				code := -1
				out := captureStderr(t, func() { code = runRestore(args) })

				if code != 1 {
					t.Errorf("runRestore(%v) with no key = %d, want 1", args, code)
				}
				requireKeyRefusal(t, args, out)
				requireSameTree(t, "empty target after the refused restore", before, treeState(t, dir))
			})
		}
	}
}

func TestRestoreWithNoKeyIntoExistingStoresWithForceChangesNothing(t *testing.T) {
	for _, flag := range []string{"-force", "--force"} {
		t.Run(flag, func(t *testing.T) {
			dir := noKeyTarget(t)
			original := map[string][]byte{
				"users.json":    []byte(`{"users":[{"marker":"original-auth"}]}`),
				"entities.json": []byte(`{"entities":[{"marker":"original-entities"}]}`),
			}
			for name, b := range original {
				if err := os.WriteFile(filepath.Join(dir, name), b, 0o640); err != nil {
					t.Fatal(err)
				}
			}
			src := makeBackup(t, map[string][]byte{
				"auth":     []byte(`{"users":[{"marker":"new-auth"}]}`),
				"entities": []byte(`{"entities":[{"marker":"new-entities"}]}`),
				"hosts":    []byte(`{"hosts":[]}`),
			})
			before := treeState(t, dir)

			code := -1
			out := captureStderr(t, func() { code = runRestore([]string{src, flag}) })

			if code != 1 {
				t.Errorf("runRestore with no key and %s = %d, want 1", flag, code)
			}
			requireKeyRefusal(t, []string{src, flag}, out)
			requireSameTree(t, "existing stores after the refused restore", before, treeState(t, dir))
			if _, err := os.Stat(filepath.Join(dir, restoreMarkerName)); !os.IsNotExist(err) {
				t.Errorf("restore marker after the refusal: stat = %v, want none", err)
			}
		})
	}
}

func TestRestoreWithNoKeyIsRefusedWhenBothRunAtOnce(t *testing.T) {
	dir := noKeyTarget(t)
	src := makeBackup(t, map[string][]byte{"auth": []byte(`{"users":[]}`), "entities": []byte(`{"entities":[]}`)})
	before := treeState(t, dir)

	codes := make([]int, 2)
	start := make(chan struct{})
	finished := make(chan struct{})
	var wg sync.WaitGroup
	var out string
	go func() {
		out = captureStderr(t, func() {
			for i := range codes {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					codes[i] = runRestore([]string{src, "-force"})
				}()
			}
			close(start)
			wg.Wait()
		})
		close(finished)
	}()
	select {
	case <-finished:
	case <-time.After(60 * time.Second):
		t.Fatal("the two restores did not finish")
	}

	for i, c := range codes {
		if c != 1 {
			t.Errorf("restore %d exit = %d, want 1", i, c)
		}
	}
	if n := strings.Count(out, "Nothing has been changed"); n != 2 {
		t.Errorf("the refusal was logged %d times, want once per restore:\n%s", n, out)
	}
	requireSameTree(t, "target after two refused restores", before, treeState(t, dir))
}

func TestRestoreWithNoKeyAndAnUnusableKeyPathIsRefusedAndChangesNothing(t *testing.T) {
	dir := noKeyTarget(t)
	short := filepath.Join(t.TempDir(), "short.key")
	if err := os.WriteFile(short, []byte("too short"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MIKROVIEW_HISTORY_KEY_FILE", short)
	src := makeBackup(t, map[string][]byte{"auth": []byte(`{"users":[]}`)})
	before := treeState(t, dir)

	if code := runRestore([]string{src, "--force"}); code != 1 {
		t.Errorf("runRestore with an unusable key file = %d, want 1", code)
	}
	requireSameTree(t, "target after the refusal", before, treeState(t, dir))
}

// Guards: nothing here needs a key.

func TestRestoreWithNoKeyOfOnlyRetiredStoresIsNotRefusedForTheKey(t *testing.T) {
	dir := noKeyTarget(t)
	src := makeBackup(t, map[string][]byte{"config_drift": []byte(`{"dismissedVersion":"v0.5.0"}`)})

	code := -1
	out := captureStderr(t, func() { code = runRestore([]string{src}) })

	if code != 0 {
		t.Errorf("runRestore of only retired stores = %d, want 0 (skipped as before):\n%s", code, out)
	}
	if strings.Contains(out, "history.keyFile") {
		t.Errorf("a backup of only retired stores was refused for the key:\n%s", out)
	}
	if _, err := os.Stat(filepath.Join(dir, "users.json")); !os.IsNotExist(err) {
		t.Errorf("a retired store caused users.json to be written: %v", err)
	}
}

func TestRestoreWithNoKeyOfOnlyTheVaultAndSchemaRestoresAsBefore(t *testing.T) {
	dir := noKeyTarget(t)
	bundle, err := json.Marshal(vaultBundle{Files: map[string][]byte{"router/gen-1.backup": []byte("already sealed router backup bytes")}})
	if err != nil {
		t.Fatal(err)
	}
	schema, err := json.Marshal(struct {
		Schema  int64  `json:"schema"`
		Version string `json:"version"`
	}{Schema: persist.CurrentSchema(), Version: version})
	if err != nil {
		t.Fatal(err)
	}
	src := makeBackup(t, map[string][]byte{vaultStoreName: bundle, schemaStoreName: schema})

	code := -1
	out := captureStderr(t, func() { code = runRestore([]string{src}) })

	if code != 0 {
		t.Fatalf("runRestore of only the vault and schema with no key = %d, want 0:\n%s", code, out)
	}
	got, err := os.ReadFile(filepath.Join(dir, "vault", "router", "gen-1.backup"))
	if err != nil || string(got) != "already sealed router backup bytes" {
		t.Errorf("vault file = (%q, %v), want its bytes back unchanged", got, err)
	}
	if _, err := os.Stat(filepath.Join(dir, persist.SchemaDocumentName)); err != nil {
		t.Errorf("schema.json was not restored: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, restoreMarkerName)); !os.IsNotExist(err) {
		t.Errorf("restore marker left after a restore that finished: %v", err)
	}
}

// After a refusal, the same command with the key mounted succeeds and the
// stores are written sealed.
func TestTheSameRestoreWithTheKeyMountedAfterARefusalWritesSealedStores(t *testing.T) {
	dir := noKeyTarget(t)
	src := makeBackup(t, map[string][]byte{"auth": []byte(`{"users":[]}`), "entities": []byte(`{"entities":[]}`)})

	if code := runRestore([]string{src, "--force"}); code != 1 {
		t.Fatalf("runRestore with no key = %d, want 1", code)
	}
	if left := treeState(t, dir); len(left) != 0 {
		t.Fatalf("the refused restore left %d file(s) behind", len(left))
	}

	key := mountRestoreKey(t)
	if code := runRestore([]string{src, "--force"}); code != 0 {
		t.Fatalf("the same restore with the key mounted = %d, want 0", code)
	}
	for _, name := range []string{"users.json", "entities.json"} {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("%s after the keyed restore: %v", name, err)
		}
		if json.Valid(raw) {
			t.Errorf("%s was written in the clear: %q", name, raw)
		}
	}
	snap, err := persist.NewEncryptedFileBackend(filepath.Join(dir, "entities.json"), "entities", key).Load(t.Context())
	if err != nil || !json.Valid(snap.Payload) {
		t.Errorf("entities.json does not open under the key: %v", err)
	}
	if fi, err := os.Stat(filepath.Join(dir, "users.json")); err == nil && fi.Mode().Perm()&0o077 != 0 {
		t.Errorf("users.json mode = %v, want private", fi.Mode().Perm())
	}
}
