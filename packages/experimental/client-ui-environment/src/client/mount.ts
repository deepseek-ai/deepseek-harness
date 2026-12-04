/** The execution-environment option over the generated `environmentOption` Remote. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { EnvironmentController } from './controller.ts'
import { EnvironmentOption } from './EnvironmentOption.tsx'
import { EnvironmentRow } from './EnvironmentRow.tsx'
import { de, en, es, fr, ja, pt, ru, NS, zh } from './locales.ts'

/** Services the option needs before it registers. */
export const inject = ['remote', 'slots', 'locale']

/** The option's id in `conversation.hero.options`. */
const ID = 'remote-environment'
/** The row's id in the Session panel's Environment section. */
const ROW_ID = 'environment.execution'

/**
 * Register the option into the New Session row and the row into the Session panel's Environment section for this
 * plugin's lifetime, with one controller for each Session they show, shared by both.
 * @param ctx - the browser plugin context, whose `remote.environmentOption` namespace is mounted.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'environment: dictionaries')
  const controllers = new Map<SessionId, EnvironmentController>()
  ctx.effect(() => () => {
    for (const controller of controllers.values()) controller.dispose()
    controllers.clear()
  }, 'environment: Session state')
  const controllerOf = (sessionId: SessionId): EnvironmentController => {
    let found = controllers.get(sessionId)
    if (found === undefined) {
      found = new EnvironmentController(ctx, sessionId)
      controllers.set(sessionId, found)
    }
    return found
  }
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options',
    id: ID,
    locale: NS,
    inject: (sessionId: SessionId) => controllerOf(sessionId).face(),
  }, EnvironmentOption))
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
  }, EnvironmentRow))
}

/**
 * Mount the browser option and its Remote, withdrawing the option before the Remote.
 * @param ctx - Client runtime owning the Remote, dictionaries, and slot.
 * @param contribution - generated execution-environment Remote definitions.
 * @returns disposer joining the option's withdrawal and the Remote's withdrawal.
 */
export async function mountEnvironment(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.environmentOption', 'slots', 'locale'], registerUi)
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
