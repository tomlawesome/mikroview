// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bufio"
	"context"
	"encoding/base64"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/tomlawesome/mikroview/internal/hub"
	"github.com/tomlawesome/mikroview/internal/store"
)

// The tests below use github.com/coder/websocket as the client so they pin the
// wire behaviour of /api/ws (JSON pushes, keep-alive, close codes) and keep
// holding whichever library the server is built on (#1559).

// wsHangGuard bounds the waits here for something that happens within
// milliseconds when the server works. It only stops a broken server hanging
// the test, so it is far longer than a busy machine needs; a pass never
// waits for it.
const wsHangGuard = 30 * time.Second

// dialWSPlain opens /api/ws with optional upgrade headers.
func dialWSPlain(t *testing.T, ts *httptest.Server, header http.Header) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/ws"
	ctx, cancel := context.WithTimeout(context.Background(), wsHangGuard)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: header})
	if err != nil {
		t.Fatalf("dialing /api/ws: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn
}

// readEnv reads one JSON envelope.
func readEnv(t *testing.T, conn *websocket.Conn) wsEnvelope {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), wsHangGuard)
	defer cancel()
	var env wsEnvelope
	if err := wsjson.Read(ctx, conn, &env); err != nil {
		t.Fatalf("reading a JSON frame failed: %v", err)
	}
	return env
}

func TestHandleWSBroadcastsInsertedEvents(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	conn := dialWSPlain(t, ts, nil)

	// Give the server a moment to register the client before broadcasting,
	// since Register() happens inside the handler goroutine after Upgrade.
	time.Sleep(50 * time.Millisecond)

	s.Hub.Broadcast(store.Event{ID: 99, Action: store.ActionAccept, SrcIP: "10.0.0.1"})

	env := readEnv(t, conn)

	if env.Type != "events" || len(env.Events) != 1 || env.Events[0].ID != 99 {
		t.Errorf("unexpected envelope: %+v", env)
	}
}

func TestHandleWSBatchesMultipleEvents(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	conn := dialWSPlain(t, ts, nil)

	time.Sleep(50 * time.Millisecond)

	for i := 0; i < 5; i++ {
		s.Hub.Broadcast(store.Event{ID: uint64(i)})
	}

	// Batching means these 5 rapid broadcasts should arrive in very few
	// frames -- but not necessarily exactly one. This test's own setup
	// sleep (above) is the same duration as wsBatchInterval, so the
	// server's flush ticker can legitimately fire in the middle of the
	// broadcast loop and split it across two frames; that's a real,
	// valid outcome of the ticker/channel race, not a bug, so asserting
	// on a single frame here was flaky by construction. Accumulate
	// across frames instead, and only fail if batching isn't happening
	// at all (i.e. one frame per event).
	seen := map[uint64]bool{}
	frames := 0
	for len(seen) < 5 && frames < 5 {
		env := readEnv(t, conn)
		frames++
		for _, e := range env.Events {
			seen[e.ID] = true
		}
	}

	if len(seen) != 5 {
		t.Errorf("expected all 5 events to arrive, got %d across %d frames", len(seen), frames)
	}
	if frames > 2 {
		t.Errorf("expected batching to deliver 5 rapid events in at most 2 frames, took %d", frames)
	}
}

// --- #375: a revoked session's socket must close, not keep streaming ----

// shrinkWSPingInterval swaps wsPingInterval (see its own doc comment) down
// to d for the duration of the calling test, so a test proving the
// revalidation-on-ping behaviour doesn't have to wait out a real 30s tick.
func shrinkWSPingInterval(t *testing.T, d time.Duration) {
	t.Helper()
	prev := wsPingInterval
	wsPingInterval = d
	t.Cleanup(func() { wsPingInterval = prev })
}

