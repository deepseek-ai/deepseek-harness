/** Tool definitions and invocation data shared by tool registries. @module */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { HOST_UNAVAILABLE, HOST_UNSUPPORTED, TOOL_CONTEXT_UNAVAILABLE } from './error-codes.ts'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ToolCallId, ContentBlock, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { PromptSectionOrderName } from '@deepseek-ai/dsh-system-prompt'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { JsonSchemaNode } from './json-schema.ts'
import type { ToolCallView, ToolResultView } from './presentation.ts'
import type { ToolStep } from './step.ts'

/** Reserved model-facing program transport name. */
export const RUN_CODE_NAME = 'run_code'
declare const toolExecutionTokenBrand: unique symbol

/** Tool-owned canonical output contract used after the body returns a JSON value. */
export interface ToolOutputDefinition {
  /** Raw supported JSON Schema enforced against every successful canonical value. */
  readonly schema: JsonSchemaNode
  /** Pure projection from validated arguments and value to Native/model content. */
  render(args: unknown, value: JsonValue): ContentBlock[]
  /** Pure replayable presentation projection for native and nested calls. */
  presentationMeta?(args: unknown, value: JsonValue): JsonValue
}

/**
 * Literal system prompt section that `ctx.tools.register()` registers with a
 * tool and renders only while the viewing scope's registrations resolve the
 * tool's definition. Under the shipped Native and PTC roots that is while the
 * scope can call the tool directly or in programs, so a restriction or a
 * nearer same-name definition hides it. It keeps the prompt text that existing
 * tools had; adding guidance is discouraged, and a new tool puts what the
 * model needs into its description and parameter descriptions
 * ([rationale](../../../../.agents/notes/archived/architecture/2026-11-19-composable-tool-registries.md)).
 */
export interface ToolGuidance {
  /**
   * Section name, `tool:<name>` by default. Tools naming the same section
   * share one section and must declare the same guidance; otherwise the
   * latest registration in the nearest registering scope decides it.
   */
  readonly section?: string
  /** Named section placement. */
  readonly order: PromptSectionOrderName
  /**
   * Section text, or a provider called with the names of the section's tools
   * whose definitions the viewing scope's registrations resolve, in name order.
   */
  readonly text: string | ((available: readonly string[]) => string)
  /** Notice for Sessions that saw the section once no registration of it remains. */
  readonly retirement?: string
}

