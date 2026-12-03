/**
 * Adaptive directory picker, browser face. Both picking surfaces are always
 * registered Factory providers; this plugin synchronously reads the Host's
 * boot-time backend advertisement from the page and registers the unified
 * `directory.browser` Factory forwarding to the selected provider, plus an
 * occupant in each of ui-workspace's three directory-flow holes that renders
 * only that unified name. Access gating is unchanged from the provider
 * packages: browse occupies unconditionally, native only while the current
 * Peer may invoke `directoryPicker/pick`.
 * @module @deepseek-ai/dsh-host-directory-picker-auto/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: the remoteAccess service merge and its RemoteEndpoint vocabulary.
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the directory-flow hole declarations and the SlotFactoryMap merges of both providers.
import type {} from '@deepseek-ai/dsh-client-ui-directory-picker-browse/client'
import type {} from '@deepseek-ai/dsh-client-ui-directory-picker-native/client'
import { DIRECTORY_PICKER_BACKEND_KEY } from '../advertisement.ts'
import { DirectoryFlow, type DirectoryFlowRouting, type DirectoryFlowSurface } from './flow.tsx'
import { DirectoryFlowOutlet } from './outlet.tsx'

/** Required services: the slot registry and, for native, the picker-access answers. */
export const inject = ['slots', 'remoteAccess']

/** Read the backend kind from the page global the Host injected before serving the page. */
function advertisedKind(): string | undefined {
  const value = (globalThis as typeof globalThis & Record<string, unknown>)[DIRECTORY_PICKER_BACKEND_KEY]
  if (typeof value !== 'object' || value === null || !('kind' in value)) return undefined
  return typeof value.kind === 'string' ? value.kind : undefined
}

/** Selection policy: map an advertised backend kind to its provider Factory. */
function surfaceFor(kind: string): DirectoryFlowSurface | undefined {
  switch (kind) {
    case 'browse': return 'directory.browser.web'
    case 'native': return 'directory.browser.native'
    default: return undefined
  }
}

/** The unified definition and the three occupancies, each an effect of the calling fiber. */
function* registrations(ctx: ClientContext, surface: DirectoryFlowSurface): Generator<() => void, void, void> {
  yield ctx.slots.registerFactory({
    name: 'directory.browser',
    scope: 'root',
    inject: (): DirectoryFlowRouting => ({ surface }),
  }, DirectoryFlow)
  yield ctx.slots.inject('conversation.hero.workspace.directoryFlow', () =>
    ctx.slots.register({ name: 'conversation.hero.workspace.directoryFlow' }, DirectoryFlowOutlet))
  yield ctx.slots.inject('sidebar.workspaces.directoryFlow', () =>
    ctx.slots.register({ name: 'sidebar.workspaces.directoryFlow' }, DirectoryFlowOutlet))
  yield ctx.slots.inject('workspace.picker.directoryFlow', () =>
    ctx.slots.register({ name: 'workspace.picker.directoryFlow' }, DirectoryFlowOutlet))
}

/**
 * Occupy the directory flows with the advertised provider. Browse registers
 * unconditionally, as its provider always has. Native registers only while
 * the current Peer may invoke `directoryPicker/pick` (owner-only; the owner
 * always has access), the same gate its provider definition follows; the
 * access controller reinstalls on the next grant and withdraws on revocation.
 * @param ctx - client root context carrying the injected services.
 */
export function apply(ctx: ClientContext): void {
  const surface = surfaceFor(advertisedKind() ?? '')
  if (surface === undefined) return
  if (surface === 'directory.browser.native') {
    ctx.remoteAccess.whenAccess('directoryPicker/pick', () => registrations(ctx, surface))
    return
  }
  // Running the generator performs each registration on this fiber; the
  // yielded disposers are owned by the registrations themselves.
  for (const _registration of registrations(ctx, surface)) { /* installed */ }
}
