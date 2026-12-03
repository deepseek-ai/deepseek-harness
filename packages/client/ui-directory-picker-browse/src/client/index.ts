/**
 * Browser half of the browse directory-picker backend: registers the reusable
 * `directoryPicker.browse` Component Factory, the in-app Select Workspace
 * Directory dialog (figma `Harness` 813-23126 family) driving the Host's
 * `directoryPicker/list`/`directoryPicker/createDirectory` primitives. This
 * package occupies no slot by itself: the Factory is registered
 * unconditionally, and `dsh-host-directory-picker-auto`'s browser half selects
 * it at boot. The dialog's copy is locale-registered here — the flow package
 * owns its own strings.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the SlotFactoryMap merge below and the hole owner's conversation contract.
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the locale service merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { BrowseFlowInjected } from './flow.ts'
import { BrowseDirectoryFlow } from './flow.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    /**
     * In-app browse picking interaction, from an owner's `open` request to its
     * one outcome. Input props are the owner conversation of a directory-flow
     * hole; the Factory injects the Host listing/creation primitives and its
     * own copy. A confirmed directory reaches `onPicked`, dismissal reaches
     * `onCancel`, and browse failures stay inside the dialog's alert surfaces
     * rather than driving `onError`.
     */
    'directoryPicker.browse': {
      scope: 'root'
      props: DirectoryFlowOwnerProps
      inject: BrowseFlowInjected
    }
  }
}

/** Required services (cordis fiber inject): the slot registry, workspace UI service, and locale. */
export const inject = ['slots', 'uiWorkspace', 'locale']

/**
 * Client plugin body: register the dialog's dictionaries and its Factory
 * definition, both owned by this plugin's fiber.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'directory-picker-browse: dialog dictionaries')

  const injected = (): BrowseFlowInjected => ({
    listDirectory: (path, signal) => ctx.uiWorkspace.listDirectory(path, signal),
    createDirectory: (path, name) => ctx.uiWorkspace.createDirectory(path, name),
    t: ctx.locale.bind(NS),
  })
  // One definition replaces the former three hole registrations. It depends
  // on no parent declaration and is live for this plugin's lifetime whether
  // or not a backend is mounted or any occurrence renders it.
  ctx.slots.registerFactory({
    name: 'directoryPicker.browse',
    scope: 'root',
    inject: injected,
  }, BrowseDirectoryFlow)
}
