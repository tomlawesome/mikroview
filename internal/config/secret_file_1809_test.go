// SPDX-License-Identifier: AGPL-3.0-only

package config

// #1809: the SMTP password, the Pushover token, the OIDC client secret and
// each webhook header can be read from a file. Every test loads YAML text or
// environment and looks at what start-up makes of it. A secret read from a
// file is expected in the same Config field as one given as a value, because
// that field is what switches a channel on and what the senders are given.
// Every secret here is fake.

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"
)

const fakeSecret1809 = "example-password"

type secretForm1809 struct {
	name                string
	valueKey, fileKey   string
	envValue, envFile   string // empty for webhook headers, which are YAML only
	base                string // the section, ready for valueLine or fileLine to follow
	valueLine, fileLine string // each ends in the text the value or path is put after
	lineEnd             string
	got                 func(Config) string
}

func (s secretForm1809) value(v string) string { return s.valueLine + `"` + v + `"` + s.lineEnd + "\n" }
func (s secretForm1809) file(path string) string {
	return s.fileLine + `"` + path + `"` + s.lineEnd + "\n"
}

func secretForms1809() []secretForm1809 {
	return []secretForm1809{
		{
			name: "smtp password", valueKey: "notify.smtp.password", fileKey: "notify.smtp.passwordFile",
			envValue: "MIKROVIEW_NOTIFY_SMTP_PASSWORD", envFile: "MIKROVIEW_NOTIFY_SMTP_PASSWORD_FILE",
			base:      "notify:\n  smtp:\n    host: mail.example.com\n",
			valueLine: "    password: ", fileLine: "    passwordFile: ",
			got: func(c Config) string { return c.Notify.SMTP.Password },
		},
		{
			name: "pushover token", valueKey: "notify.pushover.token", fileKey: "notify.pushover.tokenFile",
			envValue: "MIKROVIEW_NOTIFY_PUSHOVER_TOKEN", envFile: "MIKROVIEW_NOTIFY_PUSHOVER_TOKEN_FILE",
			base:      "notify:\n  pushover:\n    user: example-user\n",
			valueLine: "    token: ", fileLine: "    tokenFile: ",
			// main.go turns Pushover on when this field is not empty.
			got: func(c Config) string { return c.Notify.Pushover.Token },
		},
		{
			name: "oidc client secret", valueKey: "oidc.clientSecret", fileKey: "oidc.clientSecretFile",
			envValue: "MIKROVIEW_OIDC_CLIENT_SECRET", envFile: "MIKROVIEW_OIDC_CLIENT_SECRET_FILE",
			base: "oidc:\n  issuerUrl: https://id.example.com\n  clientId: mikroview\n" +
				"  publicBaseUrl: https://mikroview.example.com\n",
			valueLine: "  clientSecret: ", fileLine: "  clientSecretFile: ",
			got: func(c Config) string { return c.OIDC.ClientSecret },
		},
		{
			name: "webhook header", valueKey: "notify.webhook.headers", fileKey: "notify.webhook.headerFiles",
			base:      "notify:\n  webhook:\n    url: https://hooks.example.com/x\n",
			valueLine: "    headers: {Authorization: ", fileLine: "    headerFiles: {Authorization: ", lineEnd: "}",
			got: func(c Config) string { return c.Notify.Webhook.Headers["Authorization"] },
		},
	}
}

func (s secretForm1809) isHeader() bool { return s.envValue == "" }

// eachSecret1809 runs fn once for each of the four secrets.
func eachSecret1809(t *testing.T, fn func(t *testing.T, s secretForm1809)) {
	t.Helper()
	for _, s := range secretForms1809() {
		t.Run(s.name, func(t *testing.T) { fn(t, s) })
	}
}

// secretFile1809 writes content to a new file with exactly mode.
func secretFile1809(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil { // past the umask
		t.Fatal(err)
	}
	return path
}

func loadText1809(t *testing.T, text string) (Config, Result, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	type loaded struct {
		cfg Config
		res Result
		err error
	}
	done := make(chan loaded, 1)
	go func() {
		cfg, res, err := LoadWithProblems(path, nil)
		done <- loaded{cfg, res, err}
	}()
	select {
	case l := <-done:
		return l.cfg, l.res, l.err
	case <-time.After(10 * time.Second):
		t.Fatal("loading the config did not finish: start-up hangs on this file")
		return Config{}, Result{}, nil
	}
}

