// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"go.yaml.in/yaml/v4"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// TestDockerComposeConfigIsOptional covers a v0.6.0 audit finding
// (#1267) against deploy/docker-compose.yml: it used to set
// MIKROVIEW_CONFIG unconditionally, which makes config.yaml mandatory
// rather than optional -- internal/config's load() only treats a
// missing config file as harmless when nothing named one at all
// (configPath == ""); an explicitly named path that does not exist
// "fails, as it always has ... that one is a mistake, not a choice."
// So a first run against an empty app folder (docs/install.md,
// docs/configuration.md: "the folder is optional" / "the file is
// optional") crash-looped instead of starting on defaults, contrary to
// what those docs promise. The compose file has to actually behave
// that way, not merely be documented to.
// TestInstallDocComposeConfigIsOptional holds docs/install.md's own
// embedded compose block to the same rule as the file it mirrors. The
// v0.6.0 audit un-pinned MIKROVIEW_CONFIG in deploy/docker-compose.yml
// and guarded it above, but the doc that quotes that compose block went
// on telling operators the opposite -- that config.yaml must exist
// first or the container exits -- so the fix shipped half-done. The
// prose is prose, but the block beside it is checkable, and it is the
// part an operator copies.
func TestInstallDocComposeConfigIsOptional(t *testing.T) {
	data, err := os.ReadFile("docs/install.md")
	if err != nil {
		t.Fatal(err)
	}
	if regexp.MustCompile(`(?m)^\s*-\s*MIKROVIEW_CONFIG=`).Match(data) {
		t.Error("docs/install.md's compose example sets MIKROVIEW_CONFIG unconditionally, which makes config.yaml mandatory and crash-loops a first run against an empty app folder -- leave it commented out, matching deploy/docker-compose.yml")
	}
}

func TestDockerComposeConfigIsOptional(t *testing.T) {
	data, err := os.ReadFile("deploy/docker-compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	if regexp.MustCompile(`(?m)^\s*-\s*MIKROVIEW_CONFIG=`).Match(data) {
		t.Error("deploy/docker-compose.yml sets MIKROVIEW_CONFIG unconditionally, making config.yaml mandatory and crash-looping a first run with an empty app folder -- leave it unset so the app folder's own config.yaml (or its absence) is what decides, the same as internal/config.DefaultConfigPath already does")
	}
}

// The Compose file issue: `environment:` held only comments, so it was
// null, and Compose refuses that ("services.mikroview.environment must be
// a mapping"). These tests need no Docker: they read the YAML itself.

type composeBlock struct {
	src, text string
	line      int
}

// composeDocBlocks returns every fenced yaml block in the docs and README
// that has a top-level services: key, indented exactly as in the document.
func composeDocBlocks(t *testing.T) []composeBlock {
	t.Helper()
	files, err := filepath.Glob("docs/*.md")
	if err != nil {
		t.Fatal(err)
	}
	var out []composeBlock
	for _, f := range append(files, "README.md") {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var cur []string
		start := 0
		for i, l := range strings.Split(string(data), "\n") {
			switch s := strings.TrimSpace(l); {
			case cur == nil && strings.HasPrefix(s, "```yaml"):
				cur, start = []string{}, i+2
			case cur != nil && strings.HasPrefix(s, "```"):
				text := strings.Join(cur, "\n") + "\n"
				if regexp.MustCompile(`(?m)^\s*services:\s*$`).MatchString(text) {
					out = append(out, composeBlock{f, text, start})
				}
				cur = nil
			case cur != nil:
				cur = append(cur, l)
			}
		}
	}
	return out
}

// composeNullKeys parses text and lists the paths of keys with a null value,
// minus the two cases Compose allows: a named volume or network declared
// bare, and NAME: in an environment mapping (pass the value through).
func composeNullKeys(t *testing.T, text string) (nulls []string, services int) {
	t.Helper()
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(text), &doc); err != nil {
		t.Fatalf("does not parse: %v", err)
	}
	if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		t.Fatal("not a mapping at the top level")
	}
	var walk func(n *yaml.Node, path []string)
	walk = func(n *yaml.Node, path []string) {
		if n.Kind != yaml.MappingNode && n.Kind != yaml.SequenceNode {
			return
		}
		step := 1
		if n.Kind == yaml.MappingNode {
			step = 2
		}
		for i := 0; i < len(n.Content); i += step {
			name, v := strconv.Itoa(i), n.Content[i]
			if step == 2 {
				name, v = n.Content[i].Value, n.Content[i+1]
			}
			p := append(append([]string{}, path...), name)
			if v.Tag == "!!null" {
				top := len(path) == 1 && (path[0] == "volumes" || path[0] == "networks")
				env := len(path) > 0 && path[len(path)-1] == "environment"
				if !top && !env {
					nulls = append(nulls, strings.Join(p, "."))
				}
			}
			walk(v, p)
		}
	}
	top := doc.Content[0]
	walk(top, nil)
	for i := 0; i+1 < len(top.Content); i += 2 {
		if top.Content[i].Value == "services" {
			services = len(top.Content[i+1].Content) / 2
		}
	}
	return nulls, services
}

