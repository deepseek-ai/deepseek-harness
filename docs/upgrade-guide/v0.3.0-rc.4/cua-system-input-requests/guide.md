---
kind: upgrade-guide
description: "Computer use now allows requests for system mouse and keyboard input by default."
---

# System input requests are on by default

English | [中文](guide.zh.md)

## Change

On macOS and Windows, profiles that omit `blockSystemInput` previously blocked system input requests. They now expose `useSystemInput` to the model. Explicit settings still apply. By default, the first request in a session requires approval. A native provider configured with `requireSystemInputApproval: false` skips that prompt.

The `cua-mcp` profile has no permission page. Its default `elicit` mode sends system input requests to the MCP client. With `DSH_CUA_CONSENT=allow`, DSH now automatically approves system mouse and keyboard control as well as application access.

## Migration

To keep blocking requests, choose the applicable setting below. A patch replaces the entire `config` of a row. Preserve any existing fields, including custom helper or signing settings.

1. In Web or Desktop, turn off **Allow requests to use the system mouse and keyboard** in the Computer use plugin details. Alternatively, add or update this row in the profile’s `cordis.patch.yml`. If the file contains only `[]`, replace it with the following list.

   ```yaml
   - id: ui-cua
     config:
       blockSystemInput: true
   ```

2. If the native provider overrides the switch, set `blockSystemInput: true` on its `cua-macos` or `cua-windows` row in the profile patch or `$DSH_HOME/cordis.patch.yml`. For profiles without `ui-cua`, set it on the native provider directly.
3. For `cua-mcp`, add or update this row in `$DSH_HOME/profiles/cua-mcp/cordis.patch.yml`. On Windows, use `cua-mcp-provider-windows` as the id. Keep `screenshotTarget` so screenshots work without a model route.

   ```yaml
   - id: cua-mcp-provider
     config:
       agentPreset: ptc
       screenshotTarget:
         longEdge: 2048
         maxBytes: 2097152
       blockSystemInput: true
   ```

4. Restart the affected profile and confirm that `cua.getCapabilities()` returns `systemInput: false`.
