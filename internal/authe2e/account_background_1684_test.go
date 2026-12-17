// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

// #1684 ruling (/tmp/plan/step-9-ruling.md), through the real binary:
// one record per account, per-record failure isolation, admission control
// and the backup bundle. Written from the ruling alone, before the code
// exists. The decode deadline and the delete race are in internal/api and
// internal/acctimage: the budget is a package variable a child process cannot
// shorten, and the race needs a held write.
//
// Guesses where the ruling is silent (also in the commit message):
//   - the directory is <data>/account-backgrounds/ beside preferences.json,
//     one <account id>.json per account;
//   - the damaged-record Error line names the account id and the word
//     "damaged" (the ruling quotes: "the account background image for account
//     <id> is damaged and is not served; a new upload replaces it");
//   - the backup's closing line says "skipped" and the number, on a line
//     that also says "image";
//   - a restore entry with a bad key is dropped with a warning that quotes
//     the key, and the restore still exits 0;
//   - a held upload is a request whose body stops partway: the server read
//     timeout is 15 s, so a hold lasts well under that.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/backup"
)

func acctDirOf(a *app) string { return a.file("account-backgrounds") }

func acctRecordOf(a *app, id string) string { return filepath.Join(acctDirOf(a), id+".json") }

func skipIfRoot(t *testing.T) {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("file permissions do not stop root")
	}
}

func listDir(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("reading %s: %v", dir, err)
	}
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	sort.Strings(out)
	return out
}

func logLinesWith(a *app, subs ...string) []string {
	var out []string
	for _, l := range strings.Split(a.log(), "\n") {
		ok := true
		for _, s := range subs {
			if !strings.Contains(strings.ToLower(l), strings.ToLower(s)) {
				ok = false
			}
		}
		if ok {
			out = append(out, l)
		}
	}
	return out
}

func appExited(a *app) bool {
	select {
	case <-a.exited:
		return true
	default:
		return false
	}
}

// ---- each account in its own file / row -----------------------------------------

func TestAccountBackgroundEachAccountIsItsOwnSealedFile(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 120, 80, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 120, 80, 2, 90), "image/jpeg")
	a := acctGet(t, g.c)
	g.w.a.stop()

	if names := listDir(t, acctDirOf(g.w.a)); !equalNames(names, []string{adminID + ".json", bobID + ".json"}) {
		// a lock file is allowed, nothing else
		var extra []string
		for _, n := range names {
			if n != adminID+".json" && n != bobID+".json" && n != ".lock" {
				extra = append(extra, n)
			}
		}
		if len(extra) > 0 || !contains(names, adminID+".json") || !contains(names, bobID+".json") {
			t.Errorf("account-backgrounds/ holds %v, want one <account id>.json each (and at most .lock)", names)
		}
	}
	for _, f := range dataFiles(t, g.w.a) {
		if f == "account-backgrounds.json" {
			t.Error("the single document account-backgrounds.json is still written")
		}
	}
	for _, id := range []string{adminID, bobID} {
		raw := readBytes(t, acctRecordOf(g.w.a, id))
		if bytes.Contains(raw, []byte("/9j/")) || bytes.Contains(raw, []byte("JFIF")) || bytes.Contains(raw, []byte(`"jpeg"`)) {
			t.Errorf("record %s holds the image or its framing in the clear", id)
		}
		if fi, _ := os.Stat(acctRecordOf(g.w.a, id)); fi != nil && fi.Mode().Perm()&0o077 != 0 {
			t.Errorf("record %s mode %v, want owner only", id, fi.Mode().Perm())
		}
	}
	// A record file copied onto the other account's name does not open there.
	adminRec := readBytes(t, acctRecordOf(g.w.a, adminID))
	if err := os.WriteFile(acctRecordOf(g.w.a, bobID), adminRec, 0o600); err != nil {
		t.Fatal(err)
	}
	restarted := g.w.a.restart(t, nil)
	t.Cleanup(restarted.stop)
	g.w.rebind(t, restarted)
	bc, r := g.w.signIn(t, g.bob, g.bob.recovery(t))
	wantStatus(t, "bob signs in", r, 200)
	if r := acctGet(t, bc); r.Status != 404 {
		t.Errorf("admin's record under bob's name: bob's GET = %d, want 404 (damaged: it is bound to its own key)", r.Status)
	}
	if r := acctGet(t, g.w.c); r.Status != 200 || !bytes.Equal(r.Body, a.Body) {
		t.Errorf("admin's own image after that: %d", r.Status)
	}
}