// dialWSAs opens a live-tail connection carrying sessionID as its cookie,
// the same way a browser's WebSocket upgrade would -- the dialer doesn't
// share a cookie jar with an *http.Client, so the value has to be attached
// to the upgrade request by hand.
func dialWSAs(t *testing.T, ts *httptest.Server, sessionID string) *websocket.Conn {
	t.Helper()
	return dialWSPlain(t, ts, http.Header{"Cookie": []string{sessionCookieName + "=" + sessionID}})
}

// assertWSAlive proves events are still reaching conn -- the "before" half
// of every test below, so a later close is known to be the revocation
// firing rather than the connection having never worked.
func assertWSAlive(t *testing.T, s *Server, conn *websocket.Conn, eventID uint64) {
	t.Helper()
	s.Hub.Broadcast(store.Event{ID: eventID})
	readEnv(t, conn)
}

// assertWSClosesCleanly waits for conn to close, and requires
// the close to have arrived as a real WebSocket close frame carrying the
// policy-violation code 1008 (see closeRevoked) rather than the connection
// merely going dead: a clean close is what makes the browser's onclose (and
// so ws.ts's reconnect loop) fire the same way a normal disconnect does.
func assertWSClosesCleanly(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), wsHangGuard)
	defer cancel()
	_, _, err := conn.Read(ctx)
	if err == nil {
		t.Fatal("expected the connection to close, but it kept delivering")
	}
	if got := websocket.CloseStatus(err); got != 1008 {
		t.Errorf("close status = %d, want 1008 (policy violation) as a real close frame; err: %v", got, err)
	}
	if !strings.Contains(err.Error(), "session no longer valid") {
		t.Errorf("close reason missing from %v, want \"session no longer valid\"", err)
	}
}

// TestHandleWSClosesOnLogout is the first of #375's three revocation
// paths: SessionStore.Revoke, called by handleAuthLogout for exactly the
// session the caller is using.
func TestHandleWSClosesOnLogout(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	client := registerAdmin(t, s, ts)
	sessionID := sessionIDFromJar(t, s, client, ts.URL)

	conn := dialWSAs(t, ts, sessionID)
	assertWSAlive(t, s, conn, 1)

	// The same session logging out from "another tab" -- a second request
	// carrying the identical cookie, which is what a second tab in the
	// same browser context actually sends.
	postJSON(t, client, ts.URL+"/api/auth/logout", map[string]any{}).Body.Close()

	assertWSClosesCleanly(t, conn)
}

// TestHandleWSClosesOnPasswordChange is #375's second path:
// SessionStore.RevokeAllForUser, called by handleAuthChangePassword. It
// revokes every session for the account -- including the caller's own,
// which a freshly minted cookie papers over for ordinary requests (see
// TestChangePasswordRotatesTheSessionAndEndsOthers) but not for a socket
// that already has the old, now-dead session ID baked into its request.
// This proves the *other* session's socket -- the one the "sign out
// everywhere" promise is actually about -- closes.
func TestHandleWSClosesOnPasswordChange(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	admin := registerAdmin(t, s, ts)
	other := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	otherSessionID := sessionIDFromJar(t, s, other, ts.URL)

	conn := dialWSAs(t, ts, otherSessionID)
	assertWSAlive(t, s, conn, 1)

	resp := postJSON(t, admin, ts.URL+"/api/auth/password", changePasswordRequest{
		CurrentPassword: fixtureAdminPassword,
		NewPassword:     "a-brand-new-password",
	})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("change password returned %d, want 200", resp.StatusCode)
	}

	assertWSClosesCleanly(t, conn)
}

