/**
 * Execution hosts, browser half: the sidebar header action that adds a folder on another machine as a workspace,
 * the mark of such a workspace's host in the New Session workspace control, and the Session panel row that shows
 * where a Session's tool calls run, over the Host's generated `execHostOption` Remote.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import remote from '@deepseek-ai/dsh-client-ui-exec-host/remote'
import { mountExecHost } from './mount.ts'

export { inject } from './mount.ts'

/**
 * Contribute the action, the mark, and the row for this plugin's lifetime.
 * @param ctx - the browser plugin context.
 * @returns the disposer that withdraws them before the generated Remote.
 */
export async function apply(ctx: ClientContext): Promise<() => Promise<void>> {
  return await mountExecHost(ctx, remote)
}