/** A registered tool: its schema plus the execution function. */
export interface ToolDefinition extends ToolSchema {
  /** Mandatory canonical output declaration. */
  readonly output: ToolOutputDefinition
  /**
   * Run one accepted call and return only its canonical lossless-JSON value.
   * Async work must observe or forward `exec.signal` and settle only after its
   * owned work reaches quiescence. The executor preserves caller cancellation
   * through around-dispatch signal replacement and does not abandon this
   * promise, but it cannot hard-kill same-process code.
   * @param args - losslessly snapshotted, frozen model arguments.
   * @param exec - execution identity, cancellation signal, and context deferral.
   * @returns the canonical value declared by `output.schema`.
   */
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
  /**
   * Install execution-prepared content before `tools/post-execute` policies.
   * The callback is captured when the call starts and runs once for a
   * normalized outcome entering post-execute. Policy replacements remain
   * authoritative; pipeline failures that bypass post-execute skip projection.
   * @param exec - immutable execution identity and arguments.
   * @param result - normalized result before post-execute policy.
   * @returns replacement content, or undefined to preserve the renderer output.
   */
  projectContent?(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): ContentBlock[] | undefined
  /**
   * Synchronous last-mile transform for model-facing content. The executor
   * snapshots this callback when execution starts and invokes it exactly once
   * for every normalized outcome, including pipeline failures that bypass
   * `tools/post-execute`, immediately before lossless materialization.
   * Returning `undefined` preserves the content; every other result field
   * remains executor-owned. The callback must be total and must not throw.
   * @param exec - immutable execution identity and arguments.
   * @param result - complete normalized outcome before materialization.
   * @returns replacement content, or `undefined` to preserve it.
   */
  finalizeContent?(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): ContentBlock[] | undefined
  /**
   * Cooperative tool-call timeout budget in milliseconds. Omit for no deadline.
   * Enforced by `@deepseek-ai/dsh-tool-call-timeout-policy` (a `tools/execute` wrapper); it
   * is NEVER sent to the model — `projectToolSchema()` keeps only name/description/
   * parameters. Declaring it asserts this tool forwards `exec.signal` to a
   * cooperative implementation that can reach quiescence when the signal aborts.
   */
  timeoutMs?: number
  /**
   * Existing system prompt guidance that `ctx.tools.register()` shows only
   * while the viewing scope's registrations resolve this definition; not for
   * new tools, which describe themselves in their schema. Registries other
   * than `ctx.tools` ignore it.
   */
  readonly guidance?: ToolGuidance
  /**
   * How `execute` relates to the machine a call runs on. Omitted: the tool
   * runs only on the local host, and a call that targets another
   * host fails as `HOST_UNSUPPORTED` before policy. `'bound'`:
   * the tool runs on the host each call targets and reads it from
   * `exec.host`. `'explicit'`: the tool takes hosts in its own
   * arguments. `'independent'`: a call takes no target machine, because the
   * tool's effect does not depend on one, such as a planning, question or web
   * tool, or because the tool finds the machine it reads on its own. Calls to
   * `'explicit'` and `'independent'` tools never target a host, so
   * they run under any host selection and their `resolveHost`
   * is not called. The declaration describes `execute`, so a copy that
   * replaces `execute` declares the mode of its own body.
   */
  readonly host?: ToolHostMode
  /**
   * The definition a host registry derived this entry from, such as
   * a copy it offers on an execution host. A consumer that recognizes
   * its own entry, such as a PTC root's prompt sections, follows this chain.
   */
  readonly origin?: ToolDefinition
  /**
   * Whether nested PTC calls to this tool inherit the enclosing program's
   * approved sandbox escalation via `exec.parent`. Only tools that forward
   * `exec.parent` to `ctx.sandboxPolicy.resolve()` set this, allowing PTC
   * registries to omit `sandbox_permissions` and `justification` from their
   * nested bindings while leaving unrelated tool schemas untouched.
   */
  readonly inheritsParentSandbox?: boolean
  /**
   * Return the execution target of one call: its host and working
   * directory there. Set by the host registry that offers the entry,
   * not by the tool. Preparation calls it once for a root call, after the
   * arguments are snapshotted, and binds the returned target to the execution
   * before `tools/pre-execute`; a program call inherits its parent's target
   * instead. A throw refuses the call before policy.
   * @param args - snapshotted call arguments.
   * @param exec - the call's identity, Agent, and model step.
   * @returns the target, or undefined for the local host.
   */
  resolveHost?(args: unknown, exec: Readonly<ToolExecutionInput>): ToolHostTarget | undefined
  /**
   * Pure synchronous classifier for overlap with sibling tool calls. Only
   * `true` opts in; omission, exceptions, non-`true` returns, and invalid
   * `defineTool` arguments are exclusive. This metadata is never model-visible.
   *
   * Opted-in executions must not mutate parent-owned state. Shared state must
   * tolerate concurrent dispatch; recorder races are permitted only when they
   * commute or fail closed. See the
   * [parallel-tool-call Agent Note](../../../../.agents/notes/implemented/feature/2026-07-10-parallel-tool-call-execution.md)
   * for the full contract.
   * @param args - parsed arguments; `defineTool` validates before calling.
   * @returns Whether this call may join a parallel group.
   */
  isConcurrencySafe?(args: unknown): boolean
  /**
   * Optional: how to present the PENDING state of one call in a UI, derived from
   * the call's `args` (parsed arguments, `unknown` — the tool validates/narrows
   * its own input). Returns a {@link ToolCallView} (a `card`-tagged render intent),
   * or `undefined` (or omit the method) to fall back to a generic presentation
   * (title = tool name, raw args as input). Pure and side-effect-free: a UI may
   * call it during live streaming AND a session-log replay, so it must depend
   * only on `args`.
   */
  presentCall?(args: unknown): ToolCallView | undefined
  /**
   * Optional: how to present the COMPLETED state, given the same `args` and the
   * durable result projection (`content`, failure state, and optional `meta`). Returns a
   * {@link ToolResultView}, or `undefined` (or omit the method) to keep the
   * pending title and render the raw result content. Pure and side-effect-free
   * for the same replay reason.
   */
  presentResult?(args: unknown, result: ToolResult): ToolResultView | undefined
}

/**
 * A tool name resolves to more than one candidate in the scope that decides it,
 * or a registry inclusion reaches the registry that is being queried.
 */
