// SPDX-License-Identifier: AGPL-3.0-only

package backupsftp

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/tomlawesome/mikroview/internal/backupvault"
	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
)

// The accept loop of Serve: an accept error that is not "the listener is
// closed" is retried with a capped backoff, and never ends the drop box.

type fakeTempAcceptErr struct{}

func (fakeTempAcceptErr) Error() string   { return "fake temporary accept error" }
func (fakeTempAcceptErr) Timeout() bool   { return false }
func (fakeTempAcceptErr) Temporary() bool { return true }

// scriptedListener wraps a real listener. The next `failures` Accept calls
// fail, alternating a plain error with a Temporary() one; after that every
// call goes to the real listener.
type scriptedListener struct {
	net.Listener
	mu       sync.Mutex
	failures int
	failed   atomic.Int64
	forever  bool
}

func (l *scriptedListener) arm(n int) {
	l.mu.Lock()
	l.failures = n
	l.mu.Unlock()
}

func (l *scriptedListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	fail := l.forever || l.failures > 0
	if fail && !l.forever {
		l.failures--
	}
	l.mu.Unlock()
	if fail {
		n := l.failed.Add(1)
		if n%2 == 0 {
			return nil, fakeTempAcceptErr{}
		}
		return nil, errors.New("fake accept failure (no buffer space available)")
	}
	return l.Listener.Accept()
}

type served struct {
	addr   string
	vault  *backupvault.Vault
	h      *harness
	ln     *scriptedListener
	done   chan error
	cancel context.CancelFunc
}

// serveScripted is newHarness with the listener wrapped, and Serve's result
// kept so a test can see whether and how it returned.
func serveScripted(t *testing.T, failures int, forever bool) *served {
	t.Helper()
	v, err := backupvault.Open(t.TempDir(), retentiontest.TestKey(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	tokens := testTokens(t)
	srv := New(v, tokens, testHostKey(t))

	real, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ln := &scriptedListener{Listener: real, failures: failures, forever: forever}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ctx, ln) }()
	t.Cleanup(func() {
		cancel()
		real.Close()
	})
	return &served{
		addr: real.Addr().String(), vault: v, ln: ln, done: done, cancel: cancel,
		h: &harness{addr: real.Addr().String(), vault: v, tokens: tokens},
	}
}

func (s *served) stillServing(t *testing.T) {
	t.Helper()
	select {
	case err := <-s.done:
		t.Fatalf("Serve returned (%v) although the listener is open and the context live", err)
	default:
	}
}

func (s *served) waitReturn(t *testing.T, within time.Duration) (error, bool) {
	t.Helper()
	select {
	case err := <-s.done:
		return err, true
	case <-time.After(within):
		return nil, false
	}
}

