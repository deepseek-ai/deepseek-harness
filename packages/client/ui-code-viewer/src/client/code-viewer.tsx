/**
 * Lazily loaded CodeMirror code viewer body: toolbar controls, status notices, keyboard registration, and mounted
 * {@link PreviewEditor} lifecycle.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconCheckOutlineRegular, IconCloseOutlineRegular, IconCopyOutlineRegular, IconEditOutlineRegular, IconSaveOutlineRegular,
  IconSearchOutlineRegular, Tooltip, languageForPath, writeClipboard,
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
    code, path, wrap = false, partial = false, edit, scrollportRef, onLoadFailure, retain, t,
    registerEditor, retainEditor, adoptEditor, useFindShortcut, useSaveShortcut, useColorScheme,
  } = props
  const [failed, setFailed] = useState(false)
  const editor = useRef<PreviewEditor | null>(null)
  const releaseKeys = useRef<(() => void) | undefined>(undefined)
  const findShortcut = useFindShortcut(value => value)
  const saveShortcut = useSaveShortcut(value => value)
  const dark = useColorScheme(scheme => scheme === 'dark')
  const [searchOpen, setSearchOpen] = useState(false)
  const [composing, setComposing] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'copy' | 'copied' | 'copyFailed'>('copy')
  const editing = edit?.editing === true
  const saving = edit?.saving === true
  const locked = edit?.loading === true
  const loadedDocument = edit?.document
  const canSave = editing && edit.dirty === true && !saving && !locked && !composing && edit.conflict !== true
  const pathKey = path ?? ''
  const previousPathKey = useRef(pathKey)
  const [highlightFailureKey, setHighlightFailureKey] = useState<string | undefined>(undefined)
  const highlightFailed = highlightFailureKey === pathKey
  const options = {
    text: code, wrap, dark, editing, locked, document: loadedDocument, path, label: t('editor'),
    phrases: {
      Find: t('find'), next: t('next'), previous: t('previous'),
      'match case': t('matchCase'), regexp: t('regexp'), 'by word': t('wholeWord'), close: t('close'),
      'current match': t('currentMatch'), 'on line': t('onLine'),
      // CodeMirror fills $1 and $2 when the find panel shows a count.
      'match count': t('matchCount', { current: '$1', total: '$2' }), 'no results': t('noResults'),
    },
    onHighlightFailure: () => { setHighlightFailureKey(pathKey) },
    onSearchOpenChange: setSearchOpen,
    onDirtyChange: (dirty: boolean) => { latest.current.edit?.onDirtyChange(dirty) },
  }
  const latest = useRef({ options, edit, canSave, onLoadFailure, retain })
  latest.current = { options, edit, canSave, onLoadFailure, retain }
  const save = useCallback((): void => {
    const instance = editor.current
    const { edit, canSave } = latest.current
    if (instance === null || edit === undefined || !canSave) return
    const { text, stored } = instance.captureSave()
    void Promise.resolve(edit.onSave(text)).then((saved) => { if (saved) stored() })
  }, [])
  const mount = useCallback((node: HTMLDivElement | null) => {
    releaseKeys.current?.()
    releaseKeys.current = undefined
    const previous = editor.current
    editor.current = null
    const { options, onLoadFailure, retain } = latest.current
    if (node === null) {
      // A read-only viewer shows `code` again when it returns, so only edited text is kept.
      if (previous !== null && retain !== undefined && options.editing) retainEditor(previous, retain)
      else previous?.destroy()
      return
    }
    let instance = retain === undefined ? undefined : adoptEditor(retain.key, retain.address)
    if (instance === undefined) {
      try {
        instance = new PreviewEditor(node, options)
      } catch {
        // The caller's fallback replaces this viewer when the editor cannot start.
        setFailed(true)
        onLoadFailure()
        return
      }
    } else {
      instance.attach(node, options)
      setSearchOpen(instance.isSearchOpen())
    }
    const mounted = instance
    editor.current = mounted
    releaseKeys.current = registerEditor(mounted.view.dom, (action) => {
      if (action === 'save') {
        save()
        return
      }
      if (action !== 'copy') {
        mounted.run(action)
        return
      }
      // A successful copy also clears an earlier failure notice.
      void writeClipboard(mounted.copiedText()).then((ok) => {
        if (editor.current === mounted) setCopyStatus(ok ? 'copy' : 'copyFailed')
      })
    }, () => mounted.isEditing())
  }, [registerEditor, retainEditor, adoptEditor, save])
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
  useEffect(() => { editor.current?.update(options) }, [code, wrap, dark, editing, locked, loadedDocument, t, path])
  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = window.setTimeout(() => { setCopyStatus('copy') }, 1000)
    return () => { window.clearTimeout(timer) }
  }, [copyStatus])
  if (failed) return null
  const editLabel = t(editing ? 'exitEdit' : 'edit')
  const saveLabel = t(saving ? 'saving' : 'save')
  return (
    <div className={css.renderer} data-code-viewer data-code-viewer-editing={editing ? '' : undefined}>
      <div className={css.toolbar}>
        <span className={css.language}>
          {path === undefined ? undefined : languageForPath(path)}
          {editing && edit.dirty && (
            <Tooltip label={t('unsaved')} side="bottom" portal>
              <span className={css.dirtyDot} role="status" aria-label={t('unsaved')} data-code-viewer-dirty />
            </Tooltip>
          )}
        </span>
        <div className={css.actions}>
          {edit !== undefined && (
            <Tooltip label={editLabel} side="bottom" portal>
              <button type="button" className={css.action} aria-label={editLabel} disabled={!editing && locked}
                data-code-viewer-edit={editing ? undefined : ''} data-code-viewer-exit-edit={editing ? '' : undefined}
                onClick={editing ? edit.onExitEdit : edit.onEnterEdit}>
                {editing ? <IconCloseOutlineRegular size={14} /> : <IconEditOutlineRegular size={14} />}
              </button>
            </Tooltip>
          )}
          <Tooltip label={t('search')} shortcutKeys={findShortcut?.keys} side="bottom" portal>
            <button type="button" className={css.action} aria-label={t('search')} aria-keyshortcuts={findShortcut?.aria}
              data-active={searchOpen || undefined}
              onClick={() => { editor.current?.toggleSearch() }}>
              <IconSearchOutlineRegular size={14} />
            </button>
          </Tooltip>
          {editing && (
            <Tooltip label={saveLabel} shortcutKeys={saveShortcut?.keys} side="bottom" portal>
              <button type="button" className={css.action} aria-label={saveLabel} aria-keyshortcuts={saveShortcut?.aria}
                disabled={!canSave} data-code-viewer-save onClick={save}
                // A press would move focus here, and disabling the saved button would then drop it.
                onMouseDown={(event) => { event.preventDefault() }}>
                <IconSaveOutlineRegular size={14} />
              </button>
            </Tooltip>
          )}
          {!editing && (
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
          )}
        </div>
      </div>
      {partial && <p className={css.notice}>{t('partial')}</p>}
      {copyStatus === 'copyFailed' && <p className={css.notice} role="status">{t('copyFailed')}</p>}
      {highlightFailed && <p className={css.notice} role="status">{t('highlightFailed')}</p>}
      <div
        ref={mount}
        className={css.editor}
        onCompositionStart={() => { setComposing(true) }}
        onCompositionEnd={() => { setComposing(false) }}
        onBlur={() => { setComposing(false) }}
      />
    </div>
  )
}
