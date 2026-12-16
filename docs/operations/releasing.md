# Releasing

Every merge to `main` is published as `edge` (channel **Dev**). Releases bundle several merges
for the **Stable** and **Beta** channels ([ADR 0018](../adr/0018-release-channels.md)).

## Cutting a release

GitHub → **Actions** → **Release** → **Run workflow** (on `main`):

- **bump**: `patch`, `minor` or `major`, relative to the latest stable release
  (`v0.1.0` + minor = `v0.2.0`).
- **beta**: a pre-release for the Beta channel. Betas count up per version
  (`v0.2.0-beta.1`, `-beta.2`, …). A stable release with the same bump follows them (`v0.2.0`).

The workflow ([`release.yml`](../../.github/workflows/release.yml)):

1. computes the version from the git tags,
2. drafts the GitHub release with generated notes: a stable release lists everything since the
   previous stable release, a beta everything since the previous release of any kind,
3. runs CI for that commit (checks, end-to-end update test) and pushes the images:
   `1.2.0`, `1.2`, `latest`, `beta`. A beta pushes `1.3.0-beta.1` and `beta`. The same job
   **signs the pushed image** ([below](#signed-images)),
4. publishes the release, which creates the tag `v1.2.0`.

If CI fails, the release stays a draft. Delete it, fix `main`, and run the workflow again.

## Signed images

Every image CI pushes (`edge`, `sha-<commit>` and all release tags) is signed keyless with
[cosign](https://github.com/sigstore/cosign) ([ADR 0025](../adr/0025-signed-images-and-verified-updates.md)):
the `image` job in [`ci.yml`](../../.github/workflows/ci.yml) signs the **digest** of the multi-arch
image right after pushing it, with the job's GitHub OIDC token (Sigstore, no keys to manage), and
then checks the fresh signature with the same policy the updater uses
([`verify.ts`](../../apps/updater/src/verify.ts)). If that step fails, the push has succeeded but
the build is red: the image must not be released (installations refuse it anyway). Fix the workflow
or the policy and push again.

- Releases are cut from `main` (`release.yml` refuses other branches), so their signatures carry
  the identity `…/.github/workflows/ci.yml@refs/heads/main`, the same as every `edge` build.
- Renaming the workflow files, the repository or the publishing branch changes the certificate
  identity and with it `SIGNING_POLICY`. Update the policy **in the same change**, and note that
  an updater only trusts what its own policy lists: installations on the old policy refuse images
  signed under the new identity. A rename therefore needs a version that trusts both identities,
  released first.
- Only the `image` job of `ci.yml` and the `build` job of `release.yml` that calls it have
  `packages: write` and `id-token: write`; everything else is read-only.
- **After the change that introduced signing, cut a release soon.** Releases from before it are
  unsigned, so an updater that verifies refuses the Stable and Beta channels until a signed
  release exists. (Dev follows `main` and is signed from the first build.)

### Verifying an image by hand

With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) installed and a login
to `ghcr.io` (the images are private):

```sh
image=ghcr.io/crittercorp-hq/budget-budget
docker pull "$image:latest"
digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$image:latest")"
cosign verify \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/(?i:crittercorp-hq/budget-budget)/\.github/workflows/(?:ci|release)\.yml@refs/(?:heads/main|tags/v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$' \
  "$digest"
```

An operator can do this before the **first** update to a version with verification, which an
updater from before it still installs without checking
([deployment.md](deployment.md#signed-images)).

## Pinned dependencies and Dependabot

Everything a build pulls in is pinned by content, and
[Dependabot](../../.github/dependabot.yml) proposes updates weekly (a new release waits a week
first):

- **GitHub Actions** by full commit SHA with the version as a comment
  (`uses: owner/action@<40 hex> # v1.2.3`), never a tag or branch.
- **Dockerfile base images** (`node`, the `docker` CLI, `cosign`) by digest next to the tag.
- **npm packages** through the lockfile.

Review a Dependabot pull request like any change: read the upstream release notes, for an Action
look at the diff between the two commits, and wait for CI (including the end-to-end update test).
To pin an Action by hand, resolve the tag to its **commit**: query
`repos/<owner>/<repo>/git/ref/tags/<tag>` with `gh api`, and if `object.type` is `tag` (an annotated
tag), query `repos/<owner>/<repo>/git/tags/<sha>` and take the commit from there. A unit test
(`apps/updater/src/supply-chain.test.ts`) fails the build on an unpinned `uses:` or `FROM`, a
missing top-level `permissions`, or write permissions on the wrong job.

## Release notes

The notes are generated from the titles of the merged pull requests, grouped by label
([`.github/release.yml`](../../.github/release.yml)):

| Label                                   | Section       |
| --------------------------------------- | ------------- |
| `type: feature`                         | New features  |
| `type: bug`                             | Fixes         |
| `type: security`                        | Security      |
| `skip-changelog`, `type: documentation` | left out      |
| anything else / none                    | Other changes |

So write PR titles that make sense to a user and label the pull requests. The notes are copied
into the image at build time, and the System page shows them from there. Edits on GitHub
afterwards appear with the next image.