// dialWithin is dial with a deadline on the whole handshake, which the
// ssh client's own Timeout does not cover: a server that accepted nothing
// would otherwise leave the test waiting for ever.
func dialWithin(addr, device, password string, d time.Duration) (*ssh.Client, error) {
	raw, err := net.DialTimeout("tcp", addr, d)
	if err != nil {
		return nil, err
	}
	raw.SetDeadline(time.Now().Add(d))
	cc, chans, reqs, err := ssh.NewClientConn(raw, addr, &ssh.ClientConfig{
		User:            device,
		Auth:            []ssh.AuthMethod{ssh.Password(password)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
	})
	if err != nil {
		raw.Close()
		return nil, err
	}
	raw.SetDeadline(time.Time{})
	return ssh.NewClient(cc, chans, reqs), nil
}

func uploadBackup(t *testing.T, h *harness, device, token string) {
	t.Helper()
	conn, err := dialWithin(h.addr, device, token, 5*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()
	f, err := client.Create(device + ".backup")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.Write(append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
}

func TestServeSurvivesAcceptErrorsAndServesTheNextClient(t *testing.T) {
	s := serveScripted(t, 4, false) // plain and Temporary() errors alternate

	tok := s.h.mintIngestToken(t, "rb5009")
	uploadBackup(t, s.h, "rb5009", tok)
	if got := len(s.vault.Generations("rb5009")); got != 1 {
		t.Fatalf("got %d generations after an upload that followed failed accepts, want 1", got)
	}
	if n := s.ln.failed.Load(); n != 4 {
		t.Fatalf("the listener failed %d accepts, want the 4 scripted", n)
	}
	s.stillServing(t)

	// The next client is served too, banner included.
	c, err := net.Dial("tcp", s.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 8)
	if _, err := io.ReadFull(c, buf); err != nil || !strings.HasPrefix(string(buf), "SSH-") {
		t.Fatalf("banner = %q, %v; want an SSH banner", buf, err)
	}
}

func TestFailedAcceptsDoNotAffectConnectionsAlreadyOpen(t *testing.T) {
	s := serveScripted(t, 0, false)
	tok := s.h.mintIngestToken(t, "rb5009")

	conn, err := dialWithin(s.addr, "rb5009", tok, 5*time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()
	f, err := client.Create("rb5009.backup")
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	s.ln.arm(3)
	// The first new client is taken by the Accept already waiting; the
	// loop then meets the failures, and the second client is what has to be
	// served after them.
	for i := 1; i <= 2; i++ {
		c, err := net.Dial("tcp", s.addr)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		if _, err := io.ReadFull(c, make([]byte, 4)); err != nil {
			t.Fatalf("new client %d got no banner: %v", i, err)
		}
	}

	// The connection that was open before is still usable.
	if _, err := f.Write(append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)); err != nil {
		t.Fatalf("write on the open connection: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close on the open connection: %v", err)
	}
	if got := len(s.vault.Generations("rb5009")); got != 1 {
		t.Fatalf("got %d generations from the open connection, want 1", got)
	}
}

func TestServeReturnsNilPromptlyWhenCancelledWhileWaitingToRetry(t *testing.T) {
	s := serveScripted(t, 0, true) // every accept fails

	// The ninth failure is the first followed by the full one-second wait
	// (5 ms doubling), so the cancellation below lands inside a wait longer
	// than the time allowed for Serve to return.
	deadline := time.Now().Add(15 * time.Second)
	for s.ln.failed.Load() < 9 {
		select {
		case err := <-s.done:
			t.Fatalf("Serve returned (%v) on an accept error instead of retrying", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("the accept loop never retried")
		}
		time.Sleep(5 * time.Millisecond)
	}
	s.stillServing(t)

	s.cancel()
	err, ok := s.waitReturn(t, 500*time.Millisecond)
	if !ok {
		t.Fatal("Serve did not return within 500ms of the context being cancelled while waiting to retry")
	}
	if err != nil {
		t.Fatalf("Serve returned %v after cancellation, want nil", err)
	}
}

func TestServeReturnsAnErrorWhenTheListenerIsClosedUnderIt(t *testing.T) {
	s := serveScripted(t, 0, false)
	s.stillServing(t)

	// Closing the real listener makes Accept answer net.ErrClosed with the
	// context still live.
	s.ln.Listener.Close()
	err, ok := s.waitReturn(t, 2*time.Second)
	if !ok {
		t.Fatal("Serve kept looping on a closed listener")
	}
	if err == nil {
		t.Fatal("Serve returned nil for a listener that died with the context still live, want an error")
	}
}

func TestServeCancelReturnsNilAndClosesOpenConnections(t *testing.T) {
	s := serveScripted(t, 0, false)
	tok := s.h.mintIngestToken(t, "rb5009")
	conn, err := s.h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	s.cancel()
	err, ok := s.waitReturn(t, 2*time.Second)
	if !ok || err != nil {
		t.Fatalf("Serve after cancel = (%v, returned=%v), want nil", err, ok)
	}
	waited := make(chan error, 1)
	go func() { waited <- conn.Wait() }()
	select {
	case <-waited:
	case <-time.After(2 * time.Second):
		t.Fatal("cancelling the context left an open connection alive")
	}
}
