// SPDX-License-Identifier: AGPL-3.0-only

package acctimage

// #1684 ruling, sections 1.2, 1.3, 2 and 3.3 (the store half), written
// from /tmp/plan/step-9-ruling.md alone, before the code exists.
//
// Names from the ruling: Open(collection), Get(ctx, id), Put(ctx, id, jpeg,
// stillExists), ETag(id), DeleteOrphans(exists), ErrTooLarge,
// ErrAccountGone, MaxStoredBytes, MaxRecordBytes, the record payload
// {"v":1,"jpeg":"<base64>"}, persist.ErrNotFound and persist.ErrCorrupt.
//
// Guesses where the ruling is silent:
//   - Delete(id) and Reset() keep the signatures they have in e2b780b27
//     (no context): the ruling lists only what changes;
//   - Get returns the persist package's sentinels (possibly wrapped), not
//     ones of acctimage's own;
//   - DeleteOrphans keeps (exists func(string) bool) (int, error); what it
//     returns as an error when one key failed is not asserted, only the
//     count of what was removed;
//   - the sweep's *.tmp-* cleanup is observed through a Store over
//     persist.SealedDirCollection, wherever the cleanup is implemented.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// tinyJPEG is a real, decodable JPEG; seed makes different accounts hold
// different bytes.
func tinyJPEG(t testing.TB, seed uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 24, 24))
	for y := 0; y < 24; y++ {
		for x := 0; x < 24; x++ {
			img.Set(x, y, color.RGBA{uint8(x*9) + seed, uint8(y*7) ^ seed, seed, 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func always() bool { return true }

// spyCollection counts what a Store does to its collection, can fail
// chosen calls, and can hold a Put inside the collection.
type spyCollection struct {
	persist.Collection

	mu         sync.Mutex
	loads      int
	puts       int
	deletes    int
	putKeys    []string
	putGate    func(key string) // called inside Put, before the write
	failDelete map[string]bool
	failLoad   error
}

func newSpy(inner persist.Collection) *spyCollection {
	return &spyCollection{Collection: inner, failDelete: map[string]bool{}}
}

func (s *spyCollection) Load(ctx context.Context, key string, max int64) ([]byte, error) {
	s.mu.Lock()
	s.loads++
	fail := s.failLoad
	s.mu.Unlock()
	if fail != nil {
		return nil, fail
	}
	return s.Collection.Load(ctx, key, max)
}

func (s *spyCollection) Put(ctx context.Context, key string, payload []byte) error {
	s.mu.Lock()
	s.puts++
	s.putKeys = append(s.putKeys, key)
	gate := s.putGate
	s.mu.Unlock()
	if gate != nil {
		gate(key)
	}
	return s.Collection.Put(ctx, key, payload)
}

func (s *spyCollection) Delete(ctx context.Context, key string) error {
	s.mu.Lock()
	s.deletes++
	fail := s.failDelete[key]
	s.mu.Unlock()
	if fail {
		return errors.New("injected: the database refused the delete")
	}
	return s.Collection.Delete(ctx, key)
}

func (s *spyCollection) counts() (loads, puts, deletes int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loads, s.puts, s.deletes
}

func (s *spyCollection) reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loads, s.puts, s.deletes, s.putKeys = 0, 0, 0, nil
}

func sealedDir(t *testing.T) (persist.Collection, string) {
	t.Helper()
	key, err := retention.NewKeyFromMaterial([]byte(strings.Repeat("g", retention.MinKeyBytes)))
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(t.TempDir(), "account-backgrounds")
	return persist.SealedDirCollection(dir, "account_backgrounds", key), dir
}

func openStore(t *testing.T, c persist.Collection) *Store {
	t.Helper()
	s, err := Open(c)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	return s
}

func mustPut(t *testing.T, s *Store, id string, jpegBytes []byte) {
	t.Helper()
	if err := s.Put(context.Background(), id, jpegBytes, always); err != nil {
		t.Fatalf("Put %s: %v", id, err)
	}
}

func accountID(i int) string { return fmt.Sprintf("%032x", i+1) }

// 8. Twenty accounts stored; one Put writes one record only.
func TestAPutWritesOneRecordAndReadsNothing(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	for i := 0; i < 20; i++ {
		mustPut(t, s, accountID(i), tinyJPEG(t, uint8(i)))
	}
	spy.reset()

	want := tinyJPEG(t, 200)
	mustPut(t, s, accountID(7), want)
	loads, puts, deletes := spy.counts()
	if puts != 1 || loads != 0 || deletes != 0 {
		t.Fatalf("one Put did %d Put, %d Load, %d Delete on the collection; want 1, 0, 0", puts, loads, deletes)
	}
	spy.mu.Lock()
	key := spy.putKeys[0]
	spy.mu.Unlock()
	if key != accountID(7) {
		t.Errorf("the one Put was for key %q, want the account id", key)
	}
	// What was written is the ruled record shape.
	raw, err := spy.Collection.Load(context.Background(), accountID(7), MaxRecordBytes)
	if err != nil {
		t.Fatal(err)
	}
	var rec struct {
		V    int    `json:"v"`
		JPEG string `json:"jpeg"`
	}
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatalf("the stored record is not JSON: %v (%.80s)", err, raw)
	}
	if rec.V != 1 {
		t.Errorf(`record "v" = %d, want 1`, rec.V)
	}
	got, err := base64.StdEncoding.DecodeString(rec.JPEG)
	if err != nil || !bytes.Equal(got, want) {
		t.Errorf(`record "jpeg" is not the base64 of the image (err %v)`, err)
	}
	// The other accounts are untouched.
	img, err := s.Get(context.Background(), accountID(8))
	if err != nil || !bytes.Equal(img.JPEG, tinyJPEG(t, 8)) {
		t.Errorf("account 8 after another account's Put: %v", err)
	}
}

// Replace, ETag and Delete through the Store.
func TestStoreGetPutDeleteAndETag(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, persist.MemoryCollection())
	if _, err := s.Get(ctx, "nobody"); !errors.Is(err, persist.ErrNotFound) {
		t.Fatalf("Get of an account with none = %v, want ErrNotFound", err)
	}
	if _, ok := s.ETag("nobody"); ok {
		t.Error("ETag knows an account that never stored one")
	}
	a1, a2, b1 := tinyJPEG(t, 1), tinyJPEG(t, 2), tinyJPEG(t, 1)
	mustPut(t, s, "aaa", a1)
	mustPut(t, s, "bbb", b1)
	imgA, err := s.Get(ctx, "aaa")
	if err != nil || !bytes.Equal(imgA.JPEG, a1) || imgA.ETag == "" {
		t.Fatalf("Get aaa = %v, %v", imgA.ETag, err)
	}
	imgB, _ := s.Get(ctx, "bbb")
	if imgA.ETag == imgB.ETag {
		t.Error("two accounts holding the same picture share an ETag")
	}
	if tag, ok := s.ETag("aaa"); !ok || tag != imgA.ETag {
		t.Errorf("ETag(aaa) = %q, %v; want the tag Get returned (%q)", tag, ok, imgA.ETag)
	}
	mustPut(t, s, "aaa", a2)
	if tag, _ := s.ETag("aaa"); tag == imgA.ETag {
		t.Error("replacing the image left the ETag unchanged")
	}
	if err := s.Delete("aaa"); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.ETag("aaa"); ok {
		t.Error("ETag still known after Delete")
	}
	if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("Get after Delete = %v, want ErrNotFound", err)
	}
	if err := s.Delete("aaa"); err != nil {
		t.Errorf("Delete of an absent image = %v, want nil", err)
	}
	if _, err := s.Get(ctx, "bbb"); err != nil {
		t.Errorf("Delete of aaa took bbb: %v", err)
	}
}

