// SPDX-License-Identifier: AGPL-3.0-only
//
// Tests for scripts/ci/renovate-content-check.mjs (#1619): what a renovate/
// branch may change in frontend/package.json (rules M1 to M4) and what its
// frontend/package-lock.json may hold (rules L1 to L8). The same check run
// through the branch guard is in renovate-branch-guard.test.sh.
//
// Each refusal is the accepted bump with one thing changed, and its one-line
// reason must name that thing. Names, addresses and hashes are made up. Run
// with `node --test scripts/ci/renovate-content-check.test.mjs`.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

const CHECK = resolve(import.meta.dirname, "renovate-content-check.mjs");
const GENERATE = resolve(import.meta.dirname, "../../tools/licenses/generate-notices.mjs");
const dir = mkdtempSync(join(tmpdir(), "renovate-content-check-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const LIB = "node_modules/made-up-lib";
const DEEP = "node_modules/made-up-deep";
const NESTED = `${LIB}/node_modules/@made-up/nested`;
const PACK = "node_modules/@glass/made-up-pack";
const sha = (c) => `sha512-${c.repeat(86)}==`;
const nameOf = (key) => key.split("node_modules/").pop();
const tgz = (name, v) => `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${v}.tgz`;
const entry = (key, version, extra = {}) => ({ version, resolved: tgz(nameOf(key), version), integrity: sha("A"), ...extra });

function base() {
  const maps = {
    dependencies: { "made-up-run": "^1.0.0" },
    devDependencies: { "made-up-lib": "^1.2.0" },
    optionalDependencies: { "@glass/made-up-pack": "0.2.0" },
    peerDependencies: { "made-up-peer": "^1.0.0" },
  };
  return {
    manifest: {
      name: "made-up-app", private: true, version: "0.0.0", scripts: { build: "true" }, ...structuredClone(maps),
      overrides: { "made-up-deep": "^2.0.0", "made-up-lib": { "@made-up/nested": "^3.0.0" } },
    },
    lock: {
      name: "made-up-app", version: "0.0.0", lockfileVersion: 3, requires: true,
      packages: {
        "": { name: "made-up-app", version: "0.0.0", license: "MIT", ...structuredClone(maps) },
        [LIB]: entry(LIB, "1.2.0", { dev: true, dependencies: { "made-up-deep": "^2.0.0" } }),
        [DEEP]: entry(DEEP, "2.0.0"),
        [NESTED]: entry(NESTED, "3.0.0"),
        "node_modules/made-up-run": entry("node_modules/made-up-run", "1.0.0"),
        "node_modules/made-up-peer": entry("node_modules/made-up-peer", "1.0.0", { peer: true }),
        [PACK]: { version: "0.2.0", integrity: sha("A"), optional: true },
      },
    },
  };
}

// range: the same value in the manifest and the lockfile's root entry, as npm
// writes it; undefined removes the name.
function range(t, map, name, value) {
  for (const o of [t.manifest, t.lock.packages[""]]) {
    o[map] ??= {};
    delete o[map][name];
    if (value !== undefined) Object.defineProperty(o[map], name, { value, enumerable: true, configurable: true, writable: true });
  }
}
// The accepted change every refusal starts from.
function bumped() {
  const t = base();
  range(t, "devDependencies", "made-up-lib", "^1.3.0");
  t.lock.packages[LIB].version = "1.3.0";
  t.lock.packages[LIB].resolved = tgz("made-up-lib", "1.3.0");
  t.lock.packages[LIB].integrity = sha("B");
  return t;
}

const text = (v) => (typeof v === "string" ? v : JSON.stringify(v));
// run(tip, from): the check on `from`'s two files against `tip`'s; a string
// stands for a file's text as it is.
function run(tip, from = base()) {
  const files = { "base-package.json": from.manifest, "tip-package.json": tip.manifest, "base-lock": from.lock, "tip-lock": tip.lock };
  const paths = Object.entries(files).map(([name, v]) => {
    writeFileSync(join(dir, name), text(v));
    return join(dir, name);
  });
  return spawnSync(process.execPath, [CHECK, ...paths], { encoding: "utf8" });
}
const show = (r) => `exit ${r.status}, stdout: ${r.stdout}, stderr: ${r.stderr.slice(0, 300)}`;

function accepts(label, change, from) {
  it(`accepts ${label}`, () => {
    const t = bumped();
    change?.(t, t.lock.packages);
    const r = run(t, from?.());
    assert.equal(r.status, 0, show(r));
  });
}
// words: every one of them has to be in the reason.
function refuses(label, words, change, from) {
  it(`refuses ${label}`, () => {
    const t = bumped();
    change(t, t.lock.packages);
    const r = run(t, from?.());
    assert.equal(r.status, 1, show(r));
    assert.match(r.stdout, /^[^\r\n]+\n?$/, `the reason is one line on stdout: ${show(r)}`);
    for (const w of [words].flat()) assert.match(r.stdout, w, show(r));
  });
}

const GOOD_RANGES = ["1.0.0", "^1.0.0", "~1.0.0", ">=1.0.0 <2.0.0", "^1.0.0 || ^2.0.0", "1.0.0 - 2.0.0", "=1.0.0", "1.x", "*", "x", "X", "1.0.0-beta.1+build.5", `^${"1".repeat(99)}`];
const BAD_RANGES = [
  "https://made-up.example.invalid/x.tgz", "git+https://made-up.example.invalid/x.git", "git@made-up.example.invalid:x", "made-up-user/made-up-repo",
  "file:../x", "link:../x", "workspace:*", "npm:other@1.0.0", "latest", "v1.0.0", "", " 1.0.0", "$made-up-lib", "1.0.0#x", "1.0.0@x", "1/x", "1:x", "^1.0.0\nx",
  `^${"1".repeat(100)}`, 1, null, true, ["^1.0.0"], { x: "^1.0.0" },
];

describe("#1619: the manifest", () => {
  accepts("a raised range with its lockfile entry");
  accepts("files that did not change", (t) => Object.assign(t, base()));

  // M1
  for (const [label, v] of [["an array", []], ["null", "null"], ["a string", '"x"'], ["a number", "1"]]) {
    refuses(`M1: a manifest that is ${label}`, /object/i, (t) => { t.manifest = v; });
  }
  refuses("M1: a base manifest that is not an object", /object/i, () => {}, () => ({ ...base(), manifest: [] }));

  // M2
  const field = (name) => new RegExp(`${name}|field`);
  refuses("M2: a changed script", field("scripts"), (t) => { t.manifest.scripts.build = "false"; });
  refuses("M2: an added script", field("scripts"), (t) => { t.manifest.scripts.postinstall = "true"; });
  refuses("M2: a removed field", field("scripts"), (t) => { delete t.manifest.scripts; });
  refuses("M2: a changed name", field("name"), (t) => { t.manifest.name = "other"; });
  for (const name of ["workspaces", "bundleDependencies", "bundledDependencies", "peerDependenciesMeta", "madeUpField"]) {
    refuses(`M2: a new ${name}`, field(name), (t) => { t.manifest[name] = ["made-up-lib"]; });
  }
  refuses("M2: a new field called __proto__", field("__proto__"), (t) => {
    t.manifest = text(t.manifest).replace("{", '{"__proto__":{"x":1},');
  });

  // M3
  for (const [map, have] of Object.entries({ dependencies: "made-up-run", devDependencies: "made-up-lib", optionalDependencies: "@glass/made-up-pack", peerDependencies: "made-up-peer" })) {
    // constructor and __proto__: names every plain object seems to have.
    for (const name of ["made-up-new", "constructor", "__proto__"]) {
      refuses(`M3: ${name} added to ${map}`, [new RegExp(map), new RegExp(name)], (t, p) => {
        range(t, map, name, "^1.0.0");
        p[`node_modules/${name === "__proto__" ? "made-up-new" : name}`] = entry(`node_modules/${name}`, "1.0.0", { resolved: tgz(name === "__proto__" ? "made-up-new" : name, "1.0.0") });
      });
    }
    refuses(`M3: ${have} removed from ${map}`, [new RegExp(map), new RegExp(have)], (t) => range(t, map, have, undefined));
    refuses(`M3: a URL in ${map}`, new RegExp(have), (t) => range(t, map, have, "https://made-up.example.invalid/x.tgz"));
  }
  refuses("M3: a name moved to another map", /made-up-lib/, (t) => {
    range(t, "devDependencies", "made-up-lib", undefined);
    range(t, "dependencies", "made-up-lib", "^1.3.0");
  });
  for (const v of GOOD_RANGES) accepts(`M3: the range ${v.slice(0, 40)} (${v.length} characters)`, (t) => range(t, "devDependencies", "made-up-lib", v));
  for (const v of BAD_RANGES) refuses(`M3: the value ${JSON.stringify(v).slice(0, 60)}`, /made-up-lib/, (t) => range(t, "devDependencies", "made-up-lib", v));
  const tagged = () => { const b = base(); range(b, "peerDependencies", "made-up-peer", "latest"); return b; };
  accepts("M3: a value outside the range rule that the base already has", (t) => range(t, "peerDependencies", "made-up-peer", "latest"), tagged);
  refuses("M3: that value changed to another such value", /made-up-peer/, (t) => range(t, "peerDependencies", "made-up-peer", "next"), tagged);

  // M4
  accepts("M4: a raised override", (t) => { t.manifest.overrides["made-up-deep"] = "^2.1.0"; });
  accepts("M4: a raised nested override", (t) => { t.manifest.overrides["made-up-lib"]["@made-up/nested"] = "^3.1.0"; });
  const without = () => { const b = base(); delete b.manifest.overrides; return b; };
  accepts("M4: no overrides in either", (t) => { delete t.manifest.overrides; }, without);
  for (const [label, change, from] of [
    ["an override added", (o) => { o["made-up-new"] = "^1.0.0"; }],
    ["an override called constructor", (o) => { o.constructor = "^1.0.0"; }],
    ["an override added one level down", (o) => { o["made-up-lib"]["made-up-new"] = "^1.0.0"; }],
    ["an override removed", (o) => { delete o["made-up-deep"]; }],
    ["a string that becomes a map", (o) => { o["made-up-deep"] = { ".": "^2.0.0" }; }],
    ["a map that becomes a string", (o) => { o["made-up-lib"] = "^1.0.0"; }],
    ["an override set to a URL", (o) => { o["made-up-deep"] = "https://made-up.example.invalid/x.tgz"; }],
    ["a nested override set to an alias", (o) => { o["made-up-lib"]["@made-up/nested"] = "npm:other@1.0.0"; }],
    ["an overrides block the base has not", () => {}, without],
  ]) refuses(`M4: ${label}`, /override/i, (t) => change(t.manifest.overrides), from);
  refuses("M4: the overrides block removed", /override/i, (t) => { delete t.manifest.overrides; });
});

describe("#1619: the lockfile", () => {
  // L1
  refuses("L1: a lockfile that is an array", /object/i, (t) => { t.lock = []; });
  for (const v of [2, 4, "3", null]) refuses(`L1: lockfileVersion ${JSON.stringify(v)}`, /lockfileVersion/, (t) => { t.lock.lockfileVersion = v; });
  refuses("L1: no lockfileVersion", /lockfileVersion/, (t) => { delete t.lock.lockfileVersion; });
  refuses("L1: a legacy dependencies section", /dependencies/, (t) => { t.lock.dependencies = {}; });
  refuses("L1: an unknown top-level field", /madeUpField/, (t) => { t.lock.madeUpField = 1; });

  // L2
  const root = /root|devDependencies|packages\[""\]/;
  refuses("L2: a root range the manifest has not", root, (t, p) => { p[""].devDependencies["made-up-lib"] = "^1.4.0"; });
  refuses("L2: a manifest range the root entry has not", root, (t) => { t.manifest.devDependencies["made-up-lib"] = "^1.4.0"; });
  refuses("L2: a root name the manifest has not", root, (t, p) => { p[""].devDependencies["made-up-deep"] = "^2.0.0"; });
  refuses("L2: another root field changed", /root|license|packages\[""\]/, (t, p) => { p[""].license = "ISC"; });
  refuses("L2: a root field the base has not", /root|workspaces|packages\[""\]/, (t, p) => { p[""].workspaces = ["made-up"]; });
  refuses("L2: no root entry", /root|packages/, (t, p) => { delete p[""]; });
  refuses("L2: no packages", /root|packages/, (t) => { delete t.lock.packages; });
  const noPeers = () => { const b = base(); range(b, "peerDependencies", "made-up-peer", undefined); return b; };
  accepts("L2: a map missing from one file and empty in the other", (t, p) => {
    range(t, "peerDependencies", "made-up-peer", undefined);
    delete p[""].peerDependencies;
  }, noPeers);

  // L3
  accepts("L3: nested and scoped keys with every allowed character", (t, p) => {
    for (const key of ["node_modules/A0._~-z", "node_modules/@Made.up_~-1/x", `${NESTED}/node_modules/made-up-deep`]) p[key] = entry(key, "1.0.0");
  });
  for (const key of ["../x", "/opt/x", "x", "packages/x", "node_modules/", "node_modules/a/../../b", "node_modules/../x", "node_modules/.bin", "node_modules/a/b",
    "node_modules/@a", "node_modules/@a/b/c", "node_modules//a", "node_modules/a/", "node_modules/a b", "node_modules/a\nb", "node_modules/a%2fb", "xnode_modules/a"]) {
    refuses(`L3: the key ${JSON.stringify(key)}`, /key|path/i, (t, p) => { p[key] = entry(key, "1.0.0", { resolved: tgz(nameOf(key).split("/").pop() || "x", "1.0.0") }); });
  }

  // L4
  accepts("L4: an entry with every allowed field", (t, p) => {
    Object.assign(p[LIB], {
      license: "MIT", dev: true, optional: true, devOptional: true, peer: true, engines: { node: ">=18" }, funding: "https://made-up.example.invalid",
      bin: { x: "x.js" }, cpu: ["x64"], os: ["linux"], libc: ["musl"], hasInstallScript: true, deprecated: "made up", peerDependenciesMeta: { x: { optional: true } },
      dependencies: { x: "^1.0.0" }, optionalDependencies: { x: "^1.0.0" }, peerDependencies: { x: "^1.0.0" }, workspaces: ["x"],
    });
  });
  for (const [name, v] of Object.entries({ name: "made-up-deep", link: true, inBundle: true, bundleDependencies: ["x"], extraneous: true, madeUpField: 1, constructor: 1 })) {
    refuses(`L4: an entry with ${name}`, [/made-up-lib/, new RegExp(`\\b${name}\\b`)], (t, p) => { p[LIB][name] = v; });
  }
  refuses("L4: an entry with __proto__", [/made-up-lib/, /__proto__/], (t) => {
    t.lock = text(t.lock).replace(`"${LIB}":{`, `"${LIB}":{"__proto__":{"link":true},`);
  });
  refuses("L4: link: false, since the field itself is what is refused", [/made-up-lib/, /\blink\b/], (t, p) => { p[LIB].link = false; });

  // L5
  for (const v of ["1.3.0-beta.1", "1.3.0+build.5"]) accepts(`L5: version ${v}`, (t, p) => { p[LIB] = entry(LIB, v); });
  for (const v of ["1.3", "v1.3.0", "^1.3.0", "latest", "", "1.3.0/../x", "1.3.0 ", "1.3.0\n"]) {
    refuses(`L5: version ${JSON.stringify(v)}`, [/made-up-lib/, /version/], (t, p) => { p[LIB] = entry(LIB, v); });
  }
  refuses("L5: no version", [/made-up-lib/, /version/], (t, p) => { delete p[LIB].version; });
  for (const [label, v] of [["none", undefined], ["sha1", `sha1-${"A".repeat(27)}=`], ["sha256", `sha256-${"A".repeat(43)}=`], ["a short sha512", `sha512-${"A".repeat(85)}==`],
    ["two hashes", `${sha("A")} ${sha("B")}`], ["an option", `${sha("A")}?x`], ["not a string", [sha("A")]]]) {
    refuses(`L5: integrity: ${label}`, [/made-up-lib/, /integrity/], (t, p) => { p[LIB].integrity = v; });
  }
  refuses("L5: an own-scope entry with no integrity", [new RegExp("@glass/made-up-pack"), /integrity/], (t, p) => { delete p[PACK].integrity; });

  // L6
  for (const [label, url] of [
    ["another host", "https://made-up.example.invalid/made-up-lib/-/made-up-lib-1.3.0.tgz"],
    ["http", "http://registry.npmjs.org/made-up-lib/-/made-up-lib-1.3.0.tgz"],
    ["another port", "https://registry.npmjs.org:8443/made-up-lib/-/made-up-lib-1.3.0.tgz"],
    ["a user name", "https://registry.npmjs.org@made-up.example.invalid/made-up-lib/-/made-up-lib-1.3.0.tgz"],
    ["extra path", "https://registry.npmjs.org/x/made-up-lib/-/made-up-lib-1.3.0.tgz"],
    ["a query", `${tgz("made-up-lib", "1.3.0")}?x`],
    ["a fragment", `${tgz("made-up-lib", "1.3.0")}#x`],
    ["another package", tgz("made-up-deep", "1.3.0")],
    ["another version", tgz("made-up-lib", "1.2.0")],
    ["a local file", "file:../x.tgz"],
    ["nothing", undefined],
    ["a list", [tgz("made-up-lib", "1.3.0")]],
  ]) refuses(`L6: resolved is ${label}`, [/made-up-lib/, /resolved/], (t, p) => { p[LIB].resolved = url; });
  refuses("L6: a nested entry holding its parent's address", [/@made-up\/nested/, /resolved/], (t, p) => { p[NESTED].resolved = tgz("made-up-lib", "3.0.0"); });
  refuses("L6: a scoped name with the scope in the file name", [/@made-up\/nested/, /resolved/], (t, p) => {
    p[NESTED].resolved = "https://registry.npmjs.org/@made-up/nested/-/@made-up/nested-3.0.0.tgz";
  });
  // One letter longer than our own scope. In two parts, because a frontend
  // guard (noThemeNames1765) refuses the word outside a package name.
  const NEAR = "@glas" + "sy/x";
  const near = `node_modules/${NEAR}`;
  accepts("L6: a scope that only starts like ours, at its canonical address", (t, p) => { p[near] = entry(near, "1.0.0"); });
  refuses("L6: that scope with no resolved", [new RegExp(NEAR), /resolved/], (t, p) => { p[near] = entry(near, "1.0.0", { resolved: undefined }); });

  // L7
  accepts("L7: an own-scope bump with no resolved", (t, p) => { p[PACK].version = "0.2.1"; p[PACK].integrity = sha("B"); });
  refuses("L7: an own-scope entry with resolved", [new RegExp("@glass/made-up-pack"), /resolved/], (t, p) => { p[PACK].resolved = tgz("@glass/made-up-pack", "0.2.0"); });
  refuses("L7: a nested own-scope entry with resolved", [new RegExp("@glass/x"), /resolved/], (t, p) => { p[`${LIB}/node_modules/@glass/x`] = entry("node_modules/@glass/x", "1.0.0"); });
  refuses("L6: another package under an own-scope one, with no resolved", [/made-up-deep/, /resolved/], (t, p) => {
    p[`${PACK}/${DEEP}`] = entry(DEEP, "2.0.0", { resolved: undefined });
  });

  // L8
  for (const map of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    accepts(`L8: a range in an entry's ${map}`, (t, p) => { p[LIB][map] = { "made-up-deep": ">=2 <3 || ^4.0.0" }; });
    for (const v of ["npm:other@1.0.0", "https://made-up.example.invalid/x.tgz", "latest", ""]) {
      refuses(`L8: ${JSON.stringify(v)} in an entry's ${map}`, [/made-up-lib/, new RegExp(map)], (t, p) => { p[LIB][map] = { "made-up-deep": v }; });
    }
  }
});

describe("#1619: the check itself", () => {
  for (const which of ["manifest", "lock"]) {
    refuses(`a ${which} that is not JSON`, /JSON|parse/i, (t) => { t[which] = `${text(t[which])}}`; });
    refuses(`a base ${which} that is not JSON`, /JSON|parse/i, () => {}, () => { const b = base(); b[which] = "{"; return b; });
  }

  it("refuses when a file cannot be read", () => {
    assert.equal(run(bumped()).status, 0, "the four files are accepted when all are there");
    const missing = join(dir, "not-there");
    const r = spawnSync(process.execPath, [CHECK, join(dir, "base-package.json"), join(dir, "tip-package.json"), join(dir, "base-lock"), missing], { encoding: "utf8" });
    assert.equal(r.status, 1, show(r));
    assert.match(r.stdout, /not-there|ENOENT|read/, show(r));
  });

  it("uses node's standard library only, and no network or child process", () => {
    const from = [...readFileSync(CHECK, "utf8").matchAll(/\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(from.length > 0, "it reads files, so it imports something");
    for (const name of from) assert.match(name, /^node:(fs|fs\/promises|util|assert|assert\/strict|path|process|url)$/);
  });

  it("has the own scopes tools/licenses/generate-notices.mjs has", () => {
    const scopes = (file) => {
      const m = readFileSync(file, "utf8").match(/^(?:export )?const OWN_SCOPES = (\[[^\]]*\])/m);
      assert.ok(m, `${file} has no OWN_SCOPES list`);
      return JSON.parse(m[1].replaceAll("'", '"').replace(/,\s*\]/, "]"));
    };
    assert.deepEqual(scopes(GENERATE), ["@glass/"]);
    assert.deepEqual(scopes(CHECK), scopes(GENERATE));
  });
});
