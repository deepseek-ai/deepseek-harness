/**
 * Basic replay-aware compaction backend.
 *
 * @module @deepseek-ai/dsh-compaction-basic
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { CompactionEngine, ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { EpochHeader, Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError, errorChain, isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { LlmCallConfig, StreamChunk } from '@deepseek-ai/dsh-llm'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Agent, ModelSelection, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
// Type-only: makes the optional sibling service available to `ctx.get()`.
import type {} from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import { answeredRouteProjectionDefinition } from './answered-route.ts'
import type { AnsweredRoute } from './answered-route.ts'
import {
  resolveCompactSpec,
  resolveConfig,
  resolveQuoteTokens,
  resolveTargetPolicy,
  TargetPressureConfigError,
} from './config.ts'
import {
  assertNoActiveCompaction,
  compactSurfaceRegion,
  selectCompactableRange,
} from './region.ts'
import { fittedRequestCap } from './output-cap.ts'
import { isSummaryInputFailure, isSummarySizeFailure, summarizeWithLlm } from './summarizer.ts'
import type { SummarizationInput, SummaryResult, SummaryRoute } from './summarizer.ts'
import type {
  BasicCompactionConfig,
  ModelCompactPolicyConfig,
  ResolvedConfig,
} from './types.ts'

export type {
  BasicCompactionConfig,
  CompactionPolicyConfig,
  ModelCompactPolicyConfig,
  ResolvedCompactSpec,
  ResolvedConfig,
  ResolvedTargetPolicy,
} from './types.ts'

/** Detach a route that names both provider and model; any other value is no route. */
function completeRoute(route: { provider?: string; model?: string } | undefined): SummaryRoute | undefined {
  if (route?.provider === undefined || route.provider.length === 0
    || route.model === undefined || route.model.length === 0) return undefined
  return { provider: route.provider, model: route.model }
}

/**
 * The header a step on a newly selected route will request under, or undefined
 * when the selection keeps the latest durable route. The previous reasoning
 * effort never carries over; a previous output cap carries over only when the
 * caller set it, so the destination adapter materializes its own defaults.
 */
function switchedHeader(previous: EpochHeader | undefined, selection: Readonly<ModelSelection>): EpochHeader | undefined {
  if (previous === undefined || completeRoute(previous.config) === undefined) return undefined
  if (previous.config.provider === selection.provider && previous.config.model === selection.model) return undefined
  const config: LlmCallConfig = { ...previous.config, ...selection }
  if (selection.reasoningEffort === undefined) delete config.reasoningEffort
  if (previous.adapterDefaults?.maxTokens === true) delete config.maxTokens
  const header: EpochHeader = { ...previous, config }
  delete header.adapterDefaults
  return header
}

/** Replace a `max-tokens` finish at a lowered output cap with a context-overflow failure. */
async function * overflowOnCut(
  stream: AsyncIterable<StreamChunk>,
  maxTokens: number,
  configured: number,
): AsyncIterable<StreamChunk> {
  for await (const chunk of stream) {
    yield chunk.type === 'finish' && chunk.reason.kind === 'max-tokens'
      ? {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: CONTEXT_WINDOW_EXCEEDED_CODE,
            message: `The reply stopped at an output cap of ${maxTokens} tokens, lowered from ${configured} `
              + 'because the context window is nearly full.',
            cutAtMaxTokens: maxTokens,
          },
        },
      }
      : chunk
  }
}

/** Resolve the exact provider/model durably routed for the latest request. */
function routedTarget(session: Session): SummaryRoute | undefined {
  return completeRoute(session.requestHeader()?.config)
}

/**
 * Whether listeners registered through `ctx` receive the Agent's events: an
 * untagged context receives every Agent's, a scope-tagged one only those of
 * the Agents under its scope.
 */
function servesAgent(ctx: Context, agent: Agent): boolean {
  const scope = scopeOf(ctx)
  return scope === undefined || scopeChainOf(agent).includes(scope)
}

/**
 * Output tokens the routed request reserves, which the provider charges to the
 * same window as the prompt. The effective envelope's own cap wins; otherwise
 * the adapter's per-request default, which the adapter materializes when that
 * envelope omits one. No declared cap means no reservation.
 */
