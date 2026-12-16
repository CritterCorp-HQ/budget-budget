# 0025 — Signed images, verified by the updater; pinned build inputs

- **Status:** Accepted
- **Date:** 2026-11-19

## Context

The updater ([ADR 0009](0009-updates-via-updater-sidecar.md)) runs as root with the Docker socket,
and the image it installs becomes the app and, one step later, the updater itself. Whoever can put
an image under `ghcr.io/crittercorp-hq/budget-budget` therefore gets root on every installation that
updates, with the database, `APP_SECRET` and everything it decrypts (the Enable Banking key, the
TOTP secrets). Before this decision:

- third-party GitHub Actions were pinned by tag, in a job that can push images. A moved or
  compromised tag (tj-actions/changed-files, 2025) could push a malicious image;
- nothing was signed, and the updater verified nothing before `tag`/`recreate`;
- the periodic check already **runs code from a pulled image** (`docker run … cat`/`node --eval` to
  read the release info and the migration list, [ADR 0019](0019-migration-path-check.md)) before
  anybody approved the update;
- nothing proposed updates of pinned Actions or base images.

The goal: only images built by this repository's own release workflow can be installed.

## Decision

**CI signs every image it pushes, keyless.** The `image` job of `ci.yml` (which `release.yml`
calls, so `main` and releases alike) signs the digest of what it pushed with cosign and GitHub's
OIDC token (Sigstore: Fulcio certificate, Rekor log entry). It signs the **digest** of the
multi-arch index, never a tag, so every tag of that push (`edge`, `sha-…`, `1.2.0`, `latest`, …)
points at a signed image. Right afterwards it runs the updater's own verifier
(`apps/updater/scripts/verify-image.ts`) against the fresh signature, so a verification policy that
doesn't match what CI really signs fails the build on `main` instead of locking out installations.
There are no signing keys to store or rotate. Signing is retried a few times, because Rekor
occasionally answers 500 and the digest is already pushed by then.

**The policy is pinned tightly** (`SIGNING_POLICY` in `apps/updater/src/verify.ts`):

- issuer exactly `https://token.actions.githubusercontent.com`;
- certificate identity matching the anchored regular expression
  `^https://github\.com/(?i:crittercorp-hq/budget-budget)/\.github/workflows/(?:ci|release)\.yml@refs/(?:heads/main|tags/v<semver>)$`:
  this repository's `ci.yml` (or `release.yml`) on `main` or a release tag. No other repository,
  workflow, branch, pull request ref, prefix or suffix. The transparency-log and certificate
  timestamp checks are never switched off.
