// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/tomlawesome/mikroview/internal/hub"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/store"
)

var wsLogger = logging.New("ws")

// errWSPingPanicked is what a ping goroutine reports if it panicked
// before Ping returned; the connection is then dropped.
var errWSPingPanicked = errors.New("websocket ping panicked")

const (
	wsBatchInterval = 50 * time.Millisecond
	wsBatchMaxSize  = 100
	wsWriteTimeout  = 10 * time.Second
	// wsMaxMessageBytes caps one message from the client, fragments
	// summed (#1490). The browser (frontend/src/lib/ws.ts) never calls
	// send() on /api/ws -- its only traffic is control frames -- so 4 KiB
	// leaves ample room for any small text frame a non-browser client
	// might send while stopping a peer making the reader buffer
	// arbitrarily large messages. Over the limit, coder/websocket sends
	// close 1009 (message too big) and Read returns ErrMessageTooBig,
	// which the reader loop treats like any other end of the connection.
	wsMaxMessageBytes int64 = 4 << 10
)

// wsPingInterval also doubles as the session-revalidation cadence (see the
// pingTicker.C case in handleWS below) -- a var, not a const, so a test can
// shrink it rather than waiting out a real 30s tick. maxClients in
// internal/hub does the same for the same reason.
var wsPingInterval = 30 * time.Second

// wsPongTimeout and wsCloseGrace are vars, not consts, so tests can shrink
// them; handleWS copies both once per connection.
var (
	// wsPongTimeout bounds how long after its last pong (or the upgrade)
	// a peer may go without answering a ping before the connection is
	// treated as dead and dropped.
	wsPongTimeout = 60 * time.Second
	// wsCloseGrace bounds how long a revoked connection may take to send
	// its close frame and hear the peer's own close frame back before
	// handleWS tears the TCP connection down anyway. Without the wait the
	// teardown races the peer's reply: a well-behaved client (every
	// WebSocket library's default close handling, every browser) echoes a
	// close frame on receipt, and if the TCP connection is already gone
	// that echo fails with a broken pipe -- which the peer then reports
	// instead of the clean close it actually received (#416).
	//
	// 10 s because coder/websocket allows 5 s to send the frame and then
	// 5 s for the answer. A shorter limit here cut off a frame that a busy
	// server was still sending, and the peer saw a bare drop with no code
	// (#1787). A mute or hostile peer costs at most this long, once, on a
	// connection that is sent no more events.
	wsCloseGrace = 10 * time.Second
)

// wsAcceptOptions leaves coder/websocket's own origin check on
// (InsecureSkipVerify false, no OriginPatterns): it admits a request with
// no Origin header or one whose host equals the request's Host, and
// refuses anything else with 403. checkOrigin below runs first and is at
// least as strict, so it decides and answers with the API's usual problem
// body; the library's check stays on as a second lock rather than being
// switched off (#1559). Compression stays off, as it was under gorilla.
var wsAcceptOptions = &websocket.AcceptOptions{
	CompressionMode: websocket.CompressionDisabled,
}

// checkOrigin requires a cross-site WebSocket upgrade to come from this
// origin. A session cookie is a real credential, and cookies are
// attached to cross-site requests regardless of CORS/fetch-origin rules
// -- SameSite=Lax alone isn't a guaranteed defence for a WebSocket
// upgrade specifically, so this check is required, not redundant with
// the gate's cookie check: same-origin is what actually stops a
// malicious page opening a WS connection with a victim's cookie and
// streaming every firewall event out of it.
//
// This used to open with `if s.Auth.Count() == 0 { return true }`,
// justified as "mikroview's default, fully-open, trusted-LAN
// deployment" -- a deployment shape that no longer exists. It was also
// unreachable: /api/ws is not on the gate's bootstrap list, so the gate
// returns 503 before handleWS runs while Count()==0.
//
// Unreachable is not the same as harmless, and this codebase has
// already made that argument about itself once: callerIsAdmin's doc
// comment records deleting a callerIsAdminOrOpen bypass that was
// likewise unreachable, because it "read as 'anonymous callers are
// admins under some condition', and would have become live again the
// moment the auth gate was loosened." Identical reasoning, so it goes the
// same way. See #282.
func (s *Server) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// No Origin header at all is normal for a same-origin
		// non-browser client (curl, server-to-server) -- browsers always
		// send one on a cross-site request, so its absence isn't the
		// attack this check defends against.
		return true
	}
	u, err := url.Parse(origin)
	return err == nil && u.Host == r.Host
}

