---
kind: upgrade-guide
description: "原生电脑操作提供方默认注册内置的 computer-use 技能，可能会覆盖同名技能。"
---

# 电脑操作默认提供 `computer-use` skill（技能）

[English](guide.md) | 中文

## 变更

在 0.3.0-rc.2 中，`offerSkill` 默认为 `false`。现在 macOS 和 Windows 上都默认为 `true`。原生提供方运行且挂载了 skill 注册表时，同一注册表层中的[内置 skill](../../../../packages/computer-use/cua/README.zh.md#computer-use-skill-switch) 优先于用户目录和自定义目录中的同名 skill。项目中的同名 skill 仍优先于内置 skill。

## 迁移

1. 要保留原来的行为，请在现有提供方配置中设置 `offerSkill: false`，也可以在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中添加提供方条目。macOS 使用 `cua-macos`，Windows 使用 `cua-windows`。补丁会替换整个条目的配置，请保留提供方的其他设置。
2. 启用电脑操作后新建会话，检查 skill 目录中 `computer-use` 的描述是否来自自己的 skill。如果没有其他同名 skill，目录中应当没有这一项。