func TestShippedComposeFileHasNoEmptyKey(t *testing.T) {
	data, err := os.ReadFile("deploy/docker-compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	nulls, services := composeNullKeys(t, string(data))
	if services == 0 {
		t.Error("deploy/docker-compose.yml has no service")
	}
	for _, k := range nulls {
		t.Errorf("deploy/docker-compose.yml: %s is empty (null); Compose refuses it -- give it a value or leave the whole key commented out", k)
	}
}

func TestDocsComposeExamplesHaveNoEmptyKey(t *testing.T) {
	blocks := composeDocBlocks(t)
	if len(blocks) == 0 {
		t.Fatal("found no fenced yaml block with a top-level services: in docs/*.md or README.md; the test would check nothing")
	}
	for _, b := range blocks {
		nulls, services := composeNullKeys(t, b.text)
		if services == 0 {
			t.Errorf("%s:%d: Compose example has no service", b.src, b.line)
		}
		for _, k := range nulls {
			t.Errorf("%s:%d: %s is empty (null); Compose refuses it -- give it a value or leave the whole key commented out", b.src, b.line, k)
		}
	}
}

// composeUncomment takes the # off the commented `environment:` line and off
// the commented `- NAME=value` lines below it: only the one numbered only
// (counting from 0), or every one when only is -1. It returns the new text,
// the settings it switched on, and how many settings there are in all.
func composeUncomment(t *testing.T, where, text string, only int) (string, []string, int) {
	t.Helper()
	lines := strings.Split(text, "\n")
	env := regexp.MustCompile(`^(\s*)# ?(environment:)\s*$`)
	item := regexp.MustCompile(`^(\s*)# ?(- ([A-Z][A-Z0-9_]*=.*))$`)
	for i, l := range lines {
		if m := env.FindStringSubmatch(l); m != nil {
			lines[i] = m[1] + m[2]
			var wanted []string
			total := 0
			for j := i + 1; j < len(lines); j++ {
				if m := item.FindStringSubmatch(lines[j]); m != nil {
					if only < 0 || only == total {
						lines[j] = m[1] + m[2]
						wanted = append(wanted, m[3])
					}
					total++
				}
			}
			if total == 0 {
				t.Fatalf("%s: no commented '- NAME=value' line below the environment line", where)
			}
			return strings.Join(lines, "\n"), wanted, total
		}
	}
	t.Fatalf("%s: no commented-out 'environment:' line, so a reader cannot switch settings on by uncommenting", where)
	return "", nil, 0
}

// TestComposeSettingsUncommentCleanly switches on each commented setting by
// itself, then all of them together, in the shipped file and in the guide's
// example. Each must land in the service's environment list and nowhere else:
// a setting indented wrongly, or left under `volumes:`, is read by Compose as
// a volume (#1829).
func TestComposeSettingsUncommentCleanly(t *testing.T) {
	texts := map[string]string{}
	for _, f := range []string{"deploy/docker-compose.yml", "docs/install.md"} {
		data, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		texts[f] = string(data)
		if f == "docs/install.md" {
			for _, b := range composeDocBlocks(t) {
				if b.src == f && strings.Contains(b.text, "environment:") {
					texts[f] = b.text
					break
				}
			}
		}
	}
	for f, text := range texts {
		_, _, total := composeUncomment(t, f, text, -1)
		for only := -1; only < total; only++ {
			name := f + "/all"
			if only >= 0 {
				name = f + "/setting-" + strconv.Itoa(only)
			}
			t.Run(name, func(t *testing.T) {
				changed, want, _ := composeUncomment(t, f, text, only)
				var doc struct {
					Services map[string]struct {
						Environment []string `yaml:"environment"`
						Volumes     []string `yaml:"volumes"`
					} `yaml:"services"`
				}
				if err := yaml.Unmarshal([]byte(changed), &doc); err != nil {
					t.Fatalf("%s no longer parses once %v is uncommented: %v", f, want, err)
				}
				for _, w := range want {
					found := false
					for _, s := range doc.Services {
						for _, e := range s.Environment {
							found = found || e == w
						}
						for _, v := range s.Volumes {
							if v == w {
								t.Errorf("%s: %q was read as a volume, not an environment setting", f, w)
							}
						}
					}
					if !found {
						t.Errorf("%s: after uncommenting, no service's environment list holds %q", f, w)
					}
				}
			})
		}
	}
}
