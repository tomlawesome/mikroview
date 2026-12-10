// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"bytes"
	"encoding/json"
	"testing"

	"github.com/tomlawesome/mikroview/internal/config"
)

// #1530, design step 5: a handler that built its response as a
// map[string]any now builds a named struct, so the front end's type can
// be generated from it. These tests hold the wire to what the map sent:
// the same keys, the same values, byte for byte.

// sameJSON fails unless the old map and the new struct marshal alike.
func sameJSON(t *testing.T, name string, old map[string]any, now any) {
	t.Helper()
	a, err := json.Marshal(old)
	if err != nil {
		t.Fatalf("%s: marshalling the map: %v", name, err)
	}
	b, err := json.Marshal(now)
	if err != nil {
		t.Fatalf("%s: marshalling the struct: %v", name, err)
	}
	if !bytes.Equal(a, b) {
		t.Errorf("%s: wire changed\n map:    %s\n struct: %s", name, a, b)
	}
}

func TestConfigValidateResponseWireUnchanged(t *testing.T) {
	for name, problems := range map[string][]config.TextProblem{
		"none (nil)": nil,
		"empty":      {},
		"two": {
			{Line: 6, Key: "listen.htp", Severity: config.TextFatal, Message: "listen.htp is not a setting MikroView knows"},
			{Severity: config.TextWarning, Message: "a warning about the whole file"},
		},
	} {
		sameJSON(t, name, map[string]any{"problems": problems}, configValidateResponse{Problems: problems})
	}
}
