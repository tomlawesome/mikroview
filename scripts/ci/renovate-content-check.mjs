// SPDX-License-Identifier: AGPL-3.0-only
//
// What a renovate/ branch may change inside frontend/package.json, and what
// its frontend/package-lock.json may hold (#1619). Run by
// scripts/ci/renovate-branch-guard.sh, before any npm command:
//
//   node scripts/ci/renovate-content-check.mjs \
//     <base-package.json> <tip-package.json> <base-lock> <tip-lock>
//
// Exit 0: acceptable. Exit 1: refused, with a one-line reason on stdout.
// Anything unexpected (an unreadable file, JSON that does not parse) is a
// refusal.
//
// Lockfile linting by allowlist: a dependency may only move to another plain
// version range, and every package must come from the canonical
// registry.npmjs.org address of its own name and version. So npm is never
// handed a source the branch chose. It reads the four files and nothing else,
// and uses only node's standard library.
import { readFileSync, writeSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

// Our own packages: the job's npm settings say where they come from, never the
// branch. The same list as tools/licenses/generate-notices.mjs; a test checks.
const OWN_SCOPES = ["@glass/"];

const DEP_MAPS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const ENTRY_DEP_MAPS = ["dependencies", "optionalDependencies", "peerDependencies"];
const LOCK_FIELDS = new Set(["name", "version", "lockfileVersion", "requires", "packages"]);
const ENTRY_FIELDS = new Set([
  "version", "resolved", "integrity", "license", "dev", "optional", "devOptional", "peer", "engines", "funding",
  "bin", "cpu", "os", "libc", "hasInstallScript", "deprecated", "peerDependenciesMeta", "dependencies",
  "optionalDependencies", "peerDependencies", "workspaces",
]);

// No `:`, `/`, `@`, `#` or `$`, and no leading letter but x: a URL, a git or
// file spec, an alias and a dist-tag all fail.
const RANGE = /^[\^~<>=*xX0-9][0-9A-Za-z.^~<>=|* +-]*$/;
const RANGE_MAX = 100;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const SEG = "[A-Za-z0-9][A-Za-z0-9._~-]*";
const NAME = `(?:@${SEG}/)?${SEG}`;
const KEY = new RegExp(`^node_modules/${NAME}(?:/node_modules/${NAME})*$`);

const refuse = (reason) => {
  throw new Error(reason);
};
const quote = (value) => {
  const s = JSON.stringify(value) ?? "nothing";
  return s.length > 200 ? `${s.slice(0, 200)}...` : s;
};
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
// Names are the branch's, so `constructor` and `__proto__` are asked for as
// own properties only.
const has = (o, name) => Object.hasOwn(o, name);
const get = (o, name) => (has(o, name) ? o[name] : undefined);
const isRange = (v) => typeof v === "string" && v.length <= RANGE_MAX && RANGE.test(v);

function readObject(path, what) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    refuse(`could not read ${what}: ${e.message}`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    refuse(`${what} is not valid JSON: ${e.message}`);
  }
  if (!isObject(value)) refuse(`${what} is not a JSON object`);
  return value;
}

// depMap: a dependency map, with a missing one read as empty.
function depMap(owner, map, what) {
  if (!has(owner, map)) return {};
  if (!isObject(owner[map])) refuse(`${what}: ${map} is not an object`);
  return owner[map];
}

// sameFields: M2 and the second half of L2. Every field but `except` is equal.
function sameFields(base, tip, except, what) {
  for (const name of new Set([...Object.keys(base), ...Object.keys(tip)])) {
    if (except.includes(name)) continue;
    if (has(base, name) !== has(tip, name) || !isDeepStrictEqual(base[name], tip[name])) {
      refuse(`${what}: the field ${quote(name)} may not change`);
    }
  }
}

// M4: the shape of overrides is the base's; only its ranges may move.
function checkOverrides(base, tip, at) {
  if (isObject(base) && isObject(tip)) {
    for (const name of Object.keys(tip)) if (!has(base, name)) refuse(`package.json: ${at}: ${quote(name)} was added`);
    for (const name of Object.keys(base)) {
      if (!has(tip, name)) refuse(`package.json: ${at}: ${quote(name)} was removed`);
      checkOverrides(base[name], tip[name], `${at} > ${quote(name)}`);
    }
    return;
  }
  if (isDeepStrictEqual(base, tip)) return;
  if (typeof base !== "string" || typeof tip !== "string") refuse(`package.json: ${at}: its shape may not change`);
  if (!isRange(tip)) refuse(`package.json: ${at}: ${quote(tip)} is not a plain version range`);
}

