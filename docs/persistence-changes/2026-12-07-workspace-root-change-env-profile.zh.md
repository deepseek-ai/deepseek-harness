---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-07-workspace-root-change-env-profile

[English](2026-12-07-workspace-root-change-env-profile.md) | 中文

## 概述

给 `workspace-root/change` 增加可选对象 `envProfile`（`{ id, additionalRoots }`），记录会话跟随的已保存环境，以及从该环境抄来的其余目录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-env-profile
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-11-27-workspace-root-change-environment"
    after: "21bceb1a9bbe2b6a90468a8d669ff583c3b368da178a81d0125f41b99cd8d291"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录没有 `envProfile`，含义不变：没有该字段的事件表示不跟随任何已保存环境，也没有其余目录。`cwd` 和 `environment` 在每条事件里的含义不变。每条事件都写完整状态，所以只读最后一条就能得到目录、工具环境和跟随的环境；工作目录服务是唯一的写入方，一次写入不改的两部分由它原样带上。不认识该字段的读取方会忽略它，把会话看作只有一个目录：不给其余目录写权限，也不同步环境的目录变化，会话的可写范围只会变小。这样的读取方移动会话或选择工具环境时，写出的事件不带 `envProfile`，当前版本读到后视为不跟随环境；会话的起始目录等于所在工作区默认环境的主目录时，下一轮开始时会重新跟随该默认环境。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/working-directory packages/session/session-env-profile：76 个测试通过，包括移动目录和选择工具环境后记录仍在、没有该字段的事件读作不跟随环境、从日志重放以及从检查点加其后事件恢复。

<a id="dev-note"></a>
## 开发备注

无。
