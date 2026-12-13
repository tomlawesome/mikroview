// SPDX-License-Identifier: AGPL-3.0-only

// #1633, owner decision 25a: every stored export is cleaned again with the
// current secret rules. These tests follow the design note "clean every
// stored export" on the issue. Each plants an "old" copy the way an
// upgrade finds one: a text file sealed from text that holds a secret by
// today's rules, and an index record written before rules versions
// existed (every field today's code does not know is stripped from it).
// Every secret here is a placeholder; addresses are RFC 5737.
package backupvault

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"

	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

const secretR1633 = "example-secret"

// cleanTextR1633 holds no secret under any rules.
const cleanTextR1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
	"/ip address\n" +
	"add address=192.0.2.1/24 interface=ether1\n"

// oldTextR1633 is what a copy stored under older rules can still hold: a
// plain secret name and a dotted one.
const oldTextR1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
	"/ppp secret\n" +
	"add name=vpn-user password=example-secret\n" +
	"/interface wifi\n" +
	"set [ find default-name=wifi1 ] x.password=example-secret\n" +
	"/ip address\n" +
	"add address=192.0.2.1/24 interface=ether1\n"

// garbageR1633 stands in for a text file that will not open.
var garbageR1633 = []byte("placeholder garbage, not a sealed body, not a sealed body")

// The JSON keys today's index knows, per level. Anything else in a record
// was added after today, so an index stripped to these is one written
// before rules versions existed.
var (
	knownTopKeysR1633    = []string{"routers", "lowSpace"}
	knownRouterKeysR1633 = []string{"generations", "protected", "anchor", "dir"}
	knownGenKeysR1633    = []string{"id", "backupArrivedAt", "rscArrivedAt", "backupSize", "rscSize", "header", "comment", "protectedAt", "protectedBy"}
)

func slotInfoR1633(device, id, kind string) string {
	return sealInfoPrefix + device + "/" + id + "/" + kind
}

// pathR1633 is a stored file's path, worked out from the directory alone
// so a test can read it while no vault is open.
func pathR1633(dir, device, id, kind string) string {
	return filepath.Join(dir, dirNameFor(device), id+"."+kind+".enc")
}

func readR1633(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading %s: %v", path, err)
	}
	return b
}

// storeR1633 stores a backup and a clean export for device, one
// generation, and returns its id.
func storeR1633(t *testing.T, v *Vault, device string, at time.Time) string {
	t.Helper()
	if err := v.Store(device, KindBackup, plainBackup(32+len(device)), at); err != nil {
		t.Fatalf("Store backup: %v", err)
	}
	if err := v.Store(device, KindRsc, []byte(cleanTextR1633), at); err != nil {
		t.Fatalf("Store rsc: %v", err)
	}
	gens := v.Generations(device)
	if len(gens) != 1 || !gens[0].HasRsc() || !gens[0].HasBackup() {
		t.Fatalf("Generations(%s) = %+v, want one with both halves", device, gens)
	}
	return gens[0].ID
}

// sealIntoR1633 replaces a stored export's file with one sealed from text,
// under whichever scheme the vault is using, bypassing Store's cleaning.
func sealIntoR1633(t *testing.T, v *Vault, device, id, text string) {
	t.Helper()
	sealed, err := v.sealBody(slotInfoR1633(device, id, KindRsc), []byte(text))
	if err != nil {
		t.Fatalf("sealBody: %v", err)
	}
	if err := os.WriteFile(pathR1633(v.dir, device, id, KindRsc), sealed, 0o600); err != nil {
		t.Fatalf("planting the old export: %v", err)
	}
}

