---
description: "Run the built dsh against unmodified Sessions from published npm releases and check that a user can continue the conversation after a restart."
---

# Test Session upgrades

English | [中文](README.zh.md)

## Summary

Run the built checkout against the [catalog](catalog/) to find upgrade failures before a release. Each case contains a conversation produced by an installed npm release, the files it needs, and a checksum for each file. Replay works on copies and checks two turns in separate processes. The default run uses a local model endpoint and needs no API key.

## Table of Contents

- [Run the checks](#run)
- [Continue a conversation](#chat)
- [Record a case](#record)
- [Dev Note](#dev-note)

-----

<a id="run"></a>
## Run the checks

Use the repository's [Node and pnpm versions](../../../../docs/development.md) on macOS or Linux. From the repository root, install dependencies and build the candidate before replay. The catalog contains POSIX paths and examples that use Bash.

```sh
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run session:upgrades verify
pnpm run session:upgrades replay
```

`verify` checks the inventory, file hashes, writer identity, format headers, child links, attachment bytes, tool results and workspace contents. A tool name ending in `!` marks a recorded tool failure. Use `--version 0.1.3-alpha.2` to select one writer or `--case` to select a directory name. To read the original JSONL, including packed rows, use `inspect`. Each Session starts with its own header.

```sh
pnpm --silent run session:upgrades inspect --case 0.1.1-rc.1-denied
pnpm run session:upgrades replay --case 0.1.1-rc.1-denied
pnpm --silent run session:upgrades replay --json > upgrade-results.json
```

`replay` starts the built `apps/cli/lib/bin.js --profile sdk`, resumes the original root ID and relocates its working directory through the SDK. The local endpoint checks the historical project code, assistant answer, tool calls and results that should still be visible after compaction. The candidate must read a new file in that workspace, commit its answer and recall a new checkpoint after a restart. The check compares the persisted turn outcomes and original bytes. An older generation must remain identical. An append to the same generation must preserve the existing prefix.

A failed case prints its error and a command to repeat it. The runner continues through the selection and exits nonzero if a case fails or the catalog has unlisted entries. The JSON report includes the candidate version, Session IDs, observed tool names and physical event types. Use `pnpm --silent` to keep pnpm diagnostics out of redirected JSON on failure. The [offline tests](catalog.spec.ts) check the recordings independently of reader compatibility. Full replay is a separate release check.

-----

<a id="chat"></a>
## Continue a conversation

Set `DEEPSEEK_API_KEY` in the launch environment for these commands. They send the key, selected conversation and new prompts to the release's default DeepSeek endpoint or to `DEEPSEEK_BASE_URL` if set. Check that you trust the configured endpoint. Requests can incur charges. Each invocation uses a temporary home and project. It disables telemetry and the optional Session-log upload. The runner never copies credentials from your normal DSH home.

```sh
pnpm run session:upgrades replay --live
pnpm run session:upgrades chat --case 0.1.0-rc.2-files
```

Live replay selects one real-provider recording per published format unless you name a case. It asks DeepSeek to recall the original code and then the new checkpoint. In chat, try asking which survey area the edit selected. Send EOF (Ctrl+D) to end the conversation and discard the copy. Live chat can run tools with the saved permissions. Use only trusted catalogs.

-----

<a id="record"></a>
## Record a case

The [scenario list](scenarios.ts) assigns tasks to npm versions starting with `0.1.0-rc.2`. The V2 writer is `0.1.3-alpha.2`. There was no published V1 writer. See the [historical formats](../../../../docs/persistence-changes/historical-formats/README.md) and [npm inventory](https://www.npmjs.com/package/@deepseek-ai/dsh?activeTab=versions). Interruptions and context overflow exercise every published format. Other cases distribute tool use, failures, permissions, planning, child Sessions, attachments and retired tools across releases.

Use an empty destination to regenerate a sample for review. This example needs npm registry access, Python and a C++ toolchain for the V2 writer's `fs-ext` lock.

```sh
sample=$(mktemp -d)
pnpm run session:upgrades record --case 0.1.3-alpha.2-fork --catalog "$sample"
pnpm run session:upgrades replay --case 0.1.3-alpha.2-fork --catalog "$sample"
```

`record` selects scripted cases by default. `record --live` selects real-provider cases and passes the API key to the historical CLI. The [installer](writers.ts) restricts npm resolution by publication time, disables install scripts and rebuilds only the required V2 lock binding. It checks the installed DSH versions before launch. The historical headless or SDK profile executes the tools and writes the logs. Local model responses drive scripted calls, including retry and overflow responses. Interruption stops the process after a tool result reaches the next request.

To extend the catalog, add a scenario with its expected events, tool outcomes and final files. Use synthetic data. Inspect the decoded recordings and workspace for private content, replay the case, and add its complete directory with `case.json`. Each manifest records npm integrity values for the CLI, Session and JSONL packages. Existing case directories are never overwritten. Keep these physical inputs separate from [normalized Session snapshots](../../../../snapshots/AGENTS.md).

<a id="dev-note"></a>
## Dev Note

None.
