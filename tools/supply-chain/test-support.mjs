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

// YAML reading: text only, no dependency (the lint job's node:26-alpine image
// has no python or YAML library). parseYaml() below reads the small block-YAML
// subset GitHub workflows use (maps, sequences of maps, flow lists, quoted
// and plain scalars, | and > block scalars) by indentation, in the style of
// ciBlocks' block(): `on` stays the plain key "on".
function scalar(v) {
  v = v.trim();
  if (/^["']/.test(v)) return v.replace(/^(["'])(.*?)\1(\s+#.*)?$/, "$2");
  v = v.replace(/\s+#.*$/, "");
  if (v === "{}") return {};
  if (v === "[]") return [];
  if (/^\[.*\]$/.test(v)) return v.slice(1, -1).split(",").map((x) => x.trim()).filter(Boolean).map(scalar);
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}
export function parseYaml(text) {
  const raw = text.split("\n").map((t) => ({ t, ind: t.length - t.trimStart().length }));
  const skippable = (l) => !l.t.trim() || l.t.trim().startsWith("#");
  let i = 0;
  const skip = () => { while (i < raw.length && skippable(raw[i])) i++; };
  function blockScalar(parent, fold) {
    const body = [];
    while (i < raw.length && (!raw[i].t.trim() || raw[i].ind > parent)) body.push(raw[i++].t);
    const ind = Math.min(...body.filter((x) => x.trim()).map((x) => x.length - x.trimStart().length), 1e9);
    return body.map((x) => x.slice(Math.min(ind, x.length))).join(fold ? " " : "\n").trimEnd();
  }
  function parse(indent) {
    skip();
    return raw[i].t.trim().startsWith("- ") ? parseSeq(raw[i].ind) : parseMap(raw[i].ind);
  }
  function parseSeq(indent) {
    const out = [];
    for (skip(); i < raw.length && raw[i].ind === indent && raw[i].t.trim().startsWith("- "); skip()) {
      const rest = raw[i].t.trim().slice(2);
      raw[i] = { t: " ".repeat(indent + 2) + rest, ind: indent + 2 };
      out.push(/^("[^"]*"|'[^']*'|[\w.\-]+):(\s|$)/.test(rest) ? parseMap(indent + 2) : (i++, scalar(rest)));
    }
    return out;
  }
  function parseMap(indent) {
    const out = {};
    for (skip(); i < raw.length && raw[i].ind === indent; skip()) {
      const m = raw[i].t.trim().match(/^("[^"]*"|'[^']*'|[^\s:][^:]*?):(?:\s+(.*))?$/);
      if (!m) throw new Error(`cannot read YAML line: ${raw[i].t}`);
      const key = m[1].replace(/^["']|["']$/g, "");
      const val = (m[2] ?? "").trim();
      i++;
      if (/^[|>][+-]?$/.test(val)) out[key] = blockScalar(indent, val[0] === ">");
      else if (val && !val.startsWith("#")) out[key] = scalar(val);
      else {
        skip();
        const nxt = raw[i];
        out[key] = nxt && (nxt.ind > indent || (nxt.ind === indent && nxt.t.trim().startsWith("- "))) ? parse() : null;
      }
    }
    return out;
  }
  return parse();
}
