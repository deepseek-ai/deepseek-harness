/**
 * Auto mode: the current-session `auto` permission preset. Before the tool
 * calls of each model response run, a review model judges all of them
 * together from the agent's conversation; if it denies any call, none runs.
 * A response whose calls are all safe runs without a review. When the review
 * can't produce a verdict, the user is asked; when nobody can be asked, the
 * calls fail. Inner `run_code` calls are covered by the outer call's review.
 *
 * @module @deepseek-ai/dsh-experimental-auto-review
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'auto-review': true
  }
}

import { Context, FiberState, type Volatile } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { CONTEXT_WINDOW_EXCEEDED_CODE, type Message, type ToolCallBlock } from '@deepseek-ai/dsh-llm'
import { AUTO_PRESET } from '@deepseek-ai/dsh-permission-presets'
import type { Session } from '@deepseek-ai/dsh-session'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { PreToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { compactContext } from './compact.ts'
import { neededSeqsOf, resolveCompactionSpan, resolveTranscriptNodes, SessionEventCache } from './context.ts'
import {
  compactionChainOf,
  factsProjection,
  hasClearableToolResults,
  PERSON_SPEAKERS,
  reviewProjection,
  type AutoReviewFacts,
} from './facts.ts'
import { failurePrompt } from './locales.ts'
import { judgingRulesFor, type JudgingRules } from './policy.ts'
import { buildCompactionRequest, buildReviewRequest, toolCallsOf } from './request.ts'
import { noRouteFailure, resolveRoute, review } from './review.ts'
import { allCallsSafe } from './safe-calls.ts'
import { deniedDecision, failedDecision, STREAK_NOTE_AT, stoppedDecision, userRejectedDecision, type DeniedCall } from './texts.ts'
import type { AutoReviewFailure, AutoReviewRecord, AutoReviewRoute } from './types.ts'

export type * from './types.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'experimental-auto-review'
/** Host services required before Auto may be advertised. */
export const inject = ['approval', 'llm', 'permissionPresets', 'sessionProjections', 'sessions', 'tools']

/** Preset live Auto Sessions move to when the plugin is removed while the application runs. */
const REMOVAL_PRESET = 'workspace-write'
/** Preset for a Session that cannot narrow its sandbox to {@link REMOVAL_PRESET}. */
const FALLBACK_PRESET = 'danger-full-access'

/** A fixed review route: provider, model and optional reasoning effort. */
const routeSchema = z.object({
  provider: z.string().min(1).required(),
  model: z.string().min(1).required(),
  reasoningEffort: z.string().min(1),
})

/** A configured route as the schema reads it; an omitted effort reads back as undefined. */
interface ConfiguredRoute {
  /** Registered LLM provider id. */
  provider: string
  /** Model id within that provider. */
  model: string
  /** Reasoning effort id; omit for the model's default. */
  reasoningEffort?: string | undefined
}

/** Plugin config. */
export interface Config {
  /** Fixed review route; `null` or absent follows each Session's model with the adapter's default effort. */
  model: Volatile<ConfiguredRoute | null | undefined>
  /** Let a response whose calls are all safe run without a review. */
  safeCalls: Volatile<boolean>
  /**
   * Leave tool results out of each review request, which the review policy then does not describe. While it is off, a
   * request that exceeds the review model's context window records a `context-fallback` event purging earlier tool
   * results for this retry and future requests.
   */
  omitToolResults: Volatile<boolean>
}

/** Config schema; every field applies at the next review without a restart. */
export const Config = z.object({
  model: z.union([routeSchema, z.const(null)]).volatile(),
  safeCalls: z.boolean().default(true).volatile(),
  omitToolResults: z.boolean().default(false).volatile(),
})

/** The configured fixed route without an absent effort, or null to follow the Session. */
function configuredRoute(value: ConfiguredRoute | null | undefined): AutoReviewRoute | null {
  if (value === null || value === undefined) return null
  const effort = value.reasoningEffort
  return { provider: value.provider, model: value.model, ...effort === undefined ? {} : { reasoningEffort: effort } }
}

