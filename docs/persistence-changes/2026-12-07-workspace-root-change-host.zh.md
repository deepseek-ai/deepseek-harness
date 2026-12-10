---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-07-workspace-root-change-host

[English](2026-12-07-workspace-root-change-host.md) | 中文

## 概述

将 `workspace-root/change` 上可选的 `environment` 对象 `{ id, cwd }` 改名为 `host`，以配合将工具执行环境统一改名为执行主机。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-host
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-11-27-workspace-root-change-environment"
    after: "69b86a5b3408653d362631ec0e491e4047e8021d15725144721be907e8c320c2"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

属于实验性执行主机插件的破坏性改名。每个事件中的 `cwd` 仍是 Session 的本地工作目录，因此只读取 `cwd` 的读取方继续无变化地读取本地路径。新读取方忽略旧的 `environment` 属性，将仅带 `environment`（无 `host`）的事件视为选择本机；旧读取方忽略新的 `host` 属性，将选择事件视为移动到未变化的本地目录。升级后新建会话或重新选择执行主机即可。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/tool-exec-host packages/session/working-directory：所有测试通过，包括从日志、从 checkpoint 加后续事件以及在 fork 中恢复选择状态，以及验证带 `host` 的事件保持本地目录的工作目录测试。

<a id="dev-note"></a>
## 开发备注

无。
