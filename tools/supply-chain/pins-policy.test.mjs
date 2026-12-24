// Tests for pins-policy.mjs. Run with `node --test
// tools/supply-chain/pins-policy.test.mjs` -- same reasoning as
// tools/licenses/licence-policy.test.mjs: nothing in this tree runs tests
// under tools/, so this uses node:test, which needs nothing installed.
//
// These exercise the pure extraction and comparison functions against
// fixture text, not the real repository tree -- collectRepositoryPins()
// (which reads .github/workflows, Dockerfile and .gitlab-ci.yml for real)
// is exercised for real by running the script directly against this repo,
// which is how #711's policy file was built and checked in the first
// place.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  collectRepositoryPins,
  diffGoToolchainChecksum,
  diffGoVersionPins,
  diffPolicy,
  extractActionPins,
  extractGoVersionPins,
  extractImagePins,
  loadPolicy,
  localIncludes,
  overdueReviews,
} from "./pins-policy.mjs";
import { scratchDir as makeScratchDir } from "./test-support.mjs";

const scratchDir = () => makeScratchDir("mikroview-pins-policy-");


describe("extractActionPins", () => {
  it("reads a uses: pin's name, commit and version comment", () => {
    const pins = extractActionPins({
      "workflow.yml": "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    });
    assert.deepEqual(pins.get("actions/checkout"), {
      commit: "3d3c42e5aac5ba805825da76410c181273ba90b1",
      version: "v7.0.1",
      locations: new Set(["workflow.yml"]),
      pinsByFile: [
        {
          file: "workflow.yml",
          commit: "3d3c42e5aac5ba805825da76410c181273ba90b1",
          version: "v7.0.1",
        },
      ],
    });
  });

  it("tracks the same action name across files as one pin, unioning locations", () => {
    const pins = extractActionPins({
      "a.yml": "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
      "b.yml": "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    });
    assert.equal(pins.size, 1);
    assert.deepEqual(pins.get("actions/checkout").locations, new Set(["a.yml", "b.yml"]));
  });

  it("keeps two actions from the same repo separate when their paths differ", () => {
    const pins = extractActionPins({
      "codeql.yml": [
        "uses: github/codeql-action/init@cdf488f595d80d6e07e03d4674febd5ab45fa938 # v4.37.9",
        "uses: github/codeql-action/analyze@cdf488f595d80d6e07e03d4674febd5ab45fa938 # v4.37.9",
      ].join("\n"),
    });
    assert.equal(pins.size, 2);
    assert.ok(pins.has("github/codeql-action/init"));
    assert.ok(pins.has("github/codeql-action/analyze"));
  });

  it("ignores a uses: line that is not pinned to a full commit SHA", () => {
    const pins = extractActionPins({ "workflow.yml": "uses: actions/checkout@v7\n" });
    assert.equal(pins.size, 0);
  });
});

describe("extractImagePins", () => {
  it("reads a Dockerfile FROM line, dropping any AS stage alias", () => {
    const pins = extractImagePins({
      dockerfile: { file: "Dockerfile", text: "FROM node:26-alpine AS frontend\n" },
    });
    assert.ok(pins.has("node:26-alpine"));
    assert.deepEqual(pins.get("node:26-alpine"), new Set(["Dockerfile"]));
  });

  it("reads a one-line image: pin", () => {
    const pins = extractImagePins({
      gitlabCi: { file: ".gitlab-ci.yml", text: "test:go:\n  image: golang:1.27\n" },
    });
    assert.ok(pins.has("golang:1.27"));
  });

  it("reads a block-form image: pin (image: / name: / entrypoint:)", () => {
    const pins = extractImagePins({
      gitlabCi: {
        file: ".gitlab-ci.yml",
        text: ["security:gosec:", "  image:", "    name: ghcr.io/securego/gosec:2.29.0", "    entrypoint: [\"\"]"].join(
          "\n",
        ),
      },
    });
    assert.ok(pins.has("ghcr.io/securego/gosec:2.29.0"));
  });

  it("reads a services: - name: service-container pin", () => {
    const pins = extractImagePins({
      gitlabCi: {
        file: ".gitlab-ci.yml",
        text: ["test:postgres:", "  services:", "    - name: postgres:18-alpine", "      alias: postgres"].join("\n"),
      },
    });
    assert.ok(pins.has("postgres:18-alpine"));
  });
});

describe("extractGoVersionPins", () => {
  it("reads all four Go pins (#1312) when they agree", () => {
    const pins = extractGoVersionPins({
      goMod: { file: "go.mod", text: "module example\n\ngo 1.27.1\n\nrequire (\n)\n" },
      dockerfile: { file: "Dockerfile", text: "FROM golang:1.27.1-alpine AS backend\n" },
      liveCheckDockerfile: { file: "live-check.Dockerfile", text: "ARG GO_VERSION=1.27.1\nARG GO_SHA256=deadbeef\n" },
      gitlabCi: { file: ".gitlab-ci.yml", text: "lint:go:\n  image: golang:1.27.1\n" },
    });
    assert.equal(pins.size, 4);
    assert.equal(new Set(pins.values()).size, 1, "all four locations should agree on one version");
    assert.equal(pins.get("go.mod (go directive)"), "1.27.1");
    assert.equal(pins.get("Dockerfile (FROM golang)"), "1.27.1");
    assert.equal(pins.get("live-check.Dockerfile (GO_VERSION ARG)"), "1.27.1");
  });

  it("reports a floating .gitlab-ci.yml image tag distinctly from a patch pin", () => {
    const pins = extractGoVersionPins({
      gitlabCi: { file: ".gitlab-ci.yml", text: "lint:go:\n  image: golang:1.27\n" },
    });
    assert.equal(pins.get(".gitlab-ci.yml:2"), "1.27");
  });

  it("returns an empty map when none of the four inputs are given", () => {
    assert.equal(extractGoVersionPins({}).size, 0);
  });

  it("reads actions/setup-go's go-version from a GitHub workflow (#1356)", () => {
    const pins = extractGoVersionPins({
      workflows: {
        ".github/workflows/release-on-tag.yml": [
          "      - uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0",
          "        with:",
          "          go-version: '1.27.1'",
        ].join("\n"),
      },
    });
    assert.equal(pins.get(".github/workflows/release-on-tag.yml:3"), "1.27.1");
  });
});

describe("diffGoVersionPins", () => {
  it("reports nothing when every location agrees", () => {
    const pins = new Map([
      ["go.mod (go directive)", "1.27.1"],
      ["Dockerfile (FROM golang)", "1.27.1"],
      ["live-check.Dockerfile (GO_VERSION ARG)", "1.27.1"],
      [".gitlab-ci.yml:512", "1.27.1"],
    ]);
    assert.deepEqual(diffGoVersionPins(pins), []);
  });

  it("fails when go.mod and the Dockerfile disagree (the #1312 shape)", () => {
    const pins = new Map([
      ["go.mod (go directive)", "1.27.1"],
      ["Dockerfile (FROM golang)", "1.27.0"],
    ]);
    const problems = diffGoVersionPins(pins);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /disagree/);
    assert.match(problems[0], /go\.mod \(go directive\)=1\.27\.1/);
    assert.match(problems[0], /Dockerfile \(FROM golang\)=1\.27\.0/);
  });

  it("fails when a floating .gitlab-ci.yml tag differs from the pinned patch elsewhere", () => {
    const pins = new Map([
      ["go.mod (go directive)", "1.27.1"],
      [".gitlab-ci.yml:512", "1.27"],
    ]);
    assert.equal(diffGoVersionPins(pins).length, 1);
  });
});

describe("diffPolicy", () => {
  const basePolicy = () => ({
    ciActions: [
      {
        name: "actions/checkout",
        commit: "3d3c42e5aac5ba805825da76410c181273ba90b1",
        version: "v7.0.1",
      },
    ],
    containerImages: [{ reference: "golang:1.27" }],
  });

  it("reports nothing when the policy matches reality", () => {
    const actionPins = new Map([
      ["actions/checkout", { commit: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "v7.0.1" }],
    ]);
    const imagePins = new Map([["golang:1.27", new Set([".gitlab-ci.yml"])]]);
    assert.deepEqual(diffPolicy(basePolicy(), { actionPins, imagePins }), []);
  });

  it("flags a pin present in the repository but not recorded in the policy", () => {
    const actionPins = new Map([
      ["actions/checkout", { commit: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "v7.0.1" }],
      ["actions/setup-go", { commit: "b7ad1dad31e06c5925ef5d2fc7ad053ef454303e", version: "v7.0.0" }],
    ]);
    const imagePins = new Map([["golang:1.27", new Set([".gitlab-ci.yml"])]]);
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("actions/setup-go") && p.includes("not recorded")));
  });

  it("flags a commit that has moved since the policy was written", () => {
    const actionPins = new Map([
      ["actions/checkout", { commit: "0000000000000000000000000000000000000000", version: "v7.0.1" }],
    ]);
    const imagePins = new Map([["golang:1.27", new Set([".gitlab-ci.yml"])]]);
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("actions/checkout") && p.includes("0000000000000000000000000000000000000000")));
  });

  it("flags a version comment that disagrees with the policy's recorded version", () => {
    const actionPins = new Map([
      ["actions/checkout", { commit: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "v8.0.0" }],
    ]);
    const imagePins = new Map([["golang:1.27", new Set([".gitlab-ci.yml"])]]);
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("v8.0.0")));
  });

  it("still flags a file pinned to a different commit after the entry is copied with a spread", () => {
    const good = "3d3c42e5aac5ba805825da76410c181273ba90b1";
    const stale = "1111111111111111111111111111111111111111";
    const extracted = extractActionPins({
      "a.yml": `uses: actions/checkout@${good} # v7.0.1\n`,
      "b.yml": `uses: actions/checkout@${stale} # v7.0.1\n`,
    });
    const actionPins = new Map([["actions/checkout", { ...extracted.get("actions/checkout") }]]);
    const imagePins = new Map([["golang:1.27", new Set([".gitlab-ci.yml"])]]);
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("b.yml") && p.includes(stale)), problems.join("\n"));
  });

  it("flags a policy entry for a pin that has since been removed", () => {
    const actionPins = new Map();
    const imagePins = new Map();
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("actions/checkout") && p.includes("no longer pinned")));
    assert.ok(problems.some((p) => p.includes("golang:1.27") && p.includes("no longer pinned")));
  });

  it("flags a container image pinned but not recorded", () => {
    const actionPins = new Map([
      ["actions/checkout", { commit: "3d3c42e5aac5ba805825da76410c181273ba90b1", version: "v7.0.1" }],
    ]);
    const imagePins = new Map([
      ["golang:1.27", new Set([".gitlab-ci.yml"])],
      ["node:22-alpine", new Set([".gitlab-ci.yml"])],
    ]);
    const problems = diffPolicy(basePolicy(), { actionPins, imagePins });
    assert.ok(problems.some((p) => p.includes("node:22-alpine") && p.includes("not recorded")));
  });
});

