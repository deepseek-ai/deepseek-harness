---
description: "Permission preset surfaces for the Web GUI: the General settings default row and the /permission picker for the current session; for users and maintainers of permission policy."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-permission-presets

English | [中文](README.zh.md)

## Summary

Choose permission presets for the current Web session or future sessions. General settings changes only the future default; the composer and `/permission` pickers switch the current session. Built-in presets and plugin-contributed modes announce their labels, badges, icons, and confirmation copy through `ctx.permissionModes`. Visible picks for gated modes share one confirmation host with a `permission.confirmation.content` middle-content slot and a host-persisted "don't ask again" opt-out (`permission.skipConfirmations`); a complete `/permission <preset>` command executes directly. The host confirms each change through the Session projection.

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

Mount this plugin alongside the settings, commands, and conversation packages. General settings receives the future-default row; the composer receives the `conversation.input.permission` control, and bare `/permission` opens the slash picker. Current-session controls require both the Session projection and a complete catalog snapshot. A permission-less composition exposes neither current-session controls nor the Settings row.

In narrow browser settings, the default-permission label uses a smaller gutter before its control. Windows and macOS desktop windows retain the standard spacing.

### The picker

A pick submits the `/permission <preset>` command line. The argument-bearing form (`/permission <preset>` typed directly) still switches directly; the decoration replaces only the bare invocation. Built-in presets (`read-only`, `workspace-write`, `danger-full-access`) register through `ctx.permissionModes`; additional modes (such as `auto` from `@deepseek-ai/dsh-experimental-auto-review/client`) register their own localized label, optional badge, description, icons, and confirmation copy through the same registry. A mode that the host catalog marks `requiresConfirmation` (Auto) stays disabled in the composer menu and the Settings row, and is left out of the slash picker, until a registration supplies its warning. Explicit host labels remain unchanged, and unregistered kebab-case names render in title case. The selected composer control shows the mode without its badge. `custom` is display state, never a target. Composer triggers use 16px Medium permission icons with fixed 1.3px strokes; ordinary menu rows retain 14px Regular icons with fixed 1px strokes. The trigger and menu labels share a 32px leading inset from their aligned surfaces.

When the live catalog withdraws a preset, the composer closes its pending confirmation and shows the Session's current value instead of an unavailable optimistic pick. A locked composer closes only the confirmation of its own Session. Every catalog invalidation — the payload-free notification or a connection-generation change — closes an open slash picker or its confirmation without consuming the draft, while publishing the result of a read the picker waits for leaves it open with its failure and retry state; reopening reads the current catalog. A submitted command remains busy until its response settles.

### The Settings row

The row derives its options from the host catalog's `defaultOptions` (including dynamically registered modes such as `auto` while live), resolves labels and badges through `ctx.permissionModes`, gates protected modes through the shared confirmation host, and writes one settings mutation. While the saved default is not offered, the row shows the catalog's own default, and picking that value saves it. The value applies only when a later session is created; changing it never switches or rewrites the current session.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin provides `ctx.permissionModes` (`PermissionModeRegistry`) so built-in modes and external plugins register presentation fields (`label`, `badge`, `description`, `icons`, `confirmation`, `defaultConfirmation`) without coupling this package to experimental plugins. Each registration is called with the host catalog option on every render and confirmation, and its fields override the host's name and description. One `PermissionConfirmationHost` mounts in `shell.overlay`, renders the shared `RiskConfirmation` modal for composer, `/permission`, and General settings picks, exposes the `permission.confirmation.content` keyed slot (keyed by preset id) between the risk description and the acknowledgement checkbox, and offers the opt-out checkbox when the settings document is writable. `PermissionConfirmationController.ask()` resolves each switch to an answer; it declines a preset the catalog does not offer and a `requiresConfirmation` mode without registered copy. A current-session surface saves an opt-out to `permission.skipConfirmations` through `remote.settings.mutate`. The mirrored opt-out clears on a connection-generation change and ignores a failed settings refresh, so another Host cannot inherit the previous Host's skip list. The General row reads the `permission` Settings descriptor through `ctx.configForms` and writes `defaultPreset` (combining `skipConfirmations` in the same mutation when opting out) with optimistic concurrency; the current-session surface decorates `/permission` (`ctx.commandUi.decorate` with its `confirm` gate so cancelling or dismissing preserves the draft and submission errors stay visible) and mounts `PermissionSelect` in `conversation.input.permission`. One process-scoped directory subscribes to the payload-free catalog notification before its first Remote read and publishes only the latest complete success for the active connection generation; a catalog reset, removed preset, or unregistered mode declines the open confirmation. Unloading the plugin closes an open slash picker and declines its confirmation.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the permission surface is not enough. They move from the browser surfaces to the host policy and the command shell.

- [dsh-permission-presets](../../interaction/permission-presets/README.md) — the host-side permission preset policy these surfaces write.
- [ui-commands](../ui-commands/README.md) — the popupSelect shell the `/permission` decoration registers into.
- [ui-conversation](../ui-conversation/README.md) — the composer seat that joins this shared catalog with the Session's current value.
- [Client package map](../README.md) — adjacent browser UI packages.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the permission facts its two surfaces write: the Settings row causes a future session to start with whole-value knob events, while the `/permission` picker appends the selected current-session preset. Sandbox and approval consumers resolve their own knob events; selecting `auto` additionally activates the host Auto integration, whose review model judges the tool calls of each model response together.

#### KV Cache effect

No direct invalidation; the knob consumers own any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define the current permission surfaces. They are current package constraints, not a general policy comparison or a task backlog.

- **The Settings row is Web-only** — non-Web clients may still switch the current session through `/permission`, but do not receive this browser contribution.
- **Explicit slash arguments bypass confirmation** — only visible picker selection opens the risk confirmation; an explicitly typed `/permission <preset>` is already explicit consent.
- **Preset descriptions come from the host** — localized built-in labels may therefore appear beside a description written in another language unless a mode registers its own localized description.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
