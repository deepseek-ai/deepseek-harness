---
kind: upgrade-guide
description: "Computer use loads by default on macOS and Windows, so a profile that omits ui-cua.enabled now exposes its tools and window previews."
---

# Computer use is on by default

English | [中文](guide.zh.md)

## Change

The built-in `ui-cua` entry now defaults `enabled` to `true`; the plugin loads on macOS and Windows. A profile whose patch file omits `ui-cua.enabled` starts the native provider, window previews, and the `cua` or `cua_run_code` tools, where the previous default left them off. Explicit `ui-cua.enabled` values still apply, and application grants and system-input limits are unchanged.

## Migration

1. To keep computer use off in a profile, set the switch in that profile's `cordis.patch.yml` or in `$DSH_HOME/cordis.patch.yml`:

   ```yaml
   - id: ui-cua
     config:
       enabled: false
   ```

2. Or turn off **Computer use** under **Plugins → Built-in plugin settings**, which records the same value in the active profile.
3. Restart DSH and confirm the **Computer use** switch is off and the model receives no `cua` or `cua_run_code` tools.