// TestHandleWSClosesOnAccountDeletion is #375's third path:
// SessionStore.RevokeAllForUser, called by handleAuthDeleteUser -- "Sessions
// and tokens go with it" (auth.go:690).
func TestHandleWSClosesOnAccountDeletion(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	admin := registerAdmin(t, s, ts)
	postJSON(t, admin, ts.URL+"/api/auth/users", createUserRequest{
		Username: "viewer", Password: fixtureUserPassword, Role: "user",
	}).Body.Close()
	viewer, ok := s.Auth.ByUsername("viewer")
	if !ok {
		t.Fatal("the account under test was not created")
	}

	viewerClient := loggedInClient(t, ts.URL, "viewer", fixtureUserPassword)
	seedFactor(t, s, ts, "viewer") // #1253: needed before /api/ws below
	viewerSessionID := sessionIDFromJar(t, s, viewerClient, ts.URL)

	conn := dialWSAs(t, ts, viewerSessionID)
	assertWSAlive(t, s, conn, 1)

	// gauntlet asks the admin for their password to delete an account.
	resp := deleteJSON(t, admin, ts.URL+"/api/auth/users/"+viewer.ID, map[string]string{"password": fixtureAdminPassword})
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete user returned %d, want 200", resp.StatusCode)
	}

	assertWSClosesCleanly(t, conn)
}

// TestHandleWSStaysOpenForAValidSession guards against the revalidation
// itself becoming the bug -- a socket must survive any number of ping
// cycles while its session is untouched, not just fail to survive a
// revoked one.
func TestHandleWSStaysOpenForAValidSession(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	client := registerAdmin(t, s, ts)
	sessionID := sessionIDFromJar(t, s, client, ts.URL)

	conn := dialWSAs(t, ts, sessionID)

	// Outlive several revalidation ticks before checking anything.
	time.Sleep(150 * time.Millisecond)

	assertWSAlive(t, s, conn, 42)
}

// TestHandleWSSendsAChangedFrame pins the wire shape the browser reads a
// change notice off (#1064's follow-up): its own frame, naming what
// changed and nothing else, delivered on a socket carrying no events at
// all -- which is exactly the instance a freshly pushed table arrives on.
func TestHandleWSSendsAChangedFrame(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()

	conn := dialWSPlain(t, ts, nil)

	// Same reason as the broadcast tests above: Register happens inside
	// the handler goroutine, after the upgrade.
	time.Sleep(50 * time.Millisecond)

	s.Hub.Notify(hub.ChangeRouterState)

	env := readEnv(t, conn)
	if env.Type != "changed" || env.Change != hub.ChangeRouterState {
		t.Errorf("envelope = %+v, want type \"changed\" naming %q", env, hub.ChangeRouterState)
	}
	if len(env.Events) != 0 {
		t.Errorf("a changed frame carried %d events; it must carry none", len(env.Events))
	}
}

// TestHandleWSKeepsAnIdleConnectionAliveAcrossPings: server pings arrive every
// wsPingInterval and a client that answers them (the library does it on its
// reads) stays connected with nothing else flowing; a push after many ping
// cycles is still delivered.
func TestHandleWSKeepsAnIdleConnectionAliveAcrossPings(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()

	client := registerAdmin(t, s, ts)
	conn := dialWSAs(t, ts, sessionIDFromJar(t, s, client, ts.URL))

	type result struct {
		env wsEnvelope
		err error
	}
	got := make(chan result, 1)
	go func() {
		var r result
		r.err = wsjson.Read(context.Background(), conn, &r.env)
		got <- r
	}()

	// Many ping/pong rounds with no application traffic at all.
	time.Sleep(300 * time.Millisecond)
	select {
	case r := <-got:
		t.Fatalf("idle connection delivered or closed on its own: %+v, %v", r.env, r.err)
	default:
	}

	s.Hub.Broadcast(store.Event{ID: 7})
	select {
	case r := <-got:
		if r.err != nil {
			t.Fatalf("idle connection died across pings: %v", r.err)
		}
		if r.env.Type != "events" || len(r.env.Events) != 1 || r.env.Events[0].ID != 7 {
			t.Errorf("unexpected envelope: %+v", r.env)
		}
	case <-time.After(wsHangGuard):
		t.Fatal("no push arrived on the idle connection")
	}
}

