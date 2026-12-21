/**
 * Registers the reusable `code.viewer` Component Factory, its localized copy, and optional theme and keyboard
 * bindings for mounted code viewers.
 * @see [Use this package](../../README.md#use-this-package)
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { CodeViewer } from './CodeViewer.tsx'
import type { CodeViewerInjected, CodeViewerInput, FindShortcut } from './CodeViewer.tsx'
import { codeKeyAction } from './keys.ts'
import type { CodeKeyAction } from './keys.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import type { CodeViewerLocaleKey } from './locales.ts'

export type {
  CodeViewerInjected, CodeViewerInput, CodeViewerProps, CodeViewerScrollNavigation, FindShortcut,
} from './CodeViewer.tsx'
export type { CodeViewerLocaleKey } from './locales.ts'

const NS = 'codeViewer'
const FIND = { code: 'KeyF', modifiers: ['primary'] } as const

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code viewer controls, status notices, and search panel phrases. */
    codeViewer: CodeViewerLocaleKey
  }

  interface SlotFactoryMap {
    /**
     * Read-only CodeMirror code viewer with syntax highlighting, file-local search, and copy controls.
     */
    'code.viewer': {
      scope: 'root'
      props: CodeViewerInput
      locale: 'codeViewer'
      inject: CodeViewerInjected
    }
  }
}

/** Required browser services: the slot registry and locale service. */
export const inject = ['slots', 'locale']

/**
 * Register the `codeViewer` dictionaries, the `code.viewer` Component Factory, optional color-scheme synchronization
 * while the theme service is mounted, and — while the keyboard service is mounted — the fixed Find in file shortcut
 * plus key forwarding to the focused viewer's editor.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-code-viewer: dictionaries')
  const t = ctx.locale.bind(NS)
  // Action runners of the mounted editors, keyed by each editor's root element.
  const editors = new Map<Element, (action: CodeKeyAction) => void>()
  const findShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const colorScheme = createSnapshotStore<'light' | 'dark'>('light', { flush: 'sync' })
  const injected = (): CodeViewerInjected => ({
    registerEditor: (root, run) => {
      editors.set(root, run)
      return () => { editors.delete(root) }
    },
    hooks: { findShortcut, colorScheme },
  })
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'code.viewer',
    scope: 'root',
    locale: NS,
    inject: injected,
  }, CodeViewer), 'ui-code-viewer: code.viewer factory')
  ctx.inject(['theme'], (scope) => {
    scope.effect(() => {
      colorScheme.set(scope.theme.getTheme().active.colorScheme)
      const disposeListener = scope.on('theme/change', (snapshot) => {
        colorScheme.set(snapshot.active.colorScheme)
      })
      return () => {
        disposeListener()
        colorScheme.set('light')
      }
    }, 'ui-code-viewer: color scheme')
  })
  ctx.inject(['shortcuts'], (scope) => {
    const { binding, keys } = scope.shortcuts.describeBinding(FIND)
    /* v8 ignore next -- the primary modifier always resolves to one physical modifier. */
    if (binding === null) return
    const mac = binding.modifiers.includes('meta')
    const primary = mac ? 'meta' : 'control'
    // Only Find in file is listed: a fixed row reserves its bindings, so listing the other keys would stop Desktop
    // users from binding editable commands to combinations such as Mod+C or ArrowLeft.
    scope.effect(() => scope.shortcuts.registerFixed({
      id: 'codeViewer.find' as ShortcutCommandId, label: () => t('search'), keys, bindings: [FIND], group: 'application',
    }), 'ui-code-viewer: find shortcut')
    scope.effect(() => {
      findShortcut.set({ keys, aria: mac ? 'Meta+F' : 'Control+F' })
      return () => { findShortcut.set(undefined) }
    }, 'ui-code-viewer: find keycaps')
    scope.effect(() => scope.shortcuts.observeFixedInput((input) => {
      if (input.type === 'reset') return
      const { gesture, context } = input
      if (gesture.composing || gesture.defaultPrevented || context.modal !== null || context.target === null) return
      const root = context.target.closest('.cm-editor')
      if (root === null) return
      const run = editors.get(root)
      if (run === undefined) return
      const action = codeKeyAction(gesture, context.target, primary)
      if (action === undefined) return
      input.consume()
      run(action)
    }), 'ui-code-viewer: keyboard forwarding')
  })
}
