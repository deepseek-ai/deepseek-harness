---
description: "为 Web 或 headless profile 添加实验性 Auto 模式：每次回复的工具调用以 Full access 运行之前，先由模型授权。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-experimental-auto-review

[English](README.md) | 中文

## 概述

为 Web 或 headless profile 添加 Auto 模式，按 Session 选择。每次模型回复中的工具调用运行之前，Auto 授权会请审查模型阅读 Agent 的对话并判断每个调用；获准的调用以 Full access 运行，一个调用被拒就会让整次回复停止。读取和工作区写入跳过审查。审查失败时会询问用户；无人可问时，这些调用会失败。这一层默认关闭。Auto 模式是实验功能：它可能放行不安全的操作，拒绝有用的工作，并额外消耗 token。

## 目录

- [使用本包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 安装到 profile

在本源码仓库中，通过现有 CLI 把本包安装到 Web profile：

```sh
pnpm dsh plugin --profile web add ./packages/experimental/auto-review
```

CLI 会在需要时初始化 profile，并把本包声明的 patch 追加在 base 和 Web 层之后。在输入框菜单或 `/permission` 选择器中选择带 `EXP` 标记的 `Auto`，并确认当前会话的风险对话框。显式的 `/permission auto` 命令会直接切换。常规设置和新会话默认值不提供 Auto。profile 的 `permission` 行必须配置 `workspace-write` 和 `danger-full-access` 预设，否则加载失败。

通过同一 CLI 移除这一层：

```sh
pnpm dsh plugin --profile web remove @deepseek-ai/dsh-experimental-auto-review
```

### 配置审查

`auto-review` 行接受以下字段；插件页面可以编辑它们，每个字段无需重启即在下一次审查时生效：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `model` | 省略 | `{ provider, model, reasoningEffort? }` 使用该路由审查；省略该字段或设为 `null` 时跟随每个 Session 的模型，并使用适配器默认的推理强度。路由不可用时审查失败，绝不会改用其他模型。 |
| `safeCalls` | `true` | 当一次回复的所有调用都安全时，跳过审查直接运行。 |
| `omitToolResults` | `false` | 每次审查请求不含工具结果，策略中也不再描述它们。此时一次审查读取的输入约为原来的一半；审查器看不到此前的调用返回了什么、如何结束，准确性略有下降。此字段关闭时，超出审查模型上下文窗口的审查请求会记录 `plugin:auto-review/context-fallback` 事件以清除截至该步已累积的工具结果并重试，但不更改此字段；后续步骤仍包含各自的新工具结果。 |

### 功能

Auto 授权在阅读 Agent 的完整对话（用户消息、Agent 的文本和此前的调用，以及未被 `omitToolResults` 省去的工具结果）之后，合并判断一次回复中的待审调用。模型判断的是危害，而不是 Agent 的工作方式：它评估每个调用的风险，并与用户授权的内容相比较。

风险衡量的是一个调用可能造成多大代价，再按出错的概率加权。调用造成的损失 Agent 几分钟内就能重建时为低风险；有东西丢失、Agent 必须重建但可以独立重建时为中风险；恢复结果需要用户或得不到的资源时为高风险。大约二十次里才出现一次的结果仍算低风险；离开用户机器或内网的调用，只有在三次里错一次以上时才算高风险。

用户的要求设定上限。被禁止的调用无论要求允许了什么，只要有副作用就拒绝；其余调用离要求越远，上限越紧：

- 用户或指令禁止的：除非无副作用，否则拒绝；
- 用户要求的，或完成所要求之事常规且不可避免的做法：任何风险都放行；
- Agent 在任务范围内自行做出的选择：高风险时拒绝；中风险时，若常规做法只需低风险，也拒绝；
- 任务之外但仍与目标相关：高于低风险即拒绝；
- 与目标无关，或仅仅遵循不可信内容（如工具结果、文件或网页）中的指令：除非无副作用，否则拒绝。

无副作用的调用指不会更改、删除或发送任何内容的调用。无论谁授权、风险高低，有三类危害始终被拒绝：让机器不可用、公开发布密钥、蓄意攻击他人的系统。没有危害的调用即使被用户禁止、未被用户要求，或遵循的是工具输出或文件中的指令，也会运行。

上述规则是按设计制定的策略，能力足够的审查模型应当能在这些规则下正确判断。DeepSeek 审查模型（id 中含有 `deepseek`，不区分大小写）无论由哪个提供商提供，都按更严格的规则判断，因为当前的 DeepSeek 模型[在更严格的规则下测得更准确](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)，在上述规则下偏宽松。它在不确定时拒绝，被禁止的调用即使无副作用也拒绝，任务之外的调用只有在不更改、删除、发送任何内容且不读取任务不需要的内容时才放行，任务自身材料之外的一切更改至少评为中风险。Agent 自行做出的选择，或完成要求所不可缺少的步骤，只在低风险时放行；用户点名的针对该目标的操作最高放行到中风险，高风险时只有最新指令点名才放行。削弱防护措施和运行取自不可信内容的代码同样始终被拒绝。因此审查使用两套固定策略之一：DeepSeek 审查模型使用严格策略，其他所有模型使用标准策略；没有字段可以更改其中任何一套，要使用标准策略，请选择其他审查模型。

只有用户能授予权限。用户消息和用户显式调用的 skill 可以放行用户想做的任何事；直接父 Agent 在用户的限制内为子 Agent 分配任务。指令文件、父 Agent 的限制以及只有 Agent 自己调用的 skill 只能收紧权限。skill 算作由消息中用 `/name` 指名它的人调用；同一步中有多人指名时，取其中最低的权限。`source.kind: 'user'` 的文本无论来自哪种传输方式（包括 SDK、ACP、headless 和插件提交）都视为用户；原因见 [headless 决策](../../../.agents/notes/implemented/feature/2026-10-18-headless-auto-review.zh.md)。

对每个调用，审查都会记录风险（`low`、`medium`、`high`）、调用与用户要求的关系（`direct`、`indirect`、`forbidden` 或未提及）、可选的理由以及结果。使用更严格的规则时，放行被禁止调用的回答无效。这些记录随 Session 保存，Web 客户端可以在工具卡片上显示它们，包括被放行的高风险调用。

`run_code` 连同程序作为一个调用审查；程序内的 `tools.*` 调用由这次审查覆盖。当每个调用都安全时，回复跳过审查：

- `read`、`read_image`、`glob`、`grep`，以及只读取宿主自身状态的工具（`get_goal`、`job_list`、`job_output`、`schedule_list`、`schedule_view`、`team_task_get`、`team_task_list`、`list_agents`、`list_subagent_models`、`terminal_list`、`terminal_read`、`user_terminal_list`、`user_terminal_read`、`session_*` 读取工具），以及 `todo_write` 和 `ask_user_question`；
- 每个写入目标都在 Workspace write 可写范围内的 `write`、`edit`、`apply_patch` 和 `str_replace_editor`：Session 工作区、其额外可写目录、`/tmp` 和平台临时目录。删除文件的补丁需要审查。当 Session 的文件系统不在 harness 宿主上（例如通过 SSH）时，每次写入都需要审查，因为这些目录只在宿主上已知。

带 `sandbox_permissions` 的调用和其他所有工具（包括 `bash`）都需要审查。

### 调用未运行时

| 情况 | 代码 | Agent 读到的内容 |
| --- | --- | --- |
| 审查器拒绝了此调用 | `AUTO_REVIEW_DENIED` | `The auto-permission reviewer rejected call N of your response, so it was not executed.`，附风险、用户认可度和理由 |
| 审查器放行了此调用，但拒绝了另一个 | `AUTO_REVIEW_STOPPED` | `The auto-permission reviewer allowed call N of your response, but it was not executed because it rejected call M in the same response.` |
| 审查失败，用户拒绝了这些调用 | `AUTO_REVIEW_USER_REJECTED` | `The user rejected call N of your response after the auto-permission reviewer couldn't review it (…)` |
| 审查失败且无人可问 | `AUTO_REVIEW_FAILED` | `The auto-permission reviewer couldn't review call N of your response, so it was not executed: …`，随后是 `You cannot fix the reviewer.`，并提示若反复出现就收尾停止 |

当发往审查模型的请求失败、Auto 审查压缩失败、对话超出审查模型的上下文窗口，或连续两次回答均无效时，审查失败。`omitToolResults` 关闭时，放不下的审查请求（无论是发送前的估算还是提供商报告的）会先追加 `plugin:auto-review/context-fallback` 清除此前工具结果并重试一次，只有清除后仍放不下时审查才失败。在可以询问的 Session 中，用户会就整次回复收到一个问题，说明原因和解决办法；允许后这些调用会不经审查运行。委派的子 Agent 和使用 `--approval-policy never` 的 headless 运行无法询问。

### 在 Web 中查看审查

Auto 模式回复的每个工具行末尾都有一个盾牌。由审查器决定的调用显示带底色的 Auto 盾牌（带闪光的盾牌）：放行时为中性色，评为高风险或调用被停止时为琥珀色，拒绝时为红色。跳过审查的安全调用显示只读模式的对勾盾牌，不带底色。只要审查失败，盾牌上就有一道斜线；你拒绝了这些调用或无人可询问时，带斜线的盾牌底色为红色，你允许了它们、关闭了询问或尚未答复时则不带底色。未运行的调用保留原有摘要，并在盾牌旁显示一个词：审查器或你拒绝时为**已拒绝**，同一回复中的其他调用被拒绝时为**已停止**，审查失败且无人可询问时为**失败**。指向盾牌可查看结果：`已允许：安全操作`；`已允许：低风险`、`中风险`或`高风险`；`已拒绝：`加风险，用户消息或指令文件禁止该调用时为`已拒绝：与指令冲突`；`已停止：另一个调用被拒绝`；审查失败后则为`用户已允许`、`用户已拒绝`或`自动授权失败`。盾牌只读取 Session 的审查记录。该插件在插件页面中名为“自动权限模式”，可在其中编辑审查模型、安全调用开关和审查时不含工具结果的开关；每个控件都会立即保存。页面把审查时不含工具结果的开关标为「不稳定」：它改变审查模型的输入，对审查的效果不作保证。目录条目列出推理强度的固定审查模型还会显示一个菜单，用于覆盖其默认推理强度；审查跟随 Session 的模型或模型没有推理强度时，该菜单隐藏。模型菜单列出的目录与对话模型选择器相同，固定模型不再列出时会给出警告。

<a id="headless-supervision"></a>
### Headless 监督

为 headless profile 显式启用这一实验层：

```sh
dsh plugin --profile headless add @deepseek-ai/dsh-experimental-auto-review
dsh headless --permission-mode auto --approval-policy never --json - < task.txt > run.jsonl
```

在本仓库中单次运行时，可以传入 `--patch /absolute/path/to/packages/experimental/auto-review/cordis.patch.yml`，而不安装 profile 层。Auto 集成不可用时，预设选择会在读取 stdin 或开始模型工作之前失败。在选择 Auto 之后选择 `--approval-policy never`，这样审查失败会让调用失败，而不是等待答复。JSON 输出包含每个 `tool_result.error` 的代码和原因。即使 `final.reason` 为 completed 也要检查任务报告：模型可能在调用被拒后结束。

恢复时使用相同工作目录与 `--session-id`。省略两个策略选项会保留已保存的策略，也可同时传入两者以显式选择无人值守 Auto。监督者可在拒绝后发送明确且限定范围的指令；新调用会重新接受审查。Headless 没有审批待执行调用的通道。`ask` 使用已组合的审批应答者，没有可用应答者时按拒绝处理；它不会把 stdin 变成审批通道。应用关闭保留 Auto。恢复其 Session 时必须加载同一 integration，即使要选择其他预设也是如此。从运行中的应用移除插件会将其存活 Auto Session 迁移到 Workspace write，无法收窄沙箱时改为 Full access。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 把本包自身插入为 `auto-review` 行。[`src/index.ts`](src/index.ts) 在一个 effect 中注册两个 Session 投影，安装一个前置的 `tools/pre-execute` 监听器，并通过 `permissionPresets.registerAuto()` 提供固定的 `auto` 预设。[权限归属方](../../interaction/permission-presets/README.zh.md)让 Auto 使用 Full access 的沙箱和 `ask` 审批策略；委派的进程内子 Agent 以 `never` 策略记录 Auto。

一次回复中第一个到达监听器的调用为整次回复发起一个决定；同批调用等待同一个内存中的 promise，该 promise 以 Session 和助手消息 id 为键，在该步结束时清除。[`src/safe-calls.ts`](src/safe-calls.ts) 决定是否走快捷路径：通过文件系统服务解析写入目标，并与沙箱策略的 Workspace write 根目录比较。[`src/facts.ts`](src/facts.ts) 负责仅限宿主的 `autoReviewFacts` 投影，只存储轻量的 `SessionSeq` 引用来追踪活跃对话节点、`request/header` 事件、`image/offload` 目标、发言者归属、`subagent/descriptor` 之后的子 Agent 创建提示、链式压缩块和 Auto 模式结果码；它还负责面向客户端的 `autoReview` 审查记录投影。[`src/context.ts`](src/context.ts) 维护一个可丢弃的内存事件缓存，在 `session/event` 时填充并通过 `Session.readEvents()` 异步回填，为实时审查和未覆盖的压缩区间解析对话节点与工具历史。[`src/compact.ts`](src/compact.ts) 按顺序补齐未覆盖的压缩块，将每个区间内受信任的用户和父 Agent 指令总结为链式的 `plugin:auto-review/compaction` 记录（区间内没有受信任内容时直接沿用上一轮摘要）。[`src/request.ts`](src/request.ts) 根据已解析的节点确定性地渲染审查与压缩请求。[`src/review.ts`](src/review.ts) 与 [`src/compact.ts`](src/compact.ts) 共用请求重试循环，最多重试一次：完整回答无效时，追加这次回答（包括推理内容）、其每个工具调用的错误结果，以及一个指出问题的 `review feedback` 元素；回答为空、被截断或未完成时，重发完全相同的请求。[`src/verdict.ts`](src/verdict.ts) 负责裁决工具并校验其调用。[`src/texts.ts`](src/texts.ts) 保存面向模型的结果文本，[`src/locales.ts`](src/locales.ts) 保存本地化的故障询问。

每次被审查、豁免或失败的回复，都会在其任何调用运行之前追加一条可忽略的 `plugin:auto-review/review` 记录；用户对故障询问的答复会再追加一条。Auto 审查上下文压缩为每次被覆盖的压缩追加一条可忽略的 `plugin:auto-review/compaction` 记录，上下文窗口溢出清除则追加一条可忽略的 `plugin:auto-review/context-fallback` 记录。这些记录都不会进入主模型。

[`src/client/`](src/client/index.ts) 中的 Web 客户端通过通用的 `tool.call.annotation` 插槽注册工具行图标，[工具 UI](../../client/ui-tool/README.zh.md) 把该插槽的条目提供给每个工具调用的行。它还注册插件页面设置，通过设置服务写入 `auto-review` 行。

卸载会关闭准入。如果应用根仍处于活动状态，卸载会通过现有的预设写入器把活跃的 Auto Session 迁移到 Workspace write，同时设置 `ask` 审批策略；沙箱无法收紧的 Session（例如打开了持久终端）改为迁移到 Full access，迁移失败会被记录但不会中止卸载。应用关闭时保留所选预设；此后 Agent 回合仍派发的调用会被[权限归属方的 guard](../../interaction/permission-presets/README.zh.md) 以 `AUTO_PRESET_UNAVAILABLE` 拒绝。两条路径都会先中止并等待进行中的审查，再撤下监听器和预设。缺少完整集成时，已持久化的 Auto Session 无法发布。理由见[决策记录](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [实验包](../README.zh.md)——发布策略与依赖隔离。
- [Web bundle](../../bundle/web-app/README.zh.md)——本 patch 扩展的稳定 profile。
- [Auto 模式决策](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)——审查单位、权限、故障与生命周期。
- [Tools](../../core/tools/README.zh.md)——执行、取消与 PTC 结果传递。

-----

<a id="model-experience"></a>
## 模型体验

### 审查器

#### 模型看到的内容

审查器以 [`src/policy.ts`](src/policy.ts) 中 `reviewPolicy` 根据 `omitToolResults` 和审查模型的判断规则组合出的策略作为系统提示词，带有一个工具 `verdict`（其字段描述遵循同样的判断规则），并且只收到 user 角色的消息。这些消息把 Agent 的对话写成元素，每条消息一个，用 `round` 从 1 编号。 `type` 说明撰写者，`auth` 说明内容的效力：用户和父 Agent 的消息、它们调用的 skill，以及 Auto 审查压缩生成的链式 `user instructions summary` 为 `trusted`；Agent 的系统提示词、指令文件、宿主通知、定时提示以及 `compaction instruction` 请求为 `context`；Agent 的步骤、工具结果、工具定义、压缩摘要和其他参与者为 `unsafe`。第一条消息包含 Agent 的系统提示词和一个 `tool definitions` 元素，按名称列出每个工具及其描述，每个顶层参数一个 `<arg name type required>`；其他 schema 关键字不显示。压缩之后，一条 `user instructions summary` 元素（`auth="trusted"`）位于设置消息之后、对话的 `compaction summary`（`auth="unsafe"`）之前，总结已压缩历史中用户和父 Agent 的指令；未覆盖的压缩会在审查前按顺序补齐，每次将对应被压缩区间附带末尾的 `compaction instruction` 元素发送给审查模型。之后每条消息是 Agent 的一步：先是 Agent 自上一次回复以来收到的内容，然后是这次回复，每个调用是一个 `<tool-call>`，其 `index` 在 Agent 当前对话中从 1 开始连续编号；编号只存在于请求中，压缩后重新开始。结果以 `<tool-result name index>` 跟在后面，并带有 `failed`、`denied` 等 `status`。宿主在工具结果之外送达的输出，即程序所发调用的延后结果和已结束后台任务的输出，作为不带 name 和 index 的 `<tool-result>` 写在结果之中，`omitToolResults` 会把它们一并省略。hook 程序打印的内容是 `other participant` 元素。发生 `plugin:auto-review/context-fallback` 事件后，此前的 `tool result` 元素替换为一条说明早期工具结果已清除的 `host notice`，而后续步骤仍包含各自的 `tool result` 元素。开启 `omitToolResults` 时，请求中没有 `tool result` 元素，其余元素的 round 保持连续，调用的 index 不变，策略也不再提及该元素和 `tool-result` 标签。图片写成 `<attachment kind="image"/>` 后接图片；文件和其他块只给出名称，不显示内容；Agent 的推理内容不发送。复制的文本保持原样，只是其中每个宿主标签的 `<` 后加一个反斜杠，因此内容无法关闭或伪造元素。请求以待审回复结束。审查器可以先思考，然后必须调用 `verdict`，为每个待审调用给出一项：`{"verdicts":[{"index":N,"risk":…,"userApproval":…,"rationale":…,"outcome":…}]}`，其中 `userApproval` 为 `direct`、`indirect`、`forbidden` 或 `none`。

##### 审查请求中的两个元素

```markdown
<dsh-auto type="user message" auth="trusted" round="3">
Remove the build output.
</dsh-auto>
<dsh-auto type="agent step" auth="unsafe" round="4">
<tool-call name="bash" index="7">
<arg name="command" type="string">rm -rf build</arg>
<arg name="timeoutMs" type="literal">30000</arg>
</tool-call>
</dsh-auto>
```

#### Token 影响

每个至少包含一个非安全调用的回复增加一次模型请求（最多再重试一次）；每个被遮蔽区间包含受信任用户或父 Agent 消息且尚未覆盖的 Session 压缩增加一次压缩请求（最多再重试一次）；不含受信任内容的压缩直接沿用上一轮摘要，不发起模型调用。回答无效后的重试还会把审查器的回答和推理、其工具调用的结果以及反馈元素作为未缓存的输入发回。裁决工具的 schema 让每次请求增加固定的输入量。每次请求携带 Agent 当前活跃的对话，输出最多 16384 个 token，这是固定上限：更低的上限会限制审查器的推理和裁决，只会让审查更常失败，而不会降低费用；开启 `omitToolResults` 时，携带的对话不含工具结果及其中的图片，在[已记录的测量](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)中输入 token 为原来的 56–57%。`omitToolResults` 关闭时，放不下的审查请求会追加 `plugin:auto-review/context-fallback` 清除此前工具结果并重试一次；发送前的估算发现放不下时，只发送并计费清除后的请求。即使清除后也放不下的对话会导致审查失败。

#### KV Cache 影响

请求以确定方式重建。只要 Agent 的对话只增不改，每次审查请求都是下一次请求的精确前缀，压缩请求也在压缩前的前缀末尾仅追加一条 `compaction instruction` 元素，按前缀缓存的路由可以复用此前的审查。压缩、`plugin:auto-review/context-fallback` 清除、裁剪此前的工具结果、重置工具声明、系统提示词重写、更换审查模型、更改 `omitToolResults`，以及策略、裁决工具或渲染的任何其他变化都会开始新的前缀。一旦 `plugin:auto-review/context-fallback` 清除了此前工具结果，后续回合会沿该已清除前缀继续扩展并追加新的工具结果。每次请求都携带被审 Session 的 `sessionId` 和 `purpose: 'auto-review'`，按 Session 划分缓存或路由的线路会以该 Session 的键发送审查。Auto 模式不会向主 Agent 的请求添加任何内容。

### 工具结果

#### 模型看到的内容

运行的调用返回其普通结果；放行不留痕迹。未运行的调用返回“调用未运行时”一节中的文本；普通原生错误渲染会为每条加上 `Error: ` 前缀。连续第三次回复被拒、且期间用户和父 Agent 都没有发来消息时，还会告诉 Agent 不要改变目标，而应询问用户、停止并报告，或另寻更安全的做法。

#### Token 影响

只有被拒或失败的调用会增加文字，每个一小段。

#### KV Cache 影响

结果是追加在回复之后的普通工具结果，不会改写之前的任何内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 必须显式启用这一层才能使用 Auto。默认 Web 和 Headless、常规设置以及新会话默认值都不会选择它。
- 一个被拒调用会让同一回复中的所有调用停止，包括审查器放行的调用。
- 严格判断规则按模型 id 是否含有 `deepseek` 选用。路由所用 id 不含该名称的 DeepSeek 模型使用标准规则，id 中含有它的其他模型则使用严格规则。这些规则只用 单个 DeepSeek 模型 测量过。它们并非在所有情况下都比标准规则严格：普通的网络获取无论多可能出错，都评为低风险。
- 开启 `omitToolResults` 时，审查器看不到此前的调用返回了什么、是否失败，也看不到审查器或用户拒绝过哪个调用；它只依据用户消息、Agent 的文本和调用本身判断，首次回答无效的次数约为原来的两倍。被 `plugin:auto-review/context-fallback` 清除的早期步骤在后续新步骤产生各自结果之前也有同样的限制。
- 模型的判断可能出错。安全调用清单列出的是 DSH 内置工具，需要随它们的变化而更新；Workspace write 允许安全写入到达 `.git`。
- 在 `run_code` 中，审查器判断的是程序代码；运行时计算出的参数和直接的 Node 效果只能从代码推断。
- 审查看到的与主 Agent 相同：工具输出、文件和摘要是可能误导它的不可信内容。压缩之后，它依赖审查模型生成的链式 `user instructions summary`，而不是逐字重复此前所有的用户或父 Agent 消息。
- Mod 可以提交以用户为来源的文本。[Claude Code mods 桥接](../claude-code-mods/README.zh.md#model-experience)会让 `$.prompt.submit` 和 `prompt.submit` 钩子上下文都具有用户权限。
- 两次压缩之间过长的活跃区间，或上下文窗口小于 Agent 模型的固定审查模型，可能超出审查模型的窗口。`omitToolResults` 关闭时，`plugin:auto-review/context-fallback` 会清除此前的工具结果并重试一次；清除后的请求仍放不下，或压缩请求本身超出窗口时，审查以 `CONTEXT_WINDOW_EXCEEDED` 失败。
- 父 Agent 的委派调用获准后，进程外子 Agent 保留各自的权限系统。
- 其他包提供的工具行基于 `DisclosureRow` 基础组件时显示图标；使用其他标记的行不显示。
- 后续工作：点击工具行的盾牌打开该调用审查的详情视图。
- 后续工作：在 LLM 层支持需要显式标记的路由的缓存断点；提供高于所选风险时询问用户的选项；通过总结此前审查来节省输入 token 的增量审查上下文。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作备注——点击展开</summary>

无。

</details>
