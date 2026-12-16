/**
 * Sidebar header action "Add a folder on another machine": the button this plugin registers in ui-workspace's header
 * action list, and the flow it opens. The flow asks for the host, opens that host's connection, then asks for the
 * folder on it. The folder a person confirms becomes a workspace whose Sessions run their tool calls there.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, IconGlobeOutlineRegular, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `directory.browser.dialog` Factory and its listing contract.
import type { DirectoryBrowserListing } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/client'
// Type-only: the header action list and its owner props.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ExecHostOptionHost, ExecHostOptionListing, ExecHostOptionWorkspace } from '../types.ts'
import { ExecHostConnectDialog } from './ExecHostConnectDialog.tsx'
import { useHostConnection, type ConnectHost } from './host-connection.ts'
import type { NS } from './locales.ts'
import css from './AddRemoteWorkspace.module.css'

/** Code of the Client-local failure handed to the directory browser dialog. */
const DIRECTORY_READ_FAILED = 'EXEC_HOST_DIRECTORY_READ_FAILED'

/** The face the header action injects. */
export interface AddRemoteWorkspaceFace {
  /** The listed execution hosts, bound by the renderer as `useExecHosts`. */
  readonly hooks: { readonly execHosts: SnapshotStore<readonly ExecHostOptionHost[]> }
  /** Open or reuse one execution host's connection, reporting the progress of an open. */
  readonly connect: ConnectHost
  /** List one directory of an execution host. */
  readonly listDirectories: (handle: string, path?: string, signal?: AbortSignal) => Promise<RemoteResult<ExecHostOptionListing>>
  /** Create the workspace directory of one directory on an execution host, or find the one created before. */
  readonly createWorkspace: (handle: string, cwd: string) => Promise<RemoteResult<ExecHostOptionWorkspace>>
}

/** Full props of the action: the header's owner props, the listed hosts, the Remote calls, and copy. */
export type AddRemoteWorkspaceProps =
  PropsRuntime<'sidebar.workspaces.header.action'> & InjectFace<AddRemoteWorkspaceFace> & PropsLocale<typeof NS> & PropsRenderFactories

type Translate = AddRemoteWorkspaceProps['t']

/**
 * The listing the browser dialog navigates, from one read of an execution host directory. The dialog joins no path
 * segments, so the Host reports the ancestry and the hidden flag with the entries.
 * @param listing - what the execution host reported.
 * @returns the level, its ancestry, and its child directories.
 */
function browserListing(listing: ExecHostOptionListing): DirectoryBrowserListing {
  return {
    path: listing.path,
    home: listing.home,
    crumbs: listing.crumbs,
    entries: listing.directories,
    truncated: listing.truncated,
  }
}

/**
 * The localized notice of a failure the Host explains: a path that is no directory, a host it no longer lists, and
 * a known connection or setup failure with its recovery instructions.
 * @param failure - the failure the Remote reported.
 * @param host - display name of the execution host the call named.
 * @param t - copy of this plugin.
 * @returns the notice, or undefined for any other failure.
 */
function explainedFailure(failure: RemoteFailure, host: string, t: Translate): string | undefined {
  if (failure.code === 'execHostOption/not-a-directory') return t('missingDirectory', { path: failure.details.path })
  if (failure.code === 'execHostOption/unknown-host') return t('hostUnavailable', { host })
  if (failure.code === 'execHostOption/unavailable' && failure.details.reason !== undefined) {
    return t(failure.details.reason, { host })
  }
  return undefined
}

/**
 * The localized notice of a workspace directory that was not created: what the Host explains, a failure of this
 * machine to create its local directory, or the advice to check the host.
 * @param failure - the failure `createWorkspace` reported.
 * @param path - the directory on the execution host a person confirmed.
 * @param host - display name of that execution host.
 * @param t - copy of this plugin.
 * @returns the notice.
 */
function creationFailure(failure: RemoteFailure, path: string, host: string, t: Translate): string {
  const explained = explainedFailure(failure, host, t)
  if (explained !== undefined) return explained
  return t(failure.code === 'execHostOption/workspace-failed' ? 'workspaceLocalFailed' : 'workspaceFailed', { path, host })
}

/**
 * The display names more than one host carries. A person cannot tell such hosts apart by name, so their rows also
 * show the handle.
 * @param hosts - the hosts the list shows.
 * @returns the names that occur more than once.
 */
function sharedNames(hosts: readonly ExecHostOptionHost[]): ReadonlySet<string> {
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const { displayName } of hosts) (seen.has(displayName) ? shared : seen).add(displayName)
  return shared
}

/**
 * Render the header's button and, once a person presses it, the flow. The button is the plain icon button the
 * header's action list asks for: the header gives it its form, and it is disabled while the header adds a workspace.
 * Its icon is the shared globe glyph, not the folder glyph of the header's own **Add workspace** button. Each press
 * starts one flow, which keeps nothing once it has ended.
 * @param props - the header's owner props, the listed hosts, the Remote calls, and copy.
 * @returns the button, and the open flow's dialog.
 */
