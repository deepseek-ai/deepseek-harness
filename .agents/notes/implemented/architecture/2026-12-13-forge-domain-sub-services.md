# Agent Note: Forge domain sub-services

Status: implemented

English | [中文](2026-12-13-forge-domain-sub-services.zh.md)

## Problem

`ctx.forge` was one class of 1180 lines with 38 public methods on one level: provider registration, status polling, changes to a change request, code reads, review, discussion, and the signed-in user's lists. `ForgeProvider` had 39 members on one level, 24 of them optional. Five sets of members only work together, such as `commits` with `compare` and `viewedFiles` with `setViewed`; the interface declared each member optional by itself, so the registry checked at run time for a provider that had half of a set. The GitHub and GitLab providers were one class of 775 and 632 lines each. A consumer could not declare which part of the service it uses, and a provider author could not see which members belong together.

## Decision

**Six sub-services under `ctx.forge`.** `ctx.forge` keeps registration, the family description, URL mapping, the head-branch lookup, and readiness. The calls on one change request sit on `ctx.forge.status`, `actions`, `code`, `review`, `discussion`, and `viewer`. Each is a Cordis service named `forge:status` and so on, created by the forge plugin on its own fiber, so a consumer lists `forge` and each sub-service it calls in `inject`. The sub-services hold no state: all six call one `ForgeCore`, a plain class with the registered providers, the watches, and the polling loop. A sub-service passes the calling context to the core for effects, logs, and events, so a watch still ends with the plugin that asked for it.

**Each domain has one criterion.** `ctx.forge` holds what does not name one change request. `status` holds polling and its results. `actions` holds the changes to the change request itself, each of which a snapshot announces with a capability field such as `canRerunChecks`, `canRequestReviews`, `branchUpdates`, or `autoMerge`; `rerunChecks`, `requestReviews`, and `reviewerCandidates` are therefore actions. `code` reads repository content. `review` holds review threads, submitted reviews, and viewed marks, all read and written at one head commit. `discussion` holds the description, activity, and conversation comments, which name no commit. `viewer` holds the signed-in user's lists across repositories. The command groups of `gh` and `glab` and the GitHub and GitLab REST categories draw the same lines, except that both hosts put a rerun beside the CI reads, so `fetchChecks` and `rerunChecks` are in different sub-services here.

**`ForgeProvider` uses the same six groups.** `status`, `actions`, and `code` are required; `review`, `discussion`, and `viewer` are optional. Members that only work together form one optional group whose members are all required: `status.briefs`, `actions.reviewers`, `code.history`, `review.viewed`, and `viewer` itself. The compiler rejects half of a set, and the registry has no run-time check for it.

**One class per group in each provider.** `GitHubProvider` and `GitLabProvider` keep URL mapping, the head-branch lookup, and readiness, and build one class per group over a shared client that holds the host check, the command-line access, and the failure mapping. The registry calls each method on its group, so a method reads `this` as that group.

**Six names lose the repeated domain word.** `review.read`, `review.write`, `review.submit`, `viewer.sources`, `viewer.list`, and `viewer.count` replace `readReview`, `writeReview`, `submitReview`, `viewerSources`, `listForViewer`, and `countForViewer`.

**Typed failures.** `findByHead` resolves to a `ForgeFailure` where it threw a plain `Error`. The argument errors that moved to new files and the error for a forge without a provider are `ForgeError` with a code, because `verify-typed-errors` records plain errors by file.

## Alternatives considered

**Three coarser parts in place of six.** The maintainer kept six, each with the one criterion above; the review of that choice moved the review requests from `review` to `actions`.

**Plain objects on the root service in place of Cordis services.** The call sites read the same, but a consumer could not name the part it uses in `inject`, and each object would need its own way to learn the calling context that `watch`, `watchBrief`, and `register` record their effects on.

**A function that builds the groups from the flat provider class.** The provider classes kept their size, and every member had two names, the flat method and the grouped one.

**Keeping the sets as separate optional members with their run-time checks.** No provider that compiles could reach the checks once the groups typed the sets, so the checks and their five test cases were removed.

**`rerunChecks` in `status`.** It matches the hosts' grouping, but `rerunChecks` writes to the host and returns a `ForgeActionFailure` as the other actions do.

## Consequences

- A plugin that reads a sub-service it does not list in `inject` throws at that read; the [upgrade guide](../../../../docs/upgrade-guide/v0.4.0-alpha.1/forge-service-domains/guide.md) lists the moves for third-party consumers and providers.
- Polling, batching, failure classification, events, Config keys, error messages, and Session data are unchanged. The `forgePanel` Remote keeps its method names.
- A provider that had half of a set no longer compiles; before, the registry treated it as having none of the set.
- [Forge subsystem](../../../../docs/subsystems/forge.md) describes each sub-service and provider group.
