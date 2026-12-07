/**
 * Saved environments of the workspace domain (`ctx.workspaceRegistry.envProfiles`):
 * reads, and the writes that keep at least one physical folder in every record.
 * The class is package-private; consumers reach it through the registry.
 * @module @deepseek-ai/dsh-workspace/src/env-profiles
 */

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize } from './paths.ts'
import type { EnvProfileRecord } from './spec.ts'
import type { EnvProfile, EnvProfileChange, EnvProfileCreateInput, EnvProfileId, EnvProfileStore, WorkspaceId } from './types.ts'

/** An environment write named an id the registry holds no record for. Code `ENV_PROFILE_UNKNOWN`. */
export class EnvProfileUnknownError extends HarnessError {
  /**
   * @param envProfileId - The unknown environment id.
   */
  constructor(readonly envProfileId: EnvProfileId) {
    super(`no environment has the id '${envProfileId}'`, 'ENV_PROFILE_UNKNOWN')
  }
}

/**
 * An environment write gave no folder, the same folder twice, or a folder that is not an existing directory.
 * Code `ENV_PROFILE_FOLDERS_INVALID`.
 */
export class EnvProfileFoldersInvalidError extends HarnessError {
  /**
   * @param message - Which folder was refused and why.
   * @param options - The filesystem failure, when one caused the refusal.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'ENV_PROFILE_FOLDERS_INVALID', options)
  }
}

/**
 * A delete named an environment that at least one workspace uses as its default. Nothing was written.
 * Code `ENV_PROFILE_IN_USE`.
 */
export class EnvProfileInUseError extends HarnessError {
  /**
   * @param envProfileId - The environment that stays.
   * @param workspaceIds - Every workspace whose default environment it is, in registry order.
   */
  constructor(readonly envProfileId: EnvProfileId, readonly workspaceIds: readonly WorkspaceId[]) {
    super(
      `cannot delete environment '${envProfileId}': it is the default environment of workspace(s) ${workspaceIds.join(', ')}`,
      'ENV_PROFILE_IN_USE',
    )
  }
}

/** The registry-owned machinery the environment store writes through. */
export interface EnvProfilesHost {
  /**
   * Resolve the open `env_profiles` table.
   * @returns the table; throws while the registry has not started yet.
   */
  table(): KvTable<EnvProfileId, EnvProfileRecord>

  /**
   * Run one write in the registry's operation queue, so its checks and its
   * write cannot interleave with a workspace write.
   * @param operation - The checks and the write.
   * @returns the operation's result.
   */
  enqueue<T>(operation: () => Promise<T>): Promise<T>

