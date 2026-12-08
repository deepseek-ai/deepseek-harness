/**
 * Execution hosts, browser half: the New Session option that chooses the execution host and directory the
 * Session's tool calls run on, over the Host's generated `execHostOption` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-exec-host/remote'
import { mountExecHost } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Contribute the option for this plugin's lifetime.
 * @param ctx - the browser plugin context.
 * @returns the disposer that withdraws the option before the generated Remote.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  return await mountExecHost(ctx, remote)
}
