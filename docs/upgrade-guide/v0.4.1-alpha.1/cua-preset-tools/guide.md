---
kind: upgrade-guide
description: "Custom Agent presets and saved plugin lists need an explicit tool-cua row to use native Computer use."
---

# Enable Computer use in an Agent preset

English | [中文](guide.zh.md)

## Change

Native providers previously added a tool and instructions to every Agent. A preset now receives the tool, instructions, and optional `computer-use` skill only when it mounts `@deepseek-ai/dsh-tool-cua`. This affects custom presets and saved replacements of built-in plugin lists. The shipped `standard`, `cordis`, `ptc`, and `cua-mcp` presets enable the plugin. Minimal no longer offers `cua_run_code` by default. Chat and Minimal omit the plugin. Agents without a preset keep their existing tool.

## Migration

1. In the profile's `cordis.patch.yml` or the bundle defining the preset, add this row to the preset's `config.plugins` list to enable `cua_run_code`. Both the profile switch and the row's `config.enabled` must be on. Set `enabled` to `false` or omit the row to disable Computer use for this preset.

   ```yaml
   - id: tool-cua
     name: '@deepseek-ai/dsh-tool-cua'
     config:
       enabled: true
   ```

2. For a preset that uses `tools.cua` inside `run_code`, add `mode: raw` to that row's `config`. Move any custom raw preset selection from the native provider's `agentPreset` field to this row. A provider with `agentPreset: false` still serves only raw calls and now respects the absence of the row.
3. Enable Computer use on the Host and start a new session in each affected preset. Check the model's tool list or the bindings inside `run_code`. A preset without the row should have neither CUA tool.
