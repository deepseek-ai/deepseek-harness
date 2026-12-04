/** Per-test Context setup shared by the Session Store suites. */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { onTestFinished } from 'vitest'

/**
 * Create the calling test's own Context with Memory Session data mounted.
 * @returns a fresh Context disposed after the current test.
 */
export async function memoryContext(): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(MemorySessionDataService)
  return ctx
}
