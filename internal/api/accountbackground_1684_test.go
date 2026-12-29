// SPDX-License-Identifier: AGPL-3.0-only

package api

// #1684 ruling, sections 2 and 3 as the handler answers them, written from
// /tmp/plan/step-9-ruling.md alone. Real Server, real routes over
// httptest, real acctimage.Store over an in-memory persist.Collection (the
// collection is wrapped only to count Loads, fail one, or hold a Put).
//
// What these cannot do, and where it is covered instead:
//   - admission (429, 503 with Retry-After) and a body that is never read
//     need a real held connection: internal/authe2e;
//   - "logged once, bytes left on disk, server still starts" need the real
//     binary: internal/authe2e;
//   - an over-6-MiB re-encode cannot be produced by any upload (worst-case
//     noise is about 4.9 MB), so ErrTooLarge is tested on Store.Put in
//     internal/acctimage and the handler's 422 for it is not reachable here.
//
// Guesses: ErrTooSlow maps to 422 with the log text "over the decode
// budget"; ErrAccountGone maps to 401; problem details carry the ruling's
// words ("the background image is not available right now").
//
// These tests change acctimage.DecodeBudget and measure allocation, so none
// of them runs in parallel.

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"

	"github.com/tomlawesome/mikroview/internal/acctimage"
	"github.com/tomlawesome/mikroview/internal/persist"
)

const acctRoute = "/api/me/background"

type acctFixture struct {
	s     *Server
	ts    *httptest.Server
	gs    *acctimage.Store
	spy   *acctSpy
	admin *http.Client
	id    string // the admin's account id
}

func newAcctFixture(t *testing.T) *acctFixture {
	t.Helper()
	s := newAuthTestServer(t)
	gs, spy := newAcctStore(t)
	s.AccountBackgrounds = gs
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	admin := registerAdmin(t, s, ts)
	u, ok := s.Auth.ByUsername(fixtureAdminUsername)
	if !ok {
		t.Fatal("no admin")
	}
	return &acctFixture{s: s, ts: ts, gs: gs, spy: spy, admin: admin, id: u.ID}
}

func (f *acctFixture) do(t *testing.T, c *http.Client, method string, body []byte, hdr map[string]string) (*http.Response, []byte) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, f.ts.URL+acctRoute, rd)
	if err != nil {
		t.Fatal(err)
	}
	if method != http.MethodGet {
		req.Header.Set(csrfHeaderName, csrfHeaderValue)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, b
}

func wantProblem(t *testing.T, what string, resp *http.Response, status int) {
	t.Helper()
	if resp.StatusCode != status {
		t.Errorf("%s: status = %d, want %d", what, resp.StatusCode, status)
		return
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/problem+json") {
		t.Errorf("%s: Content-Type = %q, want application/problem+json", what, ct)
	}
}

// 21. GET on a corrupt record is 204 (as if there were no image, #1715).
func TestBackgroundGetOfACorruptRecordIs204AndLeavesTheRecord(t *testing.T) {
	f := newAcctFixture(t)
	garbage := []byte(`{"v":1,"jpeg":"this is not base64 or a picture"}`)
	if err := f.spy.Collection.Put(context.Background(), f.id, garbage); err != nil {
		t.Fatal(err)
	}
	// a store opened over the damaged collection, as at a start
	gs, err := acctimage.Open(f.spy)
	if err != nil {
		t.Fatalf("Open over a corrupt record: %v", err)
	}
	f.s.AccountBackgrounds = gs

	for i := 0; i < 2; i++ {
		resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
		wantNoPicture(t, "GET of a corrupt record", resp, body)
	}
	got, err := f.spy.Collection.Load(context.Background(), f.id, acctimage.MaxRecordBytes*2)
	if err != nil || !bytes.Equal(got, garbage) {
		t.Errorf("the corrupt record was changed or dropped by reading it: %q, %v", got, err)
	}

	// PUT over it succeeds and replaces it; DELETE removes one without reading it.
	resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 5), nil)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT over a corrupt record = %d, want 204", resp.StatusCode)
	}
	resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
	if resp.StatusCode != 200 || !isJPEGBytes(body) {
		t.Errorf("GET after the replacing PUT = %d", resp.StatusCode)
	}
	if err := f.spy.Collection.Put(context.Background(), f.id, garbage); err != nil {
		t.Fatal(err)
	}
	f.s.AccountBackgrounds, _ = acctimage.Open(f.spy.Collection)
	resp, _ = f.do(t, f.admin, http.MethodDelete, nil, nil)
	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("DELETE of a corrupt record = %d, want 204", resp.StatusCode)
	}
	if _, err := f.spy.Collection.Load(context.Background(), f.id, acctimage.MaxRecordBytes); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("the corrupt record is still there after DELETE: %v", err)
	}
}

