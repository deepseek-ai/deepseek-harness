# Agent Note: An SDK profile that mounts the Web agent presets

Status: implemented
Archived: 2026-12-13

English | [中文](2026-12-09-sdk-preset-profile.zh.md)

## Problem

An SDK embedder that wants its Agents to behave like the Web app's had no shipped composition to select. The `sdk` profile composes one Agent on the Host plane; it tracks the `standard` preset through a comparison with recorded exceptions, and nothing ships for `ptc`, `chat`, `minimal` or `cordis`. Embedders rebuilt those presets with launch patches, and the rebuilt compositions drifted from the declarations: a PTC patch that only swaps the root tool registry keeps the workflow tools and `cordis_inspect` that the `ptc` preset leaves out. The SDK server also mounted no preset, so a profile could not reuse the declarations even when it carried them.

## Decision

- A shipped profile `sdk-preset` stacks `dsh-base`, `dsh-sdk-app` and a patch-only bundle `dsh-sdk-preset`. The bundle switches off every Host row a preset declares as a child, enables `agent-preset-registry` with the default `standard`, and applies the preset declarations of `dsh-web-app`.
- The bundle also makes each Host row that can run without a browser the one Desktop runs: it restores live configuration reload, which `dsh-sdk-app` switches off, and inserts the `subagent-model-selection-settings` row. Each remaining Host difference is recorded with its reason in `apps/cli/tests/profiles/sdk/parity-exceptions.ts`.
- The declarations are generated copies. `pnpm run gen-sdk-preset-patches` writes them from the Web bundle's patch list, and `verify-sdk-preset-patches` rejects a stale copy.
- The SDK server mounts a preset before it publishes an Agent when the composition provides `agentPresets`: the registry default for a created Session, the recorded preset for a resumed one, and the default when the log records none. A missing declaration rejects the request.
- A caller selects the preset by restating the registry row's `config.default` in a launch patch. The SDK protocol is unchanged.
- The `sdk` and `sdk-minimal` profiles are unchanged.

## Alternatives considered

**Mount the presets in the `sdk` profile.** One SDK composition would remain. Every existing patch that names an Agent row by id would stop applying without an error, because the row stays in the tree switched off: 20 of the 47 recorded SDK scenarios carry such patches, and so do embedders' launch patches written for an earlier release.

**One shared bundle listed by both the `web` and the SDK template.** The declarations would have one file. A stored profile's bundle list migrates only when it equals a retired tuple exactly, so a Web profile with an optional bundle enabled would keep its old list and lose every preset.

**Symbolic links to the Web bundle's files.** `npm pack` and `pnpm pack` omit them, so the published bundle would carry no declaration.

**One flat SDK profile per preset.** A preset's isolation groups, its own skill layer and a complete persona are properties of a mounted preset. Rendering them as Host rows would need a second implementation of mounting, and the result would differ from the Web Agent in structure.

**Keep live reload off, as in `sdk`.** One stdio connection would never see a plugin replaced. A `plugin_manager` change would then report that a restart is required where the Web app applies it, and an edited preset would reach no Session until a restart, so one preset would behave differently in the two products.

**A preset parameter in the SDK protocol.** No current consumer chooses per connection or per Session, and a launch patch already selects the default. The parameter can be added when one does.

## Consequences

Two SDK compositions ship. The `sdk` profile keeps its recorded differences from `standard`; the first model request of an `sdk-preset` Agent differs from the Desktop Agent of the same preset by the graphical context a Web Host adds and by the primary runtime, which the SDK application takes from `DSH_PRIMARY_RUNTIME`. Live reload runs, so a `plugin_manager` change or a profile patch edit applies to the running process; a reload that restarts the agent loop ends the connection's earlier Sessions until the runtime restarts. A launch patch cannot name a preset child by id: it restates the `config` of the declaration row, and a patch on the Host row of the same id changes a row that stays off. A Session created here records its preset. The `sdk` profile has no registry and resumes such a Session from its Host rows, and the headless one-shot runner refuses it.

## Testing

The generator's spec covers a missing, changed and leftover copy and a stale patch list. `verify-cordis-config` checks that no preset child is active on the Host plane of either composition that mounts presets, and its spec shows a rejected composition. SDK server specs cover the created Session, a resume after the default changed, a resume without a record, and a missing declaration. `preset-parity.expected.e2e.ts` launches `sdk-preset` through the SDK client and compares the first model request of each preset with the Desktop Agent of that preset. `preset-config-parity.expected.e2e.ts` compares every plugin row of the two compositions and rejects a Host difference without a recorded reason. `preset-live-reload.expected.e2e.ts` covers a bundle enabled mid-turn and a preset edited mid-connection. The recorded Session `snapshots/sdk/preset-session-resume` replays creation, a tool call, and a resume in a fresh process, and fails when the resuming process composes other tools.
