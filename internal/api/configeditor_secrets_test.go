// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/configsnap"
)

// #1547: the config editor's secrets over HTTP. A masked secret is
// <<secret:KEY@ID>>; a file that cannot be hidden value by value is
// <<secret:file@ID>>. Every value here is fake.

const hiddenFileWarning = "MikroView cannot tell where the secrets are in this file, so all of it is hidden. Press Show secrets to see it and fix it."

var anyRef = regexp.MustCompile(`<<secret:([^>]+@[0-9a-f]{8})>>`)

// placeholderOf finds the placeholder for key in text with the test pattern
// from the format, and returns it with its REF.
func placeholderOf(t *testing.T, text, key string) (placeholder, ref string) {
	t.Helper()
	re := regexp.MustCompile(`<<secret:` + regexp.QuoteMeta(key) + `@([0-9a-f]{8})>>`)
	m := re.FindStringSubmatch(text)
	if m == nil {
		t.Fatalf("no placeholder for %s in:\n%s", key, text)
	}
	return m[0], key + "@" + m[1]
}

func (f editorFixture) writeConfig(t *testing.T, text string) {
	t.Helper()
	if err := os.WriteFile(f.path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
}

func (f editorFixture) lapse() {
	f.s.editor.mu.Lock()
	defer f.s.editor.mu.Unlock()
	for _, st := range f.s.editor.sessions {
		st.unlockedAt = time.Now().Add(-editorUnlockWindow - time.Minute)
	}
}

// openText opens the editor on whatever is on disk and returns the text.
func (f editorFixture) openText(t *testing.T) string {
	t.Helper()
	resp := f.open(t, fixtureAdminPassword)
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		t.Fatalf("open: %d %s", resp.StatusCode, b)
	}
	var out editorOpenResponse
	decodeInto(t, resp, &out)
	return out.Text
}

func (f editorFixture) openFull(t *testing.T) (editorOpenResponse, string) {
	t.Helper()
	resp := f.open(t, fixtureAdminPassword)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("open: %d %s", resp.StatusCode, body)
	}
	var out editorOpenResponse
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	return out, string(body)
}

// keep stores clear text as a snapshot and returns its id.
func (f editorFixture) keep(t *testing.T, clear string) string {
	t.Helper()
	resp := postJSON(t, f.admin, f.ts.URL+"/api/config/snapshots", snapshotCreateRequest{Text: clear})
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		t.Fatalf("snapshot create: %d %s", resp.StatusCode, body)
	}
	var meta snapshotView
	if err := json.Unmarshal(body, &meta); err != nil || meta.ID == "" {
		t.Fatalf("snapshot create body %s: %v", body, err)
	}
	return meta.ID
}

// snapshotText GETs a snapshot and returns the text and the whole body.
func (f editorFixture) snapshotText(t *testing.T, id string) (string, string) {
	t.Helper()
	resp := f.get(t, "/api/config/snapshots/"+id)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("snapshot get: %d %s", resp.StatusCode, body)
	}
	var out snapshotGetResponse
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	return out.Text, string(body)
}

// loadSnapshot is keep followed by snapshotText: S's text, masked.
func (f editorFixture) loadSnapshot(t *testing.T, clear string) string {
	t.Helper()
	text, _ := f.snapshotText(t, f.keep(t, clear))
	return text
}

func (f editorFixture) download(t *testing.T, text string) (int, string) {
	t.Helper()
	resp := postJSON(t, f.admin, f.ts.URL+"/api/config/download", editorTextRequest{Text: text})
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	return resp.StatusCode, string(body)
}

// wantDownload checks that text downloads as the original file, byte for
// byte, behind the usual header.
func (f editorFixture) wantDownload(t *testing.T, what, text, original string) {
	t.Helper()
	status, body := f.download(t, text)
	if status != http.StatusOK {
		t.Errorf("%s: download %d %s", what, status, body)
		return
	}
	if !strings.HasSuffix(body, original) {
		t.Errorf("%s: download is not the original file.\n got:\n%s\nwant it to end with:\n%s", what, body, original)
	}
	if !strings.HasPrefix(body, "# MikroView configuration") {
		t.Errorf("%s: download has no header:\n%s", what, body)
	}
}

func (f editorFixture) reveal(t *testing.T) map[string]string {
	t.Helper()
	var out struct {
		Secrets map[string]string `json:"secrets"`
	}
	decodeInto(t, f.get(t, "/api/config/editor/reveal"), &out)
	return out.Secrets
}

// wantRevealRestores checks that putting each revealed value in place of its
// placeholder gives back original.
func wantRevealRestores(t *testing.T, what, text string, secrets map[string]string, original string) {
	t.Helper()
	refs := anyRef.FindAllStringSubmatch(text, -1)
	if len(refs) == 0 {
		t.Errorf("%s: no placeholders in the text:\n%s", what, text)
	}
	got := text
	for _, m := range refs {
		v, ok := secrets[m[1]]
		if !ok {
			t.Errorf("%s: reveal has no entry for %s (has %v)", what, m[1], secrets)
			continue
		}
		got = strings.Replace(got, m[0], v, 1)
	}
	if got != original {
		t.Errorf("%s: values put in place of placeholders give\n%s\nwant\n%s", what, got, original)
	}
}