// The ETag index is filled when a record is first loaded: a 304 then costs
// no load.
func TestETagIsKnownAfterTheFirstLoadAndCostsNoLoad(t *testing.T) {
	inner := persist.MemoryCollection()
	s1 := openStore(t, inner)
	mustPut(t, s1, "aaa", tinyJPEG(t, 3))
	spy := newSpy(inner)
	s2 := openStore(t, spy)
	if _, ok := s2.ETag("aaa"); ok {
		t.Log("ETag is known right after Open (the ruling says the index is filled on first load or put; also fine)")
	}
	img, err := s2.Get(context.Background(), "aaa")
	if err != nil {
		t.Fatal(err)
	}
	spy.reset()
	tag, ok := s2.ETag("aaa")
	if !ok || tag != img.ETag {
		t.Fatalf("ETag after a Get = %q, %v; want %q", tag, ok, img.ETag)
	}
	if loads, _, _ := spy.counts(); loads != 0 {
		t.Errorf("ETag did %d Loads, want 0", loads)
	}
}

// 9. Get for account A completes while a Put for B is blocked inside the
// collection.
func TestAGetIsNotBlockedByAPutInProgress(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	mustPut(t, s, "aaa", tinyJPEG(t, 1))

	entered := make(chan struct{})
	release := make(chan struct{})
	spy.mu.Lock()
	spy.putGate = func(key string) {
		if key == "bbb" {
			close(entered)
			<-release
		}
	}
	spy.mu.Unlock()

	putDone := make(chan error, 1)
	go func() { putDone <- s.Put(context.Background(), "bbb", tinyJPEG(t, 2), always) }()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("the Put never reached the collection")
	}

	got := make(chan error, 1)
	go func() {
		// a record that is not in the index yet, and one that is
		_, err1 := s.Get(context.Background(), "aaa")
		_, err2 := s.Get(context.Background(), "aaa")
		if err1 != nil {
			got <- err1
			return
		}
		got <- err2
	}()
	select {
	case err := <-got:
		if err != nil {
			t.Errorf("Get while another account's Put was blocked: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Error("Get for A is blocked behind a Put for B")
	}
	if _, ok := s.ETag("aaa"); !ok {
		t.Error("ETag blocked or lost while a Put for B was in progress")
	}
	close(release)
	if err := <-putDone; err != nil {
		t.Errorf("the released Put: %v", err)
	}
}

// 10. One corrupt record among several: Open succeeds, the others are
// served, the corrupt one is ErrCorrupt, and its bytes are unchanged on
// disk afterwards.
func TestOneCorruptRecordDoesNotHarmTheOthersAndIsLeftWhereItIs(t *testing.T) {
	c, dir := sealedDir(t)
	s := openStore(t, c)
	for _, id := range []string{"aaa", "bbb", "ccc"} {
		mustPut(t, s, id, tinyJPEG(t, uint8(len(id))+uint8(id[0])))
	}
	bad := filepath.Join(dir, "bbb.json")
	garbage := []byte("this is not a sealed record, the key may be wrong")
	if err := os.WriteFile(bad, garbage, 0o600); err != nil {
		t.Fatal(err)
	}
	snapshotDir := func() map[string]string {
		out := map[string]string{}
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			b, _ := os.ReadFile(filepath.Join(dir, e.Name()))
			out[e.Name()] = string(b)
		}
		return out
	}
	before := snapshotDir()

	s2, err := Open(c)
	if err != nil {
		t.Fatalf("Open with one corrupt record = %v, want success", err)
	}
	for _, id := range []string{"aaa", "ccc"} {
		img, err := s2.Get(context.Background(), id)
		if err != nil || !isJPEG(img.JPEG) {
			t.Errorf("Get %s beside a corrupt record: %v", id, err)
		}
	}
	for i := 0; i < 3; i++ {
		if _, err := s2.Get(context.Background(), "bbb"); !errors.Is(err, persist.ErrCorrupt) {
			t.Errorf("Get of the corrupt record (try %d) = %v, want ErrCorrupt", i, err)
		}
	}
	after := snapshotDir()
	if len(after) != len(before) {
		t.Errorf("the directory changed: %d entries before, %d after", len(before), len(after))
	}
	for name, was := range before {
		if after[name] != was {
			t.Errorf("%s changed on disk after Open and the reads", name)
		}
	}
	if string(after["bbb.json"]) != string(garbage) {
		t.Error("the corrupt record's bytes are not as they were")
	}
}