// ageIndexR1633 rewrites meta.enc as an index from before rules versions:
// every key today's code does not know is dropped, at every level, and
// each generation named in rscSizes gets that export size.
func ageIndexR1633(t *testing.T, dir string, key *retention.Key, rscSizes map[string]int) {
	t.Helper()
	path := filepath.Join(dir, metaFileName)
	plain, err := key.OpenDocument(sealInfoPrefix+"meta", readR1633(t, path))
	if err != nil {
		t.Fatalf("opening the index: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(plain, &doc); err != nil {
		t.Fatalf("decoding the index: %v", err)
	}
	keepOnly := func(m map[string]any, known []string) {
		for k := range m {
			found := false
			for _, kk := range known {
				found = found || k == kk
			}
			if !found {
				delete(m, k)
			}
		}
	}
	keepOnly(doc, knownTopKeysR1633)
	routers, _ := doc["routers"].(map[string]any)
	for _, r := range routers {
		rm, _ := r.(map[string]any)
		keepOnly(rm, knownRouterKeysR1633)
		for _, list := range []string{"generations", "protected"} {
			gens, _ := rm[list].([]any)
			for _, g := range gens {
				gm, _ := g.(map[string]any)
				keepOnly(gm, knownGenKeysR1633)
				if id, _ := gm["id"].(string); id != "" {
					if n, ok := rscSizes[id]; ok {
						gm["rscSize"] = n
					}
				}
			}
		}
	}
	out, err := json.Marshal(doc)
	if err != nil {
		t.Fatalf("encoding the aged index: %v", err)
	}
	sealed, err := key.SealDocument(sealInfoPrefix+"meta", out)
	if err != nil {
		t.Fatalf("sealing the aged index: %v", err)
	}
	if err := os.WriteFile(path, sealed, 0o600); err != nil {
		t.Fatalf("writing the aged index: %v", err)
	}
}

// plantOldR1633 builds, in dir, one generation per device (backup and
// export), then makes each export old: its file is replaced with
// texts[device] sealed as it is, or with garbage where texts[device] is
// "", and the index is aged. It returns each device's generation id.
func plantOldR1633(t *testing.T, dir string, key *retention.Key, texts map[string]string) map[string]string {
	t.Helper()
	v := openVaultAt(t, dir, key)
	devices := make([]string, 0, len(texts))
	for d := range texts {
		devices = append(devices, d)
	}
	sort.Strings(devices)
	ids := map[string]string{}
	sizes := map[string]int{}
	at := time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)
	for i, d := range devices {
		id := storeR1633(t, v, d, at.Add(time.Duration(i)*time.Minute))
		ids[d] = id
		if texts[d] == "" {
			if err := os.WriteFile(pathR1633(dir, d, id, KindRsc), garbageR1633, 0o600); err != nil {
				t.Fatal(err)
			}
			continue
		}
		sealIntoR1633(t, v, d, id, texts[d])
		sizes[id] = len(texts[d])
	}
	ageIndexR1633(t, dir, key, sizes)
	return ids
}

// diskPlainR1633 opens the stored file itself -- not Vault.Open's answer --
// so a test can tell a rewritten file from a read cleaned on the way out.
func diskPlainR1633(t *testing.T, v *Vault, device, id string) string {
	t.Helper()
	plain, err := v.openBody(slotInfoR1633(device, id, KindRsc), readR1633(t, pathR1633(v.dir, device, id, KindRsc)))
	if err != nil {
		t.Fatalf("opening %s's stored export file: %v", device, err)
	}
	return string(plain)
}

// assertCleanR1633 is "both secrets blanked, nothing else lost".
func assertCleanR1633(t *testing.T, what, text string) {
	t.Helper()
	if strings.Contains(text, secretR1633) {
		t.Errorf("%s still holds the secret:\n%s", what, text)
	}
	if !strings.Contains(text, "add address=192.0.2.1/24 interface=ether1") {
		t.Errorf("%s lost a line with no secret in it:\n%s", what, text)
	}
}

// assertCleanedOldR1633 is assertCleanR1633 for oldTextR1633, whose two
// values must both be there as markers.
func assertCleanedOldR1633(t *testing.T, what, text string) {
	t.Helper()
	assertCleanR1633(t, what, text)
	if got := strings.Count(text, export.RemovedValue); got != 2 {
		t.Errorf("%s has %d removed markers, want 2 (password and x.password):\n%s", what, got, text)
	}
}

// snapshotR1633 is every file under dir and its bytes.
func snapshotR1633(t *testing.T, dir string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		out[p] = string(b)
		return nil
	})
	if err != nil {
		t.Fatalf("walking %s: %v", dir, err)
	}
	return out
}

