/** Remote contribution mounting and the General settings row. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-account/client'
import type {} from '@deepseek-ai/dsh-deepseek-chat-import/remote'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { ImportSessionsRow } from './ImportSessions.tsx'
import { ImportToast, type ImportFailureNotice, type ImportToastInjected } from './ImportToast.tsx'
import type {
  DeepseekChatImportAccount, DeepseekChatImportAccountSource, DeepseekChatImportInjected, DeepseekChatImportOutcome,
} from './ImportSessions.tsx'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'
import { importFromAccount, uploadArchive } from './upload.ts'
import type { UploadAnswer } from './upload.ts'

/** Services the browser half reads. */
export const inject = ['remote', 'slots', 'locale', 'sessions']

/**
 * Register the dictionaries and the `settings.general.group.data.item` row, which General settings shows in its Data management
 * group; order 92 places it after the Session-log upload row (order 90).
 * @param ctx - Context injecting the mounted `deepseekChatImport` Remote namespace.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'deepseek-chat-import: dictionaries')
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'deepseek-chat-import: account source lifetime')
  // The account import needs the Host's account service, which `limits` reports, and this page's account UI,
  // which supplies the sign-in state and the identity sent with account requests.
  const accountSource = createSnapshotStore<DeepseekChatImportAccountSource>({
    offered: false, signedIn: false, canSignIn: false, revision: 0,
  })
  let hostHasAccount = false
  // The account UI services and the account Remote namespace are optional: they exist while this Peer may watch the
  // account. Each is read only inside the scope that injects it.
  const present = { accountUi: false, accountSignIn: false }
  let readProfile: (() => Promise<DeepseekChatImportAccount | null>) | undefined
  ctx.inject(['accountUi', 'remote.account'], (scope: Context) => {
    scope.effect(() => {
      readProfile = async () => {
        const profile = await scope.remote.account.getProfile(scope.accountUi.clientMetadata(ctx.locale.getSnapshot().active))
        if (!profile.ok || profile.value?.status !== 'ready') return null
        const { name, contact, avatarUrl } = profile.value.value
        return { name, contact, avatarUrl: avatarUrl ?? null }
      }
      return () => { readProfile = undefined }
    }, 'deepseek-chat-import: account profile reader')
  })
  let revision = 0
  const publish = (): void => {
    const accountUi = present.accountUi ? ctx.get('accountUi') : undefined
    accountSource.set({
      offered: hostHasAccount && accountUi !== undefined,
      signedIn: accountUi?.getSnapshot().view?.status === 'credential-stored',
      canSignIn: present.accountSignIn,
      revision,
    })
  }
  for (const service of ['accountUi', 'accountSignIn'] as const) {
    ctx.inject([service], (scope: Context) => {
      scope.effect(() => {
        present[service] = true
        publish()
        return () => {
          present[service] = false
          publish()
        }
      }, `deepseek-chat-import: ${service} presence`)
    })
  }
  ctx.on('account-ui/change', (_state, reset) => {
    // A reset can replace the stored account while the status stays signed in, so the dialog reads the profile again.
    if (reset) revision += 1
    publish()
  })
  /** Reduce a Host answer or a transport failure to what the dialog shows. */
  const outcomeOf = (answer: UploadAnswer, transportFailure: 'upload-failed' | 'request-failed'): DeepseekChatImportOutcome => {
    if ('transport' in answer) return { ok: false, reason: transportFailure, message: answer.transport }
    // A Host failure carries its own message; only the browser's own size pre-check contributes a byte limit.
    if (!answer.ok) return { ok: false, reason: answer.error.reason, message: answer.error.message }
    return answer.reusedExportAt === undefined
      ? { ok: true, result: answer.value }
      : { ok: true, result: answer.value, reusedExportAt: answer.reusedExportAt }
  }
  /**
   * Reload the list after every attempt, so that it shows the imported Sessions, including Sessions written before
   * a failure or cancellation. A failed reload leaves the outcome intact.
   */
  const refreshSessions = (): Promise<void> =>
    ctx.sessions.refresh().catch((error: unknown) => { ctx.logger.warn('deepseek-chat-import: session list refresh failed', error) })
  const failures = createSnapshotStore<ImportFailureNotice | null>(null)
  let sequence = 0
  const toast: ImportToastInjected = { hooks: { importFailure: failures }, dismiss: () => { failures.set(null) } }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'deepseek-chat-import.failure', inject: () => toast,
  }, ImportToast))
  const injected: DeepseekChatImportInjected = {
    hooks: { accountSource },
    reportError: (text) => { failures.set({ text, sequence: ++sequence }) },
    readHostLimits: async () => {
      try {
        const limits = await ctx.remote.deepseekChatImport.limits(lifetime.signal)
        hostHasAccount = limits.ok && limits.value.account
        publish()
        return limits.ok ? limits.value.maxSessions : null
      } catch (error) {
        if (!lifetime.signal.aborted) ctx.logger.warn('deepseek-chat-import: reading the import limits failed', error)
        return null
      }
    },
    loadAccount: async () => {
      if (readProfile === undefined) return null
      try {
        return await readProfile()
      } catch (error) {
        ctx.logger.warn('deepseek-chat-import: reading the account profile failed', error)
        return null
      }
    },
    signIn: () => { ctx.get('accountSignIn')?.open() },
    formatTime: time => new Intl.DateTimeFormat(ctx.locale.getSnapshot().active, { dateStyle: 'medium', timeStyle: 'short' }).format(time),
    importAccount: async (workspaceId, onProgress, signal): Promise<DeepseekChatImportOutcome> => {
      const accountUi = present.accountUi ? ctx.get('accountUi') : undefined
      if (accountUi === undefined) return { ok: false, reason: 'signed-out', message: 'the account UI is not mounted' }
      try {
        const client = accountUi.clientMetadata(ctx.locale.getSnapshot().active)
        return outcomeOf(await importFromAccount(workspaceId, client, onProgress, signal), 'request-failed')
      } finally {
        await refreshSessions()
      }
    },
    importArchive: async (file, workspaceId, onProgress, signal): Promise<DeepseekChatImportOutcome> => {
      try {
        const limits = await ctx.remote.deepseekChatImport.limits(signal)
        if (!limits.ok) return { ok: false, reason: 'unknown', message: limits.error.message }
        const limit = limits.value.maxUploadBytes
        if (file.size > limit) return { ok: false, reason: 'too-large', message: `the file exceeds ${limit} bytes`, limit }
        return outcomeOf(await uploadArchive(file, workspaceId, onProgress, signal), 'upload-failed')
      } finally {
        await refreshSessions()
      }
    },
  }
  ctx.slots.inject('settings.general.group.data.item', () => ctx.slots.register({
    name: 'settings.general.group.data.item',
    id: 'deepseek-chat-import',
    order: 92,
    locale: NS,
    inject: () => injected,
  }, ImportSessionsRow))
}

/**
 * Mount the generated Remote contribution, then the UI that calls it.
 * @param ctx - browser plugin context.
 * @param contribution - generated `deepseekChatImport` Remote definitions.
 * @returns disposer withdrawing the UI before the Remote namespace.
 */
export async function mountImport(ctx: Context, contribution: TypertRemoteContribution): Promise<() => Promise<void>> {
  const unmountRemote = await ctx.remote.$mount(contribution)
  const ui = ctx.inject(['remote.deepseekChatImport', ...inject.slice(1)], registerUi)
  return async () => {
    await ui.dispose()
    await unmountRemote()
  }
}
