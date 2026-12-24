// Tests for #1408: Renovate npm bumps arrive with frontend/package-lock.json
// and THIRD-PARTY-NOTICES.md regenerated, split so no untrusted package code
// runs where RENOVATE_TOKEN is visible ("build untrusted, publish trusted"):
//
//   renovate:run            holds the token; its only post-upgrade command is
//                           a lockfile-only npm install that runs no scripts
//   renovate:notices        builds the notices from each renovate/ branch;
//                           runs dependency code, so it never sees the token.
//                           The per-branch loop is a script (#1619), whose
//                           behaviour renovate-notices-build.test.sh tests
//   renovate:notices-commit holds the token; runs only git and shell, in a
//                           digest-pinned minimal image, and commits one file
//
// They read the real .gitlab-ci.yml and renovate.json as text, same
// node:test style as scanner-jobs.test.mjs. Run with
// `node --test tools/supply-chain/renovate-notices.test.mjs`.
import { existsSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ciBlocks, read } from "./test-support.mjs";

const ci = read(".gitlab-ci.yml");
const { job, section } = ciBlocks(ci);
const renovate = JSON.parse(read("renovate.json"));

const RUN = "renovate:run";
const NOTICES = "renovate:notices";
const COMMIT = "renovate:notices-commit";
const SCRIPT = "scripts/ci/renovate-notices-commit.sh";
const BUILD = "scripts/ci/renovate-notices-build.sh";
const GUARD_TEST = "scripts/ci/renovate-branch-guard.test.sh";
const LOCKFILE_CMD = "npm --prefix frontend install --package-lock-only --ignore-scripts";
const ENVIRONMENT = "renovate-bot";

// Code that runs repository or dependency code. Matched on whole words, in
// the commit job's script lines and in the script file they call.
const RUNS_CODE = /(^|[^A-Za-z0-9_.-])(npm|npx|node|nodejs|yarn|pnpm|corepack|make|go|python3?|vite)([^A-Za-z0-9_.-]|$)/;
const stripComments = (text) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

function npmRule() {
  const rule = (renovate.packageRules ?? []).find((r) => r.postUpgradeTasks);
  assert.ok(rule, "renovate.json has no packageRule with postUpgradeTasks");
  return rule;
}

describe("#1408: renovate.json npm postUpgradeTasks", () => {
  it("applies to the npm manager and runs exactly the lockfile-only install", () => {
    const rule = npmRule();
    assert.deepEqual(rule.matchManagers, ["npm"]);
    assert.deepEqual(rule.postUpgradeTasks.commands, [LOCKFILE_CMD]);
  });

  it("commits back only frontend/package-lock.json", () => {
    assert.deepEqual(npmRule().postUpgradeTasks.fileFilters, ["frontend/package-lock.json"]);
  });

  it("names no command that runs package code (no ci, no notices, no build)", () => {
    for (const c of npmRule().postUpgradeTasks.commands) {
      assert.match(c, /--ignore-scripts/);
      assert.match(c, /--package-lock-only/);
      assert.doesNotMatch(c, /\bnpm (ci|run|exec|test)\b|\bnode\b|\bnpx\b/);
    }
  });

  it("is allowed by one anchored RENOVATE_ALLOWED_COMMANDS regex and nothing else", () => {
    const m = job(RUN).match(/RENOVATE_ALLOWED_COMMANDS:\s*>?-?\s*(\[[\s\S]*?\])\s*\n\s*\S+:/);
    assert.ok(m, `${RUN} sets no RENOVATE_ALLOWED_COMMANDS`);
    const allowed = JSON.parse(m[1].replace(/\n\s*/g, " "));
    assert.equal(allowed.length, 1, "exactly one allowed command");
    assert.match(allowed[0], /^\^.*\$$/, "the regex must be anchored at both ends");
    const re = new RegExp(allowed[0]);
    assert.ok(re.test(LOCKFILE_CMD), "the regex must allow the lockfile command");
    for (const bad of [`${LOCKFILE_CMD} && id`, `x ${LOCKFILE_CMD}`, "npm --prefix frontend ci --ignore-scripts", "node tools/licenses/generate-notices.mjs"]) {
      assert.ok(!re.test(bad), `the regex must refuse: ${bad}`);
    }
  });

  it("gives the node and npm that the renovate image lacks", () => {
    const rule = npmRule();
    const tools = rule.postUpgradeTasks.installTools ?? {};
    assert.ok("node" in tools && "npm" in tools);
    assert.ok(rule.constraints?.node && rule.constraints?.npm);
  });
});

