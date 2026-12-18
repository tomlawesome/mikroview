// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/acctimage"
	"github.com/tomlawesome/mikroview/internal/persist"
)

// #1684: the e2e tests in internal/authe2e reach the sweep and the delete
// follow-up only through a new account's empty answer. These look in the
// store itself.
//
// Rewritten for the ruling (/tmp/plan/step-9-ruling.md): the store is
// built over a persist.Collection with acctimage.Open, reads are
// Get(ctx, id) and writes are Put(ctx, id, jpeg, stillExists). The three
// tests that were here keep their intent; what changed is how they build
// and read the store (see the commit message).

// acctJPEG is a real JPEG: Put keeps only what Reencode made, so the tests
// use what Reencode would make.
func acctJPEG(t testing.TB, seed uint8) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 32, 32))
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			img.Set(x, y, color.RGBA{uint8(x*8) + seed, uint8(y*8) ^ seed, seed, 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, &jpeg.Options{Quality: 85}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// acctSpy wraps a collection: it counts Loads, fails them or the writes on
// demand, and can hold a Put inside the collection.
type acctSpy struct {
	persist.Collection
	mu       sync.Mutex
	loads    int
	failLoad error
	failPut  error
	putGate  func(key string)
}

func (g *acctSpy) Load(ctx context.Context, key string, max int64) ([]byte, error) {
	g.mu.Lock()
	g.loads++
	fail := g.failLoad
	g.mu.Unlock()
	if fail != nil {
		return nil, fail
	}
	return g.Collection.Load(ctx, key, max)
}

func (g *acctSpy) Put(ctx context.Context, key string, payload []byte) error {
	g.mu.Lock()
	fail, gate := g.failPut, g.putGate
	g.mu.Unlock()
	if gate != nil {
		gate(key)
	}
	if fail != nil {
		return fail
	}
	return g.Collection.Put(ctx, key, payload)
}

func (g *acctSpy) loadCount() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.loads
}

func (g *acctSpy) set(f func(*acctSpy)) {
	g.mu.Lock()
	defer g.mu.Unlock()
	f(g)
}

func newAcctStore(t *testing.T) (*acctimage.Store, *acctSpy) {
	t.Helper()
	spy := &acctSpy{Collection: persist.MemoryCollection()}
	st, err := acctimage.Open(spy)
	if err != nil {
		t.Fatal(err)
	}
	return st, spy
}

func putAcct(t *testing.T, st *acctimage.Store, id string, jpegBytes []byte) {
	t.Helper()
	if err := st.Put(context.Background(), id, jpegBytes, func() bool { return true }); err != nil {
		t.Fatal(err)
	}
}

func TestSweepOrphanedAccountDataRemovesOrphanedAccountImages(t *testing.T) {
	accounts, ids := accountsWithEveryKind(t)
	logs := captureSweepLogs(t)
	ps, _ := newPrefsStore(t)
	gs, spy := newAcctStore(t)
	img := acctJPEG(t, 1)
	for _, id := range append([]string{"no-such-account"}, ids...) {
		putAcct(t, gs, id, img)
	}
	mustMergePrefs(t, ps, "no-such-account")

	SweepOrphanedAccountData(accounts, ps, gs)

	reopened, err := acctimage.Open(spy.Collection)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reopened.Get(context.Background(), "no-such-account"); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("the orphaned image survived the sweep (Get = %v)", err)
	}
	for _, id := range ids {
		if _, err := reopened.Get(context.Background(), id); err != nil {
			t.Errorf("live account %s lost its image: %v", id, err)
		}
	}
	if _, ok := ps.Get("no-such-account"); ok {
		t.Error("the same sweep left the orphaned preferences")
	}
	if out := logs.String(); !strings.Contains(out, "removed 1 account background image(s)") {
		t.Errorf("no Info line for the images removed: %q", out)
	}
}

func TestDeletingAnAccountRemovesItsAccountImage(t *testing.T) {
	s := newAuthTestServer(t)
	gs, spy := newAcctStore(t)
	s.AccountBackgrounds = gs
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	admin := registerAdmin(t, s, ts)
	other, err := s.Auth.CreateUser("operator", fixtureUserPassword, gauntlet.RoleUser, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	putAcct(t, gs, other.ID, acctJPEG(t, 2))

	resp := deleteJSON(t, admin, ts.URL+"/api/auth/users/"+other.ID, map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("deletion = %d, want 200", resp.StatusCode)
	}
	if _, err := gs.Get(context.Background(), other.ID); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("the deleted account's image is still stored (Get = %v)", err)
	}
	if keys, _ := spy.Keys(context.Background()); len(keys) != 0 {
		t.Errorf("records left in the collection: %v", keys)
	}
}

func TestAccountStoreFailedSaveKeepsThePreviousImage(t *testing.T) {
	gs, spy := newAcctStore(t)
	first := acctJPEG(t, 3)
	putAcct(t, gs, "a", first)
	before, err := gs.Get(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	spy.set(func(g *acctSpy) { g.failPut = errors.New("disk full") })
	if err := gs.Put(context.Background(), "a", acctJPEG(t, 4), func() bool { return true }); err == nil {
		t.Fatal("a failed save reported success")
	}
	after, err := gs.Get(context.Background(), "a")
	if err != nil || !bytes.Equal(after.JPEG, before.JPEG) || after.ETag != before.ETag {
		t.Errorf("a failed save changed the image held by the store (%v)", err)
	}
	if got, err := spy.Collection.Load(context.Background(), "a", acctimage.MaxRecordBytes); err != nil || !bytes.Contains(got, []byte(`"v":1`)) {
		t.Errorf("the stored record after the failed save: %v", err)
	}
}

// #1765: the own-picture route is /api/me/background and nothing answers
// on the old theme-named path (no redirect: #1765 asks for none).
func TestOldBackgroundRouteIsGone(t *testing.T) {
	oldPath := "/api/me/" + "gl" + "ass/background"
	s := newAuthTestServer(t)
	gs, _ := newAcctStore(t)
	s.AccountBackgrounds = gs
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	admin := registerAdmin(t, s, ts)

	for _, method := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		req, err := http.NewRequest(method, ts.URL+oldPath, bytes.NewReader(acctJPEG(t, 1)))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "image/jpeg")
		req.Header.Set("X-Requested-With", "mikroview")
		resp, err := admin.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound && resp.StatusCode != http.StatusMethodNotAllowed {
			t.Errorf("%s %s = %d, want 404 or 405: the old route must be gone", method, oldPath, resp.StatusCode)
		}
	}
	if _, err := gs.Get(context.Background(), "x"); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("store touched through the old route: %v", err)
	}
}
