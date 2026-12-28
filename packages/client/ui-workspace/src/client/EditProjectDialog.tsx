/**
 * The Edit workspace dialog, answered from one pending request: a Workspace's name
 * and its folders. The folders are the resources of the environment the
 * Workspace owns, the main folder first. Saving writes a changed name to the
 * Workspace and a changed list to that environment.
 */
import {
  useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent,
} from 'react'
import {
  Button, IconCloseOutlineRegular, IconFolderCloseRegular, IconPlusOutlineRegular, IconWarningTriangleOutlineRegular,
  Modal, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  EnvironmentResource, WorkspaceCommandError, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import { abbreviateHomePath, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { DirectoryFlowOwnerProps, EditProjectDialogProps } from './contract/slots.ts'
import { InstallationDirectoryDialog } from './InstallationDirectoryDialog.tsx'
import css from './EditProjectDialog.module.css'

const ROOT = /^(?:[/\\]|[A-Za-z]:[/\\])$/

type Translate = EditProjectDialogProps['t']

/** Why the dialog shows its error line: a refused save by its kind, or a failed folder pick in the picker's words. */
type ShownError =
  | { readonly kind: 'foldersInvalid' | 'gone' | 'saveFailed' }
  | { readonly kind: 'pick'; readonly message: string }

/**
 * The kind of a refused save, chosen by the Host's failure code. The class
 * identity check goes by name: client plugin bundles do not share
 * error-class identity.
 */
function failureOf(reason: unknown): ShownError {
  const code = reason instanceof Error && reason.name === 'WorkspaceCommandError'
    ? (reason as WorkspaceCommandError).rpcError.code
    : undefined
  if (code === 'workspace/environment-resources-invalid') return { kind: 'foldersInvalid' }
  if (code === 'workspace/not-found' || code === 'workspace/environment-not-found') return { kind: 'gone' }
  return { kind: 'saveFailed' }
}

/** A folder that waits for the person's answer, because it lies inside the Host's installation directory. */
interface WithheldFolder {
  readonly path: string
  /** Whether the directory flow just picked it, so that Choose again can reopen the flow; false for one a save was refused over. */
  readonly picked: boolean
}

/** The folder the Host refused a save over because it lies inside its installation directory, when that is the refusal. */
function withheldFolderOf(reason: unknown): string | undefined {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceCommandError') return undefined
  const { rpcError } = reason as WorkspaceCommandError
  return rpcError.code === 'workspace/installation-directory' ? rpcError.details.path : undefined
}

/**
 * The words of the error line. A refused folder list points at the rows marked unavailable when the Host
 * reported one of the listed folders so.
 */
function errorText(error: ShownError, anyUnavailable: boolean, t: Translate): string {
  if (error.kind === 'pick') return error.message
  if (error.kind === 'foldersInvalid' && anyUnavailable) return t('project.error.foldersUnavailable')
  return t(`project.error.${error.kind}`)
}

/** A folder as its name and its parent folder, with the account home shown as `~`. */
function folderParts(path: string, home: string | undefined): { readonly name: string; readonly parent: string } {
  const { directory, name } = pathPartsOf(abbreviateHomePath(path, home))
  return { name, parent: ROOT.test(directory) ? directory : directory.replace(/[/\\]+$/, '') }
}

/** One list of resources as text: every resource's kind and path, in order. NUL occurs in neither. */
function resourceListKey(resources: readonly EnvironmentResource[]): string {
  return resources.map(resource => `${resource.kind}\0${resource.path}`).join('\0')
}

/** Whether two resource lists hold the same resources in the same order. */
function sameResources(left: readonly EnvironmentResource[], right: readonly EnvironmentResource[]): boolean {
  return resourceListKey(left) === resourceListKey(right)
}

/**
 * Render the Edit workspace dialog of the Workspace the pending request names.
 * @param props - the pending request, the list and access hooks, the write, and the locale seat.
 * @returns the dialog, or null while nothing is asked for or the asked-for Workspace is not listed.
 */
export function EditProjectDialog(props: EditProjectDialogProps) {
  const workspaceId = props.useEditProjectRequest(value => value)
  const project = props.useWorkspaces(snapshot => snapshot.items.find(item => item.workspaceId === workspaceId))
  // A Workspace deleted while its dialog is open leaves nothing to edit.
  if (project === undefined) return null
  // The key remounts the form per Workspace, so one Workspace's draft never seeds the next.
  return <ProjectForm key={project.workspaceId} {...props} project={project} />
}

/** One folder of the Workspace being edited, with its place in the list. */
function FolderRow({ path, home, main, sole, editable, unavailable, busy, onMakeMain, onRemove, t }: {
  readonly path: string
  readonly home: string | undefined
  /** Whether this is the first folder, where a new Session of the Workspace starts. */
  readonly main: boolean
  /** Whether this is the only folder; a Workspace keeps at least one. */
  readonly sole: boolean
  /** Whether the reader may change the list; a row that cannot change carries no controls. */
  readonly editable: boolean
  /** Whether the Host last reported the folder missing or not a folder; such a folder cannot become the main one. */
  readonly unavailable: boolean
  readonly busy: boolean
  readonly onMakeMain: (path: string) => void
  readonly onRemove: (path: string) => void
  readonly t: Translate
}) {
  const { name, parent } = folderParts(path, home)
  const makeMain = useCallback((): void => { onMakeMain(path) }, [onMakeMain, path])
  const remove = useCallback((): void => { onRemove(path) }, [onRemove, path])
  return (
    <li className={css.folderRow} data-project-folder="" data-unavailable={unavailable ? '' : undefined}>
      <span className={css.folderIcon} aria-hidden="true">
        {unavailable ? <IconWarningTriangleOutlineRegular size={16} /> : <IconFolderCloseRegular size={16} />}
      </span>
      <span className={css.folder} title={path}>
        <span className={css.folderName}>{name}</span>
        {/* The tag takes the place of the parent folder; the full path stays in the row's title. */}
        {unavailable
          ? <span className={css.unavailable} title={t('project.folder.unavailableReason')}>{t('project.folder.unavailable')}</span>
          : parent !== '' && <span className={css.folderParent}>{parent}</span>}
      </span>
      {main && !sole && <span className={css.mainTag}>{t('project.folder.main')}</span>}
      {!main && editable && (
        <Button size="sm" disabled={busy || unavailable} onClick={makeMain}>{t('project.folder.makeMain')}</Button>
      )}
      {editable && (
        <Tooltip label={t('project.folder.remove', { name })} side="bottom" delayMs={500} portal>
          <Button
            size="sm"
            className={css.removeFolder}
            aria-label={t('project.folder.remove', { name })}
            disabled={busy || sole}
            onClick={remove}
          >
            <IconCloseOutlineRegular size={14} />
          </Button>
        </Tooltip>
      )}
    </li>
  )
}

/** The installation-directory dialog of one withheld folder. */
function WithheldFolderPrompt({ folder, flowAvailable, onProceed, onChooseAgain, onDecline, t }: {
  readonly folder: WithheldFolder
  readonly flowAvailable: boolean
  readonly onProceed: (folder: WithheldFolder) => void
  readonly onChooseAgain: () => void
  readonly onDecline: () => void
  readonly t: Translate
}) {
  const proceed = useCallback((): void => { onProceed(folder) }, [folder, onProceed])
  return (
    <InstallationDirectoryDialog
      t={t}
      title={t('installationDirectory.folderTitle')}
      chooseAgain={folder.picked}
      flowAvailable={flowAvailable}
      onProceed={proceed}
      onChooseAgain={onChooseAgain}
      onDecline={onDecline}
    />
  )
}

type ProjectFormProps = EditProjectDialogProps & {
  /** The listed Workspace being edited. */
  readonly project: WorkspaceView
}

/** The name field and the folder list of one Workspace, with the save that writes what changed. */
function ProjectForm({
  project, useEnvironments, useHostInfo, useDirectoryFlow, useUnavailableDirectories, useRemoteAccess, renderSlot,
  saveProject, settleEditProject, checkFolders, insideInstallationDirectory, t,
}: ProjectFormProps) {
  const savedResources = useEnvironments(list => list.find(row => row.environmentId === project.defaultEnvironmentId)?.resources)
  const home = useHostInfo(info => info.home)
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  // The write names an environment and no Workspace, so the Host decides it on the global resource.
  const mayChangeFolders = useRemoteAccess('workspace/updateEnvironment')
  // An environment the list does not hold yet has no folder list to replace; the Workspace's main folder stands for it.
  const foldersEditable = mayChangeFolders && savedResources !== undefined
  const listedFolders = useMemo(
    (): readonly EnvironmentResource[] => savedResources ?? [{ kind: 'dir', path: project.path }],
    [savedResources, project.path],
  )
  const shownTitle = workspaceDisplayTitle(project.title, t('workspace.defaultName'))
  // The name follows the Workspace until the first name edit, so a rename from elsewhere is shown and never written back.
  const [editedName, setEditedName] = useState<string | null>(null)
  const draft = editedName ?? shownTitle
  // The list follows the environment until the first folder edit. A stored resource keeps its kind through an
  // edit; a directory is the only kind, and another kind fails the `path` reads below at compile time.
  const [editedFolders, setEditedFolders] = useState<readonly EnvironmentResource[] | null>(null)
  const folders = editedFolders ?? listedFolders
  const [flowOpen, setFlowOpen] = useState(false)
  // An occupant that unloads mid-interaction leaves nobody to cancel: an open flow over an empty hole withdraws.
  useEffect(() => {
    if (flowOpen && !flowAvailable) setFlowOpen(false)
  }, [flowOpen, flowAvailable])
  const unavailable = useUnavailableDirectories(paths => paths)
  // The check names no Workspace either, so the Host decides it on the global resource.
  const mayCheckFolders = useRemoteAccess('workspace/checkResources')
  // The Host watches no folder: the saved ones are checked as the dialog opens, when their list changes, and
  // whenever the window comes back to the front.
  useEffect(() => {
    if (!mayCheckFolders) return undefined
    const check = (): void => { checkFolders(listedFolders) }
    check()
    window.addEventListener('focus', check)
    return () => { window.removeEventListener('focus', check) }
  }, [checkFolders, listedFolders, mayCheckFolders])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ShownError | null>(null)
  // The Host is asked about a picked folder before it is listed, and the picker stays closed meanwhile.
  const [askingHost, setAskingHost] = useState(false)
  const [withheld, setWithheld] = useState<WithheldFolder | null>(null)
  // Folders inside the installation directory that the person kept; a save that lists one of them says so.
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(() => new Set<string>())
  const composing = useRef(false)
  const foldersLabelId = useId()
  const trimmed = draft.trim()
  // An untouched field shows the localized label of an automatically titled Workspace, so either spelling is the title it has.
  const titleChanged = trimmed !== project.title && trimmed !== shownTitle
  const foldersChanged = !sameResources(folders, listedFolders)
  const blocked = saving || trimmed === ''

  const close = useCallback((): void => {
    if (!saving) settleEditProject()
  }, [saving, settleEditProject])
  const saveWith = useCallback((kept: ReadonlySet<string>): void => {
    if (blocked) return
    if (!titleChanged && !foldersChanged) {
      settleEditProject()
      return
    }
    setSaving(true)
    setError(null)
    saveProject(project, {
      ...titleChanged ? { title: trimmed } : {},
      ...foldersChanged ? { resources: folders } : {},
      ...foldersChanged && folders.some(folder => kept.has(folder.path)) ? { acceptInstallationDirectory: true } : {},
    }).then(settleEditProject, (reason: unknown) => {
      setSaving(false)
      // The Host was not asked about this folder when it was picked, so the person is asked now.
      const refusedOver = withheldFolderOf(reason)
      if (refusedOver !== undefined) {
        setWithheld({ path: refusedOver, picked: false })
        return
      }
      const failure = failureOf(reason)
      setError(failure)
      // A refused list names a folder the Host does not have: the check marks which, also one this dialog added.
      if (failure.kind === 'foldersInvalid' && mayCheckFolders) checkFolders(folders)
    })
  }, [blocked, checkFolders, folders, foldersChanged, mayCheckFolders, project, saveProject, settleEditProject, titleChanged, trimmed])
  const save = useCallback((): void => { saveWith(accepted) }, [accepted, saveWith])

  const selectName = useCallback((event: FocusEvent<HTMLInputElement>): void => { event.target.select() }, [])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setEditedName(event.target.value)
    setError(null)
  }, [])
  const startComposition = useCallback((): void => { composing.current = true }, [])
  const endComposition = useCallback((): void => { composing.current = false }, [])
  const saveOnEnter = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    // Enter that confirms an input-method candidate is not a save.
    if (event.key !== 'Enter' || composing.current) return
    event.preventDefault()
    save()
  }, [save])

  const changeFolders = useCallback((next: readonly EnvironmentResource[]): void => {
    setEditedFolders(next)
    setError(null)
  }, [])
  const makeMain = useCallback((path: string): void => {
    changeFolders([...folders.filter(other => other.path === path), ...folders.filter(other => other.path !== path)])
  }, [changeFolders, folders])
  const removeFolder = useCallback((path: string): void => {
    changeFolders(folders.filter(other => other.path !== path))
  }, [changeFolders, folders])
  const openFlow = useCallback((): void => { setFlowOpen(true) }, [])
  // A folder picked twice is listed once. The Add folder entry adds a directory, so it names the kind.
  const listFolder = useCallback((path: string): void => {
    setEditedFolders((edited) => {
      const list = edited ?? listedFolders
      return list.some(other => other.path === path) ? edited : [...list, { kind: 'dir', path }]
    })
  }, [listedFolders])
  const addPicked = useCallback((path: string): void => {
    setFlowOpen(false)
    setError(null)
    // A reader who may not ask the Host lists the folder, and a save the Host refuses over it asks then.
    if (!mayCheckFolders || folders.some(other => other.path === path)) {
      listFolder(path)
      return
    }
    setAskingHost(true)
    void insideInstallationDirectory(path).then((inside) => {
      setAskingHost(false)
      if (inside) setWithheld({ path, picked: true })
      else listFolder(path)
    })
  }, [folders, insideInstallationDirectory, listFolder, mayCheckFolders])
  const keepWithheld = useCallback((folder: WithheldFolder): void => {
    const kept = new Set(accepted).add(folder.path)
    setAccepted(kept)
    setWithheld(null)
    if (folder.picked) listFolder(folder.path)
    else saveWith(kept)
  }, [accepted, listFolder, saveWith])
  const dropWithheld = useCallback((): void => { setWithheld(null) }, [])
  const chooseAgain = useCallback((): void => {
    setWithheld(null)
    setFlowOpen(true)
  }, [])
  const cancelFlow = useCallback((): void => { setFlowOpen(false) }, [])
  const failFlow = useCallback((message: string): void => {
    setFlowOpen(false)
    setError({ kind: 'pick', message })
  }, [])
  const flowOwner = useMemo((): DirectoryFlowOwnerProps => ({
    open: flowOpen, busy: false, onPicked: addPicked, onCancel: cancelFlow, onError: failFlow,
  }), [addPicked, cancelFlow, failFlow, flowOpen])

  return (
    <>
      <Modal
        open
        onClose={close}
        closeLabel={t('close')}
        className={css.dialog as string}
        title={t('project.edit.title')}
        footer={(
          <>
            <Button variant="outline" disabled={saving} onClick={close}>{t('cancel')}</Button>
            <Button variant="primary" disabled={blocked} onClick={save}>{t('save')}</Button>
          </>
        )}
      >
        <input
          className={css.nameInput}
          value={draft}
          aria-label={t('field.workspaceName')}
          data-modal-autofocus
          disabled={saving}
          onFocus={selectName}
          onChange={changeName}
          onCompositionStart={startComposition}
          onCompositionEnd={endComposition}
          onKeyDown={saveOnEnter}
        />
        <div className={css.fieldLabel} id={foldersLabelId}>{t('project.field.folders')}</div>
        <div className={css.folderList}>
          <ul className={css.folders} aria-labelledby={foldersLabelId}>
            {folders.map(({ path }, index) => (
              <FolderRow
                key={path}
                path={path}
                home={home}
                main={index === 0}
                sole={folders.length === 1}
                editable={foldersEditable}
                unavailable={unavailable.has(path)}
                busy={saving}
                onMakeMain={makeMain}
                onRemove={removeFolder}
                t={t}
              />
            ))}
          </ul>
          {foldersEditable && flowAvailable && (
            <button type="button" className={css.addFolder} disabled={saving || flowOpen || askingHost} onClick={openFlow}>
              <IconPlusOutlineRegular size={14} />
              {t('project.folder.add')}
            </button>
          )}
        </div>
        {foldersEditable && <p className={css.hint}>{t('project.field.foldersHint')}</p>}
        {error !== null && (
          <div className={css.error} role="alert">{errorText(error, folders.some(folder => unavailable.has(folder.path)), t)}</div>
        )}
      </Modal>
      {renderSlot('workspace.dialogs.directoryFlow', flowOwner)}
      {withheld !== null && (
        <WithheldFolderPrompt
          folder={withheld}
          flowAvailable={flowAvailable}
          onProceed={keepWithheld}
          onChooseAgain={chooseAgain}
          onDecline={dropWithheld}
          t={t}
        />
      )}
    </>
  )
}
