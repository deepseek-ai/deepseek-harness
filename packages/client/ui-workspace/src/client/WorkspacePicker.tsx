/**
 * Shares directory adoption and error handling across the browser, empty state and picker factory. The
 * directory provider owns selection and folder creation.
 * @see [The reusable Workspace picker](../../README.md#the-reusable-workspace-picker)
 */
import type { ReactElement, ReactNode, Ref, RefObject } from 'react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  Button, IconFolderCloseRegular, IconPlusOutlineRegular, Menu, Modal, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  WorkspaceCreateError, WorkspaceCreateRequest, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { DirectoryFlowOwnerProps, WorkspacePickerFactoryProps, WorkspacePickerProps } from './contract/slots.ts'
import { distinguishingPathSuffixes } from './path-suffix.ts'
import css from './WorkspacePicker.module.css'

const ADD_WORKSPACE = '::add-workspace'
const VISIBLE_WORKSPACE_ROWS = 6

/** Core flow props: the owner supplies popover control and pick semantics. */
export interface WorkspacePickFlowProps {
  /** The standard locale seat, forwarded by whichever slot entry hosts the flow. */
  t: WorkspacePickerProps['t']
  /** Popover visibility (anchor button toggle state, owner-local). */
  open: boolean
  /** The anchor button element — the popover's placement anchor. */
  anchorRef?: RefObject<HTMLElement | null> | undefined
  /** Selector hook over the workspace list (framework standard hook). */
  useWorkspaces: <S>(selector: (state: WorkspaceSnapshot) => S) => S
  /** Adopt a picked host directory as a real Workspace. */
  createWorkspace: (input: WorkspaceCreateRequest) => Promise<WorkspaceView>
  /** Bound occupancy selector hook for this surface's directory-flow hole (empty leaves the surface with no add action). */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
  /** Render this surface's directory-flow hole with the owner conversation (the entry's narrowed renderSlot). */
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  /** A real Workspace was picked or created. */
  onPick: (workspaceId: WorkspaceId) => void
  /** Close the popover (outside click / Escape / post-pick). */
  onClose: () => void
  /** Report the picking interaction and adoption occupancy. */
  onBusyChange?: (busy: boolean) => void
  /** Lets the surface adopt a directory it obtained outside the directory flow. */
  ref?: Ref<WorkspacePickFlowHandle>
  /** Only offer the add action, hide existing workspaces. */
  addOnly?: boolean
  /** Menu opening direction relative to the anchor. */
  side?: 'bottom' | 'top' | 'right'
  /** Currently active workspace (trailing check in the picker list). */
  selectedId?: WorkspaceId | undefined
}

/** What the surface around a flow can ask of it. */
export interface WorkspacePickFlowHandle {
  /**
   * Adopt a directory the surface obtained outside the directory flow, as a picked directory is adopted: the flow
   * is busy until the Host answers, the surface's `onPick` receives the Workspace, and a failure lands in the
   * folder-error dialog without the retry, which could only reopen the directory flow. A directory inside the
   * Host's installation directory first shows the installation-directory dialog, and the flow stays busy until the
   * person answers it. One interaction adds a workspace at a time: a call while the directory flow is open or a
   * directory is being adopted is refused.
   * @returns true once the Workspace was picked; false after the failure was shown, after the person declined the
   *   installation-directory dialog, and for a refused call, which changes nothing.
   */
  adopt: (path: string) => Promise<boolean>
}

/** A directory the Host withheld until the person accepts its place inside the installation directory. */
interface InstallationDirectoryPrompt {
  /** Whether the directory flow picked the directory, so that Choose again can reopen the flow. */
  readonly pickedInFlow: boolean
  /** Repeat the adoption with the location accepted; resolves like the adoption it repeats. */
  readonly accept: () => Promise<boolean>
}

/**
 * The dialog that asks before a workspace is added inside the Host's installation directory. Choosing again is the
 * primary action; a directory that no directory flow picked offers Cancel in its place.
 * @param props - the flow's locale seat, the withheld directory, and the flow's answers.
 * @returns the dialog element.
 */
