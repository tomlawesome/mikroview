// SPDX-License-Identifier: AGPL-3.0-only

package backupsftp

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"io"
	"math"
	"net"
	"path/filepath"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/tomlawesome/gauntlet"
	gpersist "github.com/tomlawesome/gauntlet/persist"

	"github.com/tomlawesome/mikroview/internal/backupvault"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
)

// testHostKey builds an ephemeral host key for a test server -- never
// LoadOrGenerateHostKey's on-disk path, which is covered by its own test.
func testHostKey(t *testing.T) ssh.Signer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	return signer
}

func testTokens(t *testing.T) *gauntlet.TokenStore {
	t.Helper()
	ts, err := gauntlet.OpenTokenStore(sealedTokensBackend(t, persist.NewFileBackend(filepath.Join(t.TempDir(), "tokens.json"))),
		gauntlet.TokenOptions{Kinds: []gauntlet.TokenKind{gauntlet.TokenKindAPI, gauntlet.TokenKindIngest}})
	if err != nil {
		t.Fatal(err)
	}
	return ts
}

// harness stands up a real Server on a loopback port and returns an
// ssh.ClientConfig ready to dial it -- RouterOS never verifies the host
// key either (measured, #394 note 10510), so InsecureIgnoreHostKey here
// matches the real client this server actually talks to, not merely
// test convenience.
type harness struct {
	addr   string
	vault  *backupvault.Vault
	tokens *gauntlet.TokenStore
}

func newHarness(t *testing.T, key *retention.Key) *harness {
	t.Helper()
	v, err := backupvault.Open(t.TempDir(), key, nil)
	if err != nil {
		t.Fatal(err)
	}
	tokens := testTokens(t)
	srv := New(v, tokens, testHostKey(t))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()

	// Serve on the listener already open, so no readiness probe is
	// needed: a probe connection holds a slot until the server notices it
	// closed, and the connection-limit tests run with a single slot.
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = srv.Serve(ctx, ln) }()
	t.Cleanup(cancel)

	return &harness{addr: addr, vault: v, tokens: tokens}
}

func (h *harness) mintIngestToken(t *testing.T, device string) string {
	t.Helper()
	raw, _, err := h.tokens.Create("test", gauntlet.TokenKindIngest, device, nil, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func (h *harness) dial(t *testing.T, device, password string) (*ssh.Client, error) {
	t.Helper()
	cfg := &ssh.ClientConfig{
		User:            device,
		Auth:            []ssh.AuthMethod{ssh.Password(password)},
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         hangGuard,
	}
	return ssh.Dial("tcp", h.addr, cfg)
}

func TestLoginRefusedForWrongToken(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	h.mintIngestToken(t, "rb5009")
	if _, err := h.dial(t, "rb5009", "definitely-not-the-token"); err == nil {
		t.Fatal("dial with a wrong password succeeded")
	}
}

func TestLoginRefusedWhenUsernameDoesNotMatchTokenDevice(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	// The right token, presented under a different username: #394 requires
	// a login can only write inside its own folder, which starts with the
	// username actually having to match the token it was issued for.
	if _, err := h.dial(t, "hap-ax2", tok); err == nil {
		t.Fatal("dial as the wrong device with a valid token for another device succeeded")
	}
}

func TestLoginRefusedWithNoRetentionKey(t *testing.T) {
	h := newHarness(t, nil) // no key: #394's "no key, no backups"
	tok := h.mintIngestToken(t, "rb5009")
	if _, err := h.dial(t, "rb5009", tok); err == nil {
		t.Fatal("dial succeeded with no retention key configured")
	}
}

func TestUploadCommitsOnlyOnClose(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()

	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()

	body := append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)
	f, err := client.Create("rb5009.backup")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.Write(body); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	gens := h.vault.Generations("rb5009")
	if len(gens) != 1 {
		t.Fatalf("got %d generations after a completed upload, want 1", len(gens))
	}
}

// TestInterruptedTransferIsDiscarded drops the raw connection mid-upload,
// before the SFTP Close ever reaches the server -- #394's "a file is
// committed only when Close arrives; an interrupted transfer is
// discarded".
func TestInterruptedTransferIsDiscarded(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}

	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	f, err := client.Create("rb5009.backup")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := f.Write([]byte{0x88, 0xac, 0xa1, 0xb1, 'x'}); err != nil {
		t.Fatalf("write: %v", err)
	}
	// No f.Close(): sever the connection outright, as a dropped transfer
	// would.
	conn.Close()

	time.Sleep(50 * time.Millisecond) // let the server notice the close
	if got := h.vault.Generations("rb5009"); len(got) != 0 {
		t.Fatalf("got %d generations after an interrupted transfer, want 0", len(got))
	}
}

