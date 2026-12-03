/**
 * Browser half of the native directory-picker backend: registers the reusable
 * `directory.browser.native` Component Factory, a renderless driver that opens
 * the local desktop bridge or the Host's OS chooser. This package occupies no
 * slot by itself: the definition is live while the current Peer may invoke the
 * picker, and `dsh-host-directory-picker-auto`'s browser half selects it at boot.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the remoteAccess service merge (ctx.remoteAccess).
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
// Type-only: pulls the SlotFactoryMap merge below and the hole owner's conversation contract.
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { NativeFlowInjected } from './flow.ts'
import { NativeDirectoryFlow } from './flow.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /**
     * Native picking interaction. Renderless: each rising `open` drives one
     * local desktop or Host OS chooser and reports exactly one outcome through
     * `onPicked`, `onCancel`, or `onError`. Input props are the owner
     * conversation of a directory-flow hole.
     */
    'directory.browser.native': {
      scope: 'root'
      props: DirectoryFlowOwnerProps
      inject: NativeFlowInjected
    }
  }
}

/** Required services (cordis fiber inject): the slot registry, workspace UI service, and access. */
export const inject = ['slots', 'uiWorkspace', 'remoteAccess']

/**
 * Client plugin body: while the current Peer may open the Host's directory
 * chooser, keep the renderless native Factory definition registered. The
 * definition is a contribution owned by this plugin's fiber; withdrawing
 * access unregisters it, and the next grant registers it again.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const desktop = (globalThis as typeof globalThis & {
    __DSH_DIRECTORY_PICKER__?: NativeFlowInjected
  }).__DSH_DIRECTORY_PICKER__
  const pick = desktop === undefined ? () => ctx.uiWorkspace.pickDirectory() : () => desktop.pick()
  const injected = (): NativeFlowInjected => ({ pick })
  ctx.remoteAccess.whenAccess('directoryPicker/pick', () =>
    ctx.slots.registerFactory({
      name: 'directory.browser.native',
      scope: 'root',
      inject: injected,
    }, NativeDirectoryFlow))
}
