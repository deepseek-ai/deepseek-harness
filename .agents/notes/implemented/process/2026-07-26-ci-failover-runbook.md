# Agent Note: CI failover runbook — hosted pools → in-house pool

Status: implemented

English | [中文](2026-07-26-ci-failover-runbook.zh.md)

## Problem

The required Linux worker jobs in [CI](../../../../.github/workflows/ci.yml) (`node 24 / static`, the `node 24 / coverage` shards, `node 24 / coverage report`, `node 24 / build`, `node 24 / typecheck (other TypeScript major)`, `node 24 / snapshots and artifacts`, `node 24 / web snapshots 1/2` and `2/2`) run on the hosted enterprise pools; the required verdict job that aggregates them (`all checks passed`) runs on standard `ubuntu-latest`; the [native Windows jobs](../../../../.github/workflows/ci-windows.yml) in [CI Windows](../../../../.github/workflows/ci-windows.yml) run on hosted Windows larger runners (16-core for publisher, build, coverage shards, and native tests; 8-core for the coverage report). When the enterprise pools degrade — jobs queue indefinitely or the enterprise labels vanish — every open pull request becomes unmergeable, and the ordinary recovery of merging a fix is itself deadlocked behind the very required checks that cannot run. **Scope: two independent switches, one per platform.** `DSH_CI_FAILOVER_LINUX` recovers an enterprise Linux-pool outage (the required Linux workers plus the `all checks passed`, `windows checks passed`, and `python checks passed` verdicts); `DSH_CI_FAILOVER_WINDOWS` recovers a hosted Windows-pool outage (the native Windows jobs). A Linux-pool outage need not retarget Windows jobs and vice versa. The [Node compatibility jobs](../../../../.github/workflows/ci.yml) also follow the Linux switch with isolated setup; the verdict's `node-24-bench`, `python-sdk`, and `python-runtime` dependencies stay on standard hosted runners, as does CI Python's `python-runtime`; in a broader GitHub-hosted capacity failure that also takes out the standard pools, those dependencies still block the verdicts that require them. An outage therefore needs a switch any responder with repository write access can throw without merging anything.

## Decision

The primary Linux jobs (`node-24`, the `node-24-coverage` matrix and the `node-24-coverage-report` job that merges them, `node-24-build`, `node-24-typecheck-cross-check`, which starts after it, `node-24-consumers`, which restores the `node-24-build` output, and both entries of the `node-24-web-snapshot` shard matrix), the two `node-compat` matrix entries, and the `all-checks-passed`, `windows-checks-passed`, and `python-checks-passed` verdicts resolve through `DSH_CI_FAILOVER_LINUX`; the native Windows jobs resolve through `DSH_CI_FAILOVER_WINDOWS`. A platform switch does not redirect the other platform. Set to `selfhosted` by a repository writer, the applicable trusted jobs select `vm-backup` or `dsh-win-ci`; the `blacksmith` value routes the participating jobs per the [Blacksmith runner selection](../../../../.github/workflows/ci.yml); unset or any other value retains the workflow-defined hosted fallbacks. Node compatibility jobs accept a master push or a same-repository, non-fork PR head from a non-Dependabot author, use isolated runtime setup, and retain the `ubuntu-latest` fallback under unset and non-special values; the blacksmith branch carries none of those predicates. Under the `selfhosted` value, Linux failover bounds snapshot concurrency and skips hosted package-cache restores. The three verdict jobs follow the Linux switch so they do not remain queued on an unavailable hosted pool. Each switch is writer-manageable repository state, not a merge, so it works while checks are red.

With `DSH_CI_FAILOVER_LINUX=blacksmith`, [Linux coverage](../../../../.github/workflows/ci.yml) runs on three 8-vCPU workers. The default hosted pool keeps two 16-core workers and `vm-backup` keeps two shards. The Linux report downloads artifacts for the shard count that produced them. When switching between two and three shards, select **Re-run all jobs** to produce a complete set. Within one layout, rerunning a failed shard replaces only its own artifact.

With `DSH_CI_FAILOVER_WINDOWS=blacksmith`, the two [Windows coverage shards](../../../../.github/workflows/ci-windows.yml) use eight vCPUs each. The default hosted Windows shards use 16 cores.