func wantSecret1809(t *testing.T, s secretForm1809, text, want string) {
	t.Helper()
	cfg, _, err := loadText1809(t, text)
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	if got := s.got(cfg); got != want {
		t.Errorf("%s is %q, want %q", s.valueKey, got, want)
	}
}

var cfgCode1809 = regexp.MustCompile(`^CFG-\d{4}$`)

// says1809 is strings.Contains, except that notify.smtp.passwordFile does not
// count as saying notify.smtp.password.
func says1809(text, want string) bool {
	return strings.Contains(strings.ReplaceAll(text, want+"File", ""), want)
}

// wantRefused1809 checks that text is refused by a problem with a CFG code
// that says each of want, and that nothing reported says any of never. A
// refusal to parse is not enough: that is what an unknown setting gets.
func wantRefused1809(t *testing.T, text string, want, never []string) {
	t.Helper()
	_, res, err := loadText1809(t, text)
	if err == nil {
		t.Fatal("accepted, want a refusal at start")
	}
	if len(res.Fatal) == 0 {
		t.Fatalf("refused with no problem report, want one with a CFG code: %v", err)
	}
	said := false
	for _, p := range res.Fatal {
		all := true
		for _, w := range want {
			all = all && says1809(p.String(), w)
		}
		if all {
			said = true
			if !cfgCode1809.MatchString(p.Code) {
				t.Errorf("problem code is %q, want CFG-NNNN", p.Code)
			}
		}
	}
	if !said {
		t.Errorf("no refusal names all of %q:\n%s", want, Report(res.Fatal))
	}
	out := Report(res.Fatal) + Report(res.Warnings) + err.Error()
	for _, n := range never {
		if strings.Contains(out, n) {
			t.Errorf("the refusal shows the secret %q:\n%s", n, out)
		}
	}
}

func TestSecretFileContentIsTheSecret1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		cases := []struct{ name, content, want string }{
			{"no newline", fakeSecret1809, fakeSecret1809},
			{"LF", fakeSecret1809 + "\n", fakeSecret1809},
			{"CRLF", fakeSecret1809 + "\r\n", fakeSecret1809},
			{"spaces are kept", "  example password  \n", "  example password  "},
		}
		if !s.isHeader() { // a header refuses these, tested below
			cases = append(cases, []struct{ name, content, want string }{
				{"only one LF goes", fakeSecret1809 + "\n\n", fakeSecret1809 + "\n"},
				{"only one CRLF goes", fakeSecret1809 + "\r\n\r\n", fakeSecret1809 + "\r\n"},
				{"a leading newline is kept", "\n" + fakeSecret1809, "\n" + fakeSecret1809},
				{"a lone CR is not a newline", fakeSecret1809 + "\r", fakeSecret1809 + "\r"},
			}...)
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				wantSecret1809(t, s, s.base+s.file(secretFile1809(t, c.content, 0o600)), c.want)
			})
		}
	})
}

func TestSecretFileFromTheEnvironment1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		if s.isHeader() {
			t.Skip("webhook headers are YAML only")
		}
		t.Run("alone", func(t *testing.T) {
			t.Setenv(s.envFile, secretFile1809(t, fakeSecret1809+"\n", 0o600))
			wantSecret1809(t, s, s.base, fakeSecret1809)
		})
		t.Run("over a path in the file", func(t *testing.T) {
			t.Setenv(s.envFile, secretFile1809(t, "example-from-env\n", 0o600))
			wantSecret1809(t, s, s.base+s.file(secretFile1809(t, "example-from-yaml\n", 0o600)), "example-from-env")
		})
	})
}

// An empty value means "not set" everywhere in this config, so the
// `clientSecret: ""` of the example file does not clash with a file.
func TestEmptyValueBesideASecretFileIsNotAClash1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		wantSecret1809(t, s, s.base+s.value("")+s.file(secretFile1809(t, fakeSecret1809, 0o600)), fakeSecret1809)
	})
}

// The same for a header name that differs only in case: one header is sent.
func TestEmptyHeaderInAnotherCaseIsNotAClash1809(t *testing.T) {
	s := secretForms1809()[3]
	cfg, _, err := loadText1809(t, s.base+"    headers: {authorization: \"\"}\n"+s.file(secretFile1809(t, fakeSecret1809, 0o600)))
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	if h := cfg.Notify.Webhook.Headers; len(h) != 1 || h["Authorization"] != fakeSecret1809 {
		t.Errorf("headers to send = %q, want only the one from the file", h)
	}
}