func isJPEGBytes(b []byte) bool { return len(b) > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF }

// #1684 review 3, finding 5: a server whose store could not be opened
// (its listing failed at start, so there is no store) answers 503 on every
// method with a Retry-After, as the API description says every 503 of
// these routes does.
func TestNoStoreIs503WithRetryAfterOnEveryMethod(t *testing.T) {
	f := newAcctFixture(t)
	f.s.AccountBackgrounds = nil
	for _, m := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		var body []byte
		var hdr map[string]string
		if m == http.MethodPut {
			body, hdr = acctJPEG(t, 6), map[string]string{"Content-Type": "image/jpeg"}
		}
		resp, _ := f.do(t, f.admin, m, body, hdr)
		wantProblem(t, m+" with no store", resp, http.StatusServiceUnavailable)
		if n, err := strconv.Atoi(resp.Header.Get("Retry-After")); err != nil || n < 1 {
			t.Errorf("%s with no store: Retry-After = %q, want a whole number of seconds", m, resp.Header.Get("Retry-After"))
		}
	}
}

// 21. GET with a failing collection is 503, with Retry-After: 5 (404 would
// tell the browser the image is gone when it is not).
func TestGetWithAnUnreachableStoreIs503WithRetryAfter(t *testing.T) {
	f := newAcctFixture(t)
	putAcct(t, f.gs, f.id, acctJPEG(t, 6))
	// a fresh store, as after a restart: nothing cached
	gs, err := acctimage.Open(f.spy)
	if err != nil {
		t.Fatal(err)
	}
	f.s.AccountBackgrounds = gs
	f.spy.set(func(g *acctSpy) { g.failLoad = errors.New("connection refused") })

	resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
	wantProblem(t, "GET with an unreachable store", resp, http.StatusServiceUnavailable)
	if got := resp.Header.Get("Retry-After"); got != "5" {
		t.Errorf("Retry-After = %q, want 5", got)
	}
	if !strings.Contains(string(body), "the background image is not available right now") {
		t.Errorf("problem body = %s", body)
	}
	if strings.Contains(string(body), "connection refused") {
		t.Errorf("the problem body leaks the underlying error: %s", body)
	}

	// The failure is not remembered: once the store is back, the image is served.
	f.spy.set(func(g *acctSpy) { g.failLoad = nil })
	resp, body = f.do(t, f.admin, http.MethodGet, nil, nil)
	if resp.StatusCode != 200 || !isJPEGBytes(body) {
		t.Errorf("GET after the store came back = %d", resp.StatusCode)
	}
}

// 21. A 304 for a known tag does not load.
func TestA304ForAKnownTagLoadsNothing(t *testing.T) {
	f := newAcctFixture(t)
	resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 7), nil)
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	resp, _ = f.do(t, f.admin, http.MethodGet, nil, nil)
	tag := resp.Header.Get("ETag")
	if resp.StatusCode != 200 || tag == "" {
		t.Fatalf("GET = %d, tag %q", resp.StatusCode, tag)
	}
	before := f.spy.loadCount()
	for i := 0; i < 3; i++ {
		resp, body := f.do(t, f.admin, http.MethodGet, nil, map[string]string{"If-None-Match": tag})
		if resp.StatusCode != http.StatusNotModified || len(body) != 0 {
			t.Fatalf("conditional GET = %d with %d bytes, want 304 and none", resp.StatusCode, len(body))
		}
	}
	if n := f.spy.loadCount() - before; n != 0 {
		t.Errorf("three 304s made %d Loads, want 0", n)
	}

	// After a restart the tag is not known yet: the first conditional GET
	// loads once, the rest cost nothing.
	gs, err := acctimage.Open(f.spy)
	if err != nil {
		t.Fatal(err)
	}
	f.s.AccountBackgrounds = gs
	before = f.spy.loadCount()
	for i := 0; i < 3; i++ {
		resp, _ := f.do(t, f.admin, http.MethodGet, nil, map[string]string{"If-None-Match": tag})
		if resp.StatusCode != http.StatusNotModified {
			t.Fatalf("conditional GET after a restart = %d, want 304", resp.StatusCode)
		}
	}
	if n := f.spy.loadCount() - before; n > 1 {
		t.Errorf("three 304s after a restart made %d Loads, want at most 1", n)
	}
}