export function AddRemoteWorkspace(props: AddRemoteWorkspaceProps): ReactNode {
  const { busy, t } = props
  const [open, setOpen] = useState(false)
  const start = useCallback((): void => { setOpen(true) }, [])
  const end = useCallback((): void => { setOpen(false) }, [])
  return (
    <>
      <Tooltip label={t('flowTitle')} side="bottom" delayMs={500} portal>
        <Button aria-label={t('flowTitle')} disabled={busy} onClick={start}>
          <IconGlobeOutlineRegular size={16} />
        </Button>
      </Tooltip>
      {open && <OpenFlow {...props} onEnd={end} />}
    </>
  )
}

/**
 * Render one open flow: the list of hosts, the chosen host's connection, then its folder dialog. A flow that starts
 * while exactly one host is listed has nothing to choose between and opens that host at once. Opening a host shows a
 * dialog with the open's progress and log once it outlasts a short delay, and with the reason, a retry, and the log
 * once it failed; leaving that dialog abandons the open. The folder dialog follows an open connection: it is the
 * `directory.browser.dialog` Factory, titled with the host's name, on the host's home directory. The confirmed
 * directory is created as a workspace directory and handed to the header, which adds the workspace; the flow ends
 * when the header answers. A header that is adding another workspace when the directory is ready would refuse the
 * request, so the flow keeps its dialog, which is frozen meanwhile, and hands the directory over once the header is
 * free. The header shows a directory the Host refuses in its own dialog, so the flow does not report it.
 *
 * What goes wrong before that is reported here, above the list of hosts, with the focus on the host it concerns: a
 * host whose home directory cannot be read, and a workspace directory that could not be created. The list then says
 * that choosing the host tries again, and after a failed creation that host's dialog opens on the folder that
 * failed. A flow that skipped the list shows it then, with its one host. Leaving a host's connection or folder
 * dialog returns to the list, and ends a flow that has shown none. Dismissing the list ends the flow. The folder
 * dialog keeps its folder while the header renders again.
 * @param props - the header's owner props, the listed hosts, the Remote calls, copy, and what ends the flow.
 * @returns the dialog of the current step.
 */
