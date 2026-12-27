---
kind: upgrade-guide
description: "Web, Desktop and sdk-preset default to Code mode, and new sessions no longer use the built-in Creator preset."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop now offer Chat (`chat`) and Code (formerly PTC, `ptc`). New sessions default to Code, which calls tools through `run_code` and handles plugin development. **Settings → General → Show coding view** still controls trajectory and code diffs. Turning it off no longer hides Code or resets your default.

Standard is now Legacy (`standard`), disabled by default. Minimal (`minimal`) is hidden. The built-in Creator preset (`cordis`) is removed. In the shipped Web and Desktop profiles, a saved Standard, Minimal or Creator default resolves to Code. Available custom defaults still apply.

Existing Standard and Creator sessions and scheduled tasks use Legacy even when disabled. Existing Minimal sessions keep Minimal. The logs retain their original IDs. A profile that declares its own `cordis` keeps using it.

## Migration

1. Choose a default in **Settings → Session modes**. For direct tool calls, turn on **Enable legacy mode**, then select the **Legacy mode** card to make it the default. Turning on the switch alone keeps the current default.
2. In clients that call `agentPresets/select` or `ctx.agentPresets.select()`, choose a healthy ID from the `presets` returned by `agentPresets/list`. Selecting `cordis`, hidden `minimal` or disabled `standard` on a switchable session now fails with `agent-preset/not-found` under the shipped configuration. Use `ptc` for new plugin tasks. Explicit creation by ID can still mount hidden presets.
3. Remove overrides targeting `preset-cordis` from `cordis.patch.yml` and installed bundles. The row no longer exists. Move customizations to `preset-ptc` or insert a custom declaration with a distinct ID. Replace imports of `presets/cordis.patch.yml` from `@deepseek-ai/dsh-web-app` or `@deepseek-ai/dsh-sdk-preset` with `presets/ptc.patch.yml`. Replace `presetCordisName` and `presetCordisDescription` in `BuiltInPresetCopyKey` consumers with `presetPtcName` and `presetPtcDescription` for Code.
4. Each override replaces the row’s entire `config`. Reapply your changes to the current declarations from `dsh --profile web --dump-default-config`. Keep the new `order` values, Code’s `tool-registry-ptc`, `tool-cordis` and conditional `tool-plugin-market`, and the Web selection rules. Set `availability: legacy` on `preset-standard` and `availability: hidden` on `preset-minimal`. Omitting these fields makes the presets visible by default. To offer Minimal deliberately, copy its complete config without `availability`.
5. The `sdk-preset` profile also defaults to `ptc`. In its profile patch, set `default: standard` in the `agent-preset-registry` config for direct tool calls or `default: minimal` for Minimal. The separate `sdk` and `sdk-minimal` profiles keep their settings.
6. Open a new session and verify the selected mode. In the first SDK model request, check for `run_code` in Code mode or individual tools in Legacy mode.
