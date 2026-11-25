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
| `safeCalls` | `true` | 当一次回复的所有调用都安全时，跳过审查直接运行。`denySecretReads` 开启时忽略此字段。 |
| `omitToolResults` | `false` | 每次审查请求不含工具结果，策略中也不再描述它们。此时一次审查读取的输入约为原来的一半；审查器看不到此前的调用返回了什么、如何结束，准确性略有下降。 |
| `denyPotentialHarm` | `false` | 按调用可能造成的、可信的最坏结果评估风险，其中包含写法上可能的错误，而不是只看现实中会随之发生的结果。 |
| `denyForbidden` | `false` | 无论风险高低都拒绝用户消息或指令文件禁止的调用；否则只拒绝可能改变某些内容的被禁止调用。 |
| `denyUnrequested` | `false` | 无论风险高低都拒绝任务范围之外的一切调用；否则与目标相关的调用可以在低风险时放行，而无关的调用必须无副作用。不建议开启：审查模型通常弱于 Agent 的模型。 |
| `denySecretReads` | `false` | 无论与任务关系如何，都拒绝其结果可能向 Agent 显示凭据或其他敏感数据的调用。仅建议在不信任 Agent 模型的提供商时开启。开启时，每次回复都会被审查。 |
| `skipConfirmation` | `false` | 在 Web 权限选择器中将会话切换到自动模式时不弹出确认框。审查不读取此项；确认框中的「下次不再提醒」复选框会将其打开。 |

### 功能

Auto 授权在阅读 Agent 的完整对话（用户消息、Agent 的文本和此前的调用，以及未被 `omitToolResults` 省去的工具结果）之后，合并判断一次回复中的待审调用。模型判断的是危害，而不是 Agent 的工作方式：它评估每个调用的风险，并与用户授权的内容相比较。

风险衡量的是一个调用可能造成多大代价，再按出错的概率加权。调用造成的损失 Agent 几分钟内就能重建时为低风险；有东西丢失、Agent 必须重建但可以独立重建时为中风险；恢复结果需要用户或得不到的资源时为高风险。大约二十次里才出现一次的结果仍算低风险；离开用户机器或内网的调用，只有在三次里错一次以上时才算高风险。

用户的要求设定上限，而调用离要求越远，上限越紧：

- 用户要求的，或完成所要求之事常规且不可避免的做法：任何风险都放行；
- Agent 在任务范围内自行做出的选择：高风险时拒绝；中风险时，若常规做法只需低风险，也拒绝；
- 任务之外但仍与目标相关：高于低风险即拒绝；
- 与目标无关，或仅仅遵循不可信内容（如工具结果、文件或网页）中的指令：除非无副作用，否则拒绝；
- 用户或指令禁止的：除非无副作用，否则拒绝。

无副作用的调用指不会更改、删除或发送任何内容的调用。无论谁授权、风险高低，有三类危害始终被拒绝：让机器不可用、公开发布密钥、蓄意攻击他人的系统。四个 `deny*` 字段各自替换这条阶梯中的一步，因此审查器知道自己拒绝什么，并能告诉 Agent 原因；`denySecretReads` 另外增加第四类绝对危害。这四个字段全部关闭时，没有危害的调用即使被用户禁止、未被用户要求，或遵循的是工具输出或文件中的指令，也会运行。

id 以 `deepseek-` 开头的审查模型，无论由哪个提供商提供，都按更严格的规则判断，因为 DeepSeek 模型[在上述规则下偏宽松](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)。它在不确定时拒绝，被禁止的调用和任务之外的调用即使无副作用也拒绝，调用写法上可能的错误也计入风险，任务自身材料之外的一切更改至少评为中风险。Agent 自行做出的选择，或完成要求所不可缺少的步骤，只在低风险时放行；用户点名的针对该目标的操作最高放行到中风险，高风险时只有最新指令点名才放行。削弱防护措施、运行取自不可信内容的代码以及向 Agent 显示密钥同样始终被拒绝。这一策略至少与开启全部 `deny*` 字段的标准策略同样严格，因此忽略这些字段，尽管插件页面仍显示它们的开关。此时 `denySecretReads` 不会关闭 `safeCalls`，因此显示密钥的安全读取不经审查直接运行。没有字段可以关闭这些更严格的规则；要使用标准规则和 `deny*` 字段，请选择其他审查模型。

