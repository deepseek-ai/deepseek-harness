# Agent Note: Publish dsh and vendor through npm OIDC, initialized apart from releases

Status: implemented

English | [中文](2026-12-27-npm-oidc-publication.zh.md)

## Problem

npm ends direct publishing with tokens that bypass 2FA, which is how the [release sequences](2026-08-10-npm-release-sequences.md) published. Its replacement, trusted publishing through GitHub OIDC, is granted per package. The package name must already exist, a human must add the grant with 2FA, and the grant expires unless a publish succeeds through it within 48 hours. A dsh release has 449 packages, and most releases add some. Meeting these conditions during a release would stop it for every new package.

## Decision

Publication has two stages. **Initialization** makes every package publishable through OIDC. **Release** builds and publishes without any npm token. `release-publish.yml` does both for dsh, and `release-vendor-publish.yml` for vendor. The native sequence still publishes with `NPM_TOKEN`.

### Initialization

[`oidc.ts`](../../../../scripts/release/oidc.ts) implements the steps:

1. **Check.** List the packages with no version published by a trusted publisher.
2. **Stage.** Create missing names with `npm stage publish` and a stage-only token from the `npm-stage` environment, because OIDC cannot create a name. npm makes an empty `0.0.0-stage` public and holds the upload.
3. **Trust.** The run pauses at the `npm-publish` approval while a maintainer runs `pnpm run release:oidc trust` locally. npm asks for 2FA only in an interactive terminal; one confirmation covers about 80 packages. The command takes the package list and the workflow file from the waiting run.
4. **Activate.** Publish an empty `0.0.0-stage.N` of each package through OIDC, which makes its grant permanent.

New and existing packages take the same path; only new ones need step 2. The number N comes from the registry, not from the repository version, so initialization runs from any branch or tag that the environments admit. Empty versions sort below every released version and carry the `stage` dist-tag, so default ranges and channels do not select them.

### Release

The default mode, `oidc-init-and-release`, initializes what is pending and then publishes. `oidc-init` stops after initialization, so that a later release needs no pause. `release` publishes only. Building and packing never wait for initialization; only the publish job does, in every mode. Before it publishes the first package, that job asks npm to accept it for every package, because a grant can be removed after initialization. npm cannot be asked whether a grant still allows direct publishing: if someone limited one to staged publishing, the release fails at that package, and a re-run continues after the grant is replaced.

### Failure and repetition

The registry is the only record of progress. Every step recomputes what is left, so re-running the failed jobs continues where a run stopped, and a finished step writes nothing again. npm retries reads and publishes itself but never the POST requests behind `stage` and `trust`, so the scripts retry those. A daily limit on new names fails the stage job, and a re-run the next day creates the rest. npm may take minutes to show what it accepted. The stage job creates all new names and then waits once until npm shows them, because `trust` needs existing names; it does not hold the publish queue. No job waits for a version to become public; a run started in those minutes lists the package as pending again.

### Moving a dist-tag

`npm-dist-tag.yml` points one dist-tag of the dsh packages, usually `latest`, at a release. It uses the stage-only token, which npm lets move dist-tags, and one `npm-stage` approval. The release is the tag it runs from, or one named in its input, because a tag older than the workflow cannot run it. The packages come from a checkout of that release. A first job lists the changes and marks downgrades; [`dist-tag.ts`](../../../../scripts/release/dist-tag.ts) then moves each package after the ones it depends on in that release. The approval covers downgrades too. The job shares the queue of the publish jobs, since a release may move the same tag.

## Alternatives considered

**Approve every release through npm staged publishing.** It needs no per-package grant. A batch holds at most 100 versions, so each dsh release would need five approvals, and the versions of a batch become public one by one in an order npm chooses.

**Initialize from a separate workflow.** npm records the workflow file name in the grant, so the release workflow would still be refused.

**Skip empty versions and let the next release validate the grants.** The release would have to follow within 48 hours, which ties every initialization to a release.

**Take the list for `trust` from the local checkout, or from npm.** A checkout at another commit names other packages. npm lists only staged packages, and existing packages are never staged.

**Move dist-tags through OIDC.** npm keeps that permission off until someone enables it for each package on npmjs.com, and `npm trust` cannot set it.

**Publish from the public repository.** npm rejects the immutable OIDC subject that GitHub issues to repositories created, renamed, or transferred after 2026-07-15 ([npm/cli#9969](https://github.com/npm/cli/issues/9969)), and the public repository is one of them.

## Consequences

- A release without new packages needs one approval and no npm login. A release with new packages also needs one local command and a second approval, unless they were initialized earlier.
- npm points `latest` of a new name at its placeholder, and prereleases do not move it, so `npm install <new package>` without a version installs an empty package until the first stable release. A release does not maintain `latest` for each package; moving it is a separate, deliberate run. DSH packages depend on exact versions and are unaffected.
- npm moves a dist-tag one package at a time, so for some minutes packages name different versions.
- Every package keeps one or more empty versions, and a new name is public before its first release.
- Renaming the workflow file or the `npm-publish` environment requires new grants for every package. Renaming or transferring the repository also gives it the subject format that npm rejects.
- `npm-publish` admits branches for initialization. The publish job itself still requires a release tag.
- npm generates no signed build attestation for a private repository, so the packages carry none, and npm does not compare `repository` with the publishing repository.
- Only the first real new package verifies that npm accepts the stage-only token for a missing name.
