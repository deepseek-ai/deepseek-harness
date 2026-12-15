---
description: "SDK profile：Agent 挂载 Web 应用随发行版交付的 agent preset，SDK 客户端由此运行 Standard、Chat、PTC、Minimal 或 Creator 组合，子配置项与 Web 应用相同。"
kind: "package-bundle"
---

# `@deepseek-ai/dsh-sdk-preset`

[English](README.md) | 中文

## 概述

当 SDK 客户端需要按 Web 应用的 agent preset 组合 Agent 时，请使用 `dsh --profile sdk-preset`。该 profile 把本 bundle 叠在 `dsh-base` 和 `dsh-sdk-app` 之上：关闭 preset 已声明的宿主配置项，启用 preset registry，并带上 Web bundle 交付的五个声明（`standard`、`chat`、`ptc`、`minimal`、`cordis`）。每个新 Session 挂载 registry 的默认 preset；启动 patch 没有另选时为 `standard`。配置实时重载与 Web 应用一样开启。`sdk` profile 保持不变，仍在宿主上组合它的 Agent。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

直接启动该 profile，或在 SDK 客户端中选择它：Python `HarnessConfig` 写 `profile="sdk-preset"`，TypeScript 客户端选项写 `profile: 'sdk-preset'`。传输、模型选择、凭据、权限模式和 Session 存储都沿用 [SDK 应用](../sdk-app/README.zh.md)。

```sh
export DSH_HOME=/absolute/path/to/example-dsh-home
dsh --profile sdk-preset
```

启动 patch 重写 registry 配置项的 `config`，即可选择本进程新建 Session 挂载的 preset：

```yaml
- id: agent-preset-registry
  config:
    default: ptc
```

新建的 Session 会记录自己的 preset。恢复 Session 时挂载其日志记录的 preset，与当前默认值无关；没有记录的 Session（例如由 `sdk` profile 写出的）挂载默认 preset，并在下一个回合记录下来。Subagent 加入父 Agent 的 preset。默认值或已记录的 preset 没有任何配置项声明时，请求失败；服务端不会改用宿主配置项组合这个 Agent。

本 profile 开启配置实时重载，这一点与 Web 应用相同、与 `sdk` profile 不同。`plugin_manager` 的改动，或对本 profile `cordis.patch.yml` 的修改，会应用到正在运行的进程：模型启用的 bundle 从同一回合的下一步起提供它的工具；修改后的 preset 声明用于之后新建的 Session，正在运行的 Session 保留它开始时的组合。

打 patch 时配置项分为两类：

| 目标 | 配置项 | patch 如何生效 |
|---|---|---|
| 宿主服务 | 模型适配器、MCP client、沙箱策略、持久化、`llm-retry`、`action-cards`、`subagent-model-selection-settings`、registry 配置项 | 按 id，与 `sdk` profile 相同 |
| Agent 配置项 | preset 的子配置项，例如 `persona`、`tool-web`、`tool-subagent`、`compaction-basic` | 重写声明配置项 `preset-<id>` 的 `config` |

patch 会整体替换所指配置项的 `config`，因此针对 `preset-standard` 的 patch 要写全 `id`、`order` 和完整的 `plugins` 列表。用 `dsh --profile sdk-preset --dump-default-config` 读出随发行版交付的列表，修改子配置项后整段写回。与子配置项同 id 的宿主配置项（例如 `tool-web`）在本 profile 中保持关闭，对它打 patch 不会影响 Agent。`system-prompt.personaSuffix` 同样到不了 Agent，因为 preset 的 `persona` 子配置项会取代宿主 persona；请改为设置该子配置项的 `suffix`。

宿主配置项注册的工具对每个 preset 的 Agent 都可见；启动 patch 插入的 MCP client 就是这样的配置项。宿主配置项 `subagent-model-selection-settings` 保存 preset 的 `subagent` 工具可以选择的子 Agent 模型路由。它与 Web 应用一样挂载，默认不授权任何路由、不指定默认路由，可用启动 patch 配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 关闭每一个被 preset 声明为子配置项的宿主配置项：其中 22 个是 Web bundle 同样关闭的 `dsh-base` 配置项，另外 6 个由 `dsh-sdk-app` 插入宿主平面（`time-context`、`tool-schedule`、`tool-ask-user`、`present`、`tool-document`、`tool-cordis`）。同时在两个平面启用的配置项会为进程注册一次，又为每个 Session 注册一次。这些配置项注册进去的服务仍留在宿主平面。

同一个文件还让其余的宿主配置项尽量与 Web 组合一致，只要该配置项不需要浏览器就能运行：它恢复 `dsh-base` 为 `hmr` 设置、又被 `dsh-sdk-app` 改成 `true` 的条件，并插入 Web bundle 挂载的 `subagent-model-selection-settings` 配置项。仍然不同的每个宿主配置项都在 [`parity-exceptions.ts`](../../../apps/cli/tests/profiles/sdk/parity-exceptions.ts) 中登记了原因。

bundle 只能列出自己包内的 patch 文件，所以 `presets/` 下的文件是拷贝。`pnpm run gen-sdk-preset-patches` 把 `dsh-web-app` 列出的每个声明写到这里，文件首行注明来源，并设置本 bundle 的 `dsh.bundle.patch`。请修改 Web bundle 中的文件后重新生成。

