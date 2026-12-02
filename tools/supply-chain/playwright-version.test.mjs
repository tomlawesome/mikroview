// #1473: the live gate's Playwright browsers must match the lockfile's
// Playwright. live-check.Dockerfile installs browsers for one pinned
// version; frontend/package-lock.json decides which Playwright the tests
// actually run, and a mismatch means the browsers are not the ones that
// version expects. Run with
// `node --test tools/supply-chain/playwright-version.test.mjs`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOCKERFILE = "live-check.Dockerfile";
const LOCKFILE = "frontend/package-lock.json";

function dockerfileVersion() {
  const text = readFileSync(join(root, DOCKERFILE), "utf8");
  const m = text.match(/^ARG PLAYWRIGHT_VERSION=(\S+)\s*$/m);
  return m ? m[1] : undefined;
}

function lockfileVersion(pkg) {
  const lock = JSON.parse(readFileSync(join(root, LOCKFILE), "utf8"));
  return lock.packages?.[`node_modules/${pkg}`]?.version;
}

// #1526: two more places name a Playwright version, and drifted (the
// Makefile's engines-check image on 1.63.0, tools/screenshots on 1.62.1,
// while the frontend lockfile, the canonical one, said 1.64.1). engines-check
// keeps its own image (Firefox and WebKit with their system libraries,
// which the live-check image does not carry), so its tag is checked here.
const MAKEFILE = "Makefile";
const TOOLS_LOCKFILE = "tools/screenshots/package-lock.json";

function makefileEnginesTag() {
  const text = readFileSync(join(root, MAKEFILE), "utf8");
  const m = text.match(/^engines-check:\n(?:\t.*\n)*?\t.*mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-\S+/m);
  return m ? m[1] : undefined;
}

describe("Playwright elsewhere matches the frontend lockfile (#1526)", () => {
  it(`${MAKEFILE} engines-check image tag matches ${LOCKFILE}`, () => {
    const tag = makefileEnginesTag();
    const locked = lockfileVersion("playwright");
    assert.ok(tag, `no mcr.microsoft.com/playwright:vX.Y.Z-* image in the engines-check recipe of ${MAKEFILE}`);
    assert.ok(locked, `no version for node_modules/playwright found in ${LOCKFILE}`);
    assert.equal(
      tag,
      locked,
      `${MAKEFILE} engines-check runs mcr.microsoft.com/playwright:v${tag}-* but ${LOCKFILE} resolves ` +
        `playwright to ${locked}; change the image tag to v${locked}-noble (or the lockfile) so they agree`,
    );
  });
  for (const pkg of ["playwright-core", "playwright"]) {
    it(`${TOOLS_LOCKFILE} node_modules/${pkg} matches ${LOCKFILE}`, () => {
      const tools = JSON.parse(readFileSync(join(root, TOOLS_LOCKFILE), "utf8")).packages?.[`node_modules/${pkg}`]?.version;
      const locked = lockfileVersion(pkg);
      assert.ok(tools, `no version for node_modules/${pkg} found in ${TOOLS_LOCKFILE}`);
      assert.equal(
        tools,
        locked,
        `${TOOLS_LOCKFILE} resolves ${pkg} to ${tools} but ${LOCKFILE} to ${locked}; ` +
          `run \`npm install playwright@${locked} --package-lock-only\` in tools/screenshots`,
      );
    });
  }
});

describe("live gate Playwright browsers match the lockfile (#1473)", () => {
  const docker = dockerfileVersion();
  for (const pkg of ["playwright-core", "playwright"]) {
    it(`${DOCKERFILE} matches ${LOCKFILE} node_modules/${pkg}`, () => {
      const locked = lockfileVersion(pkg);
      assert.ok(docker, `no "ARG PLAYWRIGHT_VERSION=<x.y.z>" found in ${DOCKERFILE}`);
      assert.ok(locked, `no version for node_modules/${pkg} found in ${LOCKFILE}`);
      assert.equal(
        docker,
        locked,
        `${DOCKERFILE} ARG PLAYWRIGHT_VERSION is ${docker} but ${LOCKFILE} ` +
          `resolves node_modules/${pkg} to ${locked}; change one so they agree`,
      );
    });
  }
});
