/**
 * Registers the reusable `code.viewer` Component Factory, its localized copy, synced diff-highlighting limits, and
 * optional theme and keyboard bindings for mounted code viewers.
 * @see [Use this package](../../README.md#use-this-package)
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ShortcutCatalogEntry, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { modalSelector, observeComposition } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH, type CodeViewerConfig } from '../types.ts'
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
 * Register the `codeViewer` dictionaries, the `code.viewer` Component Factory, synced diff-highlighting limits,
 * optional color-scheme synchronization while the theme service is mounted, and — while the keyboard service is mounted
 * — the Find in file shortcut (yielding when a user-saved command binding claims Mod+F) plus key forwarding to the
 * focused viewer's editor.
 * @param ctx - client root context.
 * @param config - optional Host-synced configuration supplying `maxDiffHighlightLength`.
 */
export function apply(ctx: ClientContext, config?: SyncedConfig<CodeViewerConfig>): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-code-viewer: dictionaries')
  const t = ctx.locale.bind(NS)
  // Action runners of the mounted editors, keyed by each editor's root element.
  const editors = new Map<Element, (action: CodeKeyAction) => void>()
  const findShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const colorScheme = createSnapshotStore<'light' | 'dark'>('light', { flush: 'sync' })
  const readMaxDiffLength = (): number => config?.maxDiffHighlightLength.get() ?? DEFAULT_MAX_DIFF_HIGHLIGHT_LENGTH
  const maxDiffHighlightLength = createSnapshotStore<number>(readMaxDiffLength(), { flush: 'sync' })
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
    const run = editors.get(root)
    /* v8 ignore next -- root listener is removed when the editor unregisters. */
    if (run === undefined) return
    event.preventDefault()
    run(action)
  }

  if (config !== undefined) {
    ctx.effect(() => {
      maxDiffHighlightLength.set(readMaxDiffLength())
      return config.maxDiffHighlightLength.subscribe(() => {
        maxDiffHighlightLength.set(readMaxDiffLength())
      })
    }, 'ui-code-viewer: diff highlight limit')
  }

  const injected = (): CodeViewerInjected => ({
    registerEditor: (root, run) => {
      editors.set(root, run)
      root.addEventListener('keydown', handleSearchEscape as EventListener)
      return () => {
        root.removeEventListener('keydown', handleSearchEscape as EventListener)
        editors.delete(root)
      }
    },
    hooks: { findShortcut, colorScheme, maxDiffHighlightLength },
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
    const overlapsFind = (entry: ShortcutCatalogEntry): boolean =>
      entry.modified && entry.issue === null && entry.binding !== null
      && entry.binding.modifiers.length === 1 && entry.binding.modifiers[0] === primary
      && (entry.binding.code === 'KeyF' || entry.binding.secondCode === 'KeyF')
    let findReserved = false
    scope.effect(() => {
      const composition = observeComposition(document)
      searchEscapeState = { primary, composition }
      return () => {
        composition.dispose()
        searchEscapeState = undefined
      }
    }, 'ui-code-viewer: search escape')
    // Only Find in file is listed when unclaimed: a fixed row reserves its bindings, so yielding whenever an editable
    // command carries a user-saved Mod+F override preserves existing user keybindings across upgrades.
    scope.effect(() => {
      let releaseFixed: (() => void) | undefined
      const syncFindReservation = (): void => {
        if (scope.shortcuts.catalog.getSnapshot().some(overlapsFind)) {
          findReserved = false
          releaseFixed?.()
          releaseFixed = undefined
          findShortcut.set(undefined)
          return
        }
        if (!findReserved) {
          findReserved = true
          releaseFixed = scope.shortcuts.registerFixed({
            id: 'codeViewer.find' as ShortcutCommandId, label: () => t('search'), keys, bindings: [FIND], group: 'application',
          })
          findShortcut.set({ keys, aria: mac ? 'Meta+F' : 'Control+F' })
        }
      }
      syncFindReservation()
      const unsubscribe = scope.shortcuts.catalog.subscribe(syncFindReservation)
      return () => {
        unsubscribe()
        findReserved = false
        releaseFixed?.()
        findShortcut.set(undefined)
      }
    }, 'ui-code-viewer: find shortcut')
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
      if (!findReserved && (action === 'openSearchPanel' || action === 'focusSearchField')) return
      input.consume()
      run(action)
    }), 'ui-code-viewer: keyboard forwarding')
  })
}
