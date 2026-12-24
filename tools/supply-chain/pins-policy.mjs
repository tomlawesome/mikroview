// Checks supply-chain/pins-policy.json against what is actually pinned in
// .github/workflows/*.yml, the Dockerfile and .gitlab-ci.yml (#711).
//
// An immutable commit SHA only proves a reference cannot move on its own;
// it says nothing about whether a human ever read what that commit
// contains, or when. This script is the audit half of that record: it
// fails when a pin appears in the repository that the policy does not
// know about, when a pin the policy records has drifted (a different
// commit or a different `# vX.Y.Z` comment on a `uses:` line, or a
// container tag that no longer matches), or when the policy still lists
// a pin that has since been removed. It does not judge licences or
// vulnerabilities -- supply-chain/licence-policy.yml and the
// govulncheck/npm-audit/trivy-fs jobs already do that.
//
// Deliberately conservative about "what counts as a pin": a GitHub Action
// only counts if pinned to a full 40-character commit SHA (the form
// testing-and-ci's pinning rule requires); a container image counts
// whatever reference the Dockerfile or .gitlab-ci.yml actually names (the
// Dockerfile FROM lines stay on tags, docs/decisions/base-images-on-tags.md;
// .gitlab-ci.yml images carry an @sha256 digest since #1615), since this
// script checks the review record against reality, not a stricter policy.
//
// #1312: the Go toolchain is also pinned several separate times -- go.mod's
// `go` directive, Dockerfile's `FROM golang:X-alpine`, live-check.Dockerfile's
// `ARG GO_VERSION=X`, every `image: golang:X` in .gitlab-ci.yml, and (#1356)
// every `actions/setup-go` `go-version:` in .github/workflows/*.yml -- and
// nothing tied them together, so CI floated on a patch the shipped image
// never saw. This script additionally fails when those disagree,
// independently of the policy-vs-reality check above.

import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

// --- policy -----------------------------------------------------------

export function loadPolicy(path) {
  const absolute = isAbsolute(path) ? path : resolve(repositoryRoot, path);
  let raw;
  try {
    raw = readFileSync(absolute, "utf8");
  } catch {
    throw new Error(`supply-chain pins policy is missing: ${path}`);
  }
  const policy = JSON.parse(raw);
  if (policy.schemaVersion !== 1) {
    throw new Error("supply-chain pins policy schemaVersion must be 1.");
  }
  if (!Array.isArray(policy.ciActions) || !Array.isArray(policy.containerImages)) {
    throw new Error("supply-chain pins policy must have ciActions and containerImages arrays.");
  }
  return policy;
}

// --- extraction from the actual pins --------------------------------

const ACTION_PIN = /uses:\s*([^\s@]+)@([0-9a-f]{40})(?:\s*#\s*(\S+))?/;

/**
 * Scans workflow YAML text for `uses: name@sha # version` pins. Returns a
 * map keyed by the action name (the exact string before `@`, so
 * `github/codeql-action/analyze` and `github/codeql-action/init` are
 * tracked separately -- they are different actions that happen to share a
 * commit).
 */
export function extractActionPins(fileTexts) {
  const pins = new Map();
  for (const [file, text] of Object.entries(fileTexts)) {
    for (const line of text.split("\n")) {
      const match = ACTION_PIN.exec(line);
      if (!match) continue;
      const [, name, commit, version] = match;
      if (!pins.has(name)) {
        const entry = { commit, version, locations: new Set() };
        // Every file's own pin, not just the first one seen: two files can pin
        // the same action to different commits, and keeping only the first
        // let a stale pin in a later file pass unchecked. Non-enumerable so
        // the entry's public shape ({commit, version, locations}) is unchanged.
        Object.defineProperty(entry, "pinsByFile", { value: [] });
        pins.set(name, entry);
      }
      pins.get(name).locations.add(file);
      const byFile = pins.get(name).pinsByFile;
      if (!byFile.some((p) => p.file === file && p.commit === commit && p.version === version)) {
        byFile.push({ file, commit, version });
      }
    }
  }
  return pins;
}

const DOCKERFILE_FROM = /^\s*FROM\s+(\S+)/i;
const IMAGE_INLINE = /^\s*image:\s*(\S+)\s*$/;
const IMAGE_BLOCK_START = /^\s*image:\s*$/;
const IMAGE_BLOCK_NAME = /^\s*name:\s*(\S+)\s*$/;
const SERVICE_NAME = /^\s*-\s*name:\s*(\S+)\s*$/;

/**
 * Scans a Dockerfile for FROM lines and a GitLab CI YAML file for `image:`
 * pins -- both the one-line form (`image: tag`) and the block form
 * (`image:` / `name: tag` / `entrypoint: [...]`) -- plus service
 * containers (`services: - name: tag`), matched directly on the `- name:`
 * shape rather than by tracking indentation: nothing else in
 * .gitlab-ci.yml uses that shape (a job's own top-level `name:` is never
 * list-prefixed with `-`). Returns a map keyed by the exact image
 * reference string, to the set of files it was found in.
 */
export function extractImagePins({ dockerfile, gitlabCi }) {
  const pins = new Map();
  const record = (reference, file) => {
    if (!pins.has(reference)) pins.set(reference, new Set());
    pins.get(reference).add(file);
  };

  if (dockerfile !== undefined) {
    for (const line of dockerfile.text.split("\n")) {
      const match = DOCKERFILE_FROM.exec(line);
      if (match) record(match[1], dockerfile.file);
    }
  }

  if (gitlabCi !== undefined) {
    const lines = gitlabCi.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const inline = IMAGE_INLINE.exec(lines[i]);
      if (inline) {
        record(inline[1], gitlabCi.file);
        continue;
      }
      if (IMAGE_BLOCK_START.test(lines[i])) {
        const next = lines[i + 1] ?? "";
        const blockName = IMAGE_BLOCK_NAME.exec(next);
        if (blockName) record(blockName[1], gitlabCi.file);
        continue;
      }
      const service = SERVICE_NAME.exec(lines[i]);
      if (service) record(service[1], gitlabCi.file);
    }
  }

  return pins;
}

