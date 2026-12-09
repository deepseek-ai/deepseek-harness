/**
 * Environments of the workspace domain (`ctx.workspaceRegistry.envProfiles`):
 * reads, and the write that keeps at least one physical directory in every
 * record. The class is package-private; consumers reach it through the registry.
 * @module @deepseek-ai/dsh-workspace/src/env-profiles
 */

import { stat } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize } from './paths.ts'
import type { EnvProfileRecord } from './spec.ts'
import type { EnvProfile, EnvProfileId, EnvProfileStore } from './types.ts'

/** An environment read or write named an id the registry holds no record for. Code `ENV_PROFILE_UNKNOWN`. */
export class EnvProfileUnknownError extends HarnessError {
  /**
   * @param envProfileId - The unknown environment id.
   */
  constructor(readonly envProfileId: EnvProfileId) {
    super(`no environment has the id '${envProfileId}'`, 'ENV_PROFILE_UNKNOWN')
  }
}

/**
 * An environment write gave no directory, the same directory twice, or a path that is not an existing directory.
 * Code `ENV_PROFILE_RESOURCES_INVALID`.
 */
export class EnvProfileResourcesInvalidError extends HarnessError {
  /**
   * @param message - Which directory was refused and why.
   * @param options - The filesystem failure, when one caused the refusal.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'ENV_PROFILE_RESOURCES_INVALID', options)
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
}

/**
 * Detach a stored record into the public snapshot.
 * @param id - The record's key.
 * @param record - The stored record.
 * @returns the snapshot consumers read.
 */
export function envProfileOf(id: EnvProfileId, record: EnvProfileRecord): EnvProfile {
  return { id, resources: record.resources, createdAt: record.createdAt, updatedAt: record.updatedAt }
}

/**
 * Read the main directory of an environment: where a new Session of the workspace that owns it starts.
 * This function is the one place that reads it from the order of the resources.
 * @param profile - The environment.
 * @returns the physical absolute path of its first resource.
 */
export function mainDirectoryOf(profile: EnvProfile): string {
  return profile.resources[0].path
}

/**
 * Resolve one path to its physical directory.
 * @param path - Fully qualified path of an existing directory.
 * @returns the `fs.realpath` of the directory.
 * @throws EnvProfileResourcesInvalidError when the path is relative, does not resolve, or names no directory.
 */
async function physicalDirectory(path: string): Promise<string> {
  let physical: string
  let directory: boolean
  try {
    physical = await realpathNormalize(path)
    directory = (await stat(physical)).isDirectory()
  } catch (error) {
    throw new EnvProfileResourcesInvalidError(`environment directory '${path}' does not resolve to a directory`, { cause: error })
  }
  if (!directory) throw new EnvProfileResourcesInvalidError(`environment directory '${path}' is not a directory`)
  return physical
}

/**
 * Build the stored resource tuple from physical paths.
 * @param paths - Physical paths in list order.
 * @returns the tuple.
 * @throws EnvProfileResourcesInvalidError when the list is empty or names one directory twice.
 */
function resourceTuple(paths: readonly string[]): EnvProfileRecord['resources'] {
  const [main, ...rest] = paths
  if (main === undefined) throw new EnvProfileResourcesInvalidError('an environment needs at least one directory')
  const repeated = paths.find((path, index) => paths.indexOf(path) !== index)
  if (repeated !== undefined) throw new EnvProfileResourcesInvalidError(`environment directory '${repeated}' is listed twice`)
  return [{ path: main }, ...rest.map(path => ({ path }))]
}

/**
 * The single {@link EnvProfileStore} implementation, constructed only by the
 * registry, which creates and deletes the records with their workspaces.
 * Reads come from the open domain; the write runs in the registry's
 * operation queue.
 */
export class EnvProfiles implements EnvProfileStore {
  /**
   * @param host - Registry-owned table and operation queue.
   */
  constructor(private readonly host: EnvProfilesHost) {}

  get(id: EnvProfileId): EnvProfile | undefined {
    const record = this.host.table().get(id)
    return record === undefined ? undefined : envProfileOf(id, record)
  }

  require(id: EnvProfileId): EnvProfile {
    const profile = this.get(id)
    if (profile === undefined) throw new EnvProfileUnknownError(id)
    return profile
  }

  mainDirectory(id: EnvProfileId): string {
    return mainDirectoryOf(this.require(id))
  }

  setResources(id: EnvProfileId, paths: readonly string[]): Promise<EnvProfile> {
    return this.host.enqueue(async () => {
      const table = this.host.table()
      const current = table.get(id)
      if (current === undefined) throw new EnvProfileUnknownError(id)
      const stored = new Set(current.resources.map(resource => resource.path))
      const physical: string[] = []
      for (const path of paths) physical.push(stored.has(path) ? path : await physicalDirectory(path))
      const resources = resourceTuple(physical)
      const next = await table.update(id, record => ({ ...record, resources, updatedAt: new Date().toISOString() }))
      return envProfileOf(id, next)
    })
  }
}
