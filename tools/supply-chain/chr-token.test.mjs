// Tests for #1798: the CI variable GITLAB_MR_TOKEN is limited to two jobs,
// chr-exercise:run and chr-watch:run, and each declares the chr-bot
// environment with action: access, so the variable's scope can be tied to
// that environment. Same shape as the renovate-bot test in
// renovate-notices.test.mjs ("only the two token jobs name ...").
//
// Which jobs use the token is found, not listed: scripts/ is searched for the
// variable's name (files named *.test.* left out), then for the scripts that
// call those, so a job whose script lines reach any of them is held to the
// rule. A lint job that merely runs a *.test.* file is not a use.
//
// The checks are functions over a CI file's path, so the last describe block
// runs them on scratch copies of the real file (one passing, several broken)
// to show the test can pass and that each rule bites.
// Run with `node --test tools/supply-chain/chr-token.test.mjs`.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ciBlocks, root, scratchDir } from "./test-support.mjs";

const VAR = "GITLAB_MR_TOKEN";
const ENVIRONMENT = "chr-bot";
const EXERCISE = "chr-exercise:run";
const WATCH = "chr-watch:run";
const TOKEN_JOBS = [EXERCISE, WATCH].sort();
const REAL_CI = join(root, ".gitlab-ci.yml");
const REAL_SCRIPTS = join(root, "scripts");

const stripComments = (text) => text.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");

// Every script under scripts/ that is not a test, as { rel, text } with
// comment lines removed (a header that names a sibling is not a call).
function scriptFiles(scriptsDir) {
  return readdirSync(scriptsDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !/\.test\./.test(e.name) && !/(^|\/)fixtures(\/|$)/.test(join(e.parentPath ?? e.path, e.name).slice(scriptsDir.length)))
    .map((e) => {
      const abs = join(e.parentPath ?? e.path, e.name);
      let text;
      try { text = readFileSync(abs, "utf8"); } catch { return null; }
      return { rel: `scripts${abs.slice(scriptsDir.length)}`, text: stripComments(text) };
    })
    .filter(Boolean);
}

// Scripts that read the token, plus (to a fixed point) scripts that call one.
export function tokenScripts(scriptsDir) {
  const all = scriptFiles(scriptsDir);
  const found = new Set(all.filter((f) => f.text.includes(VAR)).map((f) => f.rel));
  for (let grew = true; grew;) {
    grew = false;
    for (const f of all) {
      if (found.has(f.rel)) continue;
      if ([...found].some((rel) => f.text.includes(rel))) { found.add(f.rel); grew = true; }
    }
  }
  return [...found].sort();
}

function jobNames(ci) {
  return [...ci.matchAll(/^([A-Za-z0-9_.:-]+):/gm)].map((m) => m[1]);
}

const ENV_BLOCK = /^ {2}environment:\n {4}name: (\S+)\n {4}action: access\s*$/m;

// Findings for one CI file; an empty list means every rule holds.
export function check(ciPath, scriptsDir = REAL_SCRIPTS) {
  const ci = readFileSync(ciPath, "utf8");
  const { block } = ciBlocks(ci);
  const scripts = tokenScripts(scriptsDir);
  const names = jobNames(ci);
  const out = { missingEnv: [], otherEnv: [], tokenUsers: [] };
  for (const n of TOKEN_JOBS) {
    const b = block(n);
    if (!b) { out.missingEnv.push(`${n}: no such job`); continue; }
    const m = b.match(ENV_BLOCK);
    if (!m || m[1] !== ENVIRONMENT) out.missingEnv.push(`${n}: needs "environment:\\n name: ${ENVIRONMENT}\\n action: access"`);
  }
  for (const n of names) {
    const b = block(n);
    if (!TOKEN_JOBS.includes(n) && b.includes(ENVIRONMENT)) out.otherEnv.push(n);
    if (b.includes(VAR) || scripts.some((rel) => b.includes(rel))) out.tokenUsers.push(n);
  }
  return out;
}

const ours = (r) => ({
  exact: r.missingEnv,
  named: r.otherEnv,
  // a job that reaches the token must be one of the two (and so declares the environment)
  stray: r.tokenUsers.filter((n) => !TOKEN_JOBS.includes(n)),
});

describe("#1798: the scripts that read GITLAB_MR_TOKEN are found by search", () => {
  it("finds the three known readers, and no test file", () => {
    const found = tokenScripts(REAL_SCRIPTS);
    for (const s of ["scripts/chr-report.sh", "scripts/chr-watch/run.js", "scripts/routeros-chr-open-mr.sh"]) {
      assert.ok(found.includes(s), `${s} not found; got ${found}`);
    }
    assert.deepEqual(found.filter((s) => /\.test\./.test(s)), []);
  });

  it("follows one script calling another", () => {
    assert.ok(tokenScripts(REAL_SCRIPTS).includes("scripts/routeros-chr-exercise.sh"));
  });
});

