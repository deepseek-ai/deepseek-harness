/**
 * Environments of the workspace domain (`ctx.workspaceRegistry.environments`):
 * every read and write of the `environments` table. Consumers reach the
 * reads and the resource write through the registry; creating and deleting a
 * record are package-private, and the registry orders them with the writes of
 * the workspace that owns the record.
 * @module @deepseek-ai/dsh-workspace/src/environments
 */

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { realpathNormalize } from './paths.ts'
import type { EnvironmentRecord } from './spec.ts'
import type { DirectoryResource, Environment, EnvironmentId, EnvironmentResource, EnvironmentStore } from './types.ts'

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
 * @param environment - The environment.
 * @returns the physical absolute path of its first resource.
 */
export function mainDirectoryOf(environment: Environment): string {
  return environment.resources[0].path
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
 * Whether a path names an existing directory now, by the rule of {@link physicalDirectory}.
 * @param path - Path of a directory resource.
 * @returns false when the path is relative, does not resolve, or names no directory.
 */
function resolvesToDirectory(path: string): Promise<boolean> {
  // A path that cannot be inspected counts as unavailable, as a write refuses it.
  return physicalDirectory(path).then(() => true, () => false)
}

/**
 * Resolve one requested resource to the record to store. A directory the environment already stores keeps its
 * stored path without a filesystem check; any other directory is resolved to its physical path.
 * @param resource - The requested resource.
 * @param stored - Paths of the directories the environment stores now.
 * @returns the resource to store.
 * @throws EnvironmentResourcesInvalidError when a new directory does not resolve to an existing directory.
 */
async function storedResource(resource: EnvironmentResource, stored: ReadonlySet<string>): Promise<EnvironmentResource> {
  // A directory is the only kind. A further kind fails this assignment at compile time and gets its own rule here.
  const directory: DirectoryResource = resource
  return { kind: 'dir', path: stored.has(directory.path) ? directory.path : await physicalDirectory(directory.path) }
}

/**
 * Build the stored resource tuple.
 * @param resources - Resources with physical paths, in list order.
 * @returns the tuple.
 * @throws EnvironmentResourcesInvalidError when the list is empty or names one directory twice.
 */
function resourceTuple(resources: readonly EnvironmentResource[]): EnvironmentRecord['resources'] {
  const [main, ...rest] = resources
  if (main === undefined) throw new EnvironmentResourcesInvalidError('an environment needs at least one directory')
  const paths = resources.map(resource => resource.path)
  const repeated = paths.find((path, index) => paths.indexOf(path) !== index)
  if (repeated !== undefined) throw new EnvironmentResourcesInvalidError(`environment directory '${repeated}' is listed twice`)
  return [main, ...rest]
}

/**
 * The single {@link EnvironmentStore} implementation and the only code that
 * reads or writes the `environments` table. The registry constructs it and
 * decides when a record is created or deleted; consumers receive it typed as
 * {@link EnvironmentStore}, which has neither operation. Reads come from the
 * open domain; {@link setResources} runs in the registry's operation queue,
 * and the registry calls the other writes from inside that queue.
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
    const environment = this.get(id)
    if (environment === undefined) throw new EnvironmentUnknownError(id)
    return environment
  }

  mainDirectory(id: EnvironmentId): string {
    return mainDirectoryOf(this.require(id))
  }

  setResources(id: EnvironmentId, resources: readonly EnvironmentResource[]): Promise<Environment> {
    return this.host.enqueue(async () => {
      const table = this.host.table()
      const current = table.get(id)
      if (current === undefined) throw new EnvironmentUnknownError(id)
      const stored = new Set(current.resources.map(resource => resource.path))
      const physical: EnvironmentResource[] = []
      for (const resource of resources) physical.push(await storedResource(resource, stored))
      const tuple = resourceTuple(physical)
      const next = await table.update(id, record => ({ ...record, resources: tuple, updatedAt: new Date().toISOString() }))
      return environmentOf(id, next)
    })
  }

  async unavailable(resources: readonly EnvironmentResource[]): Promise<EnvironmentResource[]> {
    const found: EnvironmentResource[] = []
    for (const resource of resources) {
      // A directory is the only kind. A further kind fails this assignment at compile time and gets its own rule here.
      const directory: DirectoryResource = resource
      if (!await resolvesToDirectory(directory.path)) found.push(resource)
    }
    return found
  }

  /**
   * Mint the id of an environment that {@link create} is about to store, so the registry can name it in the
   * workspace record before either record is written.
   * @returns a new id.
   */
  newId(): EnvironmentId {
    return brandString<EnvironmentId>(randomUUID())
  }

  /**
   * Store one environment whose only resource is `directory`.
   * @param id - Id from {@link newId}.
   * @param directory - Physical path of the main directory.
   * @param times - Creation and update times of the record.
   * @returns completion of the write; rejects with the storage failure.
   */
  async create(id: EnvironmentId, directory: string, times: Pick<EnvironmentRecord, 'createdAt' | 'updatedAt'>): Promise<void> {
    await this.host.table().put(id, { resources: [{ kind: 'dir', path: directory }], createdAt: times.createdAt, updatedAt: times.updatedAt })
  }

  /**
   * Delete one environment record.
   * @param id - The environment.
   * @returns completion of the write; rejects with the storage failure.
   */
  async delete(id: EnvironmentId): Promise<void> {
    await this.host.table().delete(id)
  }

  /**
   * Delete every environment record whose id is not in `owned`.
   * @param owned - Ids that workspace records name.
   * @returns completion of the writes; rejects with the first storage failure.
   */
  async deleteExcept(owned: ReadonlySet<EnvironmentId>): Promise<void> {
    const table = this.host.table()
    for (const id of [...table.keys()]) {
      if (!owned.has(id)) await table.delete(id)
    }
  }
}
