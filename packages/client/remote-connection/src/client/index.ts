/** Remote connection settings registration; invitation credentials stay in this plugin's memory. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import remoteConnectionRemote from '@deepseek-ai/dsh-client-remote-connection/remote'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-device-hub/client'
import { deviceLocales } from './device-locales.ts'
import { DeviceSection } from './DeviceSection.tsx'
import { DeviceOperations } from './device-operations.ts'
import { DeviceLogoutToast } from './DeviceLogoutToast.tsx'
import { RemoteConnectionController } from './remote-connection-controller.ts'
import { LoginLinkController } from './login-link-controller.ts'
import { LoginLinkToast } from './LoginLinkToast.tsx'
import { RemoteConnectionSection } from './RemoteConnectionSection.tsx'
import { RemoteConnectionSettings } from './RemoteConnectionSettings.tsx'
import { PairingApproval } from './pairing-approval.ts'
import { requestsResource } from './pairing-resource.ts'
import { PairingToast, type PairingInjected } from './PairingRequests.tsx'
import { en, zh, ja, es, fr, de, ru, pt, type RemoteConnectionLocaleKey } from './locales.ts'

export type { RemoteConnectionContentProps, RemoteConnectionExtensionProps } from './slots.ts'
export type { RemoteConnectionState } from './remote-connection-controller.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Remote connection settings copy. */
    remoteConnection: RemoteConnectionLocaleKey
  }
}

/** Services consumed by the settings registration. */
export const inject = ['slots', 'locale', 'remote', 'remoteAccess', 'resources', 'connection']