describe("collectRepositoryPins", () => {
  it("reads live-check.Dockerfile's FROM line, not just the product Dockerfile (#1078)", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "Dockerfile"), "FROM golang:1.27.0-alpine AS build\n", "utf8");
    writeFileSync(join(dir, "live-check.Dockerfile"), "FROM node:26-bookworm\n", "utf8");
    const { imagePins } = collectRepositoryPins(dir);
    assert.ok(
      imagePins.has("node:26-bookworm"),
      "live-check.Dockerfile's base image was never scanned, so it can drift unpinned without failing the gate",
    );
    assert.deepEqual(imagePins.get("node:26-bookworm"), new Set(["live-check.Dockerfile"]));
  });

  it("reads the FROM line of every root *.Dockerfile (#1613)", () => {
    const dir = scratchDir();
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const c = "c".repeat(64);
    writeFileSync(join(dir, "Dockerfile"), `FROM golang:1.27.0-alpine@sha256:${a} AS build\n`, "utf8");
    writeFileSync(join(dir, "live-check.Dockerfile"), `FROM node:26-bookworm@sha256:${b}\n`, "utf8");
    writeFileSync(join(dir, "extra-tools.Dockerfile"), `FROM docker:29-cli@sha256:${c}\n`, "utf8");
    const { imagePins } = collectRepositoryPins(dir);
    assert.deepEqual(imagePins.get(`golang:1.27.0-alpine@sha256:${a}`), new Set(["Dockerfile"]));
    assert.deepEqual(imagePins.get(`node:26-bookworm@sha256:${b}`), new Set(["live-check.Dockerfile"]));
    assert.deepEqual(imagePins.get(`docker:29-cli@sha256:${c}`), new Set(["extra-tools.Dockerfile"]));
  });

  it("fails a deliberately mismatched copy of the four Go pins (#1312)", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "go.mod"), "module example\n\ngo 1.27.1\n", "utf8");
    // Dockerfile deliberately left one patch behind go.mod, the drift #1312 found.
    writeFileSync(join(dir, "Dockerfile"), "FROM golang:1.27.0-alpine AS backend\n", "utf8");
    writeFileSync(join(dir, "live-check.Dockerfile"), "ARG GO_VERSION=1.27.1\nARG GO_SHA256=deadbeef\n", "utf8");
    writeFileSync(join(dir, ".gitlab-ci.yml"), "lint:go:\n  image: golang:1.27\n", "utf8");

    const { goVersionPins } = collectRepositoryPins(dir);
    const problems = diffGoVersionPins(goVersionPins);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /disagree/);
  });

  it("fails when a GitHub workflow's go-version pin disagrees with go.mod (#1356)", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "go.mod"), "module example\n\ngo 1.27.1\n", "utf8");
    const workflowsDir = join(dir, ".github", "workflows");
    mkdirSync(workflowsDir, { recursive: true });
    // Deliberately one patch behind go.mod, the #1356 shape.
    writeFileSync(
      join(workflowsDir, "release-on-tag.yml"),
      [
        "      - uses: actions/setup-go@b7ad1dad31e06c5925ef5d2fc7ad053ef454303e # v7.0.0",
        "        with:",
        "          go-version: '1.27.0'",
      ].join("\n"),
      "utf8",
    );

    const { goVersionPins } = collectRepositoryPins(dir);
    const problems = diffGoVersionPins(goVersionPins);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /disagree/);
    assert.match(problems[0], /release-on-tag\.yml:3=1\.27\.0/);
  });

  it("passes when a copy of the four Go pins agrees", () => {
    const dir = scratchDir();
    writeFileSync(join(dir, "go.mod"), "module example\n\ngo 1.27.1\n", "utf8");
    writeFileSync(join(dir, "Dockerfile"), "FROM golang:1.27.1-alpine AS backend\n", "utf8");
    writeFileSync(join(dir, "live-check.Dockerfile"), "ARG GO_VERSION=1.27.1\nARG GO_SHA256=deadbeef\n", "utf8");
    writeFileSync(join(dir, ".gitlab-ci.yml"), "lint:go:\n  image: golang:1.27.1\n", "utf8");

    const { goVersionPins } = collectRepositoryPins(dir);
    assert.deepEqual(diffGoVersionPins(goVersionPins), []);
  });

  // #1775: the Go chunks moved to ci/chunks-jobs.yml, brought in by a local
  // include. A check that reads only .gitlab-ci.yml would go quiet on them.
  describe("a file .gitlab-ci.yml includes locally (#1775)", () => {
    const sha = "d".repeat(64);
    const withInclude = (dir, jobs) => {
      mkdirSync(join(dir, "ci"), { recursive: true });
      writeFileSync(join(dir, ".gitlab-ci.yml"), "include:\n  - local: /ci/chunks-jobs.yml\nlint:go:\n  image: golang:1.27.1\n", "utf8");
      writeFileSync(join(dir, "ci", "chunks-jobs.yml"), jobs, "utf8");
    };

    it("reads its image pins", () => {
      const dir = scratchDir();
      withInclude(dir, `.go-chunk:\n  image: golang:1.27.1@sha256:${sha}\n`);
      const { imagePins } = collectRepositoryPins(dir);
      assert.deepEqual(imagePins.get(`golang:1.27.1@sha256:${sha}`), new Set(["ci/chunks-jobs.yml"]));
    });

    it("fails a Go version there that disagrees with go.mod", () => {
      const dir = scratchDir();
      writeFileSync(join(dir, "go.mod"), "module example\n\ngo 1.27.1\n", "utf8");
      withInclude(dir, "test:go:api:\n  image: golang:1.27.0\n");
      const problems = diffGoVersionPins(collectRepositoryPins(dir).goVersionPins);
      assert.equal(problems.length, 1);
      assert.match(problems[0], /ci\/chunks-jobs\.yml:2=1\.27\.0/);
    });

    it("fails an inline Go download there", () => {
      const dir = scratchDir();
      writeFileSync(join(dir, "go.mod"), "module example\n\ngo 1.27.1\n", "utf8");
      withInclude(dir, "test:go:api:\n  script:\n    - curl -O https://go.dev/dl/go1.27.1.linux-amd64.tar.gz\n");
      const problems = diffGoToolchainChecksum(collectRepositoryPins(dir).goChecksumInputs);
      assert.ok(problems.some((p) => /ci\/chunks-jobs\.yml:3 downloads a Go tarball inline/.test(p)), problems.join("; "));
    });

    it("ignores a project include and a missing file", () => {
      assert.deepEqual(
        localIncludes("include:\n  - project: ai/x\n    file: a.yml\n  - local: /ci/a.yml\n  - local: ci/b.yml\n"),
        ["ci/a.yml", "ci/b.yml"],
      );
      const dir = scratchDir();
      writeFileSync(join(dir, ".gitlab-ci.yml"), "include:\n  - local: /ci/gone.yml\n", "utf8");
      assert.equal(collectRepositoryPins(dir).imagePins.size, 0);
    });
  });
});

