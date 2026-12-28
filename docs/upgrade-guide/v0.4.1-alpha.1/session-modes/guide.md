---
kind: upgrade-guide
description: "Web, Desktop, sdk-preset and headless default to programmatic tool calls, and the built-in Creator preset is removed."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop offer Agent Mode (`ptc`) and Chat mode (`chat`). Agent Mode is the default. Write code, draft documents, and analyze data. With Computer Use enabled, the agent can work in apps you authorize. **Settings → General → Show coding view** controls the trajectory and diffs independently of mode selection.

Standard becomes Legacy (`standard`), disabled by default. Minimal (`minimal`) is hidden. The built-in Creator preset (`cordis`) is removed. On Web and Desktop, saved Standard, Minimal and Creator defaults now select Agent Mode. Available custom defaults still apply.

Existing Standard and Creator sessions and scheduled tasks use Legacy even with the switch off. Minimal sessions keep Minimal. Logs retain their original IDs. `cordis` resolves to `standard` unless the profile declares its own `cordis`.

## Migration

1. Choose a default in **Settings → Session modes**. For direct tool calls, turn on **Enable legacy mode (formerly Standard mode)**, then select **Legacy mode**. The switch alone preserves the default.
2. Build menus from `agentPresets/list`. Switchable sessions still accept explicit IDs, including `standard` with the switch off. New plugin tasks use `ptc`.
3. Check `cordis.patch.yml` and installed bundles. Remove overrides targeting `preset-cordis`. The Loader warns and skips them because the row is gone. Move Agent Mode customizations to `preset-ptc`. Restore and verify tool restrictions before resuming sessions or schedules. To preserve custom behavior for `cordis`, insert a declaration with a unique row ID. This example allows only `read` and hides the preset from the picker.

   ```yaml
   - insert:
       - id: preset-private
         name: '@deepseek-ai/dsh-agent-preset'
         config:
           id: cordis
           availability: hidden
           plugins:
             - name: '@deepseek-ai/dsh-tool-registry-native'
               config: { allow: [read] }
             - name: '@deepseek-ai/dsh-tool-fs'
   ```

4. Imports of `presets/cordis.patch.yml` from published `@deepseek-ai/dsh-web-app` and `@deepseek-ai/dsh-sdk-preset` packages fail. Use `presets/ptc.patch.yml` for Agent Mode. In `BuiltInPresetCopyKey`, use `presetAgentName` and `presetAgentDescription` and remove references to `presetCordis*` and `presetPtc*`.
5. Overrides replace the entire `config`. Reapply changes to declarations from `dsh --profile web --dump-default-config`. Keep the new `order` values and Agent Mode’s `tool-registry-ptc`, `tool-cordis` and conditional `tool-plugin-market`. Keep `availability: legacy` on `preset-standard` and `availability: hidden` on `preset-minimal`. Omit `availability` to show a preset by default.
6. `sdk-preset` defaults to `ptc`. For direct calls, set `default: standard` in its `agent-preset-registry` config. Use `default: minimal` for Minimal. `sdk` and `sdk-minimal` are unchanged.
7. Headless uses `run_code` for new and resumed tasks. Its JSON stream reports the outer call and result. Nested tool calls do not produce individual `tool_result` records. For scripts expecting direct calls, pass [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml) from a checkout or apply its two rows in the headless profile. Auto review checks nested tools but cannot review direct Node operations in the program.
8. Check overrides with `dsh --profile web --dump-config`. Verify the mode in a new session. In the first SDK model request, check for `run_code` in Agent Mode or individual tools in Legacy mode.
