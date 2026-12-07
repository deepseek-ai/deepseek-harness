/** File-local source controls around a read-only, incrementally loaded CodeMirror document. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconCheckOutlineRegular, IconCopyOutlineRegular, IconSearchOutlineRegular, Tooltip, languageForPath, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { openSearchPanel } from '@codemirror/search'
import type { SourceBodyProps } from './SourceBody.tsx'
import { PreviewEditor, SELECTED_MATCH_LIMIT } from './editor.ts'
import type {} from './locales.ts'
import css from './SourceBody.module.css'

/**
 * Name the find shortcut for assistive technology.
 * @param shortcut - the registered find shortcut, when it is enabled.
 * @returns the `aria-keyshortcuts` value, or undefined without a shortcut.
 */
function findAriaKeys(shortcut: { readonly modifier: string } | undefined): string | undefined {
  if (shortcut === undefined) return undefined
  return shortcut.modifier === 'meta' ? 'Meta+F' : 'Control+F'
}

/** Render loaded source with file-local search and copy controls.
 * @param props - source, path, locale, and document owner callbacks.
 * @returns the source editor and its controls.
 */
export function SourcePreview({ content, wrap, scrollportRef, path, t, useFindShortcut }: SourceBodyProps & {
  content: Extract<SourceBodyProps['content'], { kind: 'text' }>
  path: string
}): ReactNode {
  const editor = useRef<PreviewEditor | null>(null)
  const findShortcut = useFindShortcut(value => value)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const [highlightFailed, setHighlightFailed] = useState(false)
  const [selectionLimited, setSelectionLimited] = useState(false)
  const options = {
    text: content.text, wrap, path, label: t('editor'),
    phrases: {
      Find: t('find'), next: t('next'), previous: t('previous'), all: t('all'),
      'match case': t('matchCase'), regexp: t('regexp'), 'by word': t('wholeWord'), close: t('close'),
      'current match': t('currentMatch'), 'on line': t('onLine'),
    },
    onHighlightFailure: () => { setHighlightFailed(true) },
    onSelectAll: (limited: boolean) => { setSelectionLimited(limited) },
  }
  const latest = useRef(options)
  latest.current = options
  const mount = useCallback((node: HTMLDivElement | null) => {
    editor.current?.destroy()
    editor.current = node === null ? null : new PreviewEditor(node, latest.current)
    scrollportRef(editor.current?.view.scrollDOM ?? null, editor.current ?? undefined)
  }, [scrollportRef])
  useEffect(() => { editor.current?.update(options) }, [content.text, wrap, t])
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = window.setTimeout(() => { setCopyStatus('copy') }, 1000)
    return () => { window.clearTimeout(timer) }
  }, [copyStatus])
  const openSearch = () => {
    /* v8 ignore next -- controls receive events only after the editor's callback ref commits. */
    if (editor.current !== null) openSearchPanel(editor.current.view)
  }
  return (
    <div className={css.renderer} data-code-preview onKeyDown={(event) => {
      if (findShortcut !== undefined && (findShortcut.modifier === 'meta' ? event.metaKey : event.ctrlKey)
        && !event.altKey && !event.shiftKey && event.code === 'KeyF') {
        event.preventDefault()
        event.stopPropagation()
        openSearch()
      }
    }}>
      <div className={css.toolbar}>
        <span className={css.language}>{languageForPath(path)}</span>
        <div className={css.actions}>
          <Tooltip label={t('search')} shortcutKeys={findShortcut?.keys} side="bottom" portal>
            <button type="button" className={css.action} aria-label={t('search')}
              aria-keyshortcuts={findAriaKeys(findShortcut)} onClick={openSearch}>
              <IconSearchOutlineRegular size={14} />
            </button>
          </Tooltip>
          <Tooltip label={t(copyStatus)} side="bottom" portal>
            <button type="button" className={css.action} aria-label={t(copyStatus)} onClick={() => {
              const instance = editor.current
              void writeClipboard(content.text).then((ok) => {
                if (editor.current === instance) setCopyStatus(ok ? 'copied' : 'copyFailed')
              })
            }}>
              {copyStatus === 'copied' ? <IconCheckOutlineRegular size={14} /> : <IconCopyOutlineRegular size={14} />}
            </button>
          </Tooltip>
        </div>
      </div>
      {!content.eof && <p className={css.notice}>{t('partial')}</p>}
      {copyStatus === 'copyFailed' && <p className={css.notice} role="status">{t('copyFailed')}</p>}
      {selectionLimited && <p className={css.notice} role="status">{t('selectionLimited', { count: SELECTED_MATCH_LIMIT })}</p>}
      {highlightFailed && <p className={css.notice} role="status">{t('highlightFailed')}</p>}
      <div ref={mount} className={css.editor} />
    </div>
  )
}
