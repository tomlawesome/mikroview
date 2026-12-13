// SPDX-License-Identifier: AGPL-3.0-only

// #1633: a secret inside a quoted script body (source=, on-event=, up-script=,
// down-script=) is blanked in a stored copy by the re-clean pass, and by Store
// for a new copy. The value goes, written escaped inside the quotes; the rest
// of the script is unchanged byte for byte. The secret is a placeholder.
package backupvault

import (
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/retention/retentiontest"
)

const (
	scriptOldLineR1633 = `add name=mv-backup policy=read,write,test,sensitive source="/tool fetch url=\"https://x.example/in\" user=mv password=\"example-secret\" mode=https"`
	scriptNewLineR1633 = `add name=mv-backup policy=read,write,test,sensitive source="/tool fetch url=\"https://x.example/in\" user=mv password=\"<removed>\" mode=https"`
	scriptOldTextR1633 = "# 2026/12/01 03:00:00 by RouterOS 7.20.1\n" +
		"/system script\n" + scriptOldLineR1633 + "\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n"
)

func assertScriptCleanedR1633(t *testing.T, what, text string) {
	t.Helper()
	assertCleanR1633(t, what, text)
	if !strings.Contains(text, scriptNewLineR1633+"\n") {
		t.Errorf("%s: script line not cleaned to %q:\n%s", what, scriptNewLineR1633, text)
	}
}

// The re-clean pass at the next start blanks a secret inside a script body in
// an old stored export, on disk and as read back.
func TestRecleanBlanksScriptBodySecretOnDiskReclean1633(t *testing.T) {
	dir, key := t.TempDir(), retentiontest.TestKey(t)
	ids := plantOldR1633(t, dir, key, map[string]string{"alpha": scriptOldTextR1633})
	id := ids["alpha"]

	v := openVaultAt(t, dir, key)

	got, err := v.Open("alpha", id, KindRsc)
	if err != nil {
		t.Fatalf("Open rsc: %v", err)
	}
	assertScriptCleanedR1633(t, "the export read back", string(got))
	assertScriptCleanedR1633(t, "the stored export file", diskPlainR1633(t, v, "alpha", id))
}

// A new export pushed with a secret in a script body is blanked before it is
// stored.
func TestStoreBlanksScriptBodySecretReclean1633(t *testing.T) {
	v := openVault(t, retentiontest.TestKey(t))
	if err := v.Store("alpha", KindRsc, []byte(scriptOldTextR1633), time.Now()); err != nil {
		t.Fatalf("Store: %v", err)
	}
	id := v.Generations("alpha")[0].ID
	assertScriptCleanedR1633(t, "the stored export file", diskPlainR1633(t, v, "alpha", id))
}
