---
description: "让会话的工具调用在一台已注册的执行主机上运行，目录在该主机上选定。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-exec-host

[English](README.md) | 中文

## 概述

开启**主机**后，新建会话行会多出一个选项，它让会话的工具调用在一台已注册的执行主机上运行，目录在那里选定。这个 bundle 为用户 SSH 配置中的每个具体 `Host` 别名注册一台执行主机，所以有 `Host dev` 就足以在 `dev` 上运行工具。打开主机时会先显示连接阶段、进度条和诊断日志，然后才显示目录浏览器。窗口的其余部分仍显示本机上的项目：文件树、终端和 diff 都不移动。随附的 profile 不启用这个 bundle。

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

在目标 [profile](../../boot/app-boot/README.zh.md#profiles) 的 `package.json` 中，把 `@deepseek-ai/dsh-client-ui-exec-host` 加入 `dsh.profile.bundles`。**插件**页没有它的卡片，启用后也没有，因此配置是唯一的开关。

这个 bundle 插入四个插件行，每行都不带配置：

| 行 id | 包 | 作用 |
|---|---|---|
| `exec-host` | [`@deepseek-ai/dsh-exec-host`](../exec-host/README.zh.md) | 执行主机注册表与远程执行 |
| `exec-host-ssh-config` | [`@deepseek-ai/dsh-exec-host-ssh-config`](../exec-host-ssh-config/README.zh.md) | 为 `~/.ssh/config` 中每个具体 `Host` 别名提供一个以该别名命名的执行主机 |
| `exec-host-policy` | [`@deepseek-ai/dsh-exec-host-policy`](../exec-host-policy/README.zh.md) | 会话已记录的选择，以及在默认 switch 风格下为支持执行主机的工具调用选择运行位置 |
| `client-ui-exec-host` | 本包 | 新建会话选项与会话面板中的一行 |

`~/.ssh/config` 中有 `Host dev` 时，加入这个 bundle 就是全部设置：启动**新会话**，选择 `dev`，选择一个目录，会话的工具调用就在那里运行。选择主机时会打开 SSH 连接，然后才显示目录浏览器。目标机器需要 SSH 服务端和[单 SSH 提供方](../exec-host-ssh/README.zh.md#node-runtime)支持的登录 shell；提供方使用目标机器 `PATH` 上兼容的 Node，没有时则为可识别的目标平台安装 Node。主机密钥必须已在 `known_hosts` 中或已固定在 `ssh.hostKeys` 中；参见 [SSH 配置提供方](../exec-host-ssh-config/README.zh.md#use-this-package)。profile patch 可以在 `exec-host-ssh-config` 行上调整发现方式，例如指定不在远程 `PATH` 上的 Node 可执行文件，或只列出部分别名：

```yaml
- id: exec-host-ssh-config
  config:
    hosts: [dev]
    ssh:
      node: /opt/node/bin/node
```

注册了执行主机之后，启动**新会话**，点开输入框行右侧的选项，未选择主机时它显示**本机**。菜单先说明工具调用当前在哪里运行，再列出本机和已注册的执行主机。选择某台执行主机后，菜单关闭并开始打开其连接。连接未及时完成时会显示一个对话框，其中在进度条上方显示当前阶段，并显示诊断日志，日志可以复制，并会滚动以保持最新一行可见；**取消**会中止这次连接，失败时对话框保留，并显示本地化的原因、日志和**重试**。已经打开的连接会直接进入浏览器，快速失败也仍会打开失败对话框。首次连接会在目标机器上安装执行服务，目标机器 `PATH` 上没有兼容的 Node 时还会安装 Node，因此可能需要一段时间。连接打开后，在该主机上打开本应用的目录浏览器，起点是该主机的主目录；**打开**记录浏览器当前显示的目录，**取消**保持原来的选择不变。

这个浏览器就是用来选取本地工作区目录的那一个，因此这里的导航方式完全相同：面包屑、上一级、输入路径、隐藏文件开关，以及可滚动的子项列表。打开主机没有的目录不会进入任何内容，浏览器在自己的错误提示区报告它，在那里编辑路径就能到达主机确实有的目录。这里没有浏览器自身的**新建文件夹**操作，因为执行主机无法创建目录。

要切回本机，点开选项选择**本机**。会话的本地目录和它的 worktree 不受这个选项影响；没有注册任何执行主机的 profile 只在还有待撤销的选择时才显示这个选项。

之后工具调用在选定的执行主机上执行。文件、shell 命令和搜索在那里按该主机自己的文件系统和权限运行；会话日志、Web UI 和模型仍留在 Host 上。

会话面板的**环境**分栏写出当前打开的会话的工具调用现在在哪里运行：在工作目录下方的一行中显示执行主机及其目录，或显示**本机**。这一行跟随会话日志，所以由这个选项或模型的 `change_host` 做出的选择一经提交就显示在那里；对于 Host 已不再列出的执行主机，这一行仍显示它的句柄。与选项相同，没有注册任何执行主机且没有已选的选择时，这一行不显示任何内容。

这个 bundle 让 `exec-host-policy` 行的 `allowHostSwitch` 保持默认值 `false`，因此模型没有 `change_host` 工具，由人在这个选项中选择执行主机。还想让模型切换主机的部署，在自己的 profile patch 中为该行设置 `allowHostSwitch: true`；此后 `change_host` 提交的是同一份已记录的选择。

<a id="understand-the-implementation"></a>
## 了解实现

Host 侧注册一个名为 `execHostOption` 的 Typert Remote 服务，共五个方法：

| 方法 | 行为 |
|---|---|
| `state(session, signal)` | 列出 `ctx.execHosts` 注册的执行主机，以及 `ctx.workingDirectory.host(session)` 从会话日志中读出的选择。Host 没有 exec-host-policy 服务时不列出任何主机，也不列出选择，选项因此隐藏。 |
| `connect(handle, signal)` | 一个流方法，打开或复用该执行主机的连接而不读取目录，因此连接可以在浏览器打开之前完成。它产出打开过程进入的每个阶段及其诊断日志的每一行，对于已在进行中的打开，先产出它当前所处的阶段；它在连接打开后结束，连接已经打开时立即结束。执行主机不可用或准备失败时，流以 `execHostOption/unavailable` 结束；句柄未知时，以 `execHostOption/unknown-host` 结束。 |
| `listDirectories(handle, path, signal)` | 通过 `ctx.execHosts` 上的 `ExecHostFiles` 列出某台执行主机的一个目录（省略 `path` 时列出该主机的主目录）：规范路径、该主机的主目录锚点、从该主机自身根目录开始的面包屑路径，以及按名称排序的直接子目录。目录读取失败时报告所请求路径的上一级目录，并按该路径自身显示的写法解析；在解析出路径之前失败时报告 `execHostOption/unavailable`。 |
| `setSelection(session, handle, cwd, signal)` | 像 `listDirectories` 那样读取执行主机上的该目录，由此得到其规范路径，并拒绝不存在的路径或文件。随后用 `ctx.execHostPolicy.setAllowedHosts()` 使该主机成为会话唯一允许的主机，并用 `setCurrentHost()` 选择它，后者追加会话的 `workspace-root/change`，其中的 `cwd` 是会话不变的本地目录。服务拒绝该选择时，Remote 重新记录先前允许的主机。 |
| `clearSelection(session, signal)` | 通过同样的两次调用使本机成为会话唯一允许的主机并选择它，追加一条不带 `host` 的 `workspace-root/change`。 |

本包既不自己写入允许的主机，也不自己写入 `workspace-root/change`：二者都归 exec-host-policy 服务所有，所以模型的 `change_host` 和这个选项提交的是同一份选择，会话的 `workingDirectory.host(session)` 投影对两者给出同一个答案。

失败通过带错误码的 Remote 错误报告，包括 `execHostOption/unknown-host`、`execHostOption/not-a-directory`（主机没有该目录）、`execHostOption/unavailable`（执行主机或所需的 Host 服务不可用），以及 `execHostOption/refused`（exec-host-policy 服务拒绝该选择）。每个 `refused` 错误都携带拒绝类型，例如会话已用过 worktree 插件；`unavailable` 只有在识别出配置或启动故障时才携带原因，例如远端缺少 Node。选项及其目录浏览器把每种原因显示为本地化的恢复指引；原始 Host 诊断保留在 Remote 错误中，不在这个界面中显示。
失败通过带错误码的 Remote 错误报告，包括 `execHostOption/unknown-host`、`execHostOption/not-a-directory`（主机没有该目录）、`execHostOption/unavailable`（执行主机或所需的 Host 服务不可用），以及 `execHostOption/refused`（tool-exec-host 服务拒绝该选择）。每个 `refused` 错误都携带拒绝类型，例如会话已用过 worktree 插件；`unavailable` 只有在识别出配置或启动故障时才携带原因，例如远端缺少 Node。选项及其目录浏览器把每种原因显示为本地化的恢复指引；连接对话框还会在日志中显示原始诊断，并保留失败尝试的日志，直到重试或取消。

浏览器侧向 `conversation.hero.options` 提供一个 id 为 `remote-exec-host` 的条目，并向 `conversation.session.panel.environment.row` 提供一个 id 为 `exec-host.execution`、order 为 10 的行，位于工作目录行与检出行之间。它为选项和这一行所显示的每个会话保留一个控制器，由二者共用，并在 Host 描述该会话之前、以及没有注册任何执行主机且没有已选的选择时隐藏选项。选项同一时间只保留一次连接尝试，并把它作为自身的状态：`connect` 流最后报告的阶段，以及最多 200 行日志。连接对话框在短暂延迟后渲染该次尝试，因此已经打开的连接不会闪现模态框；失败时报告本地化的原因，取消、在菜单中另选一项或卸载都会中止 Remote 调用。插件卡片的文案在 `locale/*.json`，选项自身的文案在类型化字典里。目录对话框不是本包内置的：选项通过 slot 渲染器渲染 [`ui-directory-picker-browse`](../../client/ui-directory-picker-browse/README.zh.md) 的可复用 `directory.browser.dialog` Factory，并提供自己的主机列目录调用，因此对话框的 label 来自该包的 locale 命名空间，无论 Host 挂载哪种目录选择器，选项都能加载。

<a id="further-exploration"></a>
## 进一步探索

- [工具执行主机](../exec-host-policy/README.zh.md)持有已记录的选择、`change_host` 工具，以及工具运行所用的执行主机注册表。
- [SSH 配置发现](../exec-host-ssh-config/README.zh.md)决定哪些别名成为执行主机，以及它们如何连接。
- [执行主机](../exec-host/README.zh.md)提供它们所注册的执行主机背后的守护进程，其提供方决定哪些机器会被注册。
- [对话插槽](../../client/ui-conversation/README.zh.md)声明这个选项所加入的新建会话行。

<a id="model-experience"></a>
## 模型体验

间接通过 [`exec-host-policy` 插件](../exec-host-policy/README.zh.md#model-experience)影响模型。该插件在所选主机上运行支持执行主机的工具调用；按本 bundle 的默认设置，它使该主机成为模型唯一的机器：模型的工作目录就是所选目录，其上下文不标明主机，资源位于本机上的 skill（技能）由该主机自己的 skill 取代。

#### KV Cache 影响

此选项自身不发起模型请求。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **每个会话一台执行主机** —— 会话同时只在一台执行主机上运行。选择另一台主机或本机，会把会话允许的主机替换为这一台机器；让每次工具调用各自选主机是 exec-host-policy 插件的 `parameter` 风格，本选项不提供这种风格。
- **用过 worktree 后无法再选** —— 对已用过 worktree 插件的会话，exec-host-policy 服务会拒绝切换执行主机。选项把这个原因固定在行下方；要选择执行主机，需要新建会话。
- **不能在执行主机上创建文件夹** —— 浏览器的**新建文件夹**操作需要执行主机能够创建目录，本版本不提供这一能力，因此不显示该操作。
- **读取失败时隐藏选项** —— Host 无法描述会话时，选项不显示任何内容。由人发起的操作会在菜单里报告失败；最初那次读取没有可以报告的位置。
- **不确认主机密钥** —— 这个组合中没有任何环节请人信任未知的主机密钥，所以读取一台密钥既不在 `known_hosts` 中、也不在 `ssh.hostKeys` 中的主机的目录时，会失败并显示主机密钥不受信任的本地化提示。先用 `ssh` 连接一次即可记录该密钥。
- **shell 命令需要主机上的沙箱运行器** —— 在**工作区内修改**或**仅可查看**模式下，执行主机上没有可用沙箱运行器（例如 Linux 上的 `bwrap`）时，`bash` 命令会失败，而不是在无约束的情况下运行；**完全权限**下它会运行。文件工具在执行主机自身的文件防护下运行。[exec-host-policy 的限制](../exec-host-policy/README.zh.md#known-limitations-and-deferred-work)说明了这条规则。
- **列出每个具体别名** —— 发现过程会为 `~/.ssh/config` 中每个具体 `Host` 别名注册执行主机，包括无法运行守护进程的主机；这类主机在选项读取其目录时失败。`exec-host-ssh-config` 行的 `hosts` 允许列表可以缩小这个列表。
- **不确认主机密钥** —— 这个组合中没有任何环节请人信任未知的主机密钥，所以连接一台密钥既不在 `known_hosts` 中、也不在 `ssh.hostKeys` 中的主机时，会失败并显示主机密钥不受信任的本地化提示。先用 `ssh` 连接一次即可记录该密钥。
- **列出每个具体别名** —— 发现过程会为 `~/.ssh/config` 中每个具体 `Host` 别名注册执行主机，包括无法运行守护进程的主机；这类主机在选项连接它时失败。`exec-host-ssh-config` 行的 `hosts` 允许列表可以缩小这个列表。
- **进度条只反映阶段** —— 阶段内部的工作没有字节级进度，因此进度条在连接进入下一个阶段时前进。长时间下载期间进度条停在原处，日志则报告该阶段正在做什么。

-----

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
