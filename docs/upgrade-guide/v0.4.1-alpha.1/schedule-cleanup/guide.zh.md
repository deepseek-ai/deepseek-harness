---
kind: upgrade-guide
description: "Cordis 分别处理 controller 和存储的清理，因此 Schedule 从 SourceErrorCode 中移除了 SOURCE_DISPOSAL_FAILED。"
---

# Schedule 清理失败

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-schedule` 不再将存储与 Session controller 的清理失败合并为一个 `SOURCE_DISPOSAL_FAILED` 错误。Cordis 分别报告每项清理失败。`SourceErrorCode` 联合类型不再包含此项。

## 迁移

1. 从 `SourceErrorCode` 的 `switch` 语句中移除 `SOURCE_DISPOSAL_FAILED` 分支。请在 Host 日志中逐项查看清理失败的原因，不再读取聚合错误的 cause。
2. 对插件运行类型检查，并确认 Schedule 重启后插件仍能处理投递错误。
