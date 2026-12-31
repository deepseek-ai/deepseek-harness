---
description: "本地 shell 提供方共享输出有界的单次命令执行逻辑，各自保留相应的命令参数和环境设置。"
kind: "package-library"
---

# @deepseek-ai/dsh-shell-local

[English](README.md) | 中文

## 概述

Bash 和 PowerShell 提供方通过本库执行单条本地命令。两者共用命令预算、取消处理和输出读取逻辑，各自选择参数和终端环境。只需[执行接口](../shell/README.zh.md) 的消费方无需加载本库。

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

`dsh-shell-local` 提供抽象基类 `LocalShellExecutor`，没有可直接挂载的插件入口。请选择 [Bash](../bash-local/README.zh.md) 或 [PowerShell](../pwsh-local/README.zh.md) 作为 `ctx.shell` 提供方。两者都依赖 `ctx.subprocess`，PowerShell 还支持 `pwshPath`。如果手动管理对等依赖（peer dependency），请参阅[提供方升级指南](../../../docs/upgrade-guide/v0.4.1-alpha.1/local-shell-providers/guide.zh.md)。

编写提供方时，用 `LocalShellConfigFields` 创建共用的配置 schema。

```text
import z from '@deepseek-ai/schemastery'
import { LocalShellConfigFields } from '@deepseek-ai/dsh-shell-local'

const Config = z.object(LocalShellConfigFields)
```

在挂载的提供方上调用 `resolve(request)` 可以得到执行参数，无需启动进程。预算校验失败时，`LocalShellError.code` 指明修正位置。`LOCAL_SHELL_INVALID_CONFIG` 表示提供方设置无效，`LOCAL_SHELL_INVALID_REQUEST` 表示调用方需要修正 `timeoutMs` 或 `stdoutMaxBytes`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

[提供方基类](src/index.ts) 解析工作目录和各项限制。启动进程时依次应用终端环境、`env` 和 `dshEnv`。子进程服务对每个流分别执行内存和 spill 限制。`executeArgv` 将消费游标与按偏移读取、最终结果分开管理。

当 `onExpiry: 'kill'` 时，准备与执行共用一个中止信号。准备期间超时会返回输出为空的超时句柄。调用方在准备期间取消会导致 `execute()` 拒绝。在这两种情况下，即使准备工作随后完成，执行器也不会启动进程。当策略为 `'none'` 时，执行器不设 deadline，调用方仍可取消。

执行器在结算时记录最先触发停止的原因。即使上游 deadline 使用 `BASH_TIMEOUT`，也按调用方取消处理。`done` 完成后再取消不会改变 `result()`。进程启动失败时，stderr 保留可读取的提示，`result()` 以原始错误拒绝。

重载执行器时，子进程服务会让正在运行的命令继续执行。释放服务时，这些命令才会被终止。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Shell 执行](../shell/README.zh.md) 说明共用的执行句柄。
- [Bash 设置](../../../docs/config-catalog.zh.md#deepseek-aidsh-bash-local) 列出本地提供方字段。
- [PowerShell 设置](../../../docs/config-catalog.zh.md#deepseek-aidsh-pwsh-local) 包括可执行文件的选择。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-bash` 和 `dsh-tool-pwsh` 间接影响模型，命令输出和退出状态由这两个工具渲染。

#### KV Cache 影响

模型请求前缀的变化由工具负责。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

本包在每个进程中只执行一条命令。

- 后续命令无法复用上一条命令的 shell 变量或交互式终端。
- 限制文件访问需要沙箱提供方。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文</summary>

配置目录从具体插件类中读取字面量形式的注入列表。基类已声明对子进程服务的依赖，具体插件类也要保留该声明。

</details>
