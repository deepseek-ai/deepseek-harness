/** Data management row of General settings that imports a DeepSeek chat export uploaded from the browser into a chosen Workspace. */
import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, fileSizeText, FileTypeIcon, IconCheckCircleFillRegular, IconChevronDownOutlineRegular, IconFolderCloseRegular,
  IconUploadOutlineMedium, IconWarningOutlineRegular, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { DeepseekChatImportFailureReason, DeepseekChatImportResult } from '../types.ts'
import type { UploadProgress } from './upload.ts'
import css from './ImportSessions.module.css'

/** Outcome of one import request, already reduced for display. */
export type DeepseekChatImportOutcome =
  | { readonly ok: true; readonly result: DeepseekChatImportResult }
  | {
    readonly ok: false
    readonly reason: DeepseekChatImportFailureReason | 'upload-failed' | 'unknown'
    readonly message: string
    /** Byte limit, present when the browser's own size pre-check rejected the file. */
    readonly limit?: number
  }

/** Callbacks injected by the plugin apply closure. */
export interface DeepseekChatImportInjected {
  /**
   * Upload one archive into a Workspace, then refresh the Session list however the attempt ends.
   * @param file - archive chosen in the browser.
   * @param workspaceId - Workspace receiving the Sessions.
   * @param onProgress - upload progress, the reading phase, then Sessions written.
   * @param signal - aborted when the dialog closes.
   * @returns the summary, or the failure category and diagnostic.
   */
  readonly importArchive: (
    file: File, workspaceId: WorkspaceId, onProgress: (progress: UploadProgress) => void, signal: AbortSignal,
  ) => Promise<DeepseekChatImportOutcome>
}

/** Props composed by the `settings.general.group.data.item` slot. */
export type ImportSessionsRowProps =
  PropsRuntime<'settings.general.group.data.item'>
  & PropsRenderFactories
  & InjectFace<DeepseekChatImportInjected>
  & PropsLocale<'deepseekChatImport'>

type Translate = ImportSessionsRowProps['t']

/**
 * Render the Data management row and, while open, its import dialog.
 * @param props - global hooks, the import callback, and the locale seat.
 * @returns the row, or nothing when the Peer may not import.
 */
export function ImportSessionsRow(props: ImportSessionsRowProps) {
  const { useRemoteAccess, t } = props
  const allowed = useRemoteAccess('deepseekChatImport/limits')
  const [open, setOpen] = useState(false)
  if (!allowed) return null
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.rowTitle}>{t('settings.title')}</div>
        <div className={css.rowDescription}>{t('settings.description')}</div>
      </div>
      <button type="button" className={css.rowAction} onClick={() => { setOpen(true) }}>{t('settings.action')}</button>
      {open && <ImportDialog {...props} onClose={() => { setOpen(false) }} />}
    </div>
  )
}

/** One failure line; `file` marks a failure of the chosen archive itself. */
interface DialogFailure {
  readonly text: string
  readonly file: boolean
}

type DialogState =
  | { readonly phase: 'editing'; readonly error: DialogFailure | null }
  | { readonly phase: 'running'; readonly file: File; readonly progress: UploadProgress }
  | { readonly phase: 'done'; readonly result: DeepseekChatImportResult; readonly workspace: string }

/** Failure reasons that name a defect of the archive, as opposed to the Workspace, the Host, or the connection. */
const ARCHIVE_REASONS: ReadonlySet<string> = new Set<DeepseekChatImportFailureReason>([
  'too-large', 'unreadable-archive', 'missing-manifest', 'missing-index', 'unsupported-version', 'no-conversations',
])

/** MIME types browsers report for a ZIP archive; some report none, so the name is checked as well. */
const ZIP_TYPES: ReadonlySet<string> = new Set(['application/zip', 'application/x-zip-compressed'])

function isZip(file: File): boolean {
  return ZIP_TYPES.has(file.type) || file.name.toLowerCase().endsWith('.zip')
}