func postText(t *testing.T, f editorFixture, route, text string) (int, string) {
	t.Helper()
	resp := postJSON(t, f.admin, f.ts.URL+route, editorTextRequest{Text: text})
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	return resp.StatusCode, string(body)
}

func (f editorFixture) carry(t *testing.T, text string) (carryForwardResponse, string) {
	t.Helper()
	status, body := postText(t, f, "/api/config/carry-forward", text)
	if status != http.StatusOK {
		t.Fatalf("carry forward: %d %s", status, body)
	}
	var out carryForwardResponse
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out, body
}

func (f editorFixture) validate(t *testing.T, text string) ([]config.TextProblem, string) {
	t.Helper()
	status, body := postText(t, f, "/api/config/validate", text)
	if status != http.StatusOK {
		t.Fatalf("validate: %d %s", status, body)
	}
	var out struct {
		Problems []config.TextProblem `json:"problems"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out.Problems, body
}

func smtpFile(host, password string) string {
	return "listen:\n  http: \":8080\"\nnotify:\n  smtp:\n    host: " + host + "\n    password: " + password + "\n"
}

func oldSmtpFile(host, password string) string {
	return "listen:\n  syslogUdp: \":1514\"\n  http: \":8080\"\nnotify:\n  smtp:\n    host: " + host + "\n    password: " + password + "\n"
}

// --- Fix 1: each text brings back its own secrets -------------------------

func TestEditorEachTextDownloadsItsOwnSecret(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileB := smtpFile("mail-a.example.com", "FAKE-A"), smtpFile("mail-b.example.com", "FAKE-B")
	f.writeConfig(t, fileA)
	open := f.openText(t)
	snap := f.loadSnapshot(t, fileB)

	for i := 0; i < 3; i++ {
		f.wantDownload(t, fmt.Sprintf("editor text, round %d", i), open, fileA)
		f.wantDownload(t, fmt.Sprintf("snapshot text, round %d", i), snap, fileB)
		f.wantDownload(t, fmt.Sprintf("snapshot text first, round %d", i), snap, fileB)
		f.wantDownload(t, fmt.Sprintf("editor text second, round %d", i), open, fileA)
	}

	secrets := f.reveal(t)
	wantRevealRestores(t, "editor text", open, secrets, fileA)
	wantRevealRestores(t, "snapshot text", snap, secrets, fileB)
}

func TestEditorSnapshotTextSurvivesALapseAndAnotherOpen(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileB := smtpFile("mail-a.example.com", "FAKE-A"), smtpFile("mail-b.example.com", "FAKE-B")
	f.writeConfig(t, fileA)
	first := f.openText(t)
	snap := f.loadSnapshot(t, fileB)
	f.lapse()
	second := f.openText(t)

	f.wantDownload(t, "snapshot text after the lapse and a second open", snap, fileB)
	f.wantDownload(t, "text from the first open", first, fileA)
	f.wantDownload(t, "text from the second open", second, fileA)

	secrets := f.reveal(t)
	wantRevealRestores(t, "first open", first, secrets, fileA)
	wantRevealRestores(t, "second open", second, secrets, fileA)
	wantRevealRestores(t, "snapshot", snap, secrets, fileB)
}

func TestEditorOpenAfterTheFileChangedOnDiskKeepsTheEarlierText(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileC := smtpFile("mail.example.com", "FAKE-A"), smtpFile("mail.example.com", "FAKE-C")
	f.writeConfig(t, fileA)
	first := f.openText(t)
	f.writeConfig(t, fileC)
	second := f.openText(t)

	f.wantDownload(t, "text from the first open", first, fileA)
	f.wantDownload(t, "text from the second open", second, fileC)
	secrets := f.reveal(t)
	wantRevealRestores(t, "first open", first, secrets, fileA)
	wantRevealRestores(t, "second open", second, secrets, fileC)
}

func TestEditorTypedSecretOverAPlaceholder(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA := smtpFile("mail.example.com", "FAKE-A")
	f.writeConfig(t, fileA)
	open := f.openText(t)
	ph, _ := placeholderOf(t, open, "notify.smtp.password")
	typed := strings.Replace(open, ph, "FAKE-D", 1)

	problems, body := f.validate(t, typed)
	if strings.Contains(body, "FAKE-A") {
		t.Errorf("validate response holds the held value: %s (%v)", body, problems)
	}
	f.wantDownload(t, "placeholder back in place after validating a typed value", open, fileA)
	f.wantDownload(t, "typed value", typed, smtpFile("mail.example.com", "FAKE-D"))
	f.wantDownload(t, "placeholder again after downloading the typed value", open, fileA)
}

func TestEditorSnapshotCreateKeepsTheTextsOwnSecret(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileB := smtpFile("mail-a.example.com", "FAKE-A"), smtpFile("mail-b.example.com", "FAKE-B")
	f.writeConfig(t, fileA)
	f.openText(t)
	snap := f.loadSnapshot(t, fileB)
	f.openText(t) // another open

	resp := postJSON(t, f.admin, f.ts.URL+"/api/config/snapshots", snapshotCreateRequest{Text: snap, Note: "again"})
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		t.Fatalf("snapshot create from the snapshot's text: %d %s", resp.StatusCode, body)
	}
	var meta snapshotView
	if err := json.Unmarshal(body, &meta); err != nil {
		t.Fatal(err)
	}
	got, err := f.s.ConfigEditor.Snapshots.Get(meta.ID)
	if err != nil || got.Text != fileB {
		t.Errorf("stored snapshot text = %q (%v), want the file with FAKE-B:\n%s", got.Text, err, fileB)
	}
	for _, m := range f.s.ConfigEditor.Snapshots.List() {
		if s, _ := f.s.ConfigEditor.Snapshots.Get(m.ID); strings.Contains(s.Text, "FAKE-A") {
			t.Errorf("a snapshot holds the running file's secret in place of its own:\n%s", s.Text)
		}
	}
}

func TestEditorCarryForwardOnASnapshotTextKeepsItsOwnSecret(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileB := oldSmtpFile("mail-a.example.com", "FAKE-A"), oldSmtpFile("mail-b.example.com", "FAKE-B")
	f.writeConfig(t, fileA)
	f.openText(t)
	snap := f.loadSnapshot(t, fileB)
	f.openText(t) // another open
	_, heldRef := placeholderOf(t, snap, "notify.smtp.password")

	carried, body := f.carry(t, snap)
	if strings.Contains(body, "FAKE-") {
		t.Errorf("the response holds a secret value: %s", body)
	}
	var before *configsnap.Snapshot
	for _, m := range f.s.ConfigEditor.Snapshots.List() {
		if m.Reason == configsnap.ReasonBeforeCarryForward {
			s, _ := f.s.ConfigEditor.Snapshots.Get(m.ID)
			before = &s
		}
	}
	if before == nil {
		t.Fatalf("no before-carry-forward snapshot was taken: %+v", carried.Changes)
	}
	if before.Text != fileB {
		t.Errorf("before-carry-forward snapshot holds\n%s\nwant the snapshot's file with FAKE-B\n%s", before.Text, fileB)
	}
	// The rewrite moves notify: above listen: (layout 1), so the download is
	// what Carry forward makes of the snapshot's own file.
	wantCarried, _, _ := config.CarryForward(fileB, f.s.ConfigEditor.RunningVersion)
	f.wantDownload(t, "carried-forward text", carried.Text, wantCarried)

	// The placeholder that came in is the one that comes back, and a second
	// press changes nothing.
	if _, ref := placeholderOf(t, carried.Text, "notify.smtp.password"); ref != heldRef {
		t.Errorf("carried-forward REF = %s, want the one that came in, %s", ref, heldRef)
	}
	again, _ := f.carry(t, carried.Text)
	if again.Text != carried.Text {
		t.Errorf("carry forward on its own output changed the text:\n%s\n---\n%s", carried.Text, again.Text)
	}

	// A secret typed in the clear comes back as a new placeholder, even when
	// its value equals one already held.
	ph, _ := placeholderOf(t, snap, "notify.smtp.password")
	typed := strings.Replace(snap, ph, "FAKE-B", 1)
	fromTyped, _ := f.carry(t, typed)
	_, newRef := placeholderOf(t, fromTyped.Text, "notify.smtp.password")
	if newRef == heldRef {
		t.Errorf("a clear value came back under the held REF %s", heldRef)
	}
	if strings.Contains(fromTyped.Text, "FAKE-B") {
		t.Errorf("a clear secret came back in the clear:\n%s", fromTyped.Text)
	}
}

func TestEditorPlaceholderCopiedFromASnapshotBringsItsValue(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA, fileB := smtpFile("mail-a.example.com", "FAKE-A"), smtpFile("mail-b.example.com", "FAKE-B")
	f.writeConfig(t, fileA)
	open := f.openText(t)
	snap := f.loadSnapshot(t, fileB)
	phA, _ := placeholderOf(t, open, "notify.smtp.password")
	phB, _ := placeholderOf(t, snap, "notify.smtp.password")

	f.wantDownload(t, "running text with the snapshot's placeholder", strings.Replace(open, phA, phB, 1), smtpFile("mail-a.example.com", "FAKE-B"))
}

func TestEditorDuplicateHeaderValuesEachComeBackAsTheirOwn(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := "notify:\n  webhook:\n    url: https://hooks.example.com/x\n    headers:\n      X-Dup: FAKE-1\n      X-Dup: FAKE-2\n"
	f.writeConfig(t, file)
	open := f.openText(t)
	refs := anyRef.FindAllStringSubmatch(open, -1)
	if len(refs) != 2 || refs[0][1] == refs[1][1] || strings.Contains(open, "FAKE-") {
		t.Fatalf("want two different placeholders and no value in:\n%s", open)
	}
	secrets := f.reveal(t)
	if secrets[refs[0][1]] != "FAKE-1" || secrets[refs[1][1]] != "FAKE-2" {
		t.Errorf("reveal = %v, want each placeholder its own value", secrets)
	}
	f.wantDownload(t, "duplicate headers", open, file)
}

func TestEditorUnheldReferenceIsRefused(t *testing.T) {
	t.Parallel()
	other := newEditorFixture(t) // another session's, or one from before a restart
	other.writeConfig(t, smtpFile("mail.example.com", "FAKE-X"))
	foreign := other.openText(t)
	foreignPh, _ := placeholderOf(t, foreign, "notify.smtp.password")

	cases := []struct{ name, placeholder string }{
		{"made up", "<<secret:notify.smtp.password@deadbeef>>"},
		{"another session's", foreignPh},
		{"the old form", "<<secret:notify.smtp.password>>"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newEditorFixture(t)
			f.writeConfig(t, oldSmtpFile("mail.example.com", "FAKE-A"))
			f.openText(t)
			text := oldSmtpFile("mail.example.com", c.placeholder)

			status, body := f.download(t, text)
			if status != http.StatusBadRequest || !strings.Contains(body, "notify.smtp.password") || strings.Contains(body, "FAKE-") {
				t.Errorf("download: %d %s, want 400 naming notify.smtp.password and no value", status, body)
			}
			status, body = postText(t, f, "/api/config/snapshots", text)
			if status != http.StatusBadRequest || !strings.Contains(body, "notify.smtp.password") {
				t.Errorf("snapshot create: %d %s, want 400 naming notify.smtp.password", status, body)
			}
			if n := f.s.ConfigEditor.Snapshots.Count(); n != 0 {
				t.Errorf("%d snapshots stored after the refusals, want none", n)
			}

			carried, cbody := f.carry(t, text)
			if strings.Contains(cbody, "FAKE-") {
				t.Errorf("carry forward response holds a value: %s", cbody)
			}
			said := false
			for _, ch := range carried.Changes {
				if ch.Kind == "snapshot" && ch.Note != "" {
					said = true
				}
			}
			if !said {
				t.Errorf("carry forward did not say in changes that it took no snapshot: %+v", carried.Changes)
			}
			if n := f.s.ConfigEditor.Snapshots.Count(); n != 0 {
				t.Errorf("carry forward stored %d snapshots on a text it could not put back, want none", n)
			}
		})
	}
}

func TestEditorReferenceThatDoesNotStandAloneStaysLiteral(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	f.writeConfig(t, smtpFile("mail.example.com", "FAKE-A"))
	open := f.openText(t)
	ph, _ := placeholderOf(t, open, "notify.smtp.password")

	cases := map[string]string{
		"under a different setting": strings.Replace(open, "host: mail.example.com", "host: "+ph, 1),
		"in a comment":              open + "# " + ph + "\n",
		"inside double quotes":      strings.Replace(open, ph, `"`+ph+`"`, 1),
		"inside single quotes":      strings.Replace(open, ph, `'`+ph+`'`, 1),
	}
	for name, text := range cases {
		status, body := f.download(t, text)
		if status != http.StatusBadRequest || strings.Contains(body, "FAKE-A") {
			t.Errorf("%s: download %d %s, want 400 and no value", name, status, body)
		}
	}
}

func TestEditorAfterTheUnlockLapses(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	fileA := oldSmtpFile("mail.example.com", "FAKE-A")
	f.writeConfig(t, fileA)
	open := f.openText(t)
	id := f.keep(t, oldSmtpFile("mail.example.com", "FAKE-B"))
	f.lapse()

	wantReauth(t, postJSON(t, f.admin, f.ts.URL+"/api/config/download", editorTextRequest{Text: open}), "download")
	wantReauth(t, f.get(t, "/api/config/editor/reveal"), "reveal")
	wantReauth(t, f.get(t, "/api/config/snapshots/"+id), "snapshot get")

	problems, body := f.validate(t, open)
	if strings.Contains(body, "FAKE-") {
		t.Errorf("validate returned a value: %s (%v)", body, problems)
	}
	_, body = f.carry(t, open)
	if strings.Contains(body, "FAKE-") {
		t.Errorf("carry forward returned a value: %s", body)
	}
}

func TestEditorKeepsTheMostRecentlyUsedSixtyFourTexts(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := smtpFile("mail.example.com", "FAKE-A")
	f.writeConfig(t, file)
	// Reading a snapshot back masks a new text each time, as opening does,
	// without checking the password again.
	texts := []string{f.openText(t)}
	id := f.keep(t, file)
	next := func() {
		text, _ := f.snapshotText(t, id)
		texts = append(texts, text)
	}
	for len(texts) < 64 {
		next()
	}
	// Using the oldest text makes it the newest.
	f.wantDownload(t, "the oldest of 64 texts", texts[0], file)
	next() // a 65th text pushes out the least recently used: texts[1]

	if status, body := f.download(t, texts[1]); status != http.StatusBadRequest || !strings.Contains(body, "notify.smtp.password") {
		t.Errorf("the least recently used text still downloads or is refused wrongly: %d %s", status, body)
	}
	for _, i := range []int{0, 2, 63, 64} {
		f.wantDownload(t, fmt.Sprintf("text %d of 65", i), texts[i], file)
	}
}

// --- Fix 3: header names, damaged and literal placeholders ----------------

func TestEditorHeaderNamesRoundTrip(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := "notify:\n  webhook:\n    url: https://hooks.example.com/x\n    headers:\n" +
		"      X+Auth: FAKE-H\n      Authorization: FAKE-I\n      X#y: FAKE-J\n      X!y: FAKE-K\n" +
		"      \"X Y\": FAKE-L\n      \"X #y\": FAKE-M\n      \"X>>\": FAKE-N\n      \"X%2BAuth\": FAKE-O\n      \"X@y\": FAKE-P\n"
	f.writeConfig(t, file)
	open := f.openText(t)
	if strings.Contains(open, "FAKE-") {
		t.Fatalf("a header value was left in the text:\n%s", open)
	}
	if n := len(anyRef.FindAllString(open, -1)); n != 9 {
		t.Errorf("%d placeholders, want 9:\n%s", n, open)
	}
	wantRevealRestores(t, "header names", open, f.reveal(t), file)
	f.wantDownload(t, "header names", open, file)
}

func TestEditorDamagedAndUnusablePlaceholdersAreRefused(t *testing.T) {
	t.Parallel()
	cases := []struct{ name, value, key string }{
		{"missing the closing bracket", "<<secret:notify.smtp.password@1a2b3c4d>", "notify.smtp.password"},
		{"missing the ID", "<<secret:notify.smtp.password>>", "notify.smtp.password"},
		{"unusual header name, nothing held", "<<secret:notify.webhook.headers.X%20Y@1a2b3c4d>>", "notify.webhook.headers"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newEditorFixture(t)
			f.writeConfig(t, oldSmtpFile("mail.example.com", "FAKE-A"))
			f.openText(t)
			text := oldSmtpFile("mail.example.com", c.value)
			if c.key != "notify.smtp.password" {
				text = "listen:\n  syslogUdp: \":1514\"\nnotify:\n  webhook:\n    url: https://hooks.example.com/x\n    headers:\n      X Y: " + c.value + "\n"
			}
			if status, body := f.download(t, text); status != http.StatusBadRequest || !strings.Contains(body, c.key) {
				t.Errorf("download: %d %s, want 400 naming %s", status, body, c.key)
			}
			if status, body := postText(t, f, "/api/config/snapshots", text); status != http.StatusBadRequest || !strings.Contains(body, c.key) {
				t.Errorf("snapshot create: %d %s, want 400 naming %s", status, body, c.key)
			}
			carried, _ := f.carry(t, text)
			said := false
			for _, ch := range carried.Changes {
				if ch.Kind == "snapshot" && ch.Note != "" {
					said = true
				}
			}
			if !said {
				t.Errorf("carry forward did not say why it took no snapshot: %+v", carried.Changes)
			}
			if n := f.s.ConfigEditor.Snapshots.Count(); n != 0 {
				t.Errorf("%d snapshots stored, want none", n)
			}
		})
	}
}

func TestEditorFileWithALiteralMaskAsASecretOpensAndMustBeTypedOver(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := smtpFile("mail.example.com", "<<secret:notify.smtp.password@1a2b3c4d>>")
	f.writeConfig(t, file)
	open := f.openText(t)
	if open != file {
		t.Errorf("open changed a literal mask:\n%s", open)
	}
	if status, body := f.download(t, open); status != http.StatusBadRequest || !strings.Contains(body, "notify.smtp.password") {
		t.Errorf("download of a literal mask: %d %s, want 400 naming the key", status, body)
	}
	typed := strings.Replace(open, "<<secret:notify.smtp.password@1a2b3c4d>>", "FAKE-D", 1)
	f.wantDownload(t, "typed over", typed, smtpFile("mail.example.com", "FAKE-D"))
}

// --- Fix 2: nothing of a secret reaches the browser -----------------------

// apiForms are values at notify.smtp.password that must be hidden one by one.
var apiForms = []struct{ name, value string }{
	{"plain", "FAKEPW-plain"},
	{"double quoted", `"FAKEPW quoted # not a comment"`},
	{"single quoted", `'FAKEPW ''single'' quoted'`},
	{"block", "|\n      FAKEPW-block-1\n      FAKEPW-block-2"},
	{"value on the next line", "\n      FAKEPW-next-line"},
	{"double quoted over two lines", "\"FAKEPW-dq-1\n      FAKEPW-dq-2\""},
	{"single quoted over two lines", "'FAKEPW-sq-1\n      FAKEPW-sq-2'"},
	{"plain over two lines", "FAKEPW-pl-1\n      FAKEPW-pl-2"},
	{"double quoted with a continuation", "\"FAKEPW-co-1 \\\n      FAKEPW-co-2\""},
	{"str tag", "!!str FAKEPW-tag"},
	{"binary tag", "!!binary RkFLRVBXLWI="},
	{"null tag", "!!null FAKEPW-null"},
	{"anchor", "&pw FAKEPW-anchor"},
	{"tag before a quoted value", `!!str "FAKEPW-tq"`},
	{"anchor before a quoted value", `&pw "FAKEPW-aq"`},
	{"tag before a block value", "!!str |\n      FAKEPW-tb-1\n      FAKEPW-tb-2"},
	{"bare tag", "!FAKEPW1"},
	{"bare anchor", "&FAKEPW1"},
}

func wantNoPartOfASecret(t *testing.T, what, body string) {
	t.Helper()
	for _, part := range []string{"FAKEPW", "RkFLRVBX"} {
		if strings.Contains(body, part) {
			t.Errorf("%s holds %q:\n%s", what, part, body)
		}
	}
}

func TestEditorHidesEverySecretFormFromTheBrowser(t *testing.T) {
	t.Parallel()
	for _, c := range apiForms {
		t.Run(c.name, func(t *testing.T) {
			f := newEditorFixture(t)
			file := smtpFile("mail.example.com", c.value)
			f.writeConfig(t, file)

			opened, body := f.openFull(t)
			wantNoPartOfASecret(t, "open response", body)
			placeholderOf(t, opened.Text, "notify.smtp.password")
			if !strings.Contains(opened.Text, "    host: mail.example.com\n") || !strings.Contains(opened.Text, "listen:\n  http: \":8080\"\n") {
				t.Errorf("the rest of the file is not readable:\n%s", opened.Text)
			}

			_, sbody := f.snapshotText(t, f.keep(t, file))
			wantNoPartOfASecret(t, "snapshot get response", sbody)

			_, cbody := f.carry(t, opened.Text)
			wantNoPartOfASecret(t, "carry forward response", cbody)

			f.wantDownload(t, "the editor's text", opened.Text, file)
		})
	}
}

func TestEditorHidesEachDuplicateKeyUnderItsOwnReference(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"same key":     "notify:\n  smtp:\n    password: FAKEPW-1\n    password: FAKEPW-2\n",
		"parent":       "notify:\n  smtp:\n    password: FAKEPW-1\n  smtp:\n    password: FAKEPW-2\n",
		"top level":    "notify:\n  smtp:\n    password: FAKEPW-1\nnotify:\n  smtp:\n    password: FAKEPW-2\n",
		"header names": "notify:\n  webhook:\n    headers:\n      X-Dup: FAKEPW-1\n      X-Dup: FAKEPW-2\n",
	}
	for name, file := range cases {
		t.Run(name, func(t *testing.T) {
			f := newEditorFixture(t)
			f.writeConfig(t, file)
			opened, body := f.openFull(t)
			wantNoPartOfASecret(t, "open response", body)
			refs := anyRef.FindAllStringSubmatch(opened.Text, -1)
			if len(refs) != 2 || refs[0][1] == refs[1][1] {
				t.Fatalf("want two different placeholders:\n%s", opened.Text)
			}
			wantRevealRestores(t, name, opened.Text, f.reveal(t), file)
			f.wantDownload(t, name, opened.Text, file)
		})
	}
}

func TestEditorLeavesAloneWhatIsNotASecret(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"empty file":         "",
		"only comments":      "# FAKEPW1 is not a setting\n# password: FAKEPW1\n",
		"empty value":        "notify:\n  smtp:\n    password:\n",
		"tilde":              "notify:\n  smtp:\n    password: ~\n",
		"null":               "notify:\n  smtp:\n    password: null\n",
		"empty headers":      "notify:\n  webhook:\n    headers: {}\n",
		"path settings":      "tls:\n  keyFile: /etc/mikroview/certs/tls.key\nhistory:\n  keyFile: /etc/mikroview/keys/history.key\n",
		"comment as a value": "notify:\n  smtp:\n    password: #FAKEPW1\n",
		"unknown key":        "notify:\n  smtp:\n    Password: FAKEPW1\n",
	}
	for name, file := range cases {
		t.Run(name, func(t *testing.T) {
			f := newEditorFixture(t)
			f.writeConfig(t, file)
			if open := f.openText(t); open != file {
				t.Errorf("open changed the text:\n got %q\nwant %q", open, file)
			}
		})
	}
}

// hiddenFiles each hold fake secrets in a form that cannot be hidden value by
// value, so the editor hides the whole file.
var hiddenFiles = []struct{ name, text string }{
	{"does not parse, holds a secret", "notify:\n  smtp:\n    password: FAKEPW-1\n  bad: [\n"},
	{"does not parse, no obvious secret", "listen: [\n"},
	{"secret is an alias", "x-pw: &p FAKEPW-1\nnotify:\n  smtp:\n    password: *p\n"},
	{"reached through an alias", "base: &b\n  password: FAKEPW-1\nnotify:\n  smtp: *b\n"},
	{"reached through a merge", "base: &b\n  password: FAKEPW-1\nnotify:\n  smtp:\n    <<: *b\n    host: mail.example.com\n"},
	{"anchor that something refers to", "notify:\n  smtp:\n    password: &p FAKEPW-1\n    host: *p\n"},
	{"two documents", "---\nlisten: {}\n---\nnotify:\n  smtp:\n    password: FAKEPW-1\n"},
	{"list where a string belongs", "notify:\n  smtp:\n    password:\n      - FAKEPW-1\n"},
	{"scalar at the headers", "listen:\n  syslogUdp: \":1514\"\nnotify:\n  webhook:\n    headers: FAKEPW-1\n"},
	{"list as a header value", "notify:\n  webhook:\n    headers:\n      Authorization:\n        - FAKEPW-1\n"},
	{"byte order mark on the line", "notify:\n  smtp:\n    password: FAKEPW-1 \ufeff\n"},
	{"lone carriage return", "notify:\n  smtp:\n    password: FAKEPW-1\r    host: mail.example.com\n"},
	{"line separator", "listen:\n  syslogUdp: \":1514\"\nnotify:\n  smtp:\n    password: FAKEPW-1\u2028\n"},
}

var fileOnlyRe = regexp.MustCompile(`^<<secret:file@[0-9a-f]{8}>>$`)

func TestEditorHidesAWholeFileItCannotHideByValue(t *testing.T) {
	t.Parallel()
	for _, c := range hiddenFiles {
		t.Run(c.name, func(t *testing.T) {
			f := newEditorFixture(t)
			file := config.WriteHeader(c.text, config.Header{Schema: 7, WrittenBy: "v0.6.1", Layout: 1})
			f.writeConfig(t, file)

			opened, body := f.openFull(t)
			wantNoPartOfASecret(t, "open response", body)
			if !fileOnlyRe.MatchString(opened.Text) {
				t.Fatalf("open text = %q, want exactly <<secret:file@ID>>", opened.Text)
			}
			wantHeader, _ := config.ParseHeader(file)
			if opened.Header == nil || *opened.Header != wantHeader || opened.SchemaGuess != config.GuessSchema(file) || opened.Path != f.path {
				t.Errorf("header, schema guess and path are not worked out from the real file: %+v (want header %+v, guess %d)", opened, wantHeader, config.GuessSchema(file))
			}

			snapText, sbody := f.snapshotText(t, f.keep(t, file))
			wantNoPartOfASecret(t, "snapshot get response", sbody)
			if !fileOnlyRe.MatchString(snapText) {
				t.Errorf("snapshot text = %q, want exactly <<secret:file@ID>>", snapText)
			}

			// Validate: the warning first, then the real file's problems on the
			// real file's lines.
			want := config.ValidateText(file)
			problems, vbody := f.validate(t, opened.Text)
			wantNoPartOfASecret(t, "validate response", vbody)
			if len(problems) != len(want)+1 || problems[0] != (config.TextProblem{Line: 1, Key: "", Severity: "warning", Message: hiddenFileWarning}) {
				t.Fatalf("validate = %+v, want the warning then %d problems of the real file", problems, len(want))
			}
			for i, p := range want {
				if g := problems[i+1]; g.Line != p.Line || g.Key != p.Key || g.Severity != p.Severity {
					t.Errorf("problem %d = %+v, want line %d key %q severity %s", i, g, p.Line, p.Key, p.Severity)
				}
			}
			for _, p := range problems[1:] {
				if strings.ContainsAny(p.Message, "'`\"") {
					t.Errorf("a quoted scrap of an error is left in %q", p.Message)
				}
			}

			// Carry forward: nothing changes, nothing is kept.
			carried, cbody := f.carry(t, opened.Text)
			wantNoPartOfASecret(t, "carry forward response", cbody)
			if carried.Text != opened.Text || len(carried.Changes) != 0 || f.s.ConfigEditor.Snapshots.Count() != 1 {
				t.Errorf("carry forward on a hidden file: text %q, changes %+v, %d snapshots (want the text unchanged, no changes, only the one kept above)",
					carried.Text, carried.Changes, f.s.ConfigEditor.Snapshots.Count())
			}
			if len(carried.Problems) == 0 || carried.Problems[0] != problems[0] {
				t.Errorf("carry forward problems = %+v, want the same as validate", carried.Problems)
			}

			// Download and snapshot create work without showing the file.
			// The file here has a header, which a download brings up to date.
			f.wantDownload(t, "hidden file", opened.Text, config.StampHeader(file, f.s.ConfigEditor.RunningVersion))
			meta := f.keep(t, opened.Text)
			if got, err := f.s.ConfigEditor.Snapshots.Get(meta); err != nil || got.Text != file {
				t.Errorf("stored snapshot text = %q (%v), want the original file", got.Text, err)
			}
		})
	}
}