function reservedCompletionTokens(header: EpochHeader, defaultMaxTokens: number | undefined): number {
  return header.config.maxTokens ?? defaultMaxTokens ?? 0
}

/**
 * Resolve the route that summarizes the conversation and selects its policy
 * override. The route that last answered already accepted this history; the
 * latest header may name a route whose only request overflowed.
 * @param agent - supplies the latest header and the live fallback options.
 * @param answered - route recorded on the latest assistant message; `null` before the first one.
 * @returns the first complete route among `answered`, the latest header, and the agent options.
 */
function conversationTarget(
  agent: Agent,
  answered: AnsweredRoute,
): SummaryRoute | undefined {
  return completeRoute(answered ?? undefined) ?? routedTarget(agent.session) ?? completeRoute(agent.options)
}

/** Schemas of the policy fields shared by the default policy and exact model overrides. */
const policySchemas = {
  thresholdRatio: z.number(),
  headroomTokens: z.number().step(1).min(0),
  retainTail: z.boolean(),
  retainRatio: z.number(),
  retainTokens: z.number().step(1).min(0),
  quoteRatio: z.number(),
  quoteTokens: z.number().step(1).min(0),
  quoteBeforeSummary: z.boolean(),
  includeFailedToolCalls: z.boolean(),
  summarizationProvider: z.string(),
  summarizationModel: z.string(),
  maxTokens: z.number().step(1).min(1),
  minSummaryTokens: z.number().step(1).min(1),
  maxSummaryOmissions: z.number().step(1).min(0),
  summaryToolResultLimits: z.object({
    thresholdChars: z.number().step(1).min(1),
    headChars: z.number().step(1).min(0),
    tailChars: z.number().step(1).min(0),
  }),
  maxPressureFailures: z.number().step(1).min(1),
  maxOverflowRetries: z.number().step(1).min(0),
}

const modelPolicy: z<ModelCompactPolicyConfig> = z.object({
  provider: z.string().required(),
  model: z.string().required(),
  ...policySchemas,
})

/**
 * Dependency-light compaction backend using `ctx.tokenMeter` for pressure,
 * recent-dialogue budgets, cited source events, and summary-convergence pricing.
 *
 * `summarize()` is the sole subclass customization hook; the replay and durable
 * mutation strategy stays fixed so every pricing decision uses the singleton
 * token meter.
 */
export class BasicCompactionEngine extends CompactionEngine {
  static inject = ['llm', 'tokenMeter', 'sessions', 'sessionProjections']

  static Config: z<BasicCompactionConfig> = z.object({
    ...policySchemas,
    modelPolicies: z.array(modelPolicy),
    auto: z.boolean(),
  })

  /** Resolved and validated compaction configuration. */
  readonly config: ResolvedConfig

