# 用户交互

[English](user-questions.md) | 中文

[dsh-user-questions](../../packages/interaction/user-questions) 的用户交互 seam。它是工具或权限插件需要人类回答后 agent（智能体）才能继续时所使用的、提供方无关的词汇。Agent-scoped waterfall listener 组合可用的 UI 界面，其中包括转发到已连接 client 的 listener。

源码：[`packages/interaction/user-questions/src/index.ts`](../../packages/interaction/user-questions/src/index.ts)

## 问题选项

`AskUserQuestionOption` 包含一个可供选择的选项。`label` 是面向用户的选项文字，同时也是面向模型的选中值；`description` 是可选的 UI 帮助文本。

```ts type-equiv
/** One selectable answer offered to the user. */
interface AskUserQuestionOption {
  /** User-facing label. */
  label: string
  /** Optional extra context rendered by capable UIs. */
  description?: string
}
```

## 呈现意图

`AskUserQuestionIntent` 改变呈现方式，保留选项标签和调用方的决策规则。`plan-review` 指定批准选项，并要求提供计划正文。`approval` 要求只有一个阻塞式问题，带有说明以及互不相同的拒绝、允许和可选的成对记住选择标签，完整对应已提供的选项，不支持多选或计时等待。CUA 前端通过现有 composer 呈现自己的固定审批；普通问答和计划审阅继续使用原有呈现。

```ts type-equiv
/**
 * A caller-declared presentation intent: the question IS this kind of
 * decision, so a UI that recognises the tag may present it as such instead of as a
 * generic option list. Tagged so further intents can be added; a UI that does
 * not know a tag renders the generic flow, and the answer encoding is identical
 * either way — an intent changes presentation only, never the protocol.
 */
type AskUserQuestionIntent = {
  /** A plan submitted for review: `detail` is the plan markdown `ask()` requires, and the decision approves or declines it. */
  kind: 'plan-review'
  /**
   * The option label that approves the plan; every other option declines it.
   * Named rather than positional so no UI infers the verdict from option order.
   * An `approve` naming no option of its own question is rejected at `ask()`.
   */
  approve: string
  /** Logged tool invocation whose arguments contain the reviewed plan. */
  callId?: ToolCallId
} | {
  /** A blocking permission decision with fixed actions and no free-text answer. */
  kind: 'approval'
  /** Option label granting the scope described by the caller. */
  approve: string
  /** Option label refusing the requested access. */
  reject: string
  /** Optional persistent choices paired behind a remember toggle; absent when the caller cannot save decisions. */
  remember?: { approve: string; reject: string }
  /** Metadata for human recognition; the caller admits icon sources, which the UI may load as URLs. Never an authorization identity. */
  subject?: { name: string; icon?: string }
  /** Localized question and scope copy; fixed cards own reject, allow, and remember wording. Option labels stay answer values. */
  display?: {
    question: { en: string; [locale: string]: string }
    detail?: { en: string; [locale: string]: string }
    approve?: { en: string; [locale: string]: string }
  }
}
```

## 问题条目

`AskUserQuestionItem` 是请求中的一个问题。调用方提供稳定的 `id`，它会随答案原样返回，使批量问题仍可路由。可选的 `detail` 携带辅助文本；提供方会将其随问题渲染，但不会放入可选选项标签。

```ts type-equiv
/** One question in a user-questions request. */
interface AskUserQuestionItem {
  /** Stable caller-provided question id, echoed in the answer. */
  id: string
  /** The question to display. */
  question: string
  /** Optional supporting detail rendered with the question but kept out of option labels. */
  detail?: string
  /** Optional short heading/group label. */
  header?: string
  /** Optional choices the UI can render as a menu. */
  options?: AskUserQuestionOption[]
  /** Whether more than one option may be selected. Defaults to single-select. */
  multiSelect?: boolean
  /** Optional presentation intent for capable UIs; absent asks for the generic option list. */
  intent?: AskUserQuestionIntent
}
```

## 提问请求

