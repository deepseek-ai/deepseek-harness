# Agent Note：挂载 Web agent preset 的 SDK profile

Status: implemented
Archived: 2026-12-13

[English](2026-12-09-sdk-preset-profile.md) | 中文

## Problem

SDK 嵌入方希望自己的 Agent 与 Web 应用的表现一致，却没有随发行版交付的组合可选。`sdk` profile 在宿主平面组合单个 Agent；它通过一项带登记例外的比较跟随 `standard` preset，而 `ptc`、`chat`、`minimal` 和 `cordis` 没有对应的交付物。嵌入方用启动 patch 自行重建这些 preset，重建出的组合逐渐偏离声明：只切换根工具注册表的 PTC patch 会保留 `ptc` preset 不带的 workflow 工具和 `cordis_inspect`。SDK 服务端也不挂载 preset，所以即使 profile 带上了声明也无法复用。

## Decision

- 随发行版交付的 profile `sdk-preset` 叠放 `dsh-base`、`dsh-sdk-app` 和只含 patch 的 bundle `dsh-sdk-preset`。该 bundle 关闭每一个被 preset 声明为子配置项的宿主配置项，启用 `agent-preset-registry` 并把默认值设为 `standard`，再应用 `dsh-web-app` 的 preset 声明。
- 该 bundle 还让每个不需要浏览器就能运行的宿主配置项与 Desktop 运行的相同：恢复被 `dsh-sdk-app` 关闭的配置实时重载，并插入 `subagent-model-selection-settings` 配置项。其余的宿主差异都在 `apps/cli/tests/profiles/sdk/parity-exceptions.ts` 中带原因登记。
- 这些声明是生成的拷贝。`pnpm run gen-sdk-preset-patches` 按 Web bundle 的 patch 列表写出它们，`verify-sdk-preset-patches` 拒绝过期的拷贝。
- 组合提供 `agentPresets` 时，SDK 服务端在发布 Agent 之前挂载 preset：新建的 Session 用 registry 默认值，恢复的 Session 用已记录的 preset，日志没有记录时用默认值。缺少声明时请求被拒绝。
- 调用方在启动 patch 中重写 registry 配置项的 `config.default` 来选择 preset。SDK 协议不变。
- `sdk` 与 `sdk-minimal` profile 不变。

## Alternatives considered

**在 `sdk` profile 中挂载 preset。** 这样只保留一套 SDK 组合。但所有按 id 指向 Agent 配置项的现有 patch 都会不报错地失效，因为该配置项仍在配置树中、只是被关闭：47 个已录制的 SDK 场景中有 20 个带这类 patch，嵌入方为早先版本写的启动 patch 也是如此。

**由 `web` 和 SDK 模板共同列出一个共享 bundle。** 声明只有一份文件。但已保存的 profile 只有在 bundle 列表与某个已退役的元组完全相同时才会迁移，启用了可选 bundle 的 Web profile 会保留旧列表并丢掉全部 preset。

**用符号链接指向 Web bundle 的文件。** `npm pack` 和 `pnpm pack` 都会略过符号链接，发布出去的 bundle 将不含任何声明。

**每个 preset 一个平铺的 SDK profile。** preset 的隔离分组、自己的 skill 层和完整 persona 都是「已挂载的 preset」才有的性质。把它们渲染成宿主配置项需要再实现一遍挂载，结果在结构上也与 Web Agent 不同。

**像 `sdk` 那样保持实时重载关闭。** 这样一个 stdio 连接不会看到插件被替换。但 `plugin_manager` 的改动会报告需要重启，而 Web 应用会直接应用；修改后的 preset 在重启前到不了任何 Session。同一个 preset 在两个产品中的行为就不同了。

**在 SDK 协议中加 preset 参数。** 目前没有使用方需要按连接或按 Session 选择，启动 patch 已经能选择默认值。有使用方需要时再加。

## Consequences

发行版带两套 SDK 组合。`sdk` profile 保留它与 `standard` 之间已登记的差异；`sdk-preset` Agent 的首个模型请求与同一 preset 的 Desktop Agent 相比，差在 Web 宿主添加的图形化上下文和 primary runtime（SDK 应用按 `DSH_PRIMARY_RUNTIME` 决定）。实时重载开启，`plugin_manager` 的改动或对 profile patch 的修改会应用到正在运行的进程；会重启 agent loop 的重载会终止连接上已有的 Session，直到运行时重启。启动 patch 不能按 id 指向 preset 的子配置项：它要重写声明配置项的 `config`，而对同 id 宿主配置项打的 patch 只会改到一个保持关闭的配置项。在这里创建的 Session 会记录自己的 preset。`sdk` profile 没有 registry，恢复这样的 Session 时用自己的宿主配置项组合；headless 的一次性运行器则拒绝它。

## Testing

生成器的测试覆盖缺失、被改动和多余的拷贝，以及过期的 patch 列表。`verify-cordis-config` 检查两套挂载 preset 的组合中没有任何 preset 子配置项在宿主平面启用，其测试给出一个被拒绝的组合。SDK 服务端测试覆盖新建的 Session、默认值变更后的恢复、没有记录时的恢复和缺少声明的情况。`preset-parity.expected.e2e.ts` 通过 SDK 客户端启动 `sdk-preset`，把每个 preset 的首个模型请求与同一 preset 的 Desktop Agent 比较。`preset-config-parity.expected.e2e.ts` 比较两套组合的每一个插件配置项，宿主差异没有登记原因时失败。`preset-live-reload.expected.e2e.ts` 覆盖回合中途启用 bundle 和连接中途修改 preset。录制会话 `snapshots/sdk/preset-session-resume` 回放新建、一次工具调用和在新进程中的恢复；恢复出的进程组合出不同的工具时失败。
