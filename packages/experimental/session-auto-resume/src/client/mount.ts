/** Remote contribution mounting, the view stream, and the `shell.overlay` recovery card. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-session-auto-resume/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionAutoResumeView } from '../types.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { RecoveryCard, type SessionAutoResumeInjected } from './RecoveryCard.tsx'

/** Services the browser half reads. */
export const inject = ['remote', 'remoteAccess', 'slots', 'locale', 'uiWorkspace']

/** First delay before reopening a stream that failed terminally; each further failure doubles it. */
const RETRY_BASE_MS = 1_000
/** Longest delay between reopening attempts. */
const RETRY_MAX_MS = 30_000

/**
 * Follow the Host view and show the card while the Peer may watch it. A
 * terminal stream failure, such as a Host whose service is not ready yet or a
 * reloaded service, hides the card and opens a new stream after a backoff.
 * @param ctx - Context injecting the mounted `sessionAutoResume` Remote namespace.
 * @returns disposer stopping the stream and withdrawing the card.
 */
function follow(ctx: Context): () => void {
  const view = createSnapshotStore<SessionAutoResumeView | null>(null)
  let stream: RemoteStream<SessionAutoResumeView> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  let stopped = false
  const open = async (): Promise<void> => {
    const current = ctx.remote.$stream<SessionAutoResumeView>({
      name: 'Session auto-resume',
      open: signal => ctx.remote.sessionAutoResume.watch(signal),
      ended: () => new Error('session auto-resume view stream ended'),
    })
    stream = current
    try {
      for await (const frame of current) {
        failures = 0
        view.set(frame.value)
        frame.accept()
      }
    } catch (error) {
      if (!stopped) ctx.logger.info('session-auto-resume: view stream stopped; reopening it', error)
    }
    await current.dispose()
    if (stopped) return
    view.set(null)
    timer = setTimeout(() => { void open() }, Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** failures++))
  }
  void open()
  const injected: SessionAutoResumeInjected = {
    hooks: { autoResume: view, locale: ctx.locale },
    // The view stream publishes the decision's effect; a unary result could arrive after newer frames.
    decide: async (decision) => {
      const result = await ctx.remote.sessionAutoResume.decide(decision)
      if (!result.ok) ctx.logger.warn('session-auto-resume: decision failed; the card enables its controls again', result.error)
      return result.ok
    },
    openSession: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
  }
  const card = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'session-auto-resume.card', locale: NS, inject: () => injected,
  }, RecoveryCard))
  return () => {
    stopped = true
    clearTimeout(timer)
    card()
    void stream?.dispose()
  }
}

/**
 * Register the dictionaries and follow the view while Remote access allows it.
 * @param ctx - Context injecting the mounted `sessionAutoResume` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'session-auto-resume: dictionaries')
  ctx.remoteAccess.whenAccess('sessionAutoResume/watch', () => follow(ctx))
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `sessionAutoResume` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountAutoResume(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.sessionAutoResume', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
