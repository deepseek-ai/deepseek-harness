---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-27-workspace-root-change-environment

[English](2026-11-27-workspace-root-change-environment.md) | 中文

## 概述

为 `workspace-root/change` 新增可选的 `environment` 对象 `{ id, cwd }`，给出 Agent 后续工具调用所针对的非本地工具环境及其中的目录。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-workspace-root-change-environment
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-11-13-workspace-root-change"
    after: "0eaf45700718a7f5e36eca4a48a4921912005b28785bb41e57121bffccfe18b4"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

已有记录不含 `environment`，含义不变：不含该字段的事件选择本地环境。每个事件中的 `cwd` 仍是 Session 的本地工作目录，因此只认识 `cwd` 的读取方（工作目录 projection、workspace-changes、sandbox-policy-git 以及变更请求面板）仍然读到本地路径。较旧的读取方忽略这个额外属性；唯一写入 `environment` 的实验插件 dsh-tool-environment 会把当前本地目录写入 `cwd`。早于该字段的读取方会把选择事件当作移动到未变化的本地目录。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/experimental/tool-environment packages/session/working-directory：所有测试通过，包括从日志、从 checkpoint 加后续事件以及在 fork 中恢复选择状态，以及一个工作目录测试，验证带 `environment` 的事件保持本地目录。

<a id="dev-note"></a>
## 开发备注

无。