func assertSameFilesR1633(t *testing.T, what string, before, after map[string]string) {
	t.Helper()
	for p, b := range before {
		a, ok := after[p]
		switch {
		case !ok:
			t.Errorf("%s: %s is gone", what, filepath.Base(p))
		case a != b:
			t.Errorf("%s: %s was rewritten", what, filepath.Base(p))
		}
	}
	for p := range after {
		if _, ok := before[p]; !ok {
			t.Errorf("%s: %s appeared", what, filepath.Base(p))
		}
	}
}

// captureLogR1633 runs fn with the process's standard output (where every
// logging.New logger writes) sent to a pipe, and returns what was written,
// line by line. The package has no log capture of its own, and the pass
// runs inside Open, before a test could swap a logger in.
func captureLogR1633(t *testing.T, fn func()) []string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved, err := unix.Dup(1)
	if err != nil {
		t.Fatal(err)
	}
	if err := unix.Dup3(int(w.Fd()), 1, 0); err != nil {
		t.Fatal(err)
	}
	done := make(chan []byte)
	go func() {
		b, _ := io.ReadAll(r)
		done <- b
	}()
	func() {
		defer func() {
			_ = unix.Dup3(saved, 1, 0)
			_ = unix.Close(saved)
			_ = w.Close()
		}()
		fn()
	}()
	out := <-done
	_ = r.Close()
	return strings.Split(strings.TrimRight(string(out), "\n"), "\n")
}

// numbersR1633 is the standalone whole numbers in a log line's message
// (after the column separator): digits not glued to a letter, a dot, a
// hyphen or a slash, so an id, a path or a time does not count.
func numbersR1633(line string) []int {
	if i := strings.Index(line, "│"); i >= 0 {
		line = line[i+len("│"):]
	}
	okBefore := func(c byte) bool { return strings.IndexByte(" =(:,[\"\t", c) >= 0 }
	okAfter := func(c byte) bool { return strings.IndexByte(" ,);:.]\"\t", c) >= 0 }
	var out []int
	for i := 0; i < len(line); {
		if line[i] < '0' || line[i] > '9' {
			i++
			continue
		}
		j := i
		n := 0
		for j < len(line) && line[j] >= '0' && line[j] <= '9' {
			n = n*10 + int(line[j]-'0')
			j++
		}
		if (i == 0 || okBefore(line[i-1])) && (j == len(line) || okAfter(line[j])) {
			out = append(out, n)
		}
		i = j
	}
	return out
}

func hasIntR1633(ns []int, want ...int) bool {
	for _, w := range want {
		for _, n := range ns {
			if n == w {
				return true
			}
		}
	}
	return false
}

// C: an old export is cleaned on disk at the next start: both values
// blanked in the file itself, the index's size is the new length, and the
// backup half of the same generation is not touched.
func TestReopenCleansAnOldExportOnDiskReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	ids := plantOldR1633(t, dir, key, map[string]string{"alpha": oldTextR1633})
	id := ids["alpha"]
	backupBefore := readR1633(t, pathR1633(dir, "alpha", id, KindBackup))

	v := openVaultAt(t, dir, key)

	got, err := v.Open("alpha", id, KindRsc)
	if err != nil {
		t.Fatalf("Open rsc: %v", err)
	}
	assertCleanedOldR1633(t, "the export read back", string(got))
	disk := diskPlainR1633(t, v, "alpha", id)
	assertCleanedOldR1633(t, "the stored export file", disk)
	if gens := v.Generations("alpha"); len(gens) != 1 || gens[0].RscSize != int64(len(disk)) {
		t.Errorf("index export size = %+v, want one generation with RscSize %d (the cleaned length)", gens, len(disk))
	}
	if after := readR1633(t, pathR1633(dir, "alpha", id, KindBackup)); !bytes.Equal(after, backupBefore) {
		t.Error("the binary backup file was rewritten")
	}
	if b, err := v.Open("alpha", id, KindBackup); err != nil || !bytes.Equal(b, plainBackup(32+len("alpha"))) {
		t.Errorf("the backup no longer reads back as stored (err %v)", err)
	}
}

