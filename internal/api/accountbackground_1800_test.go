// SPDX-License-Identifier: AGPL-3.0-only

package api

// #1800: the account background upload (PUT /api/me/background) gets longer
// read and write limits than the server's 15 s, set after the sign-in and
// concurrency checks and before the body is read (120 s to read, 120 s more
// to reply). Every other route and method keeps the server's limits.
//
// Nothing here waits 15 s: the server under test has a one-second
// ReadTimeout and WriteTimeout, and the body arrives in pieces spread over
// several seconds, so the same slow body that the upload route must accept
// is one the short limits cut off. The margins are wide on purpose -- the
// body is slower than the limit by seconds, and the longer limit is 120 s --
// because the CI runner is often heavily loaded.
//
// Guard, not red: the "another route is still cut off" and "no session" cases
// describe behaviour that must not change, so they pass before the fix.

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"strings"
	"testing"
	"time"
)

const (
	slowServerLimit = time.Second
	slowPieces      = 4
	slowGap         = 800 * time.Millisecond // 3 gaps: 2.4 s, well over the limit
)

// slowBody hands out its bytes in pieces, pausing before each piece after
// the first.
type slowBody struct {
	pieces [][]byte
	i      int
}

func newSlowBody(b []byte) *slowBody {
	n := (len(b) + slowPieces - 1) / slowPieces
	var ps [][]byte
	for len(b) > 0 {
		k := n
		if k > len(b) {
			k = len(b)
		}
		ps = append(ps, b[:k])
		b = b[k:]
	}
	return &slowBody{pieces: ps}
}

func (s *slowBody) Read(p []byte) (int, error) {
	if s.i >= len(s.pieces) {
		return 0, io.EOF
	}
	if s.i > 0 {
		time.Sleep(slowGap)
	}
	n := copy(p, s.pieces[s.i])
	s.pieces[s.i] = s.pieces[s.i][n:]
	if len(s.pieces[s.i]) == 0 {
		s.i++
	}
	return n, nil
}

func newShortLimitFixture(t *testing.T) *acctFixture {
	t.Helper()
	return newShortLimitFixtureTLS(t, false)
}

// newShortLimitFixtureTLS is the same server, optionally over HTTP/2 with
// TLS as the real one runs; the admin client then trusts the test CA.
func newShortLimitFixtureTLS(t *testing.T, h2 bool) *acctFixture {
	t.Helper()
	s := newAuthTestServer(t)
	gs, spy := newAcctStore(t)
	s.AccountBackgrounds = gs
	ts := httptest.NewUnstartedServer(s.Routes())
	ts.Config.ReadTimeout = slowServerLimit
	ts.Config.WriteTimeout = slowServerLimit
	if h2 {
		ts.EnableHTTP2 = true
		ts.StartTLS()
	} else {
		ts.Start()
	}
	t.Cleanup(ts.Close)
	admin := registerAdmin(t, s, ts)
	if h2 {
		admin.Transport = ts.Client().Transport
	}
	u, ok := s.Auth.ByUsername(fixtureAdminUsername)
	if !ok {
		t.Fatal("no admin")
	}
	return &acctFixture{s: s, ts: ts, gs: gs, spy: spy, admin: admin, id: u.ID}
}

func slowPut(c *http.Client, url string, body []byte, ctype string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodPut, url, newSlowBody(body))
	if err != nil {
		return nil, err
	}
	req.ContentLength = int64(len(body))
	req.Header.Set(csrfHeaderName, csrfHeaderValue)
	req.Header.Set("Content-Type", ctype)
	return c.Do(req)
}