const GO_MOD_DIRECTIVE = /^go\s+(\d+\.\d+(?:\.\d+)?)\s*$/m;
const DOCKERFILE_GOLANG_FROM = /^\s*FROM\s+golang:(\d+\.\d+(?:\.\d+)?)(?:-\S+)?/im;
const GO_VERSION_ARG = /^\s*ARG\s+GO_VERSION=(\d+\.\d+(?:\.\d+)?)\s*$/m;
const GITLAB_GOLANG_IMAGE = /image:\s*golang:(\d+\.\d+(?:\.\d+)?)\b/g;
const WORKFLOW_GO_VERSION = /^\s*go-version:\s*['"]?(\d+\.\d+(?:\.\d+)?)['"]?\s*$/;

/**
 * Reads the Go toolchain version named in each of the places that name
 * one (#1312, plus GitHub workflows since #1356): go.mod's `go`
 * directive, the Dockerfile's golang base image, live-check.Dockerfile's
 * checksummed-tarball ARG, every `image: golang:X` in .gitlab-ci.yml, and
 * every `actions/setup-go` `go-version:` in .github/workflows/*.yml.
 * Returns a map from a short label to the version string found there --
 * one entry per matching line, distinctly labelled, so two differing CI
 * jobs are both reported rather than one silently winning.
 */
export function extractGoVersionPins({ goMod, dockerfile, liveCheckDockerfile, gitlabCi, workflows }) {
  const pins = new Map();

  if (goMod !== undefined) {
    const match = GO_MOD_DIRECTIVE.exec(goMod.text);
    if (match) pins.set(`${goMod.file} (go directive)`, match[1]);
  }
  if (dockerfile !== undefined) {
    const match = DOCKERFILE_GOLANG_FROM.exec(dockerfile.text);
    if (match) pins.set(`${dockerfile.file} (FROM golang)`, match[1]);
  }
  if (liveCheckDockerfile !== undefined) {
    const match = GO_VERSION_ARG.exec(liveCheckDockerfile.text);
    if (match) pins.set(`${liveCheckDockerfile.file} (GO_VERSION ARG)`, match[1]);
  }
  if (gitlabCi !== undefined) {
    const lines = gitlabCi.text.split("\n");
    lines.forEach((line, index) => {
      GITLAB_GOLANG_IMAGE.lastIndex = 0;
      const match = GITLAB_GOLANG_IMAGE.exec(line);
      if (match) pins.set(`${gitlabCi.file}:${index + 1}`, match[1]);
    });
  }
  if (workflows !== undefined) {
    for (const [file, text] of Object.entries(workflows)) {
      const lines = text.split("\n");
      lines.forEach((line, index) => {
        const match = WORKFLOW_GO_VERSION.exec(line);
        if (match) pins.set(`${file}:${index + 1}`, match[1]);
      });
    }
  }

  return pins;
}

/**
 * Fails when the Go versions collected by extractGoVersionPins disagree.
 * Two-component versions (a floating `image: golang:1.27`) are treated
 * as distinct from any three-component patch -- the whole point of
 * #1312 is that a floating minor tag can silently resolve to a patch
 * nothing else in the repository names.
 */
export function diffGoVersionPins(pins) {
  const versions = new Set(pins.values());
  if (versions.size <= 1) return [];
  const detail = [...pins.entries()].map(([label, version]) => `${label}=${version}`).join(", ");
  return [`Go toolchain versions disagree across the repository: ${detail}`];
}

const GO_MOD_TOOLCHAIN = /^toolchain\s+go(\d+\.\d+\.\d+)\s*$/m;
const GO_SHA256_ARG = /^\s*ARG\s+GO_SHA256=([0-9a-f]{64})\s*$/m;
const GO_VERSION_LITERAL = /\b(?:go)?\d+\.\d+\.\d+\b/;
export const GO_SUMS_FILE = "scripts/ci/go-sha256.txt";
export const INSTALL_GO_SCRIPT = "scripts/ci/install-go.sh";

/**
 * #1526, #1615: the Go tarball the CI jobs install is checked against one
 * committed sha256 (scripts/ci/go-sha256.txt) by scripts/ci/install-go.sh,
 * which takes the version from go.mod. Returns problems when:
 *  - go.mod's version (its `toolchain` line, else its `go` line) has no
 *    64-hex line for `go<version>.linux-amd64.tar.gz` in the checksum file,
 *    so a version edit without the checksum fails here;
 *  - live-check.Dockerfile's GO_SHA256 is not that same checksum;
 *  - install-go.sh is missing, names a Go version itself, or does not read
 *    go.mod and the checksum file;
 *  - .gitlab-ci.yml still downloads a Go tarball inline instead of calling
 *    install-go.sh.
 * Each input is `{file, text}` or undefined (not present in this tree).
 */
export function diffGoToolchainChecksum({ goMod, sums, liveCheckDockerfile, installScript, gitlabCi, extraGitlabCi = [] }) {
  const problems = [];
  if (goMod === undefined) return problems;
  const version = (GO_MOD_TOOLCHAIN.exec(goMod.text) ?? GO_MOD_DIRECTIVE.exec(goMod.text))?.[1];
  if (version === undefined || version.split(".").length !== 3) {
    problems.push(`${goMod.file} names no full Go version (X.Y.Z) in a toolchain or go line, so the tarball checksum cannot be looked up`);
    return problems;
  }
  const tarball = `go${version}.linux-amd64.tar.gz`;
  let expected;
  if (sums === undefined) {
    problems.push(`${GO_SUMS_FILE} is missing: install-go.sh has no checksum for ${tarball}`);
  } else {
    for (const line of sums.text.split("\n")) {
      const match = /^([0-9a-f]{64})\s+(\S+)\s*$/.exec(line);
      if (match && match[2] === tarball) expected = match[1];
    }
    if (expected === undefined) {
      problems.push(
        `${sums.file} has no sha256 line for ${tarball} (go.mod says Go ${version}); copy it from https://go.dev/dl/ when go.mod changes`,
      );
    }
  }
  if (liveCheckDockerfile !== undefined && expected !== undefined) {
    const arg = GO_SHA256_ARG.exec(liveCheckDockerfile.text)?.[1];
    if (arg !== expected) {
      problems.push(
        `${liveCheckDockerfile.file} GO_SHA256 (${arg ?? "none"}) is not the checksum ${sums.file} records for ${tarball} (${expected})`,
      );
    }
  }
  if (installScript === undefined) {
    problems.push(`${INSTALL_GO_SCRIPT} is missing`);
  } else {
    const code = installScript.text.split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
    if (GO_VERSION_LITERAL.test(code)) {
      problems.push(`${installScript.file} names a Go version itself; the version belongs in go.mod only`);
    }
    if (!code.includes("go.mod") || !code.includes("go-sha256.txt")) {
      problems.push(`${installScript.file} must read the version from go.mod and the checksum from go-sha256.txt`);
    }
    if (!/sha256sum/.test(code)) {
      problems.push(`${installScript.file} does not check the tarball with sha256sum`);
    }
  }
  for (const ci of [gitlabCi, ...extraGitlabCi]) {
    if (ci === undefined) continue;
    ci.text.split("\n").forEach((line, index) => {
      if (/^\s*#/.test(line)) return;
      if (/go\.dev\/dl/.test(line)) {
        problems.push(`${ci.file}:${index + 1} downloads a Go tarball inline; call ${INSTALL_GO_SCRIPT} instead`);
      }
    });
  }
  return problems;
}

/**
 * The files a GitLab CI file brings in with `include: - local: /path` (#1775:
 * ci/chunks-jobs.yml holds jobs that used to be in .gitlab-ci.yml). Their
 * `image:` lines and Go downloads count as the main file's own. One level, in
 * order of appearance; project and remote includes are not files of this tree.
 */
export function localIncludes(text) {
  const found = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(?:-\s*)?local:\s*['"]?\/?([^'"\s#]+)/.exec(line);
    if (match && !found.includes(match[1])) found.push(match[1]);
  }
  return found;
}

function readIfExists(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export function collectRepositoryPins(root = repositoryRoot) {
  const workflowsDir = join(root, ".github", "workflows");
  const fileTexts = {};
  let entries = [];
  try {
    entries = readdirSync(workflowsDir);
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.endsWith(".yml") && !entry.endsWith(".yaml")) continue;
    const relative = `.github/workflows/${entry}`;
    fileTexts[relative] = readFileSync(join(workflowsDir, entry), "utf8");
  }

  const dockerfileText = readIfExists(join(root, "Dockerfile"));
  const liveCheckDockerfileText = readIfExists(join(root, "live-check.Dockerfile"));
  const gitlabCiText = readIfExists(join(root, ".gitlab-ci.yml"));
  const goModText = readIfExists(join(root, "go.mod"));
  const extraGitlabCi = [];
  for (const file of gitlabCiText === undefined ? [] : localIncludes(gitlabCiText)) {
    const text = readIfExists(join(root, file));
    // A listed include that is not there is GitLab's error to give; no pins to read.
    if (text !== undefined) extraGitlabCi.push({ file, text });
  }

  const imagePins = extractImagePins({
    dockerfile: dockerfileText === undefined ? undefined : { file: "Dockerfile", text: dockerfileText },
    gitlabCi: gitlabCiText === undefined ? undefined : { file: ".gitlab-ci.yml", text: gitlabCiText },
  });
  for (const ci of extraGitlabCi) {
    for (const [reference, locations] of extractImagePins({ gitlabCi: ci })) {
      if (!imagePins.has(reference)) imagePins.set(reference, new Set());
      for (const location of locations) imagePins.get(reference).add(location);
    }
  }

  // Every other *.Dockerfile at the repo root -- live-check.Dockerfile (the
  // gate image, #1004) and ci-tools-signing.Dockerfile (the signing jobs'
  // tools image, #1613) -- has its own FROM line. extractImagePins only
  // takes one `dockerfile` argument, so each is scanned as a further pass
  // and merged in, rather than reshaping that function's signature (#1078).
  let rootEntries;
  try {
    rootEntries = readdirSync(root);
  } catch {
    rootEntries = [];
  }
  for (const entry of rootEntries.filter((e) => e.endsWith(".Dockerfile")).sort()) {
    const text = readIfExists(join(root, entry));
    if (text === undefined) continue;
    const extraPins = extractImagePins({ dockerfile: { file: entry, text } });
    for (const [reference, locations] of extraPins) {
      if (!imagePins.has(reference)) imagePins.set(reference, new Set());
      for (const location of locations) imagePins.get(reference).add(location);
    }
  }

  const goVersionPins = extractGoVersionPins({
    goMod: goModText === undefined ? undefined : { file: "go.mod", text: goModText },
    dockerfile: dockerfileText === undefined ? undefined : { file: "Dockerfile", text: dockerfileText },
    liveCheckDockerfile:
      liveCheckDockerfileText === undefined ? undefined : { file: "live-check.Dockerfile", text: liveCheckDockerfileText },
    gitlabCi: gitlabCiText === undefined ? undefined : { file: ".gitlab-ci.yml", text: gitlabCiText },
    workflows: fileTexts,
  });
  for (const ci of extraGitlabCi) {
    for (const [label, version] of extractGoVersionPins({ gitlabCi: ci })) goVersionPins.set(label, version);
  }

  const present = (file, text) => (text === undefined ? undefined : { file, text });
  const goChecksumInputs = {
    goMod: present("go.mod", goModText),
    sums: present(GO_SUMS_FILE, readIfExists(join(root, GO_SUMS_FILE))),
    liveCheckDockerfile: present("live-check.Dockerfile", liveCheckDockerfileText),
    installScript: present(INSTALL_GO_SCRIPT, readIfExists(join(root, INSTALL_GO_SCRIPT))),
    gitlabCi: present(".gitlab-ci.yml", gitlabCiText),
    extraGitlabCi,
  };

  return {
    actionPins: extractActionPins(fileTexts),
    imagePins,
    goVersionPins,
    goChecksumInputs,
  };
}

// --- comparison ---------------------------------------------------------

/**
 * Compares the pins actually found in the repository against the policy.
 * Returns a list of human-readable problem strings; an empty list means
 * the policy matches reality.
 */
export function diffPolicy(policy, { actionPins, imagePins }) {
  const problems = [];

  const policyActions = new Map(policy.ciActions.map((entry) => [entry.name, entry]));
  for (const [name, found] of actionPins) {
    const recorded = policyActions.get(name);
    if (!recorded) {
      problems.push(`ci action pinned but not recorded in the policy: ${name}@${found.commit}`);
      continue;
    }
    // Compare each file's pin, so a mismatch names the file it is in; an
    // entry built by hand without pinsByFile is checked as a single pin.
    const perFile = found.pinsByFile ?? [{ commit: found.commit, version: found.version }];
    for (const pin of perFile) {
      const where = pin.file === undefined ? "" : ` in ${pin.file}`;
      if (recorded.commit !== pin.commit) {
        problems.push(
          `ci action ${name}${where} is pinned to ${pin.commit} but the policy records ${recorded.commit}`,
        );
      }
      if (pin.version !== undefined && recorded.version !== pin.version) {
        problems.push(
          `ci action ${name}${where} pin comment says ${pin.version} but the policy records ${recorded.version}`,
        );
      }
    }
  }
  for (const name of policyActions.keys()) {
    if (!actionPins.has(name)) {
      problems.push(`policy records a ci action no longer pinned anywhere: ${name}`);
    }
  }

  const policyImages = new Map(policy.containerImages.map((entry) => [entry.reference, entry]));
  for (const reference of imagePins.keys()) {
    if (!policyImages.has(reference)) {
      problems.push(`container image pinned but not recorded in the policy: ${reference}`);
    }
  }
  for (const reference of policyImages.keys()) {
    if (!imagePins.has(reference)) {
      problems.push(`policy records a container image no longer pinned anywhere: ${reference}`);
    }
  }

  return problems;
}

/**
 * The entries whose review is overdue: reviewBy before `today`
 * ("YYYY-MM-DD"), missing, or not a date (#1547). Reported as a warning and
 * never a failure, so that no build breaks because a day went by.
 */
export function overdueReviews(policy, today) {
  const overdue = [];
  for (const entry of [...policy.ciActions, ...policy.containerImages]) {
    const by = entry.reviewBy;
    if (!isDate(by)) overdue.push(`${entry.name}: reviewBy is not a date (${by ?? "missing"})`);
    else if (by < today) overdue.push(`${entry.name}: review was due by ${by}`);
  }
  return overdue;
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function runCli() {
  const policyPath = process.argv[2] ?? "supply-chain/pins-policy.json";
  const policy = loadPolicy(policyPath);
  const overdue = overdueReviews(policy, new Date().toISOString().slice(0, 10));
  if (overdue.length > 0) {
    process.stderr.write(
      `WARNING: ${overdue.length} pin review(s) overdue:\n` + overdue.map((o) => `  - ${o}\n`).join(""),
    );
  }
  const { actionPins, imagePins, goVersionPins, goChecksumInputs } = collectRepositoryPins();
  const problems = [
    ...diffPolicy(policy, { actionPins, imagePins }),
    ...diffGoVersionPins(goVersionPins),
    ...diffGoToolchainChecksum(goChecksumInputs),
  ];
  if (problems.length > 0) {
    process.stderr.write(
      `Supply-chain pins policy is out of date (${problems.length} problem(s)):\n` +
        problems.map((p) => `  - ${p}\n`).join(""),
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `Supply-chain pins policy matches the repository: ${policy.ciActions.length} ci action(s), ` +
      `${policy.containerImages.length} container image(s), Go toolchain agrees at ` +
      `${[...new Set(goVersionPins.values())].join(", ")} across ${goVersionPins.size} location(s).\n`,
  );
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    runCli();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Supply-chain pins check failed."}\n`);
    process.exitCode = 1;
  }
}
