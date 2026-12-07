/**
 * Data management row of General settings that imports DeepSeek chats into a chosen Workspace, from the signed-in
 * DeepSeek account or from an export archive uploaded from the browser.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react'
import clsx from 'clsx'
import {
  Button, fileSizeText, FileTypeIcon, IconCheckCircleFillRegular, IconChevronDownOutlineRegular, IconFolderCloseRegular,
  IconUploadOutlineMedium, IconUserOutlineRegular, IconWarningOutlineRegular, Modal, SegmentedTabs,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { DeepseekChatImportFailureReason, DeepseekChatImportResult } from '../types.ts'
import type { ImportProgress } from './upload.ts'
import css from './ImportSessions.module.css'

/** Outcome of one import request, already reduced for display. */
export type DeepseekChatImportOutcome =
  | {
    readonly ok: true
    readonly result: DeepseekChatImportResult
    /** Account import: when the server wrote the export it already had, in Unix milliseconds; absent for a new export. */
    readonly reusedExportAt?: number
  }
  | {
    readonly ok: false
    /** `upload-failed` and `request-failed` are transport failures of the upload and of the account request. */
    readonly reason: DeepseekChatImportFailureReason | 'upload-failed' | 'request-failed' | 'unknown'
    readonly message: string
    /** Byte limit, present when the browser's own size pre-check rejected the file. */
    readonly limit?: number
  }

/** Whether the dialog offers the account import, and what the account card shows. */
export interface DeepseekChatImportAccountSource {
  /** The Host can ask the account for an export and this page has the account UI. */
  readonly offered: boolean
  /** A DeepSeek account sign-in is stored. */
  readonly signedIn: boolean
  /** This page can open the sign-in dialog. */
  readonly canSignIn: boolean
  /**
   * Counts the account changes the account UI announced as a reset: credentials, availability, or the connection
   * lifetime. A new value means another account may be signed in although `signedIn` stayed true.
   */
  readonly revision: number
}

/** The signed-in account as its card names it; either field is null when the Platform profile has none. */
export interface DeepseekChatImportAccount {
  readonly name: string | null
  /** Masked phone number or email address. */
  readonly contact: string | null
  /** URL of the profile picture, or null when the account has none. */
  readonly avatarUrl: string | null
}

