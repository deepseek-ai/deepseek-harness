/**
 * Browser half of the browse directory-picker backend. Registers two Component
 * Factories backed by the package-local in-app directory dialog (figma
 * `Harness` 813-23126 family): `directory.browser.web` adapts it to the Host's
 * `directoryPicker/list`/`directoryPicker/createDirectory` primitives for
 * workspace directory flows, and `directory.browser.dialog` offers the same
 * dialog to an owner with its own listing source. This package occupies no
 * slot by itself: the definitions are registered unconditionally, and
 * `dsh-host-directory-picker-auto`'s browser half selects the browse provider
 * at boot. The dialog's copy is locale-registered here — the flow package
 * owns its own strings.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the SlotFactoryMap merge below and the hole owner's conversation contract.
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the locale service merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowseFlowInjected, DirectoryBrowserDialogProps } from './flow.ts'
import { BrowseDirectoryFlow, DirectoryBrowserDialog } from './flow.ts'
import { de, en, es, fr, ja, NS, pt, ru, zh } from './locales.ts'

export type { DirectoryBrowserDialogProps } from './flow.ts'
export type { DirectoryBrowserListing } from './DirectoryBrowser.tsx'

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
    'directory.browser.web': {
      scope: 'root'
      props: DirectoryFlowOwnerProps
      inject: BrowseFlowInjected
    }
    /**
     * Reusable in-app directory dialog for an owner with its own directory
     * source. Input props carry the listing call, optional child creation,
     * dialog state, and pick callbacks; the Factory injects its localized copy.
     * Nothing renders where the provider is not composed.
     */
    'directory.browser.dialog': {
      scope: 'root'
      props: DirectoryBrowserDialogProps
      inject: { t: TranslateNS<typeof NS> }
    }
  }
}

/** Required services (cordis fiber inject): the slot registry, workspace UI service, and locale. */
export const inject = ['slots', 'uiWorkspace', 'locale']

/**
 * Client plugin body: register the dialog's dictionaries and both Factory
 * definitions, all owned by this plugin's fiber.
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
    name: 'directory.browser.web',
    scope: 'root',
    inject: injected,
  }, BrowseDirectoryFlow)
  ctx.slots.registerFactory({
    name: 'directory.browser.dialog',
    scope: 'root',
    inject: (): { t: TranslateNS<typeof NS> } => ({ t: ctx.locale.bind(NS) }),
  }, DirectoryBrowserDialog)
}
