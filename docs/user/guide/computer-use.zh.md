# 自动电脑操作

[English](computer-use.md) | 中文

自动电脑操作让智能体能够按照你的指令，在 macOS 和 Windows 的桌面应用中完成任务。模型会根据应用窗口中显示的内容，判断在哪里点击、输入什么文字或何时滚动页面；DeepSeek Harness（DSH）在你的电脑上执行这些操作，并将结果返回给模型，以便它决定下一步。

如果想把这项能力通过 MCP 接入 Claude Code、Cursor 或 VS Code 等其他应用，请参阅[自动电脑操作 MCP](./computer-use-mcp.zh.md)。

## 目录

- [开启或关闭自动电脑操作](#enable-computer-use)
- [让智能体执行任务](#give-the-agent-a-task)
- [使用建议与偏好设置](#usage-tips-and-preferences)
- [从源码构建：权限与安全设置](#building-from-source-permissions-and-security)
- [使用限制](#limitations)
- [进一步了解](#further-exploration)

<a id="enable-computer-use"></a>
## 开启或关闭自动电脑操作

自动电脑操作默认开启。你可以在侧栏打开**插件**，在**内置插件配置**下开启或关闭**自动电脑操作**。

![在内置插件配置中开启或关闭自动电脑操作](computer-use-enable.zh.png)

在 **macOS** 上，打开**自动电脑操作**插件详情页，在**系统权限**下依次授予两项权限：

1. 点击**辅助功能**旁的**申请权限**。
2. 在系统设置中，找到提示中显示的辅助程序（正式构建为 `DSH Computer Use.app`，开发构建为 `DSH Computer Use Dev.app`），打开对应的开关。如果列表中没有该程序，请先将它拖入列表。
3. 重复以上步骤，授予**屏幕录制**权限。返回插件详情页，确认两项权限均显示**已允许**。

![申请两项权限，在系统设置中允许 DSH Computer Use 访问，然后返回插件详情页确认授权状态](computer-use-mac-permissions.zh.png)

在 **Windows** 上无需额外授予系统权限，使用期间保持桌面处于解锁状态即可。

<a id="give-the-agent-a-task"></a>
## 让智能体执行任务

在对话中直接告诉智能体你想完成的任务（如果任务需要截图，请先配置支持图像输入的模型）。当 DSH 请求访问应用时，核对应用名称，点击**允许**即可继续。**智能体只能操作你已授权的应用。**

![DSH 请求访问“日历”，你可以选择是否记住本次授权](computer-use-app-approval.zh.png)

点击**允许**仅对当前会话（含子智能体）生效。勾选**记住对此应用的选择**后，后续会话也会沿用此次选择；需要修改时，可随时在**自动电脑操作**插件详情页的**已保存的应用权限**中重置。

<a id="usage-tips-and-preferences"></a>
## 使用建议与偏好设置

授权前，请确认应用支持自动化操作，且其使用条款允许你以自动化方式执行该任务。

需要配合其他工具操作已授权的应用时，例如从应用里收集数据并整理成报告，建议使用**智能体模式**。传统模式和极简模式会提供 `cua_run_code` 工具以及持久保留的 `cua` 对象。

在**自动电脑操作**插件详情页的**偏好设置**中，可以按需调整三个开关：

- **显示实时预览**（桌面端默认开启）：在 DSH 中实时预览正在被操作的应用窗口。
- **显示操作动画**（默认开启）：在被操作的窗口上显示边框和虚拟指针。如果任务对时机要求精确、需要快速连续输入，或想减少性能开销，可以关闭此项。
- **允许请求使用系统鼠标和键盘**（默认开启）。智能体会尽量在后台点击和输入。如果应用需要直接控制鼠标或键盘，智能体会向你申请本次会话的授权。关闭此项即可禁止这类请求。

<a id="building-from-source-permissions-and-security"></a>
## 从源码构建：权限与安全设置

从源码运行 DSH 时，请先构建辅助程序再启动。在 macOS 和 Windows 上，`pnpm run build` 包含这一步。只需重建辅助程序时，在仓库根目录运行 `pnpm run build:native-cua`，然后重启 DSH。DSH 桌面端已自带签名的辅助程序，无需这些步骤。

### macOS

开发构建默认给 `DSH Computer Use Dev.app` 添加临时签名（ad hoc），无需开发者证书即可使用。请按[上文的步骤](#enable-computer-use)为 **DSH Computer Use Dev** 授权。

如果重新编译后辅助程序的代码哈希发生变化，macOS 可能会要求重新授权。若权限开关已打开但仍无法访问，请从相应的权限列表中移除 `DSH Computer Use Dev.app`，再回到插件详情页，按提示添加重新编译的辅助程序并开启权限。

如果经常切换 Git 分支或重新编译，可以复用同一个签名身份，减少重复授权。在编程助手中打开 DSH 源码仓库，输入以下提示词：

> 请使用 `dsh-cua-macos-signing` 技能，为自动电脑操作辅助程序创建或复用本地签名身份。请用它重新构建开发版辅助程序，并告诉我今后构建时如何复用这个身份。

首次使用仍需手动授予两项权限。该技能会将钥匙串及其密码保存在 `~/.cua-macos-keys/` 下，以当前用户身份运行的其他进程也能使用该签名身份。如果重启后钥匙串被锁定，请让编程助手使用同一技能将其解锁。

### Windows

如果智能应用控制（Smart App Control）阻止本地编译的辅助程序运行，可以选择以下三种方式之一：

1. **为辅助程序签名。** 请使用[受信任的机构](https://learn.microsoft.com/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control)颁发的有效代码签名证书。自签名证书不符合要求。
2. **关闭智能应用控制并重启 DSH。** 打开 [Windows 安全中心](https://support.microsoft.com/en-us/windows/security/windows-security/app-browser-control-in-the-windows-security-app)，进入**应用和浏览器控制 → 智能应用控制设置**，选择**关闭**。此操作会对设备上的所有应用关闭这项保护。
3. **复用桌面端中已签名的辅助程序。** 此方法适用于所有模式，无需关闭智能应用控制。

#### 使用桌面端的辅助程序

1. 安装 Windows x64 版 DSH 桌面端，在安装目录的 `resources\app.asar.unpacked` 下找到 `dsh-cua-windows.exe`。请将它保留在原目录中，以便加载配套的运行时文件。
2. 打开 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（DSH 主目录默认为 `~/.dsh`）。请将 `<profile>` 替换为开启自动电脑操作的配置名称，例如 `desktop` 或 `web`。
3. 将 `helperPath` 设为辅助程序的绝对路径。如果已有 `cua-windows` 条目，只需在其 `config` 中添加 `helperPath`，保留其他设置。否则，请添加以下条目，并将示例路径替换为实际路径：

   ```yaml
   - id: cua-windows
     config:
       helperPath: 'C:\DSH\resources\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-cua-windows\native\bin\win-x64\dsh-cua-windows.exe'
   ```

4. 重启 DSH。此时会使用 `helperPath` 指定的辅助程序，而非本地构建的版本。

<a id="limitations"></a>
## 使用限制

- 自动电脑操作支持 macOS 14 及以上版本和 Windows 11 x64。Windows npm 安装包自带 x64 辅助程序。在 Windows ARM64 上使用该包时，请将 `helperPath` 指向 ARM64 构建产物（参见 [Windows 后端说明](../../../packages/computer-use/cua-windows/README.zh.md#setup)）。不支持 WSL。
- macOS 和 Windows 上的部分系统应用不支持自动电脑操作。在 Windows 上，以管理员等更高权限运行的应用无法在普通用户会话中操作。
- macOS 或 Windows 锁屏，或 Windows 弹出用户账户控制（UAC）提示时，智能体操作会被阻止。请先解锁电脑或处理提示，再继续执行任务。

<a id="further-exploration"></a>
## 进一步了解

- [自动电脑操作 MCP](./computer-use-mcp.zh.md)：将 Claude Code、Cursor 或 VS Code 接入 DSH 的自动电脑操作 MCP 服务器。
- [自动电脑操作子系统](../../subsystems/computer-use.zh.md)：后端注册、事件与共享能力说明。
- [CUA 核心包](../../../packages/computer-use/cua/README.zh.md)：对象 API、权限控制与 `cua_run_code` 说明。
- [macOS 后端](../../../packages/computer-use/cua-macos/README.zh.md)与 [Windows 后端](../../../packages/computer-use/cua-windows/README.zh.md)：平台配置项、辅助程序构建与交互规则。