/** Callbacks injected by the plugin apply closure. */
export interface DeepseekChatImportInjected {
  /** Account import availability and sign-in state, observed through a framework hook. */
  readonly hooks: { accountSource: HostObservable<DeepseekChatImportAccountSource> }
  /**
   * Ask the Host what it can import.
   * @returns the most Sessions one import writes, once `accountSource` reflects the answer, or null when the question
   * failed; it never rejects.
   */
  readonly readHostLimits: () => Promise<number | null>
  /**
   * Read the signed-in account's display identity.
   * @returns the identity, or null when it cannot be read.
   */
  readonly loadAccount: () => Promise<DeepseekChatImportAccount | null>
  /** Show a localized import or file-selection failure in the application toast. @param text - failure description. */
  readonly reportError: (text: string) => void
  /** Open the DeepSeek sign-in dialog. */
  readonly signIn: () => void
  /**
   * Format a moment in the active language, as a date and a time of day.
   * @param time - Unix milliseconds.
   * @returns the localized text.
   */
  readonly formatTime: (time: number) => string
  /**
   * Import the signed-in account's chat history into a Workspace, then refresh the Session list however the attempt ends.
   * @param workspaceId - Workspace receiving the Sessions.
   * @param onProgress - the export request, the wait for the server, the download, then Sessions written.
   * @param signal - aborted when the dialog closes; the server-side export continues.
   * @returns the summary, or the failure category and diagnostic.
   */
  readonly importAccount: (
    workspaceId: WorkspaceId, onProgress: (progress: ImportProgress) => void, signal: AbortSignal,
  ) => Promise<DeepseekChatImportOutcome>
  /**
   * Upload one archive into a Workspace, then refresh the Session list however the attempt ends.
   * @param file - archive chosen in the browser.
   * @param workspaceId - Workspace receiving the Sessions.
   * @param onProgress - upload progress, the reading phase, then Sessions written.
   * @param signal - aborted when the dialog closes.
   * @returns the summary, or the failure category and diagnostic.
   */
  readonly importArchive: (
    file: File, workspaceId: WorkspaceId, onProgress: (progress: ImportProgress) => void, signal: AbortSignal,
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
  const { useRemoteAccess, readHostLimits, t } = props
  const allowed = useRemoteAccess('deepseekChatImport/limits')
  /** The open dialog with the session limit the Host named for it, or null while the dialog is closed. */
  const [dialog, setDialog] = useState<{ readonly maxSessions: number | null } | null>(null)
  const closeDialog = useCallback((): void => { setDialog(null) }, [])
  if (!allowed) return null
  // The Host is asked when the user opens the import, and the dialog waits for the answer, so its sources do not
  // change under the user.
  const openDialog = (): void => { void readHostLimits().then((maxSessions) => { setDialog({ maxSessions }) }) }
  return (
    <div className={css.row}>
      <div className={css.rowText}>
        <div className={css.rowTitle}>{t('settings.title')}</div>
        <div className={css.rowDescription}>{t('settings.description')}</div>
      </div>
      <button type="button" className={css.rowAction} onClick={openDialog}>{t('settings.action')}</button>
      {dialog !== null && <ImportDialog {...props} maxSessions={dialog.maxSessions} onClose={closeDialog} />}
    </div>
  )
}

/** Where an import takes its conversations from. */
type ImportSource = 'account' | 'file'

/** What a started import reads: the chosen archive, or the account its card names. */
type ImportOrigin =
  | { readonly source: 'file'; readonly file: File }
  | { readonly source: 'account'; readonly name: string; readonly contact: string | null; readonly avatarUrl: string | null }

type DialogState =
  | { readonly phase: 'editing' }
  | { readonly phase: 'running'; readonly origin: ImportOrigin; readonly progress: ImportProgress }
  | {
    readonly phase: 'done'
    readonly result: DeepseekChatImportResult
    readonly workspace: string
    readonly reusedExportAt: number | undefined
  }

/** MIME types browsers report for a ZIP archive; some report none, so the name is checked as well. */
const ZIP_TYPES: ReadonlySet<string> = new Set(['application/zip', 'application/x-zip-compressed'])

function isZip(file: File): boolean {
  return ZIP_TYPES.has(file.type) || file.name.toLowerCase().endsWith('.zip')
}

function ImportDialog({
  importArchive, importAccount, loadAccount, signIn, formatTime, useAccountSource, renderFactorySlot, useSessions, useWorkspaces,
  maxSessions, onClose, reportError, t,
}: ImportSessionsRowProps & { maxSessions: number | null; onClose: () => void }) {
  const account = useAccountSource(state => state)
  const workspaces = useWorkspaces(state => state.items)
  const currentSessionId = useSessions(state => Object.values(state.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id)
  const [file, setFile] = useState<File | null>(null)
  const [dragging, setDragging] = useState(false)
  const [workspaceId, setWorkspaceId] = useState<WorkspaceId | undefined>(
    () => workspaces.find(workspace => currentSessionId !== undefined && workspace.sessionIds.includes(currentSessionId))?.workspaceId,
  )
  const [pickerOpen, setPickerOpen] = useState(false)
  const [state, setState] = useState<DialogState>({ phase: 'editing' })
  // The account is the shorter way in, so the dialog opens on it whenever it is offered; signed out, that source
  // shows the sign-in.
  const [chosenSource, setChosenSource] = useState<ImportSource>('account')
  const source: ImportSource = account.offered ? chosenSource : 'file'
  const [profile, setProfile] = useState<DeepseekChatImportAccount | null>(null)
  const [profileLoading, setProfileLoading] = useState(false)
  // The profile belongs to the sign-in, not to the shown source: one read per sign-in lasts while the dialog is
  // open, so returning to the account source shows the card at once instead of loading it again. A new revision is
  // read as another sign-in: the stored account may have been replaced without this page seeing a sign-out.
  const accountSignedIn = account.offered && account.signedIn
  const accountRevision = account.revision
  useEffect(() => {
    if (!accountSignedIn) return undefined
    let current = true
    setProfileLoading(true)
    void loadAccount().then((loaded) => {
      if (!current) return
      setProfile(loaded)
      setProfileLoading(false)
    })
    return () => {
      current = false
      // Another sign-in may follow; its card must not open with this account's identity.
      setProfile(null)
      setProfileLoading(false)
    }
  }, [accountSignedIn, accountRevision, loadAccount])
  const fileInput = useRef<HTMLInputElement>(null)
  const workspaceButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const ids = useId()
  useEffect(() => () => { request.current?.abort() }, [])
  const workspace = workspaces.find(item => item.workspaceId === workspaceId)
  // The Workspace menu and the sidebar label the automatic first-use Workspace by its localized name.
  const titleOf = useCallback(
    (item: (typeof workspaces)[number]) => workspaceDisplayTitle(item.title, t('workspace.defaultName')), [t])
  const close = useCallback((): void => {
    request.current?.abort()
    onClose()
  }, [onClose])
  const chooseSource = useCallback((value: ImportSource): void => {
    setChosenSource(value)
    setState({ phase: 'editing' })
  }, [])
  const pickFile = useCallback((): void => { fileInput.current?.click() }, [])
  /** Accept a ZIP archive; a rejected replacement keeps the previously selected archive. */
  const choose = (chosen: File) => {
    if (isZip(chosen)) {
      setFile(chosen)
      setState({ phase: 'editing' })
    } else {
      reportError(t('error.unreadable-archive'))
    }
  }
  /**
   * Keep a file drag over this target from the composer behind the dialog, which adds every dropped file that reaches
   * `document` and sets the drop effect there. Dragged text or links pass through and keep the browser default.
   */
  const claimFileDrag = (event: DragEvent<HTMLElement>): boolean => {
    if (!event.dataTransfer.types.includes('Files')) return false
    event.stopPropagation()
    return true
  }
  const acceptDrag = (event: DragEvent<HTMLElement>): void => {
    if (!claimFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }
  const dropTarget: DropTarget = {
    onDragEnter: acceptDrag,
    onDragOver: acceptDrag,
    onDragLeave: (event) => {
      claimFileDrag(event)
      // Moving onto a child element still reports a leave of the target.
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      setDragging(false)
    },
    onDrop: (event) => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      setDragging(false)
      const dropped = event.dataTransfer.files[0]
      if (dropped !== undefined) choose(dropped)
    },
  }
  const submit = useCallback((origin: ImportOrigin, target: (typeof workspaces)[number]) => {
    const controller = new AbortController()
    request.current = controller
    const report = (progress: ImportProgress) => {
      if (!controller.signal.aborted) setState({ phase: 'running', origin, progress })
    }
    setState({ phase: 'running', origin, progress: origin.source === 'file' ? { phase: 'uploading', fraction: 0 } : { phase: 'requesting' } })
    const importing = origin.source === 'file'
      ? importArchive(origin.file, target.workspaceId, report, controller.signal)
      : importAccount(target.workspaceId, report, controller.signal)
    void importing.then((outcome) => {
      if (controller.signal.aborted) return
      if (outcome.ok) {
        setState({ phase: 'done', result: outcome.result, workspace: titleOf(target), reusedExportAt: outcome.reusedExportAt })
      } else {
        setState({ phase: 'editing' })
        reportError(failureText(outcome, t))
      }
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      setState({ phase: 'editing' })
      reportError(t('error.unknown', { message }))
    })
  }, [importAccount, importArchive, reportError, t, titleOf])
  const accountName = profile?.name ?? t('dialog.accountFallback')
  const accountContact = profile?.contact ?? null
  const accountAvatarUrl = profile?.avatarUrl ?? null
  const origin = useMemo(
    () => importOrigin(source, account.signedIn, { name: accountName, contact: accountContact, avatarUrl: accountAvatarUrl }, file),
    [account.signedIn, accountAvatarUrl, accountContact, accountName, file, source],
  )
  const startImport = useCallback((): void => {
    /* v8 ignore next -- the button enables this handler only with an origin and a Workspace */
    if (origin === null || workspace === undefined) return
    submit(origin, workspace)
  }, [origin, submit, workspace])
  const frame = { open: true, onClose: close, closeLabel: t('dialog.close'), title: t('dialog.title'), className: clsx(css.dialog) }
  if (state.phase === 'done') {
    const { result } = state
    return (
      <Modal {...frame} footer={<Button variant="primary" onClick={close}>{t('dialog.done')}</Button>}>
        <div className={css.done}>
          <IconCheckCircleFillRegular size={18} className={css.doneIcon} />
          <div className={css.summary} role="status">
            <p>{t(plural('result.imported', result.sessionIds.length), { count: String(result.sessionIds.length), name: state.workspace })}</p>
            {result.skipped.length > 0 && (
              <p className={css.summaryFailed}>{t(plural('result.skipped', result.skipped.length), { count: String(result.skipped.length) })}</p>
            )}
            {state.reusedExportAt !== undefined && <p className={css.summaryNote}>{t('result.reusedExport', { time: formatTime(state.reusedExportAt) })}</p>}
            {result.omittedByLimit > 0 && (
              <p className={css.summaryNote}>{t(plural('result.omitted', result.omittedByLimit), { count: String(result.omittedByLimit) })}</p>
            )}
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
          {state.origin.source === 'file'
            ? <ChosenFile file={state.origin.file} />
            : <AccountCard name={state.origin.name} contact={state.origin.contact} avatarUrl={state.origin.avatarUrl} />}
          <div className={css.progressBlock}>
            <div className={css.progressText} role="status">{progressText}</div>
            <ProgressBar progress={state.progress} label={progressText} />
            {state.progress.phase === 'waiting' && <p className={css.progressHint}>{t('dialog.waitingExportHint')}</p>}
          </div>
        </div>
      </Modal>
    )
  }
  const dropTitle = t('dialog.drop')
  const tabId = (value: ImportSource) => `${ids}-source-${value}`
  const panel = account.offered ? { role: 'tabpanel', id: `${ids}-source`, 'aria-labelledby': tabId(source) } : {}
  return (
    <Modal
      {...frame}
      footer={(
        <>
          <Button variant="outline" onClick={close}>{t('dialog.cancel')}</Button>
          <Button
            variant="primary"
            disabled={origin === null || workspace === undefined}
            onClick={origin !== null && workspace !== undefined ? startImport : undefined}
          >
            {t('dialog.import')}
          </Button>
        </>
      )}
    >
      <div className={css.form}>
        {account.offered && (
          <SegmentedTabs
            size="sm"
            label={t('dialog.source')}
            value={source}
            onChange={chooseSource}
            items={[
              { value: 'account', label: t('dialog.sourceAccount'), id: tabId('account'), panelId: `${ids}-source` },
              { value: 'file', label: t('dialog.sourceFile'), id: tabId('file'), panelId: `${ids}-source` },
            ]}
          />
        )}
        <div className={css.sourceBlock} {...panel}>
          {source === 'account' && (account.signedIn
            ? <AccountCard name={accountName} contact={accountContact} avatarUrl={accountAvatarUrl} loading={profileLoading} />
            : (
              <div className={clsx(css.source, css.stack, css.signedOut)}>
                {account.canSignIn && <Button className={css.signIn} variant="outline" size="sm" onClick={signIn}>{t('dialog.signIn')}</Button>}
                <span className={css.stackHint}>{t('dialog.accountSignedOut')}</span>
              </div>
            ))}
          {source === 'file' && (file === null
            ? (
              <button
                type="button"
                className={clsx(css.source, css.stack, css.drop, dragging && css.dragging)}
                aria-describedby={`${ids}-hint`}
                data-zip-drop
                data-modal-autofocus
                onClick={pickFile}
                {...dropTarget}
              >
                <ZipDropHint title={dropTitle} hint={t('dialog.dropHint')} hintId={`${ids}-hint`} />
              </button>
            )
            : (
              <div
                data-zip-drop
                className={clsx(css.source, css.stack, css.replaceable, css.selectedFile, dragging && css.dragging)}
                {...dropTarget}
              >
                <div className={clsx(css.fileSelection, dragging && css.concealed)}>
                  <ChosenFileContent file={file} />
                  <Button className={css.changeFile} variant="outline" size="sm" onClick={pickFile}>
                    {t('dialog.changeFile')}
                  </Button>
                </div>
                {dragging && (
                  <div className={css.replacementHint}>
                    <ZipDropHint title={dropTitle} hint={t('dialog.dropHint')} />
                  </div>
                )}
              </div>
            ))}
          {source === 'file' && (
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
          )}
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
              setState({ phase: 'editing' })
            },
            onClose: () => { setPickerOpen(false) },
          })}
        </div>
        <p className={css.note}>
          <IconWarningOutlineRegular size={12} className={css.noteIcon} />
          <span className={css.noteLines}>
            <span>{t('dialog.oneTimeNote')}</span>
            {maxSessions !== null && <span>{t('dialog.limitNote', { count: String(maxSessions) })}</span>}
          </span>
        </p>
      </div>
    </Modal>
  )
}