/**
 * Mount the Remote and register the browser settings section and polling.
 * @param ctx - Browser context providing the settings slot and authenticated Remote.
 * @returns After the generated service and any browser settings registrations are ready.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(remoteConnectionRemote)
  if ('dshDesktop' in globalThis) return
  ctx.effect(() => ctx.locale.register('remoteConnection', { en, zh, ja, es, fr, de, ru, pt }), 'remote-connection: dictionaries')
  let loginLink: LoginLinkController | undefined
  function checkOnFailure<Args extends unknown[], T>(call: (...args: Args) => Promise<RemoteResult<T>>) {
    return async (...args: Args): Promise<RemoteResult<T>> => {
      const recheck = loginLink?.captureAccessCheck()
      const result = await call(...args)
      if (!result.ok && (
        result.error.code === 'gateway/internal' || result.error.code === 'remote-access/denied' || result.error.code === 'remote-connection/owner-required'
      )) void recheck?.()
      return result
    }
  }
  ctx.inject(['remote.deviceHub'], (scope) => {
    scope.remoteAccess.whenAccess('deviceHub/list', function* () {
      yield scope.locale.register('remoteDevices', deviceLocales)
      const operations = new DeviceOperations({ requestLogout: checkOnFailure(scope.remote.deviceHub.requestLogout) })
      yield scope.on('connection/reset', () => { operations.reset() })
      yield scope.remoteAccess.whenAccess('deviceHub/requestLogout', () => {
        operations.setAvailable(true)
        return () => { operations.setAvailable(false) }
      })
      const face = operations.inject()
      yield scope.slots.inject('settings.remoteConnection.extensions', () => scope.slots.register({
        name: 'settings.remoteConnection.extensions', id: 'devices', order: 0, locale: 'remoteDevices',
        inject: () => ({ ...face, hooks: { ...face.hooks, locale: scope.locale } }),
      }, DeviceSection))
      yield scope.slots.inject('shell.overlay', () => scope.slots.register({
        name: 'shell.overlay', id: 'remote-connection-device-logout', locale: 'remoteDevices', inject: () => face,
      }, DeviceLogoutToast))
    })
  })
  const t = ctx.locale.bind('remoteConnection')
  ctx.inject(['remote.remoteConnection'], (scope) => {
    const remote = scope.remote.remoteConnection
    const { generation } = scope.get('connection') as ConnectionHandle
    const controller = new RemoteConnectionController({
      status: checkOnFailure(remote.status), create: checkOnFailure(remote.create), cancel: checkOnFailure(remote.cancel),
    })
    const link = new LoginLinkController(remote, writeClipboard,
      () => controller.store.getSnapshot().deployment?.url ?? null,
      () => controller.store.getSnapshot().deployment?.loginUrlAllowed === true,
      window.location.origin,
      async signal => (await fetch(new URL('.', document.baseURI), {
        method: 'HEAD', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      })).ok)
    const pairing = requestsResource({ pairingRequests: checkOnFailure(remote.pairingRequests) })
    const approval = new PairingApproval({ decidePairing: checkOnFailure(remote.decidePairing) }, id => pairing.confirmed(id))
    const pairingFace = (): PairingInjected => ({
      hooks: { approval: approval.state },
      decide: (id, decision) => approval.decide(id, decision),
      dismiss: () => { approval.dismiss() },
    })
    const invitationFace = controller.inject()
    const linkFace = link.inject()
    const approvalFace = pairingFace()
    const face = {
      ...invitationFace, ...linkFace, ...approvalFace,
      hooks: { ...invitationFace.hooks, ...linkFace.hooks, ...approvalFace.hooks },
    }
    scope.effect(() => () => controller.dispose(), 'remote-connection: invitation lifetime')
    scope.effect(() => {
      loginLink = link
      return () => {
        loginLink = undefined
        return link.dispose()
      }
    }, 'remote-connection: login link')
    let visiting = false
    const activateLink = () => {
      if (!visiting || generation.getSnapshot() === undefined) return
      link.setActive(true)
    }
    const visit = () => {
      visiting = true
      activateLink()
      const state = controller.store.getSnapshot()
      if (state.deployment !== null) void link.load()
      else if (generation.getSnapshot() !== undefined && state.phase === 'error') void controller.load()
      return () => {
        visiting = false
        link.leave()
      }
    }
    let deployment = controller.store.getSnapshot().deployment
    scope.effect(() => controller.store.subscribe(() => {
      const previous = deployment
      deployment = controller.store.getSnapshot().deployment
      if (previous === deployment) return
      if (previous?.url !== deployment?.url || previous?.loginUrlAllowed !== deployment?.loginUrlAllowed) link.invalidate()
      else if (link.store.getSnapshot().phase !== 'unverified') return
      if (deployment !== null) void link.load()
    }), 'remote-connection: login address')
    scope.effect(() => {
      const sync = () => {
        link.setActive(false)
        if (generation.getSnapshot() !== undefined) {
          activateLink()
          void controller.reconnect()
        }
      }
      const unsubscribe = generation.subscribe(sync)
      sync()
      return unsubscribe
    }, 'remote-connection: login connection')
    scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id: 'remote-connection', order: 25,
      label: () => t('title'),
      inject: () => ({ visit }),
      children: {
        'settings.remoteConnection.content': { kind: 'single', scope: 'root', inject: face },
        'settings.remoteConnection.extensions': { kind: 'list', scope: 'root', inject: face },
      },
    }, RemoteConnectionSettings))
    scope.slots.inject('settings.remoteConnection.content', () => scope.slots.register({
      name: 'settings.remoteConnection.content', locale: 'remoteConnection',
    }, RemoteConnectionSection))
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'remote-connection-copy', locale: 'remoteConnection', inject: () => linkFace,
    }, LoginLinkToast))
    scope.remoteAccess.whenAccess('remoteConnection/pairingRequests', function* () {
      approval.activate()
      yield () => { approval.dispose() }
      yield scope.resources.register(pairing.provider)
      yield scope.slots.inject('shell.overlay', () => scope.slots.register({
        name: 'shell.overlay', id: 'remote-connection-pairing-notice', locale: 'remoteConnection', inject: pairingFace,
      }, PairingToast))
    })
  })
}
