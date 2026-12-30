/** Sequential provider commits with truthful partial results and uncertainty checks. */
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { FileOperations } from '../exec-host.ts'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type { FsSandboxController } from '../sandbox.ts'
import { destinationIntent, mutationTargets, patchFailure, sourceIntent } from './plan.ts'
import type { PatchExecutionReport, PatchOperationOutcome, PlannedOperation } from './types.ts'

interface BeforeTarget {
  target: FsTarget
  info: FsInfo | undefined
}

async function unchanged(fs: FileOperations, before: readonly BeforeTarget[]): Promise<boolean> {
  try {
    for (const entry of before) {
      // An aborted tool signal must not cancel the independent outcome check.
      const after = await fs.stat(entry.target)
      if (after?.version !== entry.info?.version) return false
    }
    return true
  } catch (error) {
    if (!(error instanceof FsError)) throw error
    return false
  }
}

/**
 * Commit a fully admitted plan; the first failure stops later operations without rollback.
 * @param ctx - observation dispatcher.
 * @param fs - the files of the call's execution host.
 * @param sandbox - existing model-facing denial mapper.
 * @param exec - session actor and cancellation signal.
 * @param policy - request's resolved confinement policy.
 * @param operations - operations that all passed preflight.
 * @returns known changes, failed or unknown effects, and skipped successors in patch order.
 */
export async function commitPatch(
  ctx: Context, fs: FileOperations, sandbox: FsSandboxController, exec: ToolExecution, policy: SandboxExecutionPolicy | undefined,
  operations: readonly PlannedOperation[],
): Promise<PatchExecutionReport> {
  const outcomes: PatchOperationOutcome[] = operations.map(operation => ({ status: 'skipped', operation: operation.record }))
  let cancelled = false
  for (const [index, operation] of operations.entries()) {
    if (exec.signal.aborted) { cancelled = true; break }
    let started = false
    let before: BeforeTarget[] = []
    let failurePath = operation.target.displayPath
    const target = operation.target
    const record = operation.record
    let outcome: PatchOperationOutcome
    try {
      before = await Promise.all(mutationTargets(operation).map(async target => ({ target, info: await fs.stat(target, exec.signal) })))
      switch (operation.kind) {
        case 'add': {
          const intent = await destinationIntent(ctx, exec, target)
          started = true
          const result = await fs.writeText(target, operation.content, { createMode: 0o644, expected: intent }, exec.signal, policy)
          ctx.emit('fs/observed', target, { kind: 'present', version: result.version }, exec)
          outcome = { status: 'completed', operation: record, changes: [{ path: fs.processPath(target), before: result.before, after: result.after }] }
          break
        }
        case 'update': {
          const intent = await sourceIntent(ctx, exec, target, 'edit')
          started = true
          const result = await fs.patchText(target, operation.hunks, intent, exec.signal, policy)
          ctx.emit('fs/observed', target, { kind: 'present', version: result.version }, exec)
          outcome = { status: 'completed', operation: record, changes: [{ path: fs.processPath(target), before: result.before, after: result.after }] }
          break
        }
        case 'delete': {
          const intent = await sourceIntent(ctx, exec, target, 'delete')
          started = true
          const result = await fs.deleteFile(target, intent, exec.signal, policy)
          ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
          outcome = { status: 'completed', operation: record, changes: [{ path: fs.processPath(target), before: result.before, after: null }] }
          break
        }
        case 'move': {
          const expectedSource = await sourceIntent(ctx, exec, target, 'edit')
          failurePath = operation.destination.displayPath
          const expectedDestination = await destinationIntent(ctx, exec, operation.destination)
          started = true
          const result = await fs.moveFile(target, operation.destination, {
            hunks: operation.hunks,
            ...(expectedSource === undefined ? {} : { expectedSource }),
            ...(expectedDestination === undefined ? {} : { expectedDestination }),
          }, exec.signal, policy)
          const changes = [{ path: fs.processPath(operation.destination),
            before: result.destination.before, after: result.destination.after }]
          ctx.emit('fs/observed', operation.destination, { kind: 'present', version: result.destination.version }, exec)
          if (result.sourceDeleted) {
            ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
            outcome = { status: 'completed', operation: record, changes: [...changes, { path: fs.processPath(target), before: result.sourceBefore, after: null }] }
          } else {
            const error = new FsError(result.sourceFailure.message, result.sourceFailure.code)
            outcome = { status: 'failed', operation: record, failure: patchFailure(sandbox, policy, error, target.displayPath), changes }
          }
          break
        }
        /* v8 ignore next -- Closed parsed-operation union; assertNever checks exhaustiveness at compile time. */
        default: assertNever(operation)
      }
    } catch (error) {
      if (!(error instanceof FsError)) throw error
      const failure = patchFailure(sandbox, policy, error, failurePath)
      // A cancelled exec-host request rejects while the provider may still be writing, so no
      // stat can settle an aborted mutation; an I/O failure is settled by unchanged versions.
      const uncertain = started && (error.code === 'FS_ABORTED' || (error.code === 'FS_IO_ERROR' && !await unchanged(fs, before)))
      outcome = uncertain
        ? { status: 'unknown', operation: record, failure: { ...failure, message: `${failure.message} — re-read the affected files before retrying` } }
        : { status: 'failed', operation: record, failure, changes: [] }
    }
    outcomes[index] = outcome
    if (outcome.status !== 'completed') { cancelled = exec.signal.aborted; break }
  }
  const affectedPaths = [...new Set(outcomes.flatMap(outcome => 'changes' in outcome ? outcome.changes.map(change => change.path) : []))]
  return { phase: 'commit', outcomes, affectedPaths, cancelled }
}
