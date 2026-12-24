// SPDX-License-Identifier: AGPL-3.0-only

package recoverykeys

import (
	"bytes"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// #1534: where hard links are unsupported the pepper is created exclusively
// at its final name, so a second first-time command can read it half written.
// A reader that meets a half-written file waits briefly and reads again; a
// file that stays unreadable is still refused; an existing pepper is never
// overwritten (#1485, so no rename over the final name).
//
// Nothing here depends on tight timing: the writer finishes after a pause
// far shorter than any sensible wait, and every wait on the code under test
// has a generous ceiling that only a hang would reach.

const halfWrittenCeiling = 60 * time.Second

type pepperResult struct {
	p   []byte
	err error
}

// loadWithin runs loadOrCreatePepper and fails the test if it has not
// returned within the ceiling, so a retry loop cannot hang the run.
func loadWithin(t *testing.T, path string) pepperResult {
	t.Helper()
	done := make(chan pepperResult, 1)
	go func() {
		p, err := loadOrCreatePepper(path)
		done <- pepperResult{p, err}
	}()
	select {
	case r := <-done:
		return r
	case <-time.After(halfWrittenCeiling):
		t.Fatalf("loadOrCreatePepper(%s) did not return within %v", path, halfWrittenCeiling)
		return pepperResult{}
	}
}

func TestReaderOfAHalfWrittenPepperWaitsAndReadsAgain(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pepper")
	theirs := bytes.Repeat([]byte{0x3a}, 32)
	full := hex.EncodeToString(theirs)
	// The completing write runs on a timer; the test must not end, or
	// report from it, before it has finished.
	var wg sync.WaitGroup
	var werr error
	t.Cleanup(func() {
		wg.Wait()
		if werr != nil {
			t.Errorf("rival completing write: %v", werr)
		}
	})
	// The rival's write is seen half done when our create finds the name
	// taken, and completes shortly after.
	seamLink(t, func(string, string) error {
		if err := os.WriteFile(path, []byte(full[:len(full)/2]), 0o600); err != nil {
			t.Errorf("rival half write: %v", err)
		}
		wg.Add(1)
		time.AfterFunc(50*time.Millisecond, func() {
			defer wg.Done()
			werr = os.WriteFile(path, []byte(full), 0o600)
		})
		return syscall.ENOTSUP
	})
	r := loadWithin(t, path)
	if r.err != nil {
		t.Fatalf("a half-written pepper that completes was refused: %v", r.err)
	}
	if !bytes.Equal(r.p, theirs) {
		t.Fatalf("returned %x, want the rival's %x", r.p, theirs)
	}
	assertFileHoldsPepper(t, path, theirs)
}

// slowFinalFile writes half of the pepper to the final name, announces it,
// and writes the rest only once released.
type slowFinalFile struct {
	pepperFile
	half, release chan struct{}
	once          sync.Once
}

func (f *slowFinalFile) WriteString(s string) (int, error) {
	n, err := f.pepperFile.WriteString(s[:len(s)/2])
	if err != nil {
		return n, err
	}
	// Flush so a reader really sees the short file.
	if err := f.pepperFile.Sync(); err != nil {
		return n, err
	}
	f.once.Do(func() { close(f.half) })
	<-f.release
	m, err := f.pepperFile.WriteString(s[len(s)/2:])
	return n + m, err
}

func TestTwoFirstTimeCommandsWithoutHardLinksAgreeOnOnePepper(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pepper")
	seamLink(t, func(string, string) error { return syscall.ENOTSUP })
	half, release := make(chan struct{}), make(chan struct{})
	orig := openPepperFile
	t.Cleanup(func() { openPepperFile = orig })
	openPepperFile = func(n string, flag int, perm os.FileMode) (pepperFile, error) {
		f, err := orig(n, flag, perm)
		if err != nil || n != path {
			return f, err
		}
		return &slowFinalFile{pepperFile: f, half: half, release: release}, nil
	}

	first := make(chan pepperResult, 1)
	go func() {
		p, err := loadOrCreatePepper(path)
		first <- pepperResult{p, err}
	}()
	select {
	case <-half:
	case <-time.After(halfWrittenCeiling):
		t.Fatal("the first command never started writing")
	}
	// The second command arrives while the file is short; the first
	// finishes a moment later.
	time.AfterFunc(50*time.Millisecond, func() { close(release) })
	b := loadWithin(t, path)
	var a pepperResult
	select {
	case a = <-first:
	case <-time.After(halfWrittenCeiling):
		t.Fatal("the first command did not return")
	}
	if a.err != nil || b.err != nil {
		t.Fatalf("both first-time commands must succeed: first %v, second %v", a.err, b.err)
	}
	if len(a.p) != 32 || !bytes.Equal(a.p, b.p) {
		t.Fatalf("the two commands disagree: %x vs %x", a.p, b.p)
	}
	assertFileHoldsPepper(t, path, a.p)
}

func TestAPepperThatStaysUnreadableIsStillRefusedWithinBoundedTime(t *testing.T) {
	path := filepath.Join(t.TempDir(), "pepper")
	stuck := []byte("3a3a3a3a") // short, and nobody is going to finish it
	seamLink(t, func(string, string) error {
		if err := os.WriteFile(path, stuck, 0o600); err != nil {
			t.Errorf("rival write: %v", err)
		}
		return syscall.ENOTSUP
	})
	start := time.Now()
	r := loadWithin(t, path)
	if r.err == nil {
		t.Fatalf("a pepper that stays short was accepted: %x", r.p)
	}
	if !errors.Is(r.err, ErrInvalidRecoveryKey) || !strings.Contains(r.err.Error(), "recovery pepper is unreadable") {
		t.Fatalf("error = %v, want the unreadable-pepper refusal", r.err)
	}
	if d := time.Since(start); d > 30*time.Second {
		t.Fatalf("refusal took %v, want a bounded wait", d)
	}
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, stuck) {
		t.Fatalf("the unreadable file was changed: %q, %v", got, err)
	}
}
