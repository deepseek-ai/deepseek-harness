/**
 * Upgrade of the creation targets that named their Workspace by a directory.
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import { legacyDirectoryOf, scheduleTaskSchema } from './storage.ts'
import type { ScheduleStoredCreate, scheduleDomain } from './storage.ts'

/** The one Workspace that starts in `directory`, or undefined when none or several do. */
async function soleWorkspaceStartingIn(registry: Context['workspaceRegistry'], directory: string): Promise<Workspace | undefined> {
  const starting = await registry.findByMainDirectory(directory)
  return starting.length === 1 ? starting[0] : undefined
}

/**
 * Before version 3 a `new_once` or `new` target named its Workspace by the directory in `create.cwd`. Give each
 * such target the id of the Workspace that starts there, when exactly one does. A directory that no Workspace
 * starts in, that several do, or that cannot be inspected keeps its stored form, and a later call looks again.
 * Each task is decided on its own, and a target written by version 3 is never touched. Nothing is written for a
 * store without a target to replace.
 * @param ctx - context whose logger reports a directory that cannot be inspected.
 * @param registry - Workspace registry that resolves the directories.
 * @param domain - open Schedule domain.
 * @returns whether a task changed.
 * @throws when a task cannot be written; earlier tasks of the same call may have been written.
 */
export async function adoptWorkspaceTargets(
  ctx: Context, registry: Context['workspaceRegistry'], domain: Domain<typeof scheduleDomain>,
): Promise<boolean> {
  const tasks = domain.table('tasks')
  let changed = false
  for (const [id, task] of [...tasks.entries()]) {
    const { target } = task
    if (target.kind === 'session') continue
    const directory = legacyDirectoryOf(target.create)
    if (directory === undefined) continue
    let workspace: Workspace | undefined
    try {
      workspace = await soleWorkspaceStartingIn(registry, directory)
    } catch (error: unknown) {
      ctx.logger.warn(`schedule: task ${id} keeps the directory ${JSON.stringify(directory)} as its target: ${String(error)}`)
    }
    if (workspace === undefined) continue
    const { agentPreset } = target.create
    const create: ScheduleStoredCreate = {
      destination: { kind: 'workspace', workspaceId: workspace.id },
      ...(agentPreset === undefined ? {} : { agentPreset }),
    }
    await tasks.put(id, scheduleTaskSchema.parse({
      ...task,
      target: target.kind === 'new' ? { kind: 'new', create } : { kind: 'new_once', sessionId: target.sessionId, create },
    }))
    changed = true
  }
  return changed
}

/**
 * The Workspace that a directory written before version 3 still names: the one that starts in it, when exactly
 * one does. {@link adoptWorkspaceTargets} gives such a target that Workspace's id; a delivery that runs before a
 * pass could do so reaches the same Workspace here. A Host can begin a delivery pass before its Workspace
 * registry is ready and create the Session after it.
 * @param registry - Workspace registry that resolves the directory.
 * @param directory - the directory of the target being delivered.
 * @returns the Workspace, or undefined when the directory names none.
 * @throws when the directory cannot be inspected.
 */
export async function workspaceOfStoredDirectory(
  registry: Context['workspaceRegistry'], directory: string,
): Promise<Workspace | undefined> {
  return await soleWorkspaceStartingIn(registry, directory)
}