// A PUT the collection refuses is 500, and the previous image stays.
func TestAFailedWriteIs500AndKeepsThePreviousImage(t *testing.T) {
	f := newAcctFixture(t)
	first := acctJPEG(t, 8)
	if resp, _ := f.do(t, f.admin, http.MethodPut, first, nil); resp.StatusCode != 204 {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	_, before := f.do(t, f.admin, http.MethodGet, nil, nil)
	f.spy.set(func(g *acctSpy) { g.failPut = errors.New("disk full") })
	resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 9), nil)
	wantProblem(t, "PUT on a failing store", resp, http.StatusInternalServerError)
	_, after := f.do(t, f.admin, http.MethodGet, nil, nil)
	if !bytes.Equal(before, after) {
		t.Error("a failed PUT changed the image")
	}
}

// 16 / handler: over the decode budget is 422, with the ruled log line, and
// the stored image is left alone.
func TestOverTheDecodeBudgetIs422(t *testing.T) {
	f := newAcctFixture(t)
	logs := captureSweepLogs(t)
	if resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 10), nil); resp.StatusCode != 204 {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	_, before := f.do(t, f.admin, http.MethodGet, nil, nil)

	old := acctimage.DecodeBudget
	acctimage.DecodeBudget = time.Nanosecond
	t.Cleanup(func() { acctimage.DecodeBudget = old })

	upload := acctJPEG(t, 11)
	resp, body := f.do(t, f.admin, http.MethodPut, upload, nil)
	wantProblem(t, "PUT over the decode budget", resp, http.StatusUnprocessableEntity)
	if !strings.Contains(string(body), "the image took too long to read") {
		t.Errorf("problem body = %s", body)
	}
	out := logs.String()
	if !strings.Contains(out, "refused: over the decode budget") || !strings.Contains(out, f.id) {
		t.Errorf("log does not say the upload was refused over the decode budget for the account: %q", out)
	}

	acctimage.DecodeBudget = old
	_, after := f.do(t, f.admin, http.MethodGet, nil, nil)
	if !bytes.Equal(before, after) {
		t.Error("a refused upload changed the stored image")
	}
	if resp, _ := f.do(t, f.admin, http.MethodPut, upload, nil); resp.StatusCode != 204 {
		t.Errorf("with the budget back, the same upload = %d, want 204 (the slot must be free)", resp.StatusCode)
	}
}

// 33 start-of-scan markers: 422 from the handler.
func TestMoreThan32ScansIs422(t *testing.T) {
	f := newAcctFixture(t)
	body := append([]byte(nil), acctJPEG(t, 12)...)
	for bytes.Count(body, []byte{0xFF, 0xDA}) < 33 {
		body = append(body, 0xFF, 0xDA)
	}
	resp, _ := f.do(t, f.admin, http.MethodPut, body, nil)
	wantProblem(t, "PUT of a JPEG with 33 scans", resp, http.StatusUnprocessableEntity)
}

// The parts of a log line whose digits are not the handler's doing: the
// timestamp in either of the two formats these tests capture.
var logDigitNoise = regexp.MustCompile(`time=\S+|\d{4}[-/]\d{2}[-/]\d{2}|\d{2}:\d{2}:\d{2}(\.\d+)?`)

