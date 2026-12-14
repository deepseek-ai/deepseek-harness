---
kind: upgrade-guide
description: "自动电脑操作从可选组合包移入内置插件配置，开关按 profile 保存。"
---

# 自动电脑操作移入内置插件配置

[English](guide.md) | 中文

## 变更

在 macOS 和 Windows 上，Web 和 Desktop 的“插件”页在“内置插件配置”中提供“自动电脑操作”。开关保存到当前 profile 的 `ui-cua.enabled`，默认关闭。关闭后卸载平台驱动和投屏，保留应用授权。原来的 `@deepseek-ai/dsh-cua-bundle` 包及其导出的配置已移除。独立的 `cua-mcp` profile 继续自行加载平台驱动。

## 迁移

1. 启动每个已有 profile 一次。对于已选择自动电脑操作组合包的 profile，DSH 先在其 `cordis.patch.yml` 中写入启用设置，再从 `package.json` 移除组合包。如果 profile 不含 Web 组合，DSH 还会补入自动电脑操作的插件行。仅安装但未选择的依赖会被移除，功能保持关闭。
2. 显式导入旧配置的部署请改用 `@deepseek-ai/dsh-web-app/cua.patch.yml`，并将 `ui-cua` 行的 `config.enabled` 设为 `true`。原有平台驱动和权限设置可以保留。Web profile 已包含这份配置。
3. 在“内置插件配置”中打开“自动电脑操作”，核对开关和已保存的应用授权。独立的驱动或集成仍可直接加载底层包。
