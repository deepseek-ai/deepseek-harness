/**
 * Execution environments, browser half: the New Session option that chooses the execution environment and directory the
 * Session's tool calls run in, over the Host's generated `environmentOption` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-environment/remote'
import { mountEnvironment } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Contribute the option for this plugin's lifetime.
 * @param ctx - the browser plugin context.
 * @returns the disposer that withdraws the option before the generated Remote.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  return await mountEnvironment(ctx, remote)
}
