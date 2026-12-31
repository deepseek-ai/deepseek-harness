# Development guide

English | [中文](development.zh.md)

The setup tutorial takes a new contributor from prerequisites to a checked checkout. The contributor reference that follows covers repository layout, daily workflow, and CI organization. Design rationale and implementation details belong to the linked Agent Notes and scripts.

## Setup tutorial

### Prerequisites

- Node.js 24.22.3 or a newer 24.x release, or Node.js 26.13.1 or newer. CI covers 24.22.3, the latest 24, and 26.
- Node.js TypeScript type stripping enabled. The repository build scripts load `tsdown.config.ts` with tsdown's native config loader and start the [compiler entry](#typescript-project-layout) as a TypeScript file, so they fail when `--no-experimental-strip-types` is in `NODE_OPTIONS` or the Node.js build lacks TypeScript support; `pnpm run build` checks this first and names the cause.
- Corepack-enabled pnpm. The repo pins `pnpm@11.28.5` in `package.json`; run `corepack enable` if `pnpm --version` does not resolve through Corepack.
- Git 2.26 or newer; hook setup enables Git's worktree-specific configuration extension.
- For the Computer Use helper, install Apple Command Line Tools with Swift 6 and Python 3 on macOS, or the .NET 10 SDK on Windows. To build without Computer Use, see [helper selection](#cua-helper-build).
- Optional: a DeepSeek API key for the Web, headless, and ACP automation demos and real-API e2e tests.

### Windows and WSL 2

On Windows, you can develop with native tools or use WSL 2 for a Linux environment. WSL 2 is useful for verifying Linux behavior and for using Linux toolchains when native dependency compilation or filesystem permissions obstruct Windows development. Each environment needs its own runtime, build tools, and permissions; WSL is optional.

Keep the checkout, installed dependencies, and toolchain in the same operating system environment. For WSL 2, store the checkout in the Linux filesystem; for native Windows tools, use the Windows filesystem. Accessing files across the two filesystems adds overhead to I/O-intensive operations such as Git, dependency installation, and builds. See Microsoft's [file storage and performance guidance](https://learn.microsoft.com/en-us/windows/wsl/filesystems#file-storage-and-performance-across-file-systems).

Install dependencies separately in each environment because native binaries and links can differ between operating systems. Test results apply to the environment where the tests ran; Windows-specific behavior still needs native Windows validation.

### First-time setup

pnpm uses its strict symlinked linker so undeclared dependencies fail instead of relying on hoisting. Keep dependency build scripts explicitly allowlisted in `pnpm-workspace.yaml`.

Install dependencies from the repo root:

```sh
pnpm install
```

The install also configures worktree-local Lefthook hooks through [`scripts/install-lefthook.mjs`](../scripts/install-lefthook.mjs), which enforces the hook-path safety checks.

The [DevTools frontend](../packages/experimental/inspector/README.md#use-this-package) is compiled locally from a pinned npm source package and Vite. After dependencies are installed, its build needs no network access or browser installation. Workspace and published-package installation run no DevTools resource-download hook; published Inspector packages contain the built frontend.

If the hooks are missing because dependencies were restored from cache or `postinstall` was skipped, install them manually:

```sh
node scripts/install-lefthook.mjs
```

If the wrapper rejects existing Git configuration or reports a stale lock, follow its diagnostic rather than editing worktree metadata speculatively. After moving a checkout, rerun the wrapper to regenerate the owned path.

Run typecheck once after a fresh clone:

```sh
pnpm run typecheck
```

Setup is complete when `pnpm run typecheck` exits successfully.

## Contributor reference

### TypeScript project layout

The repository uses isolated Host and Client aggregates. An ordinary package is registered in exactly one aggregate — Host packages in [`tsconfig.host.json`](../tsconfig.host.json) and Client packages in [`tsconfig.client.json`](../tsconfig.client.json) — while shared leaf packages that both compiler faces type-check directly are referenced by both aggregates. Packages with distinct Host and Client compiler faces split into leaf configs referenced by their matching aggregate (enforced by [`scripts/check-workspace-constraints.ts`](../scripts/check-workspace-constraints.ts)).

| File | Role | Forms a program? |
|---|---|---|
| `tsconfig.json` | Solution root: `extends` base, `files: []`, and references to the two aggregates. It is the tsserver discovery entry and the entry for explicitly running the complete Project Reference graph; through the inherited `paths`, it is also the resolution config for tsx running `scripts/`. | No |
| `tsconfig.host.json` | Host aggregate: Host packages, examples, tests, scripts, website, and the Host leaves of split packages. | Yes |
| `tsconfig.client.json` | Client aggregate: `packages/client/*` packages and their tests, `apps/web`, and the Client leaves of split packages. | Yes |
| `tsconfig.base.json` | Shared compilerOptions and the source `paths` map. Also the resolution facade the vitest configs point vite-tsconfig-paths at: it has no `include`, so its `paths` apply to every importer. | No |
| `tsconfig.base.client.json` | Browser compiler settings (`jsx`, DOM libs, `types: []`) extended by the Client aggregate and every `packages/client/*` package. | No |

Three interchangeable TypeScript compilers compile and type-check these programs: `typescript6` is the JavaScript compiler of the `typescript` dependency; `typescript7` is the official native compiler, four to five times faster than `typescript6` on a cold `typecheck` or `build`; `tsrs` is [tsrs](https://github.com/oxc-project/tsrs), a Rust port of TypeScript 7 that is faster again and needs about half the memory of `typescript6`. A command that compiles follows the first of three rules that applies:

1. `DSH_TYPESCRIPT_COMPILER` names the compiler, on any machine. A name other than these three fails before any step starts.
2. `DSH_LEGACY_TYPESCRIPT_COMPILER=1`, the legacy switch, selects `typescript6` on any machine. Unset or empty leaves the switch off; any other value fails before any step starts, also when the first variable names a compiler.
3. Without either, a CI machine (`CI=true`) compiles with `typescript7` and any other machine with `tsrs`.

The selection applies to every command that compiles, including `typecheck`, `build`, `dev:web`, the pre-push hook, and package scripts. Two gates always compile with `typescript6`: `verify-node-next-types` and `pnpm run check:windows-wine`. The compiler API that gates, Typert, tests, and editors import is the `typescript` dependency, TypeScript 6, whatever is selected. In CI, the repository variable `DSH_LEGACY_TYPESCRIPT_COMPILER` is the legacy switch, so all workflows change compilers together. The [compiler Agent Note](../.agents/notes/implemented/process/2026-11-28-typescript-7-native-compiler.md) records the decision, the mechanism, and the measurements.

Start a compiler only through the compiler entry, [`scripts/typescript-compiler.ts`](../scripts/typescript-compiler.ts). Command text runs `tsc-compat` with the arguments `tsc` takes: `tsc-compat -b tsconfig.client.json` in a package script, and `pnpm exec tsc-compat -b tsconfig.client.json` in a terminal, workflow, hook, or shell script; a repository script imports the module. The `verify-typescript-compiler` leaf of `pnpm run hygiene` rejects a compiler started any other way, because a bare `tsc` compiles with a different TypeScript major depending on the package whose script runs it.

`pnpm run typecheck:cross-check` type-checks again with the official compiler of the other TypeScript major: `typescript7` where `typescript6` builds, and `typescript6` where `typescript7` or `tsrs` builds. Pull requests run it as the required job `node 24 / typecheck (other TypeScript major)`, so an error that only that major reports fails the pull request.

`pnpm run verify-compiler-parity <compiler> <compiler>` compares any two of the three in step results, diagnostics, output file names, and output file bytes. Add `--outputs names` for a pair with `typescript6`, whose output text differs from the other two by design. The command removes the build output, so run it alone. Upgrade the `typescript7` and `tsrs` pins in one change, and run `verify-compiler-parity typescript7 tsrs` after it.

`typescript6` runs every compilation with an 8 GiB Node old-space limit; the limit is per compiler process, so concurrent build steps need additional memory. Across the process tree, a cold `typecheck` or `build` peaks near 8 to 12 GiB with `typescript6`, near 13 GiB with `typescript7`, and at 4.5 to 7 GiB with `tsrs`. `DSH_GATE_CONCURRENCY=1` runs the steps one at a time and lowers the `typescript7` peak of `typecheck` to about 9 GiB; `pnpm run build:official --serial` prevents build steps from overlapping even with `DSH_GATE_CONCURRENCY` set, and the DSH publication workflow uses this option.

Host and Client stay two aggregate programs because both sides declaration-merge the cordis `Context` interface under the same keys with different services; one program seeing both merges reports a collision. The collision exists only inside a `ts.Program` — module resolution never triggers it — which is why the solution may reference both aggregates and one paths facade may span both sides. Three disciplines follow:

- `tsconfig.base.json` never gains `include` or `files`: they would leak into every extending package project and narrow the facade's match-all scope.
- A script that builds a repo-wide `ts.Program` seeds `tsconfig.host.json` or `tsconfig.client.json` explicitly — never the root solution, because flattening both aggregates into one program collides the `Context` merges.
- A new package is registered in exactly one aggregate; only split packages carry both leaf configs, and shared leaves are registered in both aggregates when each side must type-check the same source. Having both a Node loader entry and a browser entry is not a reason to split a package; an ordinary Client plugin produces both runtime artifacts during the Client build phase.

Packages whose Host and Client sources require distinct compiler faces (for example, [`api/remotes`](../packages/api/remotes/README.md) for Host Typert generation versus generated Client `/remote` declarations, [`session-query/session-log-export`](../packages/session-query/session-log-export/README.md) for Node archive production versus its browser controller, and `experimental/liveshare-protocol` for Node wire codecs versus its browser viewer carrier) split into `tsconfig.host.json` and `tsconfig.client.json` leaves. Each split package-root `tsconfig.json` is therefore only a solution, and [`tsconfig.host.json`](../tsconfig.host.json), [`tsconfig.client.json`](../tsconfig.client.json), and direct consumers reference the matching leaf. The workspace `constraints` gate ([`scripts/check-workspace-constraints.ts`](../scripts/check-workspace-constraints.ts)) walks the reachable Project Reference graph and checks each referencing project's compiler face: a single-config target remains valid from either face, while a split target must name the matching leaf rather than its solution root or opposite leaf; it discovers split packages from the presence of both leaf configs, so new splits join the gate automatically.

`pnpm run build:artifacts` emits every artifact, checking and compiling only the package references of each compiler face. Client compilation waits for Host and Desktop bundling to finish: split compiler faces rewrite shared `lib/types` files read by those bundles. Client bundling follows Client compilation. The artifact order is:

```sh
pnpm run build:native-system
pnpm exec tsx scripts/generate-typert.ts
tsc -b <tsconfig.host.json references>
tsdown --env.DSH_BUILD_FACE host
pnpm --filter @deepseek-ai/dsh-desktop run bundle
tsc -b <tsconfig.client.json references>
tsdown --env.DSH_BUILD_FACE client
pnpm run build:web
```

<a id="cua-helper-build"></a>

**Computer Use helper.** `pnpm run build:artifacts` and `pnpm run build` also build the helper for the current macOS or Windows host architecture (arm64 or x64). Linux has no helper target. After changing native sources, run `pnpm run build:native-cua` to rebuild just the helper, then restart DSH. Neither startup nor plugin activation compiles or signs it.

On macOS, `--profile official` or `DSH_BUILD_CLIENT_PROFILE=official` selects the release bundle ID and requires [Developer ID signing](../packages/computer-use/cua-macos/README.md#use-this-package). Other builds use the development ID. The [Windows helper](../packages/computer-use/cua-windows/README.md#setup) is self-contained. Local builds write `native/.build/prepared/<arch>/selection.json` in the provider package, separate from the `native/bin` payloads that release jobs supply.

Set `DSH_SKIP_CUA_HELPER_BUILD=1` for a build that does not need the local helper, such as a CI job checking only client artifacts. This records the skip even if a previous helper exists. The Host can start, but the provider registers no Computer Use tools unless you supply an absolute `helperPath`. Unset the variable and rebuild to restore the local helper. A missing or invalid selection is an activation error, not a skip.

The Computer Use animator builds independently. On macOS and Windows, `pnpm --dir packages/computer-use/cua-animations run build:native` runs alongside these steps when the Swift toolchain or the .NET SDK is installed. A compilation error fails the build. A missing toolchain skips the animator with a warning, but does not skip the helper.

`pnpm run build:check` runs only `tsc -p tsconfig.host.json` and `tsc -p tsconfig.client.json` concurrently. Project mode checks each aggregate's repository-wide test and script program against the package declarations already on disk and never compiles a reference, so `build:check` neither detects nor rebuilds missing or stale `build:artifacts` output; missing output surfaces as compiler errors. `pnpm run build` runs both step sets as one [scheduled](../scripts/run-gates.ts) dependency graph: each aggregate check starts once its own face's package compilation finishes and overlaps the remaining artifact steps. In all three commands `DSH_GATE_CONCURRENCY` bounds concurrent steps (`1` runs them in dependency order) and `DSH_GATE_FAIL_FAST=1` stops the remaining steps at the first failure; otherwise a failure skips only its dependents, so independent errors are all reported. A failed step prints its own output, and any failure exits non-zero without writing the client build record.

Choose the command by what the change needs:

| Situation | Command |
|---|---|
| Iterating on package sources and needing runnable artifacts | `pnpm run build:artifacts`; `dev:web` and `dev:desktop` run it before launching |
| Type-checking tests, scripts, benchmarks, or website code | `pnpm run build:check` after the latest `build:artifacts`; rerun `build:artifacts` first when package sources changed |
| Before declaring TypeScript work complete | `pnpm run build:check` after the latest `build:artifacts`, or `pnpm run build` |
| Complete verification, as the required CI build lanes run it | `pnpm run build` |
| Type checks without the Web and Desktop artifacts | `pnpm run typecheck` |
| Lint or documentation code-block checks | `pnpm run lint` or `pnpm run doc-typecheck`; each prepares `host-contracts` itself |

PR artifact builders run `build:artifacts`; required Linux and Windows normal builds and public `typecheck` also check the repository-wide test and script programs. CI benchmark preparation additionally uses `--noCheck` for its disposable library outputs, relying on those required builds for diagnostics; other artifact builders keep package checking.

Both tsdown passes match `vendor/*`, `vendor/im/*`, `packages/*/*`, and `apps/cli`; the Host pass also matches `apps/desktop-host`. They neither scan build artifacts to discover Client packages nor maintain a Host/Client package filter list. Package-local tsdown configs select entries for the current phase through `DSH_BUILD_FACE`: an ordinary Client plugin produces both its Node loader and browser bundle during the Client phase; split Host/Client packages pass `hostPhase: true` to `clientBundle(...)` to produce their Host entry during the Host phase and only their browser bundle during the Client phase. Tsdown consumes only the JavaScript emitted to `lib/types` by the preceding tsc phase. Tsdown builds the matched workspace members concurrently, so `apps/desktop`, whose main bundle inlines workspace devDependencies from their `lib/` output, bundles in its own step after the Host pass ([Desktop README](../apps/desktop/README.md#bundled-workspace-dependencies)).

Typert analyzes Host types through `tsconfig.host.json` and generates Host reflection and Host-for-Client Remote declarations before package compilation. The source-only [`generate-typert.ts`](../scripts/generate-typert.ts) pass rejects workspace imports that require built output, including metadata dependencies that return to generated declarations. Host tsdown lowers source decorators without generating metadata again; Client tsdown also consumes the existing metadata. `pnpm run typecheck` generates metadata, compiles Host and Client packages in reference order, and checks each aggregate with `tsc -b` after its package compilation. It skips the native addon, bundles, Web, and the client build record. `lint`, `lint:fix`, and `doc-typecheck` prepare metadata and Host package declarations through `compile-referenced-projects.ts host-contracts`; generation failure stops dependent compilation. These declaration-only commands do not update runtime bundles: run `build:artifacts` before launching or testing built output. Documentation fences use `ts` for Host APIs and `ts client` for Client APIs; the checker compiles each face separately with its aggregate options and package references.

By default, `pnpm run build` and `build:artifacts` embed the root package version, the seven-character source commit, and a dirty marker when Git reports local changes. They inherit other caller-supplied `DSH_CLIENT_*` values unless you select a named profile. `pnpm run build:official` selects the `official` profile and omits the local dirty marker. Each successful artifact build writes a gitignored record that binds the exact public values to the Vite output and dynamic client bundles. Release packing and built Web tests reject a missing record or artifacts changed by a later partial build.

`pnpm run dev:web` runs `build:artifacts` first (`--skip-build` reuses existing artifacts). Set `DSH_BUILD_CLIENT_PROFILE=official` to use the official profile for both the initial build and subsequent client rebuilds. Watchers share one snapshot of the version, Git state and resolved profile for the session. They rewrite client artifacts, so `dev:web` does not validate the complete-build record.

`pnpm run build --profile local` explicitly selects local client branding, preserves repository version, commit and dirty metadata, and discards inherited client title and other public overrides. `build:official` retains its exact official values. [Desktop packaging](../apps/desktop/packaging/README.md#configuration-and-local-builds) selects the profile for each signing mode.

Static analysis and tests resolve workspace imports through the base `paths` map to `src` and must pass on a clean tree; gates that consume built `lib/` output declare that dependency explicitly. Generated Host-for-Client Remote declarations are the deliberate exception: the public `typecheck`, `lint`, and `doc-typecheck` commands generate them first, while internal `*:contracts-ready` scripts assume that an invoking public command or scheduler gate already depends on the Typert contract-generation pass or the complete build.

Business services declare callable methods on the Host with `@Remote` or `@RemoteScope`; the Host build generates Host-for-Client types and runtime contributions, and the Client's `api-remotes` composition loads those contributions under `ctx.remote` and scoped `agentCtx.remote` namespaces. See [API Gateway](api-gateway.md) for the generated artifacts on both sides, their assembly relationships, the SRC development fallback, and the Web build order.

If a relevant local check consumes built package output, build once first:

```sh
pnpm run build
```

`pnpm run hygiene` includes `publint`, which validates package entrypoints against the built `lib/*.js` files, and `verify-node-next-types`, which validates built declarations against a temporary NodeNext consumer. A fresh worktree has no bundled JS or declarations until `pnpm run build` runs; ordinary commits and pushes do not require that build unless their selected checks consume it.

### Environment variables

The real DeepSeek adapter and key-backed agent demos read credentials from the environment or from a gitignored `.env` at the repo root:

```sh
DEEPSEEK_API_KEY=sk-...
DEEPSEEK_BASE_URL=https://... # optional
```

`DEEPSEEK_BASE_URL` is optional and defaults to the public API. The e2e and Web Vitest configurations, and the snapshot configuration when `DSH_SNAPSHOT=record`, load the root `.env` themselves; `pnpm dsh` and `pnpm run demo:ptc` launched from the repository root read it as a project `.env`, which may not set `DEEPSEEK_BASE_URL`, so export that variable or put it in `$DSH_HOME/.env` for those launches. Never commit real credentials. The real-API e2e suites self-skip when `DEEPSEEK_API_KEY` is not set.

### Git integrations

`.i18n.yaml` records use Git's default text merge. A record conflicts only when both branches changed language-specific content in the same heading section; resolve the Markdown, then rerun `pnpm run verify-translation-pairing --write <pair>`. If `pre-merge-commit` rejects an otherwise clean merge, Git leaves the complete result staged without a commit; repair the failure and run `git commit`, or run `git merge --abort`.

lefthook is configured in `lefthook.yml` as a fast local checkpoint:

- `pre-commit` verifies staged pairing records against the staged owner blobs, validates staged files with the project-free `.oxlintrc.staged.json` profile and applies Oxlint fixes with one bounded retry, checks the staged diff for whitespace errors, checks pi-ai provider metadata when its inputs or generated file are staged, and runs the vendor manifest guard.
- `pre-merge-commit` performs the same index-backed pairing check before Git creates an automatic merge commit.
- `pre-push` runs `pnpm run typecheck`, which generates Typert contracts without bundling before the Client TypeScript check and checks both aggregates.

The vendor manifest guard checks that changes under `vendor/*/src` are staged with the matching `vendor/README.md` manifest update, and changes under `vendor/im/*/src` with `vendor/im/README.md`. Read the owning README before editing vendored code.

The pi-ai check regenerates expected metadata in memory. It rejects stale data without rewriting or staging files. After a pi-ai dependency or generator change, follow the package's [provider metadata update steps](../packages/llm/llm-pi-ai/README.md#generated-provider-metadata).

Apart from the scoped pairing and provider metadata checks, the hooks intentionally do not run tests, snapshots, documentation checks, builds, or hygiene. Contributors run the [checks relevant to the changed behavior](../AGENTS.md#run-relevant-checks-locally) once; CI owns exhaustive coverage, built-artifact smokes, and the Node 24.22.3, latest 24, and 26 compatibility matrix. Because a local hook can be skipped or left uninstalled, the static CI lane repeats the whitespace check: `git diff --check` over the pull request's changes since its merge base with the base branch.

Contributors can opt into the comprehensive local gate set with `pnpm run check:all`. The command is independent of the Git hooks and is not an agent instruction.

Outside CI (`CI` other than `true`), default worker counts follow the [local worker budget](../scripts/parallelism.ts): 12 for gate schedulers, `build`, `typecheck`, Oxlint, and publint, and 48 for Vitest forks and local coverage. `doc-sync`, `test:docs`, `hygiene`, and `check:all` run at most 8 gates at once, in CI as well. `os.availableParallelism()` reports host CPUs rather than a container's CPU quota, so uncapped defaults oversubscribe shared hosts. CI keeps the runner's CPU count. `DSH_GATE_CONCURRENCY`, `DSH_OXLINT_THREADS`, `DSH_COVERAGE_MAX_WORKERS`, and Vitest `--maxWorkers` override the defaults.

`run-gates` gives the CLI help generator one child at a time; direct `pnpm run verify-cli-help` uses the standalone worker budget. `DSH_CLI_HELP_CONCURRENCY` overrides that child limit with a positive integer validated before startup. Each invocation retains its private `DSH_HOME` and `DSH_AGENTS_HOME` and 30-second deadline.

### CI gates

The keyless [CI workflow](../.github/workflows/ci.yml) groups independent gates into broad lanes and runs a smaller compatibility signal across supported Node versions. Artifact consumers wait for one build within their lane. Coverage partitions reuse file timings scoped to their platform and runner pool to balance work within the configured worker limit. On pull requests, [CI Windows](../.github/workflows/ci-windows.yml) and [CI Python](../.github/workflows/ci-python.yml) run as separate workflows so you can re-run each independently. Required benchmarks run separately on standard GitHub-hosted Linux; the [benchmark runner reference](../benchmarks/AGENTS.md) owns routing and the job timeout. The separate real-API workflow runs `pnpm run test:e2e` with its configured worker bound. See [scripts/run-gates.ts](../scripts/run-gates.ts) and the workflow files for the current gate and job inventory.

Opening, updating or reopening a draft pull request defers Linux and Windows coverage, web snapshots and Windows observational checks on the first attempt of each run. The main builds, benchmarks and Python checks still run. Select **Re-run all jobs** on the latest **CI** or **CI Windows** run to check that platform early. A partial retry can run deferred work downstream of a retried job and leave other jobs skipped.

Drafts report `draft Linux checks` and `draft Windows checks`. Marking a pull request ready for review triggers both full workflows without a new push. Resolve merge conflicts first so GitHub can start the workflows. Only full checks on a ready pull request can supply the required Linux and Windows verdicts.

The separate [native add-on workflow](../native/system/README.md#development) defers its macOS builds on drafts.

Hosted Linux web snapshot jobs reuse Chromium and WebKit binaries for the Playwright version installed in `apps/web`. Only the first shard on a master push fills a missing cache. Playwright still installs system dependencies and any missing browsers.

On hosted runners, Linux and Windows jobs that install the workspace dependencies restore the pnpm store from a lockfile-keyed cache. A master push fills a missing shared entry once, from `node-24` on Linux and `windows-build` on Windows; pull requests only read it. Hosted Windows jobs keep the store under runner temp on the workspace volume, while the persistent self-hosted pools keep their own store.

On each master push, [CI master](../.github/workflows/ci-master.yml) runs Wine and calls the same Linux, Windows, and Python workflows as pull requests. [Python runtime CI](../.github/workflows/build-exe-for-python-sdk.yml) checks only Linux x64 and Windows x64 on pull requests, using `build:artifacts`. Master pushes use the same build for those two targets and full builds for the other three: Linux ARM64 and both macOS architectures.

[Sandbox](../.github/workflows/sandbox.yml) runs the full unit suite and Seatbelt tests in separate jobs on Apple silicon and Intel Macs. On Linux it checks bubblewrap and Landlock confinement. Both Landlock jobs also test installation from packed tarballs.

Sandbox runs on every master push and on pull requests that change the workflow file. You can also run it manually. A new manual run supersedes earlier manual runs on the same ref.

If attempt 1 or 2 of a master push fails or times out, [CI master retry](../.github/workflows/ci-master-retry.yml) asks GitHub to rerun failed or timed-out jobs and their dependents in the same run. Manual reruns count toward this limit. To check whether a job recovered, compare the same job and shard across attempts of that run.

Each master push runs independently, so checks for different pushes can run in parallel as capacity permits. Later pushes and manual runs neither replace queued checks nor cancel running ones. This applies to CI master and its nested workflows, [E2E](../.github/workflows/e2e.yml), the [dsh](../.github/workflows/release.yml) and [vendor](../.github/workflows/release-vendor.yml) release rehearsals, [Sandbox](../.github/workflows/sandbox.yml), and [Node Addon System](../.github/workflows/node-addon-system.yml) when its path filters match. Updating a pull request cancels its superseded runs.

For pull requests, require `windows checks passed` in branch protection. Both `windows-coverage` shards must succeed, and `windows-coverage-report` must confirm that every file meets its threshold. Neither the shards nor the report need separate branch protection rules. Failures in Windows observational steps do not block the pull request.

[CI standby](../.github/workflows/ci-standby.yml) checks the self-hosted pools twice daily, independently of pushes. The credential-free dependency-layout and dsh/vendor pack rehearsals use the self-hosted Linux pool only with `DSH_CI_FAILOVER_LINUX=selfhosted` on trusted master pushes or same-repository, non-fork, non-Dependabot pull requests. Manual rehearsals and publication stay hosted. See the [failover runbook](../.agents/notes/implemented/process/2026-07-26-ci-failover-runbook.md) for routing and capacity limits.

### Daily commands

The root [contributor instructions](../AGENTS.md#commands) summarize common commands, while [`package.json`](../package.json) and [scripts/run-gates.ts](../scripts/run-gates.ts) own the current script and gate inventories. Select the smallest checks that cover the changed surface. Documentation changes use `pnpm run doc-sync`; package-public behavior changes also update the owning README or JSDoc, and built-artifact checks require `pnpm run build` first.

### Profile runs

Run the repository build separately before using these source-checkout demos:

```sh
pnpm run build
```

The one-shot Headless coding agent needs `DEEPSEEK_API_KEY` in the environment or repo-root `.env`:

```sh
pnpm dsh --profile headless "summarize this workspace"
```

The PTC demo uses the default Headless `run_code` interface. For direct tool calls, pass [the native overlay](user/develop/basic/tool.md#headless) to `dsh headless`.

```sh
pnpm run demo:ptc -- "summarize this workspace"
```

### Application commands

Web and Desktop share one command pair. `start:*` launches the artifacts of a prior `pnpm run build` or `build:artifacts`; `dev:*` runs `build:artifacts` first and then launches. Web additionally keeps client bundles rebuilt on source edits, because its Host runs from source while the browser loads built bundles:

```sh
pnpm run start:web       # serve built Web artifacts through the source launcher (the same launch as pnpm dsh web)
pnpm run dev:web         # build, serve, and rebuild Web client bundles on source edits
pnpm run start:desktop   # launch built Desktop artifacts
pnpm run dev:desktop     # build, then launch Desktop
```

Arguments after a Web command reach `dsh web`, for example `pnpm run dev:web --no-open --port 3081`; `dev:web` also accepts `--skip-build` to reuse the existing artifact tree and `--no-serve` to run only the rebuild watchers beside a server started elsewhere. `--poll[=ms]`, which the `dev:web` script passes, switches the tsdown and vite watchers to polling, and the compiler's watcher only with `typescript6`: on a mount that delivers no file events, a native compiler emits `lib/types` once and not again, so set `DSH_LEGACY_TYPESCRIPT_COMPILER=1` there. If `typescript7` in watch mode leaves untracked `.js`, `.d.ts`, or map files in a package's `src` directory, delete them. To test [Client package isolation](../packages/client/modules/README.md#script-isolated-packages), pass `--isolate <entry-id>[:mode]` once per Loader entry. A bare entry id selects `script`; use `--isolate=ui-schedule:style` for scoped styles only, or `scriptandstyle` for both. Its temporary overlay is the last `--patch`; a missing entry logs `patch: entry "<id>" not found` and remains unpatched. The Web and Desktop commands use the normal Harness home; the [Desktop README](../apps/desktop/README.md) describes when Desktop keeps a local development home instead. The root `Makefile` names the same commands as `make web`, `make dev-web`, `make desktop`, `make dev-desktop`, and `make build`; `ARGS='--no-open'` forwards options.

`pnpm dsh`, `start:web`, and `dev:web` start the source launcher with `--heapsnapshot-near-heap-limit=1` and `--report-on-fatalerror`. A process that exhausts its V8 heap writes one `Heap.*.heapsnapshot` as the heap approaches its limit and a `report.*.json` diagnostic report when it aborts, both in the repository root, which Git ignores. Writing a snapshot of a multi-gigabyte heap blocks the process for tens of seconds, needs free memory beyond the heap, and occupies about as much disk as the heap; open it in Chrome DevTools under Memory. Both files contain process memory, including credentials such as `DEEPSEEK_API_KEY` and Session content, so keep them on trusted machines and do not attach them to Issues or chats.

### TODO markers

Use one of three comment tags to flag known issues in the code, ordered by urgency:

- `FIXME` — an issue that should block a new release. A release should not ship with an open `FIXME` unless reviewers explicitly agree the change can be merged anyway.
- `TODO` — an issue that should be fixed soon, once we have the resources.
- `XXX` — an issue that we may fix someday; lowest priority, no commitment.

Pick the tag that matches the urgency so anyone scanning the code can tell a release blocker from a someday-maybe.

### Documenting types verbatim (`ts type-equiv`)

The [subsystems](subsystems/README.md) pages paste source-equivalent declarations together with their original JSDoc so a reader sees the exact type definition and source contract. To keep a paste from drifting when source changes, fence it as ` ```ts type-equiv ` (instead of ` ```ts `) and register it in `scripts/type-equiv.manifest.json` with the source file and symbol it mirrors:

```json
{ "doc": "docs/subsystems/session.md", "symbol": "SessionEvent", "source": "packages/core/session/src/types.ts" }
```

`pnpm run verify-type-equiv` (part of `doc-sync`) then extracts that symbol's declaration and attached JSDoc from source via the TypeScript parser and asserts the block matches both. For a class whose implementation bodies do not belong in the catalog, use ` ```ts public-api ` and set `"projection": "public-api"`; the checked projection retains the public fields, constructor, accessors, methods, and original class/member JSDoc while omitting bodies and private or protected members. Comparison ignores whitespace and non-JSDoc comments but requires every original JSDoc comment, including member documentation, so readers see the source contract beside the exact type definition. The gate enforces a 1:1 correspondence by document, symbol, and projection between primary blocks and manifest entries; a paired `.zh.md` block reuses its unsuffixed sibling's entry only when the whole tracked fence sequence is byte-identical and ordered identically. `doc-typecheck` applies the same derivative rule to compilable fences, while skipping both source-equivalence fence kinds from compilation and its opt-out ratio. Upgrade guides in version directories older than the root package version are frozen; their examples are excluded from current-API compilation. When you change a documented declaration or its JSDoc, the gate fails until you update the paste; when you add or remove a primary block, update the manifest in the same change.