`AskUserQuestionRequest` 是跨包请求。`questions` 是数组，这样 UI 可以在一个流程中呈现相关提示，同时保持每个回答有稳定的 id。如提供 `agent`，它必须与存活调用方是同一实例；只有当当前注册表将该实例识别为运行时根时，交互 seam 才会接纳该 agent。

```ts type-equiv
/** Request for a human answer. */
interface AskUserQuestionRequest extends Omit<AskUserQuestionRequestEvent, 'timeout'> {
  /**
   * Optional Host-enforced timeout in milliseconds for a blocking request.
   * When set, the Host attaches a `timeout` with `onExpire: 'reject'`; unless a
   * Client holds the timeout before expiry, `ask()` rejects with
   * `UserQuestionError(..., 'ASK_TIMED_OUT')`.
   */
  timeoutMs?: number
}
```

## 回答

提供方为每个问题 id 返回一个回答项。`selected` 包含选中的选项标签，`custom` 在用户输入自由文本时携带「其他」回答。对于单选题，`custom` 会覆盖选中的选项，且 `selected` 为空。对于多选题，`custom` 可以补充 `selected` 中的标签。UI 也可以使用 `selected` 为空且不含 `custom` 的回答项，在其余问题均已完成的批次中保留被跳过的问题。

```ts type-equiv
/** Answer to one question. */
interface AskUserQuestionAnswerItem {
  /** The answered question id. */
  id: string
  /** Selected option labels. May accompany custom text for a multi-select question. */
  selected: string[]
  /** Optional free-text "Other" answer. */
  custom?: string
}
```

```ts type-equiv
/** The human's answer. */
interface AskUserQuestionAnswer {
  /** Structured answers keyed by question id. */
  answers: AskUserQuestionAnswerItem[]
}
```

计时回答器收到 `callId`（用于持久化卡片标识）和 `timeout: { id, onExpire: 'continue' }`。带 `timeoutMs` 的阻塞请求收到 `timeout: { id, onExpire: 'reject' }` 且不带 `callId`。两种情况下，Client 都打开 `attachTimeout(agent, timeout.id, signal)` 获取 Host 计算的剩余时长（或 `{ held: true }`）；传输层转发原事件，不检查或改写这些字段。只有 `callId` 而没有 `timeout` 表示无限期等待的具名卡片请求；两者均缺省则表示不带卡片 key 的无限期阻塞请求。

```ts type-equiv
/** Opaque Host-issued timeout handle passed to `attachTimeout` and `holdTimeout`. */
type QuestionTimeoutId = Branded<'QuestionTimeoutId'>
```

```ts type-equiv
/** Stream event yielded by `attachTimeout`: remaining duration while counting, or permanent hold. */
type QuestionTimeoutEvent =
  | { readonly held: false; readonly remainingMs: number }
  | { readonly held: true }
```

```ts type-equiv
/** Host-owned timeout handle that Clients observe via `attachTimeout` and permanently hold via `holdTimeout`. */
interface AskUserQuestionTimeout {
  /** Opaque Host-issued handle passed to `attachTimeout` and `holdTimeout`. */
  readonly id: QuestionTimeoutId
  /** Outcome when the timeout expires: `continue` lets the agent keep working; `reject` fails `ask()` with `ASK_TIMED_OUT`. */
  readonly onExpire: 'continue' | 'reject'
}
```

```ts type-equiv
/** Client-safe payload declared for the user-question answerer waterfall. */
interface AskUserQuestionRequestEvent {
  /** Questions to display. */
  questions: AskUserQuestionItem[]
  /** Agent identity projected to the corresponding Client Context in transit. */
  agent?: Agent
  /** Cancellation lifetime of the pending request. */
  signal?: AbortSignal
  /** Durable tool-call identity when this request belongs to a projection-tracked `ask_user_question` call. */
  callId?: ToolCallId
  /** Host-owned timeout observed via `attachTimeout` and permanently held via `holdTimeout`. */
  timeout?: AskUserQuestionTimeout
}
```

## 计时问题与迟到回复