  private readonly warnedPressureConfigTargets = new Set<string>()
  private readonly overflowRetries = new WeakMap<Agent, number>()
  private readonly overflowAgents = new WeakMap<Session, Agent>()
  /** Consecutive failed step-boundary compactions per agent, counted for one routed provider/model. */
  private readonly pressureFailures = new WeakMap<Agent, { target: string; count: number }>()
  /** Registered at construction; `summarize()` awaits it, so no read precedes readiness. */
  private readonly answeredRoute: Promise<ProjectionHandle<AnsweredRoute>>

  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx)
    this.config = resolveConfig(config)
    this.answeredRoute = this.ctx.sessionProjections.register(answeredRouteProjectionDefinition)
    if (this.config.auto) this._registerAutomaticCompaction()
  }

  /** Fail plugin activation when the answered-route projection cannot register. */
  protected async [Service.init](): Promise<void> {
    await this.answeredRoute
  }

  /**
   * Register between-step pressure, model-switch pressure, and request-overflow
   * recovery. Pressure and overflow dispatch through `compactIfNeeded`; a model
   * switch prices the step's selected route at pre-step, before the claimed
   * input is committed to the step. All summaries use `summarize`.
   */
  private _registerAutomaticCompaction(): void {
    const { ctx } = this
    const logResult = (result: CompactionResult, trigger: string): void => {
      ctx.logger.info(
        `compaction (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, `
        + `~${result.shadowedTokenCount} tokens)`,
      )
    }

    ctx.on('agent/pre-step', async (
      { agent, signal, modelSelection },
      next,
    ): Promise<PreStepDecision> => {
      if (signal.aborted) return next()
      const switched = switchedHeader(agent.session.requestHeader(), modelSelection)
      if (switched !== undefined) {
        // The step's route is fixed here, and the claimed input is still
        // recoverable: a failure returns it to the queue instead of losing it
        // behind `step/start`. The previous route summarizes the history.
        try {
          const result = await this.compactPressure(agent, switched, signal, true)
          if (result !== null) logResult(result, 'model switch')
        } catch (error: unknown) {
          signal.throwIfAborted()
          const message = error instanceof Error ? error.message : String(error)
          throw new LlmError(
            `Cannot switch to ${modelSelection.provider}/${modelSelection.model}: context compaction failed: ${message}. `
            + 'The previous request model is preserved; retry or select a model with a larger context window.',
            'MODEL_SWITCH_COMPACTION_FAILED',
            { cause: error },
          )
        }
        return next()
      }
      try {
        const result = await this.compactIfNeeded(agent, 'pressure', signal)
        if (result !== null) logResult(result, 'step pressure')
      } catch (error: unknown) {
        if (error instanceof TargetPressureConfigError) {
          if (this.warnedPressureConfigTargets.has(error.targetKey)) return next()
          this.warnedPressureConfigTargets.add(error.targetKey)
        }
        const message = error instanceof Error ? error.message : String(error)
        ctx.logger.warn(`step compaction failed: ${message}; continuing the turn`)
      }
      return next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.overflowRetries.delete(agent)
    })
    // A successful response starts a fresh overflow-recovery sequence even
    // when tool calls continue the same turn into another request.
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return
      const agent = this.overflowAgents.get(session)
      if (agent !== undefined) this.overflowRetries.delete(agent)
    })

    // Overflow recoveries the session's current request has used, or `undefined` when none is left.
    const usedOverflowRetries = (session: Session): number | undefined => {
      const target = routedTarget(session)
      if (target === undefined) return undefined
      const agent = this.overflowAgents.get(session)
      const retries = agent === undefined ? 0 : this.overflowRetries.get(agent) ?? 0
      return retries < resolveTargetPolicy(this.config, target).maxOverflowRetries ? retries : undefined
    }

    // A request above the room its input leaves reaches its adapter with a
    // lower output cap. While the step has a recovery left and history to
    // compact, a reply cut at that cap ends as an overflow failure, which the
    // listener below recovers. `llm/stream` reaches every mounted instance, so
    // each one handles only the Agents whose events it receives.
    ctx.on('llm/stream', (options, next) => {
      const agent = isAgentLoopRequest(options) ? ctx.get('agents')?.currentInitiator() : undefined
      const session = options.sessionId === undefined || agent === undefined || !servesAgent(ctx, agent)
        ? undefined
        : ctx.sessions.get(options.sessionId)
      const contextWindow = session?.requestContext()?.contextWindow
      const configured = options.maxTokens
      if (session === undefined || contextWindow === undefined || configured === undefined) return next()
      const measurement = this.ctx.tokenMeter.measure(session)
      const maxTokens = fittedRequestCap(configured, contextWindow, measurement.totalTokens)
      if (maxTokens >= configured) return next()
      ctx.llm.lowerMaxTokens(options, maxTokens)
      return usedOverflowRetries(session) !== undefined
        && selectCompactableRange(session, measurement, 0, false) !== null
        ? overflowOnCut(next(), maxTokens, configured)
        : next()
    })

    ctx.on('agent/request-finish', async (
      { agent, reason, signal },
      next,
    ) => {
      if (reason.kind !== 'error' && reason.kind !== 'aborted') return next()
      const { failure } = reason
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE || signal.aborted) return next()
      this.overflowAgents.set(agent.session, agent)
      const retries = usedOverflowRetries(agent.session)
      if (retries === undefined) return next()
      // A reply cut at a lowered output cap is sent again once, whether or not the compaction succeeds.
      const cut = failure.cutAtMaxTokens !== undefined
      if (cut) this.overflowRetries.set(agent, retries + 1)

      const generation = agent.session.surface.replaceGeneration
      let result: CompactionResult | null
      try {
        result = await this.compactIfNeeded(agent, 'context-overflow', signal)
      } catch (recoveryError: unknown) {
        const message = recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
        // A model-free prune can land before later summary work fails. That
        // durable reduction is sufficient retry proof; do not discard it just
        // because the optional second phase threw. Cancellation still wins.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
        if (!signal.aborted && agent.session.surface.replaceGeneration > generation) {
          ctx.logger.warn(
            `context-overflow compaction failed after durable surface progress: ${message}; `
            + 'retrying from the replacement surface',
          )
          this.overflowRetries.set(agent, retries + 1)
          return { kind: 'retry' }
        }
        const unrecovered = cut ? 'sending the request again unchanged' : 'preserving the original request error'
        ctx.logger.warn(
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
          `context-overflow compaction failed: ${message}; ${signal.aborted
            ? 'cancellation prevents retry'
            : unrecovered}`,
        )
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while recovery is awaited.
        return cut && !signal.aborted ? { kind: 'retry' } : next()
      }
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while compaction is awaited.
      if (signal.aborted) return next()
      if (agent.session.surface.replaceGeneration <= generation) return cut ? { kind: 'retry' } : next()
      if (result !== null) logResult(result, 'context overflow recovery')
      this.overflowRetries.set(agent, retries + 1)
      return { kind: 'retry' }
    })
  }

  /**
   * Summarize the replayed conversation region through a direct one-shot
   * `ctx.llm.stream()` call whose prefix reuses the conversation's own system
   * prompt, tools, and messages so the provider's KV cache is not invalidated.
   * Without a configured summary target the call goes to the route recorded
   * on the latest assistant message, then the latest request header, then the
   * agent options. When that route fails for a reason other than the request's
   * input or cancellation, the call is repeated once on the model currently
   * selected for the next request, under that model's policy.
   * Override this sole hook for a template or remote summarizer.
   * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
   * @param agent - supplies the session history, fallback model, and session id.
   * @param signal - optional cancellation forwarded to the adapter.
   * @returns safe text summary blocks and the exact auxiliary call envelope and output.
   */
  protected async summarize(
    input: SummarizationInput,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<SummaryResult> {
    const target = conversationTarget(agent, (await this.answeredRoute).stateOf(agent.session))
    const config = target === undefined
      ? this.config
      : resolveTargetPolicy(this.config, target)
    try {
      return await summarizeWithLlm(this.ctx, config, input, agent, target, signal)
    } catch (error: unknown) {
      if (signal?.aborted === true || target === undefined
        || config.summarizationProvider.length > 0 || isSummaryInputFailure(error)) throw error
      const selected = completeRoute(agent.model.current())
      if (selected === undefined
        || (selected.provider === target.provider && selected.model === target.model)) throw error
      this.ctx.logger.warn(
        `compaction summary on ${target.provider}/${target.model} failed: ${errorChain(error)}; `
        + `retrying on the selected model ${selected.provider}/${selected.model}`,
      )
      return summarizeWithLlm(this.ctx, resolveTargetPolicy(this.config, selected), input, agent, selected, signal)
    }
  }

  /**
   * Compact for replayed step-boundary pressure or one provider-confirmed context
   * overflow. Both triggers price the latest durable routed request envelope;
   * overflow bypasses the normal threshold so it can force one useful balanced
   * reduction. Either way the answered history becomes one checkpoint. Pressure
   * leaves tool results no assistant message has followed after the checkpoint;
   * overflow recovery replaces them too.
   * @param agent - agent whose latest durable routed request is measured.
   * @param trigger - normal step-boundary pressure or context-overflow recovery.
   * @param signal - live turn cancellation signal forwarded to summarization.
   * @returns the latest summary compaction result, or `null` when no summary ran.
   */
  override async compactIfNeeded(
    agent: Agent,
    trigger: CompactionTrigger,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const header = agent.session.requestHeader()
    if (header === undefined || routedTarget(agent.session) === undefined) return null
    switch (trigger) {
      case 'pressure':
        return this.compactStepPressure(agent, header, signal)
      case 'context-overflow': {
        this.ctx.get('toolResultPruner')?.pruneSession(agent.session)
        const measurement = this.ctx.tokenMeter.measure(agent.session)
        const range = selectCompactableRange(agent.session, measurement, 0, false)
        if (range === null) return null
        return this.compactRegion(range.start, range.end, agent, signal)
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(trigger, 'compaction trigger')
    }
  }

  /**
   * Step-boundary pressure on the routed model. After `maxPressureFailures`
   * consecutive failures, or one failure because the summary request does not
   * fit the context window, only the model-free pass runs, until a compaction
   * commits or the route changes. A failed attempt counts even when its own
   * compaction committed.
   */
  private async compactStepPressure(
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
  ): Promise<CompactionResult | null> {
    const target = `${header.config.provider}/${header.config.model}`
    const recorded = this.pressureFailures.get(agent)
    const failures = recorded?.target === target ? recorded.count : 0
    const maxFailures = resolveTargetPolicy(this.config, header.config).maxPressureFailures
    try {
      return await this.compactPressure(agent, header, signal, false, failures >= maxFailures)
    } catch (error: unknown) {
      if (!(error instanceof TargetPressureConfigError) && !signal.aborted) {
        const tooLarge = isSummarySizeFailure(error)
        const count = tooLarge ? maxFailures : failures + 1
        this.pressureFailures.set(agent, { target, count })
        if (count >= maxFailures) {
          this.ctx.logger.warn(
            `step compaction is paused ${tooLarge
              ? 'because the summary request does not fit the context window'
              : `after ${count} consecutive failures`} `
            + 'until a compaction succeeds or the model changes',
          )
        }
      }
      throw error
    }
  }

  /**
   * Price the proposed header; switch checks require history below its
   * threshold, and a paused step stops after the model-free pass.
   */
  private async compactPressure(
    agent: Agent,
    header: EpochHeader,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
    summaryPaused = false,
  ): Promise<CompactionResult | null> {
    const target = header.config
    const policy = resolveTargetPolicy(this.config, target)
    const meter = this.ctx.tokenMeter
    let measurement = meter.measure(agent.session, header)
    const prune = this.ctx.get('toolResultPruner')
    const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    assertNoActiveCompaction(agent.session, 'automatic pressure compaction')
    const targetKey = `${target.provider}/${target.model}`
    if (info.context === undefined) {
      throw new TargetPressureConfigError(
        targetKey,
        `compaction-basic: no context capacity for ${targetKey}; `
        + 'configure contextWindow on that adapter model',
      )
    }
    const spec = resolveCompactSpec(
      policy,
      info.context.contextWindow,
      reservedCompletionTokens(header, info.defaultMaxTokens),
    )
    if (measurement.totalTokens < spec.thresholdTokens) return null

    // Once pressure qualifies, land the model-free pass before choosing a
    // summary range, then remeasure through the singleton replay fold.
    if (prune !== undefined) {
      prune.pruneSession(agent.session)
      measurement = meter.measure(agent.session, header)
    }
    if (measurement.totalTokens < spec.thresholdTokens) return null
    if (summaryPaused) return null

    const range = selectCompactableRange(agent.session, measurement, spec.retainTokens, true)
    if (range === null) {
      if (!requireBelowThreshold) return null
      throw new Error(
        'no safe compaction range can reduce context below threshold '
        + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
      )
    }
    const result = await this.compactRange(
      range.start,
      range.end,
      agent,
      {
        owner: 'current-turn',
        stability: 'whole-surface',
        quoteTokens: spec.quoteTokens,
        quoteBeforeSummary: spec.quoteBeforeSummary,
        includeFailedToolCalls: spec.includeFailedToolCalls,
        checkpointLimitTokens: spec.thresholdTokens - (measurement.totalTokens - range.tokens),
        maxSummaryOmissions: spec.maxSummaryOmissions,
        toolResultLimits: spec.summaryToolResultLimits,
      },
      signal,
    )
    measurement = meter.measure(agent.session, header)
    if (measurement.totalTokens < spec.thresholdTokens) return result

    throw /* plain-error: Both callers report any failure by its message; the model-switch caller supplies the code. */ new Error(
      'compaction still above threshold '
      + `(${measurement.totalTokens} estimated tokens >= threshold ${spec.thresholdTokens})`,
    )
  }

  /**
   * Compact one inclusive positional range from the agent-owned surface using
   * the effective token meter for all retention and shrink pricing.
   * @param start - inclusive first surface-node seq.
   * @param end - inclusive last surface-node seq.
   * @param agent - owner of the target session, used by the summarizer.
   * @param signal - optional summarization cancellation signal.
   * @returns the successful durable compaction result.
   */
  override async compactRegion(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    return this.compactRange(
      start,
      end,
      agent,
      {
        owner: 'current-turn',
        stability: 'whole-surface',
        ...this.routedBudgets(agent.session),
      },
      signal,
    )
  }

  /** Run one region transaction; a committed checkpoint ends a pause of step-boundary summaries. */
  private async compactRange(
    start: SessionSeq,
    end: SessionSeq,
    agent: Agent,
    options: Parameters<typeof compactSurfaceRegion>[5],
    signal?: AbortSignal,
  ): Promise<CompactionResult> {
    const result = await compactSurfaceRegion(
      this.regionDependencies(), agent.session, start, end, agent, options, signal,
    )
    this.pressureFailures.delete(agent)
    return result
  }

  /**
   * Force one useful idle-session compaction below the pressure threshold, and
   * resolve only after its standalone marker pair is durably checkpointed. Tool
   * results no assistant message has followed stay after the checkpoint.
   * @param agent - idle agent whose next-turn admission this call reserves.
   * @param signal - cancellation scoped to this compaction request.
   * @param sourceCommandId - initiating command identity for presentation correlation.
   * @returns the committed result, or `null` when no safe useful range exists.
   */
  override compactNow(
    agent: Agent,
    signal: AbortSignal,
    sourceCommandId?: CommandId,
  ): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    try {
      return agent.runMaintenance(async (agentSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        try {
          operationSignal.throwIfAborted()
          const range = selectCompactableRange(
            agent.session,
            this.ctx.tokenMeter.measure(agent.session),
            0,
            true,
          )
          if (range === null) {
            assertNoActiveCompaction(agent.session, 'manual compaction')
            return null
          }
          return await this.compactRange(
            range.start,
            range.end,
            agent,
            {
              owner: null,
              stability: 'selected-span',
              ...this.routedBudgets(agent.session),
              ...sourceCommandId === undefined ? {} : { sourceCommandId },
              flush: async () => {
                await this.ctx.sessions.flush(agent.session)
              },
            },
            operationSignal,
          )
        } catch (error: unknown) {
          if (agentSignal.aborted && operationSignal.reason === agentSignal.reason) {
            throw new ManualCompactionError(
              'cancelled',
              'manual compaction was cancelled',
              { cause: error },
            )
          }
          operationSignal.throwIfAborted()
          throw error
        }
      })
    } catch (error: unknown) {
      throw new ManualCompactionError(
        'busy',
        'manual compaction requires an idle agent with no waking queued work',
        { cause: error },
      )
    }
  }

  /** Recent-dialogue settings and summary retry limits under the latest routed request's policy and context window. */
  private routedBudgets(session: Session): Pick<
    Parameters<typeof compactSurfaceRegion>[5],
    'quoteTokens' | 'quoteBeforeSummary' | 'includeFailedToolCalls' | 'maxSummaryOmissions' | 'toolResultLimits'
  > {
    const target = routedTarget(session)
    const policy = target === undefined ? this.config : resolveTargetPolicy(this.config, target)
    return {
      quoteTokens: resolveQuoteTokens(policy, session.requestContext()?.contextWindow),
      quoteBeforeSummary: policy.quoteBeforeSummary,
      includeFailedToolCalls: policy.includeFailedToolCalls,
      maxSummaryOmissions: policy.maxSummaryOmissions,
      toolResultLimits: policy.summaryToolResultLimits,
    }
  }

  /** Bind the effective token meter and dynamically dispatched summarizer hook. */
  private regionDependencies(): Parameters<typeof compactSurfaceRegion>[0] {
    return {
      meter: this.ctx.tokenMeter,
      fileText: ref => this.ctx.llm.fileRequestText(ref),
      summarize: (input, owner, abort) => this.summarize(input, owner, abort),
      recover: (error, agent, sourceEventSeqs, signal) => this.ctx.waterfall('compaction/summary-error', {
        session: agent.session,
        sourceEventSeqs,
        error,
        ...signal === undefined ? {} : { signal },
      }, () => false),
      shorten: (content, limits) => this.ctx.get('toolResultPruner')?.pruneContent(content, limits) ?? null,
    }
  }
}

export default BasicCompactionEngine