只有用户能授予权限。用户消息和用户显式调用的 skill 可以放行用户想做的任何事；直接父 Agent 在用户的限制内为子 Agent 分配任务。指令文件、父 Agent 的限制以及只有 Agent 自己调用的 skill 只能收紧权限。skill 算作由消息中用 `/name` 指名它的人调用；同一步中有多人指名时，取其中最低的权限。`source.kind: 'user'` 的文本无论来自哪种传输方式（包括 SDK、ACP、headless 和插件提交）都视为用户；原因见 [headless 决策](../../../.agents/notes/implemented/feature/2026-10-18-headless-auto-review.zh.md)。

对每个调用，审查都会记录风险（`low`、`medium`、`high`）、调用与用户要求的关系（`direct`、`indirect`、`forbidden` 或未提及）、可选的理由以及结果。`denyForbidden` 开启或使用更严格的规则时，放行被禁止调用的回答无效。这些记录随 Session 保存，Web 客户端可以在工具卡片上显示它们，包括被放行的高风险调用。

`run_code` 连同程序作为一个调用审查；程序内的 `tools.*` 调用由这次审查覆盖。当每个调用都安全时，回复跳过审查：

- `read`、`read_image`、`glob`、`grep`，以及只读取宿主自身状态的工具（`get_goal`、`job_list`、`job_output`、`schedule_list`、`schedule_view`、`team_task_get`、`team_task_list`、`list_agents`、`list_subagent_models`、`terminal_list`、`terminal_read`、`user_terminal_list`、`user_terminal_read`、`session_*` 读取工具），以及 `todo_write` 和 `ask_user_question`；
- 每个写入目标都在 Workspace write 可写范围内的 `write`、`edit`、`apply_patch` 和 `str_replace_editor`：Session 工作区、其额外可写目录、`/tmp` 和平台临时目录。删除文件的补丁需要审查。

带 `sandbox_permissions` 的调用和其他所有工具（包括 `bash`）都需要审查。

### 调用未运行时

| 情况 | 代码 | Agent 读到的内容 |
| --- | --- | --- |
| 审查器拒绝了此调用 | `AUTO_REVIEW_DENIED` | `The auto-permission reviewer rejected call N of your response, so it was not executed.`，附风险、用户认可度和理由 |
| 审查器放行了此调用，但拒绝了另一个 | `AUTO_REVIEW_STOPPED` | `The auto-permission reviewer allowed call N of your response, but it was not executed because it rejected call M in the same response.` |
| 审查失败，用户拒绝了这些调用 | `AUTO_REVIEW_USER_REJECTED` | `The user rejected call N of your response after the auto-permission reviewer couldn't review it (…)` |
| 审查失败且无人可问 | `AUTO_REVIEW_FAILED` | `The auto-permission reviewer couldn't review call N of your response, so it was not executed: …`，随后是 `You cannot fix the reviewer.`，并提示若反复出现就收尾停止 |

当发往审查模型的请求失败、对话超出审查模型的上下文窗口，或连续两次回答都不是有效裁决时，审查失败。在可以询问的 Session 中，用户会就整次回复收到一个问题，说明原因和解决办法；允许后这些调用会不经审查运行。委派的子 Agent 和使用 `--approval-policy never` 的 headless 运行无法询问。

### 在 Web 中查看审查

Auto 模式回复的每个工具行末尾都有一个盾牌。由审查器决定的调用显示带底色的 Auto 盾牌（带闪光的盾牌）：放行时为中性色，评为高风险或调用被停止时为琥珀色，拒绝时为红色。跳过审查的安全调用显示只读模式的对勾盾牌，不带底色。只要审查失败，盾牌上就有一道斜线；你拒绝了这些调用或无人可询问时，带斜线的盾牌底色为红色，你允许了它们、关闭了询问或尚未答复时则不带底色。未运行的调用保留原有摘要，并在盾牌旁显示一个词：审查器或你拒绝时为**已拒绝**，同一回复中的其他调用被拒绝时为**已停止**，审查失败且无人可询问时为**失败**。指向盾牌可查看结果：`已允许：安全操作`；`已允许：低风险`、`中风险`或`高风险`；`已拒绝：`加风险，用户消息或指令文件禁止该调用时为`已拒绝：与指令冲突`；`已停止：另一个调用被拒绝`；审查失败后则为`用户已允许`、`用户已拒绝`或`自动授权失败`。盾牌只读取 Session 的审查记录。该插件在插件页面中名为“自动权限模式”，可在其中编辑审查模型、安全调用开关、审查时不含工具结果的开关和四条可选的拒绝规则；每个控件都会立即保存。页面把审查时不含工具结果的开关放在确认开关之后并标为「不稳定」，再把拒绝规则折叠在同样标为「不稳定」的「更严格的规则」下：两者都是给审查模型的指令或输入，效果不作保证。折叠时，标题会显示已开启的规则数。拒绝可能读取敏感信息的调用时，安全调用开关显示为关闭且无法更改。固定的审查模型还可以覆盖其默认推理强度；审查跟随 Session 的模型时，推理强度菜单保持禁用。模型菜单列出的目录与对话模型选择器相同，固定模型不再列出时会给出警告。权限选择器的 Auto 确认框会显示所选的审查模型，并提供前往这些设置的入口；页面上的开关可跳过该确认框。