function checkManifest(base, tip) {
  sameFields(base, tip, [...DEP_MAPS, "overrides"], "package.json"); // M2
  for (const map of DEP_MAPS) { // M3
    const was = depMap(base, map, "the base package.json");
    const now = depMap(tip, map, "package.json");
    for (const name of Object.keys(now)) if (!has(was, name)) refuse(`package.json: ${map}: ${quote(name)} was added`);
    for (const name of Object.keys(was)) {
      if (!has(now, name)) refuse(`package.json: ${map}: ${quote(name)} was removed`);
      if (now[name] !== was[name] && !isRange(now[name])) {
        refuse(`package.json: ${map}: ${quote(name)}: ${quote(now[name])} is not a plain version range`);
      }
    }
  }
  if (has(base, "overrides") !== has(tip, "overrides")) refuse("package.json: overrides was added or removed");
  checkOverrides(get(base, "overrides"), get(tip, "overrides"), "overrides"); // M4
}

function checkEntry(key, entry) {
  const at = `package-lock.json: ${quote(key)}`;
  if (!KEY.test(key)) refuse(`package-lock.json: the key ${quote(key)} is not a node_modules path`); // L3
  if (!isObject(entry)) refuse(`${at} is not an object`);
  for (const name of Object.keys(entry)) { // L4
    if (!ENTRY_FIELDS.has(name)) refuse(`${at}: the field ${quote(name)} is not allowed`);
  }
  const { version, integrity, resolved } = entry;
  if (typeof version !== "string" || !VERSION.test(version)) refuse(`${at}: version ${quote(version)} is not a plain version`); // L5
  if (typeof integrity !== "string" || !INTEGRITY.test(integrity)) refuse(`${at}: integrity ${quote(integrity)} is not one sha512 hash`);
  const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  if (OWN_SCOPES.some((scope) => name.startsWith(scope))) { // L7
    if (has(entry, "resolved")) refuse(`${at}: resolved is not allowed on a package of our own scope`);
  } else { // L6
    const want = `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;
    if (resolved !== want) refuse(`${at}: resolved ${quote(resolved)} is not this package's registry address`);
  }
  for (const map of ENTRY_DEP_MAPS) { // L8
    for (const [dep, range] of Object.entries(depMap(entry, map, at))) {
      if (!isRange(range)) refuse(`${at}: ${map}: ${quote(dep)}: ${quote(range)} is not a plain version range`);
    }
  }
}

function checkLockfile(base, tip, manifest) {
  for (const name of Object.keys(tip)) { // L1
    if (!LOCK_FIELDS.has(name)) refuse(`package-lock.json: the top-level field ${quote(name)} is not allowed`);
  }
  if (get(tip, "lockfileVersion") !== 3) refuse(`package-lock.json: lockfileVersion is ${quote(get(tip, "lockfileVersion"))}, not 3`);
  const packages = get(tip, "packages");
  if (!isObject(packages)) refuse("package-lock.json: packages is not an object");

  const root = get(packages, ""); // L2
  const rootWas = isObject(get(base, "packages")) ? get(base.packages, "") : undefined;
  if (!isObject(root)) refuse('package-lock.json: there is no root entry, packages[""]');
  if (!isObject(rootWas)) refuse('the base package-lock.json has no root entry, packages[""]');
  for (const map of DEP_MAPS) {
    if (!isDeepStrictEqual(depMap(root, map, 'package-lock.json: packages[""]'), depMap(manifest, map, "package.json"))) {
      refuse(`package-lock.json: packages[""]: ${map} is not what package.json has`);
    }
  }
  sameFields(rootWas, root, DEP_MAPS, 'package-lock.json: packages[""]');

  for (const [key, entry] of Object.entries(packages)) if (key !== "") checkEntry(key, entry);
}

try {
  const [basePackage, tipPackage, baseLock, tipLock] = process.argv.slice(2);
  const manifest = readObject(tipPackage, "package.json");
  checkManifest(readObject(basePackage, "the base package.json"), manifest);
  checkLockfile(readObject(baseLock, "the base package-lock.json"), readObject(tipLock, "package-lock.json"), manifest);
} catch (e) {
  // The reason quotes the branch, and goes to a job log: one line, printable
  // ASCII only.
  const reason = String(e?.message ?? e).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  process.exitCode = 1;
  writeSync(1, `${reason}\n`);
}
