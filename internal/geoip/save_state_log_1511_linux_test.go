// SPDX-License-Identifier: AGPL-3.0-only

package geoip

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// logLines returns the non-empty lines logged so far.
func logLines(l *logBuf) []string {
	var out []string
	for _, ln := range strings.Split(l.String(), "\n") {
		if strings.TrimSpace(ln) != "" {
			out = append(out, ln)
		}
	}
	return out
}

// wordingOf is a log line with the timestamp and the variable error text
// removed: what is left is the level and the message's fixed wording.
func wordingOf(line string) string {
	if strings.HasPrefix(line, "time=") {
		if i := strings.IndexByte(line, ' '); i >= 0 {
			line = line[i+1:]
		}
	}
	if i := strings.Index(line, " ("); i >= 0 {
		return line[:i]
	}
	return line
}

func levelOf(line string) string {
	for _, f := range strings.Fields(line) {
		if strings.HasPrefix(f, "level=") {
			return f
		}
	}
	return ""
}

// #1511: saveState returned silently from a marshal, chmod or write
// failure while it warned about the others. Every failure is logged, at
// the same level, with one wording. The write failure is caused with
// RLIMIT_FSIZE (every write fails with EFBIG, the runtime ignores the
// SIGXFSZ); the already-logged failure (a directory the process cannot
// create a file in) is the reference for level and wording. The marshal
// and chmod failures cannot be caused from outside.
func TestSaveStateLogsEveryFailureAlike1511(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("running as root: directory permissions do not stop root, so the reference failure cannot be caused")
	}

	// Reference: a read-only cache directory (already logged today).
	roDir := filepath.Join(t.TempDir(), "geoip")
	if err := os.Mkdir(roDir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(roDir, 0o700) })
	roLogs := &logBuf{}
	m := New(Options{CacheDir: roDir, Log: slog.New(slog.NewTextHandler(roLogs, nil))})
	t.Cleanup(m.Close)
	m.saveState()
	ro := logLines(roLogs)
	if len(ro) != 1 {
		t.Fatalf("reference failure logged %d lines, want 1:\n%s", len(ro), roLogs.String())
	}

	// The silent one: the temp file is created, then the write fails.
	wDir := filepath.Join(t.TempDir(), "geoip")
	wLogs := &logBuf{}
	m2 := New(Options{CacheDir: wDir, Log: slog.New(slog.NewTextHandler(wLogs, nil))})
	t.Cleanup(m2.Close)
	if err := os.MkdirAll(wDir, 0o700); err != nil {
		t.Fatal(err)
	}
	var old syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_FSIZE, &old); err != nil {
		t.Skipf("cannot read RLIMIT_FSIZE: %v", err)
	}
	if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &syscall.Rlimit{Cur: 0, Max: old.Max}); err != nil {
		t.Skipf("cannot lower RLIMIT_FSIZE: %v", err)
	}
	m2.saveState()
	if err := syscall.Setrlimit(syscall.RLIMIT_FSIZE, &old); err != nil {
		t.Fatalf("cannot restore RLIMIT_FSIZE: %v", err)
	}

	w := logLines(wLogs)
	if len(w) != 1 {
		t.Fatalf("a failed state write logged %d lines, want 1:\n%s", len(w), wLogs.String())
	}
	if levelOf(w[0]) != levelOf(ro[0]) {
		t.Errorf("write failure logged at %q, reference failure at %q", levelOf(w[0]), levelOf(ro[0]))
	}
	if wordingOf(w[0]) != wordingOf(ro[0]) {
		t.Errorf("write failure wording differs from the reference:\n  %s\n  %s", wordingOf(w[0]), wordingOf(ro[0]))
	}
	if _, err := os.Stat(filepath.Join(wDir, stateFileName)); err == nil {
		t.Error("a state file exists although the write failed")
	}
}
