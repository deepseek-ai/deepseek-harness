/**
 * Code body: file-local search and copy controls around a read-only CodeMirror document. The editor module loads on
 * first use to keep the CodeMirror runtime and grammars out of application startup.
 * Each mounted editor registers with the plugin's keyboard forwarding, which runs the supported keys on it.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { IconCheckOutlineRegular, IconCopyOutlineRegular, IconSearchOutlineRegular, Tooltip, languageForPath, writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import { TextBody } from '../text/TextBody.tsx'
import type { PreviewEditor } from './editor.ts'
import type { CodeKeyAction } from './keys.ts'
import type {} from './locales.ts'
import css from './CodeBody.module.css'

type EditorModule = typeof import('./editor.ts')

// Bodies mounted after the first load skip the loading frame.
let loadedEditor: EditorModule | undefined

/** Keycaps and ARIA combination of the find shortcut that the shortcut reference lists. */
export interface FindShortcut {
  readonly keys: readonly string[]
  readonly aria: string
}

/** Keyboard forwarding to mounted editors, and the find shortcut, which is undefined while no keyboard service is mounted. */
export interface CodeInjected {
  /**
   * Receive the forwarded actions of keys pressed inside one mounted editor until the returned disposer runs.
   * @param root - the editor's root element.
   * @param run - performs one forwarded action on that editor.
   * @returns disposer ending the registration.
   */
  registerEditor(root: Element, run: (action: CodeKeyAction) => void): () => void
  hooks: { findShortcut: ObservableSnapshot<FindShortcut | undefined> }
}

/** Document owner props, this renderer's localized controls, and its keyboard forwarding. */
export type CodeBodyProps = DocumentPreviewProps & PropsLocale<'sidebarCodePreview'> & InjectFace<CodeInjected>

/** One file's editor and controls; the loaded pages stay readable as plain text if the editor fails to load or mount. */
function CodeFile(props: CodeBodyProps & {
  content: Extract<CodeBodyProps['content'], { kind: 'text' }>
  path: string
}): ReactNode {
  const { content, wrap, scrollportRef, path, t, registerEditor, useFindShortcut } = props
  const [runtime, setRuntime] = useState<EditorModule | 'failed' | undefined>(loadedEditor)
  const editor = useRef<PreviewEditor | null>(null)
  const releaseKeys = useRef<(() => void) | undefined>(undefined)
  const findShortcut = useFindShortcut(value => value)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const [highlightFailed, setHighlightFailed] = useState(false)
  const options = {
    text: content.text, wrap, path, label: t('editor'),
    phrases: {
      Find: t('find'), next: t('next'), previous: t('previous'),
      'match case': t('matchCase'), regexp: t('regexp'), 'by word': t('wholeWord'), close: t('close'),
      'current match': t('currentMatch'), 'on line': t('onLine'),
      // CodeMirror fills $1 and $2 when the find panel shows a count.
      'match count': t('matchCount', { current: '$1', total: '$2' }), 'no results': t('noResults'),
    },
    onHighlightFailure: () => { setHighlightFailed(true) },
  }
  const latest = useRef(options)
  latest.current = options
  useEffect(() => {
    if (runtime !== undefined) return
    let mounted = true
    void import('./editor.ts').then((module) => {
      loadedEditor = module
      if (mounted) setRuntime(module)
    }, (_error: unknown) => {
      // A missing chunk leaves the plain-text fallback.
      if (mounted) setRuntime('failed')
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
        editor.current = new runtime.PreviewEditor(node, latest.current)
      } catch (_error: unknown) {
        // The plain-text fallback replaces this node.
        setRuntime('failed')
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
    scrollportRef(instance?.view.scrollDOM ?? null, instance ?? undefined)
  }, [scrollportRef, runtime, registerEditor])
  useEffect(() => { editor.current?.update(options) }, [content.text, wrap, t])
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = window.setTimeout(() => { setCopyStatus('copy') }, 1000)
    return () => { window.clearTimeout(timer) }
  }, [copyStatus])
  if (runtime === undefined) return <LoadingIndicator label={t('loading')} />
  if (runtime === 'failed') return <TextBody {...props} />
  return (
    <div className={css.renderer} data-code-preview>
      <div className={css.toolbar}>
        <span className={css.language}>{languageForPath(path)}</span>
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
      {highlightFailed && <p className={css.notice} role="status">{t('highlightFailed')}</p>}
      <div ref={mount} className={css.editor} />
    </div>
  )
}

/** @param props - accumulated file contents and framework props. @returns code preview, or nothing for non-text contents. */
export function CodeBody(props: CodeBodyProps): ReactNode {
  if (props.content.kind !== 'text') return null
  const file = parseFileAddress(props.resourceAddress)
  if (file === undefined) {
    throw /* plain-error: the document type only routes file addresses here. */ new Error(
      `ui-sidebar-documentpreview: not a file address "${props.resourceAddress}"`)
  }
  return <CodeFile key={props.resourceAddress} {...props} content={props.content} path={file.path} />
}