计时问题在有界的前台窗口内等待，然后让 agent 继续独立工作。用户在窗口内回答，工具返回整批答案；否则 `TimedUserQuestionResult` 为 `{ pending: true, callId }`。pending 表示问题仍可回答，不是空答案、拒绝、确认或授权。

```ts type-equiv
/** Timed ask result returned when the foreground answer window closes. */
type TimedUserQuestionResult = AskUserQuestionAnswer | { pending: true; callId: ToolCallId }
```

Client 超时流通过业务 Remote stream 表达，不等同于 Gateway 投递。`QuestionTimeout` 保存原 Host deadline。对于 `onExpire: 'continue'`（`askTimed`），计时器仅在没有接手记录时运行：`attachTimeout` 发出 `{ held: false, remainingMs }`，Client 用本地时钟倒计时，聚焦、编辑和「慢慢回答」状态仍归本地所有，stream 取消释放相应接手记录并在最后一个接手方离开后由 Host 恢复原 deadline。对于 `onExpire: 'reject'`（带 `timeoutMs` 的阻塞式 `ask`），Host 计时器在被观察期间继续运行，直到 owner Client 调用 `holdTimeout` 永久取消超时并向所有已连接的 Client 广播 `{ held: true }`；否则 Host 中止 waterfall 专属的 signal 并以 `ASK_TIMED_OUT` 拒绝 `ask()`，不取消 Turn。Gateway 与 `api-remotes` 不包含问答专属计时策略。

`userQuestions` Session 投影把现有事件折叠成可回答的问题集合与已结算的集合；不记录任何等待状态、聚焦状态或 deadline。每个 `request/header` 都记录了模型看到的确切工具 schema。只有请求头声明了带 `timeout` 参数的 timed `ask_user_question` schema，投影才跟踪原生调用；阻塞式 legacy 工具从不声明它。原生 `tool/call` 打开一个问题。`tool/result` 只在两种情况下把它标为 `continued`：带 pending 载荷，或是 Session resume 修复补写的 `TOOL_OUTCOME_UNKNOWN` 合成结果；回答批次把它连同该批次移入 `settled`，其他结果或失败都丢弃它。`run_code` 的 PTC 子调用若在 `tool/ptc-dispatch` 结果中返回 pending，也会进入投影，尽管请求头只列出 `run_code`。迟到回复在消息获准成为 `user/message` 时，才把已继续的问题连同消息中的回答批次移入 `settled`：计时调用自己的结果记录的是超时，transcript 行无处可读用户最终的选择。排队的回复可在准入前取消，此时问题仍可回答。回复正文不含可读批次时，该调用以零答案结算；回复指向的调用已不在可回答集合中时不改变任何内容。

```ts type-equiv
/** `open` while the tool call may still return the answer; `continued` once the answer can only arrive as a new turn. */
type UserQuestionState = 'open' | 'continued'
```

```ts type-equiv
/** One unanswered timed `ask_user_question` call reconstructed from the Session log. */
interface PendingUserQuestion {
  readonly callId: ToolCallId
  readonly questions: readonly AskUserQuestionItem[]
  readonly state: UserQuestionState
}
```

```ts type-equiv
/**
 * One timed `ask_user_question` call and the answers it settled with: the
 * batch its own result carried when the user answered inside the window,
 * otherwise the batch its late reply carried, because that call's own result
 * recorded the timeout. A transcript row reads what the user finally answered
 * from here, and only a call listed here was a timed one.
 */
interface SettledUserQuestion {
  /** The settled call. */
  readonly callId: ToolCallId
  /** The recorded batch, one entry per question; empty when the late reply carried none. */
  readonly answers: readonly AskUserQuestionAnswerItem[]
}
```

```ts type-equiv
/**
 * Both halves of one Session's timed `ask_user_question` state, as every
 * Client reads them. A call made while the blocking legacy tool was in
 * effect appears in neither half.
 */
interface UserQuestionProjectionView {
  /** Calls that can still take an answer, in ask order. */
  readonly active: readonly PendingUserQuestion[]
  /** Calls an answer settled, in settlement order. */
  readonly settled: readonly SettledUserQuestion[]
}
```

