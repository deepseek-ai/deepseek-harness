# Agent Note: Public Desktop development updates and opt-in nightly builds

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-01-desktop-public-develop-and-opt-in-nightly.zh.md)

## Problem

Users need a visible choice between stable releases and development releases without opting into daily builds. Reusing `nightly` for both development releases and daily experiments makes that choice ambiguous. Legacy installations also used `nightly` as an implicit default, so treating every old nightly request as a development opt-in would move ordinary users away from stable releases.

## Decision

Expose `stable` and `develop` in General Settings and reserve `nightly` for the five-click unlock and risk confirmation. This supersedes the two-channel choice, hidden selector, rejection of a third channel, and deferred website restriction in [channel convergence and decoupled publishing](2026-11-25-desktop-channel-convergence-and-decoupled-publishing.md). That note retains ownership of legacy configuration migration, independent publication targets, and feed-only request headers.

The selected release channel is independent of version suffixes: stable releases can include selected RC or alpha versions, while develop carries development releases. Nightly is the opt-in channel for daily builds. Publishers select delivery channels; a suffix does not route a release automatically. Daily build scheduling is outside this change.

Keep settings version `"1"`. Unversioned legacy nightly settings, and versioned nightly settings without valid unlock eligibility resolve to stable. Preserve existing valid version-1 unlock eligibility. Ordinary channel selection preserves eligibility without granting it; the independent unlock action grants eligibility and selects nightly. The [develop package default](2026-12-04-desktop-develop-package-default.md) applies when no channel is saved.

The existing `x-client-channel-source` values describe unlock eligibility, not whether the selected channel was clicked manually: locked installations report `default`, including after selecting develop; unlocked installations report `explicit`, including after returning to stable. `x-client-update-channel` carries the effective channel separately. This retains the existing header protocol without conflating public development updates with nightly eligibility.

Keep retained-package publication independent of the package's embedded channel. Store stable and develop binaries under their respective channel subdirectories, while nightly retains the existing binary root, so builds with the same version but different embedded channels do not overwrite each other. Website publication separately requires an embedded stable channel at CI publication, rollout preflight, and manual upload; merely publishing a package to the stable feed does not qualify it for the website.

## Alternatives considered

**Keep development releases and daily builds on one nightly channel.** A public development choice would also expose daily experiments, while hiding it would make ordinary development releases unnecessarily difficult to select.

**Move legacy nightly requests to develop.** Old website installations used nightly without an explicit opt-in. Those requests retain the stable fallback rather than silently changing their intended release stream.

**Reset all unlock records or infer consent from the installed package.** Existing valid version-1 eligibility already records consent. The additional develop choice does not require a new configuration version, and an embedded package marker alone does not establish a new user choice.

## Consequences

The visible selector separates development releases from nightly experiments, at the cost of another feed and publication choice. The nightly confirmation warns about instability and session or local-data incompatibility. Switching channels still neither downgrades nor installs immediately.

The settings and publication guides remain the operational reference: [Desktop settings](../../../../apps/desktop/README.md#local-desktop-settings) and the [upgrade guide](../../../../docs/upgrade-guide/v0.2.3-alpha.3/desktop-three-channels/guide.md). Existing settings, main-process, provider, publisher, and browser tests cover the channel and eligibility combinations and the website restriction.

## Deferred

Production feed preparation and gateway configuration remain tracked by #9204 outside this source change. Unqualified legacy nightly requests retain the stable fallback; adding develop does not authorize changing that fallback. Daily build automation and automatic channel selection from a manually installed nightly package remain separate work.
