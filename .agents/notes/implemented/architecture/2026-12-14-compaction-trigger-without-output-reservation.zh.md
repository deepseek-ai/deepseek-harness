# Agent Note: 不扣除输出预留的压缩触发阈值

Status: implemented

[English](2026-12-14-compaction-trigger-without-output-reservation.md) | 中文

## 问题

[路由压缩策略](../../archived/architecture/2026-07-20-routed-model-context-and-compaction-policy.md)把 `dsh-compaction-basic` 的主动触发阈值定为 `floor(min(W × thresholdRatio, W − O − headroomTokens))`，比例为 0.8，余量为 65,536 tokens，其中 `W` 是路由的上下文窗口，`O` 是请求的输出上限。扣除 `O` 是为每个请求留出一次完整长度回复的空间。回复很少达到上限，这部分空间一直空着，压缩却提前开始：默认的 DeepSeek 路由（窗口 1,048,576 tokens，上限 256,000 tokens）在 727,040 tokens 处压缩，是窗口的 69%；窗口 200,000 tokens、上限 64,000 tokens 的路由在 70,464 tokens 处压缩，是窗口的 35%。窗口不大于 `O` 加余量时没有触发阈值，并报告配置错误。

每次压缩都用摘要替换历史，并使提供方的前缀缓存从被替换的位置起失效，所以过早的触发阈值让每个长会话都损失细节和缓存复用。要让请求放得下，也不需要这项扣除：会话请求的输出上限会调低到输入留下的空间之内，回复停在调低后的上限时会压缩并重新请求（[README](../../../../packages/compaction/compaction-basic/README.zh.md#use-this-package)）。

## 决策

### 触发阈值在窗口里留出一部分空间，不考虑输出上限

触发阈值为 `floor(min(W × thresholdRatio, W − headroomTokens))`。`thresholdRatio` 默认为 0.9，`headroomTokens` 默认为 32,768，因此窗口的空闲部分降到窗口的十分之一或 32,768 tokens（取较大者）时开始压缩。`O` 不参与触发阈值。默认的 DeepSeek 路由在 943,718 tokens 处压缩，200,000 tokens 的窗口在 167,232 处压缩。

这两个设置的名称和类型不变：一个是窗口比例，一个是留空的 token 数。已经设置它们的配置仍然有效，压缩时机推后 `O`。

从请求按输入算出的上限低于 `O` 的那个输入大小起，到触发阈值为止，调低输出上限是常态：默认路由从 759,808 tokens 的输入开始，到触发阈值处约为 78,643 个输出 tokens。

### 摘要上限有自己的默认值

摘要输出上限 `maxTokens` 跟随已配置的 `headroomTokens`，否则默认为 65,536，也就是原默认余量下它的取值。为小窗口设置小余量的部署，仍然只靠这一个设置就得到相称的摘要上限。

### 触发阈值必须给摘要留出最小输出

摘要请求带着直到触发阈值为止的历史，所以触发阈值之上的空间限定了它的输出。没有配置摘要模型时，`resolveCompactSpec` 计算 `fittedOutputCap(maxTokens, W, trigger)`，结果低于 `minSummaryTokens` 就报告目标专用配置错误。没有这项检查，这样的路由每次压缩都会先构造一个发不出去的摘要请求，再截短工具结果、去掉最旧的消息。检查不计入摘要指令，也不计入越过触发阈值的那一步带来的增长；配置了摘要模型时不做检查，因为摘要模型的窗口不是 `W`。

### 尾部保留比例仍按窗口减输出上限缩放

`retainTail: true` 时，`retainRatio` 按 `W − O` 缩放，窗口不大于 `O` 只对这个比例是配置错误。绝对值 `retainTokens` 和引用形式不读取 `O`。

## 测试

`compaction-basic.spec.ts` 覆盖六组窗口与输出上限下的触发阈值、余量上限、摘要最小值检查及其边界值和豁免，以及 尾部保留比例的错误。无需密钥的 `compaction-output-reserve` 场景记录：历史高于 `W − O − headroomTokens` 的一步不压缩、继续进行，下一个工具结果越过 `W − headroomTokens` 之后压缩。

## 考虑过的替代方案

- **继续扣除输出预留**——未采用，因为触发阈值会随一个回复很少达到的上限移动，上限占窗口比例大的路由会在远低于窗口的位置压缩。
- **为新公式新增设置**——未采用，因为 `thresholdRatio` 和 `headroomTokens` 本来就表示窗口比例和留空的 token 数；再加一对设置，还要规定它与前一对的优先级。
- **只在文档中说明摘要空间要求、不做检查**——未采用，因为配置不当的路由会在没有任何报告的情况下缩短每一个摘要请求；配置错误会在模型首次使用时指出路由和需要修改的设置。
- **让摘要上限跟随解析后的余量**——未采用，因为新的默认余量会让默认摘要上限减半，而这只是触发阈值变更的副作用。

## 暂缓事项

步骤前的检查在该步骤领取的输入加入会话之前测量会话。输入大于空闲空间时，第一次请求就会高于触发阈值，此时由调低输出上限和溢出恢复处理。把这部分输入计入检查的做法暂缓。

## 后果

- 会话在每次压缩前保留更多历史，压缩次数更少：默认的 DeepSeek 路由到窗口的 90% 才压缩，此前为 69%。
- 路由的输出上限不改变它的触发阈值，窗口不大于输出上限加余量的路由也有触发阈值。
- 接近触发阈值的请求通常以调低后的输出上限发送；回复被这个上限截断时，要为被截断的尝试、一次摘要请求和新的回复付费。
- 触发阈值处窗口的空闲部分更小，所以偏低的输入估算或单个很大的步骤会更早到达提供方的上限；这些请求由溢出恢复处理。
- 由小 `headroomTokens` 决定触发阈值的配置会在首次使用时失败，直到它的 `maxTokens` 或 `minSummaryTokens` 放得进这部分空间；换算方法见[升级指南](../../../../docs/upgrade-guide/v0.4.0-alpha.1/compaction-pressure-trigger/guide.zh.md)。

本记录取代已归档的[路由模型上下文与压缩策略 Agent Note](../../archived/architecture/2026-07-20-routed-model-context-and-compaction-policy.md) 中的触发阈值公式、其默认值，以及触发阈值为输出预留留出空间这一影响。路由容量、目标策略解析、引用与保留预算以及压力失败处理在该记录中是当时的决策，现状见[包 README](../../../../packages/compaction/compaction-basic/README.zh.md)。
