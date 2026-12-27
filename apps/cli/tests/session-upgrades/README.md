---
description: "Resume original Sessions from published npm releases with a built dsh, check two new turns and compare coverage by release."
---

# Test Session upgrades

English | [中文](README.zh.md)

## Summary

Run the built checkout against [historical npm recordings](catalog/) before a release. Each case preserves original Session bytes, related logs, attachments and example project files. Replay works on copies. Two independent processes must continue the same conversation. The default check uses a loopback model and needs no API key.

## Table of Contents

- [Run the checks](#run)
- [Read the coverage report](#report)
- [Continue a conversation](#chat)
- [Record a case](#record)
- [Generate a mixed sequence](#fuzz)
- [Dev Note](#dev-note)

-----

<a id="run"></a>
## Run the checks

Use the repository's [Node and pnpm versions](../../../../docs/development.md) on macOS or Linux with Bash and the usual DSH sandbox dependencies. Install from the repository root. `verify` and `inspect` work before building. Build the checkout before replay, chat or recording with the SDK client.

```sh
pnpm install --frozen-lockfile
pnpm run session:upgrades verify
pnpm run build:artifacts
pnpm run session:upgrades replay
```

Use `--version 0.1.3-alpha.2` to select one npm writer, or `--case` with a case directory name. All commands default to [catalog/](catalog/). If you use `--catalog` to record elsewhere, pass the same directory to each subsequent command. Use `inspect` to print the original JSONL with one header per Session, including packed rows.

```sh
pnpm --silent run session:upgrades inspect --case 0.1.1-rc.1-denied
pnpm run session:upgrades replay --case 0.1.0-rc.2-files
pnpm --silent run session:upgrades replay --html upgrades.html --json > upgrades.json
```

Use `--help` or `-h` for the full option list. `--json` applies to `record`, `verify` and `replay`. For keyless replay, `--jobs 4` runs four cases concurrently and keeps report rows in catalog order. The default is one. `inspect` and `chat` require a case ID without a version filter.

`verify` checks hashes, writer identity, format headers, child links, ordered tool outcomes, attachments and workspace contents. The [offline tests](catalog.spec.ts) also run the current strict parser. Full replay runs the built `apps/cli/lib/bin.js` with the SDK profile, `sdk-preset` for named presets and `sdk-minimal` for the plain JSONL case. Auto review needs its matching plugin. The SDK opens the original ID and relocates the working directory. A final execution host or a missing working tree stops replay before launch. The host and worktree scenarios switch back before recording ends. A peer or a separate worker root gets its own continuation test. Child logs are checked with their parent.

The loopback endpoint checks the historical code, message order, tool exchanges, job notifications, offloaded images and remaining context after compaction. Except in the chat preset, which has no local file tools, the reader must use a tool to read fresh bytes from `checkpoint.txt`. The next process must see the first reply and recall the new checkpoint. Each completed answer must be durable. The runner checks the committed prefix, unchanged older generations, permission settings, preset and turn outcomes. A refusal before the first turn must leave the Session files unchanged.

-----

<a id="report"></a>
## Read the coverage report

Use `--html` with a new filename on `verify` or `replay`. The [PR workflow](../../../../.github/workflows/session-upgrades.yml) publishes `session-upgrade-coverage` for changes to the catalog and reader paths it lists. Download the artifact and open `index.html` offline. Select a release or cell to see the cases and retry commands. Use **Removed** for tools missing from the newest cataloged tag.

Coverage measures the union of the selected releases. A tool counts only with a successful result in a release that declared it. `!` means a historical tool error and `?` means the writer stopped before a result. Both can pass replay. The [tag inventory](releases.json) comes from the tool catalog, known event types, application bundles and preset files. The [coverage tests](report.spec.ts) require an example for every declared name. Tool modes include `native`, `code`, `both` and `ptc`. Other mechanisms include Ralph handoff, parallel workflows, autonomous goal rounds, subagent trees, team communication, forks, rewinds, hooks, approvals, schedules and jobs. The report reads tool modes and parallel calls from the logs. Writer profiles and delegate names come from the launch plan. Gray cells indicate no sample for that version.

Before release, run full keyless replay against the built release checkout even if no changed path triggered the optional workflow. The two `0.1.1-rc.1` recordings exercise `permission/preset.origin`. A reader that rejects this field fails both cases. Use `replay --version 0.1.1-rc.1` to check the default and explicit selections separately.

The runner finishes the selection and exits nonzero on any failed case. Only a full offline verification or full keyless replay also rejects unlisted directories. Text output gives a stage and retry command. With `--json`, read `reason` and `retry` in the result instead. Each verified case identifies the root `sessionId`, `writerVersion`, log counts, tools, mechanisms and physical events. Only replay reports the built `candidate`. Use `pnpm --silent` to keep pnpm diagnostics out of redirected JSON on failure.

-----

<a id="chat"></a>
## Continue a conversation

After the build, set `DEEPSEEK_API_KEY` in the launch environment. Live commands send the key, selected conversation and new prompts to the release's default DeepSeek endpoint or to `DEEPSEEK_BASE_URL` if set. Check that you trust the endpoint. Requests can incur charges. The recorder refuses to save a live key or custom endpoint name found in a recording. The runner isolates the home and project, disables telemetry and optional Session-log upload, and never copies credentials from your normal DSH home. Live chat may use tools under the saved permissions. Use only trusted catalogs.

```sh
pnpm run session:upgrades replay --live
pnpm run session:upgrades chat --case 0.1.0-rc.2-files
```

Live replay selects one real-provider recording per published format unless you name a specific case. It checks recall of both values, durable replies and restart. It asks for text only and skips the local request inspection and file challenge. In chat, ask which area the edit selected. Send EOF (Ctrl+D) to discard the copy.

-----

<a id="record"></a>
## Record a case

The [recording plans](scenarios.ts) start with `0.1.0-rc.2` and include `0.1.3-alpha.2` for V2. No release wrote V1. See the [historical formats](../../../../docs/persistence-changes/historical-formats/README.md) and [npm versions](https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions). Use a new directory. Recording needs registry access and, for the V2 writer's `fs-ext` lock, Python and a C++ toolchain.

```sh
sample=$(mktemp -d)
pnpm run session:upgrades record --case 0.1.3-alpha.2-fork --catalog "$sample"
pnpm run session:upgrades replay --case 0.1.3-alpha.2-fork --catalog "$sample"
```

`record` selects scripted tasks. `record --live` selects real recordings and passes the API key to the historical CLI. The [installer](writers.ts) constrains resolution by publication time, disables npm install scripts, rebuilds the V2 lock binding, and verifies the installed DSH versions. The released CLI executes the calls and writes each log. Local fixtures supply model responses, external data and test accounts. The recorder publishes a completed directory in one rename. If a forced shutdown leaves a `.recording-` directory, check it before removing it. A subprocess output limit preserves only the captured prefix. Interruptions stop a process either inside a tool or after a tool result reaches the next request.

Only recording needs the relevant optional software. Browser cases use Chrome with a disposable profile (`DSH_TEST_CHROME` can name the executable), PowerShell uses `pwsh` (`DSH_TEST_PWSH_DIR` can name its directory), and Office cases use LibreOffice and PDF rendering tools. The early `followup_task` case loads two private Team plugins from the matching local Git tag `dsh-v0.1.0-rc.8` because they were absent from npm. The [adapter](fixtures.ts) checks their source list and blob IDs before compiling them. The CLI, loop, tool registry and Session writer are the npm versions.

To extend the catalog, add a scenario with synthetic data, expected events, outcomes and final files. Inspect the decoded logs and files for private content and replay the case. Add the whole directory. Its `case.json` manifest includes npm integrity values for the CLI, Session and JSONL packages. Never replace recorded generations. Keep these inputs separate from [normalized snapshots](../../../../snapshots/AGENTS.md). For a new writer, fetch the corresponding tag and regenerate the reference with `node --import tsx/esm apps/cli/tests/session-upgrades/collect-releases.ts`. Review its output before updating `releases.json`. With the local tags available, run the same command with `--check` to compare the file with the tags.

-----

<a id="fuzz"></a>
## Generate a mixed sequence

Append `-mix-` and twelve lowercase hexadecimal digits to a supported writer version. The [seed](fuzz.ts) chooses paths, parallel calls, permissions, recovery and five operations on the evolving file contents. The same seed reproduces the plan. IDs and timestamps vary. Keep new seeds in a scratch catalog until reviewed.

```sh
sample=$(mktemp -d)
id=0.1.3-alpha.2-mix-5b066300040b
pnpm run session:upgrades record --case "$id" --catalog "$sample"
pnpm run session:upgrades replay --case "$id" --catalog "$sample"
```

<a id="dev-note"></a>
## Dev Note

None.