// 26. Log lines carry the account id and the outcome only: no size, no
// type, no bytes -- the new messages included.
func TestAccountLogLinesCarryTheAccountAndTheOutcomeOnly(t *testing.T) {
	f := newAcctFixture(t)
	logs := captureSweepLogs(t)
	const marker = "UPLOAD-CONTENT-MARK-5521"

	gif := append([]byte("GIF89a"), []byte(marker+strings.Repeat("z", 3000))...)
	jpegWithMarker := append(append([]byte(nil), acctJPEG(t, 13)...), []byte(marker)...)
	scans := append([]byte(nil), acctJPEG(t, 14)...)
	for bytes.Count(scans, []byte{0xFF, 0xDA}) < 40 {
		scans = append(scans, 0xFF, 0xDA)
	}
	scans = append(scans, []byte(marker)...)
	bodies := [][]byte{gif, jpegWithMarker, scans}

	f.do(t, f.admin, http.MethodPut, gif, nil)
	f.do(t, f.admin, http.MethodPut, jpegWithMarker, nil)
	f.do(t, f.admin, http.MethodPut, scans, nil)
	oldBudget := acctimage.DecodeBudget
	t.Cleanup(func() { acctimage.DecodeBudget = oldBudget })
	acctimage.DecodeBudget = time.Nanosecond
	f.do(t, f.admin, http.MethodPut, acctJPEG(t, 15), nil)
	acctimage.DecodeBudget = 3 * time.Second
	f.spy.set(func(g *acctSpy) { g.failPut = errors.New("disk full") })
	f.do(t, f.admin, http.MethodPut, acctJPEG(t, 16), nil)
	f.spy.set(func(g *acctSpy) { g.failPut = nil })
	f.do(t, f.admin, http.MethodPut, acctJPEG(t, 17), nil)
	f.do(t, f.admin, http.MethodDelete, nil, nil)

	out := logs.String()
	if !strings.Contains(out, f.id) {
		t.Fatalf("no log line names the account id:\n%s", out)
	}
	for _, line := range strings.Split(out, "\n") {
		if !strings.Contains(strings.ToLower(line), "background") {
			continue
		}
		if !strings.Contains(line, f.id) {
			t.Errorf("a Acct log line without the account id: %q", line)
		}
		low := strings.ToLower(line)
		for _, bad := range []string{marker, "gif", "image/", "content-type", " bytes", "mib", "kib", "size"} {
			if strings.Contains(low, bad) {
				t.Errorf("log line carries %q: %q", bad, line)
			}
		}
		// Look for the size everywhere except the account id and the
		// timestamp. Both are meant to be in the line and both carry digits
		// a body length can hide inside: the id is a 32-character hex string
		// generated fresh each run, and a three-digit length turns up in one
		// often enough to fail a pipeline on an unchanged tree (seen
		// 2026-12-18: size 934 matched inside account b6a9...8934ad62...).
		// Only the size itself must not be in the line.
		rest := logDigitNoise.ReplaceAllString(strings.ReplaceAll(line, f.id, ""), "")
		for _, b := range bodies {
			if strings.Contains(rest, strconv.Itoa(len(b))) {
				t.Errorf("log line carries an upload's size (%d): %q", len(b), line)
			}
		}
	}
}

// 20. A body is read once into one buffer sized from Content-Length (or the
// cap): allocation per upload stays under 4 MiB + 64 KiB, declared or
// chunked.
func TestAnUploadAllocatesNoMoreThanItsOwnBody(t *testing.T) {
	if testing.Short() {
		t.Skip("moves 4 MiB bodies")
	}
	f := newAcctFixture(t)
	body := append([]byte(nil), acctJPEG(t, 18)...)
	body = append(body, make([]byte, acctimage.MaxBytes-len(body))...) // exactly the cap
	limit := uint64(acctimage.MaxBytes + 64<<10)

	// Measured at the server's own handler, in process: an HTTP client's
	// transport and the connection (the client's 32 KiB copy buffer,
	// headers, bufio) would otherwise be counted too, because TotalAlloc is
	// process-wide, and they are not what the upload costs the server.
	routes := f.s.Routes()
	u, _ := url.Parse(f.ts.URL)
	cookies := f.admin.Jar.Cookies(u)

	for _, mode := range []string{"declared length", "chunked"} {
		t.Run(mode, func(t *testing.T) {
			var best uint64 = 1 << 62
			for attempt := 0; attempt < 4; attempt++ {
				req := httptest.NewRequest(http.MethodPut, acctRoute, bytes.NewReader(body))
				if mode == "chunked" {
					req.Body = io.NopCloser(bytes.NewReader(body))
					req.ContentLength = -1
				}
				req.Header.Set(csrfHeaderName, csrfHeaderValue)
				for _, c := range cookies {
					req.AddCookie(c)
				}
				rec := httptest.NewRecorder()
				runtime.GC()
				var m0, m1 runtime.MemStats
				runtime.ReadMemStats(&m0)
				routes.ServeHTTP(rec, req)
				runtime.ReadMemStats(&m1)
				if rec.Code != http.StatusNoContent {
					t.Fatalf("PUT of a 4 MiB body = %d, want 204", rec.Code)
				}
				if d := m1.TotalAlloc - m0.TotalAlloc; d < best {
					best = d
				}
			}
			if best > limit {
				t.Errorf("an upload allocated %d bytes (best of 4); the ruling allows %d (4 MiB + 64 KiB): read the body into one buffer, not io.ReadAll", best, limit)
			}
			t.Logf("an upload allocated %d bytes of %d allowed", best, limit)
		})
	}
}