开放中的问题只能通过 waterfall 回答。问题变为 `continued` 后，`answer` Remote 方法向所属 agent 排入一条用户消息，并在其空闲时唤醒它。消息的 source 为 `user-question-reply`，outcome 为 `answered`，正文是 `answer_to_pending_question` 载荷。开放或未知调用返回 `false`；回复仍在排队时的第二次提交以 `REPLY_QUEUED` 拒绝，Host 重启后也一样；遗漏或重复问题的回答批次以 `BAD_ANSWER` 拒绝。

收起 Client 面板不会发送内容。前台超时只结束工具等待。已继续的问题没有期限；在回复进入会话前，问题仍可回答。

Host 重启后，Session 重开时 Remote 层会恢复根 agent。之后的迟到回复会作为新一轮进入。

## 错误

`UserQuestionError` 继承 `HarnessError`，因此 `ctx.tools.execute()` 会保留 `{ name, code }`，用于面向模型的工具失败，如 `EMPTY_QUESTIONS`、`BAD_INTENT`、`NO_PROVIDER`、`ASK_ABORTED` 或 UI 侧取消。不是 `HarnessError` 的应答方失败会变为 `PROVIDER_ERROR`，保留原 message，原错误作为 `cause`；其他 `HarnessError` 保留自身的 `name` 与 `code`。

```ts type-equiv
/** Stable error taxonomy for user-questions failures. */
class UserQuestionError extends HarnessError {
  constructor(message: string, code: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'UserQuestionError'
  }
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxuserquestions--userquestionservice"></a>

### `ctx.userQuestions` — `UserQuestionService`

`ctx.userQuestions`: validation plus the scoped answerer waterfall.

```ts cordis-catalog
/**
 * Answer a continued question. The reply is steered into the agent as a
 * user message whose source names the call; that message is also the
 * record that closes the question in the projection.
 *
 * The only call this method can answer is one the projection lists as
 * `continued` on this Session, and it steers a user message into the running
 * turn, so it speaks for the person the Session runs for. A LiveShare reader
 * reaches it through the Session read role, which is safe only while an
 * approval question cannot become `continued`: the projection tracks only
 * calls made under the timed `ask_user_question` schema, and a call becomes
 * `continued` only by returning the pending result a timed wait produces (or,
 * for PTC, a pending dispatch) or by resume repair recording
 * `TOOL_OUTCOME_UNKNOWN` for a call the process never finished. Plan review
 * (`plan-review`) and the CUA approvals (`approval`) reach `ctx.userQuestions.ask`
 * without `callId` (and never through `askTimed`), so their result is a settled
 * answer, an abort, or a failure (including `ASK_TIMED_OUT`), never a pending
 * result, and they stay out of the projection. A future approval surface must
 * keep asking without `callId` / `askTimed`, or it must gain its own owner-only
 * gate; making an approval `continued` would make it answerable by a share
 * viewer.
 * @param agent - Live root agent for the owning Session.
 * @param callId - Continued question identity.
 * @param answer - Complete structured answer batch, one item per question of the call.
 * @returns Whether the question is still continued (`false` when this Session
 *   lists no such continued call, or its composition carries no Session
 *   projections); an accepted reply stays queued until the agent admits its
 *   user message.
 * @throws {UserQuestionError} `BAD_ANSWER` when the batch does not name each
 *   question of the call exactly once, or `REPLY_QUEUED` when a reply is
 *   already waiting for admission.
 */
@Remote answer(agent: Agent, callId: ToolCallId, answer: AskUserQuestionAnswer): boolean

/**
 * Observe and optionally hold a claim on a live Host question timeout. Closing the stream releases its claim.
 * @param agent - Live root agent owning the question.
 * @param timeoutId - Opaque timeout handle forwarded in `request.timeout.id`.
 * @param signal - Remote stream cancellation, including Client disconnect.
 * @returns Remaining duration while counting and `{ held: true }` when permanently held, or no frames once ended.
 */