// #1526, #1615: the Go tarball is installed by scripts/ci/install-go.sh from
// go.mod's version and one committed checksum. A version edit without the
// checksum must fail.
describe("Go tarball checksum (#1526, #1615)", () => {
  const SHA = "a".repeat(64);
  const OTHER = "b".repeat(64);
  const SCRIPT =
    '#!/usr/bin/env bash\n# Installs Go 1.1.1 -- comments may name one.\nv=$(sed go.mod)\nawk go-sha256.txt\nsha256sum -c\n';
  const good = () => ({
    goMod: { file: "go.mod", text: "module x\n\ngo 1.27.4\n" },
    sums: { file: "scripts/ci/go-sha256.txt", text: `${SHA}  go1.27.4.linux-amd64.tar.gz\n` },
    liveCheckDockerfile: { file: "live-check.Dockerfile", text: `ARG GO_VERSION=1.27.4\nARG GO_SHA256=${SHA}\n` },
    installScript: { file: "scripts/ci/install-go.sh", text: SCRIPT },
    gitlabCi: { file: ".gitlab-ci.yml", text: "job:\n  script:\n    - bash scripts/ci/install-go.sh /usr/local .go-toolchain-cache\n" },
  });

  it("passes when go.mod, the checksum file and live-check.Dockerfile agree", () => {
    assert.deepEqual(diffGoToolchainChecksum(good()), []);
  });

  it("fails a go.mod version edit that has no checksum line", () => {
    const inputs = good();
    inputs.goMod.text = "module x\n\ngo 1.27.5\n";
    const problems = diffGoToolchainChecksum(inputs);
    assert.ok(problems.some((p) => /no sha256 line for go1\.27\.5\.linux-amd64\.tar\.gz/.test(p)), problems.join("\n"));
  });

  it("uses go.mod's toolchain line over its go line", () => {
    const inputs = good();
    inputs.goMod.text = "module x\n\ngo 1.27.4\ntoolchain go1.27.9\n";
    const problems = diffGoToolchainChecksum(inputs);
    assert.ok(problems.some((p) => p.includes("go1.27.9.linux-amd64.tar.gz")), problems.join("\n"));
  });

  it("fails when live-check.Dockerfile's GO_SHA256 differs from the checksum file", () => {
    const inputs = good();
    inputs.liveCheckDockerfile.text = `ARG GO_VERSION=1.27.4\nARG GO_SHA256=${OTHER}\n`;
    const problems = diffGoToolchainChecksum(inputs);
    assert.ok(problems.some((p) => p.includes("GO_SHA256") && p.includes(OTHER)), problems.join("\n"));
  });

  it("fails when the checksum file is missing", () => {
    const inputs = good();
    inputs.sums = undefined;
    assert.ok(diffGoToolchainChecksum(inputs).some((p) => /is missing/.test(p)));
  });

  it("fails when install-go.sh names a Go version itself", () => {
    const inputs = good();
    inputs.installScript.text = `${SCRIPT}curl https://go.dev/dl/go1.27.4.linux-amd64.tar.gz\n`;
    assert.ok(diffGoToolchainChecksum(inputs).some((p) => /names a Go version itself/.test(p)));
  });

  it("fails when install-go.sh does not read go.mod, the checksum file or check the hash", () => {
    const inputs = good();
    inputs.installScript.text = "#!/usr/bin/env bash\ntar -xzf x\n";
    const problems = diffGoToolchainChecksum(inputs);
    assert.ok(problems.some((p) => /must read the version from go\.mod/.test(p)));
    assert.ok(problems.some((p) => /does not check the tarball with sha256sum/.test(p)));
  });

  it("fails when .gitlab-ci.yml downloads a Go tarball inline again", () => {
    const inputs = good();
    inputs.gitlabCi.text += "    - curl -fsSL https://go.dev/dl/go1.27.4.linux-amd64.tar.gz -o go.tgz\n";
    assert.ok(diffGoToolchainChecksum(inputs).some((p) => /downloads a Go tarball inline/.test(p)));
  });

  it("passes on this repository's real files", () => {
    assert.deepEqual(diffGoToolchainChecksum(collectRepositoryPins().goChecksumInputs), []);
  });
});

