---
description: "文件系统提供方共享的 ctx.fs 文件规则：基于机器的 node:fs/promises 执行 realpath 解析、版本防护、原子发布、UTF-8 文本检查、字面量编辑、补丁、删除与移动。"
kind: "package-library"
---

# @deepseek-ai/dsh-util-file-operations

[English](README.md) | 中文

## 概述

使用 `dsh-util-file-operations` 让 `ctx.fs` 提供方遵循 `dsh-fs-local` 的文件规则：realpath 身份、版本防护、原子发布、UTF-8 文本检查、字面量编辑、补丁、删除与移动。`fileOperation` 使用某台机器的 `node:fs/promises` 与 `node:path` 执行一个请求。它只引用自身参数与 JavaScript 全局对象，因此执行宿主也可以在文件所在的机器上从其源码文本运行它。`fileOperations` 在该函数的任意 runner 之上构建 `FileSystem` 方法。加锁、监听、主目录展开与原生发布步骤仍归提供方负责。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当 `FileSystem` 提供方需要遵循与宿主后端相同的解析、版本、发布、编辑与错误规则，而不想重新实现它们时，导入本库。本库不注册任何内容；提供方直接导入它。

### 何时使用

[`dsh-fs-local`](../../fs/fs-local/README.zh.md) 与 [`dsh-fs-exec-host`](../../fs/fs-exec-host/README.zh.md) 是当前的消费方。`dsh-fs-local` 在自身进程中运行 `fileOperation`，传入 Windows 发布钩子与自己的暂存名称，并在每次变更外持有每目标锁。`dsh-fs-exec-host` 把 `fileOperation` 交给 `ctx.execHosts.define()`，使每个请求在已注册的执行宿主中运行，并向 `fileOperations` 传入 `maxTextUnits`。本库只提供单台机器上的规则；函数在哪里运行、并发变更如何排序，由提供方决定。

### 入口

runner 用机器的模块调用 `fileOperation`，并用 `fileOperationError` 转换失败；`fileOperations` 把 runner 变为 `FileSystem` 方法。

```ts
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import {
  fileOperation, fileOperationError, fileOperations,
  type FileOperationRequest, type FileOperationResults,
} from '@deepseek-ai/dsh-util-file-operations'

async function run<R extends FileOperationRequest>(request: R, signal?: AbortSignal): Promise<FileOperationResults[R['op']]> {
  try {
    const env = { fs, path, platform: process.platform, cwd: process.cwd(), ...signal === undefined ? {} : { signal } }
    return await fileOperation(request, env)
  } catch (error) {
    throw fileOperationError(error)
  }
}

const files = fileOperations(run, {
  keyOf: real => real, pathOf: target => target.targetKey, cwd: undefined, basisMaxBytes: 10 * 1024 * 1024,
})
const target = await files.resolve('notes.txt')
await files.writeText(target, 'hello\n', { createMode: 0o644, expected: { kind: 'createIfAbsent' } })
```

`write` 请求通过 `options` 传递调用方的 [`FsWriteOptions`](../../fs/fs/README.zh.md#use-this-package)。请将守卫放在 `options.expected` 中。即使 `options.createMode` 有效，在请求顶层传入守卫也会在发布前报 `FS_INVALID_ARGUMENT`。缺少选项对象、权限值无效、守卫格式错误或选项中含有未知字段时，也会报同样的错误。在 POSIX 系统上，无论写入文本还是字节，文件系统都会在新建文件时对 `options.createMode` 应用宿主的 umask。替换文件时保留目标文件的读、写和执行权限位，移动文件时保留源文件的这些权限位。

每个方法返回 [`dsh-fs`](../../fs/fs/README.zh.md) 定义的 `FileSystem` 结果。每个文件系统失败都以带稳定 `FS_*` 错误码的 `FsError` 拒绝；不带此类错误码的抛出值属于缺陷，原样传播。`env.hooks` 中的 `FileOperationHooks` 可加入原生发布步骤（如 Windows DACL 复制与保留安全描述符的替换），覆盖暂存名称与不替换的链接发布，并提供测试用的检查点；省略的钩子使用可移植的 `node:fs/promises` 行为。

有两个 `env` 字段服务于执行宿主中的运行，在承载进程中的提供方两者都省略。`env.limits.maxMessageBytes` 限制列出、读取、编辑或 `load` 返回的文本，按每个 UTF-16 单元两个字节再加 4096 字节余量计算；更大的结果以 `FS_TOO_LARGE` 失败。`env.sandbox` 携带该次运行的模式与 `canWrite(path)`：移动在发布目标之前询问源文件能否删除，不能则以 `FS_SANDBOX_DENIED` 失败，因此被拒绝的源文件不会留下副本。执行宿主的文件守卫以 `SANDBOX_DENIED` 错误码拒绝的发布或删除同样以 `FS_SANDBOX_DENIED` 失败，并保留守卫的消息。`fileOperations` 的 `maxTextUnits` 选项以 UTF-16 单元计，限制补丁或带 hunk 的移动所加载的文本与打补丁后的文本之和；超出时以 `FS_TOO_LARGE` 失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

规则集中在一个函数中，因此每个提供方无论在哪里运行该函数，都以相同顺序执行相同检查。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `fileOperation` 及其请求、结果与钩子类型，`fileOperationError` 与 `fileOperations` |

### 每台机器一个函数

`fileOperation` 依据 `request.op` 分支：解析、元数据、列出目录、文本与字节读取、流式读取的单个解码步骤、写入、字面量编辑、补丁的 `load` 与 `store` 两步、删除与移动。它只通过 `env` 参数访问所在机器，且不保存模块状态，因此每次调用只取决于它的参数。失败以带 `FS_*` `code` 的普通错误离开函数；`fileOperationError` 在调用方一侧把它们转为 `FsError`。执行宿主在另一个进程中求值该函数的源码文本，那里的 `fs` 抛出的错误来自另一个 realm，`instanceof Error` 判断为假，因此函数以字段方式读取错误的 `code`、`message` 与 `name`。

### runner 上的方法

`fileOperations` 的多数方法只发送一个请求。补丁与移动先以 `load` 加载源文本；其 hunk 在调用进程中用 [`dsh-fs-patch`](../../fs/fs-patch/README.zh.md) 的 `applyHunks` 应用，随后的 `store` 或 `move` 请求以加载时的版本为防护，因此中途发生变化的文件以 `FS_STALE_VERSION` 失败。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

阅读以下页面，了解这些规则实现的约定以及运行它们的提供方。

- [dsh-fs](../../fs/fs/README.zh.md)——`ctx.fs` 约定、结果与错误码。
- [dsh-fs-local](../../fs/fs-local/README.zh.md)——在每目标锁下运行这些规则的宿主后端。
- [dsh-fs-exec-host](../../fs/fs-exec-host/README.zh.md)——在已注册的执行宿主中运行这些规则的提供方。
- [文件系统子系统](../../../docs/subsystems/filesystem.zh.md)——提供方约定、策略事件与错误分类体系。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-fs` 间接产生影响；它渲染运行这些规则的提供方给出的结果与 `FsError` 消息。

#### KV Cache 影响

不会直接使缓存失效；具名消费方负责请求前缀的任何变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明哪些职责仍归提供方。它们是当前包约束，不是任务积压。

- **不加锁**：`fileOperations` 的方法不持有任何锁；需要对同一目标的并发变更排序的提供方自行串行化。
- **整文件文本**：`read`、`edit` 与 `load` 把整个文件保存在内存中；只有 `text` 步骤解码流，读取分片由其调用方负责。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
