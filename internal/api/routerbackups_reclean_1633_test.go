// SPDX-License-Identifier: AGPL-3.0-only

// #1633, design note "clean every stored export" point 6: every read of a
// text export -- view, diff, download -- is cleaned before it leaves the
// vault, so no reader is shown a secret from a copy the start-up pass has
// not reached. The old copy is planted after the vault opened, so the pass
// cannot have run on it. Every secret here is a placeholder.
package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/backupvault"
	"github.com/tomlawesome/mikroview/internal/routeros/export"
)

const secretReclean1633 = "example-secret"

const (
	cleanFirstReclean1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n"
	cleanSecondReclean1633 = "# 2026/12/02 03:00:00 by RouterOS 7.20.1\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n" +
		"add address=198.51.100.1/24 interface=ether2\n"
	oldTextReclean1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
		"/ppp secret\n" +
		"add name=vpn-user password=example-secret\n" +
		"/interface wifi\n" +
		"set [ find default-name=wifi1 ] x.password=example-secret\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n"
)

// vaultReclean1633 stores two clean generations for rb5009 in a vault at a
// directory the test holds, and returns the vault, the directory and the
// generation ids, oldest first.
func vaultReclean1633(t *testing.T) (*backupvault.Vault, string, []string) {
	t.Helper()
	dir := t.TempDir()
	v, err := backupvault.Open(dir, testRetentionKey(t), nil)
	if err != nil {
		t.Fatal(err)
	}
	v.SetSpaceProbeForTest(func(string) (int64, int64, error) { return 50 << 30, 100 << 30, nil })
	backup := append([]byte{0x88, 0xac, 0xa1, 0xb1}, []byte("a backup")...)
	now := time.Now()
	for i, text := range []string{cleanFirstReclean1633, cleanSecondReclean1633} {
		at := now.Add(time.Duration(i) * time.Hour)
		if err := v.Store("rb5009", backupvault.KindBackup, backup, at); err != nil {
			t.Fatal(err)
		}
		if err := v.Store("rb5009", backupvault.KindRsc, []byte(text), at); err != nil {
			t.Fatal(err)
		}
	}
	return v, dir, generationIDs(t, v)
}

// plantOldReclean1633 replaces one stored export's file with one sealed
// from text that still holds a secret, as a copy stored under older rules
// would. The vault has no passphrase, so the file is sealed under the
// retention key in the vault's own slot format.
func plantOldReclean1633(t *testing.T, dir, generation string) {
	t.Helper()
	const device = "rb5009"
	sealed, err := testRetentionKey(t).SealDocument("backupvault/v1/"+device+"/"+generation+"/rsc", []byte(oldTextReclean1633))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(device))
	path := filepath.Join(dir, hex.EncodeToString(sum[:16]), generation+".rsc.enc")
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("the stored export is not where the vault keeps it: %v", err)
	}
	if err := os.WriteFile(path, sealed, 0o600); err != nil {
		t.Fatal(err)
	}
}

func getReclean1633(t *testing.T, client *http.Client, url string) string {
	t.Helper()
	resp, err := client.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET %s: status = %d, want 200 (a refusal would hide the secret for the wrong reason)", url, resp.StatusCode)
	}
	return string(body)
}

// K: the text view of an old copy never carries the secret.
func TestRouterBackupTextOfOldCopyIsCleanReclean1633(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	v, dir, ids := vaultReclean1633(t)
	s.Vault = v
	plantOldReclean1633(t, dir, ids[0])
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := setUpAdmin(t, s, ts)

	body := getReclean1633(t, client, ts.URL+"/api/router-backups/rb5009/"+ids[0]+"/text")
	if strings.Contains(body, secretReclean1633) {
		t.Fatalf("the text view returned the secret: %s", body)
	}
	var out routerBackupTextResponse
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.Text, export.RemovedValue) || !out.Redacted {
		t.Errorf("the text view does not show the removal (Redacted %v):\n%s", out.Redacted, out.Text)
	}
}

// K: the diff against an old copy never carries the secret.
func TestRouterBackupDiffOfOldCopyIsCleanReclean1633(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	v, dir, ids := vaultReclean1633(t)
	s.Vault = v
	plantOldReclean1633(t, dir, ids[0])
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := setUpAdmin(t, s, ts)

	body := getReclean1633(t, client, ts.URL+"/api/router-backups/rb5009/diff?from="+ids[0]+"&to="+ids[1])
	if strings.Contains(body, secretReclean1633) {
		t.Fatalf("the diff returned the secret: %s", body)
	}
}

// K: downloading an old copy's export never carries the secret.
func TestRouterBackupDownloadOfOldCopyIsCleanReclean1633(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	v, dir, ids := vaultReclean1633(t)
	s.Vault = v
	plantOldReclean1633(t, dir, ids[0])
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := setUpAdmin(t, s, ts)

	body := getReclean1633(t, client, ts.URL+"/api/router-backups/rb5009/"+ids[0]+"/rsc")
	if strings.Contains(body, secretReclean1633) {
		t.Fatalf("the download returned the secret:\n%s", body)
	}
	if !strings.Contains(body, export.RemovedValue) {
		t.Errorf("the download does not show the removal:\n%s", body)
	}
}

// Guard: the diff of two clean copies is what it is today.
func TestRouterBackupDiffOfCleanCopiesUnchangedReclean1633(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	v, _, ids := vaultReclean1633(t)
	s.Vault = v
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := setUpAdmin(t, s, ts)

	body := getReclean1633(t, client, ts.URL+"/api/router-backups/rb5009/diff?from="+ids[0]+"&to="+ids[1])
	var out routerBackupDiffResponse
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	want := export.Diff(cleanFirstReclean1633, cleanSecondReclean1633)
	if !reflect.DeepEqual(out.Lines, want) || out.Same != (len(want) == 0) {
		t.Errorf("diff = %+v (Same %v), want %+v", out.Lines, out.Same, want)
	}
}