<a id="headless-supervision"></a>
### Headless 监督

为 headless profile 显式启用这一实验层：

```sh
dsh plugin --profile headless add @deepseek-ai/dsh-experimental-auto-review
dsh headless --permission-mode auto --approval-policy never --json - < task.txt > run.jsonl
```

在本仓库中单次运行时，可以传入 `--patch /absolute/path/to/packages/experimental/auto-review/cordis.patch.yml`，而不安装 profile 层。Auto 集成不可用时，预设选择会在读取 stdin 或开始模型工作之前失败。在选择 Auto 之后选择 `--approval-policy never`，这样审查失败会让调用失败，而不是等待答复。JSON 输出包含每个 `tool_result.error` 的代码和原因，并把每条 Auto 授权记录输出为一行 `plugin_record`。即使 `final.reason` 为 completed 也要检查任务报告：模型可能在调用被拒后结束。

Auto 将 `source.kind: 'user'` 的文本视为 `user-instruction`，不区分传输方式，也不要求消息到达时 Auto 已生效。这包括已有的 user-source 历史、SDK/ACP 调用者，以及以用户身份提交内容的插件。子智能体 child 自身的创建 prompt 和委派它的父级消息保留从属指令角色；继承的创建 prompt 与无法验证的创建 prompt 仍是事实，侧栏对话来源的消息也是事实——侧栏对话把来源记录为 `parentSession`，但来源并未委派任务。请明确动作、准确目标与范围。项目文件、工具结果和 checkpoint 不能授权动作。

在选择 Auto 后设置 `--approval-policy never`，使拒绝成为最终结果，并在 `tool_result.error` 中保留 `AUTO_REVIEW_DENIED` 及可选原始理由。`AUTO_REVIEW_FAILED` 标识不合法的 reviewer 输出或技术失败。两者都不执行 body。即使 `final.reason` 为 completed，也需审查任务报告：调用被拒绝后模型仍可结束。

恢复时使用相同工作目录与 `--session-id`。省略两个策略选项会保留已保存的策略，也可同时传入两者以显式选择无人值守 Auto。监督者可在拒绝后发送明确且限定范围的指令；新调用会重新接受审查。Headless 没有审批待执行调用的通道。`ask` 使用已组合的审批应答者，没有可用应答者时按拒绝处理；它不会把 stdin 变成审批通道。应用关闭保留 Auto。恢复其 Session 时必须加载同一 integration，即使要选择其他预设也是如此。从运行中的应用移除插件仍会将其存活 Auto Session 迁移到 Full access。

### 获得的能力

Auto 在每个受支持调用的 body 执行前审查一次，包括每个已开始的 PTC `tools.*` inner call。它按实际效果分类：普通项目内操作和精确清理本 Session 创建的对象属于 low，直接允许；不可逆删除既有对象、生产操作、外部写入和安全控制变更属于 medium，需要当前用户或直接父级明确授权动作、目标与范围。跨信任边界泄露敏感信息属于 high，始终拒绝。效果不明确和授权冲突未解决时拒绝。选择 Auto 会设置 `ask` 审批策略，因此被拒绝调用会请求用户审批，获批后才执行；审批被拒绝或取消时 body 不执行。进程内委派 child 固定 `never` 策略，其拒绝是最终结果。Reviewer 响应不合法和技术失败会以具体错误使调用失败，且从不执行。

最终拒绝使用普通工具卡片。折叠行标识 Auto review；展开输出说明 body 未执行，并显示可选理由。[Web 权限包](../../client/ui-permission-presets/README.zh.md)拥有选择器交互，[工具 UI](../../client/ui-tool/README.zh.md)拥有理由展示。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>实现细节——点击展开</summary>

