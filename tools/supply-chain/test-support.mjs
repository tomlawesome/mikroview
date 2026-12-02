// Shared setup for the node:test files under tools/ (#1526): temp dirs that
// are removed when the importing test file ends, the repository root and a
// reader for it, and the .gitlab-ci.yml block/job/section slicers that the
// CI-text tests share. Test-only: nothing outside *.test.mjs imports this.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import assert from "node:assert/strict";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const read = (p) => readFileSync(join(root, p), "utf8");

// A fresh temp directory, removed when the test file's run ends. Each test
// file runs in its own process, so the after() hook registered here belongs
// to the file that imported this module.
const scratchDirs = [];
after(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
export function scratchDir(prefix = "mikroview-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
}

// block/job/section over one CI file's text.
//   block(name, comments=false): text of a top-level key, from `name:` to the
//     next top-level key; comment lines are dropped unless comments is true.
//   job(name, comments=false): block(), failing the test if the key is absent.
//   section(text, key): the lines of a job's second-level key.
export function ciBlocks(ci) {
  function block(name, comments = false) {
    const lines = ci.split("\n");
    const start = lines.findIndex((l) => l.startsWith(`${name}:`));
    if (start < 0) return null;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^[^\s#-][^\n]*:/.test(lines[i])) { end = i; break; }
    }
    const body = lines.slice(start, end);
    return (comments ? body : body.filter((l) => !/^\s*#/.test(l))).join("\n");
  }
  function job(name, comments = false) {
    const b = block(name, comments);
    assert.ok(b, `no job ${name} in .gitlab-ci.yml`);
    return b;
  }
  function section(text, key) {
    const lines = text.split("\n");
    const at = lines.findIndex((l) => new RegExp(`^ {2}${key}:`).test(l));
    if (at < 0) return "";
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i++) {
      if (/^ {2}\S/.test(lines[i])) { end = i; break; }
    }
    return lines.slice(at, end).join("\n");
  }
  return { block, job, section };
}
