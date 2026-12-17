---
kind: upgrade-guide
description: "workspace 存储域在首次写入后写入版本 4，较早的版本无法再打开该存储单元。"
---

# workspace 存储升级到版本 4

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-workspace` 的 `workspace` 存储域现在写入的第 4 版媒体格式用可选的 `pendingDeletion` 标记记录进行中的会话删除，不再附带被归档成员列表，删除也不会改变 `archivedSessionIds`。启动时仍会读取版本 2 和版本 3 的存储且不会写入，因此升级本身不需要任何操作。升级后的宿主完成第一次注册表写入（例如置顶会话）后，该单元会被标记为版本 4：较早版本的读取方会以 `StorageError`（`version-mismatch`）拒绝打开它。只有降级会受影响。

## 迁移

1. 如果可能还需要运行较早的版本，请在升级前备份 DSH 数据目录下的 `workspace` 存储目录（或该存储在别处的位置）。
2. 正常升级并运行；不需要迁移命令，已有的项目、置顶与归档会话都会保留。
3. 如需回到较早的版本，请先恢复第 1 步的备份再启动。确认较早版本中列出的项目与被置顶的会话与升级前一致。