function OpenFlow({
  busy, addWorkspace, useExecHosts, connect, listDirectories, createWorkspace, t, renderFactorySlot, onEnd,
}: AddRemoteWorkspaceProps & { readonly onEnd: () => void }): ReactNode {
  const hosts = useExecHosts(value => value)
  // The one host the flow started with, which it opens without a list.
  const [only] = useState(() => hosts.length === 1 ? hosts[0] : undefined)
  // The chosen host, and whether its connection is open, which its folder dialog waits for.
  const [host, setHost] = useState(only)
  const [connected, setConnected] = useState(false)
  const open = useCallback((): void => { setConnected(true) }, [])
  const connection = useHostConnection(connect, open)
  const { start: openHost } = connection
  // The flow opens its one host once. A later render may hand over another `connect`, which must not open the host
  // again and replace the attempt whose dialog shows.
  const openOnly = useRef(openHost)
  openOnly.current = openHost
  useEffect(() => {
    if (only !== undefined) openOnly.current(only)
  }, [only])
  // Whether the list of hosts has been shown, which leaving a host's dialog then returns to.
  const [listed, setListed] = useState(only === undefined)
  // The host whose folder dialog was left for the list.
  const [left, setLeft] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  // The folder whose workspace directory could not be created, which that host's dialog opens on next.
  const [failed, setFailed] = useState<{ readonly handle: string; readonly path: string } | undefined>(undefined)
  const [adding, setAdding] = useState(false)
  // A flow that unmounts while the Host still answers asks nothing more: the header has withdrawn the action.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  // What waits for the header to finish adding another workspace.
  const whenFree = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (busy) return
    whenFree.current?.()
    whenFree.current = undefined
  }, [busy])
  const shared = sharedNames(hosts)
  /** What a person tells a host by: its display name, and its handle too while another listed host shares that name. */
  const nameOf = (entry: ExecHostOptionHost): string =>
    shared.has(entry.displayName) ? `${entry.displayName} ${entry.handle}` : entry.displayName
  // The folder dialog starts over whenever its listing call changes. The header may hand over a new callback on any
  // render, and the list of hosts may change a name, so the calls below read them here and keep their identity for
  // as long as the chosen host stays.
  const latest = useRef({ addWorkspace, busy, name: '' })
  latest.current = { addWorkspace, busy, name: host === undefined ? '' : nameOf(host) }
  // The level the chosen host's dialog starts on: the folder that failed there last, and its home directory otherwise.
  const start = host !== undefined && failed?.handle === host.handle ? failed.path : undefined

  /**
   * Leave the chosen host's folder dialog for the list, with the reason when something went wrong there. Without a
   * reason, a flow that has shown no list ends instead.
   */
  const leave = useCallback((reason?: string): void => {
    if (reason === undefined && !listed) {
      onEnd()
      return
    }
    setListed(true)
    setNotice(reason)
    setLeft(host?.handle)
    setHost(undefined)
  }, [listed, host, onEnd])
  /** A person left the chosen host's folder dialog, which forgets the folder that failed there. */
  const dismiss = useCallback((): void => {
    setFailed(undefined)
    leave()
  }, [leave])
  /**
   * A person left the chosen host's connection dialog, which abandons the open. The folder that failed on that host
   * is kept: the host could not be opened, so its folder dialog was not shown to be left.
   */
  const abandon = useCallback((): void => {
    connection.cancel()
    leave()
  }, [connection, leave])
  /** List one level of the chosen execution host for the dialog, whose request without a path asks for its start. */
  const listDirectory = useCallback(async (path?: string, signal?: AbortSignal): Promise<DirectoryBrowserListing> => {
    /* v8 ignore next -- the dialog only renders for a chosen execution host */
    if (host === undefined) throw new HarnessError('no execution host is chosen', DIRECTORY_READ_FAILED)
    const requested = path ?? start
    const answer = await listDirectories(host.handle, requested, signal)
    if (answer.ok) return browserListing(answer.value)
    const { name } = latest.current
    const message = explainedFailure(answer.error, name, t)
      ?? (requested === undefined ? t('hostReadFailed', { host: name }) : t('directoryReadFailed', { path: requested, host: name }))
    // Without its starting level the dialog has nothing to navigate from, so the flow leaves it with the reason, and
    // starts at the host's home directory next. A dialog that was dismissed meanwhile aborted this read and reports
    // nothing.
    if (path === undefined && signal?.aborted !== true) {
      setFailed(undefined)
      leave(message)
    }
    throw new HarnessError(message, DIRECTORY_READ_FAILED, { cause: answer.error })
  }, [host, start, leave, listDirectories, t])
  /** Create the workspace directory of the confirmed directory, then have the header add its workspace. */
  const openDirectory = useCallback((path: string): void => {
    /* v8 ignore next -- the dialog only renders for a chosen execution host */
    if (host === undefined) return
    setAdding(true)
    void createWorkspace(host.handle, path).then(async (answer) => {
      if (!mounted.current) return
      if (!answer.ok) {
        setAdding(false)
        setFailed({ handle: host.handle, path })
        leave(creationFailure(answer.error, path, latest.current.name, t))
        return
      }
      // A header that is adding another workspace would refuse this one. The wait ends on a render of this flow, so
      // a flow that unmounts meanwhile hands nothing over.
      if (latest.current.busy) await new Promise<void>((resolve) => { whenFree.current = resolve })
      // The header adds the workspace, or shows in its own dialog why the Host refused the directory.
      await latest.current.addWorkspace(answer.value.path)
      onEnd()
    })
  }, [host, createWorkspace, leave, onEnd, t])

  /** Choose one listed host and open it; its dialog starts on a folder only when that folder failed on this host. */
  const choose = (entry: ExecHostOptionHost): void => {
    setNotice(undefined)
    if (failed?.handle !== entry.handle) setFailed(undefined)
    setHost(entry)
    setConnected(false)
    // The connection dialog names the host as the list does, with its handle while another host shares its name.
    openHost({ handle: entry.handle, displayName: nameOf(entry) })
  }

  if (connection.opening !== undefined) {
    return <ExecHostConnectDialog opening={connection.opening} onRetry={connection.retry} onCancel={abandon} t={t} />
  }
  // An open that has not outlasted the dialog's delay shows nothing new: the list stays, and a flow that skipped
  // the list shows no dialog yet.
  if (host !== undefined && !connected && !listed) return null
  if (host !== undefined && connected) {
    return renderFactorySlot('directory.browser.dialog', {
      open: true,
      busy: busy || adding,
      title: t('browserTitle', { host: nameOf(host) }),
      listDirectory,
      onOpen: openDirectory,
      onClose: dismiss,
    }, {
      // A page without the folder browser says so instead of leaving the flow open on nothing.
      fallback: (
        <Modal open onClose={onEnd} title={t('flowTitle')} closeLabel={t('close')}>
          <p className={css.missing} role="alert">{t('browserMissing')}</p>
        </Modal>
      ),
    })
  }
  // The list's first focus goes to the host a person just came back from, and to the first host otherwise.
  const focused = hosts.some(entry => entry.handle === left) ? left : hosts[0]?.handle
  return (
    <Modal
      open
      onClose={onEnd}
      title={t('flowTitle')}
      closeLabel={t('close')}
      // While a reason shows, the list is where a person tries again.
      description={notice === undefined ? t('flowDescription') : t('flowRetry')}
      className={css.dialog as string}
      contentClassName={css.content as string}
    >
      {notice !== undefined && <p className={css.notice} role="alert">{notice}</p>}
      <ul className={css.places}>
        {hosts.map(entry => (
          <li key={entry.handle}>
            <button
              type="button"
              className={css.place}
              {...entry.handle === focused ? { 'data-modal-autofocus': true } : {}}
              onClick={() => { choose(entry) }}
            >
              {entry.displayName}
              {shared.has(entry.displayName) && (
                <>
                  {' '}
                  <span className={css.handle}>{entry.handle}</span>
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