func TestEditorFilePlaceholderWithAnythingAroundItIsLiteral(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	f.writeConfig(t, "notify:\n  smtp:\n    password: FAKEPW-1\n  bad: [\n")
	open := f.openText(t)
	if !fileOnlyRe.MatchString(open) {
		t.Fatalf("set-up: open text = %q", open)
	}
	for name, text := range map[string]string{"a comment before": "# mine\n" + open, "text after": open + "\nlisten: {}\n", "text on the line": "x " + open} {
		if status, body := f.download(t, text); status != http.StatusBadRequest || !strings.Contains(body, "file") || strings.Contains(body, "FAKEPW") {
			t.Errorf("%s: download %d %s, want 400 naming file", name, status, body)
		}
	}
}

// --- Fix 2: problems ------------------------------------------------------

func lineOf(text, part string) int {
	for i, l := range strings.Split(text, "\n") {
		if strings.Contains(l, part) {
			return i + 1
		}
	}
	return 0
}

func TestEditorProblemsSitOnLinesOfTheTextTheBrowserHas(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := "notify:\n  smtp:\n    password: |\n      FAKEPW-1\n      FAKEPW-2\n      FAKEPW-3\nlisten: {syslogUdp: \":1514\", http: \":8080\"}\n"
	f.writeConfig(t, file)
	open := f.openText(t)
	want := lineOf(open, "syslogUdp")

	problems, body := f.validate(t, open)
	wantNoPartOfASecret(t, "validate response", body)
	p := findTextProblem(problems, "listen.syslogUdp")
	if p == nil || p.Line != want {
		t.Errorf("validate: problem %+v, want listen.syslogUdp on line %d of the text sent", p, want)
	}

	carried, cbody := f.carry(t, open)
	wantNoPartOfASecret(t, "carry forward response", cbody)
	p = findTextProblem(carried.Problems, "listen.syslogUdp")
	if p == nil || p.Line != lineOf(carried.Text, "syslogUdp") {
		t.Errorf("carry forward: problem %+v, want listen.syslogUdp on line %d of the text returned:\n%s", p, lineOf(carried.Text, "syslogUdp"), carried.Text)
	}
}