  /**
   * List the workspaces whose default environment is `id`.
   * @param id - Environment id.
   * @returns the workspace ids in registry order; empty when none uses it.
   */
  defaultEnvUsers(id: EnvProfileId): readonly WorkspaceId[]
}

/**
 * Detach a stored record into the public snapshot.
 * @param id - The record's key.
 * @param record - The stored record.
 * @returns the snapshot consumers read.
 */
export function envProfileOf(id: EnvProfileId, record: EnvProfileRecord): EnvProfile {
  return { id, name: record.name, folders: record.folders, createdAt: record.createdAt, updatedAt: record.updatedAt }
}

/**
 * Read the main folder of an environment: where a new Session that follows it starts.
 * @param profile - The environment.
 * @returns the physical absolute path of its first folder.
 */
export function mainFolder(profile: EnvProfile): string {
  return profile.folders[0].path
}

/**
 * Resolve one folder to its physical directory.
 * @param path - Fully qualified path of an existing directory.
 * @returns the `fs.realpath` of the directory.
 * @throws EnvProfileFoldersInvalidError when the path is relative, does not resolve, or names no directory.
 */
async function physicalFolder(path: string): Promise<string> {
  let physical: string
  let directory: boolean
  try {
    physical = await realpathNormalize(path)
    directory = (await stat(physical)).isDirectory()
  } catch (error) {
    throw new EnvProfileFoldersInvalidError(`environment folder '${path}' does not resolve to a directory`, { cause: error })
  }
  if (!directory) throw new EnvProfileFoldersInvalidError(`environment folder '${path}' is not a directory`)
  return physical
}

/**
 * Build the stored folder tuple from physical paths.
 * @param paths - Physical paths in list order.
 * @returns the tuple.
 * @throws EnvProfileFoldersInvalidError when the list is empty or names one directory twice.
 */
function folderTuple(paths: readonly string[]): EnvProfileRecord['folders'] {
  const [main, ...rest] = paths
  if (main === undefined) throw new EnvProfileFoldersInvalidError('an environment needs at least one folder')
  const repeated = paths.find((path, index) => paths.indexOf(path) !== index)
  if (repeated !== undefined) throw new EnvProfileFoldersInvalidError(`environment folder '${repeated}' is listed twice`)
  return [{ path: main }, ...rest.map(path => ({ path }))]
}

/**
 * Resolve a replacement folder list. An entry the record already stores is
 * kept as stored; every other entry must be an existing directory.
 * @param current - The stored record.
 * @param paths - The complete new list, the main folder first.
 * @returns the tuple to store.
 * @throws EnvProfileFoldersInvalidError as {@link physicalFolder} and {@link folderTuple} do.
 */
async function changedFolders(current: EnvProfileRecord, paths: readonly string[]): Promise<EnvProfileRecord['folders']> {
  const stored = new Set(current.folders.map(folder => folder.path))
  const physical: string[] = []
  for (const path of paths) physical.push(stored.has(path) ? path : await physicalFolder(path))
  return folderTuple(physical)
}

/**
 * The single {@link EnvProfileStore} implementation, constructed only by the
 * registry. Reads come from the open domain; every write runs in the
 * registry's operation queue.
 */
export class EnvProfiles implements EnvProfileStore {
  /**
   * @param host - Registry-owned table, operation queue, and default-environment lookup.
   */
  constructor(private readonly host: EnvProfilesHost) {}

  get(id: EnvProfileId): EnvProfile | undefined {
    const record = this.host.table().get(id)
    return record === undefined ? undefined : envProfileOf(id, record)
  }

  list(): EnvProfile[] {
    return [...this.host.table().entries()]
      .map(([id, record]) => envProfileOf(id, record))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || String(left.id).localeCompare(String(right.id)))
  }

  create(input: EnvProfileCreateInput): Promise<EnvProfile> {
    return this.host.enqueue(async () => {
      const folders = folderTuple(await Promise.all(input.folders.map(physicalFolder)))
      return await this.put(input.name, folders)
    })
  }

  update(id: EnvProfileId, change: EnvProfileChange): Promise<EnvProfile> {
    return this.host.enqueue(async () => {
      const table = this.host.table()
      const current = table.get(id)
      if (current === undefined) throw new EnvProfileUnknownError(id)
      let folders = current.folders
      if (change.folders !== undefined) folders = await changedFolders(current, change.folders)
      const next = await table.update(id, record => ({
        ...record,
        name: change.name ?? record.name,
        folders,
        updatedAt: new Date().toISOString(),
      }))
      return envProfileOf(id, next)
    })
  }

  delete(id: EnvProfileId): Promise<boolean> {
    return this.host.enqueue(async () => {
      const users = this.host.defaultEnvUsers(id)
      if (users.length > 0) throw new EnvProfileInUseError(id, users)
      return await this.host.table().delete(id)
    })
  }

  /**
   * Find an environment whose only folder is `path`.
   * @param path - Physical directory path.
   * @returns the oldest such environment, or `undefined` when none holds exactly that folder.
   */
  findSingleFolder(path: string): EnvProfile | undefined {
    return this.list().find(profile => profile.folders.length === 1 && mainFolder(profile) === path)
  }

  /**
   * Store a new record under a fresh id. The caller holds the operation queue.
   * @param name - Display name.
   * @param folders - Physical folders, the main folder first.
   * @returns the stored environment.
   */
  async put(name: string, folders: EnvProfileRecord['folders']): Promise<EnvProfile> {
    const id = brandString<EnvProfileId>(randomUUID())
    const now = new Date().toISOString()
    const record: EnvProfileRecord = { name, folders, createdAt: now, updatedAt: now }
    await this.host.table().put(id, record)
    return envProfileOf(id, record)
  }
}
