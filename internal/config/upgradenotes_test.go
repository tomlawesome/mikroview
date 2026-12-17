// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"flag"
	"fmt"
	"os"
	"strings"
	"testing"
)

// #1587: upgradeNotes is the one source of each new setting's brief.
// docs/configuration.md's "New settings at a glance" table is generated
// from it; this test fails while the two disagree, and with -update-docs
// rewrites the table in place.
//
//	go test ./internal/config/ -run TestUpgradeNotesTableInConfigurationReference -update-docs
var updateDocs = flag.Bool("update-docs", false, "rewrite docs/configuration.md's generated upgrade-notes table instead of comparing against it")

const (
	upgradeNotesDoc   = "../../docs/configuration.md"
	upgradeNotesBegin = "<!-- BEGIN upgrade notes: generated from internal/config/upgradenotes.go -->"
	upgradeNotesEnd   = "<!-- END upgrade notes -->"
)

func renderUpgradeNotesTable() string {
	var b strings.Builder
	b.WriteString(upgradeNotesBegin + "\n")
	group := ""
	for _, n := range upgradeNotes {
		if n.Group != group {
			group = n.Group
			fmt.Fprintf(&b, "\n**%s**\n\n| Setting | What it does | Left out |\n|---|---|---|\n", group)
		}
		name := "`" + n.Key + "`"
		if n.Section != "" {
			name = "[" + name + "](#" + headingAnchor(n.Section) + ")"
		}
		fmt.Fprintf(&b, "| %s | %s | %s |\n", name, n.Description, n.Default)
	}
	b.WriteString("\n" + upgradeNotesEnd)
	return b.String()
}

func TestUpgradeNotesTableInConfigurationReference(t *testing.T) {
	raw, err := os.ReadFile(upgradeNotesDoc)
	if err != nil {
		t.Fatal(err)
	}
	doc := string(raw)
	start := strings.Index(doc, upgradeNotesBegin)
	end := strings.Index(doc, upgradeNotesEnd)
	if start < 0 || end < start {
		t.Fatalf("%s has no %q ... %q markers", upgradeNotesDoc, upgradeNotesBegin, upgradeNotesEnd)
	}
	end += len(upgradeNotesEnd)
	want := renderUpgradeNotesTable()
	if doc[start:end] == want {
		return
	}
	if *updateDocs {
		if err := os.WriteFile(upgradeNotesDoc, []byte(doc[:start]+want+doc[end:]), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Errorf("%s's upgrade-notes table differs from upgradeNotes; edit upgradenotes.go, then rerun with -update-docs.\nwant:\n%s", upgradeNotesDoc, want)
}

// Every note names a real top-level key, once, in a known group, and the
// groups run in the panel's order so the generated table reads the same.
func TestUpgradeNotesAreWellFormed(t *testing.T) {
	valid := map[string]bool{}
	for _, k := range configTopLevelKeys() {
		valid[k] = true
	}
	order := map[string]int{GroupAccess: 0, GroupLookups: 1, GroupDetect: 2, GroupKeeping: 3, GroupFiles: 4}
	seen := map[string]bool{}
	last := 0
	for _, n := range upgradeNotes {
		if !valid[n.Key] {
			t.Errorf("%s: not a top-level config key", n.Key)
		}
		if seen[n.Key] {
			t.Errorf("%s: listed twice", n.Key)
		}
		seen[n.Key] = true
		g, ok := order[n.Group]
		if !ok {
			t.Errorf("%s: unknown group %q", n.Key, n.Group)
		}
		if g < last {
			t.Errorf("%s: group %q out of order", n.Key, n.Group)
		}
		last = g
		if strings.Contains(n.Description+n.Default, "|") {
			t.Errorf("%s: a | would break the generated table", n.Key)
		}
	}
}
