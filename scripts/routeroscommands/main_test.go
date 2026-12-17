// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/routeros"
)

// #1451: -step=blocklist is what the CHR exercise pastes into a router.

func TestBlocklistStepsRendersTheWholeCatalogueForAVersion(t *testing.T) {
	steps, err := blocklistSteps(routeros.MinimumVersion, "")
	if err != nil {
		t.Fatalf("blocklistSteps: %v", err)
	}
	if len(steps) < 5 {
		t.Fatalf("only %d steps", len(steps))
	}
	joined := strings.Join(steps, "\n")
	for _, want := range []string{"mikroview blocklist: spamhaus", blocklistPlaceholderAddress} {
		if !strings.Contains(joined, want) {
			t.Errorf("rendered block lacks %q", want)
		}
	}
	// The placeholder token is a stand-in, never a real credential.
	if !strings.Contains(joined, blocklistPlaceholderToken) {
		t.Error("the block does not carry the placeholder token the push needs")
	}
}

func TestBlocklistStepsUndo(t *testing.T) {
	all, err := blocklistSteps("", "all")
	if err != nil || strings.Join(all, "\n") != routeros.BlocklistUndoAll() {
		t.Errorf("undo all = %v, %v; want BlocklistUndoAll's lines", all, err)
	}
	one, err := blocklistSteps("", "spamhaus")
	if err != nil || len(one) < 2 || !strings.Contains(strings.Join(one, "\n"), "spamhaus") {
		t.Errorf("undo spamhaus = %v, %v", one, err)
	}
	if _, err := blocklistSteps("", "no-such-list"); err == nil {
		t.Error("an unknown list key was accepted")
	}
}

func TestBlocklistStepsRefusesAVersionBelowTheFloor(t *testing.T) {
	for _, v := range []string{"", "6.48", "garbage"} {
		if _, err := blocklistSteps(v, ""); err == nil || !strings.Contains(err.Error(), "-version") {
			t.Errorf("version %q: err = %v, want a -version complaint", v, err)
		}
	}
}

// #1643: -step=push is what scripts/live-routeros.sh push pastes into the
// live CHR. These two tests hold the harness to the real block: the
// paste must carry what the filter-rule block sends, and push() must
// render it rather than hold its own copy.

func TestPushBlockCarriesTheFilterRuleFieldsTheLiveTestsDependOn(t *testing.T) {
	out, err := pushBlock("mv.invalid:8443", "mv-placeholder-token", defaultPushKinds, defaultDialect())
	if err != nil {
		t.Fatalf("pushBlock: %v", err)
	}
	if !strings.HasPrefix(out, "{\n") || !strings.HasSuffix(out, "\n}") {
		t.Error("the paste is not wrapped in one { } scope, so its :local names would not survive the paste")
	}
	// Spelled out here, not read from PushBlock, so a field the real
	// block loses fails this rather than vanishing from both sides.
	for _, want := range []string{
		`"id"=($v->".id")`,
		`"dynamic"=[/ip/firewall/filter get ($v->".id") dynamic]`,
		`"inInterfaceList"=($v->"in-interface-list")`,
		`"kind"="filter-rule"`, `"kind"="dhcp-lease"`, `"kind"="arp"`,
		`url="https://mv.invalid:8443/api/ingest/routeros"`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("the live harness's push lacks %s", want)
		}
	}
	if _, err := pushBlock("mv.invalid:8443", "tok", "no-such-kind", defaultDialect()); err == nil {
		t.Error("an unknown kind was accepted")
	}
	if _, err := pushBlock("mv.invalid:8443", "", defaultPushKinds, defaultDialect()); err == nil {
		t.Error("a push with no token was rendered")
	}
}

// #1643: the live harness's push() must get its block from
// routeroscommands, not hold a copy. A substring check on push()'s body
// misses a copy moved into a helper, so this runs push() itself under bash
// with a fake `go` that prints a sentinel, and a `run` that records its
// input. No other helper is defined: one push() starts calling fails with
// command-not-found.
func TestLiveHarnessPushRendersTheBlockInsteadOfCopyingIt(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash is not installed")
	}
	src, err := os.ReadFile("../live-routeros.sh")
	if err != nil {
		t.Fatal(err)
	}
	s := string(src)
	start := strings.Index(s, "\npush() {")
	if start < 0 {
		t.Fatal("live-routeros.sh has no push()")
	}
	end := strings.Index(s[start:], "\n}\n")
	if end < 0 {
		t.Fatal("push() never closes")
	}
	pushFn := s[start : start+end+3]

	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	repo := filepath.Join(dir, "repo")
	for _, d := range []string{bin, repo} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	sentinel := fmt.Sprintf("SENTINEL-PUSH-BLOCK-%d", time.Now().UnixNano())
	fakeGo := "#!/bin/sh\n" +
		"printf '%s' \"$*\" > \"$OUT/go.args\"\n" +
		"printf '%s' \"$MV_INGEST_TOKEN\" > \"$OUT/go.token\"\n" +
		"printf '%s' '" + sentinel + "'\n"
	if err := os.WriteFile(filepath.Join(bin, "go"), []byte(fakeGo), 0o755); err != nil {
		t.Fatal(err)
	}
	script := "run() {\n" +
		"  printf '%s' \"$*\" > \"$OUT/run.args\"\n" +
		"  cat > \"$OUT/run.stdin\"\n" +
		"}\n" + pushFn + "\npush https://mv.invalid:8443/x tok\n"
	cmd := exec.Command(bash, "-c", script)
	cmd.Env = append(os.Environ(), "PATH="+bin+":"+os.Getenv("PATH"), "REPO="+repo, "OUT="+dir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("push() failed: %v\n%s", err, out)
	}
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		return string(b)
	}
	if got := read("run.args"); got != "--stdin" {
		t.Errorf("run got args %q, want --stdin", got)
	}
	if got := read("run.stdin"); got != sentinel {
		t.Errorf("run got stdin %q, want the block routeroscommands printed (%q)", got, sentinel)
	}
	if got := read("go.args"); !strings.Contains(got, "run ./scripts/routeroscommands -step=push -address mv.invalid:8443") {
		t.Errorf("go was called with %q", got)
	}
	if got := read("go.token"); got != "tok" {
		t.Errorf("MV_INGEST_TOKEN reached go as %q, want tok", got)
	}
}
