---
kind: upgrade-guide
description: "“DeepSeek 会话导入”可选 bundle 已移除；Web 组合自行挂载它的行，导入入口从“新建会话”旁的按钮改到“设置 → 通用设置”。"
---

# “DeepSeek 会话导入” bundle 已移除

[English](guide.md) | 中文

## 变更

在 0.2.3-alpha.4 中，在插件管理页开启“DeepSeek 会话导入”会把 `@deepseek-ai/dsh-deepseek-chat-import` 追加到 `$DSH_HOME/profiles/<name>/package.json` 的 `dsh.profile.bundles`。该 bundle 插入 `deepseek-chat-import` 行，在“新建会话”旁加一个上传按钮；没有开启它的 profile 不提供导入。

下一版本移除该包的 bundle 角色。`@deepseek-ai/dsh-web-app` 在每个 Web 和桌面端 profile 中以相同的 id 挂载这一行，因此默认提供导入。入口是“设置 → 通用设置”的“数据管理”分组中的“导入 DeepSeek 会话”一行；“新建会话”旁的按钮已移除。该包不再导出 `./cordis.patch.yml`，插件管理页也不再列出它。

加载 profile 时会从其 `dsh.profile.bundles` 中删除 `@deepseek-ai/dsh-deepseek-chat-import` 并重写 `package.json`；其他 manifest 字段保持不变。已导入的会话、包名、行 id、上传路由和该行原有的 `config` 字段都不变，因此 `cordis.patch.yml` 或 `--patch` overlay 中针对 `deepseek-chat-import` 的 `config` 覆盖继续生效。

导入把压缩包暂存到 Host 上的一个文件，不再保存在内存中；默认可接收的压缩包从 512 MiB 提高到 5 GiB。这一行新增 `stagingDirectory` 字段，`@deepseek-ai/dsh-web-app` 把它设为 `$DSH_HOME/cache/deepseek-chat-import`；该目录需要容纳一份压缩包。补丁或 overlay 给这一行设置 `config` 时会替换整份配置，因此已有的覆盖在重新写出 `stagingDirectory` 之前，会把压缩包暂存到系统临时目录下的 `dsh-deepseek-chat-import`。在该包导出的类型中，`DeepseekChatImportRequest.archive`（字节）改为 `archiveFd`（文件描述符），`UploadRouteHandler.import` 接收这个描述符。

## 迁移

1. 用每个受影响的 profile 启动一次 `dsh`，自动移除已退役的 bundle 选项。由其他工具写入的 profile 目录需要自行从 `dsh.profile.bundles` 删除该条目。
2. 如需继续关闭导入，向 profile 的 `cordis.patch.yml` 加入 `- {id: deepseek-chat-import, disabled: true}`。
3. 不包含 `@deepseek-ai/dsh-web-app` 且依赖该 bundle 的组合需要自行插入这一行：`- insert: [{id: deepseek-chat-import, name: '@deepseek-ai/dsh-deepseek-chat-import'}]`。读取 `@deepseek-ai/dsh-deepseek-chat-import/cordis.patch.yml` 的组合需要停止读取它。
4. 如需把暂存的压缩包留在 `$DSH_HOME` 下，在已有的 `deepseek-chat-import` `config` 覆盖中加入 `stagingDirectory: !!js dshHomePath('cache', 'deepseek-chat-import')`。
5. 确认：`dsh.profile.bundles` 不再列出该包，插件管理页不再显示异常的“DeepSeek 会话导入”条目，且 owner 能在“设置 → 通用设置”中看到“导入 DeepSeek 会话”一行。
