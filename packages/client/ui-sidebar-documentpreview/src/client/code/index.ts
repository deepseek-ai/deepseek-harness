/** Code preview metadata, body, and keyboard forwarding registered through the public document extension points. */
import type { Context } from '@deepseek-ai/cordis'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { CODE_HIGHLIGHT_EXTENSIONS } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '../index.ts'
import { CodeBody } from './CodeBody.tsx'
import type { CodeInjected, FindShortcut } from './CodeBody.tsx'
import { codeKeyAction } from './keys.ts'
import type { CodeKeyAction } from './keys.ts'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

const ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const NS = 'sidebarCodePreview'
const FIND = { code: 'KeyF', modifiers: ['primary'] } as const

/**
 * Register localized metadata and the matching keyed document body. While the keyboard service is mounted, also list
 * Find in file in the shortcut reference and forward the keys that `keys.ts` lists to the focused preview's editor.
 * @param ctx - owning plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.documentPreviews.register({
    id: ID,
    extensions: CODE_HIGHLIGHT_EXTENSIONS,
    priority: 'builtin',
    title: () => t('title'),
    loading: 'text-pages',
    wrap: true,
    sourceLines: true,
  }))
  // Action runners of the mounted editors, keyed by each editor's root element.
  const editors = new Map<Element, (action: CodeKeyAction) => void>()
  const findShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const inject = (): CodeInjected => ({
    registerEditor: (root, run) => {
      editors.set(root, run)
      return () => { editors.delete(root) }
    },
    hooks: { findShortcut },
  })
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register(
    { name: 'sidebar.right.tab.document', key: ID, locale: NS, inject }, CodeBody,
  )))
  ctx.inject(['shortcuts'], (scope) => {
    const { binding, keys } = scope.shortcuts.describeBinding(FIND)
    /* v8 ignore next -- the primary modifier always resolves to one physical modifier. */
    if (binding === null) return
    const mac = binding.modifiers.includes('meta')
    const primary = mac ? 'meta' : 'control'
    // Only Find in file is listed: a fixed row reserves its bindings, so listing the other keys would stop Desktop
    // users from binding editable commands to combinations such as Mod+C or ArrowLeft.
    scope.effect(() => scope.shortcuts.registerFixed({
      id: 'documentPreview.code.find' as ShortcutCommandId, label: () => t('search'), keys, bindings: [FIND], group: 'application',
    }), 'ui-sidebar-documentpreview: code find shortcut')
    scope.effect(() => {
      findShortcut.set({ keys, aria: mac ? 'Meta+F' : 'Control+F' })
      return () => { findShortcut.set(undefined) }
    }, 'ui-sidebar-documentpreview: code find keycaps')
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
    }), 'ui-sidebar-documentpreview: code keys')
  })
}
