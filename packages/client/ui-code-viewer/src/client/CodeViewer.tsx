/**
 * Read-only CodeMirror code viewer: syntax highlighting, file-local search, and copy controls. The editor module loads
 * on first use to keep the CodeMirror runtime and grammars out of application startup.
 * Each mounted editor registers with the plugin's keyboard forwarding, which runs the supported keys on it.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  IconCheckOutlineRegular, IconCopyOutlineRegular, IconSearchOutlineRegular, StateDot, Tooltip, languageForPath,
  writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PreviewEditor } from './editor.ts'
import type { CodeKeyAction } from './keys.ts'
import type {} from './index.ts'
import css from './CodeViewer.module.css'

type EditorModule = typeof import('./editor.ts')

// Viewers mounted after the first load skip the loading frame.
let loadedEditor: EditorModule | undefined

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

/** Keyboard forwarding to mounted viewers and the optional find shortcut binding. */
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
    /** Active find shortcut keycaps, or `undefined` when the keyboard service is absent. */
    findShortcut: ObservableSnapshot<FindShortcut | undefined>
  }
}

/** Caller-owned input props for the `code.viewer` Component Factory. */
export interface CodeViewerInput {
  /** Source text to display; incremental prefixes append without resetting editor state. */
  readonly code: string
  /** Optional file path used for language detection and syntax grammar matching. */
  readonly path?: string | undefined
  /** Optional explicit language identifier overriding path-based detection. */
  readonly language?: string | undefined
  /** Whether long lines wrap inside the viewport; defaults to `false`. */
  readonly wrap?: boolean | undefined
  /** Whether `code` is a prefix of a partially loaded file, showing a partial-search notice. */
  readonly partial?: boolean | undefined
  /** Whether to display the top language/search/copy toolbar; defaults to `true`. */
  readonly showToolbar?: boolean | undefined
  /** Optional callback receiving the CodeMirror scrollport and virtual navigation handle, or `null` on unmount. */
  readonly scrollportRef?: ((scrollport: HTMLElement | null, navigation?: CodeViewerScrollNavigation) => void) | undefined
  /** Optional callback invoked when the CodeMirror module fails to load or mount. */
  readonly onLoadFailure?: (() => void) | undefined
}

/** Complete props received by the `code.viewer` Factory component. */
export type CodeViewerProps = CodeViewerInput & PropsLocale<'codeViewer'> & InjectFace<CodeViewerInjected>

/** Resolve the language label shown in the toolbar. */
function languageLabel(path?: string, language?: string): string | undefined {
  if (language !== undefined) return language
  if (path === undefined) return undefined
  return languageForPath(path)
}

/**
 * Read-only CodeMirror viewer registered as the `code.viewer` Component Factory. Falls back to readable plain text if
 * the editor chunk fails to load or mount when no caller fallback replaces it.
 * @param props - source text, display options, locale translator, and injected keyboard forwarding.
 * @returns loading indicator, plain-text fallback, or mounted CodeMirror viewer.
 */
