/**
 * The sidebar header action that adds a folder on another machine, the mark of the New Session workspace control,
 * and the Session panel row, over the generated `execHostOption` Remote.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
// Type-only: the header action list's declaration.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, remoteErrorOf, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { ExecHostOptionHost } from '../types.ts'
import { AddRemoteWorkspace, type AddRemoteWorkspaceFace } from './AddRemoteWorkspace.tsx'
import { ExecHostController } from './controller.ts'
import { ExecHostMark, type ExecHostMarkFace } from './ExecHostMark.tsx'
import { ExecHostRow } from './ExecHostRow.tsx'
import { ExecHostList } from './hosts.ts'
import { de, en, es, fr, ja, pt, ru, NS, zh } from './locales.ts'

/** Services the plugin needs before it registers. */
export const inject = ['remote', 'slots', 'locale']

/** The mark's id in `conversation.hero.workspace.mark`. */
const MARK_ID = 'exec-host.host'
/** The row's id in the Session panel's Environment section. */
const ROW_ID = 'exec-host.execution'
/** The action's id in the sidebar header's action list. */
const ACTION_ID = 'exec-host.add'

/**
 * Register the action "Add a folder on another machine" in the sidebar header while the Host lists at least one
 * execution host. With no host listed the plugin registers none, so the header is exactly what it is without this
 * plugin. The header's own "Add workspace" and its directory flow are never touched.
 * @param ctx - the browser plugin context, whose `remote.execHostOption` namespace is mounted.
 * @param hosts - the listed execution hosts.
 */
function offerRemoteWorkspaces(ctx: Context, hosts: SnapshotStore<readonly ExecHostOptionHost[]>): void {
  const face: AddRemoteWorkspaceFace = {
    hooks: { execHosts: hosts },
    connect: async (handle, signal, onProgress) => {
      try {
        for await (const progress of ctx.remote.execHostOption.connect(handle, signal)) onProgress(progress)
        return { ok: true, value: undefined }
      } catch (error) {
        // A stream reports its failure by throwing; one the Host did not code, such as a lost carrier, becomes internal.
        return { ok: false, error: remoteErrorOf(error) ?? new RemoteError('gateway/internal', String(error), {}) }
      }
    },
    listDirectories: async (handle, path, signal) => await ctx.remote.execHostOption.listDirectories(handle, path, signal),
    createWorkspace: async (handle, cwd) => await ctx.remote.execHostOption.createWorkspace(handle, cwd),
  }
  ctx.effect(() => {
    let withdraw: (() => void) | undefined
    const reconcile = (): void => {
      const offered = hosts.getSnapshot().length > 0
      if (offered === (withdraw !== undefined)) return
      if (withdraw !== undefined) {
        withdraw()
        withdraw = undefined
        return
      }
      withdraw = ctx.slots.inject('sidebar.workspaces.header.action', () => ctx.slots.register({
        name: 'sidebar.workspaces.header.action', id: ACTION_ID, locale: NS, inject: () => face,
      }, AddRemoteWorkspace))
    }
    const unsubscribe = hosts.subscribe(reconcile)
    reconcile()
    return () => {
      unsubscribe()
      withdraw?.()
    }
  }, 'execHost: remote workspaces')
}

/**
 * Register the header action, the mark of the New Session workspace control, and the row of the Session panel's
 * Environment section for this plugin's lifetime, with one host list for the page, which the action and the mark
 * read, and one controller for each Session whose row shows.
 * @param ctx - the browser plugin context, whose `remote.execHostOption` namespace is mounted.
 */
function registerUi(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'execHost: dictionaries')
  const hosts = new ExecHostList(ctx)
  ctx.effect(() => async () => { await hosts.dispose() }, 'execHost: host list')
  offerRemoteWorkspaces(ctx, hosts.store)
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
  const markFace: ExecHostMarkFace = { hooks: { execHosts: hosts.store, execHostsStatus: hosts.status } }
  ctx.slots.inject('conversation.hero.workspace.mark', () => ctx.slots.register({
    name: 'conversation.hero.workspace.mark', id: MARK_ID, locale: NS, inject: () => markFace,
  }, ExecHostMark))
  // After the working folder row (0) and before the checkout rows (20): where the folder's tool calls run.
  ctx.slots.inject('conversation.session.panel.environment.row', () => ctx.slots.register({
    name: 'conversation.session.panel.environment.row',
    id: ROW_ID,
    order: 10,
    locale: NS,
    inject: (sessionId: SessionId) => controllerOf(sessionId).face(),
  }, ExecHostRow))
}

/**
 * Mount the browser half and its Remote, withdrawing the registrations before the Remote.
 * @param ctx - Client runtime owning the Remote, dictionaries, and slots.
 * @param contribution - generated execution-host Remote definitions.
 * @returns disposer joining the registrations' withdrawal and the Remote's withdrawal.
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
