---
kind: upgrade-guide
description: "app-cast 的 frameRate 默认值由 30 降为 15，实时窗口预览的刷新频率最多只有原来的一半。"
---

# 应用投屏的实时预览默认每秒最多刷新 15 帧

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-app-cast` 的 `frameRate` 默认值由 `30` 改为 `15`。CUA 窗口预览可见时，helper 在 macOS 与 Windows 上每秒最多采集并转发 15 帧：macOS 用这个值设置采集流的最小帧间隔，Windows 11 24H2 及以后由采集会话自身按这个间隔产帧，更早的 Windows 版本由 helper 循环丢弃多余的帧。因此每个预览里运动内容的更新频率最多只有原来的一半，换来更低的采集、GPU 与窗口合成开销。

受影响的是启用了应用投屏组合包却没有设置 `frameRate` 的 profile：该组合包插入 `app-cast` 条目时不带 `config`。已经在 profile 或部署中设置过 `frameRate` 的保持原值。模型截图与转发帧的像素尺寸不受影响。

## 迁移

1. 如需保持原来的刷新节奏，在 profile 的 `cordis.patch.yml`（`$DSH_HOME/profiles/<profile>/cordis.patch.yml`）中为 `app-cast` 条目设置 `frameRate: 30`：

   ```yaml
   - id: app-cast
     config:
       frameRate: 30
   ```

   该补丁会整体替换这个条目的 `config`，所以如果 profile 已经为 `app-cast` 设置了其他字段（`resizeSettleMs`、`maxWindowsPerSession`、`helperTimeoutMs`、`connectTimeoutMs`），请把它们一并抄进同一个 `config`。如果已经在别处设置过 `frameRate`，例如 profile 的 `cordis.yml`，则无需改动。
2. 重启应用并投屏一个内容在动的窗口。用 `dsh --profile <profile> --dump-config` 确认 `app-cast` 条目显示 `frameRate: 30`；此后预览每秒最多更新 30 次而不是 15 次。删除该字段即恢复更省电的默认值。
