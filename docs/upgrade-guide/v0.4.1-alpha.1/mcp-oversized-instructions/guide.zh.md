---
kind: upgrade-guide
description: "超过 maxInstructionBytes 的 MCP 服务器指令改为截断，不再使连接失败，并移除了 MCP_INSTRUCTIONS_TOO_LARGE 错误码。"
---

# 超过上限的 MCP 服务器指令改为截断

[English](guide.md) | 中文

## 变更

服务器指令连同 `### MCP server: <name>` 标题超过 `maxInstructionBytes`（默认 32,768）时，`@deepseek-ai/dsh-mcp-client` 不再使连接失败。服务器照常连接并注册工具，系统提示词保留能与结尾行 `[The remaining instructions from this server were cut off.]` 一同放入上限的最长完整字符前缀。上限放不下任何一个指令字符时，不发布该服务器的指令。此前连接会以 code 为 `MCP_INSTRUCTIONS_TOO_LARGE` 的 `McpLocalError` 失败；该 code 已从 `McpLocalErrorCode` 中移除。处理该 code 的代码，以及依靠这一失败让此类服务器保持断开的配置会受影响。

## 迁移

1. 在使用 `McpLocalError` 或 `McpLocalErrorCode` 的代码中，删除匹配 `MCP_INSTRUCTIONS_TOO_LARGE` 的分支和校验。
2. 如需让指令超限的服务器保持断开，请关闭其条目：在它的 Loader 行上设置 `disabled: true`，或在 `@deepseek-ai/dsh-mcp-manager` 的 `servers` 字典中将其条目设为 `enabled: false`。`maxInstructionBytes` 不再使它保持断开。
3. 对使用方运行类型检查，然后连接一个指令超过上限的服务器。确认它进入 `connected` 状态，且日志中有警告 `server instructions (<bytes> bytes) exceed maxInstructionBytes (<limit>)`。
