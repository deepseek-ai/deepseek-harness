---
description: "How Web plugins register slash commands, decorate Host commands, and use the CommandUi service definition."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-commands

English | [中文](README.zh.md)

## Summary

Web plugins can add a slash command that opens a picker or runs an action. They can also give an existing Host command a picker or action when the user supplies no arguments. Commands with arguments keep their Host behavior.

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

The standard Web bundle includes both command rows. In a custom composition, include them in this order alongside the [composer and input triggers](../ui-commands/README.md#use-this-package):

```yaml
- id: client-commands
  name: '@deepseek-ai/dsh-client-commands'
- id: ui-commands
  name: '@deepseek-ai/dsh-client-ui-commands'
```

Inject `commandUi` in your plugin. Use `ctx.commandUi.register` for a new client command or `ctx.commandUi.decorate` for an existing Host command. A decoration adds no menu entry if the Host command is absent. Both methods return a function that removes the registration and frees its name.

Import contribution, decoration, and option types from `@deepseek-ai/dsh-client-commands/client`. `@deepseek-ai/dsh-client-ui-commands/client` also re-exports these types.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [Client entry](src/client/index.ts) exports the abstract Cordis service `CommandUi` and declares `ctx.commandUi`. The service tracks contributions and decorations separately. Registering the same name twice in either registry throws. The [provider](../ui-commands/src/client/service.ts) implements `popupFor` to resolve a Session's popup controller and `dismiss` to close a command's popups.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These packages use the command API:

- [ui-commands](../ui-commands/README.md) — command dispatch and popups.
- [ui-conversation](../ui-conversation/README.md) — the File action in the composer.
- [ui-permission-presets](../ui-permission-presets/README.md) — the picker for `/permission` without arguments.

-----

<a id="model-experience"></a>
## Model Experience

None, as registering a command does not run its handler.

#### KV Cache effect

None. This package does not assemble model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

Custom compositions need a service provider:

- The `client-commands` row loads the definition only. Without a provider such as `ui-commands`, plugins cannot use `ctx.commandUi`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