// Each way a record can be damaged is ErrCorrupt on Get: bad JSON, a wrong
// version, not a JPEG, over the size limit.
func TestEveryKindOfDamagedRecordIsCorrupt(t *testing.T) {
	ctx := context.Background()
	jpegB64 := base64.StdEncoding.EncodeToString(tinyJPEG(t, 5))
	notJPEG := base64.StdEncoding.EncodeToString([]byte("GIF89a not a jpeg at all"))
	cases := map[string][]byte{
		"not json":          []byte("{{{"),
		"empty":             {},
		"wrong version":     []byte(`{"v":2,"jpeg":"` + jpegB64 + `"}`),
		"no version":        []byte(`{"jpeg":"` + jpegB64 + `"}`),
		"not base64":        []byte(`{"v":1,"jpeg":"@@@@"}`),
		"not a jpeg":        []byte(`{"v":1,"jpeg":"` + notJPEG + `"}`),
		"empty image":       []byte(`{"v":1,"jpeg":""}`),
		"over MaxRecord":    append([]byte(`{"v":1,"jpeg":"`+jpegB64+`","pad":"`), append(bytes.Repeat([]byte("x"), MaxRecordBytes), '"', '}')...),
		"json null":         []byte(`null`),
		"wrong type jpeg":   []byte(`{"v":1,"jpeg":123}`),
		"truncated payload": []byte(`{"v":1,"jpeg":"` + jpegB64[:20]),
	}
	for name, payload := range cases {
		t.Run(name, func(t *testing.T) {
			c := persist.MemoryCollection()
			if err := c.Put(ctx, "aaa", payload); err != nil {
				t.Fatal(err)
			}
			s := openStore(t, c)
			if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrCorrupt) {
				t.Errorf("Get = %v, want ErrCorrupt", err)
			}
			if _, ok := s.ETag("aaa"); ok {
				t.Error("a corrupt record has an ETag")
			}
		})
	}
	// And the good one, to show the table is not all failing for another reason.
	c := persist.MemoryCollection()
	_ = c.Put(ctx, "aaa", []byte(`{"v":1,"jpeg":"`+jpegB64+`"}`))
	if _, err := openStore(t, c).Get(ctx, "aaa"); err != nil {
		t.Errorf("a well-formed record: %v", err)
	}
}

