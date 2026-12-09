/**
 * One-time upgrade of the creation targets that named their Workspace by a directory.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { scheduleTaskSchema } from './storage.ts'
import type { scheduleDomain } from './storage.ts'

/** The id of the one Workspace that starts in `directory`, or undefined when none or several do. */
async function soleWorkspaceStartingIn(registry: Context['workspaceRegistry'], directory: string): Promise<WorkspaceId | undefined> {
  const found = await registry.resolveByPath(directory)
  if (found === undefined) return undefined
  const main = registry.envProfiles.mainDirectory(found.defaultEnvId)
  const starting = registry.list().filter(workspace => registry.envProfiles.mainDirectory(workspace.defaultEnvId) === main)
  return starting.length === 1 ? found.id : undefined
}

/**
 * Before version 3 a `new_once` or `new` target named its Workspace by the directory in `create.cwd`. Replace that
 * directory with the id of the Workspace that starts there, when exactly one does, then record in the domain's
 * global value that the store was upgraded, so that a directory written later is never looked up. Nothing happens
 * until a Workspace registry is mounted. A directory that no Workspace starts in, that several do, or that cannot
 * be inspected stays as saved, and its Sessions belong to no Workspace.
 * @param ctx - context whose optional Workspace registry resolves the directories.
 * @param domain - open Schedule domain.
 * @returns whether a task changed.
 * @throws when a task or the global value cannot be written; the upgrade then runs again at the next call.
 */
export async function adoptWorkspaceTargets(ctx: Context, domain: Domain<typeof scheduleDomain>): Promise<boolean> {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || domain.global.get().workspaceTargetsAdopted) return false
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
  await domain.global.set({ workspaceTargetsAdopted: true })
  return changed
}
