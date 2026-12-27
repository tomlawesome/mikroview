// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/tomlawesome/gauntlet"
	gpersist "github.com/tomlawesome/gauntlet/persist"

	"github.com/tomlawesome/mikroview/internal/backupvault"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
	"github.com/tomlawesome/mikroview/internal/settings"
)

// The drop box's switch when its listener dies on its own, and when an old
// listener's exit arrives after a newer one is up.

type syncBuf struct {
	mu sync.Mutex
	b  strings.Builder
}

func (s *syncBuf) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuf) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// backupHangGuard bounds the waits in this file for something that happens at
// once when the drop box works. It only stops a broken one hanging the test,
// so it is far longer than a busy machine needs; a pass never waits for it.
const backupHangGuard = 60 * time.Second

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(backupHangGuard)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out after %v waiting for %s", backupHangGuard, what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// requireBanner connects and waits for the server's SSH banner.
func requireBanner(t *testing.T, addr string) {
	t.Helper()
	c, err := net.DialTimeout("tcp", addr, backupHangGuard)
	if err != nil {
		t.Fatalf("connecting to %s: %v", addr, err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(backupHangGuard))
	buf := make([]byte, 4)
	if _, err := io.ReadFull(c, buf); err != nil || string(buf) != "SSH-" {
		t.Fatalf("no SSH banner from %s: %q, %v", addr, buf, err)
	}
}

func newOpenBackupRuntime(t *testing.T, log *slog.Logger, set *settings.Store) *backupRuntime {
	t.Helper()
	cfg := backupSwitchConfig(t, "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r := newBackupRuntime(ctx, log, cfg, set, nil, nil)
	t.Cleanup(r.Stop)
	if err := r.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	return r
}

// A listener that dies while the box is meant to be open leaves the switch
// reading closed, not open on a port nothing serves.
func TestBackupRuntimeStateReadsClosedWhenTheListenerDies(t *testing.T) {
	logs := &syncBuf{}
	r := newOpenBackupRuntime(t, slog.New(slog.NewTextHandler(logs, nil)), unpersistedSettings(t))
	if open, _ := r.State(); !open {
		t.Fatal("not open after Start")
	}

	ln := r.ln
	ln.Close()

	waitUntil(t, "State() to read closed after the listener died", func() bool {
		open, port := r.State()
		return !open && port == ""
	})
	waitUntil(t, "the listener's death to be logged at Error level", func() bool {
		return strings.Contains(logs.String(), "level=ERROR")
	})
}

func TestBackupRuntimeStartsAgainAfterTheListenerDied(t *testing.T) {
	r := newOpenBackupRuntime(t, quietLog(), unpersistedSettings(t))
	ln := r.ln
	ln.Close()
	waitUntil(t, "State() to read closed", func() bool {
		open, _ := r.State()
		return !open
	})

	if err := r.Start(); err != nil {
		t.Fatalf("Start after the listener died: %v", err)
	}
	if open, _ := r.State(); !open {
		t.Fatal("State() reads closed after Start")
	}
	requireBanner(t, r.ln.Addr().String())
}

func TestBackupRuntimeStopAfterTheListenerDiedLeavesItClosed(t *testing.T) {
	r := newOpenBackupRuntime(t, quietLog(), unpersistedSettings(t))
	ln := r.ln
	ln.Close()
	waitUntil(t, "State() to read closed", func() bool {
		open, _ := r.State()
		return !open
	})

	r.Stop()
	if open, port := r.State(); open || port != "" {
		t.Fatalf("State() after Stop = (%v, %q), want closed", open, port)
	}
	r.Stop()
}

// The listener dying is not an admin moving the switch: the stored
// position is left exactly as it was.
func TestBackupRuntimeListenerDeathLeavesTheStoredPositionAlone(t *testing.T) {
	set := unpersistedSettings(t)
	at := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := set.SetBackup(settings.Backup{Enabled: true, ChangedAt: at, ChangedBy: "alice"}); err != nil {
		t.Fatal(err)
	}
	cfg := backupSwitchConfig(t, "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r := newBackupRuntime(ctx, quietLog(), cfg, set, nil, nil)
	t.Cleanup(r.Stop)
	if open, _ := r.State(); !open {
		t.Fatal("a stored open position came up closed")
	}

	ln := r.ln
	ln.Close()
	waitUntil(t, "State() to read closed", func() bool {
		open, _ := r.State()
		return !open
	})

	got, ok := set.Backup()
	if !ok || !got.Enabled || got.ChangedBy != "alice" || !got.ChangedAt.Equal(at) {
		t.Fatalf("stored position = (%+v, %v), want it unchanged: open, alice, %v", got, ok, at)
	}
}

// An old listener's late exit must not close or clear a newer one.
func TestBackupRuntimeLateExitOfAnOldListenerLeavesTheNewOneOpen(t *testing.T) {
	r := newOpenBackupRuntime(t, quietLog(), unpersistedSettings(t))
	r.Stop()
	if err := r.Start(); err != nil {
		t.Fatalf("second Start: %v", err)
	}
	addr := r.ln.Addr().String()

	end := time.Now().Add(500 * time.Millisecond)
	for time.Now().Before(end) {
		if open, _ := r.State(); !open {
			t.Fatal("State() read closed after Start, Stop, Start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	requireBanner(t, addr)
}

// The same, at the one moment that matters: the old listener's death is
// handled only once the newer one is up. The test above cannot arrange
// that, because a listener Stop closed ends without an error.
func TestBackupRuntimeDeathOfAnOldListenerHandledLateLeavesTheNewOneOpen(t *testing.T) {
	r := newOpenBackupRuntime(t, quietLog(), unpersistedSettings(t))
	old := r.ln
	r.Stop()
	if err := r.Start(); err != nil {
		t.Fatalf("second Start: %v", err)
	}

	r.listenerDied(old, net.ErrClosed)

	if open, _ := r.State(); !open {
		t.Fatal("State() reads closed after an old listener's death was handled late")
	}
	requireBanner(t, r.ln.Addr().String())
}

func freeLoopbackAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	return addr
}

func TestBackupRuntimeConcurrentStartsAndStops(t *testing.T) {
	addr := freeLoopbackAddr(t)
	cfg := backupSwitchConfig(t, addr)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r := newBackupRuntime(ctx, quietLog(), cfg, unpersistedSettings(t), nil, nil)
	t.Cleanup(r.Stop)

	var errs [2]error
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			errs[i] = r.Start()
		}()
	}
	close(start)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("concurrent Start %d returned %v, want nil", i+1, err)
		}
	}
	if open, _ := r.State(); !open {
		t.Fatal("State() reads closed after two Starts")
	}
	requireBanner(t, addr)

	start = make(chan struct{})
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			r.Stop()
		}()
	}
	close(start)
	wg.Wait()
	if open, port := r.State(); open || port != "" {
		t.Fatalf("State() after two Stops = (%v, %q), want closed", open, port)
	}
	// One listener existed, and it is gone: nothing still answers.
	if c, err := net.DialTimeout("tcp", addr, time.Second); err == nil {
		c.Close()
		t.Error("something still listens on the port after Stop: a second listener leaked")
	}
}

