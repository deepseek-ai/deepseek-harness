/**
 * Read-only CodeMirror code viewer: syntax highlighting, file-local search, and copy controls. The viewer body loads on
 * first use through `React.lazy` and `Suspense` so the CodeMirror runtime, toolbar, and grammars stay out of
 * application startup.
 */
import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CodeKeyAction } from './keys.ts'
import type {} from './index.ts'
import css from './LazyCodeViewer.module.css'

/** Navigation callbacks exposed by the code viewer's virtualized viewport. */
export interface CodeViewerScrollNavigation {
  /** Reveal and highlight a 1-based loaded source line. */
  readonly revealLine: (line: number) => void
  /** Restore a vertical scroll offset in pixels after viewport measurement. */
  readonly restoreScroll: (top: number) => void
}

/** Keycaps and ARIA combination of the find shortcut listed in the shortcut reference. */
export interface FindShortcut {
  /** Localized keycap labels displayed in the search tooltip. */
  readonly keys: readonly string[]
  /** Value for the search button's `aria-keyshortcuts` attribute. */
  readonly aria: string
}

/** Keyboard forwarding to mounted viewers and optional shortcut and color-scheme bindings. */
export interface CodeViewerInjected {
  /**
   * Receive forwarded actions for keys pressed inside one mounted editor until the returned disposer runs.
   * @param root - the editor's root element.
   * @param run - performs one forwarded action on that editor.
   * @returns disposer ending the registration.
   */
  registerEditor(root: Element, run: (action: CodeKeyAction) => void): () => void
  /** Observable hook sources bound by the slot renderer. */
  hooks: {
    /** Active find shortcut keycaps, or `undefined` when absent or yielded to a user-saved shortcut override. */
    findShortcut: ObservableSnapshot<FindShortcut | undefined>
    /** Active application color scheme, or `'light'` when the theme service is absent. */
    colorScheme: ObservableSnapshot<'light' | 'dark'>
  }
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
  /** Optional callback receiving the CodeMirror scrollport and virtual navigation handle, or `null` on unmount. */
  readonly scrollportRef?: ((scrollport: HTMLElement | null, navigation?: CodeViewerScrollNavigation) => void) | undefined
  /** Callback invoked when the CodeMirror module fails to load or mount so the caller can switch to its fallback view. */
  readonly onLoadFailure: () => void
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
 * Read-only CodeMirror viewer registered as the `code.viewer` Component Factory. Suspends while the viewer chunk loads,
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
