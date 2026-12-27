---
description: "Use the Web app’s Agent Mode, Chat mode, Legacy mode and Minimal presets from an SDK client."
kind: "package-bundle"
---

# `@deepseek-ai/dsh-sdk-preset`

English | [中文](README.zh.md)

## Summary

Use `dsh --profile sdk-preset` to run an SDK Agent with the same tools and prompts as the corresponding Web preset. New sessions use Agent Mode (`ptc`) by default. A launch patch can select `chat`, `standard` (Legacy mode) or `minimal`. This profile supports live configuration reload. The separate `sdk` profile composes its Agent on the Host.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Launch the profile directly, or select it from an SDK client: `profile="sdk-preset"` in the Python `HarnessConfig`, `profile: 'sdk-preset'` in the TypeScript client options. The transport, model selection, credentials, permission mode and Session storage are those of the [SDK application](../sdk-app/README.md).

```sh
export DSH_HOME=/absolute/path/to/example-dsh-home
dsh --profile sdk-preset
```

To use Minimal mode for new sessions, set the registry’s `config` in a launch patch.

```yaml
- id: agent-preset-registry
  config:
    default: minimal
```

A resumed Session uses the preset its log records. For both launch patches and recorded sessions, `cordis` is an alias for `standard` unless the profile defines its own `cordis`. A Session without a recorded preset uses the current default and records it with its next turn. Subagents inherit the parent’s preset. An unresolved preset fails the request.

The profile runs live configuration reload, as the Web app does and the `sdk` profile does not. A `plugin_manager` change, or an edit of the profile's `cordis.patch.yml`, applies to the running process: a bundle the model enables offers its tools from the next step of the same turn, and an edited preset declaration composes the Sessions created afterwards while a running Session keeps the composition it started with.

Rows fall into two groups for patches:

| Target | Rows | How a patch reaches them |
|---|---|---|
| Host services | model adapters, MCP clients, sandbox policy, persistence, `llm-retry`, `action-cards`, `subagent-model-selection-settings`, the registry row | By id, as in the `sdk` profile |
| Agent rows | the child rows of a preset, such as `persona`, `tool-web`, `tool-subagent`, `compaction-basic` | By restating the `config` of the declaration row `preset-<id>` |

A patch replaces the whole `config` of the row it names, so a patch on `preset-standard` restates `id`, `order` and the complete `plugins` list. Read the shipped list with `dsh --profile sdk-preset --dump-default-config`, edit the child rows, and write the result back. A patch on the Host row that shares a child's id, such as `tool-web`, changes a row this profile keeps switched off. `system-prompt.personaSuffix` does not reach an Agent either, because a preset's `persona` row replaces the Host persona; set `suffix` on that child row instead.

Tools a Host row registers reach the Agents of every preset; an MCP client inserted by a launch patch is such a row. The Host row `subagent-model-selection-settings` holds the child model routes that the presets' `subagent` tool may select. It mounts as in the Web app, with no route authorized and no default route, and a launch patch configures it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) switches off each Host row that a preset declares as a child: the 22 `dsh-base` rows the Web bundle also switches off, and six rows `dsh-sdk-app` inserts on the Host plane (`time-context`, `tool-schedule`, `tool-ask-user`, `present`, `tool-document`, `tool-cordis`). A row active on both planes would register once for the process and once for each Session. The services those rows register into stay on the Host plane.

The same file makes the remaining Host rows those of the Web composition wherever a row can run without a browser: it restores the `hmr` condition that `dsh-base` sets and `dsh-sdk-app` replaces with `true`, and it inserts the `subagent-model-selection-settings` row the Web bundle mounts. Each Host row that still differs has a recorded reason in [`parity-exceptions.ts`](../../../apps/cli/tests/profiles/sdk/parity-exceptions.ts).

Run `pnpm run gen-sdk-preset-patches` after editing a preset in `dsh-web-app`. The generator copies each declaration into `presets/`, omits the Web picker’s `availability` field and updates this bundle’s `dsh.bundle.patch`.

