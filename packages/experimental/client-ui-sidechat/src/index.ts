/**
 * Host half of the side conversation plugin: records each side conversation on
 * its source Session and projects the source's list of them, which the Client
 * half lists in the Session panel.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-session-projection'
import { recordSideConversation, sideConversationsProjection } from './projection.ts'

export type {} from './types.ts'

/** Plugin name. */
export const name = 'client-ui-sidechat'

/** Services the Host half uses. */
export const inject = ['sessions', 'sessionProjections', 'sessionController']

/**
 * Register the `sideConversations` projection and record every side conversation on its source as the
 * Session store announces it. A resident source receives the record at once; a cold source is resumed
 * through the Session Controller first, as the next prompt to it would. The record is appended after the
 * announcement returns, so the side conversation's own creation never waits on its source; a source that
 * cannot be resumed is logged and the side conversation stays unlisted. Pending records are drained before
 * the plugin is released.
 * @param ctx - Host context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.sessionProjections.register(sideConversationsProjection)
  ctx.fiber.assertActive()
  const pending = new Set<Promise<void>>()
  ctx.on('session/created', (child: Session) => {
    const { header } = child
    if (header.origin !== 'side' || header.parentSession === undefined) return
    const source = header.parentSession
    const task = (async () => {
      await Promise.resolve()
      let resident = ctx.sessions.get(source)
      if (resident === undefined) {
        const resolved = await ctx.sessionController.resolveAgent(source)
        if ('error' in resolved) throw resolved.error
        resident = resolved.agent.session
      }
      recordSideConversation(resident, header)
    })().catch((error: unknown) => {
      ctx.logger.warn(`sidechat: recording side conversation "${header.id}" on "${source}" failed: ${String(error)}`)
    })
    pending.add(task)
    void task.finally(() => { pending.delete(task) })
  })
  ctx.effect(() => async () => { await Promise.allSettled(pending) }, 'sidechat: pending side conversation records')
}
