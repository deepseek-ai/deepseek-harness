/**
 * Shared service mounting, real AgentLoop drivers, and structural Agent stubs
 * for agent-loop tests. Callers retain ownership of their contexts, adapters,
 * optional plugins, agents, and teardown.
 * @module @deepseek-ai/dsh-agent-loop-testkit
 */

import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent, AgentOptions, Inbox, InboxTarget } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { createScope } from '@deepseek-ai/dsh-scope'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { Session, SessionHeader, SessionId, UserMessage } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import * as PtcToolRegistry from '@deepseek-ai/dsh-tool-registry-ptc'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as WorkingDirectoryContext from '@deepseek-ai/dsh-working-directory-context'

import { unsupportedInbox } from './inbox.ts'
import { unsupportedModel } from './model.ts'

export { createInboxStub, unsupportedInbox } from './inbox.ts'
export { unsupportedModel } from './model.ts'
export { provideWorkingDirectoryFixture } from './working-directory-fixture.ts'
export { MemorySessionDataService } from './session-data.ts'
export type { DecodedSessionLog, ReplayDecodedLogOptions } from './session-data.ts'
export { checkpointRowsOf, restoreCheckpoint } from './session-checkpoint.ts'
export type { CheckpointRows, RestoredCheckpoint } from './session-checkpoint.ts'
export { createDetachedSession, createLiveSession, createUnpublishedSession, prepareStoredSession, replaySessionFixture } from './session-fixtures.ts'
export type { LiveSessionOptions, PrepareStoredSessionOptions, ReplaySessionFixtureOptions, UnpublishedSessionOptions } from './session-fixtures.ts'

interface DriverInbox extends Inbox {
  claim(target: InboxTarget, turn: number): UserMessage[]
}

/** Test driver for production Agents created by a mounted AgentLoop. */
export interface AgentLoopTestHarness {
  /**
   * Create a production Agent and fresh Session owned by the harness context.
   * @param id - shared Agent and Session identity.
   * @param options - concrete loop options.
   * @param meta - optional fresh-session workspace metadata.
   * @returns the published production Agent after creation completes.
   */
  create(id: SessionId, options?: AgentOptions, meta?: Pick<SessionHeader, 'cwd'>): Promise<Agent>
  /**
   * Admit pending messages through the production loop driver's claim operation.
   * @param agent - Agent returned by this harness's `create` method.
   * @param target - boundary whose pending input is admitted.
   * @param turn - turn that owns the admitted messages.
   * @returns next-step messages followed by one next-turn message when requested.
   */
  claim(agent: Agent, target: InboxTarget, turn: number): UserMessage[]
}

/** Configuration forwarded to the prerequisite service plugins. */
export interface AgentLoopTestDependenciesOptions {
  /** Mount the real directory owner, its runtime context, and a local filesystem for directory-aware tests. */
  readonly workingDirectory?: boolean
  /** Configuration for the system-prompt registry. */
  readonly systemPrompt?: NonNullable<Parameters<typeof SystemPrompt.Config>[0]>
  /** Configuration for the tool registry. */
  readonly tools?: { mode?: 'native' | 'ptc'; maxParallelSubCalls?: number }
}

/**
 * Register and announce an already-constructed structural Agent fixture with
 * source `startup`, returning the awaitable Cordis effect disposer. The
 * caller-scoped effect unregisters and emits `agent/disposed` on dispose.
 * @param ctx - context carrying the mounted AgentRegistry whose scope owns the registration.
 * @param agent - unpublished fixture implementing the full runtime Agent interface.
 * @returns the awaitable Cordis effect disposer with single-shot teardown.
 */
export function registerTestAgent(ctx: Context, agent: Agent): ReturnType<Context['effect']> {
  return ctx.effect(async function* () {
    yield ctx.agents.enter(agent)
    await ctx.agents.announce(agent, 'startup')
  }, 'registerTestAgent()')
}

/**
 * Create an Agent over one Session whose `ctx` carries its own scope, as the Agent loop mints it, without registering
 * it. Registrations through that `ctx`, such as a tool restriction, apply to this Agent alone.
 * @param ctx - context with the `tools` service.
 * @param session - the Agent's Session, whose id the Agent takes.
 * @param options - model options of the Agent.
 * @returns the Agent, which the caller enters and announces.
 */
