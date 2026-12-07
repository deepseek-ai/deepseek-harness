---
kind: upgrade-guide
description: "ForgeFailure.code and ForgeReadiness.state gain tool-missing, which forge-github and forge-gitlab return when gh or glab is not found, so an exhaustive switch over either no longer compiles."
---

# `ForgeFailure.code` and `ForgeReadiness.state` gain `tool-missing`

English | [中文](guide.zh.md)

## Change

`ForgeFailure['code']` and `ForgeReadiness['state']` from `@deepseek-ai/dsh-experimental-forge` add `'tool-missing'`: the command-line tool the provider runs was not found on the host machine, so every read fails until it is installed. [forge-github](../../../../packages/experimental/forge-github/README.md#use-this-package) returns it when the machine finds no program at `ghCommand`, with the message `gh was not found: <ghCommand>`, and [forge-gitlab](../../../../packages/experimental/forge-gitlab/README.md#use-this-package) when it finds none at `glabCommand`. Both reported `unavailable` before, with a message that repeated the whole command line. Readiness checks, status polls, check reads, review reads, diffs, file reads, viewer lists, and descriptions can all carry it.

A third-party plugin is affected when it switches exhaustively over either union, ending in `assertNever` or typing a `Record<ForgeFailure['code'], …>` or `Record<ForgeReadiness['state'], …>`, which then fails to compile, or when it recognizes a missing `gh` or `glab` by the text of an `unavailable` message. A provider that never returns `tool-missing` keeps working unchanged.

## Migration

1. Search for `ForgeFailure['code']`, `failure.code`, `ForgeReadiness['state']`, `readiness.state`, and `assertNever(` over either in your plugin, and add a `'tool-missing'` case to each exhaustive switch or record. Read it like `unavailable` when you have no installation guidance to show.
2. Replace a match on the text of an `unavailable` message with a check for the `tool-missing` code or state.
3. A provider that runs a command-line tool may return `{ code: 'tool-missing', message }` from any read that resolves to `ForgeFailure`, and `{ state: 'tool-missing', message, signIn: null }` from `readiness`, when the tool is not found.
4. Run your typecheck; it passes once every exhaustive switch names the new member.
