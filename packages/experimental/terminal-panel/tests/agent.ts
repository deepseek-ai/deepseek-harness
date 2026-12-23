/** Typed Agent fixtures whose Session header decides top-level or subagent origin. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { MemorySessionDataService, createUnpublishedSession, unsupportedInbox, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { brandString } from '@deepseek-ai/dsh-brand'

/**
 * Build an Agent whose behavior beyond its identity, context and Session is unused.
 * @param ctx - context the Agent owns; it gains a MemorySessionDataService for this fixture unless already mounted.
 * @param id - Session identity.
 * @param options - working directory and subagent origin.
 * @returns the Agent.
 */
export async function agentFor(ctx: Context, id: string, options: { cwd?: string; subagent?: boolean } = {}): Promise<Agent> {
  const sessionId = brandString<SessionId>(id)
  if (ctx.get('sessionData') === undefined) await ctx.plugin(MemorySessionDataService)
  const session = await createUnpublishedSession(ctx, {
    id: sessionId, seed: [], header: {
      version: SESSION_FORMAT_VERSION, id: sessionId, createdAt: 0, isSeeded: false,
      ...options.cwd === undefined ? {} : { cwd: options.cwd },
      ...options.subagent === true ? { origin: 'subagent' as const } : {},
    },
  })
  return {
    id: sessionId, options: {}, session, model: unsupportedModel(), inbox: unsupportedInbox(), status: 'idle', ctx,
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, wake: () => {}, cancel() {},
    runMaintenance: job => job(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
}