function ImportDialog(
  { importArchive, renderFactorySlot, useSessions, useWorkspaces, onClose, t }: ImportSessionsRowProps & { onClose: () => void },
) {
  const workspaces = useWorkspaces(state => state.items)
  const currentSessionId = useSessions(state => Object.values(state.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id)
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<WorkspaceId | undefined>(
    () => workspaces.find(workspace => currentSessionId !== undefined && workspace.sessionIds.includes(currentSessionId))?.workspaceId,
  )
  const [pickerOpen, setPickerOpen] = useState(false)
  const [state, setState] = useState<DialogState>({ phase: 'editing', error: null })
  const fileInput = useRef<HTMLInputElement>(null)
  const workspaceButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const ids = useId()
  useEffect(() => () => { request.current?.abort() }, [])
  const workspace = workspaces.find(item => item.workspaceId === workspaceId)
  // The Workspace menu and the sidebar label the automatic first-use Workspace by its localized name.
  const titleOf = (item: (typeof workspaces)[number]) => workspaceDisplayTitle(item.title, t('workspace.defaultName'))
  const close = () => {
    request.current?.abort()
    onClose()
  }
  /** Accept a ZIP archive; any other file clears the selection, since uploading it could only fail. */
  const choose = (chosen: File) => {
    if (isZip(chosen)) {
      setFile(chosen)
      setState({ phase: 'editing', error: null })
    } else {
      setFile(null)
      setState({ phase: 'editing', error: { text: t('error.unreadable-archive'), file: true } })
    }
  }
  const dropTarget: DropTarget = {
    onDragOver: (event) => {
      // Only a dragged file makes this a drop target; dragged text or links keep the browser default.
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    },
    onDragLeave: (event) => {
      // Moving onto a child element still reports a leave of the target.
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      setDragging(false)
    },
    onDrop: (event) => {
      event.preventDefault()
      setDragging(false)
      const dropped = event.dataTransfer.files[0]
      if (dropped !== undefined) choose(dropped)
    },
  }
  const submit = (chosen: File, target: (typeof workspaces)[number]) => {
    const controller = new AbortController()
    request.current = controller
    setState({ phase: 'running', file: chosen, progress: { phase: 'uploading', fraction: 0 } })
    void importArchive(chosen, target.workspaceId, (progress) => {
      if (!controller.signal.aborted) setState({ phase: 'running', file: chosen, progress })
    }, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return
      setState(outcome.ok
        ? { phase: 'done', result: outcome.result, workspace: titleOf(target) }
        : { phase: 'editing', error: { text: failureText(outcome, t), file: ARCHIVE_REASONS.has(outcome.reason) } })
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      setState({ phase: 'editing', error: { text: t('error.unknown', { message }), file: false } })
    })
  }
  const frame = { open: true, onClose: close, closeLabel: t('dialog.close'), title: t('dialog.title'), className: clsx(css.dialog) }
  if (state.phase === 'done') {
    const { result } = state
    return (
      <Modal {...frame} footer={<Button variant="primary" onClick={close}>{t('dialog.done')}</Button>}>
        <div className={css.done}>
          <IconCheckCircleFillRegular size={18} className={css.doneIcon} />
          <div className={css.summary} role="status">
            <p>{t(plural('result.imported', result.sessionIds.length), { count: String(result.sessionIds.length), name: state.workspace })}</p>
            {result.omittedByLimit > 0 && <p>{t(plural('result.omitted', result.omittedByLimit), { count: String(result.omittedByLimit) })}</p>}
            {result.skipped.length > 0 && <p>{t(plural('result.skipped', result.skipped.length), { count: String(result.skipped.length) })}</p>}
          </div>
        </div>
      </Modal>
    )
  }
  if (state.phase === 'running') {
    const progressText = runningText(state.progress, t)
    return (
      <Modal {...frame} footer={<Button variant="outline" onClick={close}>{t('dialog.cancel')}</Button>}>
        <div className={css.form}>
          <ChosenFile file={state.file} />
          <div className={css.progressBlock}>
            <div className={css.progressText} role="status">{progressText}</div>
            <ProgressBar progress={state.progress} label={progressText} />
          </div>
        </div>
      </Modal>
    )
  }
  const { error } = state
  return (
    <Modal
      {...frame}
      footer={(
        <>
          <Button variant="outline" onClick={close}>{t('dialog.cancel')}</Button>
          <Button
            variant="primary"
            disabled={file === null || workspace === undefined}
            onClick={file !== null && workspace !== undefined ? () => { submit(file, workspace) } : undefined}
          >
            {t('dialog.import')}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        <div className={css.sourceBlock}>
          {file === null
            ? (
              <button
                type="button"
                className={clsx(css.source, css.drop, dragging && css.dragging, error?.file === true && css.invalid)}
                aria-describedby={`${ids}-hint`}
                data-modal-autofocus
                onClick={() => { fileInput.current?.click() }}
                {...dropTarget}
              >
                <IconUploadOutlineMedium size={20} className={css.dropIcon} />
                <span className={css.dropTitle}>{t(dragging ? 'dialog.dropActive' : 'dialog.drop')}</span>
                <span className={css.dropHint} id={`${ids}-hint`}>{t('dialog.dropHint')}</span>
              </button>
            )
            : (
              <ChosenFile file={file} invalid={error?.file === true} dragging={dragging} dropTarget={dropTarget}>
                <Button className={css.changeFile} variant="ghost" size="sm" onClick={() => { fileInput.current?.click() }}>
                  {t('dialog.changeFile')}
                </Button>
              </ChosenFile>
            )}
          <input
            ref={fileInput}
            className={css.hiddenInput}
            type="file"
            accept=".zip,application/zip"
            aria-label={t('dialog.file')}
            tabIndex={-1}
            onChange={(event) => {
              const chosen = event.target.files?.[0]
              if (chosen !== undefined) choose(chosen)
              event.target.value = ''
            }}
          />
          {error !== null && <div className={css.error} role="alert">{error.text}</div>}
        </div>
        <div className={css.field}>
          <span className={css.label} id={`${ids}-workspace`}>{t('dialog.workspace')}</span>
          <button
            ref={workspaceButton}
            type="button"
            className={css.workspaceButton}
            aria-haspopup="menu"
            aria-expanded={pickerOpen}
            aria-labelledby={`${ids}-workspace ${ids}-workspace-value`}
            title={workspace?.path}
            onClick={() => { setPickerOpen(open => !open) }}
          >
            <IconFolderCloseRegular size={16} />
            <span className={css.workspaceTitle} id={`${ids}-workspace-value`}>{workspace === undefined ? t('dialog.chooseWorkspace') : titleOf(workspace)}</span>
            <IconChevronDownOutlineRegular size={14} className={css.workspaceChevron} />
          </button>
          {renderFactorySlot('workspace.picker', {
            open: pickerOpen,
            anchorRef: workspaceButton,
            selectedId: workspaceId,
            onPick: (id) => {
              setWorkspaceId(id)
              setPickerOpen(false)
              setState({ phase: 'editing', error: null })
            },
            onClose: () => { setPickerOpen(false) },
          })}
        </div>
        <p className={css.note}>
          <IconWarningOutlineRegular size={12} className={css.noteIcon} />
          <span>{t('dialog.oneTimeNote')}</span>
        </p>
      </div>
    </Modal>
  )
}

/** Drag handlers shared by the empty drop zone and the chosen-file card, so a dropped archive replaces the choice. */
interface DropTarget {
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void
  readonly onDrop: (event: DragEvent<HTMLElement>) => void
}

/** The chosen archive: type glyph, name, and size, with an optional trailing action. */
function ChosenFile({ file, invalid = false, dragging = false, dropTarget, children }: {
  file: File
  invalid?: boolean
  dragging?: boolean
  dropTarget?: DropTarget
  children?: ReactNode
}) {
  return (
    <div className={clsx(css.source, dragging && css.dragging, invalid && css.invalid)} {...dropTarget}>
      <FileTypeIcon path={file.name} size={28} className={css.fileIcon} />
      <div className={css.fileText}>
        <span className={css.fileName} title={file.name}>{file.name}</span>
        <span className={css.fileSize}>{fileSizeText(file.size)}</span>
      </div>
      {children}
    </div>
  )
}

/** Pick the `.one` or `.other` form of a summary line. */
function plural<K extends 'result.imported' | 'result.omitted' | 'result.skipped'>(key: K, count: number): `${K}.one` | `${K}.other` {
  return count === 1 ? `${key}.one` : `${key}.other`
}

function runningText(progress: UploadProgress, t: Translate): string {
  switch (progress.phase) {
    case 'uploading': return t('dialog.uploading', { percent: String(Math.floor(progress.fraction * 100)) })
    case 'reading': return t('dialog.importing')
    case 'importing': return t('dialog.importingCount', { done: String(progress.done), total: String(progress.total) })
  }
}

/** Upload fraction, an indeterminate bar while the Host reads the archive, then Sessions written of the target. */
function ProgressBar({ progress, label }: { progress: UploadProgress; label: string }) {
  const value = progress.phase === 'uploading'
    ? { value: progress.fraction, max: 1 }
    : progress.phase === 'importing' ? { value: progress.done, max: progress.total } : {}
  return <progress className={css.progress} aria-label={label} {...value} />
}

function failureText(outcome: Extract<DeepseekChatImportOutcome, { ok: false }>, t: Translate): string {
  switch (outcome.reason) {
    case 'too-large': return outcome.limit === undefined
      // The Host names the exact limit it rejected, which is not the pre-check one.
      ? outcome.message
      : t('error.too-large', { limit: fileSizeText(outcome.limit) })
    case 'unreadable-archive': return t('error.unreadable-archive')
    case 'missing-manifest': return t('error.missing-manifest')
    case 'missing-index': return t('error.missing-index')
    case 'unsupported-version': return t('error.unsupported-version')
    case 'no-conversations': return t('error.no-conversations')
    case 'workspace-not-found': return t('error.workspace-not-found')
    case 'busy': return t('error.busy')
    case 'upload-failed': return t('error.upload-failed', { message: outcome.message })
    case 'unknown': return t('error.unknown', { message: outcome.message })
  }
}
