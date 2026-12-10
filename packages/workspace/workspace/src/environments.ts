/**
 * Environments of the workspace domain (`ctx.workspaceRegistry.environments`):
 * reads, and the write that keeps at least one physical directory in every
 * record. The class is package-private; consumers reach it through the registry.
 * @module @deepseek-ai/dsh-workspace/src/environments
 */

import { stat } from 'node:fs/promises'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize } from './paths.ts'
import type { EnvironmentRecord } from './spec.ts'
import type { DirectoryResource, Environment, EnvironmentId, EnvironmentStore } from './types.ts'

/** An environment read or write named an id the registry holds no record for. Code `ENVIRONMENT_UNKNOWN`. */
export class EnvironmentUnknownError extends HarnessError {
  /**
   * @param environmentId - The unknown environment id.
   */
  constructor(readonly environmentId: EnvironmentId) {
    super(`no environment has the id '${environmentId}'`, 'ENVIRONMENT_UNKNOWN')
  }
}

/**
 * An environment write gave no directory, the same directory twice, or a path that is not an existing directory.
 * Code `ENVIRONMENT_RESOURCES_INVALID`.
 */
export class EnvironmentResourcesInvalidError extends HarnessError {
  /**
   * @param message - Which directory was refused and why.
   * @param options - The filesystem failure, when one caused the refusal.
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'ENVIRONMENT_RESOURCES_INVALID', options)
  }
}

/** The registry-owned machinery the environment store writes through. */
export interface EnvironmentsHost {
  /**
   * Resolve the open `environments` table.
   * @returns the table; throws while the registry has not started yet.
   */
  table(): KvTable<EnvironmentId, EnvironmentRecord>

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
export function environmentOf(id: EnvironmentId, record: EnvironmentRecord): Environment {
  return { id, resources: record.resources, createdAt: record.createdAt, updatedAt: record.updatedAt }
}

/**
 * Read the main directory of an environment: where a new Session of the workspace that owns it starts.
 * This function is the one place that reads it from the order of the resources.
 * @param profile - The environment.
 * @returns the physical absolute path of its first resource.
 */
export function mainDirectoryOf(profile: Environment): string {
  return profile.resources[0].path
}

/**
 * Resolve one path to its physical directory.
 * @param path - Fully qualified path of an existing directory.
 * @returns the `fs.realpath` of the directory.
 * @throws EnvironmentResourcesInvalidError when the path is relative, does not resolve, or names no directory.
 */
async function physicalDirectory(path: string): Promise<string> {
  let physical: string
  let directory: boolean
  try {
    physical = await realpathNormalize(path)
    directory = (await stat(physical)).isDirectory()
  } catch (error) {
    throw new EnvironmentResourcesInvalidError(`environment directory '${path}' does not resolve to a directory`, { cause: error })
  }
  if (!directory) throw new EnvironmentResourcesInvalidError(`environment directory '${path}' is not a directory`)
  return physical
}

/**
 * Build the stored resource tuple from physical paths.
 * @param paths - Physical paths in list order.
 * @returns the tuple.
 * @throws EnvironmentResourcesInvalidError when the list is empty or names one directory twice.
 */
function resourceTuple(paths: readonly string[]): EnvironmentRecord['resources'] {
  const [main, ...rest] = paths
  if (main === undefined) throw new EnvironmentResourcesInvalidError('an environment needs at least one directory')
  const repeated = paths.find((path, index) => paths.indexOf(path) !== index)
  if (repeated !== undefined) throw new EnvironmentResourcesInvalidError(`environment directory '${repeated}' is listed twice`)
  const directory = (path: string): DirectoryResource => ({ kind: 'dir', path })
  return [directory(main), ...rest.map(directory)]
}

/**
 * The single {@link EnvironmentStore} implementation, constructed only by the
 * registry, which creates and deletes the records with their workspaces.
 * Reads come from the open domain; the write runs in the registry's
 * operation queue.
 */
export class Environments implements EnvironmentStore {
  /**
   * @param host - Registry-owned table and operation queue.
   */
  constructor(private readonly host: EnvironmentsHost) {}

  get(id: EnvironmentId): Environment | undefined {
    const record = this.host.table().get(id)
    return record === undefined ? undefined : environmentOf(id, record)
  }

  require(id: EnvironmentId): Environment {
    const profile = this.get(id)
    if (profile === undefined) throw new EnvironmentUnknownError(id)
    return profile
  }

  mainDirectory(id: EnvironmentId): string {
    return mainDirectoryOf(this.require(id))
  }

  setResources(id: EnvironmentId, paths: readonly string[]): Promise<Environment> {
    return this.host.enqueue(async () => {
      const table = this.host.table()
      const current = table.get(id)
      if (current === undefined) throw new EnvironmentUnknownError(id)
      const stored = new Set(current.resources.map(resource => resource.path))
      const physical: string[] = []
      for (const path of paths) physical.push(stored.has(path) ? path : await physicalDirectory(path))
      const resources = resourceTuple(physical)
      const next = await table.update(id, record => ({ ...record, resources, updatedAt: new Date().toISOString() }))
      return environmentOf(id, next)
    })
  }
}
