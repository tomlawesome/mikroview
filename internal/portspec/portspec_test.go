// SPDX-License-Identifier: AGPL-3.0-only

package portspec_test

import (
	"go/parser"
	"go/token"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/portspec"
)

// The canonical RouterOS dst-port grammar (#1509): a port, a comma list,
// a lo-hi range, each 0..65535. A malformed part makes the whole spec an
// error; nothing is skipped or guessed.
func TestParse(t *testing.T) {
	r := func(lo, hi int) portspec.Range { return portspec.Range{Lo: lo, Hi: hi} }
	cases := []struct {
		name    string
		in      string
		want    []portspec.Range
		wantErr bool
	}{
		{"single", "80", []portspec.Range{r(80, 80)}, false},
		{"list", "22,80,443", []portspec.Range{r(22, 22), r(80, 80), r(443, 443)}, false},
		{"range", "1000-2000", []portspec.Range{r(1000, 2000)}, false},
		{"mixed list and range", "22,1000-2000", []portspec.Range{r(22, 22), r(1000, 2000)}, false},
		{"range of one", "80-80", []portspec.Range{r(80, 80)}, false},
		{"lo above hi", "2000-1000", nil, true},
		{"zero is in the grammar", "0", []portspec.Range{r(0, 0)}, false},
		{"range from zero", "0-1024", []portspec.Range{r(0, 1024)}, false},
		{"top of the range", "65535", []portspec.Range{r(65535, 65535)}, false},
		{"range to the top", "1-65535", []portspec.Range{r(1, 65535)}, false},
		{"one past the top", "65536", nil, true},
		{"range hi one past the top", "65535-65536", nil, true},
		{"far past the top", "99999", nil, true},
		{"negative", "-5", nil, true},
		{"negative single in a list", "80,-5", nil, true},
		{"open range, no hi", "80-", nil, true},
		{"three-part range", "1-2-3", nil, true},
		{"empty", "", nil, true},
		{"blank", "   ", nil, true},
		{"empty part in the middle", "80,,443", nil, true},
		{"trailing comma", "80,", nil, true},
		{"leading comma", ",80", nil, true},
		{"exponent form", "1e2", nil, true},
		{"hex form", "0x50", nil, true},
		{"plus sign", "+80", nil, true},
		{"plus sign on a range end", "80-+90", nil, true},
		{"negative zero", "-0", nil, true},
		{"decimal point", "22.0", nil, true},
		{"name", "ssh", nil, true},
		{"one bad part poisons the list", "80,ssh,443", nil, true},
		{"space inside a number", "8 0", nil, true},
		// Whitespace: today's suggest.parsePortSpec and ingest.CoversPort
		// both trim around each part and around each end of a range, so
		// that is the grammar (neither is stricter on this point).
		{"spaces around a single", " 80 ", []portspec.Range{r(80, 80)}, false},
		{"spaces around list parts", "80 , 443", []portspec.Range{r(80, 80), r(443, 443)}, false},
		{"spaces around a range's dash", "1000 - 2000", []portspec.Range{r(1000, 2000)}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := portspec.Parse(tc.in)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("Parse(%q) = %v, nil error; want an error", tc.in, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("Parse(%q) error: %v", tc.in, err)
			}
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("Parse(%q) = %v, want %v", tc.in, got, tc.want)
			}
		})
	}
}

func TestValid(t *testing.T) {
	cases := []struct {
		n    int
		want bool
	}{
		{-1, false},
		{0, true},
		{1, true},
		{80, true},
		{65535, true},
		{65536, false},
	}
	for _, tc := range cases {
		if got := portspec.Valid(tc.n); got != tc.want {
			t.Errorf("Valid(%d) = %v, want %v", tc.n, got, tc.want)
		}
	}
}

// portspec is the leaf every other package's port grammar calls, so it
// must not reach back into any of them (#1509: "no internal/ imports").
func TestPortspecImportsNothingInternal(t *testing.T) {
	const internalPrefix = "github.com/tomlawesome/mikroview/internal/"
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("reading package directory: %v", err)
	}
	fset := token.NewFileSet()
	checked := 0
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		checked++
		file, err := parser.ParseFile(fset, entry.Name(), nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parsing %s: %v", entry.Name(), err)
		}
		for _, imp := range file.Imports {
			if got := strings.Trim(imp.Path.Value, `"`); strings.HasPrefix(got, internalPrefix) {
				t.Errorf("%s imports %s; portspec must stay a leaf", entry.Name(), got)
			}
		}
	}
	if checked == 0 {
		t.Fatal("no non-test .go files found in internal/portspec")
	}
}
