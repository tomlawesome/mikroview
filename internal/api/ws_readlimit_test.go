// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// These tests are written against wsMaxMessageBytes, the per-connection
// read limit handleWS must pass to conn.SetReadLimit (#1490).

func assertWSClosedTooBig(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		_, _, err := conn.ReadMessage()
		if err == nil {
			continue // an event frame may legitimately arrive first
		}
		ce, ok := err.(*websocket.CloseError)
		if !ok {
			t.Fatalf("expected a close frame, got %v (%T)", err, err)
		}
		if ce.Code != websocket.CloseMessageTooBig {
			t.Fatalf("close code = %d, want 1009 (message too big)", ce.Code)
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
	t.Cleanup(func() { conn.Close() })
	assertWSAlive(t, s, conn, 1)
	return s, ts, conn
}

func assertServerStillServes(t *testing.T, s *Server, ts *httptest.Server) {
	t.Helper()
	client := loggedInClient(t, ts.URL, "admin", fixtureAdminPassword)
	conn := dialWSAs(t, ts, sessionIDFromJar(t, s, client, ts.URL))
	defer conn.Close()
	assertWSAlive(t, s, conn, 2)
}

func TestHandleWSOversizeMessageClosesWith1009(t *testing.T) {
	s, ts, conn := signedInWS(t)

	big := []byte(strings.Repeat("a", 2*int(wsMaxMessageBytes)+1))
	_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
	_ = conn.WriteMessage(websocket.TextMessage, big) // may fail once the server closes
	assertWSClosedTooBig(t, conn)

	assertServerStillServes(t, s, ts)
}

func TestHandleWSFragmentedOversizeWithPongsIsCutOff(t *testing.T) {
	s, ts, conn := signedInWS(t)

	w, err := conn.NextWriter(websocket.TextMessage)
	if err != nil {
		t.Fatal(err)
	}
	chunk := []byte(strings.Repeat("b", 4096)) // roughly one fragment per write
	deadline := time.Now().Add(5 * time.Second)
	for sent := 0; sent < 2*int(wsMaxMessageBytes)+len(chunk) && time.Now().Before(deadline); sent += len(chunk) {
		if _, err := w.Write(chunk); err != nil {
			break // server already cut us off
		}
		if err := conn.WriteControl(websocket.PongMessage, nil, time.Now().Add(time.Second)); err != nil {
			break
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

	for i := 0; i < 3; i++ {
		if err := conn.WriteControl(websocket.PongMessage, nil, time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	for _, msg := range []string{"", "{}", `{"type":"ping"}`, strings.Repeat("x", 1024)} {
		if err := conn.WriteMessage(websocket.TextMessage, []byte(msg)); err != nil {
			t.Fatal(err)
		}
	}
	assertWSAlive(t, s, conn, 3)
}