describe("loadPolicy", () => {
  it("loads the real policy file and it matches this repository's actual pins", async () => {
    // The one place this file touches the real tree: it is the assertion
    // that ships with #711 -- a policy that has never been checked
    // against reality proves nothing (testing-and-ci's rule on absence
    // tests applies just as much to a "policy" file as to a directory).
    const { collectRepositoryPins } = await import("./pins-policy.mjs");
    const policy = loadPolicy("supply-chain/pins-policy.json");
    const repositoryPins = collectRepositoryPins();
    assert.deepEqual(diffPolicy(policy, repositoryPins), []);
    // #1312: the same real-tree check for the four Go pins agreeing --
    // this is the regression guard, so it must run against the actual
    // go.mod, Dockerfile, live-check.Dockerfile and .gitlab-ci.yml, not
    // just the fixture text above.
    assert.deepEqual(diffGoVersionPins(repositoryPins.goVersionPins), []);
  });

  it("rejects a policy with an unsupported schema version", () => {
    const dir = scratchDir();
    const path = join(dir, "policy.json");
    writeFileSync(path, JSON.stringify({ schemaVersion: 2, ciActions: [], containerImages: [] }), "utf8");
    assert.throws(() => loadPolicy(path), /schemaVersion must be 1/);
  });

  it("rejects a policy missing the ciActions or containerImages arrays", () => {
    const dir = scratchDir();
    const path = join(dir, "policy.json");
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, ciActions: [] }), "utf8");
    assert.throws(() => loadPolicy(path), /ciActions and containerImages/);
  });

  it("reports a missing file rather than an unhandled read error", () => {
    assert.throws(() => loadPolicy("/nonexistent/pins-policy.json"), /is missing/);
  });
});

