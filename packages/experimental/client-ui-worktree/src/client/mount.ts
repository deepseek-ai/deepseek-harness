/** Remote contribution and slot registrations of the worktree surfaces. */

import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-worktree/remote'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { WorktreeUiState } from '../types.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh, type WorktreeUiKey } from './locales.ts'
import { createWorktreeNotices } from './notices.ts'
import { SessionHoverWorktree } from './SessionListWorktree.tsx'
import { createWorktreeSource, type WorktreeSource, type WorktreeStream } from './source.ts'
import type { WorktreeRequestResult } from './WorktreeNameDialog.tsx'
import { createWorktreePrefixChoice } from './worktree-prefix-store.ts'
import { WorktreeProgress, type WorktreeProgressInjected } from './WorktreeProgress.tsx'
import { WorktreeSettings } from './WorktreeSettings.tsx'
import { WorktreeSettingsForm, type WorktreeSettings as WorktreeSettingsFields } from './worktree-settings-form.ts'
import { WorktreeToast } from './WorktreeToast.tsx'
import { WorktreeToggle, type WorktreeToggleInjected } from './WorktreeToggle.tsx'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A worktree state stream, held from its opening until it ends. */
    worktreeUi: unknown
  }
}

/** Services required before the Remote contribution mounts. */
export const inject = ['remote', 'slots', 'locale', 'sessions', 'configForms']

/** The bundle whose page on the Plugins page lists the worktree service's row. */
const HOST_BUNDLE = '@deepseek-ai/dsh-experimental-forge-bundle'

/** The Loader entry id of the worktree service, which its row's key and its settings namespace follow. */
const WORKTREE_ENTRY = 'worktree'

