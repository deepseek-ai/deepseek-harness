/** Opt-in new file preview: a General settings switch replaces the Code renderer's body with a read-only CodeMirror editor. */
import type { Context } from '@deepseek-ai/cordis'
import type { SyncedConfigRef } from '@deepseek-ai/dsh-client-config/types'
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '../index.ts'
import { SourceBody } from './SourceBody.tsx'
import type { FindShortcut, SourceInjected } from './SourceBody.tsx'
import { SettingsRow } from './SettingsRow.tsx'
import type { NewFilePreviewSettings, SettingsRowInjected } from './SettingsRow.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** The builtin Code renderer whose keyed body this module shadows; registered by `../code/index.ts`. */
const CODE_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/code'
const NS = 'sidebarSourcePreview'
/** Host entry whose `newFilePreview` field the settings switch edits. */
const SETTINGS_ENTRY = 'ui-sidebar-documentpreview'
const FIND = { code: 'KeyF', modifiers: ['primary'] } as const
/** Shadowing rank below the default 0 of the Code body, so this body renders in its place. */
const SHADOW_PRIORITY = -1

/**
 * Register the settings switch, and while the synced field is on, the editor body under the Code renderer's key and
 * its find shortcut. The Code renderer's metadata, viewer-menu entry, and default body stay unchanged.
 * @param ctx - owning plugin context.
 * @param newFilePreview - this package's synced `newFilePreview` field; the switch writes it through the settings form.
 */
export function apply(ctx: Context, newFilePreview: SyncedConfigRef<boolean | undefined>): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind(NS)
  const form = ctx.configForms.get<NewFilePreviewSettings>(SETTINGS_ENTRY)
  ctx.effect(() => ctx.configForms.whileServed([SETTINGS_ENTRY], () => ctx.slots.inject('settings.general.group.display.item', () =>
    ctx.slots.register({
      name: 'settings.general.group.display.item', id: 'new-file-preview', order: 35, locale: NS,
      inject: (): SettingsRowInjected => ({
        hooks: { newFilePreview: form },
        setEnabled: enabled => form.set('newFilePreview', enabled),
      }),
    }, SettingsRow))), 'ui-sidebar-documentpreview: new file preview setting')

  // Find in file stays editor-local; the fixed row reserves Mod+F against editable bindings and supplies its keycaps.
  const findShortcut = createSnapshotStore<FindShortcut | undefined>(undefined, { flush: 'sync' })
  const enabled = (): boolean => newFilePreview.get() === true
  /**
   * Keep a registration alive exactly while the synced field is on.
   * @param register - registers the contribution and returns its disposer.
   * @returns the disposer ending the watch and any live registration.
   */
  const whileEnabled = (register: () => () => void): () => void => {
    let dispose: (() => void) | undefined
    const sync = (): void => {
      if (enabled() === (dispose !== undefined)) return
      if (enabled()) {
        dispose = register()
        return
      }
      dispose?.()
      dispose = undefined
    }
    const unsubscribe = newFilePreview.subscribe(sync)
    sync()
    return () => {
      unsubscribe()
      dispose?.()
    }
  }

  ctx.effect(() => whileEnabled(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register(
    {
      name: 'sidebar.right.tab.document', key: CODE_BODY_ID, priority: SHADOW_PRIORITY, locale: NS,
      inject: (): SourceInjected => ({ hooks: { findShortcut } }),
    }, SourceBody,
  ))), 'ui-sidebar-documentpreview: new file preview body')

  ctx.inject(['shortcuts'], (scope) => {
    const described = scope.shortcuts.describeBinding(FIND)
    /* v8 ignore next -- the primary modifier always resolves to one physical modifier. */
    if (described.binding === null) return
    const { keys, binding } = described
    scope.effect(() => whileEnabled(() => {
      const dispose = scope.shortcuts.registerFixed({
        id: 'documentPreview.source.find' as ShortcutCommandId, label: () => t('search'),
        keys, bindings: [FIND], group: 'application',
      })
      findShortcut.set({ keys, modifier: binding.modifiers.includes('meta') ? 'meta' : 'control' })
      return () => {
        findShortcut.set(undefined)
        dispose()
      }
    }), 'ui-sidebar-documentpreview: new file preview find shortcut')
  })
}
