/** Per-test Context setup shared by the Session Store suites. */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { onTestFinished } from 'vitest'
import SessionStore from '../src/index.ts'

/**
 * Create the calling test's own Context with Memory Session data and the
 * Session Store mounted: the Store registers the kernel states
 * (`requestHeader`, `requestContext`, `toolHistory`) that `Session` reads.
 * @returns a fresh Context disposed after the current test.
 */
export async function memoryContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  return ctx
}