// #1472 step 3, ruling v2: the attest job takes the verified SBOM from the
// gitlab job as an artifact, so actions/download-artifact joins the pins.
describe("#1472 ruling v2: actions/download-artifact is a reviewed pin", () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  it("is recorded with a 40-hex commit and a reviewedOn date", () => {
    const policy = loadPolicy(join(repoRoot, "supply-chain/pins-policy.json"));
    const entry = policy.ciActions.find((a) => a.name === "actions/download-artifact");
    assert.ok(entry, "no actions/download-artifact entry in supply-chain/pins-policy.json");
    assert.match(entry.commit, /^[0-9a-f]{40}$/);
    assert.match(String(entry.reviewedOn ?? ""), /^\d{4}-\d{2}-\d{2}$/);
  });
  it("node tools/supply-chain/pins-policy.mjs exits 0", () => {
    const r = spawnSync(process.execPath, ["tools/supply-chain/pins-policy.mjs"], { cwd: repoRoot, encoding: "utf8" });
    assert.equal(r.status, 0, `pins-policy.mjs failed:\n${r.stdout}${r.stderr}`);
  });
});

describe("every pin of an action is compared with the policy", () => {
  const OLD = "1111111111111111111111111111111111111111";
  const NEW = "2222222222222222222222222222222222222222";
  const policyFor = (commit, version) => ({
    ciActions: [{ name: "docker/login-action", commit, version }],
    containerImages: [],
  });
  const check = (policy, fileTexts) =>
    diffPolicy(policy, { actionPins: extractActionPins(fileTexts), imagePins: new Map() });

  it("fails and names the file that pins an older commit than the policy records", () => {
    const problems = check(policyFor(NEW, "v4.8.0"), {
      "old.yml": `uses: docker/login-action@${OLD} # v4.7.0\n`,
      "new.yml": `uses: docker/login-action@${NEW} # v4.8.0\n`,
    });
    const named = problems.filter((p) => p.includes("old.yml") && p.includes("docker/login-action"));
    assert.ok(named.length > 0, `no problem names old.yml and docker/login-action: ${JSON.stringify(problems)}`);
    assert.ok(!problems.some((p) => p.includes("new.yml")), "the file on the recorded commit must not be reported");
  });

  it("still passes when two files pin the same recorded commit", () => {
    const problems = check(policyFor(NEW, "v4.8.0"), {
      "a.yml": `uses: docker/login-action@${NEW} # v4.8.0\n`,
      "b.yml": `uses: docker/login-action@${NEW} # v4.8.0\n`,
    });
    assert.deepEqual(problems, []);
  });

  it("the real workflows each pin exactly what the real policy records", () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const policy = loadPolicy(join(repoRoot, "supply-chain/pins-policy.json"));
    const wfDir = join(repoRoot, ".github", "workflows");
    const drift = [];
    for (const entry of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) {
      const file = `.github/workflows/${entry}`;
      const text = readFileSync(join(wfDir, entry), "utf8");
      // One file at a time, so a file cannot hide behind another file's pin.
      for (const problem of check(policy, { [file]: text })) {
        if (/is pinned to|pin comment says|not recorded/.test(problem)) drift.push(`${file}: ${problem}`);
      }
    }
    assert.deepEqual(drift, []);
  });
});

