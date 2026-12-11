// SPDX-License-Identifier: AGPL-3.0-only

// Command apitypes generates frontend/src/lib/api.gen.ts, the TypeScript
// declarations of the JSON API, from the Go types marked with
// //apitype: directives (#1530). Standard library only: it loads the module
// with `go list -export` and type-checks it with go/types.
//
// Usage:
//
//	go run ./scripts/apitypes [-check] [-o file] [packages]
//
// Packages default to ./... . Exit 0 on success, 1 when -check finds the
// file stale, 2 on a generator error (nothing is written).
package main

import (
	"bytes"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const defaultOut = "frontend/src/lib/api.gen.ts"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("apitypes", flag.ContinueOnError)
	fs.SetOutput(stderr)
	check := fs.Bool("check", false, "compare the generated output with the file instead of writing it; exit 1 if they differ")
	outFile := fs.String("o", defaultOut, "output file")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	patterns := fs.Args()
	if len(patterns) == 0 {
		patterns = []string{"./..."}
	}

	out, err := generate(".", patterns...)
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "apitypes: %v\n", err)
		return 2
	}

	have, readErr := os.ReadFile(*outFile)
	if *check {
		if readErr == nil && bytes.Equal(have, out) {
			return 0
		}
		if readErr != nil {
			_, _ = fmt.Fprintf(stderr, "%s: cannot read it (%v); it should hold the generated API types.\n", *outFile, readErr)
		} else {
			_, _ = fmt.Fprintf(stderr, "%s is stale: it differs from what the Go API types generate.\n", *outFile)
			_, _ = fmt.Fprint(stderr, firstDifference(have, out))
		}
		_, _ = fmt.Fprintf(stderr, "To update it, run: %s\n", regenerateCommand(*outFile, fs.Args()))
		return 1
	}

	if readErr == nil && bytes.Equal(have, out) {
		return 0
	}
	if err := writeAtomic(*outFile, out); err != nil {
		_, _ = fmt.Fprintf(stderr, "apitypes: %v\n", err)
		return 2
	}
	_, _ = fmt.Fprintf(stdout, "wrote %s\n", *outFile)
	return 0
}

func regenerateCommand(outFile string, patterns []string) string {
	cmd := "go run ./scripts/apitypes"
	if outFile != defaultOut {
		cmd += " -o " + shellQuote(outFile)
	}
	if len(patterns) > 0 {
		for _, p := range patterns {
			cmd += " " + shellQuote(p)
		}
	}
	return cmd
}

// shellQuote leaves plain words alone and single-quotes anything else.
func shellQuote(s string) string {
	if s != "" && strings.Trim(s, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-") == "" {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// firstDifference shows the first line where the file and the generated
// output disagree, with a little context.
func firstDifference(have, want []byte) string {
	h := strings.Split(string(have), "\n")
	w := strings.Split(string(want), "\n")
	i := 0
	for i < len(h) && i < len(w) && h[i] == w[i] {
		i++
	}
	var b strings.Builder
	fmt.Fprintf(&b, "first difference at line %d:\n", i+1)
	for j := i; j < i+5; j++ {
		if j < len(h) {
			fmt.Fprintf(&b, "  file:      %s\n", h[j])
		}
		if j < len(w) {
			fmt.Fprintf(&b, "  generated: %s\n", w[j])
		}
	}
	return b.String()
}

func writeAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".apitypes-*")
	if err != nil {
		return err
	}
	// After a successful rename the temp name is gone, so this fails
	// harmlessly; on an error path it cleans up.
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