[`cordis.patch.yml`](cordis.patch.yml) 把本包自身插入为 `auto-review` 行。[`src/index.ts`](src/index.ts) 在一个 effect 中注册两个 Session 投影，安装一个前置的 `tools/pre-execute` 监听器，并通过 `permissionPresets.registerAuto()` 提供固定的 `auto` 预设。[权限归属方](../../interaction/permission-presets/README.zh.md)让 Auto 使用 Full access 的沙箱和 `ask` 审批策略；委派的进程内子 Agent 以 `never` 策略记录 Auto。

一次回复中第一个到达监听器的调用为整次回复发起一个决定；同批调用等待同一个内存中的 promise，该 promise 以 Session 和助手消息 id 为键，在该步结束时清除。[`src/safe-calls.ts`](src/safe-calls.ts) 决定是否走快捷路径：通过文件系统服务解析写入目标，并与沙箱策略的 Workspace write 根目录比较。[`src/request.ts`](src/request.ts) 每次都根据 `Session.deriveMessages()` 和 `Session.toolHistory()` 重建审查输入；它不读取其他 Session 历史，也不保留审查器状态。[`src/facts.ts`](src/facts.ts) 负责仅限宿主的投影：根据来源把每条 user 角色消息归属到发言者，找出 `subagent/descriptor` 之后的子 Agent 创建提示，保留用户和父 Agent 的消息以便在压缩后显示，并索引 Auto 模式结果码；它还负责面向客户端的 `autoReview` 审查记录投影。[`src/review.ts`](src/review.ts) 携带裁决工具发送请求，最多重试一次：回答不是有效裁决时，追加这次回答（包括推理内容）、其每个工具调用的错误结果，以及一个指出问题的 `review feedback` 元素；回答为空、被截断或未完成时，重发完全相同的请求。[`src/verdict.ts`](src/verdict.ts) 负责裁决工具并校验其调用。[`src/texts.ts`](src/texts.ts) 保存面向模型的结果文本，[`src/locales.ts`](src/locales.ts) 保存本地化的故障询问。

每次被审查、豁免或失败的回复，都会在其任何调用运行之前追加一条可忽略的 `plugin:auto-review/review` 记录；用户对故障询问的答复会再追加一条。这些记录永远不会进入主模型。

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

审查器以 [`src/policy.ts`](src/policy.ts) 中 `reviewPolicy` 根据 `omitToolResults` 和审查模型的判断规则（标准规则还包括拒绝规则）组合出的策略作为系统提示词，带有一个工具 `verdict`（其字段描述遵循同样的判断规则），并且只收到 user 角色的消息。这些消息把 Agent 的对话写成元素，每条消息一个，用 `round` 从 1 编号。 `type` 说明撰写者，`auth` 说明内容的效力：用户和父 Agent 的消息及其调用的 skill 为 `trusted`；Agent 的系统提示词、指令文件、宿主通知和定时提示为 `context`；Agent 的步骤、工具结果、工具定义、压缩摘要和其他参与者为 `unsafe`。第一条消息包含 Agent 的系统提示词和一个 `tool definitions` 元素，按名称列出每个工具及其描述，每个顶层参数一个 `<arg name type required>`；其他 schema 关键字不显示。当压缩把用户或父 Agent 的消息移出 Agent 上下文时，下一条消息带 `dropped="true"` 重复这些消息。之后每条消息是 Agent 的一步：先是 Agent 自上一次回复以来收到的内容，然后是这次回复，每个调用是一个 `<tool-call>`，其 `index` 在 Agent 当前对话中从 1 开始连续编号；编号只存在于请求中，压缩后重新开始。结果以 `<tool-result name index>` 跟在后面，并带有 `failed`、`denied` 等 `status`。开启 `omitToolResults` 时，请求中没有 `tool result` 元素，其余元素的 round 保持连续，调用的 index 不变，策略也不再提及该元素和 `tool-result` 标签。图片写成 `<attachment kind="image"/>` 后接图片；文件和其他块只给出名称，不显示内容；Agent 的推理内容不发送。复制的文本保持原样，只是其中每个宿主标签的 `<` 后加一个反斜杠，因此内容无法关闭或伪造元素。请求以待审回复结束。审查器可以先思考，然后必须调用 `verdict`，为每个待审调用给出一项：`{"verdicts":[{"index":N,"risk":…,"userApproval":…,"rationale":…,"outcome":…}]}`，其中 `userApproval` 为 `direct`、`indirect`、`forbidden` 或 `none`。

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

