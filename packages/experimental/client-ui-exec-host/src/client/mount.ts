/** The execution-host option over the generated `execHostOption` Remote. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ExecHostController } from './controller.ts'
import { ExecHostOption } from './ExecHostOption.tsx'
import { ExecHostRow } from './ExecHostRow.tsx'
import { de, en, es, fr, ja, pt, ru, NS, zh } from './locales.ts'

/** Services the option needs before it registers. */
export const inject = ['remote', 'slots', 'locale']

/** The option's id in `conversation.hero.options`. */
const ID = 'remote-exec-host'
/** The row's id in the Session panel's Environment section. */
const ROW_ID = 'exec-host.execution'

/**
 * Register the option into the New Session row and the row into the Session panel's Environment section for this
 * plugin's lifetime, with one controller for each Session they show, shared by both.
 * @param ctx - the browser plugin context, whose `remote.execHostOption` namespace is mounted.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'execHost: dictionaries')
  const controllers = new Map<SessionId, ExecHostController>()
  ctx.effect(() => () => {
    for (const controller of controllers.values()) controller.dispose()
    controllers.clear()
  }, 'execHost: Session state')
  const controllerOf = (sessionId: SessionId): ExecHostController => {
    let found = controllers.get(sessionId)
    if (found === undefined) {
      found = new ExecHostController(ctx, sessionId)
      controllers.set(sessionId, found)
    }
    return found
  }
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options',
    id: ID,
    locale: NS,
    inject: (sessionId: SessionId) => controllerOf(sessionId).face(),
  }, ExecHostOption))
  // After the working folder row (0) and before the checkout rows (20): where the folder's tool calls run.
  ctx.slots.inject('conversation.session.panel.environment.row', () => ctx.slots.register({
    name: 'conversation.session.panel.environment.row',
    id: ROW_ID,
    order: 10,
    locale: NS,
    inject: (sessionId: SessionId) => {
      const { hooks, ensure } = controllerOf(sessionId).face()
      return { hooks, ensure }
    },
  }, ExecHostRow))
}

/**
 * Mount the browser option and its Remote, withdrawing the option before the Remote.
 * @param ctx - Client runtime owning the Remote, dictionaries, and slot.
 * @param contribution - generated execution-host Remote definitions.
 * @returns disposer joining the option's withdrawal and the Remote's withdrawal.
 */
export async function mountExecHost(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.execHostOption', 'slots', 'locale'], registerUi)
  try {
    await ui
  } catch (error) {
    await ui.dispose()
    await unmountRemote()
    throw error
  }
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
