---
kind: upgrade-guide
description: "@deepseek-ai/dsh-working-directory 不再向模型请求加入 Current working directory 一行，也不再在每次请求之前检查目录；改由新的 @deepseek-ai/dsh-working-directory-context 插件完成。"
---

# `Current working directory` 移到 `@deepseek-ai/dsh-working-directory-context`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-working-directory` 过去会注册必需的运行时上下文行 `Current working directory: "<path>".`，并在每次组装提示词之前验证 Session 的目录，目录消失时恢复到原始项目。现在它只记录目录、把目录折叠进 Session 投影，并在目录变更时排入通知；它的 `inject` 不再包含 `systemPrompt`。这一行和每次请求之前的检查由新的 [`@deepseek-ai/dsh-working-directory-context`](../../../../packages/context/working-directory-context/README.zh.md) 插件负责，`dsh-base` 和 `dsh-sdk-minimal` 两个 bundle 会加载它。

如果你的 `cordis.yml`、profile、patch 或 SDK 宿主在不使用这两个 bundle 的情况下加载了 `@deepseek-ai/dsh-working-directory`，就会受到影响：该组合发出的模型请求不再带有工作目录这一行，组装请求之前也不会验证目录；目录消失后，只有在工具或其他插件下一次调用 `ensure` 时才会恢复到原始项目。基于 `dsh-base` 或 `dsh-sdk-minimal` 的组合无需修改。

## 迁移

1. 在工作目录那一行之后加入该插件：

   ```yaml
   - name: '@deepseek-ai/dsh-working-directory'
   - name: '@deepseek-ai/dsh-working-directory-context'
   ```

   在代码中组合插件的 SDK 宿主，以同样的方式在 `@deepseek-ai/dsh-working-directory` 和 `@deepseek-ai/dsh-system-prompt` 之后加载 `@deepseek-ai/dsh-working-directory-context`。
2. 在你的组合解析插件的位置安装该包，例如 `npm install @deepseek-ai/dsh-working-directory-context`。
3. 启动一个 Session 并发送一条消息，确认请求的运行时上下文中包含 `Current working directory:`，后接该 Session 的目录。