export async function scopedAgent(ctx: Context, session: Session, options: Agent['options'] = {}): Promise<Agent> {
  // Minted below, before the Agent leaves this function.
  let scoped!: Context
  const value: Agent = {
    id: session.id, options, session, model: unsupportedModel(), inbox: unsupportedInbox(), status: 'idle',
    get ctx(): Context { return scoped },
    followup: () => {}, steer: () => {}, inject: () => {}, send: () => {}, wake: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  // A scope inherits the dependency API of the plugin that mints it.
  await ctx.use(Object.assign((inner: Context) => { scoped = createScope(inner, value).ctx }, { inject: ['tools'] }))
  return value
}

/**
 * Register an Agent over one Session, as {@link scopedAgent} creates it.
 * @param ctx - context with the `agents` and `tools` services.
 * @param session - the Agent's Session, whose id the Agent takes.
 * @param options - model options of the Agent.
 * @returns the registered Agent, announced with `agent/created`.
 */
export async function registerScopedAgent(ctx: Context, session: Session, options: Agent['options'] = {}): Promise<Agent> {
  const value = await scopedAgent(ctx, session, options)
  await registerTestAgent(ctx, value)
  return value
}

/**
 * Mount the standard prerequisite services for an AgentLoop test.
 *
 * The function deliberately does not mount AgentLoop or register an adapter,
 * so tests retain control of load order and the topology under test. The
 * context owns every mounted service and remains responsible for disposal. A
 * plugin-load failure rejects the promise; services activated earlier in the
 * sequence remain context-owned and unwind with that context. The PTC tool
 * registry (`tools.mode: 'ptc'`) may stay pending on `ptcRuntime` alone, so a
 * caller can mount a runtime whose own prerequisites follow this function;
 * pending on any other service rejects.
 * @param ctx - test context that owns the mounted services.
 * @param options - optional service configuration forwarded without mutation.
 * @returns after every prerequisite service has activated, except a PTC registry waiting for `ptcRuntime`.
 */
export async function mountAgentLoopTestDependencies(
  ctx: Context,
  options: AgentLoopTestDependenciesOptions = {},
): Promise<void> {
  await ctx.use(LlmRuntime)
  await ctx.use(SessionStore)
  await ctx.use(PersistedSessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt, options.systemPrompt ?? {})
  if (options.workingDirectory) {
    if (ctx.get('fs') === undefined) await ctx.use(FsLocal)
    await ctx.use(WorkingDirectory)
    await ctx.use(WorkingDirectoryContext)
  }
  await ctx.use(ToolRuntime)
  if (options.tools?.mode === 'ptc') {
    const { maxParallelSubCalls } = options.tools
    const registry = ctx.use(PtcToolRegistry, maxParallelSubCalls !== undefined ? { maxParallelSubCalls } : {})
    const settled = await registry.settle()
    // Only a missing `ptcRuntime` may stay pending; every other outcome surfaces through the fiber.
    if (!('inject' in settled) || settled.inject.some(name => name !== 'ptcRuntime')) await registry
  } else await ctx.use(NativeToolRegistry)
  await ctx.use(AgentRegistry)
}

/**
 * Create a production Agent that the test context disposes on unload.
 * @param ctx - test context with the Agent registry and loop mounted.
 * @param sessionId - shared Agent and Session identity.
 * @param agentOptions - loop options for this Agent.
 * @param meta - optional initial working directory.
 * @returns the published Agent.
 */
export async function createTestAgent(
  ctx: Context,
  sessionId: SessionId,
  agentOptions: AgentOptions = {},
  meta: Pick<SessionHeader, 'cwd'> = {},
): Promise<Agent> {
  return (await ctx.agents.create({ sessionId, agentOptions, meta })).agent
}

/**
 * Mount the production AgentLoop and expose its narrow test-driver operations.
 * Mount {@link mountAgentLoopTestDependencies} and any load-order-sensitive
 * consumers before calling this helper. The context owns the loop and every
 * Agent returned by the harness.
 * @param ctx - test context with the AgentLoop prerequisite services active.
 * @returns a driver that creates production Agents and claims their real Inbox.
 */
export async function mountAgentLoopTestHarness(ctx: Context): Promise<AgentLoopTestHarness> {
  await ctx.use(AgentLoop, {})
  return {
    create: (id, options, meta) => createTestAgent(ctx, id, options, meta),
    claim: (agent, target, turn) => (agent.inbox as DriverInbox).claim(target, turn),
  }
}