func TestSecretFileSizeLimit1809(t *testing.T) {
	const limit = 65536
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		t.Run("at the limit", func(t *testing.T) {
			want := strings.Repeat("x", limit)
			cfg, _, err := loadText1809(t, s.base+s.file(secretFile1809(t, want, 0o600)))
			if err != nil {
				t.Fatalf("%d bytes are refused: %v", limit, err)
			}
			if got := s.got(cfg); got != want {
				t.Errorf("the secret is %d bytes long, want all %d", len(got), limit)
			}
		})
		// The last byte is a newline in one, so the secret itself would fit.
		for name, last := range map[string]string{"one byte over": "x", "one newline over": "\n"} {
			t.Run(name, func(t *testing.T) {
				path := secretFile1809(t, strings.Repeat("x", limit)+last, 0o600)
				wantRefused1809(t, s.base+s.file(path), []string{s.fileKey, path}, []string{"xxxxxxxx"})
			})
		}
	})
}

// Both come from headerFiles, so that is the only setting to look at.
func TestTwoHeaderFilesDifferingInCaseAreRefused1809(t *testing.T) {
	s := secretForms1809()[3]
	text := s.base + "    headerFiles:\n      Authorization: " + secretFile1809(t, "example-one\n", 0o600) +
		"\n      authorization: " + secretFile1809(t, "example-two\n", 0o600) + "\n"
	wantRefused1809(t, text, []string{s.fileKey}, []string{"example-one", "example-two"})
	_, res, _ := loadText1809(t, text)
	if out := Report(res.Fatal); strings.Contains(out, s.valueKey) {
		t.Errorf("the refusal sends the operator to %s, which is not set:\n%s", s.valueKey, out)
	}
}

func TestMissingClientSecretNamesBothSettings1809(t *testing.T) {
	_, res, err := loadText1809(t, secretForms1809()[2].base)
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	p := has(res.Warnings, "CFG-0061")
	if p == nil {
		t.Fatalf("warnings = %v, want CFG-0061", codes(res.Warnings))
	}
	// Not the example, which names the file setting already.
	if !says1809(p.Message, "oidc.clientSecret") || !strings.Contains(p.Message, "oidc.clientSecretFile") {
		t.Errorf("the message does not name both oidc.clientSecret and oidc.clientSecretFile: %s", p.Message)
	}
}

func TestSecretFileMayBeALinkOrGroupReadable1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		for _, mode := range []os.FileMode{0o400, 0o440, 0o600, 0o640} {
			t.Run(mode.String(), func(t *testing.T) {
				wantSecret1809(t, s, s.base+s.file(secretFile1809(t, fakeSecret1809, mode)), fakeSecret1809)
			})
		}
		// The way Kubernetes mounts one: the name links into ..data, which
		// links to the directory of the current version.
		t.Run("Kubernetes links", func(t *testing.T) {
			dir := t.TempDir()
			for _, err := range []error{
				os.Mkdir(filepath.Join(dir, "..v1"), 0o700),
				os.WriteFile(filepath.Join(dir, "..v1", "secret"), []byte(fakeSecret1809), 0o600),
				os.Symlink("..v1", filepath.Join(dir, "..data")),
				os.Symlink("..data/secret", filepath.Join(dir, "secret")),
			} {
				if err != nil {
					t.Fatal(err)
				}
			}
			wantSecret1809(t, s, s.base+s.file(filepath.Join(dir, "secret")), fakeSecret1809)
		})
	})
}