//apitype:export WSEnvelope
type wsEnvelope struct {
	Type    string        `json:"type"`
	Events  []store.Event `json:"events,omitempty"`
	Dropped uint64        `json:"dropped,omitempty"`
	// Change is set on a "changed" frame and names what changed, never
	// what it changed to -- see hub.Change. The client refetches through
	// the ordinary API, so this stream never becomes a second, partial
	// copy of an endpoint's answer that could drift from it.
	Change hub.Change `json:"change,omitempty"`
}

// closeRevoked starts a real WebSocket close handshake (code 1008,
// policy violation) rather than just dropping the TCP connection. An
// abrupt drop and a close frame both fire the browser's onclose, but a
// close frame carries a code and reason a client-side log or future
// diagnostic can read, rather than looking identical to a network blip.
//
// conn.Close writes the frame and then waits for the peer's answering
// frame, which handleWS's reader goroutine receives; it runs in its own
// goroutine so handleWS can bound the whole of it by wsCloseGrace, and the
// deferred CloseNow in handleWS waits for it to finish.
func closeRevoked(conn *websocket.Conn) {
	go func() {
		defer logging.Recover(wsLogger)
		_ = conn.Close(websocket.StatusPolicyViolation, "session no longer valid")
	}()
}

// wsWrite sends v as one JSON text frame, bounded by wsWriteTimeout. A
// write that times out closes the connection (coder/websocket does so
// when a write's context expires) and returns an error.
func wsWrite(conn *websocket.Conn, v any) error {
	ctx, cancel := context.WithTimeout(context.Background(), wsWriteTimeout)
	defer cancel()
	return wsjson.Write(ctx, conn, v)
}

