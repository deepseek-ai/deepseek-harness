/**
 * Node-side builder support for synthetic Session histories consumed by Web
 * snapshot, e2e, and performance tests. Never imported by browser code.
 */
import { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'

/** Session implementation returned by the unpublished Node-side fixture. */
export type SyntheticHistorySession = Awaited<ReturnType<typeof createUnpublishedSession>>

/**
 * Open an independent, unpublished Session for building encoded-history fixtures.
 * Each call owns a fresh Node-side Context with only the testkit Memory provider
 * mounted; no provider, Session, or encoded text is cached between calls.
 * `await using` releases the Context after its enclosing builder settles.
 * @param rawId - fixture Session identity, branded here as for product sessions.
 * @returns the unpublished Session and the async disposer owned by its Context.
 */
export async function openSyntheticSession(rawId: string) {
  const ctx = new Context()
  try {
    await ctx.plugin(MemorySessionDataService)
    const session = await createUnpublishedSession(ctx, { id: brandString<SessionId>(rawId) })
    return {
      session,
      async [Symbol.asyncDispose](): Promise<void> {
        await ctx.fiber.dispose()
      },
    }
  } catch (error: unknown) {
    await ctx.fiber.dispose()
    throw error
  }
}
