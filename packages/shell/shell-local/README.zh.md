---
description: "本地 shell 提供方共享输出有界的单次命令执行逻辑，各自保留相应的命令参数和环境设置。"
kind: "package-reference"
---

# @deepseek-ai/dsh-shell-local

[English](README.md) | 中文

## 概述

每条命令都在新的子进程中运行，收集的输出有大小限制。命令的准备和执行共用一个 deadline。各提供方自行选择对应 shell 的参数列表和环境。只需执行接口的消费方可以直接使用 [dsh-shell](../shell/README.zh.md)，无需加载本地命令设置和超时处理逻辑。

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

挂载 [Bash](../bash-local/README.zh.md) 或 [PowerShell](../pwsh-local/README.zh.md) 等具体提供方。两者都继承抽象类 `LocalShellExecutor`，并依赖 `ctx.subprocess`。两者的 schema 共用 `LocalShellConfigFields`，PowerShell 另加 `pwshPath`。

先调用 `resolve(request)` 校验当前预算，再将解析出的执行参数传给 `execute`。如果设置无效，先修正提示中指出的字段，再重试。解析请求不会启动进程。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节</summary>

[提供方基类](src/index.ts) 解析工作目录和各项限制，准备子进程选项。[命令生命周期逻辑](src/local.ts) 区分调用方取消、超时和提供方失败。准备超时会返回已结算且无输出的句柄。如果 spawn 被拒绝，仍可通过 `result()` 获取原始错误。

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
