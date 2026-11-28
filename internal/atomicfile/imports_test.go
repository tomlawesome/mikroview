// SPDX-License-Identifier: AGPL-3.0-only

package atomicfile

import (
	"go/build"
	"strings"
	"testing"
)

// A leaf: every package that writes a file imports this one, and persist
// imports snapshot, so it may not import anything of the module's own.
func TestHasNoInternalImports(t *testing.T) {
	pkg, err := build.ImportDir(".", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(pkg.GoFiles) == 0 {
		t.Fatal("the package has no non-test Go files yet")
	}
	for _, imp := range pkg.Imports {
		if strings.Contains(imp, "mikroview") || strings.Contains(imp, "/internal/") {
			t.Errorf("imports %q; atomicfile must be a leaf", imp)
		}
	}
}
