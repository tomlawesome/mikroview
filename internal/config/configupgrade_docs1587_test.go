// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// #1587: Settings > Upgrade lists each new setting with a one-line plain
// description, its default phrase, a group and a link to its entry in
// docs/configuration.md. The text has ONE source per setting, shared with
// the configuration reference: MissingSetting carries Description,
// Default, Group and Reference, and docs/configuration.md must hold the
// same description text, so the two cannot drift.

var upgradeGroups = []string{
	"Access and sign-in",
	"Lookups and names",
	"Detection",
	"Keeping and recovery",
	"Where files are kept",
}

// githubSlug is GitHub's heading anchor: lower-case, punctuation dropped,
// spaces to hyphens.
func githubSlug(h string) string {
	h = strings.ToLower(strings.TrimSpace(h))
	h = regexp.MustCompile(`[^a-z0-9 _-]`).ReplaceAllString(h, "")
	return strings.ReplaceAll(h, " ", "-")
}

func docsHeadingSlugs(t *testing.T, doc string) map[string]bool {
	t.Helper()
	out := map[string]bool{}
	for _, line := range strings.Split(doc, "\n") {
		if m := regexp.MustCompile(`^#{2,6}\s+(.+)$`).FindStringSubmatch(line); m != nil {
			out[githubSlug(m[1])] = true
		}
	}
	return out
}

func allMissing(t *testing.T) []MissingSetting {
	t.Helper()
	missing, err := MissingSettings(loadExampleYAML(t), []byte("devices: []\n"))
	if err != nil {
		t.Fatalf("MissingSettings: %v", err)
	}
	return missing
}

func TestMissingSettingsCarryDescriptionDefaultAndGroup(t *testing.T) {
	valid := map[string]bool{}
	for _, g := range upgradeGroups {
		valid[g] = true
	}
	for _, m := range allMissing(t) {
		if strings.TrimSpace(m.Description) == "" || strings.Contains(m.Description, "\n") || len(m.Description) > 100 {
			t.Errorf("%s: Description must be one non-empty line of at most 100 chars, got %q", m.Key, m.Description)
		}
		if strings.TrimSpace(m.Default) == "" || strings.Contains(m.Default, "\n") {
			t.Errorf("%s: Default must be a one-line phrase, got %q", m.Key, m.Default)
		}
		if !valid[m.Group] {
			t.Errorf("%s: Group = %q, want one of %v", m.Key, m.Group, upgradeGroups)
		}
	}
}

// The ten settings that only move a file are named by the source, not
// worked out from key or default (design ruling for the build).
func TestMissingSettingsFileGroupIsTheTenFileSettings(t *testing.T) {
	want := map[string]bool{"deviceMac": true, "deviceRegistry": true, "droplist": true, "prefs": true,
		"entities": true, "coverage": true, "hosts": true, "seen": true, "audit": true, "setup": true}
	inFileGroup := map[string]bool{}
	for _, m := range allMissing(t) {
		if (m.Group == "Where files are kept") != want[m.Key] {
			t.Errorf("%s: Group = %q; file group must hold exactly the ten file settings", m.Key, m.Group)
		}
		if m.Group == "Where files are kept" {
			inFileGroup[m.Key] = true
		}
	}
	// A setting that vanished from the result would pass the loop above;
	// every one of the ten must be seen, and in that group.
	if len(inFileGroup) != len(want) {
		t.Errorf("file group holds %d settings %v, want exactly the %d in want", len(inFileGroup), inFileGroup, len(want))
	}
	for k := range want {
		if !inFileGroup[k] {
			t.Errorf("%s: not found in the %q group of the missing settings", k, "Where files are kept")
		}
	}
}

// One source: the description text the panel shows is the text the
// configuration reference holds, and a Reference is a real heading anchor
// there. deviceRegistry has no entry of its own, so no link.
func TestMissingSettingsDescriptionsAreInTheConfigurationReference(t *testing.T) {
	raw, err := os.ReadFile("../../docs/configuration.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := string(raw)
	slugs := docsHeadingSlugs(t, doc)
	for _, m := range allMissing(t) {
		if !strings.Contains(doc, m.Description) {
			t.Errorf("%s: docs/configuration.md does not contain the description %q verbatim", m.Key, m.Description)
		}
		if m.Key == "deviceRegistry" {
			if m.Reference != "" {
				t.Errorf("deviceRegistry has no entry of its own; Reference = %q, want empty", m.Reference)
			}
			continue
		}
		if !slugs[m.Reference] {
			t.Errorf("%s: Reference %q is not a heading anchor in docs/configuration.md", m.Key, m.Reference)
		}
	}
}

// Name is the key itself, except the one row that joins two keys. A key
// picked up from a commented prose line (e.g. "# engine: ...") would
// show as a wrong or extra name.
func TestMissingSettingsNameIsTheKeyExceptTheJoinedRow(t *testing.T) {
	for _, m := range allMissing(t) {
		if m.Key == "ruleNames" {
			if m.Name != "ruleNames · hostNames" {
				t.Errorf("ruleNames: Name = %q, want %q", m.Name, "ruleNames · hostNames")
			}
			continue
		}
		if m.Name != m.Key {
			t.Errorf("%s: Name = %q, want the key itself", m.Key, m.Name)
		}
	}
}
