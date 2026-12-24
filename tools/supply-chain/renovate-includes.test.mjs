// #1775: .gitlab-ci.yml brings ci/chunks-jobs.yml in with a local include, and
// the Go chunks' golang image pin lives there. Renovate's gitlabci manager must
// be told about every such file, or a bump of that pin goes quiet. Reads the
// real renovate.json and .gitlab-ci.yml, same node:test style as the others.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { localIncludes } from "./pins-policy.mjs";
import { read } from "./test-support.mjs";

const renovate = JSON.parse(read("renovate.json"));
const patterns = (renovate.gitlabci?.managerFilePatterns ?? []).map((p) => {
  const m = /^\/(.*)\/$/.exec(p);
  assert.ok(m, `not a /regex/ pattern: ${p}`);
  return new RegExp(m[1]);
});
const matched = (file) => patterns.some((re) => re.test(file));

describe("renovate.json gitlabci file patterns (#1775)", () => {
  it("still match .gitlab-ci.yml", () => {
    assert.ok(matched(".gitlab-ci.yml"));
  });

  it("match every file .gitlab-ci.yml includes locally", () => {
    const included = localIncludes(read(".gitlab-ci.yml"));
    assert.ok(included.includes("ci/chunks-jobs.yml"), "the chunks' jobs file is no longer included");
    for (const file of included) assert.ok(matched(file), `${file} is included but Renovate's gitlabci manager is not told to read it`);
  });

  it("do not match the manifest, which names no image", () => {
    assert.ok(!matched("ci/chunks-manifest.yml"));
  });
});
