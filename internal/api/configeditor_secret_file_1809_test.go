// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// #1809: a config whose secrets are in files goes through every editor route
// with its paths in view and no file's content anywhere. One header stays a
// plain value, to show the two forms side by side.
func TestEditorShowsSecretFilePathsAndNeverTheirContent1809(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	dir := t.TempDir()
	secret := func(name string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte("example-content-"+name+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	lines := []string{
		"    passwordFile: " + secret("smtp"),
		"    tokenFile: " + secret("pushover"),
		"      Authorization: " + secret("header"),
		"  clientSecretFile: " + secret("oidc"),
	}
	file := "notify:\n  smtp:\n    host: mail.example.com\n" + lines[0] +
		"\n  pushover:\n    user: example-user\n" + lines[1] +
		"\n  webhook:\n    url: https://hooks.example.com/x\n    headers:\n      X-Plain: example-plain\n    headerFiles:\n" + lines[2] +
		"\noidc:\n  issuerUrl: https://id.example.com\n  clientId: mikroview\n  publicBaseUrl: https://mikroview.example.com\n" + lines[3] + "\n"
	f.writeConfig(t, file)

	noContent := func(what, body string) {
		t.Helper()
		if strings.Contains(body, "example-content-") {
			t.Errorf("%s holds a secret read from a file:\n%s", what, body)
		}
	}
	allPaths := func(what, text string) {
		t.Helper()
		for _, l := range lines {
			if !strings.Contains(text, l+"\n") {
				t.Errorf("%s lost %q:\n%s", what, l, text)
			}
		}
	}

	opened, body := f.openFull(t)
	noContent("open", body)
	allPaths("open", opened.Text)
	if strings.Contains(body, "example-plain") {
		t.Errorf("the plain header is not masked:\n%s", body)
	}
	placeholderOf(t, opened.Text, "notify.webhook.headers.X-Plain")

	// An unrelated setting is changed, then checked, kept and downloaded.
	edited := strings.Replace(opened.Text, "host: mail.example.com", "host: smtp.example.org", 1)
	want := strings.Replace(file, "host: mail.example.com", "host: smtp.example.org", 1)

	problems, body := f.validate(t, edited)
	noContent("validate", body)
	for _, p := range problems {
		if p.Severity == config.TextFatal {
			t.Errorf("the editor refuses a config with its secrets in files: %+v", p)
		}
	}

	carried, body := f.carry(t, edited)
	noContent("carry forward", body)
	allPaths("carry forward", carried.Text)

	f.wantDownload(t, "after an unrelated edit", edited, want)

	id := f.keep(t, edited)
	stored, err := f.s.ConfigEditor.Snapshots.Get(id)
	if err != nil {
		t.Fatal(err)
	}
	noContent("the stored snapshot", stored.Text)
	allPaths("the stored snapshot", stored.Text)
	text, body := f.snapshotText(t, id)
	noContent("snapshot get", body)
	allPaths("snapshot get", text)

	shown, err := json.Marshal(f.reveal(t))
	if err != nil {
		t.Fatal(err)
	}
	noContent("Show secrets", string(shown))
}

// A refusal in the editor names the setting and the path, and shows neither
// form's secret.
func TestEditorRefusesBothFormsWithoutShowingEither1809(t *testing.T) {
	t.Parallel()
	f := newEditorFixture(t)
	path := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(path, []byte("example-content\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.writeConfig(t, "notify:\n  smtp:\n    host: mail.example.com\n    password: example-value\n    passwordFile: "+path+"\n")
	opened, _ := f.openFull(t)
	status, body := postText(t, f, "/api/config/validate", opened.Text)
	if status != http.StatusOK {
		t.Fatalf("validate: %d %s", status, body)
	}
	if strings.Contains(body, "example-content") || strings.Contains(body, "example-value") {
		t.Errorf("the problems show a secret:\n%s", body)
	}
	problems, _ := f.validate(t, opened.Text)
	for _, p := range problems {
		said := p.Key + " " + p.Message
		if p.Severity == config.TextFatal && strings.Contains(said, "notify.smtp.passwordFile") &&
			strings.Contains(strings.ReplaceAll(said, "notify.smtp.passwordFile", ""), "notify.smtp.password") {
			return
		}
	}
	t.Errorf("no refusal names both notify.smtp.password and notify.smtp.passwordFile: %+v", problems)
}