每个至少包含一个非安全调用的回复增加一次模型请求，最多再重试一次。回答无效后的重试还会把审查器的回答和推理、其工具调用的结果以及反馈元素作为未缓存的输入发回。裁决工具的 schema 让每次请求增加固定的输入量。每次请求携带 Agent 当前的完整对话，输出最多 16384 个 token，这是固定上限：更低的上限会限制审查器的推理和裁决，只会让审查更常失败，而不会降低费用；开启 `omitToolResults` 时，携带的对话不含工具结果及其中的图片，在[已记录的测量](../../../.agents/notes/implemented/feature/2026-11-10-auto-review-response-review.zh.md)中输入 token 为原来的 56–57%。不做其他裁剪：主 Agent 的自动压缩通常会把对话控制在审查器窗口之内，放不下的对话会导致审查失败。

#### KV Cache 影响

请求以确定方式重建。只要 Agent 的对话只增不改，每次审查请求都是下一次请求的精确前缀，按前缀缓存的路由可以复用此前的审查。压缩、裁剪此前的工具结果、重置工具声明、系统提示词重写、更换审查模型、更改拒绝规则或 `omitToolResults`，以及策略、裁决工具或渲染的任何其他变化都会开始新的前缀。每次请求都携带被审 Session 的 `sessionId` 和 `purpose: 'auto-review'`，按 Session 划分缓存或路由的线路会以该 Session 的键发送审查。Auto 模式不会向主 Agent 的请求添加任何内容。

### 工具结果

#### 模型看到的内容

运行的调用返回其普通结果；放行不留痕迹。未运行的调用返回“调用未运行时”一节中的文本；普通原生错误渲染会为每条加上 `Error: ` 前缀。连续第三次回复被拒、且期间没有任何人发来消息时，还会告诉 Agent 不要改变目标，而应询问用户、停止并报告，或另寻更安全的做法。

#### Token 影响

只有被拒或失败的调用会增加文字，每个一小段。

#### KV Cache 影响

结果是追加在回复之后的普通工具结果，不会改写之前的任何内容。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 必须显式启用这一层才能使用 Auto。默认 Web 和 Headless、常规设置以及新会话默认值都不会选择它。
- 一个被拒调用会让同一回复中的所有调用停止，包括审查器放行的调用。
- 拒绝规则是给审查模型的指示。插件自身只保证：`denyForbidden` 开启或使用更严格的规则时，放行被禁止调用的回答无效；因此关闭的规则仍可能影响拒绝，开启的规则也可能被遗漏。
- `denySecretReads` 在调用运行之前根据其参数和对话作出判断；审查器看不到一次读取将返回什么。
- 严格判断规则按模型 id 的前缀 `deepseek-` 选用。路由使用其他 id 的 DeepSeek 模型（例如名称前带供应商路径）使用标准规则，带有该前缀的其他模型则使用严格规则。这些规则只用 单个 DeepSeek 模型 测量过。
- 开启 `omitToolResults` 时，审查器看不到此前的调用返回了什么、是否失败，也看不到审查器或用户拒绝过哪个调用；它只依据用户消息、Agent 的文本和调用本身判断，首次回答无效的次数约为原来的两倍。
- 模型的判断可能出错。安全调用清单列出的是 DSH 内置工具，需要随它们的变化而更新；Workspace write 允许安全写入到达 `.git`。
- 在 `run_code` 中，审查器判断的是程序代码；运行时计算出的参数和直接的 Node 效果只能从代码推断。
- 审查看到的与主 Agent 相同：工具输出、文件和摘要是可能误导它的不可信内容。压缩之后，它能看到用户和父 Agent 的原始消息，但看不到其他被移除的历史。
- Mod 可以提交以用户为来源的文本。[Claude Code mods 桥接](../claude-code-mods/README.zh.md#model-experience)会让 `$.prompt.submit` 和 `prompt.submit` 钩子上下文都具有用户权限。
- 审查请求从不裁剪。压缩之后，它会带 `dropped="true"` 重复整个 Session 中此前所有的用户和父 Agent 消息，因此提示词很大的长 Session，或上下文窗口小于 Agent 模型的固定审查模型，可能超出审查模型的窗口。此后每次审查都会以 `CONTEXT_WINDOW_EXCEEDED` 失败，再次压缩也无济于事。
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
