---
kind: upgrade-guide
description: "自动电脑操作在 macOS 和 Windows 上默认开启，未设置 ui-cua.enabled 的配置会开始加载其工具与窗口预览。"
---

# 自动电脑操作默认开启

[English](guide.md) | 中文

## 变更

内置插件 `ui-cua` 的 `enabled` 默认值改为 `true`，插件在 macOS 和 Windows 上加载。补丁文件没有写明 `ui-cua.enabled` 的配置，启动后会加载原生提供方、窗口预览，以及 `cua` 或 `cua_run_code` 工具；此前这些默认关闭。显式设置的值仍然生效，应用授权和系统输入限制不变。

## 迁移

1. 如需在该配置中保持关闭，在对应配置的 `cordis.patch.yml` 或 `$DSH_HOME/cordis.patch.yml` 中设置开关：

   ```yaml
   - id: ui-cua
     config:
       enabled: false
   ```

2. 也可以在“插件 → 内置插件配置”中关闭**自动电脑操作**，会把同一值写入当前配置。
3. 重启 DSH，确认**自动电脑操作**开关处于关闭状态，模型也拿不到 `cua` 或 `cua_run_code` 工具。
