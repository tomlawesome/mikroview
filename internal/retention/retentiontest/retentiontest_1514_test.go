// SPDX-License-Identifier: AGPL-3.0-only

package retentiontest

import (
	"bytes"
	"testing"

	"github.com/tomlawesome/mikroview/internal/retention"
)

// #1514: TestKey replaces the four private testKey helpers the registries'
// tests each carried. Every caller seals and opens something with it.
func TestTestKeyIsUsable1514(t *testing.T) {
	k := TestKey(t)
	if k == nil {
		t.Fatal("TestKey returned nil")
	}
	if len(k.Material()) < retention.MinKeyBytes {
		t.Errorf("key material is %d bytes, below retention.MinKeyBytes (%d)", len(k.Material()), retention.MinKeyBytes)
	}
	plain := []byte("a document")
	sealed, err := k.SealDocument("doc", plain)
	if err != nil {
		t.Fatalf("SealDocument: %v", err)
	}
	if bytes.Contains(sealed, plain) {
		t.Error("sealed document contains the plaintext")
	}
	got, err := k.OpenDocument("doc", sealed)
	if err != nil {
		t.Fatalf("OpenDocument: %v", err)
	}
	if !bytes.Equal(got, plain) {
		t.Errorf("round trip = %q, want %q", got, plain)
	}
}

// Two calls each give a key that seals and opens its own data (the tests
// that open two stores in one test depend on both being usable).
func TestTestKeyTwoCallsEachWork1514(t *testing.T) {
	a, b := TestKey(t), TestKey(t)
	if a == nil || b == nil {
		t.Fatal("TestKey returned nil")
	}
	for i, k := range []*retention.Key{a, b} {
		plain := []byte{'d', byte('0' + i)}
		sealed, err := k.SealDocument("doc", plain)
		if err != nil {
			t.Fatalf("key %d: SealDocument: %v", i, err)
		}
		got, err := k.OpenDocument("doc", sealed)
		if err != nil || !bytes.Equal(got, plain) {
			t.Errorf("key %d: round trip = %q, %v; want %q", i, got, err, plain)
		}
	}
}
