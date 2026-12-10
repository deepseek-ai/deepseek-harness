/**
 * Upgrade of the creation targets that named their Workspace by a directory.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { TargetWorkspace } from './runtime.ts'
import { scheduleTaskSchema } from './storage.ts'
import type { scheduleDomain } from './storage.ts'

/** The id of the one Workspace that starts in `directory`, or undefined when none or several do. */
async function soleWorkspaceStartingIn(registry: Context['workspaceRegistry'], directory: string): Promise<WorkspaceId | undefined> {
  const found = await registry.resolveByPath(directory)
  if (found === undefined) return undefined
  const main = registry.environments.mainDirectory(found.defaultEnvironmentId)
  const starting = registry.list().filter(workspace => registry.environments.mainDirectory(workspace.defaultEnvironmentId) === main)
  return starting.length === 1 ? found.id : undefined
}

/**
 * Before version 3 a `new_once` or `new` target named its Workspace by the directory in `create.cwd`. Replace that
 * directory with the id of the Workspace that starts there, when exactly one does. A directory that no Workspace
 * starts in, that several do, or that cannot be inspected stays as saved, and its Sessions belong to no Workspace
 * until a later call finds one. Nothing is written for a store without a target to replace, and nothing happens
 * once the store's global value has closed the upgrade.
 * @param ctx - context whose logger reports a directory that cannot be inspected.
 * @param registry - Workspace registry that resolves the directories.
 * @param domain - open Schedule domain.
 * @returns whether a task changed.
 * @throws when a task cannot be written; earlier tasks of the same call may have been written.
 */
export async function adoptWorkspaceTargets(
  ctx: Context, registry: Context['workspaceRegistry'], domain: Domain<typeof scheduleDomain>,
): Promise<boolean> {
  if (domain.global.get().workspaceAdoptionClosed) return false
  const tasks = domain.table('tasks')
  let changed = false
  for (const [id, task] of [...tasks.entries()]) {
    const { target } = task
    if (target.kind === 'session' || target.create.cwd === undefined) continue
    const { cwd, ...rest } = target.create
    let workspaceId: WorkspaceId | undefined
    try {
      workspaceId = await soleWorkspaceStartingIn(registry, cwd)
    } catch (error: unknown) {
      ctx.logger.warn(`schedule: task ${id} keeps the directory ${JSON.stringify(cwd)} as its target: ${String(error)}`)
    }
    if (workspaceId === undefined) continue
    const create = { ...rest, workspaceId }
    await tasks.put(id, scheduleTaskSchema.parse({
      ...task,
      target: target.kind === 'new' ? { kind: 'new', create } : { kind: 'new_once', sessionId: target.sessionId, create },
    }))
    changed = true
  }
  return changed
}

/**
 * The Workspace that a stored directory target still names while the store has not closed the upgrade: the one
 * that starts in `directory`, when exactly one does. {@link adoptWorkspaceTargets} gives such a target that
 * Workspace's id; a delivery that runs before a pass could do so reaches the same Workspace here. A Host can
 * begin a delivery pass before its Workspace registry is ready and create the Session after it.
 * @param registry - Workspace registry that resolves the directory.
 * @param domain - open Schedule domain.
 * @param directory - `create.cwd` of the target being delivered.
 * @returns the Workspace, or undefined when the directory names none.
 * @throws when the directory cannot be inspected.
 */
export async function workspaceOfStoredDirectory(
  registry: Context['workspaceRegistry'], domain: Domain<typeof scheduleDomain>, directory: string,
): Promise<TargetWorkspace | undefined> {
  if (domain.global.get().workspaceAdoptionClosed) return undefined
  const id = await soleWorkspaceStartingIn(registry, directory)
  return id === undefined ? undefined : registry.get(id)
}
