---
kind: upgrade-guide
description: "`@deepseek-ai/dsh-session` 不再是插件：组合改为挂载 `@deepseek-ai/dsh-session-store`，该包还导出 `Session` 与 `SessionStore` 类以及随之迁移的其他名称。"
---

# 挂载 `@deepseek-ai/dsh-session-store` 以提供 `ctx.sessions`

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-session` 过去既是提供 `ctx.sessions` 的插件，也是其他包导入的库。现在它分为两个包：

- `@deepseek-ai/dsh-session` 是一个库，有根入口与 `/types` 两个入口。它保留下表未迁移的所有导出，并将 `Session` 与 `SessionStore` 声明为接口。它没有默认导出，也没有 `apply` 函数。
- `@deepseek-ai/dsh-session-store` 是提供 `ctx.sessions` 的插件。它默认导出 `SessionStore` 服务类，并导出 `Session` 类以及下表迁移到该包的其他名称。

指定 `@deepseek-ai/dsh-session` 的组合行无法启动：loader 记录 `invalid plugin, expect function or object with an "apply" method, received object`，注入 `sessions` 的插件也不会启动。DSH 自带的组合包在 id 为 `session` 的行中指定新包，因此只有当 profile 自己的 `cordis.yml`、patch 或 overlay 指定旧包时才需要修改。

类型检查会拒绝从 `@deepseek-ai/dsh-session` 导入已迁移的名称，也会拒绝把从该包导入的 `Session` 与 `SessionStore` 作为值使用。加载时，以值导入已迁移的名称会失败并报告 `does not provide an export named`；从已移除的 `/surface`、`/fork` 或 `/locale/*.json` 入口导入会失败并报告 `ERR_PACKAGE_PATH_NOT_EXPORTED`。

持久化的会话数据不变。

## 迁移

1. 在每个指定 `@deepseek-ai/dsh-session` 的 `cordis.yml`、patch 或 overlay 中，将该行改为指定新包，并保留该行的 id：

   ```yaml
   - id: session
     name: '@deepseek-ai/dsh-session-store'
   ```

2. 按下表迁移导入。从 `@deepseek-ai/dsh-session` 与 `@deepseek-ai/dsh-session/types` 进行的其他导入保持不变。

   | 旧导入 | 新导入 |
   |---|---|
   | 从 `@deepseek-ai/dsh-session` 导入的：默认导入；作为值使用的 `Session` 或 `SessionStore`；`SessionPreparation`、`SessionPreparationOptions`、`appendPluginRecord`、`pluginRecordOf`、`foldSurface`、`canonicalHeader`、`headerEquals`、`foldRequestHeader`、`validateSessionLog` | `@deepseek-ai/dsh-session-store` |
   | 从 `@deepseek-ai/dsh-session/surface` 导入的 `foldSurface` | `@deepseek-ai/dsh-session-store` |
   | 从 `@deepseek-ai/dsh-session/surface` 导入的 `SurfaceManager` | 无对应导出；改为读取类型为 `SessionSurface` 的 `session.surface` |
   | 从 `@deepseek-ai/dsh-session/surface` 导入的其他名称 | `@deepseek-ai/dsh-session/types` 或 `@deepseek-ai/dsh-session` |
   | 从 `@deepseek-ai/dsh-session/fork` 导入的 `buildForkSeed` | `@deepseek-ai/dsh-session` |
   | `@deepseek-ai/dsh-session/locale/*.json` | `@deepseek-ai/dsh-session-store/locale/*.json` |

3. 代码将这些类作为值使用时，从 `@deepseek-ai/dsh-session-store` 导入它们：`Session.create`、`Session.fromRestore`、`instanceof` 与 `ctx.plugin(SessionStore)`。类型标注继续使用 `@deepseek-ai/dsh-session` 中的接口，`ctx.sessions` 及其方法返回的就是这些接口。`Session.create` 与 `Session.fromRestore` 返回类，而该类具有私有成员，因此以接口为类型的值不能赋给以类为类型的参数。同时需要两个名称的文件以另一个本地名称导入其中之一。
4. 在代码导入 `@deepseek-ai/dsh-session-store` 或组合指定该包的每个 `package.json` 中，于声明 `@deepseek-ai/dsh-session` 的同一字段中声明 `@deepseek-ai/dsh-session-store`。
5. 运行类型检查并启动组合：两者都不报告缺失导出或 `invalid plugin` 错误，且注入 `sessions` 的插件能够启动。
