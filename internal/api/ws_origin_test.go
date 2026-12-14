// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// The upgrade's origin rule (checkOrigin, #282) pinned on the wire so it
// holds whichever library does the upgrade (#1559): no Origin header and
// a same-origin Origin are admitted; any other origin is refused with 403
// before the upgrade, carrying the session cookie or not.
func TestHandleWSOriginRule(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)
	cookie := sessionCookieName + "=" + sessionIDFromJar(t, s, client, ts.URL)

	dial := func(origin string) (*websocket.Conn, *http.Response, error) {
		hdr := http.Header{"Cookie": []string{cookie}}
		if origin != "" {
			hdr.Set("Origin", origin)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/api/ws", &websocket.DialOptions{HTTPHeader: hdr})
	}

	for _, origin := range []string{"", ts.URL} {
		conn, _, err := dial(origin)
		if err != nil {
			t.Fatalf("origin %q: same-origin upgrade refused: %v", origin, err)
		}
		assertWSAlive(t, s, conn, 1)
		_ = conn.CloseNow()
	}

	for _, origin := range []string{
		"http://evil.example",
		"http://evil.example:" + ts.URL[strings.LastIndex(ts.URL, ":")+1:],
		strings.Replace(ts.URL, "127.0.0.1", "localhost", 1),
		"null",
	} {
		conn, resp, err := dial(origin)
		if err == nil {
			_ = conn.CloseNow()
			t.Errorf("origin %q: cross-origin upgrade was accepted", origin)
			continue
		}
		if resp == nil || resp.StatusCode != http.StatusForbidden {
			t.Errorf("origin %q: want 403, got %v (err %v)", origin, resp, err)
		}
	}
}