// #1547: a review date passing is a reminder, never a broken build.
describe("overdueReviews", () => {
  const policy = (actions, images = []) => ({ ciActions: actions, containerImages: images });

  it("names an action whose reviewBy is before today, with that date", () => {
    const out = overdueReviews(policy([{ name: "actions/checkout", reviewBy: "2026-11-05" }]), "2026-12-24");
    assert.equal(out.length, 1);
    assert.ok(out[0].includes("actions/checkout") && out[0].includes("2026-11-05"), out[0]);
  });

  it("names an overdue container image too", () => {
    const out = overdueReviews(
      policy([], [{ name: "Alpine tooling", reference: "alpine:3", reviewBy: "2026-01-31" }]),
      "2026-12-24",
    );
    assert.equal(out.length, 1);
    assert.ok(out[0].includes("Alpine tooling") && out[0].includes("2026-01-31"), out[0]);
  });

  it("the day itself is not overdue; the day after is", () => {
    const p = policy([{ name: "a/b", reviewBy: "2026-12-24" }]);
    assert.deepEqual(overdueReviews(p, "2026-12-24"), []);
    assert.deepEqual(overdueReviews(p, "2026-12-23"), []);
    assert.equal(overdueReviews(p, "2026-12-25").length, 1);
  });

  it("returns one string per overdue entry and none for entries not yet due", () => {
    const out = overdueReviews(
      policy(
        [
          { name: "a/old", reviewBy: "2026-01-01" },
          { name: "a/fresh", reviewBy: "2027-01-01" },
        ],
        [{ name: "img-old", reviewBy: "2025-06-30" }],
      ),
      "2026-12-24",
    );
    assert.equal(out.length, 2);
    assert.ok(out.some((m) => m.includes("a/old")));
    assert.ok(out.some((m) => m.includes("img-old")));
    assert.ok(!out.some((m) => m.includes("a/fresh")));
  });

  it("returns one string for an entry with no reviewBy, or one that is not a real date", () => {
    for (const reviewBy of [undefined, "", "soon", "2026-13-01", "2026-02-30", "2026-1-5", 20261105]) {
      const out = overdueReviews(policy([{ name: "a/odd", reviewBy }]), "2026-12-24");
      assert.equal(out.length, 1, `reviewBy ${JSON.stringify(reviewBy)}`);
      assert.ok(out[0].includes("a/odd"), out[0]);
    }
  });

  it("returns nothing for a policy with nothing overdue", () => {
    assert.deepEqual(overdueReviews(policy([{ name: "a/b", reviewBy: "2999-01-01" }]), "2026-12-24"), []);
  });
});

