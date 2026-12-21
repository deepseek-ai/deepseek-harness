# Agent Note: 默认收起阶段回复

Status: implemented

[English](2026-12-11-chat-fold-intermediate-replies-by-default.md) | 中文

## Problem

[整轮折叠保留全部 Assistant 回复](../../archived/feature/2026-10-15-chat-keep-assistant-replies.md)增加了设置 → 通用设置的「收起后显示的回复」，并以「全部回复」为默认值：轮次收起后隐藏过程，显示全部 Assistant 回复。

有些模型在每次工具调用前先说明要做的动作，每个 Step 都写一条简短回复。较长的轮次收起后，答案上方就是一连串「接下来要做什么」的短句。隔开它们的过程已被隐藏，这些短句和答案读起来连成一段，读者要自己找答案从哪里开始。上述 Agent Note 估计，一半以上的阶段回复是一两行的动作预告。

有读者反馈了这种呈现，并要求阶段回复随其余过程一起收起。

## Decision

[chat-settings.ts](../../../../packages/client/ui-chat/src/chat-settings.ts) 中的 `DEFAULT_FOLDED_REPLIES` 为 `final`。没有已保存的 `ui-chat.foldedReplies` 时，收起的轮次把阶段回复随过程一起隐藏，只显示最终答案。

| 方面 | 说明 |
|---|---|
| 没有保存值 | Desktop 和 Web 均为 `final`；默认值不写入 profile |
| 已保存 `all` 或 `final` | 按保存值使用 |
| 默认值的来源 | `DEFAULT_FOLDED_REPLIES`，由 Host schema 读取，客户端在 Host 设置到达前也读取它 |
| 「全部回复」 | 规则见[收起后显示的回复](../../../../packages/client/ui-chat/src/client/conversation-nodes/README.zh.md#folded-replies) |

最终答案按位置选取：最后一个 Step 中已结算、有可见回复内容且没有工具调用块的 Assistant 回复（[turn-process.ts](../../../../packages/client/ui-chat/src/client/conversation-nodes/turn-process.ts) 的 `latestAnswer`）。因此，如果一个回答之后同一轮次还有其他 Step，默认值会把这个回答收起：

- 回答之后通知又唤醒一个 Step，只有对通知的回复保持可见（#5429）；
- Assistant 回答后又调用工具，没有再写文字就结束，该轮次不显示任何回复（#6132）。

读者可以展开整轮控件查看被收起的回复，或选择「全部回复」，让它们在每个轮次中保持可见。

## Alternatives considered

**保持「全部回复」为默认值。** 任何轮次都不会丢失回答，但只要模型会预告动作，它写出的每个轮次在收起后都显示这些短句。按前一篇 Agent Note 的估计，动作预告多于带有结论的阶段回复；会丢失回答的轮次仍可通过这项设置保留回答。

**删除设置，始终收起阶段回复。** 回答之后还在继续的轮次，就只有在整轮展开时才能显示之前的回答。只要最终答案仍按位置选取，这项设置就保留。

**按消息结构选取答案，例如保留所有不带工具调用的回复。** 轮次因通知而继续时，这条规则能保住回答；回答与工具调用写在同一条消息里时则保不住。前一篇 Agent Note 否决了这类规则，因为它们需要按工具名维护例外名单。

**按模型给每条消息标注的阶段折叠。** 会话日志不记录 Assistant 消息的阶段。

## Consequences

- 收起的轮次在整轮控件正下方直接显示最终答案，前面没有动作预告。
- 默认情况下，回答之后还在继续的轮次会隐藏之前的回答，如 #5429 和 #6132 所述。选「全部回复」可让它保持可见。
- 以结构化结果的工具调用结束、没有纯文字回复的 subagent 任务，在默认设置下收起后不显示任何文字。
- 没有保存值的 profile 在升级后呈现会改变。[升级指南](../../../../docs/upgrade-guide/v0.3.0-rc.4/folded-replies-default-final/guide.zh.md)说明了让全部回复保持可见的设置。

## Testing

- `packages/client/ui-chat/tests/chat-view.client.spec.tsx`：测试 harness 读取 `DEFAULT_FOLDED_REPLIES`，因此默认值变化时，用例 "folds intermediate replies by default and switches to keeping every reply without remounting rows" 会失败；该用例覆盖阶段回复、通知回复之前的回复，以及没有最终答案的轮次。描述「全部回复」的用例显式选择该选项。
- `packages/client/ui-chat/tests/config.host.spec.ts`、`transcript-view-policy.client.spec.ts`、`presentation-policy.client.spec.tsx`、`apply-inject.client.spec.tsx`：Host schema 默认值、Host 设置到达前后客户端的取值、未指定选项时的策略，以及保存 `all`。
- Web e2e：`turn-tail-actions.e2e.ts` 与 `chat-flow-layout.e2e.ts` 断言与已收起的控件之间隔着隐藏过程行的回答保持 12px 回复间距；`turn-tail-actions`、`plan-review` 和 `goal-multi-turn-actions` 的收起后 aria 预期输出不含阶段回复。