func TestWriteOnlyRefusesReadListAndOverwrite(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()

	// Write one file to have something to (attempt to) read/list/remove.
	f, err := client.Create("rb5009.backup")
	if err != nil {
		t.Fatal(err)
	}
	f.Write([]byte{0x88, 0xac, 0xa1, 0xb1})
	f.Close()

	if _, err := client.ReadDir("/"); err == nil {
		t.Error("ReadDir succeeded -- listing must be refused")
	}
	if _, err := client.Open("rb5009.backup"); err == nil {
		t.Error("Open (read) succeeded -- reading must be refused")
	}
	if err := client.Remove("rb5009.backup"); err == nil {
		t.Error("Remove succeeded -- deleting must be refused")
	}
	if err := client.Rename("rb5009.backup", "rb5009.rsc"); err == nil {
		t.Error("Rename succeeded -- renaming must be refused")
	}
}

func TestOverCapUploadFails(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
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
		t.Fatal(err)
	}
	big := bytes.Repeat([]byte("x"), backupvault.MaxFileBytes+1)
	_, werr := f.Write(big)
	cerr := f.Close()
	if werr == nil && cerr == nil {
		t.Fatal("an over-cap upload succeeded end to end")
	}
	if got := h.vault.Generations("rb5009"); len(got) != 0 {
		t.Fatalf("got %d generations after an over-cap push, want 0", len(got))
	}
}

func TestSubdirectoryDestinationRefused(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()

	if _, err := client.Create("sub/rb5009.backup"); err == nil {
		t.Error("creating inside a subdirectory succeeded -- a login must be confined to a flat area")
	}
}

func TestUnrecognisedExtensionRefused(t *testing.T) {
	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "rb5009")
	conn, err := h.dial(t, "rb5009", tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	client, err := sftp.NewClient(conn)
	if err != nil {
		t.Fatalf("sftp client: %v", err)
	}
	defer client.Close()

	if _, err := client.Create("rb5009.exe"); err == nil {
		t.Error("creating a file with an unrecognised extension succeeded")
	}
}

// TestWriteAtRejectsOutOfRangeOffsets exercises pendingWrite.WriteAt
// directly rather than through a real SFTP client: the client library
// only ever sends a non-negative offset, so the one way to reach a
// negative or overflowing off here is to call the method the way
// pkg/sftp itself does, straight off the wire value. A deferred
// recover turns a regression back into a clear test failure instead of
// crashing the whole `go test` process.
func TestWriteAtRejectsOutOfRangeOffsets(t *testing.T) {
	cases := []struct {
		name string
		off  int64
		p    []byte
	}{
		{"negative offset", -1, []byte("x")},
		{"offset overflows when added to the payload length", math.MaxInt64 - 1, []byte("xy")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := &pendingWrite{device: "rb5009", kind: backupvault.KindBackup, log: logging.New("backupsftp")}

			var n int
			var err error
			func() {
				defer func() {
					if r := recover(); r != nil {
						t.Fatalf("WriteAt(off=%d) panicked instead of returning an error: %v", tc.off, r)
					}
				}()
				n, err = w.WriteAt(tc.p, tc.off)
			}()

			if err == nil {
				t.Fatalf("WriteAt(off=%d) returned no error, want one", tc.off)
			}
			if n != 0 {
				t.Fatalf("WriteAt(off=%d) reported %d bytes written, want 0", tc.off, n)
			}
		})
	}
}

// O1-R10: the drop box must not let a host hold unlimited connections
// open, nor keep one open for ever without a finished handshake.