function InstallationDirectoryDialog({ t, prompt, flowAvailable, onAnswer, onChooseAgain }: {
  t: WorkspacePickerProps['t']
  prompt: InstallationDirectoryPrompt
  /** Whether an occupant can serve the directory flow that Choose again reopens. */
  flowAvailable: boolean
  /** Close the dialog and settle the waiting adoption with whether the workspace was added. */
  onAnswer: (added: boolean | Promise<boolean>) => void
  /** Reopen the directory flow. */
  onChooseAgain: () => void
}): ReactElement {
  const decline = useCallback((): void => { onAnswer(false) }, [onAnswer])
  const accept = useCallback((): void => { onAnswer(prompt.accept()) }, [onAnswer, prompt])
  const chooseAgain = useCallback((): void => {
    onAnswer(false)
    onChooseAgain()
  }, [onAnswer, onChooseAgain])
  return (
    <Modal
      open
      onClose={decline}
      closeLabel={t('close')}
      title={t('installationDirectory.title')}
      description={t('installationDirectory.body')}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={accept}>{t('installationDirectory.proceed')}</Button>
          {prompt.pickedInFlow
            ? <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={chooseAgain}>{t('folderError.retry')}</Button>
            : <Button variant="primary" className={css.modalAction} onClick={decline}>{t('cancel')}</Button>}
        </>
      )}
    />
  )
}

/**
 * Tell the Host's request for acceptance of a directory inside the installation directory from other failures.
 * The failure is matched by name, because each client bundle carries its own copy of the error class.
 */
function awaitsInstallationDirectoryAcceptance(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'WorkspaceCreateError'
    && (reason as WorkspaceCreateError).rpcError.code === 'workspace/installation-directory'
}

/**
 * Render the pick menu plus the adoption dialogs: the folder-error dialog, and the dialog that asks before a
 * workspace is added inside the Host's installation directory.
 * @param props - owner-controlled flow props.
 * @returns menu + dialog elements.
 */