五项检查保证本 profile 与 Web 组合一致。`verify-sdk-preset-patches` 拒绝过期的拷贝、多余的文件和过期的 patch 列表。`verify-cordis-config` 拒绝在宿主平面同时启用的 preset 子配置项。[preset 比较](../../../apps/cli/tests/profiles/sdk/preset-parity.expected.e2e.ts)通过 SDK 客户端启动本 profile，把每个 preset 的首个模型请求与同一 preset 的 Desktop Agent 比较；构建后运行 `CI=true pnpm run test:expected apps/cli/tests/profiles/sdk/`。[配置项比较](../../../apps/cli/tests/profiles/sdk/preset-config-parity.expected.e2e.ts)用 `--dump-config` 读取两套组合：preset 声明必须相同，宿主配置项有差异而没有登记原因时失败；Desktop 的浏览器 UI 插件配置项不参与比较。[实时重载用例](../../../apps/cli/tests/profiles/sdk/preset-live-reload.expected.e2e.ts)在回合中途启用 bundle，在连接中途修改 preset。录制会话 [`preset-session-resume`](../../../snapshots/sdk/preset-session-resume/snapshot.yml) 通过本 profile 回放新建 Session、一次 `bash` 调用和在新进程中的恢复，并钉住 standard preset 的系统提示词和工具 schema。[SDK 服务端](../../sdk/server/README.zh.md)在创建或恢复 Session 时挂载 preset。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 关闭的宿主配置项、实时重载、子 Agent 路由设置、registry 默认值和 profile 名称 |
| [`presets/`](presets/) | Web bundle preset 声明的生成拷贝 |
| [`src/index.ts`](src/index.ts) | Bundle 包入口 |
| [`tests/sdk-preset.spec.ts`](tests/sdk-preset.spec.ts) | 自身 patch 的内容，以及 preset 配置项的依赖列表 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [SDK 应用 bundle](../sdk-app/README.zh.md)——本 bundle 之下的 JSON-RPC 应用层，以及在宿主上组合单个 Agent 的 `sdk` profile。
- [Web 应用 bundle](../web-app/README.zh.md)——preset 声明的归属方。
- [Agent preset registry](../../preset/agent-preset-registry/README.zh.md)——preset 选择、修订版本和 Session 记录。
- [宿主平面归属说明](../../../.agents/notes/implemented/architecture/2026-08-10-host-plane-ownership-after-presets.zh.md)——哪些配置项留在宿主平面。

-----

<a id="model-experience"></a>
## 模型体验

### 按 preset 组合的 SDK Agent

#### 模型看到的内容

与所选 preset 的 Desktop Agent 相同的系统提示词段落、工具名和 schema、运行时上下文、skill 目录和注入消息，顺序也相同，但有两点差异。只有图形化宿主才会添加的 Web GUI 与 Harness checkout 上下文（`app:web-surface`、`harness:source`）不出现。primary runtime 沿用 SDK 应用的规则：只有 `DSH_PRIMARY_RUNTIME` 指定了运行时，`workspace-dependencies` 才加载、Office skill 才使用它的 Python，而 Desktop 总是选用自带的运行时。比较测试在两侧都不带 primary runtime 的条件下运行。`plugin_manager` 的改动返回 `applied`，它增加或移除的工具从下一步起变化。启动 patch 对它的影响与其他 profile patch 相同。`chat` 预设在运行时上下文中省略[工作目录这一行](../../context/working-directory-context/README.zh.md#use-this-package)，`minimal` 预设保留这一行。

#### Token 影响

取决于所选 preset：`standard` 和 `cordis` 发送完整的工具列表，`ptc` 发送 `run_code` 和生成的工具 SDK 段落，`chat` 和 `minimal` 发送完整 persona 和各自的少量工具。即便 Host 增加了其他工具，[聊天预设](../web-app/README.zh.md#use-this-package)也将 SDK Agent 可调用的工具限制为相同的网页工具。

#### KV Cache 影响

在 preset、provider、模型和 patch 栈固定时保持稳定。Session 在多次恢复之间保留已记录的 preset，因此修改默认值只影响之后新建的 Session。实时重载应用的插件改动会改变正在运行的 Session 的工具列表，缓存复用从那次请求起中断；修改 preset 声明只改变之后新建的 Session 的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **会重启 agent loop 的重载会终止连接上已有的 Session**——实时重载会重启配置发生变化的插件，以及所有依赖它的插件。其中包含 agent loop 时（例如修改 `system-prompt.includeHarnessIdentity` 之后），进行中的回合以 aborted 结束，之后对这些 Session 的请求以 [`session agent was disposed outside the server`](../../sdk/server/README.zh.md) 失败。之后新建的 Session 可以正常使用，原有的 Session 在运行时重启后才能恢复。用启动 patch 把 `hmr` 配置项设为 `disabled: true`，可以像 `sdk` profile 那样让配置在进程存续期间保持不变。
- **每个进程一个默认值**——SDK 协议不携带 preset 选择；一个进程创建的每个 Session 都挂载 registry 默认值。
- **不能按 id 给子配置项打 patch**——启动 patch 要重写其 preset 声明的整个 `config`。
- **只包含随发行版交付的声明**——Web profile 通过自身 patch 或已安装 bundle 添加的 preset 不属于本 profile；请用启动 patch 添加。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