// An I/O or database error on a Load is not ErrCorrupt and not ErrNotFound
// (the handler answers 503 for it, and must not call the image gone).
func TestAFailingLoadIsNeitherCorruptNorNotFound(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	mustPut(t, s, "aaa", tinyJPEG(t, 1))
	s2 := openStore(t, spy)
	spy.mu.Lock()
	spy.failLoad = errors.New("connection refused")
	spy.mu.Unlock()
	_, err := s2.Get(context.Background(), "aaa")
	if err == nil || errors.Is(err, persist.ErrCorrupt) || errors.Is(err, persist.ErrNotFound) {
		t.Errorf("Get on a failing collection = %v, want a plain error", err)
	}
}

// 11. Open performs no Load.
func TestOpenReadsNoRecord(t *testing.T) {
	inner := persist.MemoryCollection()
	seed := openStore(t, inner)
	for i := 0; i < 5; i++ {
		mustPut(t, seed, accountID(i), tinyJPEG(t, uint8(i)))
	}
	spy := newSpy(inner)
	if _, err := Open(spy); err != nil {
		t.Fatal(err)
	}
	if loads, _, _ := spy.counts(); loads != 0 {
		t.Errorf("Open made %d Load calls, want none", loads)
	}
}

// Listing is the one thing Open may fail on, and it reports it.
func TestOpenReportsAListingFailure(t *testing.T) {
	_, err := Open(brokenKeys{persist.MemoryCollection()})
	if err == nil {
		t.Error("Open over a collection that cannot list returned no error (main.go needs it to log and carry on)")
	}
}