// The upload is accepted although its body takes longer than the server's
// read limit, and the reply still gets out after the body has taken longer
// than the server's write limit.
func TestBackgroundUploadOutlastsTheServersShortLimits(t *testing.T) {
	f := newShortLimitFixture(t)
	img := acctJPEG(t, 3)

	resp, err := slowPut(f.admin, f.ts.URL+acctRoute, img, "image/jpeg")
	if err != nil {
		t.Fatalf("slow upload was cut off: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("slow upload: status %d (%s), want 204", resp.StatusCode, b)
	}
	if _, err := f.gs.Get(context.Background(), f.id); err != nil {
		t.Errorf("the accepted image was not stored: %v", err)
	}
}

// The same slow body, sent to a different route, is still cut off by the
// server's own limits: the answer is a transport error or a 400/408, never
// the handler's own answer to a complete body.
func TestSlowBodyToAnotherRouteIsStillCutOff(t *testing.T) {
	f := newShortLimitFixture(t)
	body := []byte(`{"note":"` + strings.Repeat("slow ", 40) + `"}`)

	resp, err := slowPut(f.admin, f.ts.URL+"/api/flags/no-such-flag/note", body, "application/json")
	if err != nil {
		return // connection cut off: what the short limit does
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusRequestTimeout {
		t.Fatalf("slow body to another route got status %d, want it cut off (error, 400 or 408)", resp.StatusCode)
	}
}

// A request with no session does not get the longer limit: its slow body is
// cut off at the server's one second, and the 401 comes back then, not after
// the whole body.
func TestBackgroundUploadWithoutASessionKeepsTheShortLimit(t *testing.T) {
	f := newShortLimitFixture(t)
	addr := f.ts.Listener.Addr().String()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	// Declares a small body, sends part of it and then stalls. A server on
	// the short limit gives up on the body after about a second and
	// answers; one that had extended the limit for a stranger would wait
	// for the rest, up to its long limit.
	head := fmt.Sprintf("PUT %s HTTP/1.1\r\nHost: %s\r\n%s: %s\r\nContent-Type: image/jpeg\r\nContent-Length: 4096\r\n\r\n",
		acctRoute, addr, csrfHeaderName, csrfHeaderValue)
	if _, err := io.Copy(conn, bytes.NewReader(append([]byte(head), make([]byte, 16)...))); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(20 * time.Second))
	resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		// On the short limit the server may close the connection without
		// a reply (its write limit lapses with the read limit): that is
		// the cut-off. Only waiting out our own deadline is a failure.
		var ne net.Error
		if errors.As(err, &ne) && ne.Timeout() {
			t.Fatalf("still no answer after 20 s to an unauthenticated slow upload: the long limit was set before sign-in (%v)", err)
		}
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated upload: status %d, want 401", resp.StatusCode)
	}
}

// #1800 review: the longer limits belong to the upload request, not to the
// connection. The next slow request on the same keep-alive connection is cut
// off by the server's own short limit.
func TestSlowRequestAfterAnAcceptedUploadIsStillCutOff(t *testing.T) {
	f := newShortLimitFixture(t)
	img := acctJPEG(t, 4)

	reused := func(ctx context.Context, flag *bool) context.Context {
		return httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
			GotConn: func(i httptrace.GotConnInfo) { *flag = i.Reused },
		})
	}
	do := func(url string, body []byte, ctype string, wasReused *bool) (*http.Response, error) {
		req, err := http.NewRequestWithContext(reused(context.Background(), wasReused), http.MethodPut, url, newSlowBody(body))
		if err != nil {
			return nil, err
		}
		req.ContentLength = int64(len(body))
		req.Header.Set(csrfHeaderName, csrfHeaderValue)
		req.Header.Set("Content-Type", ctype)
		return f.admin.Do(req)
	}

	var first, second bool
	resp, err := do(f.ts.URL+acctRoute, img, "image/jpeg", &first)
	if err != nil {
		t.Fatalf("slow upload was cut off: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("slow upload: status %d, want 204", resp.StatusCode)
	}

	note := []byte(`{"note":"` + strings.Repeat("slow ", 40) + `"}`)
	resp, err = do(f.ts.URL+"/api/flags/no-such-flag/note", note, "application/json", &second)
	if !second {
		t.Skip("the second request did not reuse the connection; nothing to say about it")
	}
	if err != nil {
		return // cut off: what the short limit does
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest && resp.StatusCode != http.StatusRequestTimeout {
		t.Fatalf("slow request after an upload, on the same connection: status %d, want it cut off (error, 400 or 408)", resp.StatusCode)
	}
}

// The slow upload is accepted over HTTP/2 with TLS too, as the real server
// runs it.
func TestBackgroundUploadOutlastsTheShortLimitsOverHTTP2(t *testing.T) {
	f := newShortLimitFixtureTLS(t, true)
	img := acctJPEG(t, 5)

	resp, err := slowPut(f.admin, f.ts.URL+acctRoute, img, "image/jpeg")
	if err != nil {
		t.Fatalf("slow upload over HTTP/2 was cut off: %v", err)
	}
	defer resp.Body.Close()
	if resp.ProtoMajor != 2 {
		t.Fatalf("test did not run over HTTP/2: %s", resp.Proto)
	}
	if resp.StatusCode != http.StatusNoContent {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("slow upload over HTTP/2: status %d (%s), want 204", resp.StatusCode, b)
	}
	if _, err := f.gs.Get(context.Background(), f.id); err != nil {
		t.Errorf("the accepted image was not stored: %v", err)
	}
}
