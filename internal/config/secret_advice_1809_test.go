// SPDX-License-Identifier: AGPL-3.0-only

package config

// #1809: a secret given as a plain value keeps working and is remarked on in
// Result.Advice, a list of its own: it is not a problem, so it is in neither
// Result.Warnings nor the editor's problem list.

import (
	"reflect"
	"strings"
	"testing"
)

// advice1809 is res.Advice. It is looked up by name so that this package's
// tests compile, and the others run, before the field exists.
func advice1809(t *testing.T, res Result) []Problem {
	t.Helper()
	f := reflect.ValueOf(res).FieldByName("Advice")
	if !f.IsValid() {
		t.Fatal("Result has no Advice list")
	}
	advice, ok := f.Interface().([]Problem)
	if !ok {
		t.Fatalf("Result.Advice is a %s, want []Problem", f.Type())
	}
	return advice
}

func naming1809(problems []Problem, text string) []Problem {
	var out []Problem
	for _, p := range problems {
		if strings.Contains(p.String(), text) {
			out = append(out, p)
		}
	}
	return out
}

func TestPlainSecretWorksWithOnePieceOfAdvice1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		check := func(t *testing.T, text string) {
			t.Helper()
			cfg, res, err := loadText1809(t, text)
			if err != nil {
				t.Fatalf("a plain value is refused: %v", err)
			}
			if got := s.got(cfg); got != fakeSecret1809 {
				t.Errorf("%s is %q, want it to keep working", s.valueKey, got)
			}
			if named := naming1809(res.Warnings, s.fileKey); len(named) != 0 {
				t.Errorf("the advice is among the warnings:\n%s", Report(named))
			}
			advice := advice1809(t, res)
			if len(advice) != 1 || len(naming1809(advice, s.fileKey)) != 1 {
				t.Fatalf("advice is not one entry naming %s:\n%s", s.fileKey, Report(advice))
			}
			if !cfgCode1809.MatchString(advice[0].Code) {
				t.Errorf("advice code is %q, want CFG-NNNN", advice[0].Code)
			}
			if out := Report(advice) + Report(res.Warnings); strings.Contains(out, fakeSecret1809) {
				t.Errorf("the secret is shown:\n%s", out)
			}
		}
		t.Run("in YAML", func(t *testing.T) { check(t, s.base+s.value(fakeSecret1809)) })
		if !s.isHeader() {
			t.Run("in the environment", func(t *testing.T) {
				t.Setenv(s.envValue, fakeSecret1809)
				check(t, s.base)
			})
		}
	})
}

// Each plain header whose name suggests a credential gets its own entry,
// naming it. Any other plain header, and one from a file, gets none.
func TestPlainHeaderAdviceGoesByName1809(t *testing.T) {
	credentials := []string{
		"Authorization", "Proxy-Authorization", "cOOKIE",
		"X-Gotify-Token", "x-client-secret", "X-PASSWORD", "X-Api-Key", "X-Auth-User",
	}
	others := []string{"Content-Type", "X-Priority", "Title"}
	text := "notify:\n  webhook:\n    url: https://hooks.example.com/x\n" +
		"    headerFiles: {X-Filed-Token: \"" + secretFile1809(t, fakeSecret1809, 0o600) + "\"}\n    headers:\n"
	for _, name := range append(credentials[:len(credentials):len(credentials)], others...) {
		text += "      " + name + ": example-value\n"
	}
	cfg, res, err := loadText1809(t, text)
	if err != nil {
		t.Fatalf("refused: %v", err)
	}
	if got, want := len(cfg.Notify.Webhook.Headers), len(credentials)+len(others)+1; got != want {
		t.Errorf("%d headers to send, want all %d", got, want)
	}
	advice := advice1809(t, res)
	for _, name := range credentials {
		n := 0
		for _, p := range advice {
			if strings.HasSuffix(p.Key, "."+name) && strings.Contains(p.Message, "notify.webhook.headerFiles") {
				n++
			}
		}
		if n != 1 {
			t.Errorf("%d pieces of advice on %s that name notify.webhook.headerFiles, want 1", n, name)
		}
	}
	for _, name := range append(others, "X-Filed-Token") {
		if named := naming1809(advice, name); len(named) != 0 {
			t.Errorf("%s gives advice, want none:\n%s", name, Report(named))
		}
	}
	if len(advice) != len(credentials) {
		t.Errorf("%d pieces of advice, want %d", len(advice), len(credentials))
	}
	if out := Report(advice); strings.Contains(out, "example-value") {
		t.Errorf("the advice shows a header's value:\n%s", out)
	}
}

func TestSecretFromAFileGivesNoRemark1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		_, res, err := loadText1809(t, s.base+s.file(secretFile1809(t, fakeSecret1809, 0o600)))
		if err != nil {
			t.Fatalf("refused: %v", err)
		}
		// Also covers "oidc.clientSecret is empty" (CFG-0061).
		for _, key := range []string{s.valueKey, s.fileKey} {
			if named := naming1809(res.Warnings, key); len(named) != 0 {
				t.Errorf("a secret in a file is warned about:\n%s", Report(named))
			}
		}
		if advice := advice1809(t, res); len(advice) != 0 {
			t.Errorf("a secret in a file is advised on:\n%s", Report(advice))
		}
	})
}

// Holds today, and must still hold with the advice in place.
func TestEditorProblemsLeaveAdviceOut1809(t *testing.T) {
	eachSecret1809(t, func(t *testing.T, s secretForm1809) {
		for _, p := range ValidateText(s.base + s.value(fakeSecret1809)) {
			if strings.Contains(p.Key+" "+p.Message, s.valueKey) || strings.Contains(p.Message, s.fileKey) {
				t.Errorf("the editor lists a plain secret as a problem: %+v", p)
			}
		}
	})
}
