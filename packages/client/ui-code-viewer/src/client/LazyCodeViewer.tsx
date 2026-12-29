/**
 * CodeMirror code viewer: syntax highlighting, search, copy controls, and optional editing. The viewer body loads on
 * first use through `React.lazy` and `Suspense` so the CodeMirror runtime, toolbar, and grammars stay out of
 * application startup.
 */
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CodeKeyAction } from './keys.ts'
import type {} from './index.ts'
import type { PreviewEditor } from './editor.ts'
import css from './LazyCodeViewer.module.css'

/** Actions of one mounted code viewer that its caller can perform. */
export interface CodeViewerScrollNavigation {
  /** Reveal and highlight a 1-based loaded source line. */
  readonly revealLine: (line: number) => void
  /** Restore a vertical scroll offset in pixels after viewport measurement. */
  readonly restoreScroll: (top: number) => void
  /**
   * Save the edited text through `onSave`, also while `conflict` disables the viewer's own controls: the caller calls
   * this once the user has chosen to overwrite the outside change.
   */
  readonly save?: () => void
}

/** Keycaps and ARIA combination of the find or save shortcut listed in the shortcut reference. */
export interface FindShortcut {
  /** Localized keycap labels displayed in the button tooltip. */
  readonly keys: readonly string[]
  /** Value for the button's `aria-keyshortcuts` attribute. */
  readonly aria: string
}

/** Keyboard forwarding to mounted viewers and optional shortcut and color-scheme bindings. */
export interface CodeViewerInjected {
  /**
   * Receive forwarded actions for keys pressed inside one mounted editor until the returned disposer runs.
   * @param root - the editor's root element.
   * @param run - performs one forwarded action on that editor.
   * @param isEditing - whether the editor is in edit mode.
   * @returns disposer ending the registration.
   */
  registerEditor(root: Element, run: (action: CodeKeyAction) => void, isEditing: () => boolean): () => void
  /**
   * Keep the editor of a viewer that unmounts in edit mode until the next viewer with the same retention key mounts,
   * `retention.signal` aborts, or the plugin unloads.
   * @param editor - editor of the unmounted viewer.
   * @param retention - retention key, content address, and lifetime.
   */
  retainEditor(editor: PreviewEditor, retention: CodeViewerRetention): void
  /**
   * Take back the editor kept for a retention key; one that shows another address is destroyed instead.
   * @param key - retention key of the mounting viewer.
   * @param address - content address the mounting viewer shows.
   * @returns the kept editor, or `undefined` when none matches.
   */
  adoptEditor(key: string, address: string): PreviewEditor | undefined
  /** Observable hook sources bound by the slot renderer. */
  hooks: {
    /** Active find shortcut keycaps, or `undefined` when absent or yielded to a user-saved shortcut override. */
    findShortcut: ObservableSnapshot<FindShortcut | undefined>
    /** Active save shortcut keycaps, or `undefined` when absent or yielded to a user-saved shortcut override. */
    saveShortcut: ObservableSnapshot<FindShortcut | undefined>
    /** Active application color scheme, or `'light'` when the theme service is absent. */
    colorScheme: ObservableSnapshot<'light' | 'dark'>
  }
}

/** Editing state and callbacks of a caller that lets the user change the displayed code. */
export interface CodeViewerEditState {
  /** Whether the viewer is in edit mode. */
  readonly editing: boolean
  /**
   * The loaded document that `code` comes from, compared by reference. Another object makes the editor take `code` and
   * drop the edited text and its undo history, even when the text is the same, as after a reload; a save keeps the object.
   */
  readonly document?: object | undefined
  /** Whether the edited text differs from the last saved or loaded one, as reported through `onDirtyChange`. */
  readonly dirty?: boolean | undefined
  /** Whether a save is pending, which disables another one; typing goes on and stays unsaved. */
  readonly saving?: boolean | undefined
  /** Whether a load that starts edit mode or replaces the edited text is pending; the text cannot change until it ends. */
  readonly loading?: boolean | undefined
  /** Whether an outside change that the caller has not resolved yet disables saving. */
  readonly conflict?: boolean | undefined
  /** Ask the caller to start edit mode with the complete text in `code`. */
  readonly onEnterEdit: () => void
  /** Ask the caller to end edit mode, which drops the edited text. */
  readonly onExitEdit: () => void
  /** Report that the edited text started or stopped differing from the last saved or loaded one. */
  readonly onDirtyChange: (dirty: boolean) => void
  /**
   * Save the edited text, whose line breaks are the ones of `code` and LF for new lines; resolves to whether it was
   * stored. The viewer then reports the text clean through `onDirtyChange`, unless more was typed meanwhile.
   */
  readonly onSave: (text: string) => Promise<boolean> | boolean
}