// D: once a pass has cleaned everything, the next start writes nothing.
func TestSecondReopenWritesNothingReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	ids := plantOldR1633(t, dir, key, map[string]string{"alpha": oldTextR1633, "bravo": oldTextR1633})

	v := openVaultAt(t, dir, key)
	for d, id := range ids {
		assertCleanedOldR1633(t, d+"'s stored export after the first start", diskPlainR1633(t, v, d, id))
	}
	before := snapshotR1633(t, dir)
	openVaultAt(t, dir, key)
	assertSameFilesR1633(t, "second start", before, snapshotR1633(t, dir))
}

// E: the record, not a rescan of the text, drives the pass. A copy the pass
// has already brought up to date is not rewritten even if its file is made
// to look dirty; a read of it is still cleaned on the way out (point 6).
func TestCurrentCopyIsNotRewrittenButReadsCleanReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	ids := plantOldR1633(t, dir, key, map[string]string{"alpha": oldTextR1633})
	id := ids["alpha"]

	v := openVaultAt(t, dir, key)
	sealIntoR1633(t, v, "alpha", id, oldTextR1633)
	before := snapshotR1633(t, dir)

	v2 := openVaultAt(t, dir, key)
	assertSameFilesR1633(t, "start with every copy current", before, snapshotR1633(t, dir))
	got, err := v2.Open("alpha", id, KindRsc)
	if err != nil {
		t.Fatalf("Open rsc: %v", err)
	}
	assertCleanedOldR1633(t, "a read of a current copy whose file holds a secret", string(got))
}

// F: a write that fails at any point of the pass loses no copy, does not
// stop the vault opening, and the next start finishes the job. Failures
// are made with directory permissions, since the pass runs inside Open
// before a test could set the write hook: each export's write alone, and
// every crash point between "some files rewritten" and "index saved".
func TestFailedWritesMidPassLoseNothingReclean1633(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("directory permissions do not stop root's writes")
	}
	devices := []string{"alpha", "bravo", "charlie"}
	type fault struct {
		name     string
		readOnly func(dir string) []string
	}
	var faults []fault
	for _, d := range devices {
		d := d
		faults = append(faults, fault{"export write fails: " + d, func(dir string) []string {
			return []string{filepath.Join(dir, dirNameFor(d))}
		}})
	}
	for k := 0; k <= len(devices); k++ {
		k := k
		faults = append(faults, fault{"index save fails after " + string(rune('0'+k)) + " exports rewritten", func(dir string) []string {
			ro := []string{dir}
			for _, d := range devices[k:] {
				ro = append(ro, filepath.Join(dir, dirNameFor(d)))
			}
			return ro
		}})
	}

	for _, f := range faults {
		t.Run(f.name, func(t *testing.T) {
			dir, key := t.TempDir(), retentiontest.TestKey(t)
			texts := map[string]string{}
			for _, d := range devices {
				texts[d] = oldTextR1633
			}
			ids := plantOldR1633(t, dir, key, texts)
			backups := map[string][]byte{}
			for _, d := range devices {
				backups[d] = readR1633(t, pathR1633(dir, d, ids[d], KindBackup))
			}

			ro := f.readOnly(dir)
			restore := func() {
				for _, p := range ro {
					_ = os.Chmod(p, 0o700)
				}
			}
			t.Cleanup(restore)
			for _, p := range ro {
				if err := os.Chmod(p, 0o500); err != nil {
					t.Fatal(err)
				}
			}
			faulted, err := Open(dir, key, nil)
			if err != nil {
				t.Fatalf("Open with a failing write = %v, want the vault to start and carry on", err)
			}
			for _, d := range devices {
				if n := len(faulted.Generations(d)); n != 1 {
					t.Errorf("with the fault, %s has %d generations, want 1", d, n)
				}
			}
			restore()

			v := openVaultAt(t, dir, key)
			for _, d := range devices {
				id := ids[d]
				if gens := v.Generations(d); len(gens) != 1 || gens[0].ID != id {
					t.Errorf("%s's generations = %+v, want only %s", d, gens, id)
					continue
				}
				got, err := v.Open(d, id, KindRsc)
				if err != nil {
					t.Errorf("%s: Open rsc: %v", d, err)
					continue
				}
				assertCleanedOldR1633(t, d+"'s export read back", string(got))
				disk := diskPlainR1633(t, v, d, id)
				assertCleanedOldR1633(t, d+"'s stored export file", disk)
				if g := v.Generations(d)[0]; g.RscSize != int64(len(disk)) {
					t.Errorf("%s: RscSize = %d, want %d", d, g.RscSize, len(disk))
				}
				if b := readR1633(t, pathR1633(dir, d, id, KindBackup)); !bytes.Equal(b, backups[d]) {
					t.Errorf("%s: the binary backup file was rewritten", d)
				}
				if _, err := v.Open(d, id, KindBackup); err != nil {
					t.Errorf("%s: Open backup: %v", d, err)
				}
			}
		})
	}
}

