---
kind: upgrade-guide
description: "cuaAccess.applicationIcons() 现在对每个已查询但没有图标的目标返回 null，不再省略该目标。"
---

# `applicationIcons()` 以 `null` 报告没有图标的目标

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.3 中，`@deepseek-ai/dsh-cua` 的 Remote 操作 `cuaAccess.applicationIcons()` 返回 `Record<string, string>`，并省略原生 helper 未返回图标的所有已保存查询目标。现在它返回 `Record<string, string | null>`：每个已查询的目标都有一项，`null` 表示该目标没有图标，例如目标已不存在。结果中没有的键表示未查询该目标。既无图标目标也无可执行文件路径的授权仍被跳过。只有调用 `ctx.remote.cuaAccess.applicationIcons()` 或使用 `@deepseek-ai/dsh-cua/remote` 声明的代码受影响；电脑操作权限页已在同一版本中更新。

## 迁移

1. 只把字符串值当作图标数据：把 `icons[path] !== undefined` 之类的判断改为 `typeof icons[path] === 'string'`。
2. 把 `null` 处理为没有图标的目标，把缺失的键处理为本次结果未查询的目标。
3. 基于当前的 `@deepseek-ai/dsh-cua/remote` 类型重新构建调用方，并确认编译器接受对返回值的每一处使用。