/** How every call of one response proceeds. */
type ResponseDecision =
  | { readonly kind: 'run' }
  | { readonly kind: 'cancel' }
  /** `position` is the call's 1-based position in its response. */
  | { readonly kind: 'reject'; readonly decide: (callId: string, position: number) => PreToolDecision }

/** A response decision, or a technical failure that the user is asked about once. */
type ReviewOutcome = ResponseDecision | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }

/** Append one Auto mode fact to the reviewed Session. */
function record(session: Session, data: AutoReviewRecord): void {
  appendPluginRecord(session, 'plugin:auto-review/review', data)
}

/** The current assistant message holding a root call, searched from the newest. */
function responseOf(history: readonly Message[], callId: string): Message | undefined {
  return history.findLast(message => message.role === 'assistant' && toolCallsOf(message).some(call => call.id === callId))
}

/**
 * Responses in a row before `reviewed`, since the latest message from a
 * person, whose every call Auto mode rejected or stopped. Responses without
 * calls are skipped; any other result ends the run.
 */
function priorRejections(history: readonly Message[], facts: AutoReviewFacts, reviewed: Message): number {
  const results = new Map<string, string | undefined>()
  let responses: ToolCallBlock[][] = []
  for (const message of history) {
    if (message === reviewed) break
    switch (message.role) {
      case 'tool':
        results.set(message.toolCallId, facts.codes[message.id])
        break
      case 'user':
        if (PERSON_SPEAKERS.has(facts.speakers[message.id] ?? 'host')) responses = []
        break
      case 'assistant': {
        const calls = toolCallsOf(message)
        if (calls.length > 0) responses.push(calls)
        break
      }
      default:
        break
    }
  }
  let streak = 0
  for (const calls of responses.toReversed()) {
    const rejected = calls.every((call) => {
      const code = results.get(call.id)
      return code === 'AUTO_REVIEW_DENIED' || code === 'AUTO_REVIEW_STOPPED'
    })
    if (!rejected) break
    streak++
  }
  return streak
}

