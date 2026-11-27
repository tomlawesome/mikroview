// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"errors"
	"os"
	"testing"
)

// Pinning tests for #1516 (checkDirUsable shares checkPathUsable's probe
// logic): the destination variant must keep reporting Store "destination".

func TestPin1516_CheckDirUsableUnwritableKeepsDestinationStore(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permission bits")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })

	err := checkDirUsable(dir)
	var su *storeUnusable
	if !errors.As(err, &su) {
		t.Fatalf("want *storeUnusable, got %T: %v", err, err)
	}
	if su.Store != "destination" || su.Path != dir || su.Dir != dir {
		t.Errorf("got Store=%q Path=%q Dir=%q, want destination/%s/%s", su.Store, su.Path, su.Dir, dir, dir)
	}
}

func TestPin1516_CheckDirUsableWritableLeavesNoProbe(t *testing.T) {
	dir := t.TempDir()
	if err := checkDirUsable(dir); err != nil {
		t.Fatalf("writable dir refused: %v", err)
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 0 {
		t.Errorf("probe file left behind: %v", ents)
	}
}

func TestPin1516_CheckDirUsableMissingDirKeepsDestinationStore(t *testing.T) {
	err := checkDirUsable(t.TempDir() + "/absent")
	var su *storeUnusable
	if !errors.As(err, &su) || su.Store != "destination" {
		t.Fatalf("want *storeUnusable with Store destination, got %T: %v", err, err)
	}
}