// 22. The delete race, handler side. An account removed behind the
// session's back (a CLI command: no delete hook) while its upload is being
// read: PUT answers 401 and nothing is stored.
func TestAPutForAnAccountRemovedMidUploadIs401AndStoresNothing(t *testing.T) {
	f := newAcctFixture(t)
	op := createAccount(t, f.s, f.ts, "operator", fixtureUserPassword, gauntlet.RoleUser)
	u, _ := f.s.Auth.ByUsername("operator")
	body := acctJPEG(t, 19)

	pr, pw := io.Pipe()
	req, err := http.NewRequest(http.MethodPut, f.ts.URL+acctRoute, pr)
	if err != nil {
		t.Fatal(err)
	}
	req.ContentLength = int64(len(body))
	req.Header.Set(csrfHeaderName, csrfHeaderValue)
	type result struct {
		status int
		err    error
	}
	done := make(chan result, 1)
	go func() {
		resp, err := op.Do(req)
		if err != nil {
			done <- result{0, err}
			return
		}
		resp.Body.Close()
		done <- result{resp.StatusCode, nil}
	}()
	if _, err := pw.Write(body[:len(body)/2]); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond) // the handler is now past the session check, reading the body
	if _, err := f.s.Auth.DeleteUser(u.ID); err != nil {
		t.Fatalf("removing the account: %v", err)
	}
	if _, err := pw.Write(body[len(body)/2:]); err != nil {
		t.Fatal(err)
	}
	_ = pw.Close()
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatal(r.err)
		}
		if r.status != http.StatusUnauthorized {
			t.Errorf("PUT for an account removed mid-upload = %d, want 401", r.status)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the PUT never answered")
	}
	if keys, _ := f.spy.Keys(context.Background()); len(keys) != 0 {
		t.Errorf("an image was stored for an account that no longer exists: %v", keys)
	}
}