export function WorkspacePickFlow({
  t,
  open,
  anchorRef,
  useWorkspaces,
  createWorkspace,
  useDirectoryFlow,
  renderDirectoryFlow,
  onPick,
  onClose,
  addOnly = false,
  onBusyChange,
  side = 'bottom',
  selectedId,
  ref,
}: WorkspacePickFlowProps) {
  // Without an owner-provided anchor, the menu remains hidden.
  const absentAnchor = useRef<HTMLElement>(null)
  const workspaceSnapshot = useWorkspaces(state => state)
  const workspaces = workspaceSnapshot.items
  const showSearch = !addOnly && workspaces.length > 1
  const [query, setQuery] = useState('')
  if ((!open || !showSearch) && query !== '') setQuery('')
  const [errorOpen, setErrorOpen] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  // "Choose again" reopens the directory flow, so only a failure of that flow offers it.
  const [errorRetryable, setErrorRetryable] = useState(true)
  const [installationPrompt, setInstallationPrompt] = useState<InstallationDirectoryPrompt | null>(null)
  // Settles the adoption that waits on the installation-directory dialog.
  const promptAnswer = useRef<((added: boolean | Promise<boolean>) => void) | undefined>(undefined)
  const [flowOpen, setFlowOpen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  // One picking interaction at a time: while the flow is open (native chooser
  // pending, browse dialog up) or its pick is being adopted, every other
  // menu action stays disabled — a late outcome must not race a concurrent
  // selection or adoption.
  const flowBusy = flowOpen || pickingFolder
  useEffect(() => { onBusyChange?.(flowBusy) }, [flowBusy, onBusyChange])
  // Set with the request itself: a second request can arrive before the render that shows the first as busy.
  const adopting = useRef(false)

  // The occupied hole gates the picking affordance: with no composed flow the
  // entry simply is not there (the seam's documented no-flow default). The
  // framework-bound hook keeps occupancy live: flow plugins activate (and
  // HMR-reload) independently of this menu's renders.
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  // An occupant that unloads mid-interaction leaves nobody to cancel: an
  // open flow over an empty hole withdraws so the menu actions come back.
  // flowOpen is a dependency because the flow can also OPEN over an already
  // empty hole (Choose again after the occupant unloaded with the error
  // dialog up) — that transition must snap back too, not just occupancy loss.
  useEffect(() => {
    if (flowOpen && !flowAvailable) setFlowOpen(false)
  }, [flowOpen, flowAvailable])
  const addEntries: MenuEntry[] = flowAvailable
    ? [{ id: ADD_WORKSPACE, label: t('menu.addWorkspace'), icon: <IconPlusOutlineRegular size={16} />, disabled: flowBusy }]
    : []
  // With workspaces listed, the add action pins below the scroll region
  // (divider + always visible); otherwise it IS the menu.
  const pinAdd = !addOnly && workspaces.length > 0
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const listed = useMemo(() => {
    if (!pinAdd) return []
    const rows = workspaces.map(workspace => ({
      id: workspace.workspaceId,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
      path: workspace.path,
    }))
    const suffixes = distinguishingPathSuffixes(rows)
    return rows.map(row => ({ ...row, suffix: suffixes.get(row.id) }))
  }, [pinAdd, workspaces, defaultWorkspaceName])
  const searchIndex = useMemo(() => open && showSearch
    ? new TextSearchIndex(listed, ({ title, path }) => ({ fuzzy: [title], substring: [path] }))
    : undefined, [open, showSearch, listed])
  const matching = searchIndex?.search(query) ?? listed
  const items: MenuEntry[] = pinAdd
    ? matching.map(({ id, title, path, suffix }) => ({
      id,
      // The title gives way first, so the suffix that tells the rows apart
      // stays visible; the native tooltip carries the full path.
      label: suffix === undefined
        ? title
        : (
          <span className={css.disambiguated} title={path}>
            <span className={css.title}>{title}</span>
            {' '}
            <span className={css.pathSuffix}>{suffix}</span>
          </span>
        ),
      icon: <IconFolderCloseRegular size={16} />,
      disabled: flowBusy,
    }))
    : addEntries
  // Nothing listed and nothing to add with (a composition that mounts this
  // package without any directory-picker): an empty popover would claim a
  // choice that does not exist, so the anchor gesture shows nothing at all.
  const menuIsEmpty = !pinAdd && addEntries.length === 0

  const closeModal = useCallback((): void => {
    setErrorOpen(false)
    setModalError(null)
  }, [])

  /**
   * Adopt a directory, busy until the Host answers; a failure lands in the folder-error dialog, where Choose again
   * reopens the flow when the flow picked the directory. A directory inside the Host's installation directory
   * opens the installation-directory dialog instead, and the adoption stays busy until that dialog is answered.
   */
  const adoptDirectory = (path: string, pickedInFlow: boolean, accepted = false): Promise<boolean> => {
    adopting.current = true
    setPickingFolder(true)
    return createWorkspace(accepted ? { path, acceptInstallationDirectory: true } : { path }).then((workspace) => {
      setFlowOpen(false)
      onPick(workspace.workspaceId)
      return true
    }).catch((reason: unknown) => {
      setFlowOpen(false)
      if (awaitsInstallationDirectoryAcceptance(reason)) {
        setInstallationPrompt({ pickedInFlow, accept: () => adoptDirectory(path, pickedInFlow, true) })
        return new Promise<boolean>((settle) => { promptAnswer.current = settle })
      }
      setModalError(reason instanceof Error ? reason.message : String(reason))
      setErrorRetryable(pickedInFlow)
      setErrorOpen(true)
      return false
    }).finally(() => {
      adopting.current = false
      setPickingFolder(false)
    })
  }
  useImperativeHandle(ref, () => ({
    adopt: path => flowOpen || adopting.current ? Promise.resolve(false) : adoptDirectory(path, false),
  }))

  const openDirectoryFlow = useCallback((): void => {
    onClose()
    setErrorOpen(false)
    setModalError(null)
    setFlowOpen(true)
  }, [onClose])

  /** Close the installation-directory dialog and settle the adoption that waits on it. */
  const answerInstallationPrompt = useCallback((added: boolean | Promise<boolean>): void => {
    setInstallationPrompt(null)
    promptAnswer.current?.(added)
    promptAnswer.current = undefined
  }, [])
  // A surface that unmounts under the open dialog still owes its caller an outcome.
  useEffect(() => () => { promptAnswer.current?.(false) }, [])

  // Only skip the menu when adding is the sole option. Wait for the first list result before treating
  // an empty workspace list as final, except on an add-only surface.
  const listSettled = addOnly || workspaceSnapshot.phase === 'ready'
  const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1
  // `flowBusy` gates this exactly as it disables the equivalent menu entry: a
  // pick still being adopted owns the surface until it settles.
  useEffect(() => {
    if (open && addIsTheOnlyEntry && !flowBusy) openDirectoryFlow()
  }, [open, addIsTheOnlyEntry, flowBusy, openDirectoryFlow])

  /** Owner side of the flow conversation: adopt keeps the flow open (busy) until the Host answers. */
  const flowOwner: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: pickingFolder,
    onPicked: (path) => { void adoptDirectory(path, true) },
    onCancel: () => { setFlowOpen(false) },
    onError: (message) => {
      setFlowOpen(false)
      setModalError(message)
      setErrorRetryable(true)
      setErrorOpen(true)
    },
  }

  const handleSelect = useCallback((id: string): void => {
    if (id === ADD_WORKSPACE) {
      openDirectoryFlow()
      return
    }
    onPick(id as WorkspaceId)
  }, [onPick, openDirectoryFlow])

  return (
    <>
      <Menu
        open={open && !addIsTheOnlyEntry && !menuIsEmpty}
        anchor={null}
        items={items}
        {...pinAdd ? { footer: addEntries } : {}}
        search={showSearch ? {
          label: t('picker.search'),
          value: query,
          onChange: setQuery,
          emptyMessage: t('picker.noResults'),
          skipAutoFocusOnTouch: true,
        } : undefined}
        maxVisibleRows={pinAdd ? VISIBLE_WORKSPACE_ROWS : undefined}
        selectedId={selectedId}
        onSelect={handleSelect}
        onClose={onClose}
        side={side}
        portal
        anchorRef={anchorRef ?? absentAnchor}
      />
      {open && !addIsTheOnlyEntry && !menuIsEmpty && workspaceSnapshot.phase === 'pending' && <div className={css.menuStatus} role="status">{t('picker.loading')}</div>}
      {renderDirectoryFlow(flowOwner)}
      <Modal
        open={errorOpen}
        onClose={closeModal}
        closeLabel={t('close')}
        title={t('folderError.title')}
        footer={(
          <>
            <Button variant="outline" className={css.modalAction} onClick={closeModal}>{t('cancel')}</Button>
            {/* Retrying needs an occupant to serve the flow; without one the
              * button would open a flow nobody can answer or cancel. */}
            {errorRetryable && (
              <Button variant="primary" className={css.modalAction} disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folderError.retry')}</Button>
            )}
          </>
        )}
      >
        <div className={css.modalError} role="alert">{modalError}</div>
      </Modal>
      {installationPrompt !== null && (
        <InstallationDirectoryDialog
          t={t}
          prompt={installationPrompt}
          flowAvailable={flowAvailable}
          onAnswer={answerInstallationPrompt}
          onChooseAgain={openDirectoryFlow}
        />
      )}
    </>
  )
}