func findTextProblem(problems []config.TextProblem, key string) *config.TextProblem {
	for i := range problems {
		if problems[i].Key == key {
			return &problems[i]
		}
	}
	return nil
}

func TestEditorProblemInsideAMaskedValueSitsOnItsPlaceholderLine(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	file := "notify:\n  smtp:\n    password: |\n      FAKEPW-1\n      FAKEPW-2\n  pushover:\n    token: !!int FAKEPW-badvalue-long\n"
	f.writeConfig(t, file)
	open := f.openText(t)
	want := lineOf(open, "notify.pushover.token@")
	if want == 0 {
		t.Fatalf("set-up: no placeholder for the pushover token:\n%s", open)
	}
	problems, body := f.validate(t, open)
	wantNoPartOfASecret(t, "validate response", body)
	found := false
	for _, p := range problems {
		if p.Line == want {
			found = true
		}
	}
	if !found {
		t.Errorf("no problem on line %d, the placeholder's line: %+v", want, problems)
	}
}

func TestEditorProblemsNeverQuoteAHeldValue(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"unknown anchor":        "notify:\n  smtp:\n    password: *FAKEPWanchor\n",
		"bad number, one value": "notify:\n  smtp:\n    host: mail.example.com\n    password: !!int FAKEPW-badvalue-long\n",
		"bad number, hidden":    "---\na: 1\n---\nnotify:\n  smtp:\n    password: !!int FAKEPW-badvalue-long\n",
		"bad binary":            "notify:\n  smtp:\n    password: !!binary FAKEPW-x!\n",
	}
	for name, file := range cases {
		t.Run(name, func(t *testing.T) {
			f := newEditorFixture(t)
			f.writeConfig(t, file)
			opened, body := f.openFull(t)
			wantNoPartOfASecret(t, "open response", body)
			_, vbody := f.validate(t, opened.Text)
			wantNoPartOfASecret(t, "validate response", vbody)
			_, cbody := f.carry(t, opened.Text)
			wantNoPartOfASecret(t, "carry forward response", cbody)
		})
	}
}