[CI standby](../../../../.github/workflows/ci-standby.yml) runs on master at 07:00 and 19:00 UTC, independently of [CI master](../../../../.github/workflows/ci-master.yml). It runs two unsharded aggregates, `check:ci:linux-primary` and `check:ci:windows-complete`, not the full set of pull-request checks. Each pool runs one job with serial gates and four parallel coverage partitions. A new drill does not interrupt an active one. Check the commit, age and result of the last completed drill before switching.

### Release rehearsals share the Linux switch

For eligible same-repository PRs and master pushes, `DSH_CI_FAILOVER_LINUX=selfhosted` also routes the credential-free dependency-layout check and both dsh/vendor pack jobs to `vm-backup`. The rehearsals deliberately share the Linux switch: leaving it set to save release minutes also keeps eligible Linux CI jobs self-hosted. Clearing it returns both workloads to their hosted targets for subsequent runs. Manual rehearsals and publication stay hosted.

### What the in-house pool is

`vm-backup`: one shared VM with multiple always-on systemd-managed runner instances. Registrations share its CPU, memory, and disk; their count is not a count of independent machines. Its image must preinstall the Linux system packages for Playwright Chromium and WebKit; CI downloads the lockfile-selected browsers but never runs `apt` on this persistent shared host. Check the latest `serial / linux (self-hosted standby)` run before switching: its aggregate includes browser replay, so a green standby verifies both ordinary capacity and this browser prerequisite.

#### Windows pool

`dsh-win-ci`: 32 always-on runner instances (scheduled tasks `GH-Runner-01`…`GH-Runner-32`) on the in-house Windows CI server (one 96-core / 580 GB machine). Labels: `[self-hosted, dsh-win-ci, windows]`. The image must preinstall Node 24, pnpm, Git (with Git Bash on `PATH`, i.e. `C:\Program Files\Git\bin` — the `bash` tool spawns `bash` by name), PowerShell 7, and enable Developer Mode for symlink support. The general-purpose Windows workspaces and pnpm store must both live on a ReFS volume (`F:`): those installs pass `--package-import-method=clone` on ReFS, which needs that volume layout and the `@reflink/reflink` native module that the system corepack pnpm carries (see [the Windows ReFS store note](../../archived/process/2026-08-30-windows-refs-store-block-clone-install.md)); a rebuilt runner without this layout fails the Windows build gates with TS6231. Check the latest `serial / windows (self-hosted standby)` run before switching: a green standby verifies the pool can execute `check:ci:windows-complete` end-to-end.

### Switch (any repository writer, ~1 minute, no merge)

The two switches are independent: flip only the one whose platform is degraded.

1. Repository **Settings → Secrets and variables → Actions → Variables → New repository variable**: name `DSH_CI_FAILOVER_LINUX` (Linux pool outage) or `DSH_CI_FAILOVER_WINDOWS` (Windows pool outage), value `selfhosted`.
2. Retrigger the required jobs so they resolve the new pool. Jobs already **queued** for hosted labels cannot switch pools in place. Cancel the stuck run and re-run all jobs. A new commit can replace a pull-request run, but a new master push leaves earlier runs queued. Use "Re-run failed jobs" only after a job fails.
3. That is the entire switch. Under the `selfhosted` Linux failover value the workflow also drops `DSH_SNAPSHOT_MAX_CONCURRENCY` to 12 for the shared VM and skips the hosted-path pnpm cache restores because the VM's persistent store serves warm installs. Self-hosted Linux coverage runs two shard lanes of four single-worker instrumented partitions each, and the first shard also runs the exempt suites with two workers; isolated hosted runners derive worker defaults from available CPUs. The Windows switch selects the native Windows pool, where coverage likewise runs two file shards on separate runners with explicit worker limits, and the coverage report merges their blobs.

**Dependabot exception.** Both switches' `selfhosted` legs deliberately exclude `dependabot[bot]`: under self-hosted failover, Dependabot PRs stay queued for the hosted pool rather than executing dependency-supplied code on the persistent VMs. A Dependabot PR that remains queued during an outage is expected behavior, not a failed switch; it completes when the hosted pool recovers. The `blacksmith` value's branches carry no such exclusion, because Blacksmith runners are ephemeral (see the [Blacksmith runner selection](../../../../.github/workflows/ci.yml)).

