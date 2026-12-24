/**
 * Lazily loaded CodeMirror code viewer body: toolbar controls, status notices, keyboard registration, and mounted
 * {@link PreviewEditor} lifecycle.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconCopyOutlineRegular, IconSearchOutlineRegular, Tooltip, languageForPath, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CodeViewerProps } from './LazyCodeViewer.tsx'
import { PreviewEditor } from './editor.ts'
import css from './code-viewer.module.css'

/**
 * Mounted code viewer surface loaded on demand by {@link LazyCodeViewer}.
 * @param props - source text, display options, locale translator, and injected keyboard forwarding.
 * @returns toolbar, status notices, and CodeMirror container, or `null` if {@link PreviewEditor} fails to start.
 */
export function CodeViewer(props: CodeViewerProps): ReactNode {
  const {
    code, path, wrap = false, partial = false,
    scrollportRef, onLoadFailure, t, registerEditor, useFindShortcut, useColorScheme,
  } = props
  const [failed, setFailed] = useState(false)
  const editor = useRef<PreviewEditor | null>(null)
  const releaseKeys = useRef<(() => void) | undefined>(undefined)
  const findShortcut = useFindShortcut(value => value)
  const dark = useColorScheme(scheme => scheme === 'dark')
  const [searchOpen, setSearchOpen] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const pathKey = path ?? ''
  const previousPathKey = useRef(pathKey)
  const [highlightFailureKey, setHighlightFailureKey] = useState<string | undefined>(undefined)
  const highlightFailed = highlightFailureKey === pathKey
  const options = {
    text: code, wrap, dark, path, label: t('editor'),
    phrases: {
      Find: t('find'), next: t('next'), previous: t('previous'),
      'match case': t('matchCase'), regexp: t('regexp'), 'by word': t('wholeWord'), close: t('close'),
      'current match': t('currentMatch'), 'on line': t('onLine'),
      // CodeMirror fills $1 and $2 when the find panel shows a count.
      'match count': t('matchCount', { current: '$1', total: '$2' }), 'no results': t('noResults'),
    },
    onHighlightFailure: () => { setHighlightFailureKey(pathKey) },
    onSearchOpenChange: setSearchOpen,
  }
  const latest = useRef({ options, onLoadFailure })
  latest.current = { options, onLoadFailure }
  const mount = useCallback((node: HTMLDivElement | null) => {
    releaseKeys.current?.()
    releaseKeys.current = undefined
    editor.current?.destroy()
    editor.current = null
    if (node !== null) {
      try {
        editor.current = new PreviewEditor(node, latest.current.options)
      } catch {
        // The caller's fallback replaces this viewer when the editor cannot start.
        setFailed(true)
        latest.current.onLoadFailure()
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
  }, [registerEditor])
  useLayoutEffect(() => {
    const instance = editor.current
    if (instance === null || scrollportRef === undefined) return
    scrollportRef(instance.view.scrollDOM, instance)
    return () => { scrollportRef(null, undefined) }
  }, [scrollportRef, registerEditor])
  useEffect(() => {
    if (previousPathKey.current === pathKey) return
    previousPathKey.current = pathKey
    setHighlightFailureKey(undefined)
  }, [pathKey])
  useEffect(() => { editor.current?.update(options) }, [code, wrap, dark, t, path])
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = window.setTimeout(() => { setCopyStatus('copy') }, 1000)
    return () => { window.clearTimeout(timer) }
  }, [copyStatus])
  if (failed) return null
  return (
    <div className={css.renderer} data-code-viewer>
      <div className={css.toolbar}>
        <span className={css.language}>{path === undefined ? undefined : languageForPath(path)}</span>
        <div className={css.actions}>
          <Tooltip label={t('search')} shortcutKeys={findShortcut?.keys} side="bottom" portal>
            <button type="button" className={css.action} aria-label={t('search')} aria-keyshortcuts={findShortcut?.aria}
              data-active={searchOpen || undefined}
              onClick={() => { editor.current?.toggleSearch() }}>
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
      {partial && <p className={css.notice}>{t('partial')}</p>}
      {copyStatus === 'copyFailed' && <p className={css.notice} role="status">{t('copyFailed')}</p>}
      {highlightFailed && <p className={css.notice} role="status">{t('highlightFailed')}</p>}
      <div ref={mount} className={css.editor} />
    </div>
  )
}