/** Lifetime that keeps an editor in edit mode, including unsaved text, while its tab is hidden. */
export interface CodeViewerRetention {
  /** Key shared by every mount of one tab; other tabs and Sessions use other keys. */
  readonly key: string
  /** Content address the editor shows; a viewer for another address never takes it over. */
  readonly address: string
  /** Aborts when the tab ends, which destroys its kept editor. */
  readonly signal: AbortSignal
}

/** Caller-owned input props for the `code.viewer` Component Factory. */
export interface CodeViewerInput {
  /** Source text to display; incremental prefixes append without resetting editor state. */
  readonly code: string
  /** Optional file path used for language detection and bundled grammar matching. */
  readonly path?: string | undefined
  /** Whether long lines wrap inside the viewport; defaults to `false`. */
  readonly wrap?: boolean | undefined
  /** Whether `code` is a prefix of a partially loaded file, showing a partial-search notice. */
  readonly partial?: boolean | undefined
  /** Optional editing state and callbacks; omit for a read-only viewer. */
  readonly edit?: CodeViewerEditState | undefined
  /** Optional callback receiving the CodeMirror scrollport and virtual navigation handle, or `null` on unmount. */
  readonly scrollportRef?: ((scrollport: HTMLElement | null, navigation?: CodeViewerScrollNavigation) => void) | undefined
  /** Callback invoked when the CodeMirror module fails to load or mount so the caller can switch to its fallback view. */
  readonly onLoadFailure: () => void
  /** Optional lifetime that keeps the editor across unmounts in edit mode; every other editor ends with its viewer. */
  readonly retain?: CodeViewerRetention | undefined
}

/** Complete props received by the `code.viewer` Factory component. */
export type CodeViewerProps = CodeViewerInput & PropsLocale<'codeViewer'> & InjectFace<CodeViewerInjected>

/** Report a chunk-load failure once mounted and render nothing so the caller switches to its fallback view. */
function LoadFailure({ onLoadFailure }: CodeViewerProps): ReactNode {
  useEffect(() => {
    onLoadFailure()
  }, [onLoadFailure])
  return null
}

function createLoadedCodeViewer(): ComponentType<CodeViewerProps> {
  return lazy(async () => {
    try {
      return { default: (await import('./code-viewer.tsx')).CodeViewer }
    } catch {
      // Reset the lazy component so a transient chunk failure does not permanently poison later mounts.
      LoadedCodeViewer = createLoadedCodeViewer()
      return { default: LoadFailure }
    }
  })
}

let LoadedCodeViewer = createLoadedCodeViewer()

/**
 * CodeMirror viewer registered as the `code.viewer` Component Factory. Suspends while the viewer chunk loads,
 * and notifies `onLoadFailure` while rendering nothing if the chunk fails to load or mount so the caller owns fallback
 * presentation and scrolling.
 * @param props - source text, display options, locale translator, and injected keyboard forwarding.
 * @returns loading indicator, mounted CodeMirror viewer, or nothing after reporting a load/mount failure.
 */
export function LazyCodeViewer(props: CodeViewerProps): ReactNode {
  const loading = (
    <span className={css.loading} role="status" aria-label={props.t('loading')} data-code-viewer-loading>
      <StateDot state="ongoing" size={28} />
      <span>{props.t('loading')}</span>
    </span>
  )
  return (
    <Suspense fallback={loading}>
      <LoadedCodeViewer {...props} />
    </Suspense>
  )
}