export class ToolCompositionError extends HarnessError {
  /**
   * @param message - names the ambiguous tool or the inclusion cycle.
   */
  constructor(message: string) {
    super(message, 'INVALID_TOOL_COMPOSITION')
    this.name = 'ToolCompositionError'
  }
}

/** How a tool relates to the machine a call runs on; see {@link ToolDefinition.host}. */
export type ToolHostMode = 'bound' | 'explicit' | 'independent'

/** The completed outcome handed to {@link ToolDefinition.presentResult}. */
export interface ToolResult {
  /** The final model-facing content (or the rendered error text on failure). */
  content: ContentBlock[]
  /** Whether the call failed. */
  isError: boolean
  /**
   * The tool-private presentation payload projected by its output declaration.
   * It is persisted on `tool/result` or `tool/ptc-dispatch` for Host presenters
   * and Client renderers to narrow independently. Absent when the tool
   * declared no projector.
   */
  meta?: JsonValue
}

/**
 * Non-local execution host of a tool call, as named by the registry
 * that offers tools on it. The local host has no id.
 */
export type ToolHostId = Branded<'ToolHostId'>

/** Where one tool call runs: a non-local host and the directory there that relative paths resolve against. */
export interface ToolHostTarget {
  readonly id: ToolHostId
  /** Absolute directory on the host; undefined uses the host's default directory. */
  readonly cwd?: string
}

/** A call targets a non-local host that its tool does not support. */
export class HostUnsupportedError extends HarnessError {
  /**
   * @param toolName - called tool.
   * @param host - host the call targets.
   */
  constructor(readonly toolName: string, readonly host: ToolHostId) {
    super(`tool "${toolName}" runs only on the local host, but this call targets host "${host}"; switch back to the local host or use a tool that supports execution hosts`, HOST_UNSUPPORTED)
    this.name = 'HostUnsupportedError'
  }
}

/** A call targets a non-local host, but no execution host registry is loaded to run it. */
export class HostUnavailableError extends HarnessError {
  /** @param host - host the call targets. */
  constructor(readonly host: ToolHostId) {
    super(`host "${host}" is unavailable: no execution host registry is loaded`, HOST_UNAVAILABLE)
    this.name = 'HostUnavailableError'
  }
}

/** Opaque call identity that permits correlation without exposing mutable execution state. */
export type ToolExecutionToken = symbol & { readonly [toolExecutionTokenBrand]: true }

/**
 * Parsed input to the shared invocation pipeline. The pipeline
 * adds its own token to form a {@link ToolExecution};
 * callers do not choose that token.
 */
export interface ToolExecutionInput {
  readonly callId: ToolCallId
  /**
   * Root model-requested call owning this execution tree. Callers omit it for
   * a root execution; nested dispatchers propagate the enclosing value.
   */
  readonly rootCallId?: ToolCallId
  readonly name: string
  /** Binding-time tool schema for a PTC inner call; frozen by its producer and never logged. */
  readonly schema?: ToolSchema
  /** Losslessly JSON-serializable parsed arguments (tools validate their own schema). */
  readonly arguments: unknown
  /** The agent on whose behalf the call runs (set by the agent loop). */
  readonly agent?: Agent
  /**
   * Model step whose declarations admit this call and its nested program calls.
   * A call outside a model step omits it and resolves the registry's current entries.
   */
  readonly toolStep?: ToolStep
  /**
   * The enclosing program execution, when one exists. A PTC registry sets this
   * on program calls from that execution, so commit-style observers can wait
   * for the outer program outcome without receiving its live mutable execution.
   * Presence also marks the call as a program call rather than a model-direct
   * call: `ctx.tools.execute()` runs only model-direct calls, and one naming a
   * tool that the selected root offers only inside programs fails as
   * `UNKNOWN_TOOL` before the policy pipeline.
   */
  readonly parent?: ToolCallParent
  /** Required caller-owned cancellation for this invocation. */
  readonly signal: AbortSignal
}

/**
 * The program execution a nested call runs under, carried by its
 * {@link ToolExecutionInput.parent}: the token that identifies the enclosing
 * execution, and the target that execution was prepared with, which the nested
 * call inherits. Undefined `host` means the enclosing call runs on this
 * machine, so the nested call stays here.
 */
export interface ToolCallParent {
  /** Opaque identity of the enclosing execution, for correlation only. */
  readonly token: ToolExecutionToken
  /** Target the enclosing execution was prepared with; undefined for the local host. */
  readonly host: ToolHostTarget | undefined
}