function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'worktree-ui: dictionaries')
  const t = ctx.locale.bind(NS)
  const notices = createWorktreeNotices()
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() })
  /**
   * Wait for a scheduled cleanup to finish and report a failure; `retained` restores the plain
   * single-Session notice only when that notice announced the cleanup.
   */
  const followCleanup = (sessionId: SessionId, revision: number, announced: boolean): void => {
    void ctx.remote.worktreeUi.worktreeCleanup(sessionId, revision).then((completed) => {
      if (lifetime.signal.aborted || !completed.ok || completed.value === null) return
      if (completed.value.status === 'failed') ctx.emit('workspace/archive-followup-failed', sessionId, t('toast.archiveCleanupFailed'))
      else if (announced && completed.value.status === 'retained') ctx.emit('workspace/archive-followup-settled', sessionId)
    }).catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.warn('archive worktree cleanup result unavailable:', error)
    })
  }
  ctx.on('workspace/archive-notice', async (sessionId, next) => {
    const fallback = await next()
    const result = await ctx.remote.worktreeUi.worktreeCleanup(sessionId, null)
    if (!result.ok || result.value === null) return fallback
    const { revision, status } = result.value
    if (status === 'failed') return { text: t('toast.archiveCleanupFailed'), tone: 'warning' }
    if (status !== 'scheduled') return fallback
    followCleanup(sessionId, revision, true)
    return { text: t('toast.archiveCleanupScheduled'), tone: 'success' }
  })
  // A Workspace archive announces only its count, so cleanup reports just failures, per Session.
  ctx.on('workspace/sessions-archived', (sessionIds) => {
    for (const sessionId of sessionIds) {
      ctx.remote.worktreeUi.worktreeCleanup(sessionId, null).then((result) => {
        if (lifetime.signal.aborted || !result.ok || result.value === null) return
        const { revision, status } = result.value
        if (status === 'failed') ctx.emit('workspace/archive-followup-failed', sessionId, t('toast.archiveCleanupFailed'))
        else if (status === 'scheduled') followCleanup(sessionId, revision, false)
      }).catch((error: unknown) => {
        if (!lifetime.signal.aborted) console.warn('archive worktree cleanup state unavailable:', error)
      })
    }
  })
  /**
   * Follow a Session's worktree state only after its own history connection opened: the Host resolves the `follow`
   * argument by resuming the Session's Agent, which would otherwise read the Session log a second time beside that
   * opening. The stream holds a Session reference until it ends.
   */
  const followOpened = (sessionId: SessionId, signal: AbortSignal): WorktreeStream => {
    let inner: WorktreeStream | undefined
    async function* states(): AsyncGenerator<WorktreeUiState> {
      const reference = ctx.sessions.retain(sessionId, { source: 'worktreeUi', signal })
      try {
        const session = (await reference.ready).session.getSnapshot()
        if (session.openState !== 'open') {
          throw session.openError ?? /* plain-error: the source reads any failure as an ended stream */ new Error(`worktree-ui: Session ${sessionId} is not open`)
        }
        inner = ctx.remote.worktreeUi.follow(sessionId, signal)
        yield* inner
      } finally {
        reference.release()
      }
    }
    return Object.assign(states(), { dispose: () => { inner?.dispose() } })
  }
  /** The source of each Session a surface asked for, and what releases it. */
  const sources = new Map<SessionId, { readonly source: WorktreeSource; readonly release: () => void }>()
  ctx.effect(() => () => {
    for (const { release } of [...sources.values()]) release()
    sources.clear()
  }, 'worktree-ui: state streams')
  /** The source of a retained Session, released with the Session's scope or with this plugin, whichever ends first. */
  const sourceOf = (sessionId: SessionId): WorktreeSource => {
    const held = sources.get(sessionId)
    if (held !== undefined) return held.source
    const source = createWorktreeSource({
      open: signal => followOpened(sessionId, signal),
      subscribeReset: listener => ctx.on('connection/reset', listener),
    })
    const close = (): void => {
      source.close()
      sources.delete(sessionId)
    }
    // A surface renders inside its Session's scope, so the scope exists while a surface asks for the source. The
    // registration lives on that scope, which outlives this plugin, so unloading withdraws it.
    const withdraw = ctx.sessions.scope(sessionId)?.effect(() => close, 'worktree-ui: release Session state')
    sources.set(sessionId, { source, release: withdraw === undefined ? close : () => { void withdraw() } })
    return source
  }
  const settled = (result: RemoteResult<unknown>, failure: WorktreeUiKey, codes: Partial<Record<string, WorktreeUiKey>> = {}): boolean => {
    if (result.ok) return true
    notices.fail(codes[result.error.code] ?? failure)
    return false
  }
  const prefixChoice = createWorktreePrefixChoice()
  /** Request a worktree; a refused branch name goes back to the naming dialog, any other failure to a toast. */
  const requestWorktree = async (sessionId: SessionId, from: string | null, name: string | null): Promise<WorktreeRequestResult> => {
    const result = await ctx.remote.worktreeUi.requestWorktree(sessionId, from, name)
    if (result.ok) return 'accepted'
    if (result.error.code === 'worktreeUi/branch-exists') return 'branch-exists'
    if (result.error.code === 'worktreeUi/invalid-name') return 'invalid-name'
    settled(result, 'toast.worktreeFailed', { 'worktreeUi/session-started': 'toast.worktreeStarted' })
    return 'failed'
  }
  const progressFace = (sessionId: SessionId): WorktreeProgressInjected => ({
    hooks: sourceOf(sessionId).hooks,
    stop: () => {
      void ctx.remote.worktreeUi.stopCreation(sessionId).then(result => settled(result, 'toast.worktreeFailed'))
    },
    retry: (fetch) => {
      void ctx.remote.worktreeUi.retryWorktree(sessionId, fetch).then(result => settled(result, 'toast.worktreeFailed'))
    },
    request: async (from, name) => await requestWorktree(sessionId, from, name),
    prefixChoice,
    withdraw: () => {
      void ctx.remote.worktreeUi.cancelWorktree(sessionId).then(result => settled(result, 'toast.worktreeFailed'))
    },
    restore: async () => {
      const result = await ctx.remote.worktreeUi.restoreWorktree(sessionId)
      if (!result.ok) return result.error.message
      notices.succeed('toast.restored')
      return undefined
    },
    leave: () => {
      void ctx.remote.worktreeUi.continueInProject(sessionId).then(result => settled(result, 'toast.leaveFailed'))
    },
  })
  /** Sessions with a checkout read in flight. */
  const revisiting = new Set<SessionId>()
  /** Sessions that asked for a read while one was in flight. */
  const queued = new Set<SessionId>()
  /**
   * Ask the Host to read a Session's checkout again. At most one read runs per Session; a request that arrives
   * during it runs one more read after it, so a focus during a read still observes the checkout after it.
   */
  const revisit = (sessionId: SessionId): void => {
    if (revisiting.has(sessionId)) {
      queued.add(sessionId)
      return
    }
    revisiting.add(sessionId)
    const done = (): void => {
      revisiting.delete(sessionId)
      if (queued.delete(sessionId)) revisit(sessionId)
    }
    void ctx.remote.worktreeUi.revisit(sessionId).then(done, done)
  }
  const toggleFace = (sessionId: SessionId): WorktreeToggleInjected => ({
    hooks: sourceOf(sessionId).hooks,
    request: async (from, name) => await requestWorktree(sessionId, from, name),
    refresh: () => { revisit(sessionId) },
    prefixChoice,
    cancel: async () => settled(await ctx.remote.worktreeUi.cancelWorktree(sessionId), 'toast.worktreeFailed',
      { 'worktreeUi/session-started': 'toast.worktreeStarted' }),
    bases: (query, signal) => ctx.remote.worktreeUi.worktreeBases(sessionId, query, signal),
  })
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: 'worktree-ui.option', locale: NS, inject: toggleFace,
  }, WorktreeToggle))
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'worktree-ui.progress', order: 5, locale: NS, inject: progressFace,
  }, WorktreeProgress))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'worktree-ui.toast', locale: NS,
    inject: () => ({ hooks: notices.hooks, dismiss: notices.dismiss }),
  }, WorktreeToast))
  // The hover lines read the Session list's stored summary, so a listed Session opens no stream. They order before
  // the change request lines of the same card.
  ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
    name: 'sidebar.session.row.hover', id: 'worktree-ui.row', order: 15, locale: NS,
  }, SessionHoverWorktree))
  const settings = new WorktreeSettingsForm(ctx.configForms.get<WorktreeSettingsFields>(WORKTREE_ENTRY))
  ctx.effect(() => () => { settings.dispose() }, 'worktree-ui: worktree settings form')
  ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
    name: 'plugins.row.config', key: `${HOST_BUNDLE}#${WORKTREE_ENTRY}`, locale: NS, inject: () => settings.inject(),
  }, WorktreeSettings))
}

/**
 * Mount the worktree Remote, then the UI that calls it; the UI is withdrawn before the Remote.
 * @param ctx - client plugin lifetime.
 * @param contribution - generated worktree Remote definitions.
 * @returns the disposer that removes both contributions.
 */
export async function mountWorktreeUi(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote:worktreeUi', ...inject.slice(1)], registerUi)
  const settled = await ui.settle()
  if (settled.state === FIBER_FAILED) {
    await ui.dispose()
    await unmountRemote()
    throw settled.reason
  }
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