Five checks keep the profile equal to the Web composition. `verify-sdk-preset-patches` rejects a stale copy, a leftover file, or a stale patch list. `verify-cordis-config` rejects a preset child row that the composition also runs on the Host plane. The [preset comparison](../../../apps/cli/tests/profiles/sdk/preset-parity.expected.e2e.ts) launches this profile through the SDK client and compares the first model request of each preset with the Desktop Agent of that preset; after building, run `CI=true pnpm run test:expected apps/cli/tests/profiles/sdk/`. The [row comparison](../../../apps/cli/tests/profiles/sdk/preset-config-parity.expected.e2e.ts) reads both compositions with `--dump-config`: the preset declarations must match apart from the Web selection rules, and a Host row that differs without a recorded reason fails; Desktop rows of browser UI plugins are not compared. The [live reload cases](../../../apps/cli/tests/profiles/sdk/preset-live-reload.expected.e2e.ts) enable a bundle mid-turn and edit a preset mid-connection. The recorded Session [`preset-session-resume`](../../../snapshots/sdk/preset-session-resume/snapshot.yml) replays a created Session, a `bash` call, and a resume in a fresh process through this profile, and pins the `standard` preset's system prompt and tool schemas. The [SDK server](../../sdk/server/README.md) mounts the preset when it creates or resumes a Session.

### Source map

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | Host rows switched off, live reload, the subagent route setting, the registry default, and the profile name |
| [`presets/`](presets/) | Generated copies of the Web bundle's preset declarations |
| [`src/index.ts`](src/index.ts) | Bundle package entry |
| [`tests/sdk-preset.spec.ts`](tests/sdk-preset.spec.ts) | Own patch contents and the dependency list of the preset rows |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [SDK application bundle](../sdk-app/README.md) — the JSON-RPC application layer beneath this bundle, and the `sdk` profile that composes one Agent on the Host.
- [Web application bundle](../web-app/README.md) — owner of the preset declarations.
- [Agent preset registry](../../preset/agent-preset-registry/README.md) — preset selection, revisions and Session records.
- [Host-plane ownership note](../../../.agents/notes/implemented/architecture/2026-08-10-host-plane-ownership-after-presets.md) — which rows stay on the Host plane.

-----

<a id="model-experience"></a>
## Model Experience

### Preset-composed SDK Agent

#### What the model sees

The system prompt sections, tool names and schemas, runtime context, skill catalog and injected messages of the Desktop Agent of the selected preset, in the same order, with two differences. The Web GUI and Harness checkout context (`app:web-surface`, `harness:source`), which only a graphical Host adds, is absent. The primary runtime follows the SDK application: `workspace-dependencies` loads and the Office skills use its Python only when `DSH_PRIMARY_RUNTIME` names a runtime, where Desktop always selects its own. The comparison runs both sides without a primary runtime. A `plugin_manager` change reports `applied`, and the tools it adds or removes change from the next step. Launch patches change this like any profile patch. The `chat` preset omits the [working directory line](../../context/working-directory-context/README.md#use-this-package) from runtime context. The `minimal` preset keeps it.

#### Token effect

`standard` sends the full tool roster. `ptc` sends `run_code` with the generated tool SDK section, and `chat` and `minimal` send a complete persona and their few tools. The [Chat preset](../web-app/README.md#use-this-package) limits the SDK Agent to the same Web tools even when the Host adds other tools.

#### KV Cache effect

Stable for a fixed preset, provider, model and patch stack. A Session keeps its recorded preset across resumes, so a changed default affects only Sessions created afterwards. A plugin change that live reload applies changes the tool list of running Sessions, which ends cache reuse from that request on; an edited preset declaration changes the prefix only of Sessions created afterwards.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A reload that restarts the agent loop ends the connection's earlier Sessions** — live reload restarts the plugin whose configuration changed and every plugin that requires it. When that includes the agent loop, for example after a profile edit that disables or removes a row the agent loop requires, a turn in progress ends aborted and later requests for those Sessions fail with [`session agent was disposed outside the server`](../../sdk/server/README.md). Sessions created afterwards work, and the earlier ones resume once the runtime restarts. A launch patch that sets the `hmr` row to `disabled: true` keeps configuration fixed for the life of the process, as in the `sdk` profile.
- **One default per process** — the SDK protocol carries no preset choice; every Session a process creates mounts the registry default.
- **A child row cannot be patched by its id** — a launch patch restates the whole `config` of its preset declaration.
- **Only the shipped declarations** — presets that a Web profile adds through its own patch or an installed bundle are not part of this profile; add them with a launch patch.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