/** Install the Auto preset and its review gate; preserve Session selection on application shutdown. */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // Retain injected services while this context drains on disposal.
  const { permissionPresets, approval, sessions } = ctx
  const logger = ctx.logger('auto-review')
  for (const preset of [REMOVAL_PRESET, FALLBACK_PRESET]) {
    if (!permissionPresets.names.includes(preset)) {
      throw new Error(`auto-review: the permission preset "${preset}" must be configured; Auto Sessions move to it when this plugin is removed`)
    }
  }
  const facts: ProjectionHandle<AutoReviewFacts> = await ctx.sessionProjections.register(factsProjection)
  await ctx.sessionProjections.register(reviewProjection)

  let accepting = true
  const lifecycle = new AbortController()
  /** Read live abort state across awaits. */
  const closed = (): boolean => lifecycle.signal.aborted
  const active = new Set<Promise<unknown>>()
  /** One decision per response, keyed by Session id and assistant message id; cleared when its step ends. */
  const responses = new Map<string, Promise<ResponseDecision>>()
  /** Discardable in-memory event cache for live Auto Sessions; missing seqs backfill via `readEvents()`. */
  const eventCache = new SessionEventCache()

  /**
   * Ensure every main compaction in the Session's blockchain has a matching
   * durable `plugin:auto-review/compaction` summary, processing uncovered
   * compactions sequentially in order. Spans without trusted messages carry the
   * previous summary forward without a model call.
   */
  async function catchUpCompactions(
    session: Session,
    route: AutoReviewRoute,
    judgingRules: JudgingRules,
    omitToolResults: boolean,
    signal: AbortSignal,
  ): Promise<{ readonly kind: 'ok'; readonly summary: string | null } | { readonly kind: 'failed'; readonly failure: AutoReviewFailure }> {
    let sessionFacts = facts.stateOf(session)
    const chain = compactionChainOf(sessionFacts)
    if (chain.pending.length === 0) return { kind: 'ok', summary: chain.summary }

    let prevSummary = chain.summary ?? ''
    let prevCompactionId = chain.lastCoveredId
    try {
      for (const block of chain.pending) {
        signal.throwIfAborted()
        if (!block.hasTrusted) {
          appendPluginRecord(session, 'plugin:auto-review/compaction', {
            compactionId: block.compactionId,
            prevCompactionId,
            summary: prevSummary,
            attempts: 0,
          })
          prevCompactionId = block.compactionId
          sessionFacts = facts.stateOf(session)
          continue
        }
        const needed = neededSeqsOf(block.nodes, block.headerSeqs, block.systemSeq)
        const events = await eventCache.resolve(session, needed)
        signal.throwIfAborted()
        const span = resolveCompactionSpan(block, events, sessionFacts.imageOffloads)
        const request = buildCompactionRequest({
          system: span.system,
          tools: span.tools,
          nodes: span.nodes,
          facts: sessionFacts,
          priorSummary: prevSummary === '' ? null : prevSummary,
          omitToolResults,
        })
        const compacted = await compactContext({ ctx, sessionId: session.id, route, judgingRules, signal }, request)
        if (compacted.kind === 'failed') return compacted
        appendPluginRecord(session, 'plugin:auto-review/compaction', {
          compactionId: block.compactionId,
          prevCompactionId,
          summary: compacted.summary,
          route: compacted.route,
          attempts: compacted.attempts,
        })
        prevSummary = compacted.summary
        prevCompactionId = block.compactionId
        sessionFacts = facts.stateOf(session)
      }
      return { kind: 'ok', summary: prevSummary }
    } finally {
      eventCache.prune(session.id, sessionFacts)
    }
  }

  /** Ask the user once for the whole response, or fail every call when nobody can be asked. */
  async function onFailure(
    agent: Agent,
    message: Message,
    calls: readonly ToolCallBlock[],
    failure: AutoReviewFailure,
    signal: AbortSignal,
  ): Promise<ResponseDecision> {
    const session = agent.session
    const attended = approval.overrideOf(session) !== 'never'
    const refs = calls.map(call => ({ callId: call.id, name: call.name }))
    record(session, { kind: 'failed', message: message.id, calls: refs, failure, attended })
    const fail: ResponseDecision = { kind: 'reject', decide: (_callId, position) => failedDecision(position, failure) }
    if (!attended) return fail
    // The first call carries the prompt; the answer applies to every call of the response.
    const [first] = calls
    /* v8 ignore next -- a reviewed response always has at least one call. */
    if (first === undefined) return fail
    const outcome = await approval.request({
      agent,
      toolName: first.name,
      callId: first.id,
      reason: `The auto-permission reviewer couldn't review ${calls.length} tool call(s) in this response: ${failure.message}`,
      displayReason: failurePrompt(calls.length, failure.message),
      signal,
    })
    switch (outcome) {
      case 'allowed-once':
        record(session, { kind: 'user-decision', message: message.id, decision: 'allowed' })
        return { kind: 'run' }
      case 'rejected':
        record(session, { kind: 'user-decision', message: message.id, decision: 'rejected' })
        return { kind: 'reject', decide: (_callId, position) => userRejectedDecision(position, failure) }
      case 'cancelled':
        record(session, { kind: 'user-decision', message: message.id, decision: 'cancelled' })
        return { kind: 'cancel' }
      case 'unavailable':
        record(session, { kind: 'user-decision', message: message.id, decision: 'unavailable' })
        return fail
    }
  }

  /** Decide every call of one response by skipping or reviewing it; a technical failure is returned, not asked about. */
  async function decideResponse(agent: Agent, message: Message, signal: AbortSignal): Promise<ReviewOutcome> {
    const session = agent.session
    const calls = toolCallsOf(message)
    const route = resolveRoute(agent, configuredRoute(config.model.get()))
    const allSafe = config.safeCalls.get() && await allCallsSafe(ctx, agent, calls, signal)
    // A cancellation that arrived during the shortcut decides nothing.
    signal.throwIfAborted()
    if (allSafe) {
      record(session, { kind: 'exempt', message: message.id, calls: calls.map(call => ({ callId: call.id, name: call.name })) })
      return { kind: 'run' }
    }
    if (route === undefined) return { kind: 'failed', failure: noRouteFailure() }
    const judgingRules = judgingRulesFor(route.model)
    const omitToolResults = config.omitToolResults.get()
    const caughtUp = await catchUpCompactions(session, route, judgingRules, omitToolResults, signal)
    if (caughtUp.kind === 'failed') return caughtUp

    const tools = session.toolHistory()
    const reviewWith = async (currentFacts: AutoReviewFacts) => {
      const needed = neededSeqsOf(currentFacts.activeNodes, [])
      const events = await eventCache.resolve(session, needed)
      signal.throwIfAborted()
      const nodes = resolveTranscriptNodes(currentFacts.activeNodes, events, currentFacts.imageOffloads)
      return review({ ctx, agent, route, judgingRules, signal }, buildReviewRequest({
        nodes,
        tools,
        facts: currentFacts,
        compactionSummary: caughtUp.summary,
        reviewed: message.id,
        omitToolResults,
      }))
    }

    let sessionFacts = facts.stateOf(session)
    let result = await reviewWith(sessionFacts)
    // Tool results are most of a review's input: when the request exceeds the review model's
    // context window, emit a durable `context-fallback` event purging earlier tool results so
    // this retry and future requests omit them while later steps add their own new tool results.
    if (
      result.kind === 'failed'
      && result.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
      && !omitToolResults
      && hasClearableToolResults(sessionFacts, message.id)
    ) {
      appendPluginRecord(session, 'plugin:auto-review/context-fallback', { route })
      sessionFacts = facts.stateOf(session)
      eventCache.prune(session.id, sessionFacts)
      result = await reviewWith(sessionFacts)
    }
    if (result.kind === 'failed') return { kind: 'failed', failure: result.failure }
    record(session, { kind: 'reviewed', message: message.id, calls: result.calls, route: result.route, attempts: result.attempts })
    // Verdicts follow the response order, so a verdict's position in the response is its offset plus one.
    const positioned: DeniedCall[] = result.calls.map((verdict, offset) => ({ position: offset + 1, verdict }))
    const denied = positioned.filter(call => call.verdict.outcome === 'deny')
    if (denied.length === 0) return { kind: 'run' }
    const note = priorRejections(session.deriveMessages(), sessionFacts, message) === STREAK_NOTE_AT - 1
    const verdicts = new Map<string, DeniedCall>(positioned.map(call => [call.verdict.callId, call]))
    return {
      kind: 'reject',
      decide: (callId, position) => {
        const call = verdicts.get(callId)
        /* v8 ignore next -- parseVerdict returns one verdict per call of the response. */
        if (call === undefined) return failedDecision(position, { code: 'UNKNOWN', message: 'the call has no verdict' })
        return call.verdict.outcome === 'deny'
          ? deniedDecision(call, note && call === denied[0])
          : stoppedDecision(call.position, denied)
      },
    }
  }

  /**
   * Contain unexpected review errors as technical failures, then handle a
   * failure exactly once; cancellation stays cancellation. A failure prompt
   * that throws, such as one requested outside an open turn, cancels the calls.
   */
  async function settleResponse(agent: Agent, message: Message, signal: AbortSignal): Promise<ResponseDecision> {
    let outcome: ReviewOutcome
    try {
      outcome = await decideResponse(agent, message, signal)
    } catch (error) {
      /* v8 ignore start -- containment for an unexpected throw: every failure decideResponse can raise
         for a review is reported by review() itself, so nothing in the harness reaches this arm. */
      if (signal.aborted) return { kind: 'cancel' }
      const text = error instanceof Error ? error.message : String(error)
      outcome = { kind: 'failed', failure: { code: 'UNKNOWN', message: `the review failed unexpectedly (${text})` } }
      /* v8 ignore stop */
    }
    if (outcome.kind !== 'failed') return outcome
    try {
      return await onFailure(agent, message, toolCallsOf(message), outcome.failure, signal)
    } catch (error) {
      logger.warn(`auto-review: could not ask about the failed review of message ${message.id}: ${String(error)}`)
      return { kind: 'cancel' }
    }
  }

  /**
   * Move one live Auto Session to Workspace write. A Session that cannot
   * narrow its sandbox, such as one with open persistent terminals, moves to
   * Full access instead, which keeps its sandbox and states that its calls are
   * no longer reviewed. A failure is logged and never stops the withdrawal.
   */
  function migrate(session: Session): void {
    try {
      permissionPresets.set(session, REMOVAL_PRESET)
      return
    } catch (error) {
      logger.warn(`auto-review: could not move Session ${session.id} to ${REMOVAL_PRESET}; moving it to ${FALLBACK_PRESET}: ${String(error)}`)
    }
    try {
      permissionPresets.set(session, FALLBACK_PRESET)
    } catch (error) {
      logger.warn(`auto-review: could not move Session ${session.id} to ${FALLBACK_PRESET}: ${String(error)}`)
    }
  }

  ctx.effect(function* () {
    yield ctx.on('session/event', (session, event) => {
      if (permissionPresets.current(session) === AUTO_PRESET) eventCache.observe(session.id, event)
      if (event.type !== 'step/end' && event.type !== 'turn/end') return
      const prefix = `${session.id}\0`
      for (const key of responses.keys()) if (key.startsWith(prefix)) responses.delete(key)
    })

    yield ctx.on('session/disposed', (session) => {
      eventCache.delete(session.id)
    })

    yield ctx.on('tools/pre-execute', async (exec: ToolExecution, next): Promise<PreToolDecision> => {
      const agent = exec.agent
      // Inner run_code calls are covered by the outer call's review.
      if (agent === undefined || exec.parent !== undefined) return next()
      if (permissionPresets.current(agent.session) !== AUTO_PRESET) return next()
      if (!accepting || lifecycle.signal.aborted) return { kind: 'cancel' }

      const message = responseOf(agent.session.deriveMessages(), exec.rootCallId)
      if (message === undefined) {
        return {
          kind: 'deny',
          reason: 'The auto-permission reviewer couldn\'t find this call in your conversation, so it was not executed.',
          info: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED', reason: 'the call is not in the conversation' },
        }
      }
      const key = `${agent.session.id}\0${message.id}`
      let decision = responses.get(key)
      if (decision === undefined) {
        decision = settleResponse(agent, message, AbortSignal.any([exec.signal, lifecycle.signal]))
        const started = decision
        responses.set(key, started)
        active.add(started)
        void started.finally(() => active.delete(started))
      }
      const settled = await decision
      if (closed()) return { kind: 'cancel' }
      switch (settled.kind) {
        case 'run':
          return next()
        case 'cancel':
          return { kind: 'cancel' }
        case 'reject':
          return settled.decide(exec.rootCallId, toolCallsOf(message).findIndex(call => call.id === exec.rootCallId) + 1)
      }
    }, { prepend: true })

    yield permissionPresets.registerAuto(() => {
      if (!accepting) throw new Error('auto-review: integration is closing')
    })

    yield async () => {
      accepting = false
      try {
        // Root unload begins before child cleanup; only live plugin removal changes Session policy.
        if (ctx[Context.root].fiber.state === FiberState.ACTIVE) {
          for (const session of sessions.list()) {
            if (permissionPresets.current(session) === AUTO_PRESET) migrate(session)
          }
        }
      } finally {
        lifecycle.abort(new Error('auto-review integration disposed'))
        await Promise.allSettled([...active])
        responses.clear()
        eventCache.clear()
      }
    }
  }, 'auto-review lifecycle')
}
