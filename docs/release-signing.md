# Release signing: two independent signatures

A release digest carries **two** signatures, both on GHCR. GitLab makes the
key-based one, and pushes the digest there (#1563); GitHub verifies it before
it attests anything or countersigns. A consumer on GHCR can check both
(`SECURITY.md`). Two signatures made from one place would be one signature,
because whoever can drive the first can drive the second.

- **GitLab, automatic, key-based.** `sign:release-digest` on every
  publishing pipeline -- a push to `preview` and a `v*` tag (#1472) --
  running on the dedicated `mikroview-signing` runner, signs the digest
  `publish:image` pushed, with a private key that exists only on that
  runner's host, and attests the image's SPDX SBOM to the same digest.
  The logic is `scripts/sign-release-digest.sh`, not the YAML.
- **GitHub, manual, keyless.** `.github/workflows/countersign.yml`,
  `workflow_dispatch` only. It verifies the key-based signature against the
  committed `cosign.pub` first and refuses on mismatch, absence, ambiguity or
  expiry. Requiring the owner's own GitHub login is the point: a bad release
  then needs two independent compromises on two hosts.

The public half is `cosign.pub` at the repository root. Its SHA-256 is
`48e61cd6732d65274276aeb12bace438c495c4a02911178cafd5cf59d67b8284`.

## What is signed: the digest GitLab built (#1472)

GitLab builds the image once and every later job handles that build's bytes
(build once, test the built bytes, promote by digest; orbit's shape). On a
push to `preview` or a `v*` tag:

1. `build:image` builds it (`VERSION` = `preview:<short sha>` or the tag) and
   saves `image.tar`.
2. `test:container`, `security:trivy-image` and, on a tag,
   `release:check-version` (tag equals `v<VERSION>`, binary reports the tag)
   all run on that tar. `security:trivy-image` writes `image.spdx.json`.
3. `publish:image` pushes it to `registry.tomlawson.io/ai/mikroview:sha-<commit>`,
   pulls the digest back to prove it is the tested image, and records it in
   `.mv-supply-chain/gitlab-tested-image.json` (90-day artifact).
4. `sign:release-digest` signs that recorded digest and attests the SBOM to
   it (`cosign attest --type spdxjson`). It refuses evidence for another
   repository or commit, a missing SBOM, a digest the registry does not
   confirm, and a multi-platform image.
5. `publish:channel` verifies the key-based signature against `cosign.pub`
   (`scripts/verify-release-signature.sh`) and only then names the digest
   `:preview` or `:vX.Y.Z`, registry-side, re-reading the digest afterwards.
6. On a tag, `record:upgrade-fixture` records the fixture from that digest.

`publish:channel` does not move `:preview` or `:vX.Y.Z` before the signature
verifies, but that is ordering, not protection. **The GitLab registry's
channel tags are internal:** any job token with push access, a merge-request
job's included, can push or move a tag there, so a tag in that registry proves
nothing on its own. Operators pull from GHCR, never from here. `publish:ghcr`
copies only the recorded, signed digest to GHCR and signs it there, and GitHub
attests it only after that key-based signature verifies on GHCR (below); that
check is what operators rely on.
Preview images are signed as well as releases (owner, #1472).

`publish:channel` holds the `publish-channel` resource group, so two
publishing pipelines never retag at once. GitLab does not run that group's
jobs in pipeline order, so a preview push also checks that its commit is still
`preview`'s head (`git ls-remote`). When a newer push has superseded it, the
job leaves `:preview` alone and still passes, so `publish:ghcr` runs and copies
`preview-<short7>`, which GitHub is waiting for. If the head cannot be read,
the job fails and publishes nothing. That is how an older pipeline is kept from
rolling `:preview` back. Tags skip the check: a tag names one commit for good.
`latest` is not a GitLab registry tag: it stays GHCR's, moved by GitLab's `publish:ghcr` job on the highest
release tag (below).

To check an image in the GitLab registry by hand (registry login needed):

```sh
cosign verify --key cosign.pub registry.tomlawson.io/ai/mikroview@<digest>
cosign verify-attestation --key cosign.pub --type spdxjson \
  registry.tomlawson.io/ai/mikroview@<digest>
```

## How the digest reaches GHCR (#1563)

GitLab pushes it. GitHub's hosted runners are geo-blocked from the owner's
GitLab (owner, 2026-11-25), so since #1563 nothing on GitHub reads
`gitlab.tomlawson.io` or `registry.tomlawson.io`. The pattern: push from the
trusted side; the signed evidence travels with the digest; verify at the
destination.

`publish:ghcr` (`scripts/publish-ghcr.sh`) runs on the signing runner after
`publish:channel`, on a push to `preview` or a `v*` tag only. It refuses,
writing nothing, if the evidence, the SBOM, the key or the push token is
missing. The push token is the file `ghcr-token` next to `cosign.key` in the
signing runner's read-only mount (#1569); there is no CI/CD variable. Then it:

1. logs in to `ghcr.io` with that token, piped on stdin -- never on a command
   line or in the log -- and logs out again when it finishes, whether it
   succeeded or failed;
2. copies the recorded digest, by digest, to `ghcr.io/tomlawesome/mikroview`
   with `docker buildx imagetools create --prefer-index=false`, so the GHCR
   digest is the GitLab digest, under its immutable tag: `preview-<short7>`
   or `vX.Y.Z`. It is read back and must resolve to the recorded digest;
3. signs the GHCR digest with the fenced key, attests its
   [build provenance](#build-provenance), then attests the SPDX SBOM. An
   existing signature or SBOM attestation that verifies is left alone, as
   `sign:release-digest` does in the GitLab registry. Existing provenance is
   left alone only if it names this same commit and version;
4. only then moves the floating tag, read back the same way: `preview` while
   the commit is still `preview`'s head, or `latest` when the tag is the
   highest `vX.Y.Z`. The job reads the head and the tag list with
   `git ls-remote`, the job token in a header rather than the URL; the
   `publish-ghcr` resource group runs one at a time.

`.github/workflows/publish-from-gitlab.yml` (a push to `preview`) and
`.github/workflows/release-on-tag.yml` (a `v*` tag) build and tag nothing.
Each waits, bounded at two hours, for `preview-<short7>` or `vX.Y.Z` to
resolve on GHCR to one image manifest carrying its attestation; verifies on
that GHCR digest, against `cosign.pub`, exactly one key-based signature
(`scripts/verify-release-signature.sh`) and exactly one SPDX attestation,
whose predicate becomes the SBOM GitHub attests; checks that the digest was
built from the commit it is running for (`scripts/verify-image-commit.sh`,
below); then attests provenance and that SBOM (`actions/attest`) and verifies
both with `gh attestation verify`.

`countersign.yml` verifies the key-based signature and SBOM attestation on
the GHCR digest, adds the keyless signature there and verifies it.
`preview` and `latest` never name a digest that is not signed and attested on
GHCR: a copy, signature or attestation that fails stops `publish:ghcr` before
step 4, so they keep their previous digest. Re-run the job, then the GitHub
workflow. The old `docker.yml` was deleted (#1482) after two preview
publishes and one release went through this path.

Owner steps, none of which an assistant can do:

- create a GitHub classic personal access token with only `write:packages`
  (GHCR accepts only classic tokens), fresh, never an old value;
- store it on the signing runner host as `/etc/mikroview-signing/ghcr-token`,
  next to `cosign.key` (see "Owner-only setup on the runner host"). It is not
  a CI/CD variable; if a `GHCR_PUSH_TOKEN` CI/CD variable was added earlier,
  delete it: nothing reads it;
- after the first good release through this path, delete the GitHub secrets
  `GITLAB_READ_TOKEN_NAME` and `GITLAB_READ_TOKEN`, and revoke the GitLab
  read-only project access token they held: nothing reads them any more;
- if the `GHCR_PUBLISH_TOKEN` CI/CD variable from before #1472 is still
  there, delete it: nothing reads it;
- check the registry cleanup policy keeps `sha-*` for 7 days and `v*` and
  `preview` for good, and keeps `sha256-[0-9a-f]{64}.*` (signatures and
  attestations) for as long as the digests they sign.

## Build provenance

A signature says GitLab signed a digest. It does not say which commit the
digest came from, so a signed digest could be offered under another commit's
or another release's tag (#1789). `publish:ghcr` therefore attests SLSA v1 build
provenance to the GHCR digest with the same key
(`cosign attest --type slsaprovenance1`). It says:

- `buildDefinition.buildType`: the address of this section;
- `buildDefinition.externalParameters`: `ref`, which is `refs/heads/preview`
  or `refs/tags/vX.Y.Z`, and on a tag only, `version`, which is `vX.Y.Z`;
- `buildDefinition.resolvedDependencies`: one entry, this repository
  (`git+https://github.com/tomlawesome/mikroview`) with the full commit as
  `gitCommit`;
- `runDetails.builder.id`: the GitLab project.

The order is signature, provenance, SBOM, floating tag. The GitHub workflows
wait for the SBOM, so once they start checking, the provenance is there too.
If the provenance cannot be attested, the job stops before the SBOM and the
floating tag.

Each build puts its commit in an image label, so two commits do not normally
build the same digest. If they ever did, the digest would carry provenance for
both. The check passes if one attestation has everything right by
itself: this digest, this repository, this commit and this version. Without a
version it accepts only provenance that carries none, so a release's evidence
does not pass for a preview. It refuses if any verified attestation cannot be
read.

To run the check by hand, from a checkout of this repository (cosign and
python3 needed):

```sh
# a preview
scripts/verify-image-commit.sh ghcr.io/tomlawesome/mikroview@sha256:<digest> <40-hex commit>
# a release
scripts/verify-image-commit.sh ghcr.io/tomlawesome/mikroview@sha256:<digest> \
  "$(git rev-parse 'vX.Y.Z^{commit}')" vX.Y.Z
```

An image published before this check existed (v0.9.0 and earlier) has no such
provenance, so the script refuses it. Re-running its old GitHub workflow does
not make this check: GitHub runs the workflow as it was at that commit.

## The signature goes in the transparency log

`scripts/sign-release-digest.sh` does **not** pass `--tlog-upload=false`,
unlike orbit's key-based signing. `cosign verify --key` requires a log entry
by default, so a signature without one would fail the publish workflows' and
the countersignature's verify steps and the command SECURITY.md hands anyone
checking a GHCR digest.

`scripts/publish-ghcr.sh` signs the same way on GHCR. The Rekor entries are
the signatures' public record: they show each was made, and they outlive
either registry's retention.

## The job needs no Docker daemon

`docker buildx imagetools inspect` and `docker login` are registry
operations the CLI performs itself over HTTPS; cosign talks to the registry
directly too. The job reads `publish:image`'s evidence, so it never pulls or
loads the image. Verified against a real
GHCR tag with `DOCKER_HOST` pointed at a socket that does not exist
(2026-09-22), and it is the same shape orbit's `sign_evidence` job uses.

So **no Docker socket is mounted into the signing job, and none should be.**
The signing runner is the better-protected half of the pair; handing it
daemon access to earn a digest lookup would be a poor trade.

## The signing tools image (#1613)

`sign:release-digest` and `publish:ghcr` hold the cosign key and the GHCR
token, so they install nothing while they run. Their tools (bash,
coreutils, curl, git, python3) are baked into
`ci-tools-signing.Dockerfile`, built from the same digest-pinned docker
CLI base the jobs used before, by `build:ci-tools-signing` into
`registry.tomlawson.io/ai/mikroview/ci-tools-signing`. The image is this
project's own and is not shared. The jobs name it by a digest committed in
`.gitlab-ci.yml`, never by a tag or by the pipeline that built it.

`build:ci-tools-signing` runs on `dev` when the Dockerfile changes, or by
hand (play button on a `dev` pipeline). It pushes `df-<sha of the
Dockerfile>` and prints the digest in its last lines.

To adopt a build (the first time, and after any Dockerfile or base bump):

1. Run the build job and copy the printed `sha256:` digest.
2. In `.gitlab-ci.yml`, set `image:` of both `sign:release-digest` and
   `publish:ghcr` to `registry.tomlawson.io/ai/mikroview/ci-tools-signing@sha256:<digest>`.
3. Delete the `apk add` line in each job. Both jobs read the image from
   this project's registry, so the signing runner must be able to pull it
   (the job token reads it; the owner confirms on the first run).

The first build was adopted on 2026-12-04 (#1613).

Renovate moves the `FROM` digest in the Dockerfile (its `dockerfile`
manager matches `*.Dockerfile`) but cannot move the digest in the two
`image:` lines, since it has no credentials for this registry: a base bump
means repeating the steps above.

## Owner-only setup on the runner host

Assistants cannot do any of this: it needs `sudo` on `gitlab-runners`.

The signing runner's Docker is **rootless**, run by `gitlab-signer` (uid 1002). Root
inside the job container is uid 1002 on the host, so root-owned key material
is unreadable there — it reads as `nobody`. The key must be owned by
`gitlab-signer`, not by root.

```sh
install -d -m 0700 -o gitlab-signer -g gitlab-signer /etc/mikroview-signing
install -m 0600 -o gitlab-signer -g gitlab-signer /path/to/cosign.key \
  /etc/mikroview-signing/cosign.key
( umask 077 && IFS= read -r -s -p 'key password: ' p && \
  printf '%s' "$p" > /etc/mikroview-signing/password ); echo
chown gitlab-signer:gitlab-signer /etc/mikroview-signing/password
( umask 077 && IFS= read -r -s -p 'GHCR token: ' t && \
  printf '%s' "$t" > /etc/mikroview-signing/ghcr-token ); echo
chown gitlab-signer:gitlab-signer /etc/mikroview-signing/ghcr-token
```

`read -s` keeps the password and the token off the command line and out of shell history.
Shred any copy left outside the directory — a key still sitting in a home
directory defeats the fence.

**Rootless Docker snapshots `/etc` when its daemon starts**, so a directory
created under `/etc` afterwards is invisible to it: the job sees an empty
mount and fails with "no password file" while the file is plainly there.
After creating the directory, restart that user's Docker once. It kills any
job then running on the host.

```sh
sudo -u gitlab-signer XDG_RUNTIME_DIR=/run/user/1002 \
  DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1002/bus \
  systemctl --user restart docker
```

Later reboots need nothing: the directory exists before Docker starts. Both
traps were found on orbit's first `preview` run (pipeline 791, 2026-09-09)
and are recorded in `orbit/docs/releasing.md`.

The runner's `config.toml` entry carries the mount and the rootless socket —
without the latter the executor looks for `/var/run/docker.sock`, which does
not exist:

```toml
[runners.docker]
  host = "unix:///run/user/1002/docker.sock"
  volumes = ["/etc/mikroview-signing:/etc/mikroview-signing:ro", "/cache"]
```

Confirmed present 2026-09-22, along with the runner being protected, locked
to this project, and refusing untagged jobs.

## Checking the setup without exposing anything

Run on the runner host. It prints file metadata and a hash of the *public*
key derived from the private one — never the key or the password:

```sh
sudo sh -c 'cd /etc/mikroview-signing || { echo "DIR MISSING"; exit 1; }; \
  for f in cosign.key password ghcr-token; do [ -s "$f" ] && \
    stat -c "%n  mode=%a owner=%U:%G size=%s" "$f" || echo "$f MISSING OR EMPTY"; done; \
  h=$(COSIGN_PASSWORD="$(cat password)" cosign public-key --key cosign.key 2>/dev/null \
    | sha256sum | cut -d" " -f1); \
  [ "$h" = "48e61cd6732d65274276aeb12bace438c495c4a02911178cafd5cf59d67b8284" ] \
    && echo "PAIRING OK" || echo "PAIRING FAIL - got: ${h:-nothing}"'
```

All three files should be owned by `gitlab-signer`, and the pairing should pass.
If cosign is not installed on that host the file checks still stand, and the
job does the real pairing check the first time it runs.

Until the key material is in place, `sign:release-digest` fails at its
preflight naming the path it could not find, before it touches the registry.
`publish:channel` then never runs, so no image is published unsigned.

## Running the signing job again

There is no by-hand start. The `SIGN_TAG` exercise pipeline (#1309) is gone
(#1615): it let whoever started a web or API pipeline run the job that holds
the signing key, and since #1472 it signed nothing a publishing pipeline would
not. `sign:release-digest` runs only in a publishing pipeline, and the script
reads its `MV_*` test overrides only outside CI. To re-sign an image, run a
fresh publishing pipeline.

A retry is a no-op, not a second signature: before signing, the script asks
`cosign verify --key cosign.pub` about the digest and skips with `already
signed, skipping` if a signature verifies; before attesting, it does the same
with `verify-attestation --type spdxjson` (`already attested, skipping`). So if
`sign:release-digest` fails after its signature was pushed (say at the
attestation), re-run that job: it adds only what is missing. Exercising an
already-signed digest signs nothing. The job's `resource_group` runs one
signing job at a time, so two pipelines on the same digest cannot both pass
the check and both sign; a second key-based signature would make
`scripts/verify-release-signature.sh` refuse the digest as ambiguous.

## The exercise that was run, 2026-09-23

Before #1472, when the job signed GHCR's copy:

Pipeline 1484 on `dev`, `SIGN_TAG=v0.6.0`. One job, 37 seconds. It found the key
and password, logged in to GHCR, resolved exactly one platform manifest, and
pushed the signature:

```
sign-release-digest: signed ghcr.io/tomlawesome/mikroview@sha256:3a5e61e840cb23f2ec9e5c964b42ed6d1b6c0734936d9c0b5b7d7bd4fd5eb024
```

Verified independently afterwards with the public key, which reported the
signature valid and its claims present in the transparency log. Evidence on
#1309.

So v0.6.0's digest carries a key-based signature it did not ship with. That was
deliberate (owner, 2026-09-22): signing an already-published release adds a
valid second signature and changes nothing about what the release contains.

Afterwards, confirm the signature verifies with the public key the same way an
operator would:

```sh
cosign verify --key cosign.pub \
  ghcr.io/tomlawesome/mikroview@sha256:3a5e61e840cb23f2ec9e5c964b42ed6d1b6c0734936d9c0b5b7d7bd4fd5eb024
```
