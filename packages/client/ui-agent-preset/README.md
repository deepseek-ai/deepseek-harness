---
description: "Choose Agent Mode or Chat mode for a Web or Desktop session, set the default for new tasks, and inspect each mode’s tools and configuration."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-agent-preset

English | [中文](README.zh.md)

## Summary

Choose Agent Mode or Chat mode for a Web or Desktop session, set the default for new tasks, and inspect each mode’s tools and configuration.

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

In **Settings → Session modes**, Agent Mode appears first and is the default for new tasks. It can write code, draft documents, analyze data and, with Computer Use enabled, work in apps you authorize. Select a card to set the new-task default and apply it to the current blank task. If a deployment has no default, the new-task picker shows **Choose a mode**. **Show coding view** is independent.

Open **Advanced settings** beside **Built-in**. The panel lists Chat first and Legacy second. Turn **Enable Chat mode** on or off independently. Until you set the switch, it turns on when you use a Chat session or open an imported DeepSeek conversation with no mode set. If Chat is the default, select another default before turning it off. Turning it off clears a pending Chat choice and switches the current blank Chat task to the available default. Existing conversations keep their mode. Once you turn Chat off, opening an old chat or an imported conversation leaves it off.

Turn on **Enable legacy mode (formerly Standard mode)** to add Legacy to the picker and settings cards. The switch is off by default. When you disable Legacy, the Host chooses the default for new tasks. The shipped profile uses Agent Mode if Legacy was selected. When the switch turns off, the picker drops pending choices governed by the switch. A blank task using one of these modes follows the refreshed default if the Host supplies one. Enabling Legacy preserves the current effective default, including a custom mode. A refused update leaves the saved setting in place and shows an error. Custom modes remain available in their own group.

Every card offers **View configuration**. It opens the declared plugins as read-only Loader YAML, including `!!js` conditions. A broken preset remains readable so users can inspect the declaration named by its diagnostic. Escape closes only the viewer and returns focus to the card. Leaving Settings clears the viewer and a late read cannot reopen it.

Both pickers hide when the only usable mode is already selected. When there is a choice, a Session that already has turns and records no preset, such as an imported DeepSeek chat, shows the same picker in its composer tool row beside the access mode. It names the preset the Host composed the Session's Agent under, and a pick takes effect at once. The picker stays until a turn starts under the recorded preset; the session header then names it. While the picker is shown, the header carries no preset label. In a composer row of 620px or less the picker shows its glyph without the preset name, so the row stays on one line; the name remains its accessible name.

The header label's tooltip gives the preset's name and description after 500ms of hover, and a click or tap pins it. In a title row of 540px or less, such as on a phone, the label shows its glyph without the preset name, so the tooltip is where the name is read; the name stays available to assistive technology.

When the composer offers both built-in modes, Agent Mode and Chat mode, a notice explains their capabilities. Closing it or choosing a mode stores `dsh.agent-preset.composer-notice-dismissed` in the browser’s `localStorage` and dismisses it across sessions. Clicking the notice focuses the editor. That click or the first input hides the notice for that session until reload. It also hides while the menu is open. At a composer width of 460px or less the notice aligns to the start of the row.

The header and both pickers can show a session’s current mode even when the menu omits it. Named overrides keep their declared metadata. The Host supplies display metadata keyed by the recorded preset id, including the effective id for localization. In the shipped profile, previous Creator sessions show Legacy, and `minimal` sessions show Minimal.

The cards for Agent Mode, Chat mode, and Legacy mode include a read-only guide with examples. Its tabs retain their own scroll positions. Closing it returns focus to the opening control. The default badge replaces the card’s group badge. Coarse-pointer devices show full descriptions. Other devices clamp them to four lines and show the full text on hover.

**Let the agent create a session mode** in Settings and **Let the agent create a plugin** under **Plugins → Add plugin** open a task in Agent Mode. Each action appends an editable prompt to the draft in the current or most recent workspace without submitting it. If neither workspace exists, the app asks the user to choose one. Neither action changes the default. The plugin menu explains when Agent Mode is unavailable. The settings action appears only when Agent Mode is available and the conversation flow is mounted.