func equalNames(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func TestAccountBackgroundDeletingOneAccountRemovesOnlyItsFile(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 64, 64, 2, 90), "image/jpeg")
	if d := acctDel(t, g.bc); !is2xx(d) {
		t.Fatalf("bob DELETE = %s", d)
	}
	if _, err := os.Stat(acctRecordOf(g.w.a, bobID)); !os.IsNotExist(err) {
		t.Errorf("bob's record file is still there after DELETE: %v", err)
	}
	if _, err := os.Stat(acctRecordOf(g.w.a, adminID)); err != nil {
		t.Errorf("admin's record file went with bob's: %v", err)
	}
	acctMustPut(t, g.bc, acctJPEG(t, 64, 64, 3, 90), "image/jpeg")
	d := g.c.del("/api/auth/users/"+bobID, map[string]string{"password": g.w.admin.pass})
	wantStatus(t, "delete bob", d, 200)
	if _, err := os.Stat(acctRecordOf(g.w.a, bobID)); !os.IsNotExist(err) {
		t.Errorf("a deleted account's record file remains: %v", err)
	}
	if _, err := os.Stat(acctRecordOf(g.w.a, adminID)); err != nil {
		t.Errorf("admin's record file went with bob's account: %v", err)
	}
}

func TestAccountBackgroundEachAccountIsItsOwnStoreBlobRowOnPostgres(t *testing.T) {
	p := newPG(t)
	g := newAcctWorld(t, Opts{PostgresDSN: p.dsn})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 120, 80, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 120, 80, 2, 90), "image/jpeg")

	rows, err := p.conn.Query(context.Background(), `SELECT name FROM store_blob WHERE starts_with(name, 'account_backgrounds') ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		names = append(names, n)
	}
	rows.Close()
	want := []string{"account_backgrounds/" + adminID, "account_backgrounds/" + bobID}
	sort.Strings(want)
	if !equalNames(names, want) {
		t.Errorf("store_blob rows = %v, want exactly %v (and no single account_backgrounds row)", names, want)
	}
	payload, ok := p.row(t, "account_backgrounds/"+adminID)
	if !ok {
		t.Fatal("no row for the admin")
	}
	var rec struct {
		V    int    `json:"v"`
		JPEG string `json:"jpeg"`
	}
	if err := json.Unmarshal([]byte(payload), &rec); err != nil || rec.V != 1 || rec.JPEG == "" {
		t.Errorf("the row is not {\"v\":1,\"jpeg\":...}: %v (%.80s)", err, payload)
	}
	want1 := acctGet(t, g.c)
	if raw, err := base64.StdEncoding.DecodeString(rec.JPEG); err != nil || !bytes.Equal(raw, want1.Body) {
		t.Errorf("the row's image is not what GET serves (decode error %v)", err)
	}
	// Deleting bob removes his row only.
	if d := acctDel(t, g.bc); !is2xx(d) {
		t.Fatalf("bob DELETE = %s", d)
	}
	if _, ok := p.row(t, "account_backgrounds/"+bobID); ok {
		t.Error("bob's row is still there after DELETE")
	}
	if _, ok := p.row(t, "account_backgrounds/"+adminID); !ok {
		t.Error("the admin's row went with bob's")
	}
}

// ---- a damaged record --------------------------------------------------------------

// Corrupt record: 404, logged once, left on disk, server still starts.
func TestAccountBackgroundACorruptRecordIs404LoggedOnceAndLeftOnDisk(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminID := g.userID(t, "mv-admin")
	acctMustPut(t, g.c, acctJPEG(t, 100, 60, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 100, 60, 2, 90), "image/jpeg")
	bobBefore := acctGet(t, g.bc)
	g.w.a.stop()

	garbage := []byte("this is not a sealed record: the key may be wrong or the directory half restored")
	if err := os.WriteFile(acctRecordOf(g.w.a, adminID), garbage, 0o600); err != nil {
		t.Fatal(err)
	}
	filesBefore := listDir(t, acctDirOf(g.w.a))

	a := g.w.a.restart(t, nil) // the server must come up: restart fails the test if it exits
	t.Cleanup(a.stop)
	g.w.rebind(t, a)
	bc, r := g.w.signIn(t, g.bob, g.bob.recovery(t))
	wantStatus(t, "bob signs in", r, 200)

	for i := 0; i < 3; i++ {
		r := acctGet(t, g.w.c)
		if r.Status != 404 {
			t.Errorf("GET of a corrupt record (try %d) = %d, want 404", i, r.Status)
		}
	}
	if r := acctGet(t, bc); r.Status != 200 || !bytes.Equal(r.Body, bobBefore.Body) {
		t.Errorf("bob's image beside a corrupt one: %d, same bytes %v", r.Status, bytes.Equal(r.Body, bobBefore.Body))
	}
	damaged := logLinesWith(a, adminID, "damaged")
	if len(damaged) != 1 {
		t.Errorf("%d log lines say the admin's image is damaged, want exactly 1 across three GETs:\n%s", len(damaged), strings.Join(damaged, "\n"))
	}
	for _, l := range damaged {
		if !strings.Contains(l, " ERROR ") {
			t.Errorf("the damaged-image line is not an Error: %q", l)
		}
		if strings.Contains(l, string(garbage[:20])) {
			t.Errorf("the log line carries the record's bytes: %q", l)
		}
	}
	if appExited(a) {
		t.Error("the server exited")
	}
	// Left where it is: not dropped, not moved, not rewritten.
	if got := readBytes(t, acctRecordOf(a, adminID)); !bytes.Equal(got, garbage) {
		t.Error("the corrupt record's bytes changed on disk")
	}
	if now := listDir(t, acctDirOf(a)); !equalNames(now, filesBefore) {
		t.Errorf("the directory changed: %v -> %v", filesBefore, now)
	}

	// The owner's next upload replaces it.
	acctMustPut(t, g.w.c, acctJPEG(t, 100, 60, 7, 90), "image/jpeg")
	if r := acctGet(t, g.w.c); r.Status != 200 {
		t.Errorf("GET after a new upload = %d, want 200", r.Status)
	}
	if got := readBytes(t, acctRecordOf(a, adminID)); bytes.Equal(got, garbage) {
		t.Error("the new upload did not replace the damaged record")
	}
}

// A damaged record under a deleted... DELETE removes it without reading it.
func TestAccountBackgroundDeleteRemovesACorruptRecord(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminID := g.userID(t, "mv-admin")
	acctMustPut(t, g.c, acctJPEG(t, 100, 60, 1, 90), "image/jpeg")
	g.w.a.stop()
	if err := os.WriteFile(acctRecordOf(g.w.a, adminID), []byte("damaged"), 0o600); err != nil {
		t.Fatal(err)
	}
	a := g.w.a.restart(t, nil)
	t.Cleanup(a.stop)
	g.w.rebind(t, a)
	if r := acctDel(t, g.w.c); !is2xx(r) {
		t.Fatalf("DELETE of a corrupt record = %s", r)
	}
	if _, err := os.Stat(acctRecordOf(a, adminID)); !os.IsNotExist(err) {
		t.Errorf("the corrupt file is still there after DELETE: %v", err)
	}
}

// Unreachable store: 503 with Retry-After: 5 -- and a 304 for a tag the
// server already knows needs no read at all.
func TestAccountBackgroundAnUnreachableRecordIs503NotTheImageGone(t *testing.T) {
	skipIfRoot(t)
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminID := g.userID(t, "mv-admin")
	acctMustPut(t, g.c, acctJPEG(t, 100, 60, 1, 90), "image/jpeg")
	first := acctGet(t, g.c)
	tag := first.H.Get("ETag")
	if first.Status != 200 || tag == "" {
		t.Fatalf("setup GET = %s", first)
	}
	rec := acctRecordOf(g.w.a, adminID)
	before := readBytes(t, rec)
	if err := os.Chmod(rec, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(rec, 0o600) })

	r := acctGet(t, g.c)
	wantAcctProblem(t, "GET of an unreadable record", r, 503)
	if got := r.H.Get("Retry-After"); got != "5" {
		t.Errorf("Retry-After = %q, want 5", got)
	}
	if !strings.Contains(string(r.Body), "the background image is not available right now") {
		t.Errorf("body = %s", r.Body)
	}
	if strings.Contains(string(r.Body), rec) || strings.Contains(string(r.Body), "permission") {
		t.Errorf("the 503 body leaks the underlying error: %s", r.Body)
	}
	// The tag is known from the index: 304 without a read.
	cond := acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": tag}})
	if cond.Status != 304 {
		t.Errorf("If-None-Match with the known tag, store unreachable = %d, want 304 (no load)", cond.Status)
	}
	if lines := logLinesWith(g.w.a, adminID, "warn", "could not be read"); len(lines) == 0 {
		t.Errorf("no Warn line saying the record could not be read for account %s; log:\n%s", adminID, g.w.a.log())
	}
	if appExited(g.w.a) {
		t.Error("the server exited")
	}
	// It is not remembered as gone.
	if err := os.Chmod(rec, 0o600); err != nil {
		t.Fatal(err)
	}
	if r := acctGet(t, g.c); r.Status != 200 || !bytes.Equal(r.Body, first.Body) {
		t.Errorf("GET once the file is readable again = %d", r.Status)
	}
	if !bytes.Equal(readBytes(t, rec), before) {
		t.Error("the record changed while it was unreachable")
	}
}

// No exit on a bad store: the listing fails at start, one Error is logged,
// every other route works, the image routes answer 503.
func TestAccountBackgroundAnUnlistableStoreDoesNotStopTheServer(t *testing.T) {
	cases := map[string]func(t *testing.T, dir string){
		"directory with no permissions": func(t *testing.T, dir string) {
			skipIfRoot(t)
			if err := os.MkdirAll(dir, 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(dir, 0o000); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
		},
		"a file where the directory should be": func(t *testing.T, dir string) {
			if err := os.WriteFile(dir, []byte("in the way"), 0o600); err != nil {
				t.Fatal(err)
			}
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			root := t.TempDir()
			if err := os.MkdirAll(filepath.Join(root, "data"), 0o700); err != nil {
				t.Fatal(err)
			}
			setup(t, filepath.Join(root, "data", "account-backgrounds"))
			a, err := start(t, Opts{Root: root})
			if err != nil {
				t.Fatalf("a bad acct store stopped the server from starting: %v", err)
			}
			w := bootstrapOn(t, a)
			wantStatus(t, "healthz", w.c.get("/api/healthz"), 200)
			wantStatus(t, "another route that needs a session", w.c.get("/api/me/preferences"), 200)

			for _, m := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
				var body []byte
				if m == http.MethodPut {
					body = acctJPEG(t, 64, 64, 1, 90)
				}
				r := acctReq(t, w.c, m, body, acctOpt{ctype: "image/jpeg"})
				wantAcctProblem(t, m+" with the store unavailable", r, 503)
			}
			var errLines []string
			for _, l := range strings.Split(a.log(), "\n") {
				if strings.Contains(l, " ERROR ") && strings.Contains(strings.ToLower(l), "background") {
					errLines = append(errLines, l)
				}
			}
			if len(errLines) != 1 {
				t.Errorf("%d Error lines about the Acct store, want exactly one:\n%s", len(errLines), strings.Join(errLines, "\n"))
			}
			if appExited(a) {
				t.Error("the server exited")
			}
			// Nothing was made or changed in the way.
			if fi, err := os.Stat(filepath.Join(root, "data", "account-backgrounds")); err != nil {
				t.Errorf("what was in the way is gone: %v", err)
			} else if name == "a file where the directory should be" && fi.IsDir() {
				t.Error("the file in the way was replaced by a directory")
			}
		})
	}
}

// ---- decode limits ------------------------------------------------------------------

func TestAccountBackgroundMoreThan32ScansIs422AndOrdinaryProgressiveIsAccepted(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 2, 90), "image/jpeg")
	before := acctGet(t, g.c)

	body := append([]byte(nil), acctJPEG(t, 64, 64, 4, 90)...)
	for bytes.Count(body, []byte{0xFF, 0xDA}) < 33 {
		body = append(body, 0xFF, 0xDA)
	}
	r := acctPut(t, g.c, body, "image/jpeg")
	wantAcctProblem(t, "a JPEG with 33 scans", r, 422)
	if after := acctGet(t, g.c); after.Status != 200 || !bytes.Equal(after.Body, before.Body) {
		t.Errorf("a refused upload changed the image (GET = %d)", after.Status)
	}

	prog := readBytes(t, filepath.Join(moduleRoot(), "internal", "acctimage", "testdata", "progressive-10-scans.jpg"))
	if r := acctPut(t, g.c, prog, "image/jpeg"); !is2xx(r) {
		t.Errorf("an ordinary 10-scan progressive JPEG = %s, want 2xx", r)
	}
	wantStatus(t, "healthz", g.c.get("/api/healthz"), 200)
}

// ---- admission --------------------------------------------------------------------------

// acctHold starts an upload for c and stops partway through its body: the
// request is admitted and then waits for the rest.
func acctHold(t *testing.T, c *client, declared int) net.Conn {
	t.Helper()
	u, err := url.Parse(c.a.base)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialTimeout("tcp", u.Host, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	var cookies []string
	for _, ck := range c.jar.Cookies(u) {
		cookies = append(cookies, ck.Name+"="+ck.Value)
	}
	head := "PUT " + acctPath + " HTTP/1.1\r\nHost: " + u.Host + "\r\nContent-Type: image/jpeg\r\nX-Requested-With: mikroview\r\nContent-Length: " + itoa(declared) + "\r\nCookie: " + strings.Join(cookies, "; ") + "\r\n\r\n"
	if _, err := conn.Write([]byte(head)); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Write(acctJPEG(t, 32, 32, 1, 90)[:200]); err != nil {
		t.Fatal(err)
	}
	return conn
}

func itoa(n int) string {
	return strings.TrimSpace(strings.Replace(string(rune('0')), "0", "", 0) + intStr(n))
}

func intStr(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}

// Admission: two uploads admitted (one decoding, one waiting); a third
// account is told 503 with Retry-After, and its body is never read; the
// same account's second simultaneous upload is 429.
func TestAccountBackgroundAdmissionTwoThenBusyAndOneUploadPerAccount(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	carol := g.w.enrolled(t, "carol-viewer", "viewer")
	cc, r := g.w.signIn(t, carol, carol.recovery(t))
	wantStatus(t, "carol signs in", r, 200)

	holdAdmin := acctHold(t, g.c, 1<<20)
	holdBob := acctHold(t, g.bc, 1<<20)
	time.Sleep(700 * time.Millisecond) // both are past the checks and reading their bodies

	// The same account's second upload while its first is held: 429.
	r = acctPut(t, g.c, acctJPEG(t, 64, 64, 5, 90), "image/jpeg")
	wantAcctProblem(t, "the admin's second simultaneous upload", r, 429)
	if got := r.H.Get("Retry-After"); got != "1" {
		t.Errorf("429 Retry-After = %q, want 1", got)
	}
	if !strings.Contains(string(r.Body), "one upload at a time") {
		t.Errorf("429 body = %s", r.Body)
	}

	// A third account while two are admitted: 503, Retry-After 5, and the
	// answer comes without the body (declared 1 MiB, none sent).
	start := time.Now()
	status, line := acctRawPut(t, cc, []string{"Content-Length: 1048576"}, func(net.Conn) {})
	if status != 503 {
		t.Errorf("a third account's upload = %d, want 503\n%.400s", status, line)
	}
	if !regexp.MustCompile(`(?i)\r\nRetry-After: 5\r\n`).MatchString(line) {
		t.Errorf("503 without Retry-After: 5\n%.400s", line)
	}
	if !strings.Contains(strings.ToLower(line), "application/problem+json") {
		t.Errorf("503 is not a problem-details answer\n%.400s", line)
	}
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("the 503 took %v: the server waited for a body it should never have read", d)
	}

	// Nothing leaked: once the holders let go, everyone can upload again.
	_ = holdAdmin.Close()
	_ = holdBob.Close()
	deadline := time.Now().Add(15 * time.Second)
	var last resp
	for time.Now().Before(deadline) {
		last = acctPut(t, cc, acctJPEG(t, 64, 64, 6, 90), "image/jpeg")
		if is2xx(last) {
			break
		}
		time.Sleep(300 * time.Millisecond)
	}
	if !is2xx(last) {
		t.Errorf("after the held uploads ended, carol's upload = %s; a slot or a per-account lock leaked", last)
	}
	if r := acctPut(t, g.c, acctJPEG(t, 64, 64, 7, 90), "image/jpeg"); !is2xx(r) {
		t.Errorf("after the held uploads ended, the admin's upload = %s", r)
	}
	// And an upload that was never admitted left nothing behind.
	if r := acctGet(t, g.bc); r.Status != 404 {
		t.Errorf("bob's held, abandoned upload left an image: GET = %d", r.Status)
	}
}

// ---- backup and restore -----------------------------------------------------------------

func acctBackupOf(t *testing.T, g *acctWorld, name string) string {
	t.Helper()
	if code, out := g.w.cliOn(t, "saved\n", "-generate-recovery-keys"); code != 0 {
		t.Fatalf("-generate-recovery-keys exit %d:\n%s", code, out)
	}
	g.w.a.stop()
	return filepath.Join(g.w.a.root, name)
}

func readEnvelope(t *testing.T, path string) backup.Envelope {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	env, err := backup.Read(f)
	if err != nil {
		t.Fatalf("reading the backup: %v", err)
	}
	return env
}

func writeEnvelope(t *testing.T, path string, env backup.Envelope) {
	t.Helper()
	stores := map[string][]byte{}
	for k, v := range env.Stores {
		stores[k] = v
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := backup.Write(f, env.AppVersion, stores); err != nil {
		t.Fatal(err)
	}
}

type accountBundle struct {
	Records map[string]struct {
		V    int    `json:"v"`
		JPEG string `json:"jpeg"`
	} `json:"records"`
}

func TestAccountBackgroundBackupCarriesEveryAccountsImageAndRestoreBringsThemBack(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctPNGAsJPEGSource(t), "image/png")
	wantA, wantB := acctGet(t, g.c), acctGet(t, g.bc)
	out := acctBackupOf(t, g, "acct.backup")
	code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force")
	if code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, text)
	}
	if strings.Contains(strings.ToLower(text), "skipped") {
		t.Errorf("nothing was damaged but the backup says it skipped something:\n%s", text)
	}

	env := readEnvelope(t, out)
	raw, ok := env.Stores["account_backgrounds"]
	if !ok {
		t.Fatalf("the envelope has no account_backgrounds entry (stores: %v)", storeNames(env))
	}
	var bundle accountBundle
	if err := json.Unmarshal(raw, &bundle); err != nil {
		t.Fatalf("the account_backgrounds entry is not {\"records\":{...}}: %v", err)
	}
	if len(bundle.Records) != 2 {
		t.Fatalf("records = %d, want 2", len(bundle.Records))
	}
	for id, want := range map[string][]byte{adminID: wantA.Body, bobID: wantB.Body} {
		rec, ok := bundle.Records[id]
		if !ok || rec.V != 1 {
			t.Errorf("no v1 record for %s", id)
			continue
		}
		if got, err := base64.StdEncoding.DecodeString(rec.JPEG); err != nil || !bytes.Equal(got, want) {
			t.Errorf("record %s is not the image GET serves (decode error %v)", id, err)
		}
	}
	if bytes.Contains(raw, []byte(`"sealed"`)) {
		t.Error("the envelope entry is still sealed: it must be plain, as every store's is")
	}

	o := Opts{KeyFile: g.w.a.key}
	code, text, fresh := cli(t, o, "", "-restore", out, "--force")
	if code != 0 {
		t.Fatalf("-restore exit %d:\n%s", code, text)
	}
	o.Root = fresh.root
	a, err := start(t, o)
	if err != nil {
		t.Fatalf("start on the restored install: %v", err)
	}
	t.Cleanup(a.stop)
	w := &world{a: a, admin: g.w.admin}
	c, r := w.signIn(t, g.w.admin, g.w.admin.recovery(t))
	wantStatus(t, "admin signs in on the restored install", r, 200)
	if got := acctGet(t, c); got.Status != 200 || !bytes.Equal(got.Body, wantA.Body) {
		t.Errorf("admin's restored image: status %d, same bytes %v", got.Status, bytes.Equal(got.Body, wantA.Body))
	}
	bc, r := w.signIn(t, g.bob, g.bob.recovery(t))
	wantStatus(t, "bob signs in on the restored install", r, 200)
	if got := acctGet(t, bc); got.Status != 200 || !bytes.Equal(got.Body, wantB.Body) {
		t.Errorf("bob's restored image: status %d, same bytes %v", got.Status, bytes.Equal(got.Body, wantB.Body))
	}
	for _, id := range []string{adminID, bobID} {
		if _, err := os.Stat(acctRecordOf(a, id)); err != nil {
			t.Errorf("no record file for %s after the restore: %v", id, err)
		}
	}
}

func acctPNGAsJPEGSource(t *testing.T) []byte {
	t.Helper()
	return acctPNG(t, acctGradient(130, 70, 33))
}

func storeNames(env backup.Envelope) []string {
	var out []string
	for k := range env.Stores {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// A backup that skips a damaged image with a warning: the backup still
// succeeds, names the account, and its closing line says how many.
func TestAccountBackgroundBackupSkipsADamagedImageWithAWarning(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 150, 90, 22, 90), "image/jpeg")
	wantA := acctGet(t, g.c)
	out := acctBackupOf(t, g, "acct-damaged.backup")
	if err := os.WriteFile(acctRecordOf(g.w.a, bobID), []byte("damaged on disk"), 0o600); err != nil {
		t.Fatal(err)
	}
	damagedBytes := readBytes(t, acctRecordOf(g.w.a, bobID))

	code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force")
	if code != 0 {
		t.Fatalf("-backup with one damaged image exit %d, want 0 (a damaged decoration must not block the backup that carries the accounts):\n%s", code, text)
	}
	var warn string
	for _, l := range strings.Split(text, "\n") {
		if strings.Contains(l, bobID) {
			warn = l
		}
	}
	if warn == "" {
		t.Errorf("no line names the damaged image's account %s:\n%s", bobID, text)
	} else if !strings.Contains(warn, " WARN ") {
		t.Errorf("the line naming the account is not a warning: %q", warn)
	}
	if strings.Contains(text, adminID) {
		t.Errorf("a healthy account is named in the backup's output:\n%s", text)
	}
	closing := regexp.MustCompile(`(?i)image[^\n]*\bskipped\b|\bskipped\b[^\n]*image`)
	if line := closing.FindString(text); line == "" || !regexp.MustCompile(`\b1\b`).MatchString(line) {
		t.Errorf("no closing line saying 1 image was skipped:\n%s", text)
	}
	if !bytes.Equal(readBytes(t, acctRecordOf(g.w.a, bobID)), damagedBytes) {
		t.Error("the backup changed the damaged file")
	}

	env := readEnvelope(t, out)
	var bundle accountBundle
	if err := json.Unmarshal(env.Stores["account_backgrounds"], &bundle); err != nil {
		t.Fatalf("account_backgrounds entry: %v", err)
	}
	if _, ok := bundle.Records[bobID]; ok || len(bundle.Records) != 1 {
		t.Errorf("records = %v, want only the admin's", keysOf(bundle))
	}
	if got, err := base64.StdEncoding.DecodeString(bundle.Records[adminID].JPEG); err != nil || !bytes.Equal(got, wantA.Body) {
		t.Errorf("the admin's record in the backup: %v", err)
	}

	// The rest restores.
	o := Opts{KeyFile: g.w.a.key}
	code, text, fresh := cli(t, o, "", "-restore", out, "--force")
	if code != 0 {
		t.Fatalf("-restore exit %d:\n%s", code, text)
	}
	o.Root = fresh.root
	a, err := start(t, o)
	if err != nil {
		t.Fatalf("start on the restored install: %v", err)
	}
	t.Cleanup(a.stop)
	w := &world{a: a, admin: g.w.admin}
	c, r := w.signIn(t, g.w.admin, g.w.admin.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	if got := acctGet(t, c); got.Status != 200 || !bytes.Equal(got.Body, wantA.Body) {
		t.Errorf("admin's restored image: %d", got.Status)
	}
	bc, r := w.signIn(t, g.bob, g.bob.recovery(t))
	wantStatus(t, "bob signs in", r, 200)
	if got := acctGet(t, bc); got.Status != 404 {
		t.Errorf("bob's skipped image after the restore: GET = %d, want 404", got.Status)
	}
}

func keysOf(b accountBundle) []string {
	var out []string
	for k := range b.Records {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Restore validates each record before anything is touched: a bad one is
// dropped with a warning and the rest restore; a key such as ../x writes
// nothing outside the directory.
func TestAccountBackgroundRestoreDropsBadRecordsAndNeverWritesOutsideTheDirectory(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	adminID := g.userID(t, "mv-admin")
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	wantA := acctGet(t, g.c)
	out := acctBackupOf(t, g, "acct-good.backup")
	if code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force"); code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, text)
	}

	env := readEnvelope(t, out)
	var bundle accountBundle
	if err := json.Unmarshal(env.Stores["account_backgrounds"], &bundle); err != nil {
		t.Fatal(err)
	}
	good := bundle.Records[adminID]
	notJPEG := base64.StdEncoding.EncodeToString([]byte("GIF89a not a jpeg"))
	tampered := map[string]any{
		adminID:                 good,
		"../x":                  map[string]any{"v": 1, "jpeg": good.JPEG},
		"..%2fy":                map[string]any{"v": 1, "jpeg": good.JPEG},
		"sub/z":                 map[string]any{"v": 1, "jpeg": good.JPEG},
		"":                      map[string]any{"v": 1, "jpeg": good.JPEG},
		"notajpeg":              map[string]any{"v": 1, "jpeg": notJPEG},
		"wrongversion":          map[string]any{"v": 9, "jpeg": good.JPEG},
		"broken":                map[string]any{"v": 1, "jpeg": "@@not base64@@"},
		strings.Repeat("a", 65): map[string]any{"v": 1, "jpeg": good.JPEG},
	}
	raw, err := json.Marshal(map[string]any{"records": tampered})
	if err != nil {
		t.Fatal(err)
	}
	env.Stores["account_backgrounds"] = raw
	bad := filepath.Join(g.w.a.root, "acct-tampered.backup")
	writeEnvelope(t, bad, env)

	o := Opts{KeyFile: g.w.a.key}
	code, text, fresh := cli(t, o, "", "-restore", bad, "--force")
	if code != 0 {
		t.Fatalf("-restore exit %d, want 0 (bad records are dropped with a warning and the restore goes on):\n%s", code, text)
	}
	if !strings.Contains(text, "../x") {
		t.Errorf("no warning quotes the refused key ../x:\n%s", text)
	}
	// Nothing outside account-backgrounds/ came from it, anywhere under the root.
	_ = filepath.Walk(fresh.root, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		switch info.Name() {
		case "x", "x.json", "y", "y.json", "z", "z.json", "..%2fy.json", ".json":
			t.Errorf("the restore wrote %s", p)
		}
		return nil
	})
	if names := listDir(t, acctDirOf(fresh)); !equalNames(withoutLock(names), []string{adminID + ".json"}) {
		t.Errorf("account-backgrounds/ after the restore holds %v, want only the one good record", names)
	}
	o.Root = fresh.root
	a, err := start(t, o)
	if err != nil {
		t.Fatalf("start on the restored install: %v", err)
	}
	t.Cleanup(a.stop)
	w := &world{a: a, admin: g.w.admin}
	c, r := w.signIn(t, g.w.admin, g.w.admin.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	if got := acctGet(t, c); got.Status != 200 || !bytes.Equal(got.Body, wantA.Body) {
		t.Errorf("the good record after the restore: %d", got.Status)
	}
}

func withoutLock(names []string) []string {
	var out []string
	for _, n := range names {
		if n != ".lock" {
			out = append(out, n)
		}
	}
	return out
}

// A non-empty account-backgrounds/ counts as existing state for the -force check.
func TestAccountBackgroundANonEmptyDirectoryCountsAsExistingStateForRestore(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	out := acctBackupOf(t, g, "acct-force.backup")
	if code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force"); code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, text)
	}

	root := t.TempDir()
	dir := filepath.Join(root, "data", "account-backgrounds")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(dir, "0123456789abcdef0123456789abcdef.json")
	if err := os.WriteFile(existing, []byte("someone's image"), 0o600); err != nil {
		t.Fatal(err)
	}
	code, text, _ := cli(t, Opts{Root: root, KeyFile: g.w.a.key}, "", "-restore", out)
	if code == 0 {
		t.Errorf("-restore without --force over existing images exited 0:\n%s", text)
	}
	if got := readBytes(t, existing); string(got) != "someone's image" {
		t.Error("the refused restore changed an existing record")
	}
}

// ---- file to Postgres adoption ---------------------------------------------------------

func TestAccountBackgroundAdoptionOntoPostgresCarriesEveryKeyAndOneBadFileDoesNotStopTheRest(t *testing.T) {
	skipIfRoot(t)
	p := newPG(t)
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 100, 60, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 100, 60, 2, 90), "image/jpeg")
	want := acctGet(t, g.c)
	g.w.a.stop()

	bobFile := acctRecordOf(g.w.a, bobID)
	if err := os.Chmod(bobFile, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(bobFile, 0o600) })

	a := g.w.a.restart(t, func(o *Opts) { o.PostgresDSN = p.dsn })
	t.Cleanup(a.stop)
	if appExited(a) {
		t.Fatal("the server exited over one unreadable file")
	}
	if _, ok := p.row(t, "account_backgrounds/"+adminID); !ok {
		t.Error("the readable record was not adopted into its row")
	}
	if _, ok := p.row(t, "account_backgrounds/"+bobID); ok {
		t.Error("an unreadable file was adopted as a row")
	}
	if lines := logLinesWith(a, bobID); len(lines) == 0 {
		t.Errorf("the file that failed is not logged by account id:\n%s", a.log())
	}
	if _, err := os.Stat(bobFile); err != nil {
		t.Errorf("the failed file was removed instead of left: %v", err)
	}
	g.w.rebind(t, a)
	if r := acctGet(t, g.w.c); r.Status != 200 || !bytes.Equal(r.Body, want.Body) {
		t.Errorf("admin's image on Postgres after adoption: %d", r.Status)
	}
}

// #1684 review 3, finding 1 (ruling 1.4: a failed key is "logged and
// left"): a damaged account image file during the move onto Postgres does
// not hold back the adoption marker or the schema stamp. A damaged file
// stays damaged, so if it did, every later start would re-adopt every
// store whose row is missing (#294): after a database rollback, an
// account deleted since the move would come back from the old files.
func TestAccountBackgroundDamagedFileDuringAdoptionStillRecordsTheMove(t *testing.T) {
	p := newPG(t)
	g := newAcctWorld(t, Opts{})
	bobID := g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 100, 60, 1, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 100, 60, 2, 90), "image/jpeg")
	g.w.a.stop()
	bobFile := acctRecordOf(g.w.a, bobID)
	must(t, os.WriteFile(bobFile, []byte("not a sealed record"), 0o600))

	a := g.w.a.restart(t, func(o *Opts) { o.PostgresDSN = p.dsn })
	t.Cleanup(a.stop)
	if appExited(a) {
		t.Fatalf("the server exited over one damaged image file:\n%s", a.log())
	}
	if lines := logLinesWith(a, bobID); len(lines) == 0 {
		t.Errorf("the damaged file is not logged by account id:\n%s", a.log())
	}
	if lines := logLinesWith(a, "not recording schema"); len(lines) > 0 {
		t.Errorf("the schema stamp was held back by a damaged image file: %q", lines)
	}
	if lines := logLinesWith(a, "did not finish on this start"); len(lines) > 0 {
		t.Errorf("the adoption marker was held back by a damaged image file: %q", lines)
	}
	if _, err := os.Stat(a.file("postgres-adopted")); err != nil {
		t.Errorf("no adoption marker after the move: %v", err)
	}
	if _, err := os.Stat(bobFile); err != nil {
		t.Errorf("the damaged file was removed instead of left: %v", err)
	}

	// Bob's account is deleted on Postgres; the old accounts file still
	// holds him. The database is then rolled back to before the move.
	g.w.rebind(t, a)
	wantStatus(t, "delete bob", g.w.c.del("/api/auth/users/"+bobID, map[string]string{"password": g.w.admin.pass}), 200)
	a.stop()
	if _, err := p.conn.Exec(context.Background(), `DELETE FROM store_blob WHERE name = 'auth'`); err != nil {
		t.Fatal(err)
	}

	b := a.restart(t, nil)
	t.Cleanup(b.stop)
	// The adoption line itself ("migrated <file> (N bytes) into ..."), not
	// the warnings that say a file will not be migrated.
	if lines := logLinesWith(b, "migrated", "bytes) into"); len(lines) > 0 {
		t.Errorf("a later start re-adopted the old files: %q", lines)
	}
	if _, r := (&world{a: b, admin: g.w.admin}).signIn(t, g.bob, g.bob.recovery(t)); r.Status == 200 {
		t.Error("a deleted account came back from the old files after a database rollback")
	}
}

// #1684 review 3, finding 2 (ruling 2: damaged bytes stay where they
// are): -restore --force adds and overwrites, as the vault restore does,
// and never removes. A damaged live image the backup skipped is still on
// disk, byte for byte, after a restore from that backup.
func TestAccountBackgroundRestoreKeepsADamagedImageTheBackupSkipped(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	adminID, bobID := g.userID(t, "mv-admin"), g.userID(t, g.bob.name)
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	acctMustPut(t, g.bc, acctJPEG(t, 150, 90, 22, 90), "image/jpeg")
	out := acctBackupOf(t, g, "acct.backup")
	bobFile := acctRecordOf(g.w.a, bobID)
	damaged := []byte("damaged bytes, not a sealed record")
	must(t, os.WriteFile(bobFile, damaged, 0o600))

	code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force")
	if code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, text)
	}
	var bundle accountBundle
	if err := json.Unmarshal(readEnvelope(t, out).Stores["account_backgrounds"], &bundle); err != nil {
		t.Fatal(err)
	}
	if _, ok := bundle.Records[bobID]; ok {
		t.Fatal("test setup: the backup carries the damaged record")
	}
	if _, ok := bundle.Records[adminID]; !ok {
		t.Fatal("test setup: the backup lacks the good record")
	}

	code, text, _ = cli(t, Opts{Root: g.w.a.root, KeyFile: g.w.a.key}, "", "-restore", out, "--force")
	if code != 0 {
		t.Fatalf("-restore --force exit %d:\n%s", code, text)
	}
	if got, err := os.ReadFile(bobFile); err != nil || !bytes.Equal(got, damaged) {
		t.Errorf("the restore removed or changed a damaged image the backup skipped (read error %v)", err)
	}
	if _, err := os.Stat(acctRecordOf(g.w.a, adminID)); err != nil {
		t.Errorf("the backup's image was not restored: %v", err)
	}
}
