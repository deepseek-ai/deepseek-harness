---
kind: upgrade-guide
description: "Web, Desktop, sdk-preset and headless default to programmatic tool calls, and the built-in Creator preset is removed."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop now offer Chat (`chat`) and Code (formerly PTC, `ptc`). New sessions default to Code, which calls tools through `run_code` and handles plugin development. **Settings → General → Show coding view** still controls trajectory and code diffs. Turning it off no longer hides Code or resets your default.

Standard is now Legacy (`standard`), disabled by default. Minimal (`minimal`) is hidden. The built-in Creator preset (`cordis`) is removed. In the shipped Web and Desktop profiles, a saved Standard, Minimal or Creator default resolves to Code. Available custom defaults still apply.

Existing Standard and Creator sessions and scheduled tasks use Legacy even when disabled. Existing Minimal sessions keep Minimal. The logs retain their original IDs. A profile that declares its own `cordis` keeps using it.

## Migration

1. Choose a default in **Settings → Session modes**. For direct tool calls, turn on **Enable legacy mode**, then select the **Legacy mode** card to make it the default. Turning on the switch alone keeps the current default.
2. Build menus from `agentPresets/list`. Explicit selection by id stays available for switchable sessions, including `standard` when the UI switch is off. The Host recognizes `cordis` as an alias for `standard` unless your profile declares its own `cordis`. New plugin tasks use `ptc`.
3. Remove overrides targeting `preset-cordis` from `cordis.patch.yml` and installed bundles. The row no longer exists. Move customizations to `preset-ptc` or insert a custom declaration with a distinct ID. Replace imports of `presets/cordis.patch.yml` from `@deepseek-ai/dsh-web-app` or `@deepseek-ai/dsh-sdk-preset` with `presets/ptc.patch.yml`. Replace `presetCordisName` and `presetCordisDescription` in `BuiltInPresetCopyKey` consumers with `presetPtcName` and `presetPtcDescription` for Code.
4. Each override replaces the row’s entire `config`. Reapply your changes to the current declarations from `dsh --profile web --dump-default-config`. Keep the new `order` values, Code’s `tool-registry-ptc`, `tool-cordis` and conditional `tool-plugin-market`, and the Web selection rules. Set `availability: legacy` on `preset-standard` and `availability: hidden` on `preset-minimal`. Omitting these fields makes the presets visible by default. To offer Minimal deliberately, copy its complete config without `availability`.
5. The `sdk-preset` profile also defaults to `ptc`. In its profile patch, set `default: standard` in the `agent-preset-registry` config for direct tool calls or `default: minimal` for Minimal. The separate `sdk` and `sdk-minimal` profiles keep their settings.
6. Headless uses `run_code` for new and resumed tasks. Its JSON stream reports the outer call and result. Nested tool calls do not produce individual `tool_result` records. For scripts expecting direct calls, pass [`--patch apps/cli/config/examples/native.patch.yml`](../../../../apps/cli/config/examples/native.patch.yml) from a checkout or apply its two rows in the headless profile. Auto review checks nested tools but cannot review direct Node operations in the program.
7. Open a new session and verify the selected mode. In the first SDK model request, check for `run_code` in Code mode or individual tools in Legacy mode.