// G: one export that will not open does not stop the others; it is left
// exactly as it is, logged, and tried again at the next start.
func TestOneUnreadableExportDoesNotStopTheOthersReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	ids := plantOldR1633(t, dir, key, map[string]string{"alpha": oldTextR1633, "bravo": oldTextR1633, "charlie": ""})
	bad := pathR1633(dir, "charlie", ids["charlie"], KindRsc)

	for start := 1; start <= 2; start++ {
		var v *Vault
		var err error
		lines := captureLogR1633(t, func() { v, err = Open(dir, key, nil) })
		if err != nil {
			t.Fatalf("start %d: Open = %v, want it to start despite the unreadable export", start, err)
		}
		if got := readR1633(t, bad); !bytes.Equal(got, garbageR1633) {
			t.Errorf("start %d: the unreadable export was changed", start)
		}
		logged := false
		for _, l := range lines {
			logged = logged || strings.Contains(l, ids["charlie"])
		}
		if !logged {
			t.Errorf("start %d: no log line names the unreadable export %s; got:\n%s", start, ids["charlie"], strings.Join(lines, "\n"))
		}
		for _, d := range []string{"alpha", "bravo"} {
			assertCleanedOldR1633(t, d+"'s stored export file", diskPlainR1633(t, v, d, ids[d]))
		}
		if n := len(v.Generations("charlie")); n != 1 {
			t.Errorf("start %d: the unreadable export's generation is gone from the index (%d left)", start, n)
		}
	}
}

// H: with a passphrase lock on and no key in hand, the start neither fails
// nor rewrites anything, and a read is refused as it is today; at unlock
// the same pass cleans the file, which stays sealed under the lock.
func TestLockedVaultIsCleanedAtUnlockReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	v := openVaultAt(t, dir, key)
	id := storeR1633(t, v, "alpha", time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC))
	if err := v.SetPassphrase(testPassphrase); err != nil {
		t.Fatalf("SetPassphrase: %v", err)
	}
	sealIntoR1633(t, v, "alpha", id, oldTextR1633)
	ageIndexR1633(t, dir, key, map[string]int{id: len(oldTextR1633)})
	backupBefore := readR1633(t, pathR1633(dir, "alpha", id, KindBackup))
	before := snapshotR1633(t, dir)

	locked := openVaultAt(t, dir, key)
	if !locked.Locked() {
		t.Fatal("the reopened vault is not locked")
	}
	assertSameFilesR1633(t, "locked start", before, snapshotR1633(t, dir))
	if _, err := locked.Open("alpha", id, KindRsc); !errors.Is(err, ErrLocked) {
		t.Fatalf("Open while locked = %v, want ErrLocked", err)
	}

	if err := locked.Unlock(testPassphrase); err != nil {
		t.Fatalf("Unlock: %v", err)
	}
	raw := readR1633(t, pathR1633(dir, "alpha", id, KindRsc))
	if !bytes.HasPrefix(raw, []byte(hybridMagic)) {
		t.Error("the cleaned export is no longer sealed under the passphrase lock")
	}
	disk := diskPlainR1633(t, locked, "alpha", id)
	assertCleanedOldR1633(t, "the stored export file after unlock", disk)
	if g := locked.Generations("alpha")[0]; g.RscSize != int64(len(disk)) {
		t.Errorf("RscSize = %d, want %d", g.RscSize, len(disk))
	}
	got, err := locked.Open("alpha", id, KindRsc)
	if err != nil {
		t.Fatalf("Open after unlock: %v", err)
	}
	assertCleanedOldR1633(t, "the export read after unlock", string(got))
	if b := readR1633(t, pathR1633(dir, "alpha", id, KindBackup)); !bytes.Equal(b, backupBefore) {
		t.Error("the binary backup file was rewritten")
	}
}

