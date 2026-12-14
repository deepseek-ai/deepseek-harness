/**
 * Shared path resolution and regular-file validation for model-facing read tools.
 * @module @deepseek-ai/dsh-tool-fs/src/read-target
 */

import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { CallFiles } from './exec-host.ts'

/**
 * Observe absence and require that `info` describes a regular file.
 * @param ctx - the plugin context that emits observation events.
 * @param target - the resolved target.
 * @param info - the target's stat result, or undefined when absent.
 * @param exec - the current tool execution, including the owning Agent and cancellation.
 * @returns the regular-file stat result.
 */
export function requireRegularReadTarget(
  ctx: Context,
  target: FsTarget,
  info: FsInfo | undefined,
  exec: ToolExecution,
): FsInfo {
  if (info === undefined) {
    ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
    throw new FsError(`cannot read "${target.displayPath}": not found`, 'FS_NOT_FOUND')
  }
  if (info.type !== 'file') {
    throw new FsError(`cannot read "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
  }
  return info
}

/**
 * Resolve a model-supplied path, observe absence, and require a regular file.
 * @param ctx - the plugin context that emits observation events.
 * @param files - the files of the call's execution host.
 * @param exec - the current tool execution, including the owning Agent and cancellation.
 * @param requestedPath - the raw path supplied to the tool.
 * @returns the resolved target and its single stat result.
 */
export async function resolveRegularReadTarget(
  ctx: Context,
  files: CallFiles,
  exec: ToolExecution,
  requestedPath: string,
): Promise<{ target: FsTarget; info: FsInfo }> {
  const target = await files.fs.resolve(requestedPath, files.resolveOptions)
  const info = requireRegularReadTarget(ctx, target, await files.fs.stat(target, exec.signal), exec)
  return { target, info }
}
