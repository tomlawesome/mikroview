// #1789: a digest signed for another commit must be refused by both GitHub
// workflows before anything is attested. Runs the real `run:` text of every
// step of each workflow's `verify` job after the wait step, with the real
// scripts/ and fake cosign and jq on PATH; nothing reaches a network.
// Run with `node --test tools/supply-chain/image-commit.test.mjs`.
//
// scripts/verify-image-commit.sh reads its evidence with python3, which the
// node:alpine image of lint:supply-chain-pins does not have: there these cases
// are skipped, and scripts/verify-image-commit.test.sh runs this file in
// lint:script-tests, which has it.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseYaml, read, root, scratchDir } from "./test-support.mjs";

const COMMIT = "1".repeat(40);
const OTHER = "2".repeat(40);
const DIGEST = `sha256:${"a".repeat(64)}`;
const IMAGE = "ghcr.io/tomlawesome/mikroview";
const noPython = spawnSync("python3", ["--version"]).status !== 0 && "no python3 here; lint:script-tests runs these";

const envelope = (predicateType, predicate) => JSON.stringify({
  payload: Buffer.from(JSON.stringify({
    _type: "https://in-toto.io/Statement/v0.1",
    predicateType,
    subject: [{ name: IMAGE, digest: { sha256: DIGEST.slice(7) } }],
    predicate,
  })).toString("base64"),
  payloadType: "application/vnd.in-toto+json",
  signatures: [{ sig: "ZmFrZQ==" }],
});
const provenance = (commit, version) => envelope("https://slsa.dev/provenance/v1", {
  buildDefinition: {
    buildType: "https://example.test/build-type",
    externalParameters: version ? { ref: `refs/tags/${version}`, version } : { ref: "refs/heads/preview" },
    resolvedDependencies: [{ uri: "git+https://github.com/tomlawesome/mikroview", digest: { gitCommit: commit } }],
  },
  runDetails: { builder: { id: "https://example.test/builder" } },
});

const workflow = (name) => parseYaml(read(`.github/workflows/${name}`));

function runVerifyJob(name, refName, evidence) {
  const doc = workflow(name);
  const steps = doc.jobs.verify.steps;
  const wait = steps.findIndex((s) => s.id === "wait");
  assert.ok(wait >= 0, "no step with id wait in the verify job");

  const dir = scratchDir("verify-job-");
  const work = join(dir, "work");
  const bin = join(dir, "bin");
  mkdirSync(work);
  mkdirSync(bin);
  cpSync(join(root, "scripts"), join(work, "scripts"), { recursive: true });
  cpSync(join(root, "cosign.pub"), join(work, "cosign.pub"));
  const file = (n, text) => { writeFileSync(join(dir, n), text); return join(dir, n); };
  const stub = (n, text) => { writeFileSync(join(bin, n), text); chmodSync(join(bin, n), 0o755); };
  const log = file("cosign.log", "");
  const sig = file("sig.json", JSON.stringify([{ critical: { type: "https://sigstore.dev/cosign/sign/v1" } }]));
  const sbom = file("sbom.jsonl", `${envelope("https://spdx.dev/Document", { spdxVersion: "SPDX-2.3" })}\n`);
  const prov = file("prov.jsonl", evidence.map((e) => `${e}\n`).join(""));
  stub("cosign", `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$1 $*" in
  "verify "*) cat "${sig}" ;;
  "verify-attestation "*"--type spdxjson"*) cat "${sbom}" ;;
  "verify-attestation "*"--type slsaprovenance1"*)
    if [ ! -s "${prov}" ]; then echo "Error: none of the attestations matched the predicate type" >&2; exit 1; fi
    cat "${prov}" ;;
  *) echo "unstubbed cosign call: $*" >&2; exit 99 ;;
esac
`);
  // jq is not in every CI image; these are the two programs the steps use.
  stub("jq", `#!${process.execPath}
const fs = require("fs");
const [flag, prog, file] = process.argv.slice(2);
const doc = JSON.parse(fs.readFileSync(file ?? 0, "utf8"));
if (flag === "-r" && prog === ".payload") console.log(doc.payload);
else if (flag === "-e" && prog.startsWith(".predicate | select(")) {
  if (!doc.predicate?.spdxVersion) process.exit(4);
  console.log(JSON.stringify(doc.predicate));
} else { console.error("unstubbed jq program: " + prog); process.exit(99); }
`);

  // The expressions a verify step may take, always through env.
  const known = {
    "steps.wait.outputs.digest": DIGEST,
    "steps.wait.outputs.tag": refName,
    "github.sha": COMMIT,
    "github.ref_name": refName,
    "github.repository": "tomlawesome/mikroview",
  };
  const expand = (v) => String(v).replace(/\$\{\{\s*(.*?)\s*\}\}/g, (all, e) => {
    assert.ok(e in known, `test knows no value for ${all}`);
    return known[e];
  });
  const envOf = (m) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, expand(v)]));

  let output = "";
  let status = 0;
  for (const step of steps.slice(wait + 1).filter((s) => s.run)) {
    assert.ok(!step["continue-on-error"] && !step.if, `step "${step.name}" can be skipped or ignored`);
    assert.doesNotMatch(step.run, /\$\{\{/, `step "${step.name}" puts an expression into the shell text`);
    const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", file("step.sh", step.run)], {
      cwd: work,
      encoding: "utf8",
      timeout: 30000,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_SHA: COMMIT,
        GITHUB_REF_NAME: refName,
        GITHUB_REPOSITORY: "tomlawesome/mikroview",
        GITHUB_OUTPUT: file("out", ""),
        ...envOf(doc.env),
        ...envOf(doc.jobs.verify.env),
        ...envOf(step.env),
      },
    });
    output += r.stdout + r.stderr;
    status = r.status;
    if (status !== 0) break;
  }
  return { status, output, cosign: readFileSync(log, "utf8"), sbom: existsSync(join(work, "image.spdx.json")) };
}

