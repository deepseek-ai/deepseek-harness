---
kind: upgrade-guide
description: "Web, Desktop and sdk-preset default to Code mode, and new sessions no longer use the built-in Creator preset."
---

# Choose a session mode

English | [中文](guide.zh.md)

## Change

Web and Desktop offer Chat (`chat`) and Code (`ptc`) by default. Code uses `run_code` for tool calls and includes the plugin development tools. The code work view setting no longer changes the available modes. Standard is now Legacy (`standard`). Saved Web defaults for Standard, Minimal and Creator use Code until you choose another mode.

Existing Standard and Creator sessions and scheduled tasks use Legacy even with the switch off. Existing Minimal sessions keep Minimal. The original logs stay intact. Custom declarations keep their own names.

## Migration

1. In **Settings → Session modes**, choose a default. Turn on **Enable legacy mode** for direct tool calls. To offer Minimal through Web YAML, copy the `preset-minimal` declaration from `dsh --profile web --dump-default-config` into the profile's `cordis.patch.yml` as an override by row id, keeping the complete config except `availability: hidden`.
2. Replace references to `cordis` with `ptc` in new task launchers. Replace any `preset-cordis` override with a new preset declaration or adapt it to `preset-ptc`. Keep the PTC tool registry in the Code declaration.
3. The `sdk-preset` profile defaults to `ptc`. For clients expecting native tool calls, set `default: standard` on the `agent-preset-registry` row in the profile patch. Use `default: minimal` for Minimal. The separate `sdk` and `sdk-minimal` profiles keep their settings.
4. Open a new session and verify the mode in the picker. For SDK clients, check the first model request for `run_code` in Code mode or individual tools in Legacy mode.