/**
 * Scheduling mode for one pending call. `parallel` may overlap with siblings;
 * `exclusive` runs alone and forms an ordering barrier.
 */
export type ToolExecutionMode =
  | { kind: 'parallel' }
  | { kind: 'exclusive' }

/**
 * One pending tool call inside the executor pipeline. Parsed arguments cross
 * one lossless-JSON materialization boundary before policy and are deep-frozen;
 * call identity, the caller signal, and the executor-assigned {@link token} are
 * readonly. The executor freezes the complete object before `tools/result`
 * observers run.
 */
export interface ToolExecution extends ToolExecutionInput {
  /** Root model-requested call, resolved for every root and nested execution. */
  readonly rootCallId: ToolCallId
  /** Executor-assigned identity shared with nested calls only as their opaque `parent` token. */
  readonly token: ToolExecutionToken
  /**
   * The definition the registry resolved for this call, captured before policy
   * runs. Absent when no visible definition has the name or when the call's
   * model step declared a different definition; that call fails as
   * `UNKNOWN_TOOL`. Dispatch runs exactly this definition: when the registry
   * no longer offers it as dispatch starts, the call fails as `UNKNOWN_TOOL`.
   */
  readonly definition?: ToolDefinition
  /**
   * Target this call runs on; undefined for the local host. Fixed
   * before `tools/pre-execute`, so policy, approval, the tool body, and result
   * observers read the same value.
   */
  readonly host?: ToolHostTarget
}

/**
 * Around-dispatch view of a {@link ToolExecution}. A `tools/execute` wrapper
 * may replace the signal for its delegated lifetime, but it cannot remove it.
 * The executor fuses every replacement with the captured caller signal.
 */
export interface ToolDispatchExecution extends Omit<ToolExecution, 'signal'> {
  /** Cancellation signal visible to the next wrapper or tool body. */
  signal: AbortSignal
}

/**
 * Runtime context handed to a tool implementation after the executor has
 * accepted a {@link ToolExecution}. {@link deferContext} attaches context to
 * this execution's own result — a composite tool ferries nested-dispatch
 * context back to the outer result, and a leaf tool may mint a fresh
 * plugin-sourced instruction; the loop appends it only after the
 * `tool/result`.
 */
export interface ToolRunContext extends ToolExecution {
  /**
   * Defer one context — typically a nested-dispatch context ferried by a
   * composite tool, or a fresh plugin-sourced instruction — until this tool's
   * final result reaches the agent loop. Contexts retain their individual
   * source and metadata and are emitted in call order.
   */
  deferContext(context: UserMessage): void
  /**
   * Mark a successful final result as terminal for the current agent turn.
   * The marker rides this execution's own result (`concludesTurn` exists only
   * on {@link ToolExecutionSuccess}); a composite that dispatches nested
   * calls forwards it from the nested result, exactly like
   * `additionalContexts`, so only an authoritative nested success can
   * conclude the enclosing run.
   */
  concludeTurn(): void
}

/** Canonical error code for cancellation after a tool body was invoked. */
export const TOOL_ABORTED = 'ABORTED'

/** Canonical error code for cancellation before a tool body was invoked. */
export const TOOL_ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH'

/** Structured error metadata for a failed tool call (alongside the model-facing text). */
export interface ToolErrorInfo {
  name: string
  code: string
  /** Optional raw user-facing detail; durable projections preserve it but model-facing content does not include it. */
  reason?: string
}

/** Canonical failure detail; internal routing information remains optional. */
export interface ToolFailure {
  /** Human-readable failure message without the Native `Error: ` envelope. */
  message: string
  /** Internal error class/code used by policy and durable diagnostics. */
  info?: ToolErrorInfo
}

/**
 * Thrown (internally) when a call names no definition its caller may execute.
 * Extends {@link HarnessError} (`code: 'UNKNOWN_TOOL'`) so an unknown-tool
 * failure is as routable as a tool-thrown one — retry/sandbox/replay code can
 * distinguish it from a tool body's own error.
 */
export class ToolNotFoundError extends HarnessError {
  /**
   * @param toolName - the name the caller asked for.
   * @param callable - the entries the caller can call directly, which the message
   *   lists; given when the name is a tool the caller can reach only from those
   *   entries, such as a program binding, and omitted otherwise. An empty list
   *   adds nothing to the message.
   */
  constructor(toolName: string, callable: readonly string[] = []) {
    super(
      callable.length === 0
        ? `unknown tool "${toolName}"`
        : `unknown tool "${toolName}"; tools you can call directly: ${callable.join(', ')}`,
      'UNKNOWN_TOOL',
    )
    this.name = 'ToolNotFoundError'
  }
}

