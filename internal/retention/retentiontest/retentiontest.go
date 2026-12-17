// SPDX-License-Identifier: AGPL-3.0-only

// Package retentiontest holds the test key the sealed stores' tests share
// (#1514), in a non-test package because Go cannot share a _test.go
// helper across packages.
package retentiontest

import (
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/retention"
)

// TestKey returns a fixed, usable retention key. Every call returns a key
// over the same material, so data sealed under one call opens under
// another (a test reopening a store relies on that).
func TestKey(t testing.TB) *retention.Key {
	t.Helper()
	k, err := retention.NewKeyFromMaterial([]byte(strings.Repeat("k", retention.MinKeyBytes)))
	if err != nil {
		t.Fatalf("retentiontest.TestKey: %v", err)
	}
	return k
}
