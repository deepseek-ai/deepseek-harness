/**
 * Registers the reusable `code.viewer` Component Factory, its localized copy, and optional theme and keyboard bindings
 * for mounted code viewers.
 * @see [Use this package](../../README.md#use-this-package)
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { modalSelector, observeComposition } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { LazyCodeViewer } from './LazyCodeViewer.tsx'
import type { CodeViewerInjected, CodeViewerInput, FindShortcut } from './LazyCodeViewer.tsx'
import type { PreviewEditor } from './editor.ts'
import { codeKeyAction } from './keys.ts'
import type { CodeKeyAction } from './keys.ts'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import type { CodeViewerLocaleKey } from './locales.ts'

export type {
  CodeViewerEditState, CodeViewerInjected, CodeViewerInput, CodeViewerProps, CodeViewerRetention, CodeViewerScrollNavigation,
  FindShortcut,
} from './LazyCodeViewer.tsx'
export type { CodeViewerLocaleKey } from './locales.ts'

const NS = 'codeViewer'
const FIND = { code: 'KeyF', modifiers: ['primary'] } as const
const SAVE = { code: 'KeyS', modifiers: ['primary'] } as const

/** Actions still forwarded in edit mode, where CodeMirror's own keymaps handle every other key. */
const EDIT_ACTIONS = new Set<CodeKeyAction>([
  'save', 'selectNextOccurrence', 'openSearchPanel', 'focusSearchField', 'closeSearchPanel', 'findNext', 'findPrevious',
])

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code viewer controls, status notices, and search panel phrases. */
    codeViewer: CodeViewerLocaleKey
  }

  interface SlotFactoryMap {
    /**
     * CodeMirror code viewer with syntax highlighting, file-local search, copy controls, and optional in-place editing.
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
 * while the theme service is mounted, and — while the keyboard service is mounted — the Find in file and Save shortcuts
 * (yielding when a user-saved command binding claims Mod+F or Mod+S) plus key forwarding to the focused viewer's editor.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-code-viewer: dictionaries')
  const t = ctx.locale.bind(NS)
  // Action runners of the mounted editors, keyed by each editor's root element.
  const editors = new Map<Element, { readonly run: (action: CodeKeyAction) => void; readonly isEditing: () => boolean }>()
  // Editors of unmounted viewers, by the caller's retention key.
  let disposed = false
  const retainedEditors = new Map<string, {
    readonly editor: PreviewEditor
    readonly address: string
    readonly release: () => void
  }>()
  const dropRetained = (key: string): void => {
    const entry = retainedEditors.get(key)
    if (entry === undefined) return
    retainedEditors.delete(key)
    entry.release()
    entry.editor.destroy()
  }
  const findShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const saveShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const colorScheme = createSnapshotStore<'light' | 'dark'>('light', { flush: 'sync' })
  let searchEscapeState: {
    readonly primary: 'meta' | 'control'
    readonly composition: ReturnType<typeof observeComposition>
  } | undefined

  // Handle Escape inside `.cm-search` at the editor root so it runs before document-level dismiss listeners (such as
  // an open sidebar file navigator) while remaining inactive when no keyboard service is mounted.
  const handleSearchEscape = (event: KeyboardEvent): void => {
    if (searchEscapeState === undefined || event.defaultPrevented || searchEscapeState.composition.guards(event)) return
    if (!(event.target instanceof Element) || document.querySelector(modalSelector) !== null) return
    const action = codeKeyAction({
      code: event.code, control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey,
      repeat: event.repeat, composing: false, defaultPrevented: false,
    }, event.target, searchEscapeState.primary)
    if (action !== 'closeSearchPanel') return
    const root = event.currentTarget
    /* v8 ignore next -- handleSearchEscape is only attached to registered editor Element roots. */
    if (!(root instanceof Element)) return
    const entry = editors.get(root)
    /* v8 ignore next -- root listener is removed when the editor unregisters. */
    if (entry === undefined) return
    event.preventDefault()
    entry.run(action)
  }

  const injected = (): CodeViewerInjected => ({
    registerEditor: (root, run, isEditing) => {
      editors.set(root, { run, isEditing })
      root.addEventListener('keydown', handleSearchEscape as EventListener)
      return () => {
        root.removeEventListener('keydown', handleSearchEscape as EventListener)
        editors.delete(root)
      }
    },
    retainEditor: (editor, retention) => {
      dropRetained(retention.key)
      if (disposed || retention.signal.aborted) {
        editor.destroy()
        return
      }
      editor.detach()
      const onAbort = (): void => { dropRetained(retention.key) }
      retention.signal.addEventListener('abort', onAbort, { once: true })
      retainedEditors.set(retention.key, {
        editor,
        address: retention.address,
        release: () => { retention.signal.removeEventListener('abort', onAbort) },
      })
    },
    adoptEditor: (key, address) => {
      const entry = retainedEditors.get(key)
      if (entry === undefined) return undefined
      if (entry.address !== address) {
        dropRetained(key)
        return undefined
      }
      retainedEditors.delete(key)
      entry.release()
      return entry.editor
    },
    hooks: { findShortcut, saveShortcut, colorScheme },
  })
  ctx.effect(() => () => {
    disposed = true
    for (const key of [...retainedEditors.keys()]) dropRetained(key)
  }, 'ui-code-viewer: retained editors')
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'code.viewer',
    scope: 'root',
    locale: NS,
    inject: injected,
  }, LazyCodeViewer), 'ui-code-viewer: code.viewer factory')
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
    const { binding } = scope.shortcuts.describeBinding(FIND)
    /* v8 ignore next -- the primary modifier always resolves to one physical modifier. */
    if (binding === null) return
    const mac = binding.modifiers.includes('meta')
    const primary = mac ? 'meta' : 'control'
    scope.effect(() => {
      const composition = observeComposition(document)
      searchEscapeState = { primary, composition }
      return () => {
        composition.dispose()
        searchEscapeState = undefined
      }
    }, 'ui-code-viewer: search escape')
    const rows = [
      { id: 'codeViewer.find' as ShortcutCommandId, gesture: FIND, label: () => t('search'), shortcut: findShortcut },
      { id: 'codeViewer.save' as ShortcutCommandId, gesture: SAVE, label: () => t('save'), shortcut: saveShortcut },
    ]
    // Only these two keys are listed. A fixed row reserves its key, so yielding whenever an editable command carries a
    // user-saved override of that key preserves existing user keybindings across upgrades.
    for (const { id, gesture, label, shortcut } of rows) {
      scope.effect(() => {
        const { keys } = scope.shortcuts.describeBinding(gesture)
        const claims = (entry: ShortcutCatalogEntry): boolean =>
          entry.modified && entry.issue === null && entry.binding !== null
          && entry.binding.modifiers.length === 1 && entry.binding.modifiers[0] === primary
          && (entry.binding.code === gesture.code || entry.binding.secondCode === gesture.code)
        let release: (() => void) | undefined
        const sync = (): void => {
          if (scope.shortcuts.catalog.getSnapshot().some(claims)) {
            shortcut.set(undefined)
            release?.()
            release = undefined
          } else if (shortcut.getSnapshot() === undefined) {
            // Registering the row publishes the catalog, which runs this again.
            shortcut.set({ keys, aria: `${mac ? 'Meta' : 'Control'}+${gesture.code.slice(-1)}` })
            release = scope.shortcuts.registerFixed({ id, label, keys, bindings: [gesture], group: 'application' })
          }
        }
        sync()
        const unsubscribe = scope.shortcuts.catalog.subscribe(sync)
        return () => {
          unsubscribe()
          release?.()
          shortcut.set(undefined)
        }
      }, `ui-code-viewer: ${id} shortcut`)
    }
    scope.effect(() => scope.shortcuts.observeFixedInput((input) => {
      if (input.type === 'reset') return
      const { gesture, context } = input
      if (gesture.composing || gesture.defaultPrevented || context.modal !== null || context.target === null) return
      const root = context.target.closest('.cm-editor')
      if (root === null) return
      const entry = editors.get(root)
      if (entry === undefined) return
      const action = codeKeyAction(gesture, context.target, primary)
      if (action === undefined) return
      if (entry.isEditing() && !EDIT_ACTIONS.has(action)) return
      if (findShortcut.getSnapshot() === undefined && (action === 'openSearchPanel' || action === 'focusSearchField')) return
      // Outside edit mode Mod+S keeps its browser behavior; in edit mode the viewer takes it even when it cannot save.
      if (action === 'save' && (saveShortcut.getSnapshot() === undefined || root.closest('[data-code-viewer-editing]') === null)) return
      input.consume()
      entry.run(action)
    }), 'ui-code-viewer: keyboard forwarding')
  })
}