func TestSecretFileThatCannotBeUsedIsRefused1809(t *testing.T) {
	link := func(t *testing.T, to string) string {
		t.Helper()
		path := filepath.Join(t.TempDir(), "link")
		if err := os.Symlink(to, path); err != nil {
			t.Fatal(err)
		}
		return path
	}
	cases := []struct {
		name string
		path func(t *testing.T) string
	}{
		{"missing", func(t *testing.T) string { return filepath.Join(t.TempDir(), "absent") }},
		{"link to nothing", func(t *testing.T) string { return link(t, filepath.Join(t.TempDir(), "absent")) }},
		{"directory", func(t *testing.T) string { return t.TempDir() }},
		{"link to a directory", func(t *testing.T) string { return link(t, t.TempDir()) }},
		{"named pipe", func(t *testing.T) string {
			path := filepath.Join(t.TempDir(), "pipe")
			if err := syscall.Mkfifo(path, 0o600); err != nil {
				t.Fatal(err)
			}
			return path
		}},
		{"unreadable", func(t *testing.T) string {
			if os.Getuid() == 0 {
				t.Skip("root reads every file")
			}
			return secretFile1809(t, fakeSecret1809, 0)
		}},
		{"mode 0644", func(t *testing.T) string { return secretFile1809(t, fakeSecret1809, 0o644) }},
		{"mode 0604", func(t *testing.T) string { return secretFile1809(t, fakeSecret1809, 0o604) }},
		{"mode 0602", func(t *testing.T) string { return secretFile1809(t, fakeSecret1809, 0o602) }},
		{"mode 0601", func(t *testing.T) string { return secretFile1809(t, fakeSecret1809, 0o601) }},
		{"link to mode 0644", func(t *testing.T) string { return link(t, secretFile1809(t, fakeSecret1809, 0o644)) }},
		{"empty", func(t *testing.T) string { return secretFile1809(t, "", 0o600) }},
		{"only LF", func(t *testing.T) string { return secretFile1809(t, "\n", 0o600) }},
		{"only CRLF", func(t *testing.T) string { return secretFile1809(t, "\r\n", 0o600) }},
	}
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				path := c.path(t)
				wantRefused1809(t, s.base+s.file(path), []string{s.fileKey, path}, []string{fakeSecret1809})
			})
		}
	})
}

func TestSecretFileNamedInTheEnvironmentIsCheckedToo1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		if s.isHeader() {
			t.Skip("webhook headers are YAML only")
		}
		path := secretFile1809(t, fakeSecret1809, 0o644)
		t.Setenv(s.envFile, path)
		wantRefused1809(t, s.base, []string{s.fileKey, path}, []string{fakeSecret1809})
	})
}

// HTTP allows a tab inside a header value, and no other control character.
func TestHeaderFileWithATabIsAccepted1809(t *testing.T) {
	s := secretForms1809()[3]
	wantSecret1809(t, s, s.base+s.file(secretFile1809(t, "example\tpassword\n", 0o600)), "example\tpassword")
}

func TestHeaderFileWithAControlCharacterIsRefused1809(t *testing.T) {
	s := secretForms1809()[3]
	cases := map[string]string{
		"CRLF inside":  "example-one\r\nexample-two\r\n",
		"two newlines": "example-one\n\n",
		"trailing CR":  "example-one\r",
	}
	for c := 0; c <= 0x7f; c++ {
		if (c < 0x20 && c != '\t') || c == 0x7f {
			cases[fmt.Sprintf("0x%02x inside", c)] = "example-one" + string(rune(c)) + "example-two"
		}
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			path := secretFile1809(t, content, 0o600)
			wantRefused1809(t, s.base+s.file(path), []string{s.fileKey, "Authorization", path},
				[]string{"example-one", "example-two"})
		})
	}
}

func TestValueAndFileForOneSecretAreRefused1809(t *testing.T) {
	const value = "example-value"
	never := []string{value, fakeSecret1809}
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		both := []string{s.valueKey, s.fileKey}
		t.Run("both in YAML", func(t *testing.T) {
			path := secretFile1809(t, fakeSecret1809, 0o600)
			wantRefused1809(t, s.base+s.value(value)+s.file(path), both, never)
		})
		if s.isHeader() {
			t.Run("names differing in case", func(t *testing.T) {
				path := secretFile1809(t, fakeSecret1809, 0o600)
				wantRefused1809(t, s.base+"    headers: {authorization: "+value+"}\n"+s.file(path), both, never)
			})
			return
		}
		t.Run("value in YAML, file in the environment", func(t *testing.T) {
			t.Setenv(s.envFile, secretFile1809(t, fakeSecret1809, 0o600))
			wantRefused1809(t, s.base+s.value(value), both, never)
		})
		t.Run("file in YAML, value in the environment", func(t *testing.T) {
			t.Setenv(s.envValue, value)
			wantRefused1809(t, s.base+s.file(secretFile1809(t, fakeSecret1809, 0o600)), both, never)
		})
		t.Run("both in the environment", func(t *testing.T) {
			t.Setenv(s.envValue, value)
			t.Setenv(s.envFile, secretFile1809(t, fakeSecret1809, 0o600))
			wantRefused1809(t, s.base, both, never)
		})
	})
}