// I: an export stored after the upgrade is recorded as current, so the
// next start does not rewrite it even when its file is made to look dirty.
func TestNewCopyIsRecordedCurrentReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	v := openVaultAt(t, dir, key)
	id := storeR1633(t, v, "alpha", time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC))
	sealIntoR1633(t, v, "alpha", id, oldTextR1633)
	before := snapshotR1633(t, dir)

	openVaultAt(t, dir, key)
	assertSameFilesR1633(t, "start after a new copy was stored", before, snapshotR1633(t, dir))
}

// J: one log line per pass says how many copies were checked, how many
// changed and how many could not be read. Asserted on the numbers, not the
// wording: 3 old exports that hold a secret, 4 old exports that are clean,
// 2 that will not open -- so changed 3, unreadable 2, and checked 9 (or 7
// if the unreadable ones are not counted as checked).
func TestPassLogsOneSummaryLineReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	texts := map[string]string{
		"alpha": oldTextR1633, "bravo": oldTextR1633, "charlie": oldTextR1633,
		"delta": cleanTextR1633, "echo": cleanTextR1633, "foxtrot": cleanTextR1633, "golf": cleanTextR1633,
		"hotel": "", "india": "",
	}
	plantOldR1633(t, dir, key, texts)

	var err error
	lines := captureLogR1633(t, func() { _, err = Open(dir, key, nil) })
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	// Each count is read from beside its own label, so swapped counts fail.
	summaryRe := regexp.MustCompile(`(\d+) checked, (\d+) changed, (\d+) could not be read`)
	var summaries []string
	for _, l := range lines {
		m := summaryRe.FindStringSubmatch(l)
		if m == nil || !strings.Contains(l, "backupvault") {
			continue
		}
		summaries = append(summaries, l)
		if m[1] != "9" || m[2] != "3" || m[3] != "2" {
			t.Errorf("summary line has checked %s, changed %s, unreadable %s; want checked 9, changed 3, unreadable 2: %s",
				m[1], m[2], m[3], l)
		}
	}
	if len(summaries) != 1 {
		t.Errorf("summary lines = %d, want exactly 1; the start logged:\n%s",
			len(summaries), strings.Join(lines, "\n"))
	}
}

// Guard: an export pushed with a secret is still blanked before it is
// stored.
func TestStoreStillBlanksANewSecretReclean1633(t *testing.T) {
	v := openVault(t, retentiontest.TestKey(t))
	if err := v.Store("alpha", KindRsc, []byte(oldTextR1633), time.Now()); err != nil {
		t.Fatalf("Store: %v", err)
	}
	id := v.Generations("alpha")[0].ID
	got, err := v.Open("alpha", id, KindRsc)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	assertCleanedOldR1633(t, "the export read back", string(got))
	assertCleanedOldR1633(t, "the stored export file", diskPlainR1633(t, v, "alpha", id))
}

// Guard: a vault with no key opens as it does today -- disabled, and
// nothing created on disk.
func TestNoKeyVaultOpensAsTodayReclean1633(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "vault")
	v, err := Open(dir, nil, nil)
	if err != nil {
		t.Fatalf("Open with no key: %v", err)
	}
	if v.Enabled() {
		t.Error("Enabled() = true with no key")
	}
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("Open with no key touched the disk: stat = %v", err)
	}
}