// Closing the drop box ends a connection already logged in: an upload on it
// fails and nothing is stored.
func TestBackupRuntimeStopRefusesAnUploadOnALoggedInConnection(t *testing.T) {
	key := retentiontest.TestKey(t)
	vault, err := backupvault.Open(t.TempDir(), key, nil)
	if err != nil {
		t.Fatal(err)
	}
	tokens, err := gauntlet.OpenTokenStore(sealedTokensBackend(t, persist.NewFileBackend(filepath.Join(t.TempDir(), "tokens.json"))),
		gauntlet.TokenOptions{Kinds: []gauntlet.TokenKind{gauntlet.TokenKindAPI, gauntlet.TokenKindIngest}})
	if err != nil {
		t.Fatal(err)
	}
	tok, _, err := tokens.Create("test", gauntlet.TokenKindIngest, "rb5009", nil, time.Now())
	if err != nil {
		t.Fatal(err)
	}

	cfg := backupSwitchConfig(t, "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	r := newBackupRuntime(ctx, quietLog(), cfg, unpersistedSettings(t), vault, tokens)
	t.Cleanup(r.Stop)
	if err := r.Start(); err != nil {
		t.Fatal(err)
	}
	addr := r.ln.Addr().String()

	raw, err := net.DialTimeout("tcp", addr, backupHangGuard)
	if err != nil {
		t.Fatal(err)
	}
	raw.SetDeadline(time.Now().Add(backupHangGuard))
	cc, chans, reqs, err := ssh.NewClientConn(raw, addr, &ssh.ClientConfig{
		User:            "rb5009",
		Auth:            []ssh.AuthMethod{ssh.Password(tok)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
	})
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	raw.SetDeadline(time.Time{})
	conn := ssh.NewClient(cc, chans, reqs)
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()

	r.Stop()

	body := append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)
	failed := false
	if f, err := client.Create("rb5009.backup"); err != nil {
		failed = true
	} else if _, err := f.Write(body); err != nil {
		failed = true
	} else if err := f.Close(); err != nil {
		failed = true
	}
	if !failed {
		t.Error("an upload on a connection that was logged in when the box closed succeeded")
	}
	if got := len(vault.Generations("rb5009")); got != 0 {
		t.Errorf("%d generations stored after the box closed, want 0", got)
	}
}

// sealedTokensBackend seals a token-store backend under a test key:
// gauntlet refuses a token store that holds its document in the clear.
func sealedTokensBackend(t *testing.T, inner gpersist.Backend) gpersist.Backend {
	t.Helper()
	b, err := gpersist.Encrypt(inner, bytes.Repeat([]byte("k"), gpersist.MinKeyBytes), gpersist.EncryptOptions{Label: "tokens"})
	if err != nil {
		t.Fatal(err)
	}
	return b
}