/** Drag handlers shared by the empty drop zone and the chosen-file card, so a dropped archive replaces the choice. */
interface DropTarget {
  readonly onDragEnter: (event: DragEvent<HTMLElement>) => void
  readonly onDragOver: (event: DragEvent<HTMLElement>) => void
  readonly onDragLeave: (event: DragEvent<HTMLElement>) => void
  readonly onDrop: (event: DragEvent<HTMLElement>) => void
}

/** The shared invitation used by empty and replacement ZIP targets. */
function ZipDropHint({ title, hint, hintId }: { title: string; hint: string; hintId?: string }) {
  return (
    <>
      <IconUploadOutlineMedium size={16} className={css.stackIcon} />
      <span className={css.stackTitle}>{title}</span>
      <span className={css.stackHint} id={hintId}>{hint}</span>
    </>
  )
}

/** The archive identity shared by editing and import-progress cards. */
function ChosenFileContent({ file }: { file: File }) {
  return (
    <>
      <FileTypeIcon path={file.name} size={28} className={css.fileIcon} />
      <div className={css.fileText}>
        <span className={css.fileName} title={file.name}>{file.name}</span>
        <span className={css.fileSize}>{fileSizeText(file.size)}</span>
      </div>
    </>
  )
}

/** The archive identity retained above import progress. */
function ChosenFile({ file }: { file: File }) {
  return (
    <div className={clsx(css.source, css.stack, css.selectedFile)}>
      <div className={css.fileSelection}><ChosenFileContent file={file} /></div>
    </div>
  )
}