describe("pins-policy.mjs as a command: an overdue review warns and does not fail", () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const withDates = (pick) => {
    const policy = JSON.parse(readFileSync(join(repoRoot, "supply-chain/pins-policy.json"), "utf8"));
    policy.ciActions.forEach((entry, i) => (entry.reviewBy = pick(entry, i)));
    policy.containerImages.forEach((entry) => (entry.reviewBy = "2999-01-01"));
    const path = join(scratchDir(), "policy.json");
    writeFileSync(path, JSON.stringify(policy), "utf8");
    return path;
  };
  const run = (path) =>
    spawnSync(process.execPath, ["tools/supply-chain/pins-policy.mjs", path], { cwd: repoRoot, encoding: "utf8" });

  it("prints a WARNING: line on stderr naming the entry, and exits 0", () => {
    const path = withDates((_, i) => (i === 0 ? "2000-01-01" : "2999-01-01"));
    const first = JSON.parse(readFileSync(path, "utf8")).ciActions[0].name;
    const r = run(path);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^WARNING:/m);
    assert.ok(r.stderr.includes(first) && r.stderr.includes("2000-01-01"), r.stderr);
  });

  it("prints no WARNING: when nothing is overdue", () => {
    const r = run(withDates(() => "2999-01-01"));
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /WARNING:/);
  });
});