type brokenKeys struct{ persist.Collection }

func (brokenKeys) Keys(context.Context) ([]string, error) {
	return nil, errors.New("directory unreadable")
}

// 12. Put over a corrupt record succeeds; Delete of one succeeds. Neither
// reads it first.
func TestPutAndDeleteWorkOverACorruptRecordWithoutReadingIt(t *testing.T) {
	ctx := context.Background()
	for _, op := range []string{"put", "delete"} {
		t.Run(op, func(t *testing.T) {
			inner, dir := sealedDir(t)
			seed := openStore(t, inner)
			mustPut(t, seed, "aaa", tinyJPEG(t, 1))
			if err := os.WriteFile(filepath.Join(dir, "aaa.json"), []byte("damaged"), 0o600); err != nil {
				t.Fatal(err)
			}
			spy := newSpy(inner)
			s := openStore(t, spy)
			if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrCorrupt) {
				t.Fatalf("setup: Get = %v, want ErrCorrupt", err)
			}
			spy.reset()
			// Counted right after the Put or Delete: the Gets below that
			// check the outcome load by design (only ETags are held).
			var opLoads int
			switch op {
			case "put":
				want := tinyJPEG(t, 9)
				if err := s.Put(ctx, "aaa", want, always); err != nil {
					t.Fatalf("Put over a corrupt record: %v", err)
				}
				opLoads, _, _ = spy.counts()
				img, err := s.Get(ctx, "aaa")
				if err != nil || !bytes.Equal(img.JPEG, want) {
					t.Errorf("Get after the replacing Put: %v", err)
				}
				// a fresh process agrees
				img, err = openStore(t, inner).Get(ctx, "aaa")
				if err != nil || !bytes.Equal(img.JPEG, want) {
					t.Errorf("a reopened store after the replacing Put: %v", err)
				}
			case "delete":
				if err := s.Delete("aaa"); err != nil {
					t.Fatalf("Delete of a corrupt record: %v", err)
				}
				opLoads, _, _ = spy.counts()
				if _, err := os.Stat(filepath.Join(dir, "aaa.json")); !os.IsNotExist(err) {
					t.Errorf("the corrupt file is still there after Delete: %v", err)
				}
				if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrNotFound) {
					t.Errorf("Get after Delete = %v, want ErrNotFound", err)
				}
			}
			if opLoads != 0 {
				t.Errorf("%s read the corrupt record first (%d Loads)", op, opLoads)
			}
		})
	}
}

// A failed Put or Delete leaves the previous record and the index as they
// were.
func TestAFailedPutOrDeleteLeavesThePreviousRecordAndIndex(t *testing.T) {
	ctx := context.Background()
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	first := tinyJPEG(t, 1)
	mustPut(t, s, "aaa", first)
	before, _ := s.Get(ctx, "aaa")

	spy.mu.Lock()
	spy.putGate = nil
	spy.failDelete["aaa"] = true
	spy.mu.Unlock()
	failing := &failingPut{Collection: spy}
	s2 := openStore(t, failing)
	if _, err := s2.Get(ctx, "aaa"); err != nil {
		t.Fatal(err)
	}
	failing.fail = true
	if err := s2.Put(ctx, "aaa", tinyJPEG(t, 2), always); err == nil {
		t.Error("a Put the collection refused reported success")
	}
	if err := s2.Delete("aaa"); err == nil {
		t.Error("a Delete the collection refused reported success")
	}
	after, err := s2.Get(ctx, "aaa")
	if err != nil || !bytes.Equal(after.JPEG, before.JPEG) || after.ETag != before.ETag {
		t.Errorf("after the failures: %v; the previous image should be served", err)
	}
	if tag, ok := s2.ETag("aaa"); !ok || tag != before.ETag {
		t.Errorf("the index changed after failures: %q, %v", tag, ok)
	}
}