/**
 * Thrown by a tool body when its composition or call lacks context the tool
 * requires, such as a calling Agent, an injected service, or an open turn.
 * The failure is not an argument the model can correct; `message` names the
 * missing context.
 */
export class ToolContextUnavailableError extends HarnessError {
  /**
   * @param message - names the tool and the missing context.
   * @param options - standard `cause` chaining.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, TOOL_CONTEXT_UNAVAILABLE, options)
    this.name = 'ToolContextUnavailableError'
  }
}

/** Thrown when a tool body or post-policy value violates its declared output. */
export class ToolOutputError extends HarnessError {
  /** Schema/value violations in validation order. */
  readonly violations: string[]

  constructor(toolName: string, violations: string[]) {
    super(`tool "${toolName}" returned invalid output: ${violations.join('; ')}`, 'INVALID_TOOL_OUTPUT')
    this.name = 'ToolOutputError'
    this.violations = violations
  }
}

/** Successful canonical tool execution, including its Native/model projection. */
export interface ToolExecutionSuccess {
  readonly isError: false
  /** Execution-local canonical value; deliberately omitted from durable events. */
  readonly value: JsonValue
  readonly content: ContentBlock[]
  readonly error?: never
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  /** The agent loop stops after committing this successful result batch. */
  readonly concludesTurn?: true
}

/** Failed canonical tool execution; failures never carry a successful value. */
export interface ToolExecutionFailure {
  readonly isError: true
  readonly error: ToolFailure
  readonly value?: never
  readonly content: ContentBlock[]
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  readonly concludesTurn?: never
}

/** The discriminated, execution-local outcome of one tool call. */
export type ToolExecutionResult = ToolExecutionSuccess | ToolExecutionFailure

/**
 * Pre-dispatch decision. `allow` runs the call; `deny` materializes its
 * model-facing reason and optional structured error identity; `cancel` selects
 * the canonical cancellation result without presenting a policy denial; `ask`
 * runs only after an approval service returns `allowed-once` and otherwise
 * denies; its `reason` is the audited approval reason and its optional
 * `displayReason` is the localized prompt text. Input rewriting is excluded because arguments are already logged and
 * presented.
 */
export type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string; info?: ToolErrorInfo }
  | { kind: 'cancel' }
  | { kind: 'ask'; reason?: string; displayReason?: { readonly en: string; readonly [locale: string]: string } }

/**
 * Post-dispatch decision: accept, replace one projection, attach context for the
 * next request, or block by turning corrective feedback into an error result
 * whose optional `info` is its structured error identity.
 */
export type PostToolDecision =
  | { kind: 'accept'; content?: ContentBlock[]; value?: never; additionalContexts?: UserMessage[] }
  | { kind: 'accept'; value: JsonValue; content?: never; additionalContexts?: UserMessage[] }
  | { kind: 'block'; feedback: ContentBlock[]; info?: ToolErrorInfo; additionalContexts?: UserMessage[] }

/**
 * Per-scope filter over inherited tools: global and ancestor registrations,
 * including entries an ancestor includes from another registry. Restrictions
 * intersect and do not affect the restricting scope's own contributions.
 */
export interface ToolRestriction {
  /** Inherited tool names that stay visible; every other inherited tool is removed. */
  readonly allow?: readonly string[]
  /** Inherited tool names removed from visibility; a name nothing offers is accepted. */
  readonly deny?: readonly string[]
}

/**
 * A monotonic execution guard evaluated after every `tools/pre-execute`
 * listener and before the tool body. Returning a reason denies the call;
 * returning `undefined` leaves it unchanged. Because guards have no allow
 * result, listener ordering cannot turn a denial back into permission.
 * @param execution - the identity-protected call after extensible pre-execute policy completed.
 * @returns a final denial reason, a denial with structured error identity, or `undefined` to leave the call allowed.
 */
export type ToolGuard = (execution: Readonly<ToolExecution>) => string | ToolGuardDenial | undefined

/** A guard denial: the model-facing reason and optional structured error identity recorded on the result. */
export interface ToolGuardDenial {
  /** Model-facing reason rendered as the failed call's content. */
  readonly reason: string
  /** Structured error identity persisted beside the reason. */
  readonly info?: ToolErrorInfo
}