On Desktop, the optional [product analytics](../product-analytics/README.md) service receives `agent_preset_switch` when a direct mode-picker choice moves to a different built-in preset: an unbound choice counts once it is staged for the next Session, and a choice for the bound Session counts once the Host applies it. The event carries the source and target categories mapped from the preset id (`cordis` is `creator`; `chat`, `ptc`, `minimal`, and `standard` keep their ids; any other id is `other`) and the Coding Tools setting known at the choice. Custom targets, refused choices, choices the Host settles on another preset, default changes and their blank-Session synchronization report nothing, and neither does a choice made while the source mode or Coding Tools setting is unknown. Custom preset ids and names are not collected.

Built-in cards fill one column in the order Agent, Chat, Legacy. Toggling a mode keeps the other cards at full width. Custom cards use a separate grid below.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host side of this UI plugin saves `ui-agent-preset.chatEnabled` through the [settings service](../../settings/settings/README.md). When the preference is unset, the plugin enables Chat if the session records built-in Chat or the user resumes an imported conversation. The client filters only built-in Chat from the picker and settings cards. A saved or deployed Chat default remains visible. Replacing a saved Chat default preserves the previous choice in the UI preference. Named overrides retain their own visibility.

The plugin registers the Host-only Boolean projection `hasDeepSeekChatHistory`. It becomes true when an `assistant/message` has both `source.provider` and `source.model` set to `deepseek-chat-export`, or when a `turn/end` with `reason.kind` set to `error` has an error code starting with `DEEPSEEK_EXPORT_`. This also identifies imports with no usable reply. The plugin reads the flag only when resuming a session without a recorded preset.

`agentPresets/list` supplies the roster and marks the current default, and `agentPresets/read` one declaration's YAML for the viewer; default changes write the `agent-preset-registry` settings namespace. The picker, blank-session synchronization and read-only session label use recorded preset identities; while a Session records none, the composer picker reads the preset its Agent is composed under through `agentPresets/composed`, and the composer picker shows in place of the label while the `agentPresetSelectable` projection is true and `sessionListMetadata` records a started turn. Both values change in the frame of a Session's first `turn/start`, so a new Session goes from the new-session picker to the label without showing the composer picker. Connection resets and settings updates refresh the roster. The Legacy switch uses the settings revision captured before that read. A newer revision disables the switch until the roster refreshes. An invalidation during a read discards its response and starts a fresh read. If the roster read fails or both the selectable rows and `unavailable` omit the recorded id, the session label requests its display metadata through `agentPresets/label`. The response applies only to the session, recorded preset and roster that requested it. If the read fails, the label retains the localized built-in name or the preset id.

`CreatePluginMenuItem` contributes to `plugins.add.actions` and closes the menu before opening the draft. Both creation actions pass `agentPreset: 'ptc'` to `uiWorkspace.startSession`. When the main blank task lists a different preset, navigation opens another blank task. A staged choice is consumed once applied. The shared `Toast` displays the reason for a refused selection.

`AgentPresetSeatController.select()` and `apply()` return the attempt's outcome: `applied` when the Host commits the staged preset, `staged` while no Session is current, `unchanged` when busy, without a stage, for a Session whose preset is fixed or already matches, or when the Host settles on another preset, and `refused` with the bare Host reason. A started Session never takes the stage, which names the next new Session's preset; a pick made on one whose preset can still change goes to the Host directly. The chip's injected `select` reports `agent_preset_switch` from that outcome and returns only the refusal reason.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Scope](../../core/scope/README.md) — Registration isolation.
- [Agent](../../core/agent/README.md) — Session runtime.
- [Cordis](../../../docs/cordis-primer.md) — Plugin configuration and lifecycle.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the selected preset, whose plugins own model-visible capabilities.

#### KV Cache effect

Selection changes affect only later tasks; existing plugins and prompts remain unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The configuration viewer is read-only. A bundle can declare a new preset or override a shipped preset by row id. An override replaces the complete child plugin list.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
