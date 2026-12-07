---
description: "让会话的工具调用在一个已注册的执行环境中运行，目录在该环境中选定。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-environment

[English](README.md) | 中文

## 概述

开启**环境**后，新建会话行会多出一个选项，它让会话的工具调用在一个已注册的执行环境中运行，目录在那个环境中选定。这个 bundle 为用户 SSH 配置中的每个具体 `Host` 别名注册一个执行环境，所以那里有 `Host dev` 就足以让会话的工具在 `dev` 上运行。窗口的其余部分仍显示本机上的项目：文件树、终端和 diff 都不移动。随附的 profile 不启用这个 bundle。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在目标 [profile](../../boot/app-boot/README.zh.md#profiles) 的 `package.json` 中，把 `@deepseek-ai/dsh-client-ui-environment` 加入 `dsh.profile.bundles`。**插件**页没有它的卡片，启用后也没有，因此配置是唯一的开关。

这个 bundle 插入四个插件行，每行都不带配置：

| 行 id | 包 | 作用 |
|---|---|---|
| `environment` | [`@deepseek-ai/dsh-environment`](../environment/README.zh.md) | 执行环境注册表与远程执行 |
| `environment-ssh-config` | [`@deepseek-ai/dsh-environment-ssh-config`](../environment-ssh-config/README.zh.md) | 为 `~/.ssh/config` 中每个具体 `Host` 别名提供一个以该别名命名的执行环境 |
| `tool-environment` | [`@deepseek-ai/dsh-tool-environment`](../tool-environment/README.zh.md) | 会话已记录的选择，以及在默认 switch 风格下为支持执行环境的工具调用选择运行位置 |
| `client-ui-environment` | 本包 | 新建会话选项与会话面板中的一行 |

`~/.ssh/config` 中有 `Host dev` 时，加入这个 bundle 就是全部设置：启动**新会话**，选择 `dev`，选择一个目录，会话的工具调用就在那里运行。SSH 连接在第一次读取目录时建立。每个目标机器需要 SSH 服务器、POSIX shell 和受支持的 Node，其主机密钥必须已在 `known_hosts` 中或已固定在 `ssh.hostKeys` 中；[SSH 配置提供方](../environment-ssh-config/README.zh.md#use-this-package)和[单个 SSH 提供方](../environment-ssh/README.zh.md)说明这些要求。profile patch 可以在 `environment-ssh-config` 行上调整发现方式，例如指定不在远程 `PATH` 上的 Node 可执行文件，或只列出部分别名：

```yaml
- id: environment-ssh-config
  config:
    hosts: [dev]
    ssh:
      node: /opt/node/bin/node
```

注册了执行环境之后，启动**新会话**，点开输入框行右侧的选项，未选择环境时它显示**本机**。菜单先说明工具调用当前在哪里运行，再列出本机和已注册的执行环境。选择某个执行环境后，菜单关闭，并在该环境中打开本应用的目录浏览器，起点是会话的本地目录，所以环境上同一路径放着同一个项目时只需再点一次；**打开**记录浏览器当前显示的目录，**取消**保持原来的选择不变。

这个浏览器就是用来选取本地工作区目录的那一个，因此这里的导航方式完全相同：面包屑、上一级、输入路径、隐藏文件开关，以及可滚动的子项列表。打开环境没有的目录不会进入任何内容，浏览器在自己的错误提示区报告它，在那里编辑路径就能到达环境确实有的目录。这里没有浏览器自身的**新建文件夹**操作，因为环境无法创建目录。

要切回本机，点开选项选择**本机**。会话的本地目录和它的 worktree 不受这个选项影响；没有注册任何执行环境的 profile 只在还有待撤销的选择时才显示这个选项。

之后工具调用在选定的执行环境中执行。文件、shell 命令和搜索在那里按该环境自己的文件系统和权限运行；会话日志、Web UI 和模型仍留在 Host 上。

会话面板的**环境**分栏写出当前打开的会话的工具调用现在在哪里运行：在工作目录下方的一行中显示执行环境及其目录，或显示**本机**。这一行跟随会话日志，所以由这个选项或模型的 `change_host` 做出的选择一经提交就显示在那里；对于 Host 已不再列出的执行环境，这一行仍显示它的句柄。与选项相同，没有注册任何执行环境且没有已选的选择时，这一行不显示任何内容。

这个 bundle 让 `tool-environment` 行的 `allowHostSwitch` 保持默认值 `false`，因此模型没有 `change_host` 工具，由人在这个选项中选择执行环境。还想让模型切换主机的部署，在自己的 profile patch 中为该行设置 `allowHostSwitch: true`；此后 `change_host` 提交的是同一份已记录的选择。

<a id="understand-the-implementation"></a>
## 了解实现

Host 侧注册一个名为 `environmentOption` 的 Typert Remote 服务，共四个方法：

| 方法 | 行为 |
|---|---|
| `state(session, signal)` | 列出已注册的执行环境、会话当前的选择，以及会话的本地目录（目录菜单的起点）。Host 没有 tool-environment 服务时不列出任何环境，选项因此隐藏。 |
| `listDirectories(handle, path, signal)` | 通过 `ctx.environments` 上的 `EnvironmentFiles` 列出某个执行环境的一个目录：规范路径、从该环境自身根目录开始的面包屑路径，以及按名称排序的直接子目录。读取失败时报告所请求路径的上一级目录，并按该路径自身显示的写法解析，所以菜单仍能向上浏览。 |
| `setSelection(session, handle, cwd, signal)` | 通过 `ctx.toolEnvironments.set()` 记录执行环境和目录：这次调用校验该环境、在其中检查目录，并追加会话的 `workspace-root/change`，其中的 `cwd` 是会话不变的本地目录。 |
| `clearSelection(session, signal)` | 用同样的方式记录本机，追加一条不带 `environment` 的 `workspace-root/change`。 |

本包从不自己写入 `workspace-root/change`：这个事件归 tool-environment 服务所有，所以模型的 `change_host` 和这个选项提交的是同一条记录，会话的 `workingDirectory.environment(session)` 投影对两者给出同一个答案。

失败通过带错误码的 Remote 错误报告，包括 `environmentOption/unknown-host`、`environmentOption/not-a-directory`（环境没有该目录）、`environmentOption/unavailable`（执行环境或所需的 Host 服务不可用），以及 `environmentOption/refused`（tool-environment 服务拒绝该选择）。每个 `refused` 错误都携带拒绝类型，例如会话已用过 worktree 插件；`unavailable` 只有在识别出配置或启动故障时才携带原因，例如远端缺少 Node。选项及其目录浏览器把每种原因显示为本地化的恢复指引；原始 Host 诊断保留在 Remote 错误中，不在这个界面中显示。

浏览器侧向 `conversation.hero.options` 提供一个 id 为 `remote-environment` 的条目，并向 `conversation.session.panel.environment.row` 提供一个 id 为 `environment.execution`、order 为 10 的行，位于工作目录行与检出行之间。它为选项和这一行所显示的每个会话保留一个控制器，由二者共用，并在 Host 描述该会话之前、以及没有注册任何执行环境且没有已选的选择时隐藏选项。插件卡片的文案在 `locale/*.json`，选项自身的文案在类型化字典里。目录对话框不是本包内置的：选项通过 slot 渲染器渲染 [`ui-directory-picker-browse`](../../client/ui-directory-picker-browse/README.zh.md) 的可复用 `directory.browser.dialog` Factory，并提供自己的环境列目录调用，因此对话框的 label 来自该包的 locale 命名空间，无论 Host 挂载哪种目录选择器，选项都能加载。

<a id="further-exploration"></a>
## 进一步探索

- [工具环境](../tool-environment/README.zh.md)持有已记录的选择、`change_host` 工具，以及工具运行所用的执行环境注册表。
- [SSH 配置发现](../environment-ssh-config/README.zh.md)决定哪些别名成为执行环境，以及它们如何连接。
- [执行环境](../environment/README.zh.md)提供它们所注册的执行环境背后的守护进程，其提供方决定哪些机器会被注册。
- [对话插槽](../../client/ui-conversation/README.zh.md)声明这个选项所加入的新建会话行。

<a id="model-experience"></a>
## 模型体验

间接通过本 bundle 挂载的 [`tool-environment` 插件](../tool-environment/README.zh.md#model-experience)影响模型：它在每个请求的运行时上下文中加入一行，写出选中的主机，选中本机时也会加入，并让支持执行环境的工具调用在该主机上运行。

#### KV Cache 影响

这个选项每记录一次选择，无论是执行环境、目录还是本机，都会替换运行时上下文中的这一行；这一行位于已缓存的 system prompt 之后，因此缓存复用到此为止。选项本身不发送任何模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **每个会话一个执行环境** —— 会话同时只在一个执行环境中运行。选择另一个环境或本机会替换已记录的选择；让每次工具调用各自选环境是 tool-environment 插件的 `parameter` 风格，本选项不提供这种风格。
- **用过 worktree 后无法再选** —— 对已用过 worktree 插件的会话，tool-environment 服务会拒绝切换执行环境。选项把这个原因固定在行下方；要选择执行环境，需要新建会话。
- **不能在执行环境中创建文件夹** —— 浏览器的**新建文件夹**操作需要环境能够创建目录，本版本不提供这一能力，因此不显示该操作。
- **读取失败时隐藏选项** —— Host 无法描述会话时，选项不显示任何内容。由人发起的操作会在菜单里报告失败；最初那次读取没有可以报告的位置。
- **不确认主机密钥** —— 这个组合中没有任何环节请人信任未知的主机密钥，所以读取一台密钥既不在 `known_hosts` 中、也不在 `ssh.hostKeys` 中的主机的目录时，会失败并显示主机密钥不受信任的本地化提示。先用 `ssh` 连接一次即可记录该密钥。
- **shell 命令需要主机上的沙箱运行器** —— 在**工作区内修改**或**仅可查看**模式下，执行环境中没有可用沙箱运行器（例如 Linux 上的 `bwrap`）时，`bash` 命令会失败，而不是在无约束的情况下运行；**完全权限**下它会运行。文件工具在执行环境自身的文件防护下运行。[tool-environment 的限制](../tool-environment/README.zh.md#known-limitations-and-deferred-work)说明了这条规则。
- **列出每个具体别名** —— 发现过程会为 `~/.ssh/config` 中每个具体 `Host` 别名注册执行环境，包括无法运行守护进程的主机；这类主机在选项读取其目录时失败。`environment-ssh-config` 行的 `hosts` 允许列表可以缩小这个列表。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
