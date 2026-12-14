---
kind: upgrade-guide
description: "Computer use moves from an optional bundle to a built-in profile setting."
---

# Computer use is a built-in plugin setting

English | [中文](guide.zh.md)

## Change

Web and Desktop provide Computer use under **Plugins → Built-in plugin settings** on macOS and Windows. The profile switch is `ui-cua.enabled` and defaults to false. Disabling it unloads the native provider and window previews and keeps application grants. The package `@deepseek-ai/dsh-cua-bundle` and its exported patch are retired. The independent `cua-mcp` profile continues to select its own native provider.

## Migration

1. Start each existing profile once. DSH converts a selected Computer use bundle into an enabled setting in the profile's `cordis.patch.yml` before removing the bundle from `package.json`. For a profile without the Web composition it also inserts the Computer use rows. An unselected package dependency is removed without enabling Computer use.
2. Replace explicit imports of the retired patch with `@deepseek-ai/dsh-web-app/cua.patch.yml` and enable the `ui-cua` row's `config.enabled` field. Keep existing platform provider and permission overrides. Web profiles already include this patch.
3. Open **Computer use** in the built-in plugin settings to check the switch and saved permissions. An independent provider or integration can still mount the underlying packages directly.
