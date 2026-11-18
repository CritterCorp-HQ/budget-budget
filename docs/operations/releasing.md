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
   `1.2.0`, `1.2`, `latest`, `beta`. A beta pushes `1.3.0-beta.1` and `beta`,
4. publishes the release, which creates the tag `v1.2.0`.

If CI fails, the release stays a draft. Delete it, fix `main`, and run the workflow again.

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