describe("#1798: only the two token jobs name the chr-bot environment", () => {
  it(`${EXERCISE} and ${WATCH} declare ${ENVIRONMENT} with action: access`, () => {
    assert.deepEqual(ours(check(REAL_CI)).exact, []);
  });

  it(`no other job names ${ENVIRONMENT}`, () => {
    assert.deepEqual(ours(check(REAL_CI)).named, []);
  });

  it("no other job holds the token: none names it or runs a script that reads it", () => {
    assert.deepEqual(ours(check(REAL_CI)).stray, []);
  });

  it("every job that holds the token declares the environment", () => {
    const r = check(REAL_CI);
    assert.deepEqual(r.tokenUsers.sort(), TOKEN_JOBS);
  });
});

describe("#1798: the checks pass on a good file and each rule bites (scratch copies)", () => {
  const env = "  environment:\n    name: chr-bot\n    action: access\n";
  // Without the declarations, so that each case adds only the ones it wants.
  const real = readFileSync(REAL_CI, "utf8").replaceAll(env, "");
  const withEnv = (text, job) => text.replace(`\n${job}:\n`, `\n${job}:\n${env}`);
  const good = withEnv(withEnv(real, EXERCISE), WATCH);
  const dir = scratchDir("chr-token-");
  let n = 0;
  const variant = (text) => {
    const p = join(dir, `ci-${n++}.yml`);
    writeFileSync(p, text);
    return p;
  };
  const addJob = (text, name, body) => `${text}\n${name}:\n  stage: test\n${body}`;
  const sum = (r) => Object.values(ours(r)).flat();

  it("passes with both environments declared and nothing else using the token", () => {
    assert.deepEqual(sum(check(variant(good))), []);
  });

  it("fails when chr-watch:run lacks the environment", () => {
    const text = withEnv(real, EXERCISE);
    assert.ok(ours(check(variant(text))).exact.some((m) => m.startsWith(WATCH)));
  });

  // One job gets the wrong declaration, the other keeps the right one, so the
  // finding must be about that job and nothing else.
  const withOtherEnv = (job, name, action) => {
    const other = job === EXERCISE ? WATCH : EXERCISE;
    return withEnv(real, other).replace(`\n${job}:\n`, `\n${job}:\n  environment:\n    name: ${name}\n    action: ${action}\n`);
  };

  for (const job of [EXERCISE, WATCH]) {
    it(`fails when ${job} declares another environment name`, () => {
      const exact = ours(check(variant(withOtherEnv(job, "chr-other", "access")))).exact;
      assert.equal(exact.length, 1);
      assert.ok(exact[0].startsWith(job), exact[0]);
    });

    it(`fails when ${job} declares another action`, () => {
      const exact = ours(check(variant(withOtherEnv(job, "chr-bot", "deploy")))).exact;
      assert.equal(exact.length, 1);
      assert.ok(exact[0].startsWith(job), exact[0]);
    });
  }

  it("fails when another job names chr-bot", () => {
    const text = addJob(good, "other:job", `  environment:\n    name: chr-bot\n    action: access\n  script:\n    - echo hi\n`);
    assert.deepEqual(ours(check(variant(text))).named, ["other:job"]);
  });

  it("fails when another job uses the token without the environment, by name", () => {
    const text = addJob(good, "other:job", `  script:\n    - curl -H "PRIVATE-TOKEN: $${VAR}" https://example.invalid\n`);
    assert.deepEqual(ours(check(variant(text))).stray, ["other:job"]);
  });

  for (const script of ["scripts/chr-report.sh", "scripts/chr-watch/run.js", "scripts/routeros-chr-open-mr.sh"]) {
    it(`fails when another job runs ${script}`, () => {
      const text = addJob(good, "other:job", `  script:\n    - bash ${script}\n`);
      assert.deepEqual(ours(check(variant(text))).stray, ["other:job"]);
    });
  }

  it("fails when another job reaches a token script through a calling script", () => {
    const text = addJob(good, "other:job", `  script:\n    - bash scripts/routeros-chr-exercise.sh\n`);
    assert.deepEqual(ours(check(variant(text))).stray, ["other:job"]);
  });

  it("does not count a lint job that only runs the tests of those scripts", () => {
    const text = addJob(good, "lint:chr", `  script:\n    - bash scripts/routeros-chr-open-mr.test.sh\n    - node --test scripts/chr-watch/*.test.js\n`);
    assert.deepEqual(ours(check(variant(text))).stray, []);
  });

  it("finds a reader added later to scripts/, not just the three known ones", () => {
    const sdir = scratchDir("chr-token-scripts-");
    writeFileSync(join(sdir, "new-reader.sh"), `#!/bin/sh\ncurl -H "PRIVATE-TOKEN: $${VAR}" x\n`);
    writeFileSync(join(sdir, "new-reader.test.sh"), `echo ${VAR}\n`);
    const text = addJob(good, "other:job", `  script:\n    - sh scripts/new-reader.sh\n    - sh scripts/new-reader.test.sh\n`);
    assert.deepEqual(tokenScripts(sdir), ["scripts/new-reader.sh"]);
    assert.deepEqual(ours(check(variant(text), sdir)).stray, ["other:job"]);
  });
});