type failingPut struct {
	persist.Collection
	fail bool
}

func (f *failingPut) Put(ctx context.Context, k string, p []byte) error {
	if f.fail {
		return errors.New("injected: disk full")
	}
	return f.Collection.Put(ctx, k, p)
}

// Put refuses what is not a JPEG, and more than MaxStoredBytes (the
// handler answers 422 "could not be stored at this size" for ErrTooLarge).
func TestPutRefusesNonJPEGAndAnOversizedImage(t *testing.T) {
	ctx := context.Background()
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	if err := s.Put(ctx, "aaa", []byte("GIF89a..."), always); err == nil {
		t.Error("Put of bytes that are not a JPEG succeeded")
	}
	big := append([]byte{0xFF, 0xD8, 0xFF}, make([]byte, MaxStoredBytes-3+1)...)
	if len(big) != MaxStoredBytes+1 {
		t.Fatal("test image size")
	}
	err := s.Put(ctx, "aaa", big, always)
	if !errors.Is(err, ErrTooLarge) {
		t.Errorf("Put of MaxStoredBytes+1 = %v, want ErrTooLarge", err)
	}
	if _, puts, _ := spy.counts(); puts != 0 {
		t.Errorf("a refused Put still wrote to the collection (%d Puts)", puts)
	}
	if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("after the refusals Get = %v, want ErrNotFound", err)
	}
	exact := big[:MaxStoredBytes]
	if err := s.Put(ctx, "aaa", exact, always); err != nil {
		t.Errorf("Put of exactly MaxStoredBytes = %v, want success", err)
	}
	// And the biggest allowed image fits the record limit it is later
	// loaded under.
	img, err := s.Get(ctx, "aaa")
	if err != nil || len(img.JPEG) != MaxStoredBytes {
		t.Errorf("Get of the largest allowed image: %d bytes, %v", len(img.JPEG), err)
	}
}

// 13. The sweep: removes orphans without loading them, removes a corrupt
// orphan, keeps going when one Delete fails, removes an old temp file and
// keeps a fresh one.
func TestSweepRemovesOrphansWithoutLoadingThem(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	live := map[string]bool{}
	for i := 0; i < 12; i++ {
		id := accountID(i)
		mustPut(t, s, id, tinyJPEG(t, uint8(i)))
		if i%3 != 0 {
			live[id] = true
		}
	}
	spy.reset()
	removed, err := s.DeleteOrphans(func(id string) bool { return live[id] })
	if err != nil {
		t.Fatalf("DeleteOrphans: %v", err)
	}
	if removed != 4 {
		t.Errorf("removed = %d, want 4", removed)
	}
	if loads, _, _ := spy.counts(); loads != 0 {
		t.Errorf("the sweep made %d Loads; it must read no record", loads)
	}
	keys, _ := spy.Keys(context.Background())
	sort.Strings(keys)
	if len(keys) != 8 {
		t.Errorf("%d records left, want 8", len(keys))
	}
	for _, k := range keys {
		if !live[k] {
			t.Errorf("orphan %s survived", k)
		}
	}
	if n, err := s.DeleteOrphans(func(id string) bool { return live[id] }); err != nil || n != 0 {
		t.Errorf("a second sweep = %d, %v; want 0, nil", n, err)
	}
}

