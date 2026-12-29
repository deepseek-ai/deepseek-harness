---
kind: upgrade-guide
description: "Web, Desktop, sdk-preset and headless default to programmatic tool calls, and the built-in Creator preset is removed."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop start in Agent Mode (`ptc`). The picker appears when another mode is available. Chat mode (`chat`) appears when the first imported DeepSeek conversation joins the workspace or you open a Chat session. It stays available. Saved Chat defaults still apply. **Show coding view** remains independent.

Standard becomes Legacy (`standard`), disabled by default. Minimal (`minimal`) is hidden. The built-in Creator preset (`cordis`) is removed. On Web and Desktop, saved Standard, Minimal and Creator defaults now select Agent Mode. Available custom defaults still apply.

Existing Standard and Creator sessions and scheduled tasks use Legacy even with the switch off. Minimal sessions keep Minimal. Logs retain their original IDs. `cordis` resolves to `standard` unless the profile declares its own `cordis`.

## Migration

1. In **Settings → Session modes**, select **Enable Chat mode** to add Chat manually. For Legacy, open **Advanced settings** beside **Built-in** and select **Enable legacy mode (formerly Standard mode)**. Enabling either mode preserves the default. Select a card to change it.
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
5. Overrides replace the entire `config`. Reapply changes to declarations from `dsh --profile web --dump-default-config`. Keep the new `order` values and Agent Mode’s `tool-registry-ptc`, `tool-cordis` and conditional `tool-plugin-market`. Keep `availability: chat` only on built-in `preset-chat` without a custom name, `availability: legacy` on `preset-standard` and `availability: hidden` on `preset-minimal`. Omit `availability` to show a preset by default.
6. `sdk-preset` defaults to `ptc`. For direct calls, set `default: standard` in its `agent-preset-registry` config. Use `default: minimal` for Minimal. `sdk` and `sdk-minimal` are unchanged.
7. Headless defaults to `run_code` for new and resumed tasks. JSON reports the outer call and result. For individual tool results, apply [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml) every time or persist both rows. [Auto mode](../auto-review-response-review/guide.md) reviews the entire program before execution. Check `tool_result.error.code` even on exit 0.
8. Check overrides with `dsh --profile web --dump-config`. Verify the mode in a new session. In the first SDK model request, check for `run_code` in Agent Mode or individual tools in Legacy mode.
