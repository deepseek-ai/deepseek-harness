---
kind: upgrade-guide
description: "自动电脑操作现在默认允许请求使用系统鼠标和键盘。"
---

# 默认允许请求使用系统鼠标和键盘

[English](guide.md) | 中文

## 变更

在 macOS 和 Windows 上，未设置 `blockSystemInput` 的 profile 过去会禁止请求系统输入，现在会向模型提供 `useSystemInput` 选项。已设置的值仍然有效。默认情况下，每次会话首次请求系统输入时都需要用户授权。原生提供方设置了 `requireSystemInputApproval: false` 时会跳过这次确认。

`cua-mcp` 没有权限设置页面。默认的 `elicit` 模式会把系统输入请求转交 MCP 客户端确认。设置了 `DSH_CUA_CONSENT=allow` 时，DSH 现在会自动批准应用访问和系统鼠标、键盘控制请求。

## 迁移

如需继续禁止请求，请按使用场景选择以下设置。补丁会替换该条目的整个 `config`，请保留已有字段，包括自定义的辅助程序路径和签名设置。

1. 在 Web 或桌面端的「自动电脑操作」插件详情页关闭「允许请求使用系统鼠标和键盘」。也可以在当前 profile 的 `cordis.patch.yml` 中添加或更新以下条目。如果文件中只有 `[]`，请用以下列表替换它。

   ```yaml
   - id: ui-cua
     config:
       blockSystemInput: true
   ```

2. 如果原生提供方覆盖了开关设置，请在当前 profile 的补丁或 `$DSH_HOME/cordis.patch.yml` 中为 `cua-macos` 或 `cua-windows` 条目设置 `blockSystemInput: true`。未加载 `ui-cua` 的 profile 也要直接配置原生提供方。
3. 如果使用 `cua-mcp`，请在 `$DSH_HOME/profiles/cua-mcp/cordis.patch.yml` 中添加或更新以下条目。Windows 上请将 id 换成 `cua-mcp-provider-windows`。请保留 `screenshotTarget`，以便在没有模型路由时仍能截图。

   ```yaml
   - id: cua-mcp-provider
     config:
       agentPreset: ptc
       screenshotTarget:
         longEdge: 2048
         maxBytes: 2097152
       blockSystemInput: true
   ```

4. 重启对应的 profile，调用 `cua.getCapabilities()`，确认 `systemInput` 为 `false`。
