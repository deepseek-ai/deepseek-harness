---
kind: upgrade-guide
description: "Cordis 关联服务键名现在使用 `:` 而非 `.`（`remote:<namespace>`、`connection:authentication`、`uiSession:sessionStatus`）；属性访问写法保持 `.` 不变；运行时仍接受旧 `.` 键名且不输出告警，该兼容将在后续破坏性发布中移除。"
---

# Cordis 关联服务键名改用 `:` 替代 `.`

[English](guide.md) | 中文

## 变更

Cordis 现在使用 `:` 而非 `.` 解析关联子服务，与上游 [cordiverse/cordis#383](https://github.com/cordiverse/cordis/pull/383) 的改动一致（不含 `std` 命名空间）。三组内置关联服务的键名发生变更，而 `ctx` 上的 JavaScript 属性访问保持 `.` 不变：

| 旧服务键名 | 新服务键名 | 不变的属性访问写法 |
|---|---|---|
| `remote.<namespace>` | `remote:<namespace>` | `ctx.remote.<namespace>` |
| `connection.authentication` | `connection:authentication` | `ctx.connection.authentication` |
| `uiSession.sessionStatus`（及 `uiSession.<name>`） | `uiSession:sessionStatus`（及 `uiSession:<name>`） | `ctx.uiSession.sessionStatus` |

影响范围：在 `inject`、`ctx.inject()`、`ctx.get()`、`ctx.set()`、`ctx.provide()`、`ctx.isolate()`、`ctx.intercept()` 或 Loader `isolate` / `intercept` 配置键中引用关联服务键名的下游插件、扩展、测试与 `cordis.yml` / 补丁项，以及使用 `Service.tracker.associate` 定义自定义关联服务的插件。

当前版本中，内嵌的 `@deepseek-ai/cordis` 与 `@deepseek-ai/cordis-plugin-loader` 在上述服务键名位置提供不输出告警的 `.` → `:` 规范化兼容（补丁 P19），使用旧 `.` 键名的下游插件仍可正常运行。该兼容层为过渡方案，将在后续破坏性发布窗口中移除，建议尽快迁移到 `:`。

`pnpm run verify-cordis-service-keys` 要求 DSH 第一方源码与其随附的 Cordis YAML 配置中的服务键名由一个或多个以 `:` 连接的 JavaScript 标识符组成，不允许出现其他字符。运行时并不校验这条语法：它只把 `.` 规范化为 `:`，因此 `foo-bar`、`foo/bar` 这类既有服务键名仍然可用，无需改名。

## 迁移

1. 将插件 `inject` 声明、`ctx.inject()`、`ctx.get()`、`ctx.set()`、`ctx.provide()`、`ctx.isolate()` 与 `ctx.intercept()` 中的关联服务键名从 `.` 改为 `:`，保留 `ctx.<parent>.<child>` 属性访问不变：
   ```diff
   - export const inject = ['remote', 'remote.goals']
   + export const inject = ['remote', 'remote:goals']
   ```
2. 在 Host 认证插件和自定义提供方中将 `connection.authentication` 改为 `connection:authentication`，在 Client 插件和测试中将 `uiSession.sessionStatus`（以及自定义的 `uiSession.<name>`）改为 `uiSession:sessionStatus`。
3. 在 `cordis.yml` 与 bundle 补丁文件中，将 `isolate` 或 `intercept` 下的关联服务键名从 `.` 改为 `:`。
4. 如果插件通过 `Service.tracker.associate` 在可追踪父服务下注册了自定义关联子服务，改为以 `<associate>:<prop>` 而非 `<associate>.<prop>` 注册和注入该子服务。
5. 检索插件源码与配置文件中 `ctx.` 属性访问之外的 `'remote.`、`"remote.`、`connection.authentication` 和 `uiSession.sessionStatus`，确认已全部替换，再在更新后的运行时中加载并验证插件。