@Remote({ mode: 'stream' }) async *attachTimeout(agent: Agent, timeoutId: QuestionTimeoutId, signal: AbortSignal): AsyncIterable<QuestionTimeoutEvent>

/**
 * Permanently cancel expiry for a pending question timeout so the Host waits indefinitely for the user's answer.
 * @param agent - Live root agent owning the question.
 * @param timeoutId - Opaque timeout handle forwarded in `request.timeout.id`.
 * @returns Whether the timeout was still open when held.
 */
@Remote holdTimeout(agent: Agent, timeoutId: QuestionTimeoutId): boolean

/**
 * Foreground wait whose first settlement the Client decides: the Client
 * rejects with `ASK_TIMED_OUT` when its countdown ends, and this method maps
 * that code to the pending result.
 * @param request - Questions, live owner agent, and abort signal.
 * @param callId - Tool call identity the Client card is keyed by.
 * @param timeoutMs - Positive foreground wait in milliseconds.
 * @returns The answer when it arrives inside the window, otherwise a pending
 *   result, also when no connected Client claimed the request by the deadline.
 * @throws {UserQuestionError} `BAD_TIMEOUT` for a non-integer, non-positive,
 *   or oversized wait.
 */
async askTimed( request: Omit<AskUserQuestionRequest, 'callId' | 'timeoutMs'> & { agent: Agent }, callId: ToolCallId, timeoutMs: number, ): Promise<TimedUserQuestionResult>

/**
 * Ask the scoped answerer waterfall and wait for the user's answer.
 *
 * When a caller supplies an agent, human interaction is valid only for the
 * exact live instance of an ordinary Session. Explicit subagent origin
 * rejects delegated callers; historical ordinary forks may retain parent
 * metadata and still ask normally.
 *
 * @param request Questions, owner agent, optional durable `callId`, optional blocking `timeoutMs`, and abort signal.
 * @returns The answer chosen or typed by the human.
 * @throws {UserQuestionError} code `ASK_ABORTED` when the supplied signal
 *   is already or becomes aborted, `ASK_TIMED_OUT` when a blocking `timeoutMs`
 *   expires before a Client holds or answers it, `BAD_TIMEOUT` when `timeoutMs`
 *   is not a positive platform timer, `CALLER_NOT_LIVE` when a supplied agent
 *   is not the registry's exact live instance, `DELEGATED_CALLER` when that
 *   live agent has subagent origin, or `PROVIDER_ERROR`, keeping the original
 *   message, when an answerer fails with a value that is not a `HarnessError`;
 *   a coded `HarnessError` from an answerer keeps its `name` and `code`.
 */
async ask(request: AskUserQuestionRequest): Promise<AskUserQuestionAnswer>
```

Types: [Agent](core.zh.md) · [ToolCallId](core.zh.md)

Source: [`packages/interaction/user-questions/src/index.ts`](../../packages/interaction/user-questions/src/index.ts)

<a id="user-questions-events"></a>

### `user-questions/*` events

<a id="user-questionsrequest--waterfall"></a>

#### `user-questions/request` — waterfall

Ask composed answerers for structured user input. Return an answer to claim the request or call `next()` to delegate. Scope-filtered dispatch (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent.

```ts cordis-catalog
/**
 * Ask composed answerers for structured user input. Return an answer to
 * claim the request or call `next()` to delegate. Scope-filtered dispatch
 * (`@deepseek-ai/dsh-scope`): agent-scoped listeners receive only that agent.
 * @param request - pending user-question request.
 * @mode waterfall
 */
'user-questions/request'( this: Scoped<Agent>, request: AskUserQuestionRequestEvent, next: () => Promise<AskUserQuestionAnswer>, ): Promise<AskUserQuestionAnswer>
```

Types: [Agent](core.zh.md) · [Scoped](scope.zh.md)

Source: [`packages/interaction/user-questions/src/types.ts`](../../packages/interaction/user-questions/src/types.ts)
<!-- END GENERATED cordis-surface -->