// TestHandleWSAcceptsAMessageAtTheLimit: the limit is a ceiling, not a cut
// below it -- a client message of exactly wsMaxMessageBytes keeps the
// connection open.
func TestHandleWSAcceptsAMessageAtTheLimit(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()
	conn := dialWSPlain(t, ts, nil)

	ctx, cancel := context.WithTimeout(context.Background(), wsHangGuard)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, []byte(strings.Repeat("x", int(wsMaxMessageBytes)))); err != nil {
		t.Fatalf("writing a message at the limit: %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	s.Hub.Broadcast(store.Event{ID: 5})
	if env := readEnv(t, conn); env.Type != "events" {
		t.Errorf("unexpected envelope after an at-limit message: %+v", env)
	}
}

// TestHandleWSNormalCloseHandshake: a client close with 1000 completes the
// handshake (the server echoes a close frame) and the server releases its
// hub slot.
func TestHandleWSNormalCloseHandshake(t *testing.T) {
	t.Parallel()
	s, _ := newTestServer(t)
	ts := httptest.NewServer(s.mux())
	defer ts.Close()
	conn := dialWSPlain(t, ts, nil)
	assertWSAlive(t, s, conn, 1)

	if err := conn.Close(websocket.StatusNormalClosure, "bye"); err != nil {
		t.Fatalf("close handshake did not complete cleanly: %v", err)
	}
}

// --- #1559: silent-peer and mute-peer teardown --------------------------

func shrinkWSTimings(t *testing.T, ping, pong, grace time.Duration) {
	t.Helper()
	p, q, g := wsPingInterval, wsPongTimeout, wsCloseGrace
	wsPingInterval, wsPongTimeout, wsCloseGrace = ping, pong, grace
	t.Cleanup(func() { wsPingInterval, wsPongTimeout, wsCloseGrace = p, q, g })
}

// trackWS wraps h so the test learns when a /api/ws handler returns.
func trackWS(h http.Handler) (http.Handler, <-chan time.Time) {
	done := make(chan time.Time, 4)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.ServeHTTP(w, r)
		if r.URL.Path == "/api/ws" {
			done <- time.Now()
		}
	}), done
}

// rawWSUpgrade does the WebSocket upgrade by hand over TCP and then leaves
// the connection alone: it never reads another byte or answers any frame.
func rawWSUpgrade(t *testing.T, ts *httptest.Server, cookie string) net.Conn {
	t.Helper()
	c, err := net.Dial("tcp", strings.TrimPrefix(ts.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	req := "GET /api/ws HTTP/1.1\r\nHost: " + strings.TrimPrefix(ts.URL, "http://") + "\r\n" +
		"Upgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Key: " + base64.StdEncoding.EncodeToString(make([]byte, 16)) + "\r\nSec-WebSocket-Version: 13\r\n"
	if cookie != "" {
		req += "Cookie: " + sessionCookieName + "=" + cookie + "\r\n"
	}
	if _, err := c.Write([]byte(req + "\r\n")); err != nil {
		t.Fatal(err)
	}
	_ = c.SetReadDeadline(time.Now().Add(wsHangGuard))
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, nil)
	if err != nil || resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade failed: %v %v", resp, err)
	}
	return c
}

// A peer that upgrades and then never answers a ping is dropped once
// wsPongTimeout has passed since the upgrade -- not before, not never.
func TestHandleWSDropsASilentPeerAfterPongTimeout(t *testing.T) {
	const pong = 600 * time.Millisecond
	shrinkWSTimings(t, 50*time.Millisecond, pong, time.Second)
	s, _ := newTestServer(t)
	h, done := trackWS(s.mux())
	ts := httptest.NewServer(h)
	defer ts.Close()

	rawWSUpgrade(t, ts, "")
	start := time.Now()

	select {
	case end := <-done:
		if el := end.Sub(start); el < pong-100*time.Millisecond {
			t.Errorf("handler returned after %v, before wsPongTimeout %v", el, pong)
		}
	case <-time.After(wsHangGuard):
		t.Fatalf("handler still running %v after a silent upgrade (wsPongTimeout %v)", wsHangGuard, pong)
	}
}