func TestEditorCarryForwardNeverPutsAHeldValueIntoTheTextItReturns(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	f.writeConfig(t, oldSmtpFile("mail.example.com", "FAKE-A"))
	open := f.openText(t)
	ph, _ := placeholderOf(t, open, "notify.smtp.password")

	cases := map[string]string{
		"placeholder and a second document":        open + "---\nlisten: {}\n",
		"placeholder and text that does not parse": open + "bad: [\n",
		"clear text and a second document":         strings.Replace(open, ph, "FAKE-Z", 1) + "---\nlisten: {}\n",
		"clear text that does not parse":           strings.Replace(open, ph, "FAKE-Z", 1) + "bad: [\n",
		"placeholder behind an alias":              "base: &b\n  password: " + ph + "\nnotify:\n  smtp: *b\n",
	}
	for name, text := range cases {
		carried, body := f.carry(t, text)
		if strings.Contains(body, "FAKE-A") {
			t.Errorf("%s: the response holds the held value:\n%s", name, body)
		}
		if strings.Contains(carried.Text, ph) == false && !strings.Contains(name, "clear") {
			t.Errorf("%s: the placeholder that was sent is gone from the text returned:\n%s", name, carried.Text)
		}
	}
	if n := f.s.ConfigEditor.Snapshots.Count(); n > 0 {
		for _, m := range f.s.ConfigEditor.Snapshots.List() {
			if s, _ := f.s.ConfigEditor.Snapshots.Get(m.ID); strings.Contains(s.Text, "<<secret:") {
				t.Errorf("a snapshot holds a placeholder instead of the file:\n%s", s.Text)
			}
		}
	}
}