const cases = [
  {
    name: "publish-from-gitlab.yml",
    refName: "preview",
    good: provenance(COMMIT),
    bad: {
      "signed for another commit": [provenance(OTHER)],
      "signed for this commit as a release": [provenance(COMMIT, "v1.2.3")],
      "with no provenance": [],
    },
  },
  {
    name: "release-on-tag.yml",
    refName: "v1.2.3",
    good: provenance(COMMIT, "v1.2.3"),
    bad: {
      "signed for another commit": [provenance(OTHER, "v1.2.3")],
      "signed for this commit as another version": [provenance(COMMIT, "v1.2.4")],
      "signed for this commit as a preview only": [provenance(COMMIT)],
      "with this commit and this version in different attestations": [provenance(COMMIT), provenance(OTHER, "v1.2.3")],
      "with no provenance": [],
    },
  },
];

for (const { name, refName, good, bad } of cases) {
  describe(`#1789 ${name}: the verify job ties the digest to the commit`, { skip: noPython }, () => {
    it("passes a digest whose provenance names this commit, also beside another's", () => {
      for (const evidence of [[good], [provenance(OTHER), good]]) {
        const r = runVerifyJob(name, refName, evidence);
        assert.equal(r.status, 0, r.output);
        assert.match(r.cosign, new RegExp(`^verify-attestation .*--type slsaprovenance1 ${IMAGE}@${DIGEST}$`, "m"),
          "the provenance of the resolved digest was never checked");
        assert.ok(r.sbom, "the verified SBOM was not written");
      }
    });
    for (const [label, evidence] of Object.entries(bad)) {
      it(`refuses a digest ${label}`, () => {
        const r = runVerifyJob(name, refName, evidence);
        assert.notEqual(r.status, 0, `the verify job accepted a digest ${label}`);
        assert.notEqual(r.status, 99, r.output);
        assert.match(r.output, /^::error::/m);
      });
    }
  });
  it(`#1789 ${name}: every job that attests waits for the verify job`, () => {
    const attesting = Object.entries(workflow(name).jobs)
      .filter(([, j]) => (j.steps ?? []).some((s) => /^actions\/attest@/.test(s.uses ?? "")));
    assert.ok(attesting.length > 0, "no job attests");
    for (const [n, j] of attesting) {
      assert.notEqual(n, "verify", "the verify job attests");
      assert.ok([j.needs].flat().includes("verify"), `${n} does not need verify`);
      assert.ok(!j.if, `${n} has an if: that could run it after a failed verify`);
    }
  });
}