**Who can flip the variable.** GitHub's API lets any collaborator with write access manage repository variables, so each switch is writer-level, not strictly admin-only. In this repository's trust model that is not an escalation: the runner groups admit all workflows of this private, fork-disabled repository (a deliberate trade to make PR-ref failover possible at all), so any writer could already reach the VMs by pushing a branch workflow. The boundary against untrusted code is repository membership; the variables only route work for members.

## Capacity during failover

Reserve one additional Linux runner for the [Session upgrade report](../../../../.github/workflows/session-upgrades.yml) on matching pull requests. Its build uses the same Linux pool selector as the required jobs. The four concurrent replays share that runner.

With `DSH_CI_FAILOVER_LINUX=selfhosted`, allow for scheduled drills plus main CI and three release-rehearsal jobs per eligible PR or master push. Include both Node compatibility jobs in the estimate. Each runs one gate at a time and downloads its runtime into a temporary directory; the Node 24.22.3 job also builds the workspace.

The [dsh](../../../../.github/workflows/release.yml) and [vendor](../../../../.github/workflows/release-vendor.yml) rehearsals for successive master pushes can build, pack and install concurrently. A later push or manual run does not displace queued or running push checks. Updating a PR cancels its superseded runs. Check current CPU, memory, disk and queue pressure before extending self-hosted operation. A successful drill alone does not establish spare capacity.

When host resources permit extra registrations, use an org registration token (org Settings → Actions → Runners → New runner). Clone an existing runner directory **excluding its identity files** — `rsync -a --exclude '.runner*' --exclude '.credentials*' --exclude '_diag' --exclude '_work' <src>/ <dst>/` (the globs also catch `.runner_migrated`/`.credentials_migrated`, which GitHub writes on migrated runners and which equally trigger the already-configured refusal) — then run `config.sh` (copying `.runner`/`.credentials` verbatim makes it refuse with "already configured"), and **start the listener**: `sudo ./svc.sh install ubuntu && sudo ./svc.sh start`. Registration alone leaves the runner offline; a started service adds a scheduling slot, not CPU or memory.


### Switch back

Delete the `DSH_CI_FAILOVER_LINUX` or `DSH_CI_FAILOVER_WINDOWS` variable (or set it to any value other than `selfhosted` or `blacksmith`). New runs resolve back to their hosted pools. Setting it to `blacksmith` keeps the jobs on Blacksmith until the value changes. Remove any extra instances that were registered during the incident.

### Trust boundary

The variables are writer-manageable repository state; a pull request event itself can neither set them nor read a different value into effect, and the selector expressions live in workflow definitions. Note that under failover, `pull_request` runs execute the PR merge ref's own workflow definition — the boundary against untrusted code is repository membership (private, forking disabled, Dependabot excluded by the `selfhosted` legs; the `blacksmith` legs carry no exclusion), not the variable. Note on runner-group policy: pinning the runner group to the master-ref workflow is **incompatible** with this failover — the failover jobs, including the Node compatibility matrix, are `pull_request` runs evaluated from PR merge refs, and a master-pinned group leaves them queued (observed live on 2026-07-27; the group was widened to all workflows of this repository to unblock the switch). A stricter runner-side policy therefore costs PR failover; the shipped posture accepts repository-scoped, all-workflow group access.

## Alternatives considered

**Merge a workflow change to switch pools.** Rejected because the outage that motivates the switch is exactly the state in which no PR can merge: the required checks are the ones failing. A repository variable is writer-manageable state that takes effect on re-run without a merge.

**Keep the self-hosted pool always in the required path.** Rejected because it trades hosted-pool availability for the in-house VM's, moving a single point of failure rather than adding a fallback. The unset defaults retain hosted targets and the switches provide a reversible, operator-selected self-hosted path; splitting them by platform means an outage on one platform does not retarget the other.

## Consequences

Recovering from a hosted-pool outage is flipping the affected platform's variable (any writer) plus a re-run, with no merge on the critical path. The cost is a second runner topology per platform to keep working: the drills verify only their respective aggregates, and the snapshot-concurrency and cache-restore branches in `ci.yml` carry a `selfhosted` leg (Linux only) that must stay in step with the hosted leg. Splitting the switch by platform adds one more variable to manage but bounds the blast radius of each switch to the jobs of a single platform.