func TestEditorPlaceholderFromAnotherSessionHasNoValue(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	f.writeConfig(t, smtpFile("mail.example.com", "FAKE-A"))
	first := f.openText(t)

	other := f
	other.admin = sessionClient(t, f.s, f.ts, fixtureAdminUsername)
	other.openText(t)
	status, body := other.download(t, first)
	if status != http.StatusBadRequest || !strings.Contains(body, "notify.smtp.password") || strings.Contains(body, "FAKE-A") {
		t.Errorf("another session's download: %d %s, want 400 naming the setting and no value", status, body)
	}
	_, ref := placeholderOf(t, first, "notify.smtp.password")
	if _, ok := other.reveal(t)[ref]; ok {
		t.Error("another session can reveal this session's placeholder")
	}
	f.wantDownload(t, "the first session, afterwards", first, smtpFile("mail.example.com", "FAKE-A"))
}

func TestEditorProblemNamesTheSettingInPlaceOfItsValue(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	f.writeConfig(t, "notify:\n  smtp:\n    password: !!int FAKEPW\n")
	problems, body := f.validate(t, f.openText(t))
	wantNoPartOfASecret(t, "validate response", body)
	for _, p := range problems {
		if strings.Contains(p.Message, "<<secret:notify.smtp.password>>") {
			return
		}
	}
	t.Errorf("no problem names <<secret:notify.smtp.password>>: %+v", problems)
}