// handleWS serves the live-tail feed: after the client has loaded a
// snapshot via GET /api/events, this pushes every subsequently inserted
// event, unfiltered, batched every wsBatchInterval (or wsBatchMaxSize,
// whichever comes first) into a single WS frame. The frontend applies
// filters client-side — see docs/configuration.md for the rationale.
//
// The gate only authenticates once, at the HTTP upgrade -- the request
// that carries the session cookie is otherwise never looked at again for
// the socket's whole lifetime. Left alone, that means logout, a password
// change ("sign out everywhere"), and account deletion all revoke the
// session in Sessions/Auth without the open socket ever finding out, so a
// stolen cookie kept streaming live firewall events after every other
// endpoint had started 401ing it (#375).
//
// The fix piggybacks on the ping/pong keepalive that already exists for a
// different reason (detecting a dead TCP peer): every pingTicker.C tick,
// before sending the ping, ask the gate whether it would still admit r
// (Gate.StillSignedIn): Protect's own decision -- the session, its
// account, the session cutoff, the role and the doors -- made without
// touching anything. The re-check is traffic the server generates for
// itself, not the person, so it must not slide the session's idle
// expiry: an open tab with nobody at it idles out at the idle limit
// like any other (#1448, NIST SP 800-63B section 7.2). A closed-over
// *http.Request stays valid for this the whole time; nothing about it
// changes across the connection's life. If
// the session no longer checks out, the socket sends a real close frame
// (so the browser's onclose fires and its reconnect logic runs, landing
// back on the login screen once the next reconnect attempt 401s) and
// returns.
//
// This was chosen over threading a session ID into the hub and having
// Sessions.Revoke/RevokeAllForUser push a close to matching connections:
// it reuses the one piece of code that already knows every invalidation
// rule instead of duplicating them on a second, push-driven path that
// could drift from the request-time one; it needs no new state anywhere
// (no connection registry keyed by session, no wiring from the account
// stores back out to internal/hub or internal/api); and it costs
// one session lookup plus one account lookup every 30s per open socket. The
// trade-off is bounded latency instead of instant revocation -- worst
// case one wsPingInterval plus however long the write takes, not the
// wsPongTimeout window (that only bounds a *dead* peer going unnoticed,
// which is a different failure than a *revoked but still alive* one).
// For the blast radius here (read-only access to an already-open stream,
// not credentials or write access), that bound is an acceptable,
// documented trade against the complexity of a push-based alternative --
// see #375 for the fuller reasoning.
func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !s.checkOrigin(r) {
		writeProblem(w, http.StatusForbidden, "cross-origin WebSocket connections are not allowed")
		return
	}
	// Registered before the upgrade, so a refusal is a plain HTTP 503
	// the browser can read, rather than a WebSocket that opens and then
	// closes for no stated reason. Each subscriber costs several MiB the
	// moment it registers (see hub.clientQueueSize), so this is a real
	// limit rather than a formality.
	sub, err := s.Hub.Register()
	if err != nil {
		writeProblem(w, http.StatusServiceUnavailable, "too many live connections are already open; close another tab and retry")
		return
	}
	defer sub.Unregister()

	conn, err := websocket.Accept(w, r, wsAcceptOptions)
	if err != nil {
		return
	}
	defer func() { _ = conn.CloseNow() }()

	conn.SetReadLimit(wsMaxMessageBytes)

	// coder/websocket processes control frames (pong, close) only inside
	// a Read, so a dedicated reader is required both for them and to
	// detect the client going away; we don't expect any application
	// messages from the client. Any read error ends the connection
	// quietly, including ErrMessageTooBig from an oversize message
	// (#1490): that is the client's fault, not a server error. Cancelling
	// readCtx while a Read is blocked closes the connection outright,
	// which is how the revoked-session path enforces wsCloseGrace.
	readCtx, cancelRead := context.WithCancel(context.Background())
	defer cancelRead()
	closed := make(chan struct{})
	go func() {
		defer close(closed)
		defer logging.Recover(wsLogger)
		for {
			if _, _, err := conn.Read(readCtx); err != nil {
				return
			}
		}
	}()

	// Keep-alive: one ping at a time, each allowed until wsPongTimeout
	// after the last pong (or the upgrade) for its answer -- the same
	// window gorilla's read deadline gave, which every pong pushed back.
	// A ping that goes unanswered by then fails, and the connection is
	// dropped. Ping waits for its pong, so it runs off the main loop and
	// reports back on pingDone; a tick while one is outstanding skips
	// sending another.
	// Read the timing settings once per connection: tests shrink these
	// package vars, and a handler left over from an earlier test must not
	// read them while a later test writes them.
	pongTimeout, closeGrace := wsPongTimeout, wsCloseGrace
	pongDeadline := time.Now().Add(pongTimeout)
	var pingDone chan error

	batchTicker := time.NewTicker(wsBatchInterval)
	defer batchTicker.Stop()
	pingTicker := time.NewTicker(wsPingInterval)
	defer pingTicker.Stop()

	batch := make([]store.Event, 0, wsBatchMaxSize)
	flush := func() bool {
		if len(batch) == 0 {
			return true
		}
		// Dropped is the cumulative total for this connection, not a delta
		// -- the client just needs to know "have I ever missed events,"
		// not track deltas itself.
		if err := wsWrite(conn, wsEnvelope{Type: "events", Events: batch, Dropped: sub.Dropped()}); err != nil {
			return false
		}
		batch = batch[:0]
		return true
	}

	for {
		select {
		case <-closed:
			return
		case e := <-sub.Events:
			batch = append(batch, e)
			if len(batch) >= wsBatchMaxSize && !flush() {
				return
			}
		case change := <-sub.Notices:
			// Its own frame rather than a field on the next event batch:
			// a quiet network produces no batches at all, and a pushed
			// table arriving on an instance nothing is currently
			// logging is exactly when the screen most needs telling.
			if err := wsWrite(conn, wsEnvelope{Type: "changed", Change: change}); err != nil {
				return
			}
		case err := <-pingDone:
			pingDone = nil
			if err != nil {
				return
			}
			pongDeadline = time.Now().Add(pongTimeout)
		case <-batchTicker.C:
			if !flush() {
				return
			}
		case <-pingTicker.C:
			// Checked before sending the ping, not after: this is about
			// the session's validity, a separate question from the
			// peer's liveness that the ping/pong/pongDeadline machinery
			// already answers, and there's no reason to spend a write on
			// a socket that's about to be closed anyway. See the doc
			// comment above for why this is the revalidation point.
			if s.Gate.StillSignedIn(r) != nil {
				closeRevoked(conn)
				// The reader goroutine returns when the peer's answering
				// close frame (or anything else fatal) arrives, so waiting
				// on it here is waiting for the close handshake to finish
				// -- bounded by wsCloseGrace, see its doc comment (#416).
				// Past the grace, cancelling the reader's context drops
				// the TCP connection.
				select {
				case <-closed:
				case <-time.After(closeGrace):
					cancelRead()
				}
				return
			}
			if pingDone == nil {
				done := make(chan error, 1)
				pingDone = done
				go func(deadline time.Time) {
					// Always report back, even after a recovered panic: a
					// ping that never reports would stop all later pings,
					// and with no read deadline a dead peer would then hold
					// its slot until restart.
					err := errWSPingPanicked
					defer func() { done <- err }()
					defer logging.Recover(wsLogger)
					ctx, cancel := context.WithDeadline(context.Background(), deadline)
					defer cancel()
					err = conn.Ping(ctx)
				}(pongDeadline)
			}
		}
	}
}
