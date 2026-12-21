/**
 * Remote workspaces on this machine's disk. The workspace registry and a Session header name a local directory, so a
 * directory on an execution host is stood for by an empty placeholder directory in a store directory the plugin is
 * configured with: `<store>/<id>/<title>`. The marker file `<store>/<id>.json` is the only record of the host and
 * directory the placeholder stands for, so losing one leaves its workspace unable to start Sessions. The marker lies
 * outside `<store>/<id>`, so no title can take its name.
 * @module
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Longest placeholder name in UTF-8 bytes; common file systems accept 255. */
const MAX_NAME_BYTES = 120

/** The directory on an execution host that one placeholder directory stands for. */
export interface RemoteWorkspace {
  /** Execution host handle. */
  readonly host: string
  /** Canonical absolute directory on that host. */
  readonly cwd: string
  /** Name of the placeholder directory, which is the workspace's default title. */
  readonly directory: string
}

/** Why a Session of a remote workspace cannot start. */
export type ExecHostWorkspaceErrorCode =
  /** A directory of the remote workspace store is not the placeholder of a readable marker. */
  | 'EXEC_HOST_WORKSPACE_UNKNOWN'
  /** The Host runs no exec-host-policy service to record the workspace's host with. */
  | 'EXEC_HOST_WORKSPACE_POLICY_UNAVAILABLE'

/** A Session of a remote workspace cannot be placed on that workspace's execution host. */
export class ExecHostWorkspaceError extends HarnessError {
  declare readonly code: ExecHostWorkspaceErrorCode

  /**
   * @param message - what stopped the Session and what a person can do next.
   * @param code - stable failure identity.
   */
  constructor(message: string, code: ExecHostWorkspaceErrorCode) {
    super(message, code)
    this.name = 'ExecHostWorkspaceError'
  }
}

/**
 * A directory name every supported file system accepts, from a display title.
 * @param title - text a person reads: the name of a directory on a host, or a host's display name.
 * @returns the title without characters a file system rejects, cut to the byte bound; never empty, `.`, or `..`.
 */
function fileNameOf(title: string): string {
  const safe = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
  let name = ''
  for (const character of safe) {
    if (Buffer.byteLength(name + character) > MAX_NAME_BYTES) break
    name += character
  }
  // Windows drops trailing dots and spaces from a name, which would make two spellings one directory.
  name = name.replace(/[. ]+$/u, '')
  return name === '' ? '_' : name
}

/**
 * Read one marker file.
 * @param file - absolute marker path.
 * @returns the remote workspace, or undefined when the file is missing, unreadable, or holds no marker.
 */
async function readMarker(file: string): Promise<RemoteWorkspace | undefined> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(file, 'utf8'))
  } catch (_noMarker) {
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const { host, cwd, directory } = value as Record<string, unknown>
  if (typeof host !== 'string' || typeof cwd !== 'string' || typeof directory !== 'string') return undefined
  // The name becomes a path segment, so only a name this module could have written is accepted.
  return fileNameOf(directory) === directory ? { host, cwd, directory } : undefined
}

/**
 * Create the placeholder directory of one directory on an execution host, or find the one created before. The same
 * host and directory always give the same placeholder: a later call returns it under the title of the first call,
 * whatever title it passes. Calls for one host and directory run one at a time, also across processes.
 * @param store - absolute directory that holds every remote workspace; created when missing.
 * @param host - execution host handle.
 * @param cwd - canonical absolute directory on that host.
 * @param title - name of a new placeholder directory, which the workspace registry shows as the workspace's title.
 * @param signal - stops the wait for a concurrent call.
 * @returns the canonical absolute placeholder directory, which exists and is empty when this call created it.
 */
export async function ensureRemoteWorkspace(
  store: string, host: string, cwd: string, title: string, signal: AbortSignal,
): Promise<string> {
  await mkdir(store, { recursive: true, mode: 0o700 })
  // A Session header records the canonical spelling of its directory, so the placeholder is returned in it.
  const root = await realpath(store)
  const id = createHash('sha256').update(JSON.stringify([host, cwd])).digest('hex').slice(0, 16)
  const marker = join(root, `${id}.json`)
  return await withFileLock(marker, async () => {
    let workspace = await readMarker(marker)
    if (workspace?.host !== host || workspace.cwd !== cwd) {
      workspace = { host, cwd, directory: fileNameOf(title) }
      await writeFileAtomic(marker, `${JSON.stringify(workspace)}\n`, { mode: 0o600 })
    }
    const path = join(root, id, workspace.directory)
    await mkdir(path, { recursive: true })
    return path
  }, { signal })
}

/**
 * Find the remote workspace whose placeholder directory a Session was created in.
 * @param store - absolute directory that holds every remote workspace.
 * @param cwd - canonical working directory of the Session header.
 * @returns the host and directory the placeholder stands for, or undefined for the store itself and for a directory
 *   outside it.
 * @throws ExecHostWorkspaceError `EXEC_HOST_WORKSPACE_UNKNOWN` for a directory inside the store that is not the
 *   placeholder of a readable marker.
 */
export async function remoteWorkspaceOf(store: string, cwd: string): Promise<RemoteWorkspace | undefined> {
  let root: string
  try {
    // A header records the canonical spelling, so the store is compared by its own.
    root = await realpath(store)
  } catch (_noStore) {
    // Without the store no remote workspace exists, so the directory is an ordinary local one.
    return undefined
  }
  if (!cwd.startsWith(root + sep)) return undefined
  const [id = '', directory, ...deeper] = cwd.slice(root.length + 1).split(sep)
  const workspace = await readMarker(join(root, `${id}.json`))
  if (workspace === undefined || workspace.directory !== directory || deeper.length > 0) {
    throw new ExecHostWorkspaceError(
      `${JSON.stringify(cwd)} is inside the remote workspace store but is not a remote workspace, so the Session's execution host is unknown. `
      + 'Add the folder on its execution host as a workspace again and start the Session there.',
      'EXEC_HOST_WORKSPACE_UNKNOWN',
    )
  }
  return workspace
}