// 22. PUT racing the admin's account delete ends with no record, and the
// PUT answers 401 or 204-then-removed, never a surviving image. Here the
// PUT is held inside the collection's write while the admin deletes.
func TestAPutRacingTheAdminsAccountDeleteLeavesNoRecord(t *testing.T) {
	f := newAcctFixture(t)
	op := createAccount(t, f.s, f.ts, "operator", fixtureUserPassword, gauntlet.RoleUser)
	u, _ := f.s.Auth.ByUsername("operator")

	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	f.spy.set(func(g *acctSpy) {
		g.putGate = func(key string) {
			if key == u.ID {
				once.Do(func() { close(entered) })
				<-release
			}
		}
	})

	putStatus := make(chan int, 1)
	go func() {
		resp, _ := f.do(t, op, http.MethodPut, acctJPEG(t, 20), nil)
		putStatus <- resp.StatusCode
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the PUT never reached the collection")
	}
	delStatus := make(chan int, 1)
	go func() {
		resp := deleteJSON(t, f.admin, f.ts.URL+"/api/auth/users/"+u.ID, map[string]string{"password": fixtureAdminPassword})
		resp.Body.Close()
		delStatus <- resp.StatusCode
	}()
	time.Sleep(400 * time.Millisecond) // the delete has removed the account and is waiting on the store
	close(release)

	select {
	case st := <-putStatus:
		if st != http.StatusNoContent && st != http.StatusUnauthorized {
			t.Errorf("the racing PUT answered %d, want 204 or 401", st)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the PUT never answered")
	}
	select {
	case st := <-delStatus:
		if st != http.StatusOK {
			t.Errorf("the account delete answered %d, want 200", st)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the account delete never answered")
	}
	if keys, _ := f.spy.Keys(context.Background()); len(keys) != 0 {
		t.Errorf("an image survived the account's deletion: %v", keys)
	}
	if _, err := f.gs.Get(context.Background(), u.ID); !errors.Is(err, persist.ErrNotFound) {
		t.Errorf("Get for the deleted account = %v, want ErrNotFound", err)
	}
}

// wantNoPicture checks the #1715 answer for "no picture": 204, an empty
// body, no Content-Type, no ETag, and still uncacheable.
func wantNoPicture(t *testing.T, what string, resp *http.Response, body []byte) {
	t.Helper()
	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("%s: status = %d, want 204", what, resp.StatusCode)
		return
	}
	if len(body) != 0 {
		t.Errorf("%s: body = %q, want empty", what, body)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		t.Errorf("%s: Content-Type = %q, want none", what, ct)
	}
	if et := resp.Header.Get("ETag"); et != "" {
		t.Errorf("%s: ETag = %q, want none", what, et)
	}
	if cc := resp.Header.Get("Cache-Control"); cc != "no-store" {
		t.Errorf("%s: Cache-Control = %q, want no-store", what, cc)
	}
}

// #1715: no picture stored is 204, not a 404 problem the browser logs.
func TestBackgroundGetWithNoPictureIs204(t *testing.T) {
	f := newAcctFixture(t)
	resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
	wantNoPicture(t, "GET with none stored", resp, body)
}

// #1715: after DELETE, GET is 204; a stale If-None-Match with none stored
// is 204, not 304.
func TestBackgroundGetAfterDeleteAndAStaleTagWithNoPictureAre204(t *testing.T) {
	f := newAcctFixture(t)
	if resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 12), nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	resp, _ := f.do(t, f.admin, http.MethodGet, nil, nil)
	tag := resp.Header.Get("ETag")
	if resp.StatusCode != 200 || tag == "" {
		t.Fatalf("GET = %d, tag %q", resp.StatusCode, tag)
	}
	if resp, _ := f.do(t, f.admin, http.MethodDelete, nil, nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("DELETE = %d", resp.StatusCode)
	}
	resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
	wantNoPicture(t, "GET after DELETE", resp, body)
	resp, body = f.do(t, f.admin, http.MethodGet, nil, map[string]string{"If-None-Match": tag})
	wantNoPicture(t, "stale If-None-Match after DELETE", resp, body)
	resp, body = f.do(t, f.admin, http.MethodGet, nil, map[string]string{"If-None-Match": `"never-seen"`})
	wantNoPicture(t, "unknown If-None-Match with none stored", resp, body)
}

// #1715: a picture stored later shows on reload: the 204 is never cached,
// and a picture stored after a 204 is then served with 200.
func TestBackgroundPictureStoredAfterA204IsServed(t *testing.T) {
	f := newAcctFixture(t)
	resp, body := f.do(t, f.admin, http.MethodGet, nil, nil)
	wantNoPicture(t, "first GET", resp, body)
	if resp, _ := f.do(t, f.admin, http.MethodPut, acctJPEG(t, 13), nil); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT = %d", resp.StatusCode)
	}
	resp, body = f.do(t, f.admin, http.MethodGet, nil, nil)
	if resp.StatusCode != 200 || !isJPEGBytes(body) {
		t.Errorf("GET after the later PUT = %d", resp.StatusCode)
	}
}

// #1715: no session is still 401, never 204.
func TestBackgroundGetWithoutASessionIs401NotNoPicture(t *testing.T) {
	f := newAcctFixture(t)
	resp, _ := f.do(t, &http.Client{}, http.MethodGet, nil, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("GET without a session = %d, want 401", resp.StatusCode)
	}
}