func TestSweepRemovesACorruptOrphanAndKeepsACorruptLiveRecord(t *testing.T) {
	c, dir := sealedDir(t)
	s := openStore(t, c)
	for _, id := range []string{"orphan-bad", "live-bad", "orphan-ok", "live-ok"} {
		mustPut(t, s, id, tinyJPEG(t, 1))
	}
	for _, id := range []string{"orphan-bad", "live-bad"} {
		if err := os.WriteFile(filepath.Join(dir, id+".json"), []byte("damaged"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s2 := openStore(t, c)
	removed, err := s2.DeleteOrphans(func(id string) bool { return strings.HasPrefix(id, "live-") })
	if err != nil {
		t.Fatalf("DeleteOrphans: %v", err)
	}
	if removed != 2 {
		t.Errorf("removed = %d, want 2 (the corrupt orphan and the good one)", removed)
	}
	if _, err := os.Stat(filepath.Join(dir, "orphan-bad.json")); !os.IsNotExist(err) {
		t.Errorf("the corrupt orphan was not removed: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "live-bad.json")); err != nil || string(b) != "damaged" {
		t.Errorf("a corrupt record of a live account was touched: %q, %v", b, err)
	}
}

func TestSweepKeepsGoingWhenOneDeleteFails(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	for i := 0; i < 6; i++ {
		mustPut(t, s, accountID(i), tinyJPEG(t, uint8(i)))
	}
	spy.mu.Lock()
	spy.failDelete[accountID(2)] = true
	spy.mu.Unlock()
	removed, _ := s.DeleteOrphans(func(string) bool { return false })
	if removed != 5 {
		t.Errorf("removed = %d, want 5 (all but the one whose Delete failed)", removed)
	}
	keys, _ := spy.Keys(context.Background())
	if len(keys) != 1 || keys[0] != accountID(2) {
		t.Errorf("records left = %v, want only %s", keys, accountID(2))
	}
}

func TestSweepRemovesOldTempFilesAndKeepsFreshOnes(t *testing.T) {
	c, dir := sealedDir(t)
	s := openStore(t, c)
	mustPut(t, s, "live", tinyJPEG(t, 1))
	old := filepath.Join(dir, "live.json.tmp-1111")
	fresh := filepath.Join(dir, "live.json.tmp-2222")
	for _, p := range []string{old, fresh} {
		if err := os.WriteFile(p, []byte("half a write"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	twoHoursAgo := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(old, twoHoursAgo, twoHoursAgo); err != nil {
		t.Fatal(err)
	}
	if _, err := s.DeleteOrphans(func(string) bool { return true }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Errorf("a temp file older than an hour survived the sweep: %v", err)
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Errorf("a fresh temp file (a write in progress) was removed: %v", err)
	}
	if _, err := s.Get(context.Background(), "live"); err != nil {
		t.Errorf("the live record: %v", err)
	}
}

// Reset drops every image.
func TestResetDropsEveryImage(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	for i := 0; i < 4; i++ {
		mustPut(t, s, accountID(i), tinyJPEG(t, uint8(i)))
	}
	if err := s.Reset(); err != nil {
		t.Fatal(err)
	}
	if keys, _ := spy.Keys(context.Background()); len(keys) != 0 {
		t.Errorf("%d records after Reset", len(keys))
	}
	if _, ok := s.ETag(accountID(0)); ok {
		t.Error("ETag known after Reset")
	}
	if _, err := s.Get(context.Background(), accountID(1)); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("Get after Reset = %v", err)
	}
}

// Loads are bounded (loadSlots = 2): a Get waits on its context rather than
// piling up.
func TestGetWaitsOnItsContextWhenBothLoadSlotsAreBusy(t *testing.T) {
	inner := persist.MemoryCollection()
	seed := openStore(t, inner)
	for i := 0; i < 4; i++ {
		mustPut(t, seed, accountID(i), tinyJPEG(t, uint8(i)))
	}
	gate := make(chan struct{})
	entered := make(chan struct{}, 8)
	s := openStore(t, &blockingLoad{Collection: inner, gate: gate, entered: entered})
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, _ = s.Get(context.Background(), accountID(i))
		}(i)
	}
	for i := 0; i < 2; i++ {
		select {
		case <-entered:
		case <-time.After(5 * time.Second):
			t.Fatal("two loads did not start")
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := s.Get(ctx, accountID(3))
	if err == nil || errors.Is(err, persist.ErrNotFound) || errors.Is(err, persist.ErrCorrupt) {
		t.Errorf("a third Get with both slots busy = %v, want its context's error", err)
	}
	if d := time.Since(start); d > 3*time.Second {
		t.Errorf("the third Get waited %v for a slot past its context", d)
	}
	select {
	case <-entered:
		t.Error("a third load started while two were running")
	default:
	}
	close(gate)
	wg.Wait()
}

type blockingLoad struct {
	persist.Collection
	gate    chan struct{}
	entered chan struct{}
}

func (b *blockingLoad) Load(ctx context.Context, k string, max int64) ([]byte, error) {
	b.entered <- struct{}{}
	select {
	case <-b.gate:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return b.Collection.Load(ctx, k, max)
}

// 18. Race: Put with stillExists false stores nothing; a Delete started
// while Put is inside stillExists does not finish before Put returns, and
// afterwards there is no record.
func TestPutForAnAccountThatIsGoneStoresNothing(t *testing.T) {
	spy := newSpy(persist.MemoryCollection())
	s := openStore(t, spy)
	err := s.Put(context.Background(), "ghost", tinyJPEG(t, 1), func() bool { return false })
	if !errors.Is(err, ErrAccountGone) {
		t.Fatalf("Put with stillExists false = %v, want ErrAccountGone", err)
	}
	if _, puts, _ := spy.counts(); puts != 0 {
		t.Errorf("%d Puts reached the collection", puts)
	}
	if keys, _ := spy.Keys(context.Background()); len(keys) != 0 {
		t.Errorf("records after a refused Put: %v", keys)
	}
	if _, ok := s.ETag("ghost"); ok {
		t.Error("the index holds a tag for an account that was refused")
	}
}

func TestADeleteStartedInsideStillExistsWaitsForThePut(t *testing.T) {
	ctx := context.Background()
	s := openStore(t, persist.MemoryCollection())

	inside := make(chan struct{})
	release := make(chan struct{})
	putDone := make(chan error, 1)
	go func() {
		putDone <- s.Put(ctx, "aaa", tinyJPEG(t, 1), func() bool {
			close(inside)
			<-release
			return true
		})
	}()
	select {
	case <-inside:
	case <-time.After(5 * time.Second):
		t.Fatal("Put never called stillExists")
	}
	deleteDone := make(chan error, 1)
	go func() { deleteDone <- s.Delete("aaa") }()

	select {
	case <-deleteDone:
		t.Fatal("Delete finished while Put was still inside stillExists: the check and the write are not one critical section with the delete")
	case <-time.After(300 * time.Millisecond):
	}
	close(release)
	if err := <-putDone; err != nil {
		t.Fatalf("Put: %v", err)
	}
	select {
	case err := <-deleteDone:
		if err != nil {
			t.Errorf("Delete: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Delete never finished after Put returned")
	}
	if _, err := s.Get(ctx, "aaa"); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("after Put then Delete, Get = %v, want ErrNotFound (the image survived the delete)", err)
	}
	if _, ok := s.ETag("aaa"); ok {
		t.Error("ETag survived the delete")
	}
}

// The sweep takes the same lock: it cannot finish while a Put is inside its
// critical section.
func TestTheSweepWaitsForAPutInProgress(t *testing.T) {
	s := openStore(t, persist.MemoryCollection())
	inside := make(chan struct{})
	release := make(chan struct{})
	putDone := make(chan error, 1)
	go func() {
		putDone <- s.Put(context.Background(), "aaa", tinyJPEG(t, 1), func() bool {
			close(inside)
			<-release
			return true
		})
	}()
	<-inside
	sweepDone := make(chan int, 1)
	go func() {
		n, _ := s.DeleteOrphans(func(string) bool { return false })
		sweepDone <- n
	}()
	select {
	case <-sweepDone:
		t.Fatal("the sweep finished while a Put was between its check and its write")
	case <-time.After(300 * time.Millisecond):
	}
	close(release)
	if err := <-putDone; err != nil {
		t.Fatal(err)
	}
	if n := <-sweepDone; n != 1 {
		t.Errorf("the sweep removed %d, want the one record Put had just written", n)
	}
}
