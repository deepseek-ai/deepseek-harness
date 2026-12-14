---
kind: upgrade-guide
description: "实验性的 `@deepseek-ai/dsh-client-ui-rewind` bundle、`ctx.rewind` 服务与 `rewind` Remote 以及已发送消息下的撤回控件已移除。"
---

# `@deepseek-ai/dsh-client-ui-rewind` 已移除

[English](guide.md) | 中文

## 变更

在 0.3.0-alpha.1 中，`@deepseek-ai/dsh-client-ui-rewind` 作为可选的实验性 bundle 发布，通过 `dsh plugin --profile <name> add @deepseek-ai/dsh-client-ui-rewind` 安装。它的 `cordis.patch.yml` 插入 `{id: rewind, name: '@deepseek-ai/dsh-client-ui-rewind'}`，在 Host 侧提供 `ctx.rewind` 与 `rewind.rewind` Remote，并在 Web 端已发送消息下显示“撤回并从此处重来”按钮。

下一版本移除 `@deepseek-ai/dsh-client-ui-rewind` 及其全部入口（`.`、`./client`、`./remote`、`./typert`、`./types`、`./cordis.patch.yml` 与 `./locale/*.json`）、`ctx.rewind` 和 `rewind` Remote。仍在 `dsh.profile.bundles` 中启用 `@deepseek-ai/dsh-client-ui-rewind`，或在 `cordis.patch.yml`、`--patch` overlay 中插入指向 `@deepseek-ai/dsh-client-ui-rewind` 的 `id: rewind` 行的 profile，在升级后无法加载该 bundle 或配置行：已安装的 `0.3.0-alpha.1` registry 副本无法通过运行时的 peer 版本校验且不再发布新版本，开发态 `link:` 依赖则指向已删除的工作区目录。

已创建的 `origin: 'rewind'` 会话及其归档来源仍可正常读取，并继续作为普通会话列出（[持久化记录](../../../persistence-changes/2026-12-03-session-origin-rewind.zh.md)）。未安装或引用 `@deepseek-ai/dsh-client-ui-rewind` 的部署不受影响。

## 迁移

1. 对每个安装过该 bundle 的 profile，先停止使用该 profile 的非 HMR `dsh` 进程，再运行 `dsh plugin --profile <name> remove @deepseek-ai/dsh-client-ui-rewind`。由其他工具维护的 profile 目录需自行从 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles` 和 `dependencies` 中移除 `@deepseek-ai/dsh-client-ui-rewind` 并重新安装依赖。
2. 从 `$DSH_HOME/profiles/<name>/cordis.patch.yml`、`$DSH_HOME/cordis.patch.yml` 及所有 `--patch` overlay 中移除 `id: rewind` 或 `name: '@deepseek-ai/dsh-client-ui-rewind'` 条目，并从 `$DSH_HOME/profiles/<name>/compatibility.json` 中删除 `@deepseek-ai/dsh-client-ui-rewind@...` 项。
3. 从外部插件代码中移除对 `@deepseek-ai/dsh-client-ui-rewind`（及其子路径）的导入，以及对 `ctx.rewind` 和 `rewind` Remote 的调用。
4. 运行 `dsh --profile <name> --dump-config`，确认展开后的配置树中不再包含 `@deepseek-ai/dsh-client-ui-rewind` 或 `id: rewind` 行，插件管理页不再显示异常的 `@deepseek-ai/dsh-client-ui-rewind` 条目，且已有的 `origin: 'rewind'` 会话仍可从侧边栏正常打开。