/**
 * The flow inputs both picker surfaces forward unchanged; each surface
 * supplies only the render function of its own directory-flow hole.
 */
type PickerSurfaceProps = Pick<
  WorkspacePickFlowProps,
  't' | 'open' | 'anchorRef' | 'useWorkspaces' | 'createWorkspace' | 'useDirectoryFlow' | 'selectedId' | 'onPick' | 'onClose'
>

function surfaceFlow(
  { t, open, anchorRef, useWorkspaces, createWorkspace, useDirectoryFlow, selectedId, onPick, onClose }: PickerSurfaceProps,
  renderDirectoryFlow: WorkspacePickFlowProps['renderDirectoryFlow'],
): ReactElement {
  return (
    <WorkspacePickFlow
      t={t}
      open={open}
      anchorRef={anchorRef}
      useWorkspaces={useWorkspaces}
      createWorkspace={createWorkspace}
      useDirectoryFlow={useDirectoryFlow}
      renderDirectoryFlow={renderDirectoryFlow}
      selectedId={selectedId}
      onPick={onPick}
      onClose={onClose}
    />
  )
}

/**
 * The conversation empty-state registration: adapts the owner share to the
 * core flow (all state and semantics live in the flow / the owner).
 * @param props - empty-state slot props (owner share + injected creation callback).
 * @returns the flow element.
 */
export function WorkspacePicker(props: WorkspacePickerProps) {
  const { renderSlot } = props
  return surfaceFlow(props, owner => renderSlot('conversation.hero.workspace.directoryFlow', owner))
}

/**
 * The `workspace.picker` Factory definition: the same flow for another
 * plugin's surface, under the Factory's own directory-flow hole.
 * @param props - caller input, injected creation share, and the locale seat.
 * @returns the flow element.
 */
export function WorkspacePickerFactory(props: WorkspacePickerFactoryProps) {
  const { renderSlot } = props
  return surfaceFlow(props, owner => renderSlot('workspace.picker.directoryFlow', owner))
}
