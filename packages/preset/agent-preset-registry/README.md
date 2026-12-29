---
description: "Choose an Agent’s tools, prompt sections and skills through declarative presets. One process can run several compositions. Failed definitions remain visible, while existing Agents retain the composition they already use."
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-preset-registry

English | [中文](README.zh.md)

## Summary

Choose an Agent’s tools, prompt sections and skills through declarative presets. One process can run several compositions. Failed definitions remain visible, while existing Agents retain the composition they already use.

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

### Minimal configuration

```yaml
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
- id: preset-standard
  name: '@deepseek-ai/dsh-agent-preset'
  config:
    id: standard
    plugins: []
```

| Field | Default | Meaning |
|---|---|---|
| `default` | none | Preset ID used when none is requested. The registry can serve recorded selections without a default. Omitting the preset then returns `agent-preset/no-default` with the available IDs |
| `selectedDefault` | none | User default for new sessions, ahead of `default` |
| `chatEnabled` | `false` | Offer the built-in Chat mode in the selection menu |
| `legacyEnabled` | `false` | Include presets with `availability: legacy` in the selection menu |

The Web definitions come from the `dsh-web-app` bundle, and the [`sdk-preset` profile](../../bundle/sdk-preset/README.md) mounts generated copies of them. Definitions are ordinary plugin rows; the registry neither scans directories nor accepts preset paths. A profile patch may still carry the retired `modeSelectionEnabled` field; the registry declares no such field and neither reads nor rewrites it.

The `list` Remote puts built-ins before custom modes and sorts each group by `order`, then id. Omit `availability` for an ordinary choice. The picker omits `hidden` declarations. The roster includes historical labels and the IDs controlled by the Legacy switch. Only the built-in `chat` declaration without a custom name accepts `availability: chat`. Its roster field `chatEnabled` reports whether Chat is offered, including as a saved or deployed default.

Web and Desktop start with Agent Mode alone. The first conversation added by a DeepSeek import, opening a Chat session or selecting Chat calls `enableChat()`. It skips absent declarations, missing settings entries and duplicate writes. The write runs in the background. Failure leaves the session intact and the next use retries. Manual activation sets the same flag. The [settings service](../../settings/settings/README.md) writes to the active profile unless a shared home patch overrides the registry configuration. In that case, profiles using that override share the setting.

For new sessions, the registry checks the saved choice and then the deployment default. It resolves each alias before checking visibility. If all configured choices are hidden, it uses Agent Mode when offered. An unknown preferred ID returns `agent-preset/not-found`.

Picker visibility does not restrict explicit selection by id. `select`, `read`, `resolve`, mounting, session recovery and scheduled tasks all treat `cordis` as an alias for `standard` (Legacy) unless the profile declares its own `cordis`. New selections record the resolved id. Existing logs and projections retain their recorded ids. A missing definition still fails.

The registry writes no declarations. The `read` Remote renders one declaration’s child list back as entry-list YAML (`!!js` conditions included) so a client can show what a preset composes; nothing accepts YAML back. A new preset or an override of a shipped one is a bundle patch: an `insert` of a `@deepseek-ai/dsh-agent-preset` row, or a patch keyed by that row’s id, installed into the profile with `plugin_manager`. Agent Mode can author these bundles in conversation.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each declaration eagerly creates a registry-owned scope and an in-memory Loader tree. Updating or removing a declaration retires its previous revision. Agents, children and temporary historical reads retain references; releasing the final reference disposes the retired tree. Plugin registrations inherit the preset scope, and the Agent scope’s parent link controls visibility. The Host continues to share the Agent loop.

A preset service provider and its consumers must share one `cordis:group` isolation realm. Entry-local isolation does not propagate through the Agent registration scope: ordinary Context lookup outside the group, including `agent.ctx`, still selects the Host realm. `agentPresets.serviceFor()` explicitly inspects the retained composition; it does not change ordinary service lookup.

Activation auditing checks imports, missing services and globally leaked services. Import failures, activation failures and leaks reject the mount. A row waiting for a Host service stays mounted, and every read and binding re-audits it after the Host Loader tree settles, so startup order does not decide the outcome. Failure prevents new bindings to that definition. `presetForSession(session)` synchronously resolves the latest recorded preset ID, or null when none is recorded. Session logs retain the preset ID and later selections; recovery after restart uses the current definition of the resolved id and rejects a missing definition. `select` leaves a Session that records the requested preset and already runs its current revision unchanged, without another selection record or `tools/change`.

A Session's preset can change while no turn is running and none has started under its recorded preset: `select` recomposes the Agent and appends `agent-preset/selected`, and otherwise refuses with `agent-preset/locked`. A Session whose log records no preset, such as one an importer or a profile without a roster wrote, stays selectable whatever turns its log holds. When its Agent enters `running` under a preset, the registry appends the selection record before that turn's `turn/start`, so the first turn it runs under a roster fixes the preset. The `agentPresetSelectable` projection carries this state to clients, and the `composed` Remote reads the preset a live Agent is composed under while its log records none. The `label` Remote reads display metadata for the effective preset, or null when none is recorded or the definition is unavailable.

`inspectCompositions()` reads all revisions retained by this registry; passing an Agent context selects its exact revision, or returns an empty list when it has no binding here. Each `AgentPresetInspection` contains a preset ID, detached active-module references with their resolution bases, and leaked-service names. Inspectors query the runtime service rather than a module-local mount table; the results contain no Loader trees or fibers. [composition-inventory.ts](src/composition-inventory.ts) defines these records.

| File | Responsibility |
|---|---|
| [index.ts](src/index.ts) | Registration, revisions and Agent bindings |
| [mount.ts](src/mount.ts) | Scoped plugin trees and activation auditing |

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Scope](../../core/scope/README.md) — Registration isolation.
- [Agent](../../core/agent/README.md) — Session runtime.
- [Cordis](../../../docs/cordis-primer.md) — Plugin configuration and lifecycle.

<a id="model-experience"></a>
## Model Experience

### Preset selection

#### What the model sees

Nothing directly: the selected preset’s `plugins` own the model-visible tools and prompt sections.

#### Token effect

None from this package; each mounted `plugins` row declares its own tools and sections.

#### KV Cache effect

Existing Agents retain their plugins and prompts. New Agents build their prefixes from the current definition. Selecting another preset for a Session that already has turns replaces its system prompt and tool schemas, so its next request shares no cached prefix with the earlier ones.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Presets are not security sandboxes: YAML and plugins can execute Host code. A user override replaces the complete child list and does not automatically merge future changes to the builtin list. Old revision implementations are not retained across process restarts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
