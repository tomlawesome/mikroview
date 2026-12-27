// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/tomlawesome/mikroview/internal/store"
)

// These tests are written against wsMaxMessageBytes, the per-connection
// read limit handleWS must enforce (#1490). A client message over it ends
// the connection with close code 1009 (message too big).

// wsWaitCtx bounds a websocket read or write so a hung test fails instead of
// hanging, without guessing how slow a loaded runner may be. The deadline
// comes from the test binary's own -timeout, less a margin so the test still
// reports its own failure rather than dying with the whole binary; with no
// deadline set it falls back to a minute. Every exchange in this file takes
// milliseconds when the server behaves, so nothing here needs a tighter
// bound, and a tighter bound is what made three of these tests flake: this
// package takes over 500 s under -race on a shared runner, where a fixed
// three seconds is inside the noise (#1777).
func wsWaitCtx(t *testing.T) (context.Context, context.CancelFunc) {
	t.Helper()
	if d, ok := t.Deadline(); ok {
		if m := d.Add(-5 * time.Second); m.After(time.Now()) {
			return context.WithDeadline(context.Background(), m)
		}
		return context.WithDeadline(context.Background(), d)
	}
	return context.WithTimeout(context.Background(), time.Minute)
}

func assertWSClosedTooBig(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	ctx, cancel := wsWaitCtx(t)
	defer cancel()
	for {
		_, _, err := conn.Read(ctx)
		if err == nil {
			continue // an event frame may legitimately arrive first
		}
		if got := websocket.CloseStatus(err); got != 1009 {
			t.Fatalf("close code = %d, want 1009 (message too big); err: %v", got, err)
		}
		return
	}
}

func signedInWS(t *testing.T) (*Server, *httptest.Server, *websocket.Conn) {
	t.Helper()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	t.Cleanup(ts.Close)
	client := registerAdmin(t, s, ts)
	conn := dialWSAs(t, ts, sessionIDFromJar(t, s, client, ts.URL))
	assertWSAlive(t, s, conn, 1)
	return s, ts, conn
}

func assertServerStillServes(t *testing.T, s *Server, ts *httptest.Server) {
	t.Helper()
	client := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	conn := dialWSAs(t, ts, sessionIDFromJar(t, s, client, ts.URL))
	assertWSAlive(t, s, conn, 2)
}

func TestHandleWSOversizeMessageClosesWith1009(t *testing.T) {
	t.Parallel()
	s, ts, conn := signedInWS(t)

	big := []byte(strings.Repeat("a", 2*int(wsMaxMessageBytes)+1))
	ctx, cancel := wsWaitCtx(t)
	defer cancel()
	_ = conn.Write(ctx, websocket.MessageText, big) // may fail once the server closes
	assertWSClosedTooBig(t, conn)

	assertServerStillServes(t, s, ts)
}

func TestHandleWSJustOverTheLimitClosesWith1009(t *testing.T) {
	t.Parallel()
	s, ts, conn := signedInWS(t)

	ctx, cancel := wsWaitCtx(t)
	defer cancel()
	_ = conn.Write(ctx, websocket.MessageText, []byte(strings.Repeat("a", int(wsMaxMessageBytes)+1)))
	assertWSClosedTooBig(t, conn)

	assertServerStillServes(t, s, ts)
}

func TestHandleWSFragmentedOversizeIsCutOff(t *testing.T) {
	t.Parallel()
	s, ts, conn := signedInWS(t)

	ctx, cancel := wsWaitCtx(t)
	defer cancel()
	w, err := conn.Writer(ctx, websocket.MessageText)
	if err != nil {
		t.Fatal(err)
	}
	chunk := []byte(strings.Repeat("b", 1024))
	for sent := 0; sent < 2*int(wsMaxMessageBytes)+len(chunk); sent += len(chunk) {
		if _, err := w.Write(chunk); err != nil {
			break // server already cut us off
		}
	}
	_ = w.Close()
	assertWSClosedTooBig(t, conn)

	assertServerStillServes(t, s, ts)
}

// The browser (frontend/src/lib/ws.ts) never calls send() on /api/ws, so
// the only client traffic today is control frames (pong, close) and, from
// other clients, small text frames. Those must stay accepted.
func TestHandleWSRealisticClientTrafficStillAccepted(t *testing.T) {
	shrinkWSPingInterval(t, 20*time.Millisecond)
	s, _, conn := signedInWS(t)

	ctx, cancel := wsWaitCtx(t)
	defer cancel()
	for _, msg := range []string{"", "{}", `{"type":"ping"}`, strings.Repeat("x", 1024)} {
		if err := conn.Write(ctx, websocket.MessageText, []byte(msg)); err != nil {
			t.Fatal(err)
		}
	}
	s.Hub.Broadcast(store.Event{ID: 3})
	var env wsEnvelope
	if err := wsjson.Read(ctx, conn, &env); err != nil {
		t.Fatalf("connection did not stay usable: %v", err)
	}
}