// TestConnectionThatNeverFinishesTheHandshakeIsClosedAfterIdleTimeout
// sends half an SSH version line and nothing more; the server must hang
// up within the idle timeout rather than wait for ever.
func TestConnectionThatNeverFinishesTheHandshakeIsClosedAfterIdleTimeout(t *testing.T) {
	old := idleTimeoutNS.Load()
	idleTimeoutNS.Store(int64(100 * time.Millisecond))
	t.Cleanup(func() { idleTimeoutNS.Store(old) })

	h := newHarness(t, retentiontest.TestKey(t))
	conn, err := net.Dial("tcp", h.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("SSH-2.0-")); err != nil {
		t.Fatal(err)
	}
	conn.SetReadDeadline(time.Now().Add(hangGuard)) // still well inside the real two minutes
	if _, err := io.ReadAll(conn); err != nil {
		t.Fatalf("server kept a connection that never finished the handshake open past the idle timeout: %v", err)
	}
}

func TestConnectionsBeyondTheGlobalLimitAreRefused(t *testing.T) {
	old := maxConnections.Load()
	maxConnections.Store(1)
	t.Cleanup(func() { maxConnections.Store(old) })

	h := newHarness(t, retentiontest.TestKey(t))
	holder, err := net.Dial("tcp", h.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Close()
	time.Sleep(50 * time.Millisecond) // let the accept loop take the slot

	rejected, err := net.Dial("tcp", h.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer rejected.Close()
	rejected.SetReadDeadline(time.Now().Add(hangGuard))
	n, err := rejected.Read(make([]byte, 64))
	if err == nil {
		t.Fatalf("got %d bytes, want the server to refuse the over-limit connection", n)
	}
	if err != io.EOF {
		t.Fatalf("over-limit connection was neither served nor closed: %v", err)
	}
}

func TestConnectionsBeyondThePerSourceLimitAreRefused(t *testing.T) {
	old := maxConnectionsPerSource.Load()
	maxConnectionsPerSource.Store(2)
	t.Cleanup(func() { maxConnectionsPerSource.Store(old) })

	h := newHarness(t, retentiontest.TestKey(t))
	refused, admitted := 0, 0
	for i := 0; i < 6; i++ {
		c, err := net.Dial("tcp", h.addr)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		c.SetReadDeadline(time.Now().Add(hangGuard))
		n, err := c.Read(make([]byte, 64))
		switch {
		case err == io.EOF:
			refused++
		case err == nil && n > 0:
			admitted++
		}
	}
	if refused != 4 || admitted != 2 {
		t.Fatalf("refused=%d admitted=%d, want refused=4 admitted=2", refused, admitted)
	}
}

// The guard: limits must not break a legitimate upload, and a finished
// connection must give its slot and per-source count back.
func TestUploadStillSucceedsWithinTheLimitsAndReleasesItsSlot(t *testing.T) {
	oldG, oldS := maxConnections.Load(), maxConnectionsPerSource.Load()
	maxConnections.Store(1)
	maxConnectionsPerSource.Store(1)
	t.Cleanup(func() { maxConnections.Store(oldG); maxConnectionsPerSource.Store(oldS) })

	h := newHarness(t, retentiontest.TestKey(t))
	tok := h.mintIngestToken(t, "r1")
	body := append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a real backup")...)
	for round := 1; round <= 2; round++ {
		// The server gives the slot back a moment after the client hangs up,
		// and refuses until then. One that leaks it refuses for good.
		conn, err := h.dial(t, "r1", tok)
		for deadline := time.Now().Add(hangGuard); err != nil && round > 1 && time.Now().Before(deadline); {
			time.Sleep(10 * time.Millisecond)
			conn, err = h.dial(t, "r1", tok)
		}
		if err != nil {
			t.Fatalf("round %d: dial: %v", round, err)
		}
		client, err := sftp.NewClient(conn)
		if err != nil {
			t.Fatalf("round %d: sftp client: %v", round, err)
		}
		f, err := client.Create("r1.backup")
		if err != nil {
			t.Fatalf("round %d: create: %v", round, err)
		}
		if _, err := f.Write(body); err != nil {
			t.Fatalf("round %d: write: %v", round, err)
		}
		if err := f.Close(); err != nil {
			t.Fatalf("round %d: close: %v", round, err)
		}
		client.Close()
		conn.Close()
	}
	if gens := h.vault.Generations("r1"); len(gens) != 2 {
		t.Fatalf("got %d generations, want 2", len(gens))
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