export function CodeViewer(props: CodeViewerProps): ReactNode {
  const {
    code, path, language, wrap = false, partial = false, showToolbar = true,
    scrollportRef, onLoadFailure, t, registerEditor, useFindShortcut,
  } = props
  const [runtime, setRuntime] = useState<EditorModule | 'failed' | undefined>(loadedEditor)
  const editor = useRef<PreviewEditor | null>(null)
  const releaseKeys = useRef<(() => void) | undefined>(undefined)
  const findShortcut = useFindShortcut(value => value)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const languageKey = language !== undefined ? `\0${language}` : `${path ?? ''}\0`
  const previousLanguageKey = useRef(languageKey)
  const [highlightFailureKey, setHighlightFailureKey] = useState<string | undefined>(undefined)
  const highlightFailed = highlightFailureKey === languageKey
  const options = {
    text: code, wrap, path, language, label: t('editor'),
    phrases: {
      Find: t('find'), next: t('next'), previous: t('previous'),
      'match case': t('matchCase'), regexp: t('regexp'), 'by word': t('wholeWord'), close: t('close'),
      'current match': t('currentMatch'), 'on line': t('onLine'),
      // CodeMirror fills $1 and $2 when the find panel shows a count.
      'match count': t('matchCount', { current: '$1', total: '$2' }), 'no results': t('noResults'),
    },
    onHighlightFailure: () => { setHighlightFailureKey(languageKey) },
  }
  const latest = useRef({ options, onLoadFailure })
  latest.current = { options, onLoadFailure }
  useEffect(() => {
    if (runtime !== undefined) return
    let mounted = true
    void import('./editor.ts').then((module) => {
      loadedEditor = module
      if (mounted) setRuntime(module)
    }, (_error: unknown) => {
      // A missing chunk falls back to plain text or lets the caller switch renderers.
      if (!mounted) return
      setRuntime('failed')
      latest.current.onLoadFailure?.()
    })
    return () => { mounted = false }
  }, [runtime])
  const mount = useCallback((node: HTMLDivElement | null) => {
    releaseKeys.current?.()
    releaseKeys.current = undefined
    editor.current?.destroy()
    editor.current = null
    if (node !== null && typeof runtime === 'object') {
      try {
        editor.current = new runtime.PreviewEditor(node, latest.current.options)
      } catch (_error: unknown) {
        // The fallback replaces this node when the editor cannot start.
        setRuntime('failed')
        latest.current.onLoadFailure?.()
      }
    }
    const instance = editor.current
    if (instance !== null) {
      releaseKeys.current = registerEditor(instance.view.dom, (action) => {
        if (action !== 'copy') {
          instance.run(action)
          return
        }
        // A successful copy also clears an earlier failure notice.
        void writeClipboard(instance.copiedText()).then((ok) => {
          if (editor.current === instance) setCopyStatus(ok ? 'copy' : 'copyFailed')
        })
      })
    }
  }, [runtime, registerEditor])
  useLayoutEffect(() => {
    const instance = editor.current
    if (instance === null || scrollportRef === undefined) return
    scrollportRef(instance.view.scrollDOM, instance)
    return () => { scrollportRef(null, undefined) }
  }, [scrollportRef, runtime, registerEditor])
  useEffect(() => {
    if (previousLanguageKey.current === languageKey) return
    previousLanguageKey.current = languageKey
    setHighlightFailureKey(undefined)
  }, [languageKey])
  useEffect(() => { editor.current?.update(options) }, [code, wrap, t, path, language])
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = window.setTimeout(() => { setCopyStatus('copy') }, 1000)
    return () => { window.clearTimeout(timer) }
  }, [copyStatus])
  if (runtime === undefined) {
    return (
      <span className={css.loading} role="status" aria-label={t('loading')} data-code-viewer-loading>
        <StateDot state="ongoing" size={28} />
        <span>{t('loading')}</span>
      </span>
    )
  }
  if (runtime === 'failed') {
    return (
      <pre className={css.fallback} data-code-viewer-fallback data-wrap={wrap ? '' : undefined}>
        <code>{code}</code>
      </pre>
    )
  }
  return (
    <div className={css.renderer} data-code-viewer>
      {showToolbar && (
        <div className={css.toolbar}>
          <span className={css.language}>{languageLabel(path, language)}</span>
          <div className={css.actions}>
            <Tooltip label={t('search')} shortcutKeys={findShortcut?.keys} side="bottom" portal>
              <button type="button" className={css.action} aria-label={t('search')} aria-keyshortcuts={findShortcut?.aria}
                onClick={() => { editor.current?.openSearch() }}>
                <IconSearchOutlineRegular size={14} />
              </button>
            </Tooltip>
            <Tooltip label={t(copyStatus)} side="bottom" portal>
              <button type="button" className={css.action} aria-label={t(copyStatus)} onClick={() => {
                const instance = editor.current
                void writeClipboard(code).then((ok) => {
                  if (editor.current === instance) setCopyStatus(ok ? 'copied' : 'copyFailed')
                })
              }}>
                {copyStatus === 'copied' ? <IconCheckOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />}
              </button>
            </Tooltip>
          </div>
        </div>
      )}
      {partial && <p className={css.notice}>{t('partial')}</p>}
      {copyStatus === 'copyFailed' && <p className={css.notice} role="status">{t('copyFailed')}</p>}
      {highlightFailed && <p className={css.notice} role="status">{t('highlightFailed')}</p>}
      <div ref={mount} className={css.editor} />
    </div>
  )
}
