// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const (
	goListTimeout   = 2 * time.Minute
	maxGoListOutput = 64 << 20
)

// cappedBuffer collects up to limit bytes; a write past that fails, which
// makes the child process exit, and sets exceeded.
type cappedBuffer struct {
	bytes.Buffer
	limit    int
	exceeded bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.Len()+len(p) > c.limit {
		c.exceeded = true
		return 0, errors.New("output limit exceeded")
	}
	return c.Buffer.Write(p)
}

// listPkg is the part of `go list -json` output the loader reads.
type listPkg struct {
	ImportPath string
	Dir        string
	Export     string
	GoFiles    []string
	ImportMap  map[string]string
	DepOnly    bool
	Module     *struct {
		Path string
		Main bool
	}
	Error *struct{ Err string }
}

// modPkg is a package of the main module, type-checked from source.
type modPkg struct {
	path   string
	rel    string // import path relative to the module, for "// from" lines
	files  []*ast.File
	types  *types.Package
	info   *types.Info
	isRoot bool // matched by a command-line pattern
}

// load runs `go list -export -deps` in dir, type-checks the main module's
// packages from source and reads every other package from the compiler's
// export data (the method golang.org/x/tools/go/packages uses).
func load(dir string, patterns []string) (*token.FileSet, []*modPkg, error) {
	args := append([]string{"list", "-e", "-export", "-deps",
		"-json=ImportPath,Dir,Export,GoFiles,ImportMap,DepOnly,Module,Error", "--"}, patterns...)
	ctx, cancel := context.WithTimeout(context.Background(), goListTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "go", args...)
	cmd.Dir = dir
	stdout := &cappedBuffer{limit: maxGoListOutput}
	stderr := &cappedBuffer{limit: maxGoListOutput}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	if err := cmd.Run(); err != nil {
		switch {
		case stdout.exceeded || stderr.exceeded:
			return nil, nil, fmt.Errorf("go list: output exceeds %d bytes", maxGoListOutput)
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			return nil, nil, fmt.Errorf("go list: timed out after %v", goListTimeout)
		}
		return nil, nil, fmt.Errorf("go list: %v\n%s", err, strings.TrimSpace(stderr.String()))
	}

	var list []*listPkg
	byPath := map[string]*listPkg{}
	dec := json.NewDecoder(stdout)
	for {
		p := new(listPkg)
		if err := dec.Decode(p); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			return nil, nil, fmt.Errorf("go list output: %v", err)
		}
		if p.Error != nil {
			return nil, nil, fmt.Errorf("package %s: %s", p.ImportPath, strings.TrimSpace(p.Error.Err))
		}
		list = append(list, p)
		byPath[p.ImportPath] = p
	}

	fset := token.NewFileSet()
	gc := importer.ForCompiler(fset, "gc", func(path string) (io.ReadCloser, error) {
		p := byPath[path]
		if p == nil || p.Export == "" {
			return nil, fmt.Errorf("no export data for %s", path)
		}
		return os.Open(p.Export)
	})
	checked := map[string]*types.Package{}

	var mods []*modPkg
	for _, p := range list { // dependency order: imports come first
		if p.Module == nil || !p.Module.Main {
			continue
		}
		mp := &modPkg{path: p.ImportPath, isRoot: !p.DepOnly}
		mp.rel = strings.TrimPrefix(strings.TrimPrefix(p.ImportPath, p.Module.Path), "/")
		if mp.rel == "" {
			mp.rel = p.ImportPath[strings.LastIndex(p.ImportPath, "/")+1:]
		}
		for _, name := range p.GoFiles {
			f, err := parser.ParseFile(fset, filepath.Join(p.Dir, name), nil, parser.ParseComments)
			if err != nil {
				return nil, nil, err
			}
			mp.files = append(mp.files, f)
		}
		mp.info = &types.Info{Defs: map[*ast.Ident]types.Object{}}
		conf := types.Config{Importer: pkgImporter{importMap: p.ImportMap, checked: checked, gc: gc}}
		tp, err := conf.Check(p.ImportPath, fset, mp.files, mp.info)
		if err != nil {
			return nil, nil, fmt.Errorf("type-checking %s: %v", p.ImportPath, err)
		}
		mp.types = tp
		checked[p.ImportPath] = tp
		mods = append(mods, mp)
	}
	return fset, mods, nil
}

type pkgImporter struct {
	importMap map[string]string
	checked   map[string]*types.Package
	gc        types.Importer
}

func (i pkgImporter) Import(path string) (*types.Package, error) {
	if p, ok := i.importMap[path]; ok {
		path = p
	}
	if path == "unsafe" {
		return types.Unsafe, nil
	}
	if p := i.checked[path]; p != nil {
		return p, nil
	}
	return i.gc.Import(path)
}