// A revoked session whose peer never answers the close frame is torn down
// after about wsCloseGrace, and the handler returns.
func TestHandleWSRevokedSessionWithMutePeerIsTornDownWithinGrace(t *testing.T) {
	const grace = 400 * time.Millisecond
	shrinkWSTimings(t, 20*time.Millisecond, time.Minute, grace)
	s := newAuthTestServer(t)
	h, done := trackWS(s.Routes())
	ts := httptest.NewServer(h)
	defer ts.Close()

	client := registerAdmin(t, s, ts)
	sessionID := sessionIDFromJar(t, s, client, ts.URL)
	rawWSUpgrade(t, ts, sessionID)
	time.Sleep(100 * time.Millisecond) // let the handler start its loop

	revoked := time.Now()
	postJSON(t, client, ts.URL+"/api/auth/logout", map[string]any{}).Body.Close()

	select {
	case end := <-done:
		el := end.Sub(revoked)
		if el < grace-100*time.Millisecond {
			t.Errorf("handler returned after %v, before the close grace %v", el, grace)
		}
		if el > grace+4*time.Second {
			t.Errorf("handler took %v to return, want about wsCloseGrace %v", el, grace)
		}
	case <-time.After(grace + 8*time.Second):
		t.Fatal("handler never returned for a revoked session with a mute peer (leaked)")
	}
}

// --- #1787: a slow close frame must still reach the client ---------------

// closeDelayConn delays the one write that starts a WebSocket close frame
// (first byte 0x88: FIN plus the close opcode, unmasked as a server sends
// it) and passes every other write straight on. coder/websocket builds a
// control frame's header and payload in its buffer and flushes it as a
// single Write, so the close frame is what Write sees at its start.
type closeDelayConn struct {
	net.Conn
	delay   time.Duration
	delayed *atomic.Bool
}

func (c closeDelayConn) Write(p []byte) (int, error) {
	if len(p) > 0 && p[0] == 0x88 {
		c.delayed.Store(true)
		time.Sleep(c.delay)
	}
	return c.Conn.Write(p)
}

// closeDelayListener wraps each accepted connection in a closeDelayConn.
type closeDelayListener struct {
	net.Listener
	delay   time.Duration
	delayed *atomic.Bool
}

func (l closeDelayListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return closeDelayConn{Conn: c, delay: l.delay, delayed: l.delayed}, nil
}

// TestHandleWSRevokedCloseFrameSentSlowlyStillArrives pins #1787: when a
// session is signed out the server ends its live connection with close code
// 1008 and reason "session no longer valid", and a close message that takes
// a few seconds to send because the server is busy must still reach the
// client rather than the client seeing a dropped connection with no code.
// Only wsPingInterval is shrunk, so revocation is noticed quickly; the
// production wsCloseGrace stays in force.
func TestHandleWSRevokedCloseFrameSentSlowlyStillArrives(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s := newAuthTestServer(t)
	var delayed atomic.Bool
	ts := httptest.NewUnstartedServer(s.Routes())
	ts.Listener = closeDelayListener{Listener: ts.Listener, delay: 2 * time.Second, delayed: &delayed}
	ts.Start()
	defer ts.Close()

	client := registerAdmin(t, s, ts)
	sessionID := sessionIDFromJar(t, s, client, ts.URL)

	conn := dialWSAs(t, ts, sessionID)
	assertWSAlive(t, s, conn, 1)

	postJSON(t, client, ts.URL+"/api/auth/logout", map[string]any{}).Body.Close()

	assertWSClosesCleanly(t, conn)
	if !delayed.Load() {
		t.Error("the wrapper never saw a close frame to delay, so the test proved nothing")
	}
}
