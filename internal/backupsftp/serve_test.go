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

// hangGuard bounds every wait here for something that happens at once when
// the server works. It only stops a broken server hanging the test, so it is
// far longer than a busy machine needs; a pass never waits for it.
const hangGuard = 60 * time.Second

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
// kept so a test can see whether and how it returned. Each opt adjusts the
// server before it starts.
func serveScripted(t *testing.T, failures int, forever bool, opts ...func(*Server)) *served {
	t.Helper()
	v, err := backupvault.Open(t.TempDir(), retentiontest.TestKey(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	tokens := testTokens(t)
	srv := New(v, tokens, testHostKey(t))
	for _, opt := range opts {
		opt(srv)
	}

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

func (s *served) waitReturn(t *testing.T) (error, bool) {
	t.Helper()
	select {
	case err := <-s.done:
		return err, true
	case <-time.After(hangGuard):
		return nil, false
	}
}

// dialGuarded is dial with hangGuard as a deadline on the whole handshake, which the
// ssh client's own Timeout does not cover: a server that accepted nothing
// would otherwise leave the test waiting for ever.
func dialGuarded(addr, device, password string) (*ssh.Client, error) {
	raw, err := net.DialTimeout("tcp", addr, hangGuard)
	if err != nil {
		return nil, err
	}
	raw.SetDeadline(time.Now().Add(hangGuard))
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
	conn, err := dialGuarded(h.addr, device, token)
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
	c.SetReadDeadline(time.Now().Add(hangGuard))
	buf := make([]byte, 8)
	if _, err := io.ReadFull(c, buf); err != nil || !strings.HasPrefix(string(buf), "SSH-") {
		t.Fatalf("banner = %q, %v; want an SSH banner", buf, err)
	}
}

func TestFailedAcceptsDoNotAffectConnectionsAlreadyOpen(t *testing.T) {
	s := serveScripted(t, 0, false)
	tok := s.h.mintIngestToken(t, "rb5009")

	conn, err := dialGuarded(s.addr, "rb5009", tok)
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
		c.SetReadDeadline(time.Now().Add(hangGuard))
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
	// The waits before the full one-second one end at once; that one never
	// ends, so only the cancellation can bring Serve back from it.
	waiting := make(chan struct{})
	var once sync.Once
	s := serveScripted(t, 0, true, func(srv *Server) { // every accept fails
		srv.retryAfter = func(d time.Duration) <-chan time.Time {
			if d < time.Second {
				ended := make(chan time.Time, 1)
				ended <- time.Time{}
				return ended
			}
			once.Do(func() { close(waiting) })
			return nil
		}
	})

	select {
	case <-waiting:
	case err := <-s.done:
		t.Fatalf("Serve returned (%v) on an accept error instead of retrying", err)
	case <-time.After(hangGuard):
		t.Fatal("the accept loop never reached its one-second wait")
	}
	s.stillServing(t)

	s.cancel()
	err, ok := s.waitReturn(t)
	if !ok {
		t.Fatal("Serve sat out its wait to retry although the context was cancelled")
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
	s.ln.Close()
	err, ok := s.waitReturn(t)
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
	err, ok := s.waitReturn(t)
	if !ok || err != nil {
		t.Fatalf("Serve after cancel = (%v, returned=%v), want nil", err, ok)
	}
	waited := make(chan error, 1)
	go func() { waited <- conn.Wait() }()
	select {
	case <-waited:
	case <-time.After(hangGuard):
		t.Fatal("cancelling the context left an open connection alive")
	}
}
