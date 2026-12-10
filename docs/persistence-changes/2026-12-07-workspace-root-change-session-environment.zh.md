---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-07-workspace-root-change-session-environment

[English](2026-12-07-workspace-root-change-session-environment.md) | 中文

## 概述

给 `workspace-root/change` 增加可选对象 `environment`（`{ id, additionalRoots }`），记录会话跟随的已保存环境，以及从该环境抄来的其余目录。0.2.3-alpha.4 版本曾用这个成员名存放选中的执行主机。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-07-workspace-root-change-session-environment
baseline: false
changes:
  - root: "event:workspace-root/change"
    previous: "2026-12-07-workspace-root-change-host"
    after: "957999a847320a22814634fa74afa876938c7459e749a067a3086bbddb45c1c7"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

没有 `environment` 的事件含义不变：不跟随任何已保存环境，也没有其余目录。`cwd` 和 `host` 在每条事件里的含义不变。每条事件都写完整状态，所以只读最后一条就能得到目录、执行主机和跟随的环境；工作目录服务是唯一的写入方，一次写入不改的两部分由它原样带上。不认识该成员的读取方会忽略它，把会话看作只有一个目录：不给其余目录写权限，也不同步环境的目录变化，会话的可写范围只会变小。这样的读取方移动会话或选择执行主机时，写出的事件不带 `environment`，当前版本读到后视为不跟随环境；会话的起始目录等于所在工作区默认环境的主目录时，下一轮开始时会重新跟随该环境。

这个成员名以前用过。0.2.3-alpha.4 版本把选中的执行主机以 `{ id, cwd }` 存在 `environment` 下，`2026-12-07-workspace-root-change-host` 把它移到了 `host`。两种值靠成员区分：已保存环境总是带 `additionalRoots`，以前的值从不带。声明的类型把以前的值保留为联合类型的第二个成员；没有写入方会产生它。当前读取方遇到 `environment` 里没有 `additionalRoots` 的事件，视为既没有记录已保存环境、也没有记录主机，和本次变更之前读这条事件的结果相同。

0.2.3-alpha.4 版本区分不了这两种值。按它的源码（本记录没有实际运行该版本），它的 `workingDirectoryEnvironment` 投影会把新值折叠成 `{ id, cwd: undefined }`，发布该会话的投影时这个投影的视图 schema 会拒绝这个状态，它的指令发现和技能发现会把会话当成在远端主机上工作。因此不能指望该版本打开当前写入方在工作区里创建的会话。保持同一版本即接受这一限制，这是作者的决定：该版本的执行主机选择属于一个不在默认组合里、也没有界面的实验性插件，该版本用于内部测试，而且回到该版本本来就需要还原 `workspace` 存储域。0.2.3-alpha.4 之前的版本不认识这个成员，会忽略它。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/session/working-directory packages/session/session-environment：76 个测试通过，包括移动目录和选择执行主机后记录仍在、没有该字段的事件读作不跟随环境、从日志重放以及从检查点加其后事件恢复。

<a id="dev-note"></a>
## 开发备注

无。
