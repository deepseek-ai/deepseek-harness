---
kind: upgrade-guide
description: "Custom presets and profiles must replace @deepseek-ai/dsh-agent-tool-presentation with the native or PTC root registry."
---

# Mount the tool registry directly

English | [中文](guide.zh.md)

## Change

DSH no longer ships `@deepseek-ai/dsh-agent-tool-presentation`. Custom profiles, presets and plugins that use the selector must name the registry directly. With the selector, a PTC preset could use inherited native tools while the runtime was missing. The direct PTC row keeps the preset unavailable until the runtime arrives.

## Migration

1. Find the selector declaration in `cordis.yml`, an `insert` in `cordis.patch.yml` or a preset’s `plugins` list. Keep its `id`, remove `config.mode` and replace `name` as follows. Update patches that check the old name or set its mode.

   | Old `config.mode` | New `name` |
   |---|---|
   | `native` | `@deepseek-ai/dsh-tool-registry-native` |
   | `ptc` | `@deepseek-ai/dsh-tool-registry-ptc` |

2. If a custom plugin mounts the selector with `ctx.plugin()` in `apply`, remove that call and the selector import. Declare the registry directly in the preset’s `plugins` list. The loader checks each row’s own dependencies. A plugin that requires only `tools` can still expose inherited native tools while its PTC child waits for `ptcRuntime`. In `package.json`, replace the selector dependency with the registry packages the bundle or plugin loads. Match the installed DSH version. Keep `@deepseek-ai/dsh-tools` on the host. It rejects `mode`.
3. Enable one root per scope or omit the row to inherit the nearest root. The base bundle already declares both roots. To switch the base to PTC, set `disabled: true` on `tool-registry-native` and `disabled: false` on `tool-registry-ptc`.
4. For PTC, the host must supply `systemPrompt` and a TypeScript `ptcRuntime`. Programs that run for an agent also need `workingDirectory`. The base bundle provides these services through `@deepseek-ai/dsh-system-prompt`, `@deepseek-ai/dsh-ptc-runtime-node` and `@deepseek-ai/dsh-working-directory`.
5. Restart the profile and activate the preset. If it reports `waiting for ptcRuntime`, enable the provider on the host and retry activation. Run a tool and verify a direct call for native or a `run_code` call for PTC.