func TestDifferentHeadersMayUseDifferentForms1809(t *testing.T) {
	path := secretFile1809(t, "Bearer example-token\n", 0o600)
	cfg, _, err := loadText1809(t, "notify:\n  webhook:\n    url: https://hooks.example.com/x\n"+
		"    headers: {X-Plain: example-plain}\n    headerFiles: {Authorization: \""+path+"\"}\n")
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	h := cfg.Notify.Webhook.Headers
	if len(h) != 2 || h["X-Plain"] != "example-plain" || h["Authorization"] != "Bearer example-token" {
		t.Errorf("headers to send = %q, want both", h)
	}
}

// A credential from a file crosses a plain http:// URL just as readably.
func TestHeaderFileOverPlainHTTPGetsTheCredentialWarning1809(t *testing.T) {
	_, res, err := loadText1809(t, "notify:\n  webhook:\n    url: http://hooks.example.com/x\n"+
		"    headerFiles: {Authorization: \""+secretFile1809(t, fakeSecret1809, 0o600)+"\"}\n")
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	if has(res.Warnings, "CFG-0050") == nil || has(res.Warnings, "CFG-0051") != nil {
		t.Errorf("warnings = %v, want CFG-0050 (credential in the clear) and not CFG-0051", codes(res.Warnings))
	}
}

// Setup-only mode keeps single sign-on unless there is a problem inside the
// oidc block, a warning included. Advice is not a problem.
func TestSetupOnlyModeWithEitherFormOfTheClientSecret1809(t *testing.T) {
	const broken = "backup:\n  listen: not-a-listen-address\n"
	s := secretForms1809()[2]
	t.Run("a plain value keeps sign-on", func(t *testing.T) {
		out := SetupOnlyConfig([]byte(broken+s.base+s.value(fakeSecret1809)), nil)
		if !out.OIDCUsable || s.got(out.Config) != fakeSecret1809 {
			t.Errorf("OIDCUsable = %v with a working plain secret, want true: advice to use a file must not turn sign-on off", out.OIDCUsable)
		}
	})
	t.Run("a file keeps sign-on", func(t *testing.T) {
		out := SetupOnlyConfig([]byte(broken+s.base+s.file(secretFile1809(t, fakeSecret1809, 0o600))), nil)
		if !out.OIDCUsable || s.got(out.Config) != fakeSecret1809 {
			t.Errorf("OIDCUsable = %v, secret read = %v, want both true", out.OIDCUsable, s.got(out.Config) == fakeSecret1809)
		}
	})
	t.Run("a bad file turns it off", func(t *testing.T) {
		out := SetupOnlyConfig([]byte(broken+s.base+s.file(secretFile1809(t, fakeSecret1809, 0o644))), nil)
		if out.OIDCUsable {
			t.Error("OIDCUsable is true with a client secret file that was refused")
		}
	})
}

// The editor's check gives the same answer as start-up, on the text's lines.
func TestEditorCheckReadsSecretFiles1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		if problems := ValidateText(s.base + s.file(secretFile1809(t, fakeSecret1809, 0o600))); hasFatal(problems) {
			t.Errorf("a good file is refused in the editor: %+v", problems)
		}
		path := secretFile1809(t, fakeSecret1809, 0o644)
		found := false
		for _, p := range ValidateText(s.base + s.file(path)) {
			if strings.Contains(p.Message, fakeSecret1809) {
				t.Errorf("the editor's problem shows the secret: %+v", p)
			}
			if p.Severity == TextFatal && strings.Contains(p.Message, path) {
				found = true
				if p.Line == 0 {
					t.Errorf("the problem has no line: %+v", p)
				}
			}
		}
		if !found {
			t.Error("a file readable by everyone is not refused in the editor, with its path")
		}
	})
}

func TestSecretFileSettingsAreListedAsPaths1809(t *testing.T) {
	listed := map[string]bool{}
	for _, sk := range secretKeys {
		listed[sk.Key] = sk.Path
	}
	for _, s := range secretForms1809() {
		if !listed[s.fileKey] {
			t.Errorf("secretKeys does not list %s as the path to a secret", s.fileKey)
		}
	}
}

func TestSecretFileSettingsAreDocumented1809(t *testing.T) {
	for _, doc := range []string{"../../docs/configuration.md", "../../SECURITY.md"} {
		b, err := os.ReadFile(doc)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range secretForms1809() {
			if !strings.Contains(string(b), s.fileKey) {
				t.Errorf("%s does not mention %s", doc, s.fileKey)
			}
		}
	}
}
