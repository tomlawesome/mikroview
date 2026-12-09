// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"os"
	"strings"
	"testing"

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

func TestLiveHarnessPushRendersTheBlockInsteadOfCopyingIt(t *testing.T) {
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
	body := s[start : start+end]
	if !strings.Contains(body, "routeroscommands -step=push") {
		t.Error("push() does not render its block with routeroscommands -step=push")
	}
	for _, copied := range []string{"print as-value", ":serialize", "/tool fetch"} {
		if strings.Contains(body, copied) {
			t.Errorf("push() holds its own copy of the push block (%q)", copied)
		}
	}
}
