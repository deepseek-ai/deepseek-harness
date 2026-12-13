# 自动电脑操作 MCP

[English](computer-use-mcp.md) | 中文

Claude Code、Cursor、VS Code 等应用可以借助 DeepSeek Harness（DSH）内置的自动电脑操作 MCP 服务器（`@deepseek-ai/dsh-cua-mcp`）获得桌面操作能力。客户端通过 `stdio` 与服务器通信，模型发起工具调用后，由 DSH 在本机执行操作并返回结果。

如果你直接在 DSH 中使用自动电脑操作，请参阅[自动电脑操作](./computer-use.zh.md)。下方第三方客户端配置仅作为互操作示例，不代表 DeepSeek 的背书或支持。

## 目录

- [安装 `dsh` 命令](#install-the-dsh-command)
- [授予系统权限](#grant-system-permissions)
- [接入 MCP 客户端](#connect-your-mcp-client)
- [可用工具](#available-tools)
- [环境变量](#environment-variables)
- [进一步了解](#further-exploration)

<a id="install-the-dsh-command"></a>
## 安装 `dsh` 命令

1. 安装 DSH 桌面端（或通过 npm 安装 `dsh` 命令行工具）。
2. 如果使用桌面端，打开应用并在 macOS 的 **DeepSeek Harness** 菜单或 Windows 的**应用**菜单中选择**管理 dsh 命令…**。点击**安装**，如需管理员认证，请按提示完成。

   ![macOS 的“DeepSeek Harness”菜单和 Windows 的“应用”菜单中的“管理 dsh 命令”](computer-use-install-dsh.zh.png)

3. 打开新的终端窗口，检查安装结果：
   - **macOS**：运行 `which dsh`，记下输出的绝对路径（通常为 `/usr/local/bin/dsh`）。
   - **Windows**：运行 `dsh --version`，确认能看到版本号。

<a id="grant-system-permissions"></a>
## 授予系统权限

在 macOS 上，请参考[开启自动电脑操作](./computer-use.zh.md#enable-computer-use)中的说明完成辅助功能和屏幕录制授权；若此前已在 DSH 中授权，无需重复操作。

如果只通过 npm 安装了 `dsh` 命令行工具，请先在终端运行 `dsh web`，在打开的页面中按上述说明完成授权，之后可以关闭它。`dsh web` 与 MCP 服务器使用同一个辅助程序，授权一次即可。

<a id="connect-your-mcp-client"></a>
## 接入 MCP 客户端

`DSH_CUA_CONSENT` 默认为 `elicit`。模型请求访问应用时，客户端会询问你是否允许。无人值守运行（如 `claude -p`）时，仅在希望自动批准本次连接中的**所有应用访问请求**时，才将 `DSH_CUA_CONSENT` 设为 `allow`。

### Claude Code

**macOS**：将 `/absolute/path/to/dsh` 替换为上文 `which dsh` 输出的路径，然后运行以下命令：

```sh
claude mcp add-json dsh_cua '{"type":"stdio","command":"/absolute/path/to/dsh","args":["--profile","cua-mcp"],"env":{"DSH_CUA_CONSENT":"elicit"},"timeout":600000,"alwaysLoad":true}'
```

**Windows**：在命令提示符（`cmd.exe`）中运行以下命令：

```bat
claude mcp add-json dsh_cua "{\"type\":\"stdio\",\"command\":\"cmd\",\"args\":[\"/c\",\"dsh\",\"--profile\",\"cua-mcp\"],\"env\":{\"DSH_CUA_CONSENT\":\"elicit\"},\"timeout\":600000,\"alwaysLoad\":true}"
```

默认情况下，配置仅对你本人在当前项目中生效。如需在所有项目中使用，请在 `add-json` 后加上 `--scope user`。运行 `claude mcp list`，确认 `dsh_cua` 已连接。

### 其他 MCP 客户端

对于 Cursor 等使用 `mcpServers` 的客户端，请将示例中的 `dsh_cua` 条目添加到现有配置中。如果使用 [VS Code 的 `.vscode/mcp.json`](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)，请使用 `servers` 作为顶层键。

::: code-group

```json [macOS]
{
  "mcpServers": {
    "dsh_cua": {
      "type": "stdio",
      "command": "/absolute/path/to/dsh",
      "args": ["--profile", "cua-mcp"],
      "env": { "DSH_CUA_CONSENT": "elicit" }
    }
  }
}
```

```json [Windows]
{
  "mcpServers": {
    "dsh_cua": {
      "type": "stdio",
      "command": "cmd",
      "args": ["/c", "dsh", "--profile", "cua-mcp"],
      "env": { "DSH_CUA_CONSENT": "elicit" }
    }
  }
}
```

:::

在 macOS 上请将 `/absolute/path/to/dsh` 替换为上文 `which dsh` 输出的路径。

<a id="available-tools"></a>
## 可用工具

| 工具 | 说明 |
| --- | --- |
| `cua_get_api_reference` | 返回 `cua` API 参考文档。服务器会提示模型在每次对话开始时调用此工具。 |
| `cua_run_code` | 执行 TypeScript 程序，返回程序输出的文本和截图。同一连接中的多次调用会保留变量和对象句柄。 |
| `cua_reset` | 清空当前连接的变量、导入的模块、应用对象和窗口对象。已授予的应用权限仍然有效。 |

只有 `cua_run_code` 需要传入参数：

| 参数 | 是否必填 | 说明 |
| --- | --- | --- |
| `code` | 是 | 调用 `cua` API 操作应用的 TypeScript 程序。 |
| `description` | 是 | 用一句话说明程序的用途。 |
| `timeoutMs` | 否 | 超时时间，单位为毫秒。默认为 `120000`，最大为 `600000`。 |

<a id="environment-variables"></a>
## 环境变量

以下环境变量均为可选项，可在 MCP 客户端的服务器配置中通过 `env` 设置：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DSH_HOME` | macOS 为 `~/.dsh`，Windows 为 `%USERPROFILE%\.dsh` | DSH 的数据目录，存放配置、会话日志和截图。 |
| `DSH_CUA_CONSENT` | `elicit` | 设为 `elicit` 时，客户端会询问用户是否允许访问应用。设为 `allow` 时，DSH 自动批准本次连接中的所有应用和鼠标键盘访问请求。 |
| `DSH_CUA_WORKSPACE` | `$DSH_HOME/cua-mcp/workspace` | 程序的工作目录，必须指定绝对路径。 |
| `DSH_PERMISSION_MODE` | `workspace-write` | 控制程序的文件访问范围：`workspace-write` 只允许写入工作目录，`read-only` 禁止写入文件，`danger-full-access` 不限制文件访问。 |

<a id="further-exploration"></a>
## 进一步了解

- [自动电脑操作](./computer-use.zh.md)：在 DSH 中开启与使用自动电脑操作，以及 macOS 权限和源码构建说明。
- [自动电脑操作子系统](../../subsystems/computer-use.zh.md)：后端注册、事件与共享能力说明。
- [自动电脑操作 MCP 服务器](../../../packages/computer-use/cua-mcp/README.zh.md)：Codex 配置、Python 运行时用法与服务器细节。