- When the repository moved from `Frdnspnzr` to the `CritterCorp-HQ` organization (2026-12), the
  policy was switched to the new owner only, without a transition period that also accepts the
  old one: a new repository under the old name would have been trusted too, and installations on the old image name could
  not have reached a transition release anyway (they look for updates under the old name). They
  switch once by hand ([deployment.md](../operations/deployment.md#moving-to-ghcriocrittercorp-hq-once)).

**The updater verifies before it uses or runs anything** (`Updater.#verifySignature`):

1. After pulling, it takes the digest the registry delivered the image under (`RepoDigests`) and
   asks the verifier about `repository@sha256:…`, never about the tag. A refusal, an error, a
   missing digest, a digest of another repository or a verified digest that is not the pulled
   image all mean: refused.
2. This happens **before** the release-info and migration-listing containers, so nothing from an
   unverified image ever executes, including during the hourly check. From then on the image is
   addressed by its id. Right before recreating, the updater tags that id as the reference Compose
   will start, so a tag that moved in between changes nothing.
3. On refusal the local tag is put back on the running image (so not even a `docker compose up`
   on the host starts what was pulled), the update is not started, and the System page shows a
   red message with the reason (`status.verification.rejected`). Verification failure always
   blocks, also when the cause is an outage (registry, Sigstore); the check is repeated hourly.

**cosign lives in the updater image** as `COPY --from=cosign /ko-app/cosign`, from the official
`ghcr.io/sigstore/cosign/cosign` image pinned **by version and digest** (the index digest, which
itself carries a Sigstore signature). It is not downloaded by a script. All other `FROM` lines of
the `Dockerfile` are pinned by digest too, and **Dependabot** (`.github/dependabot.yml`) proposes
updates for GitHub Actions, Docker base images and npm, with a one-week cooldown for new releases.

**All Actions are pinned by full commit SHA** with the version in a comment, and a unit test
(`supply-chain.test.ts`) fails on any unpinned `uses:`, an unpinned `FROM`, a missing top-level
`permissions`, or `packages: write` / `id-token: write` on a job other than the image build.
Workflows start from `permissions: contents: read`; only the `image` job (and the `release.yml`
job that calls it) may write packages and request the OIDC token. Checkouts don't persist the job
token.

**`update.sh`** (the command-line path) checks the pulled images with the cosign of the running
updater container before it touches the app, and puts the tags back if the check fails.

**`UPDATER_VERIFY=false`** switches the check off, for forks and locally built images (the end-to-end
test builds its images locally). It is shown as a warning on the System page. The default is on,
also for existing `compose.yaml` files that don't mention the variable.

### Migration path for existing installations

Installations whose updater predates this decision can't verify anything, and they must still be
able to get to the first verifying version (as with [ADR 0019](0019-migration-path-check.md), the
old code has to be able to do it with what it has):

- Nothing changes for the old updater. It updates the way it always did, **trusting the
  registry for this one update**. That update installs the new updater, which verifies everything
  after it. The first verifying version itself is signed, because the signing step is part of the
  same pipeline.
- Operators who want the first step verified too can check the image themselves before updating
  (command in [releasing.md](../operations/releasing.md#verifying-an-image-by-hand)); cosign runs
  on any machine.
- `compose.yaml` needs no change: the new updater reads `UPDATER_VERIFY` from its environment and
  defaults to verifying.
- `update.sh` checks signatures only when the running updater already ships the verifier; an older
  one is skipped with a note, which is the same bootstrap step.
- Releases cut before signing was introduced are unsigned. Until a signed release exists, the
  Stable and Beta channels are refused by a verifying updater (Dev follows `main`, which is signed).
  Cut a release soon after this change lands.

## Consequences

- An image is installed only if the release workflow of this repository, on `main` or a release
  tag, signed its digest. A compromised registry credential, a re-pushed tag or an unsigned image
  no longer lead to code execution on the host; they show up as a refused update.
- **The workflow on `main` is now the root of trust.** Whoever can change `ci.yml` on `main` (or
  push a `v*` tag that runs it) can have an image signed. Branch protection for `main`, review of
  workflow changes and Dependabot pull requests, and the pinned third-party Actions matter more
  than before. Compromising an action inside the `image` job can still sign what that job pushes;
  the SHA pins and the cooldown are the defence.
- The signature says "built by this workflow", not "newest". A registry attacker could move a tag
  to an older signed image. The updater never goes back to an older build it can identify
  ([ADR 0018](0018-release-channels.md)), but this is not a freshness guarantee.
- The updater needs outbound HTTPS to the registry and to Sigstore's TUF repository to verify
  (cosign fetches its trust root there). Without it, updates are refused until it works again.
- Signing a private repository's images with the public Sigstore instance records the repository
  name, workflow and commit in the public Rekor log. The images stay private; this metadata does
  not.
- Dependabot adds pull requests, and CI on them is the only review of a SHA bump; a pin that
  Dependabot can't update would rot. The cosign version in the `Dockerfile` and in `ci.yml` is
  bumped by hand together (cosign verifies signatures of older releases).
- Forks and self-built images need `UPDATER_VERIFY=false` (or their own policy in
  `SIGNING_POLICY`).
- The first signed build and the real policy can only be exercised on `main`: pull requests don't
  push or sign. The in-CI verification step makes the first mismatch fail there.

Considered and not chosen: **key-based cosign** (a signing key to protect and rotate, in a CI that
can already mint OIDC tokens); **Docker Content Trust/Notary** (deprecated); **GitHub artifact
attestations** (verification needs the `gh` CLI and a token on every installation, and the
repository is private); **verifying by tag** (the digest can change between the check and the
use).