describe("#1408: renovate:notices (token-free, runs dependency code)", () => {
  it("exists, in the renovate stage, after renovate:run", () => {
    const t = job(NOTICES);
    assert.match(t, /^ {2}stage: renovate\s*$/m);
    assert.match(t, new RegExp(`^ {2}needs:[\\s\\S]*job: ${RUN}`, "m"));
  });

  it("never mentions RENOVATE_TOKEN, comments included", () => {
    assert.doesNotMatch(job(NOTICES, true), /RENOVATE_TOKEN|GITHUB_COM_TOKEN/);
  });

  it("nor does the build script it runs", () => {
    assert.doesNotMatch(read(BUILD), /RENOVATE_TOKEN|GITHUB_COM_TOKEN/);
  });

  // #1619: one npm line back in the YAML would run as the job's own user,
  // beside every variable the job has.
  it("calls the build script, and no npm or per-branch work itself", () => {
    const script = section(job(NOTICES), "script");
    assert.match(script, new RegExp(`^ {4}- bash ${BUILD.replaceAll(".", "\\.")}\\s*$`, "m"));
    assert.doesNotMatch(job(NOTICES), /\bnpm\b|\bnpx\b|generate-notices\.mjs|git worktree/);
  });

  // The script locks the checkout and the folders above it. When the job is
  // cancelled or timed out only after_script still runs, and the next job in
  // the slot needs the modes back.
  it("puts the folder modes back in after_script, whatever ended the job", () => {
    const after = section(job(NOTICES), "after_script");
    assert.match(after, new RegExp(`^ {4}- bash ${BUILD.replaceAll(".", "\\.")} --restore\\s*$`, "m"));
  });

  it("installs Go before the build script needs it", () => {
    const script = section(job(NOTICES), "script");
    const go = script.indexOf("scripts/ci/install-go.sh /usr/local");
    assert.ok(go > 0 && go < script.indexOf(BUILD), script);
  });

  it("reads the renovate/ branches with git, not the API token", () => {
    const sh = stripComments(read(BUILD));
    assert.match(sh, /git ls-remote/);
    assert.match(sh, /refs\/heads\/renovate\//);
    assert.match(sh, /\bnpm\b[^\n]* ci --ignore-scripts/);
    assert.match(sh, /generate-notices\.mjs/);
  });

  // That a refused branch starts nothing, and that the guard runs before the
  // tree is unpacked, is run for real in renovate-notices-build.test.sh.
  it("builds a branch only after the guard script clears its diff", () => {
    const sh = stripComments(read(BUILD));
    assert.match(sh, /renovate-branch-guard\.sh/, "the script does not call the branch guard");
    assert.match(sh, /not built: /, "a refused branch is logged and skipped, not failed");
  });

  it("the guard allows exactly the manifest, the lockfile and the notices file", () => {
    const sh = stripComments(read("scripts/ci/renovate-branch-guard.sh"));
    const allowed = sh.match(/frontend\/package\.json \| frontend\/package-lock\.json \| THIRD-PARTY-NOTICES\.md/);
    assert.ok(allowed, "the allowed-path list changed");
    assert.match(sh, /git merge-base/);
    assert.match(sh, /empty diff/);
    assert.match(sh, /100644/, "the notices file must be a regular file");
  });

  it("declares no environment, writes no cache and pushes nothing", () => {
    const t = job(NOTICES);
    assert.doesNotMatch(t, /^ {2}environment:/m);
    assert.doesNotMatch(t, /^ {2}cache:/m);
    assert.doesNotMatch(t + stripComments(read(BUILD)), /git (-\S+ \S+ )*(push|commit)\b/);
  });

  it("keeps THIRD-PARTY-NOTICES.md as an artifact, per branch", () => {
    const a = section(job(NOTICES), "artifacts");
    assert.match(a, /paths:/);
    assert.match(a, /notices\//);
  });

  it("selects itself on the same rules as renovate:run", () => {
    const t = section(job(NOTICES), "rules");
    assert.match(t, /\*renovate_rules|\$RENOVATE == "true" && \$CI_PIPELINE_SOURCE == "schedule"/);
    assert.match(section(job(RUN), "rules"), /&renovate_rules|\$RENOVATE == "true" && \$CI_PIPELINE_SOURCE == "schedule"/);
  });
});

describe("#1619: the tests of what fences dependency code run in CI", () => {
  it("the job that runs the branch guard's test runs the content check's and the build script's too", () => {
    const names = [...ci.matchAll(/^([A-Za-z0-9_.:-]+):/gm)].map((m) => m[1]).filter((n) => section(job(n), "script").includes(`bash ${GUARD_TEST}`));
    assert.equal(names.length, 1, `jobs that run ${GUARD_TEST}: ${names}`);
    const lines = section(job(names[0]), "script").split("\n").map((l) => l.trim());
    assert.ok(lines.includes("- node --test scripts/ci/renovate-content-check.test.mjs"), "the content check's test is not run");
    assert.ok(lines.includes("- bash scripts/ci/renovate-notices-build.test.sh"), "the build script's test is not run");
  });
});

describe("#1408: renovate:notices-commit (holds the token, runs no repository code)", () => {
  it("exists, after renovate:notices, taking its artifacts", () => {
    const t = job(COMMIT);
    assert.match(t, /^ {2}stage: renovate\s*$/m);
    assert.match(t, new RegExp(`job: ${NOTICES}`));
    assert.match(t, /artifacts: true/);
  });

  it("runs in the digest-pinned buildpack-deps image sync:mirror-to-github uses", () => {
    const image = (job(COMMIT).match(/^ {2}image:\s*(\S+)/m) ?? [])[1];
    const mirror = (job("sync:mirror-to-github").match(/^ {2}image:\s*(\S+)/m) ?? [])[1];
    assert.ok(image, "no image");
    assert.match(image, /^buildpack-deps:trixie-scm@sha256:[0-9a-f]{64}$/);
    assert.equal(image, mirror);
  });

  it("has no npm or node, and runs no other language, in its script", () => {
    const script = stripComments(section(job(COMMIT), "script"));
    assert.ok(script.trim(), "empty script");
    assert.doesNotMatch(script, RUNS_CODE);
    assert.ok(existsSync(new URL(`../../${SCRIPT}`, import.meta.url)), `${SCRIPT} is missing`);
    assert.doesNotMatch(stripComments(read(SCRIPT)), RUNS_CODE);
  });

  it("is restricted to the one notices path and to renovate/ branches", () => {
    const sh = stripComments(read(SCRIPT));
    assert.match(sh, /THIRD-PARTY-NOTICES\.md/);
    assert.match(sh, /renovate\//);
    // The only path ever added to a tree, and the tree diff is checked against it.
    const adds = sh.match(/--cacheinfo[^\n]*/g) ?? [];
    assert.equal(adds.length, 1, "exactly one --cacheinfo");
    assert.match(adds[0], /\$FILE_PATH|THIRD-PARTY-NOTICES\.md/);
    assert.match(sh, /diff-tree/);
    assert.doesNotMatch(sh, /git (add|checkout|merge|rebase|reset|clean)\b|--force|push -f|\beval\b/);
  });

  it("warns never to enable tracing, since the header is base64 of the token", () => {
    assert.match(job(COMMIT, true), /set -x[\s\S]*GIT_TRACE|GIT_TRACE[\s\S]*set -x/);
    assert.doesNotMatch(stripComments(job(COMMIT)) + stripComments(read(SCRIPT)), /set -[a-z]*x|GIT_TRACE|GIT_CURL_VERBOSE/);
  });

  it("selects itself on renovate:run's conditions, and runs even when a branch failed to build", () => {
    const ifs = (name) => section(job(name), "rules").match(/if: .*/g);
    assert.deepEqual(ifs(COMMIT), ifs(RUN));
    const whens = section(job(COMMIT), "rules").match(/when: always/g) ?? [];
    assert.equal(whens.length, ifs(COMMIT).length);
  });

  it("does not run when the artifact job is absent: no stray needs", () => {
    const needs = section(job(COMMIT), "needs");
    assert.doesNotMatch(needs, /release_readiness/);
    // Exactly one need: the notices artifact it commits, nothing else.
    const entries = needs.split("\n").filter((l) => /^\s*-\s/.test(l));
    assert.equal(entries.length, 1, `needs: ${needs}`);
    assert.match(entries[0], /renovate:notices\b(?!-)/);
  });

  it("is never cut mid-push", () => {
    assert.match(job(COMMIT), /^ {2}interruptible: false\s*$/m);
  });
});

describe("#1408: only the two token jobs name the renovate-bot environment", () => {
  const envOf = (n) => (job(n).match(/^ {2}environment:\n {4}name: (\S+)\n {4}action: access\s*$/m) ?? [])[1];
  it(`${RUN} and ${COMMIT} declare ${ENVIRONMENT} with action: access`, () => {
    assert.equal(envOf(RUN), ENVIRONMENT);
    assert.equal(envOf(COMMIT), ENVIRONMENT);
  });
  it(`no other job declares ${ENVIRONMENT}`, () => {
    const names = [...ci.matchAll(/^([A-Za-z0-9_.:-]+):\n(?:(?: {2}.*|)\n)*?^ {2}environment:\n {4}name: (\S+)/gm)].filter((m) => m[2] === ENVIRONMENT).map((m) => m[1]);
    assert.deepEqual(names.sort(), [COMMIT, RUN].sort());
  });
  it("the notices job names no environment at all", () => {
    assert.doesNotMatch(job(NOTICES), /environment:/);
  });
});
