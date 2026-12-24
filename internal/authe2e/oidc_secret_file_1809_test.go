// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// #1809: the running program signs in at the provider with the client secret
// it read from oidc.clientSecretFile, and never logs it.
func TestSSOSignInWithTheClientSecretFromAFile1809(t *testing.T) {
	t.Parallel()
	for _, form := range []string{"value", "file"} {
		t.Run(form, func(t *testing.T) {
			t.Parallel()
			idp := newFakeIdP(t)
			o := idp.opts(Opts{})
			want := "test-secret"
			if form == "file" {
				want = "example-client-secret"
				path := filepath.Join(t.TempDir(), "client-secret")
				must(t, os.WriteFile(path, []byte(want+"\n"), 0o600))
				o.Extra = strings.Replace(o.Extra, `clientSecret: "test-secret"`, `clientSecretFile: "`+path+`"`, 1)
			}
			a := mustStart(t, o)
			bootstrapOn(t, a)
			idp.who("subject-person", "person")
			wantRedirect(t, "SSO sign-in", idp.signIn(t, a.client()), "/")
			idp.mu.Lock()
			got := idp.secret
			idp.mu.Unlock()
			if got != want {
				t.Errorf("the provider was given client secret %q, want %q", got, want)
			}
			if strings.Contains(a.log(), want) {
				t.Errorf("the log shows the client secret:\n%s", a.log())
			}
		})
	}
}