/**
 * The signed-in account, stacked like the empty drop zone: the portrait where the upload glyph is, then the name and
 * the masked contact. Before the profile arrives both text lines are skeleton bars of the same height, so the card
 * neither shows a placeholder name nor shifts when the real values land.
 */
function AccountCard({ name, contact, avatarUrl, loading = false }: {
  name: string
  contact: string | null
  avatarUrl: string | null
  loading?: boolean
}) {
  return (
    <div className={clsx(css.source, css.stack)} aria-busy={loading || undefined}>
      <AccountPortrait avatarUrl={avatarUrl} loading={loading} />
      {loading
        ? (
          <>
            <span className={clsx(css.skeletonBar, css.skeletonName)} aria-hidden="true" />
            <span className={clsx(css.skeletonBar, css.skeletonContact)} aria-hidden="true" />
          </>
        )
        : (
          <>
            <span className={css.fileName} title={name}>{name}</span>
            <span className={css.fileSize}>{contact ?? '\u00a0'}</span>
          </>
        )}
    </div>
  )
}

/**
 * The account's picture; while the profile loads the circle is bare. Without one, or with a picture that does not
 * load, it shows the placeholder glyph.
 */
function AccountPortrait({ avatarUrl, loading }: { avatarUrl: string | null; loading: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  if (loading) return <span className={css.portrait} aria-hidden="true" />
  return (
    <span className={css.portrait}>
      {avatarUrl !== null && avatarUrl !== failedUrl
        ? <img className={css.portraitImage} src={avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => { setFailedUrl(avatarUrl) }} />
        : <IconUserOutlineRegular size={16} />}
    </span>
  )
}

/** Pick the `.one` or `.other` form of a summary line. */
/**
 * What the chosen source would import.
 * @param source - the selected source.
 * @param signedIn - whether a DeepSeek account is signed in.
 * @param card - the account's name, contact, and picture as its card shows them.
 * @param file - the chosen archive, or null before one is chosen.
 * @returns the origin, or null while the account is signed out or no archive is chosen.
 */
function importOrigin(
  source: ImportSource, signedIn: boolean, card: { name: string; contact: string | null; avatarUrl: string | null }, file: File | null,
): ImportOrigin | null {
  if (source === 'account') {
    if (!signedIn) return null
    return { source: 'account', ...card }
  }
  if (file === null) return null
  return { source: 'file', file }
}

function plural<K extends 'result.imported' | 'result.omitted' | 'result.skipped'>(key: K, count: number): `${K}.one` | `${K}.other` {
  return count === 1 ? `${key}.one` : `${key}.other`
}

function runningText(progress: ImportProgress, t: Translate): string {
  switch (progress.phase) {
    case 'uploading': return t('dialog.uploading', { percent: String(Math.floor(progress.fraction * 100)) })
    case 'reading': return t('dialog.importing')
    case 'requesting': return t('dialog.requestingExport')
    case 'waiting': return t('dialog.waitingExport')
    case 'downloading': return progress.total === null || progress.total === 0
      ? t('dialog.downloadingSize', { size: fileSizeText(progress.received) })
      : t('dialog.downloading', { percent: String(Math.floor((progress.received / progress.total) * 100)) })
    case 'importing': return t('dialog.importingCount', { done: String(progress.done), total: String(progress.total) })
  }
}

/**
 * The measured part of a phase, or undefined while nothing is measured: a phase without a known end, and the import
 * before its first Session is written, when the Host is still storing images.
 */
function progressValue(progress: ImportProgress): { value: number; max: number } | undefined {
  switch (progress.phase) {
    case 'uploading': return { value: progress.fraction, max: 1 }
    case 'downloading': return progress.total === null || progress.total === 0 ? undefined : { value: progress.received, max: progress.total }
    case 'importing': return progress.done === 0 ? undefined : { value: progress.done, max: progress.total }
    case 'reading':
    case 'requesting':
    case 'waiting': return undefined
  }
}

/**
 * Upload or download fraction, or Sessions written of the target, as a filled part of the track; while nothing is
 * measured, two runs sweep the track instead.
 */
function ProgressBar({ progress, label }: { progress: ImportProgress; label: string }) {
  const measured = progressValue(progress)
  if (measured === undefined) {
    return (
      <div className={css.progress} role="progressbar" aria-label={label}>
        <span className={css.progressRun} />
        <span className={clsx(css.progressRun, css.progressRunLate)} />
      </div>
    )
  }
  return (
    <div className={css.progress} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={measured.max} aria-valuenow={measured.value}>
      <span className={css.progressFill} style={{ inlineSize: `${(measured.value / measured.max) * 100}%` }} />
    </div>
  )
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
    case 'signed-out': return t('error.signed-out')
    case 'no-chat-account': return t('error.no-chat-account')
    case 'account-request-failed': return t('error.account-request-failed')
    case 'export-failed': return t('error.export-failed')
    case 'export-timeout': return t('error.export-timeout')
    case 'download-failed': return t('error.download-failed')
    case 'staging-failed': return t('error.staging-failed')
    case 'upload-failed': return t('error.upload-failed', { message: outcome.message })
    case 'request-failed': return t('error.request-failed', { message: outcome.message })
    case 'unknown': return t('error.unknown', { message: outcome.message })
  }
}
