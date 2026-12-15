---
kind: upgrade-guide
description: "Native Computer Use providers now offer the built-in computer-use skill by default, which can override a same-name skill."
---

# Computer Use offers the `computer-use` skill by default

English | [中文](guide.zh.md)

## Change

In 0.3.0-rc.2, `offerSkill` defaulted to `false`. It now defaults to `true` on macOS and Windows. When the native provider runs with a skill registry, the [built-in skill](../../../../packages/computer-use/cua/README.md#computer-use-skill-switch) takes precedence over a same-name skill from a user or custom directory in the same registry layer. A project skill still takes precedence over the built-in skill.

## Migration

1. To keep the previous behavior, set `offerSkill: false` in the existing provider configuration or add a provider entry to `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. Use `cua-macos` on macOS or `cua-windows` on Windows. Preserve other provider settings because a patch replaces the entire entry configuration.
2. Start a new session with Computer Use enabled. Check that the skill catalog shows your own `computer-use` description or omits the entry if you have no other skill with that name.
