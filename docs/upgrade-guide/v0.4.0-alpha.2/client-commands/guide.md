---
kind: upgrade-guide
description: "Custom Web compositions must load the client command definition before ui-commands."
---

# Load `client-commands` before `ui-commands`

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-client-ui-commands` previously defined and provided `ctx.commandUi`. It now imports the service definition from `@deepseek-ai/dsh-client-commands/client`. Custom Web compositions that mount `ui-commands` without this module cannot load the plugin. The standard Web bundle includes both rows and needs no changes.

## Migration

1. Add `@deepseek-ai/dsh-client-commands` to the dependencies of the package that resolves your plugin rows. In your custom `cordis.yml` or bundle patch, add `id: client-commands` with `name: '@deepseek-ai/dsh-client-commands'` before `ui-commands`. Keep both rows: the definition alone does not provide `ctx.commandUi`.
2. TypeScript consumers can keep the existing command registration API. `ctx.commandUi.popupFor(scope)` now exposes only `dismiss()`; keep access to picker state and selection inside the provider.
3. Restart the Web app and reload the page. In a Session, type `/` in the composer and check that the command menu lists commands. If you use the model selector, choose `/model` and check that its popup opens.
